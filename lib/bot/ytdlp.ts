// yt-dlp wrapper: turn a social URL into local media files, ready to upload to
// Telegram. Server-only (spawns a child process, writes to the temp dir).
//
// Binaries: the yt-dlp binary is fetched into ./bin at build time
// (scripts/fetch-bin.mjs) and force-included in this function's bundle by
// next.config.ts; ffmpeg comes from the ffmpeg-static package. On Linux (i.e.
// on Vercel) both are copied into the temp dir and chmod +x on first use, so
// they are guaranteed executable regardless of how the bundle preserved modes.

import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, chmod, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { classifyFiles, parseFfmpegProbe, type MediaItem } from './media';
import { cookieJarText } from './cookies';
import type { YtInfo } from './instagram';

// Telegram's ceiling for a bot uploading a file via multipart. Downloading
// larger media is pointless — we could not send it — so cap at the source.
const MAX_BYTES = '50M';
// Bound carousels/threads so one link can't fan out into dozens of downloads.
const MAX_ITEMS = 10;
// Hard wall-clock cap on a single yt-dlp run, well inside the function budget.
const RUN_TIMEOUT_MS = 100_000;

export interface DownloadOk {
  ok: true;
  items: MediaItem[];
  dir: string;
  // Telegram-HTML caption to post with the media (Instagram/Reddit); omitted
  // elsewhere.
  caption?: string;
}
export interface DownloadFail {
  ok: false;
  reason: 'too-big' | 'unsupported' | 'auth' | 'error';
  detail?: string;
  dir: string;
}
export type DownloadResult = DownloadOk | DownloadFail;

const YTDLP_NAME = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
const FFMPEG_NAME = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

// Resolve the bundled yt-dlp binary: an explicit override, else ./bin next to
// the deployed function.
function ytdlpSource(): string {
  return process.env.YTDLP_PATH ?? path.join(process.cwd(), 'bin', YTDLP_NAME);
}

// Resolve ffmpeg from the first candidate that actually exists on disk. The
// ffmpeg-static package's exported path is unreliable under Next's bundling
// (it points at a /ROOT/... path that isn't there at runtime), so we also probe
// the real traced location under the deployed function and ./bin. Returns null
// when ffmpeg genuinely can't be found — callers degrade instead of failing.
function ffmpegSource(): string | null {
  const candidates = [
    process.env.FFMPEG_PATH,
    ffmpegPath ?? undefined,
    path.join(process.cwd(), 'node_modules', 'ffmpeg-static', FFMPEG_NAME),
    path.join(process.cwd(), 'bin', FFMPEG_NAME),
  ].filter((c): c is string => Boolean(c));
  return candidates.find((c) => existsSync(c)) ?? null;
}

// Prepared, guaranteed-executable tool paths — computed once per warm instance.
// ffmpeg may be null; yt-dlp still handles single-file media (most reels/clips)
// without it, only losing the ability to mux separate audio/video (e.g. Reddit).
let toolsPromise: Promise<{ ytdlp: string; ffmpeg: string | null }> | null = null;
function prepareTools() {
  return (toolsPromise ??= (async () => {
    const ffSrc = ffmpegSource();
    // Windows (local dev): binaries are already runnable in place.
    if (process.platform === 'win32') {
      return { ytdlp: ytdlpSource(), ffmpeg: ffSrc };
    }
    // Linux/macOS: copy into the temp dir and mark executable.
    const binDir = path.join(os.tmpdir(), 'bot-bin');
    await mkdir(binDir, { recursive: true });
    const ytdlp = path.join(binDir, 'yt-dlp');
    await copyFile(ytdlpSource(), ytdlp);
    await chmod(ytdlp, 0o755);

    let ffmpeg: string | null = null;
    if (ffSrc) {
      try {
        const out = path.join(binDir, 'ffmpeg');
        await copyFile(ffSrc, out);
        await chmod(out, 0o755);
        ffmpeg = out;
      } catch (e) {
        console.warn('ffmpeg prepare failed, continuing without muxing:', (e as Error).message);
      }
    } else {
      console.warn('ffmpeg not found in any candidate path; muxing disabled');
    }
    return { ytdlp, ffmpeg };
  })());
}

// Optional cookie jar (Netscape format) to get past login walls on Instagram/X.
// Written once from the YTDLP_COOKIES env; returns null when unset.
let cookiesPromise: Promise<string | null> | null = null;
function prepareCookies() {
  return (cookiesPromise ??= (async () => {
    const content = cookieJarText();
    if (!content) return null;
    const file = path.join(os.tmpdir(), 'bot-cookies.txt');
    await writeFile(file, content, 'utf8');
    return file;
  })());
}

interface RunResult { code: number | null; stderr: string; stdout: string; }
function run(bin: string, args: string[], { keepStdout = false } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = '';
    let stdout = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.stdout.on('data', (d) => { if (keepStdout) stdout += d.toString(); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, RUN_TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stderr: stderr + '\n' + e.message, stdout }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stderr, stdout }); });
  });
}

const tail = (s: string, n = 400) => s.trim().split('\n').slice(-4).join('\n').slice(-n);

// Format/size options shared by every download.
function downloadArgs(ffmpeg: string | null, cookies: string | null): string[] {
  return [
    '--no-progress', '--no-warnings', '--no-part',
    '--max-filesize', MAX_BYTES,
    // Prefer mp4/m4a so the result plays inline in Telegram, but don't *fail*
    // when a platform only offers webm — just take the best available.
    '-S', 'ext:mp4:m4a,res,br',
    '--merge-output-format', 'mp4',
    '--restrict-filenames',
    '--retries', '3', '--socket-timeout', '20',
    ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
    ...(cookies ? ['--cookies', cookies] : []),
  ];
}

// Map a failed run's stderr to the reaction-level reason the webhook reports.
export function failureReason(code: number | null, stderr: string): Omit<DownloadFail, 'dir'> {
  if (/max.?filesize|larger than|too large|aborting due to/i.test(stderr)) return { ok: false, reason: 'too-big' };
  // The post was read fine but holds nothing yt-dlp can download (a text or
  // photo-only post). Not a failure.
  if (/no video could be found in this tweet|no media found|unsupported url:/i.test(stderr)) {
    return { ok: false, reason: 'unsupported', detail: tail(stderr) };
  }
  // A login problem, i.e. YTDLP_COOKIES needs refreshing. Instagram answers a
  // dead session with an HTML page where yt-dlp expects JSON. Blocked IPs and
  // rate limits are not cookie problems and stay plain errors.
  if (/authentication|log ?in required|cookies|\[instagram\].*failed to parse json.*<!doctype/i.test(stderr)) {
    return { ok: false, reason: 'auth', detail: tail(stderr) };
  }
  if (code !== 0) return { ok: false, reason: 'error', detail: tail(stderr) };
  return { ok: false, reason: 'unsupported' };
}

/**
 * Download the media behind `url` into a fresh temp directory. The caller owns
 * the returned `dir` and must `cleanup(dir)` once uploads are done.
 */
export async function download(url: string): Promise<DownloadResult> {
  const { ytdlp, ffmpeg } = await prepareTools();
  const cookies = await prepareCookies();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dl-'));

  const args = [
    url,
    '-o', path.join(dir, '%(autonumber)03d.%(ext)s'),
    '--playlist-items', `1-${MAX_ITEMS}`,
    '--write-info-json',
    ...downloadArgs(ffmpeg, cookies),
  ];

  const { code, stderr } = await run(ytdlp, args);

  const names = await readdir(dir).catch(() => [] as string[]);
  const files = names.sort().map((f) => path.join(dir, f));
  const items = classifyFiles(files);

  if (items.length) {
    await enrichVideoDimensions(items, ffmpeg);
    return { ok: true, items, dir };
  }
  return { ...failureReason(code, stderr), dir };
}

export type InfoResult = { ok: true; info: YtInfo } | Omit<DownloadFail, 'dir'>;

/**
 * Extract a post's metadata without downloading (`yt-dlp -J`). Posts with no
 * video — photo slides — are kept rather than failing, so their image URLs
 * (listed as thumbnails) can be fetched directly.
 */
export async function extractInfo(url: string, maxItems: number): Promise<InfoResult> {
  const { ytdlp } = await prepareTools();
  const cookies = await prepareCookies();
  const attempt = (jar: string | null) => run(ytdlp, [
    url, '-J', '--ignore-no-formats-error', '--no-warnings',
    // Same format preference as the download, so the dimensions in the
    // metadata match the file --load-info-json fetches.
    '-S', 'ext:mp4:m4a,res,br',
    '--playlist-items', `1-${maxItems}`,
    '--retries', '3', '--socket-timeout', '20',
    ...(jar ? ['--cookies', jar] : []),
  ], { keepStdout: true });

  let { code, stderr, stdout } = await attempt(cookies);
  // An expired Instagram login is worse than none: yt-dlp gets an HTML login
  // page and gives up, even on public posts that need no login. Try those
  // logged out before failing, and log it so the jar gets refreshed.
  if (cookies && code !== 0) {
    console.warn(`yt-dlp failed with cookies, retrying without (YTDLP_COOKIES may be expired): ${tail(stderr)}`);
    const anon = await attempt(null);
    // Keep the first error if both fail; it describes the logged-in attempt.
    if (anon.code === 0) ({ code, stderr, stdout } = anon);
  }
  if (code === 0 && stdout.trim()) {
    try { return { ok: true, info: JSON.parse(stdout) as YtInfo }; } catch { /* fall through */ }
  }
  return failureReason(code === 0 ? 1 : code, stderr);
}

/**
 * Download one video from already-extracted metadata (`--load-info-json`), so
 * a carousel's videos cost no further requests to the platform. Saved as
 * `<dir>/<stem>.<ext>`.
 */
export async function downloadFromInfo(info: YtInfo, dir: string, stem: string): Promise<MediaItem | Omit<DownloadFail, 'dir'>> {
  const { ytdlp, ffmpeg } = await prepareTools();
  const cookies = await prepareCookies();
  const infoFile = path.join(dir, `${stem}.load.json`);
  await writeFile(infoFile, JSON.stringify(info), 'utf8');

  const { code, stderr } = await run(ytdlp, [
    '--load-info-json', infoFile,
    '-o', path.join(dir, `${stem}.%(ext)s`),
    ...downloadArgs(ffmpeg, cookies),
  ]);

  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.startsWith(`${stem}.`));
  const [item] = classifyFiles(names.map((n) => path.join(dir, n)));
  if (!item) return failureReason(code, stderr);

  if (item.kind === 'video') {
    if (info.width) item.width = info.width;
    if (info.height) item.height = info.height;
    if (info.duration) item.duration = Math.round(info.duration);
    await enrichVideoDimensions([item], ffmpeg);
  }
  return item;
}

// Fill in width/height/duration for each video from the sibling
// <name>.info.json yt-dlp wrote (--write-info-json). Best-effort: a missing or
// unparseable sidecar just leaves the video without dimensions.
async function enrichVideoDimensions(items: MediaItem[], ffmpeg: string | null): Promise<void> {
  for (const it of items) {
    if (it.kind !== 'video') continue;
    const infoPath = it.path.replace(/\.[^.]+$/, '.info.json');
    try {
      const meta = JSON.parse(await readFile(infoPath, 'utf8')) as { width?: number; height?: number; duration?: number };
      if (meta.width) it.width = meta.width;
      if (meta.height) it.height = meta.height;
      if (meta.duration) it.duration = Math.round(meta.duration);
    } catch { /* no usable sidecar */ }

    // Generic sites often report no dimensions; read them from the file itself
    // so Telegram doesn't fall back to a square preview.
    if ((!it.width || !it.height) && ffmpeg) {
      const { stderr } = await run(ffmpeg, ['-hide_banner', '-i', it.path]);
      const probed = parseFfmpegProbe(stderr);
      it.width ??= probed.width;
      it.height ??= probed.height;
      it.duration ??= probed.duration;
    }
  }
}

export async function cleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
