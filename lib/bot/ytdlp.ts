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
import { classifyFiles, type MediaItem } from './media';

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
    const val = process.env.YTDLP_COOKIES;
    if (!val) return null;
    // Accept either a raw Netscape cookie jar (has tabs/newlines) or, to fit
    // Vercel's env-var size limit cleanly, a base64-encoded one.
    const content = /[\n\t]/.test(val) ? val : Buffer.from(val, 'base64').toString('utf8');
    const file = path.join(os.tmpdir(), 'bot-cookies.txt');
    await writeFile(file, content, 'utf8');
    return file;
  })());
}

interface RunResult { code: number | null; stderr: string; }
function run(bin: string, args: string[]): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.stdout.on('data', () => {});
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, RUN_TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stderr: stderr + '\n' + e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stderr }); });
  });
}

const tail = (s: string, n = 400) => s.trim().split('\n').slice(-4).join('\n').slice(-n);

const safeHost = (u: string): string => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };

/**
 * Download the media behind `url` into a fresh temp directory. The caller owns
 * the returned `dir` and must `cleanup(dir)` once uploads are done.
 */
export async function download(url: string): Promise<DownloadResult> {
  const { ytdlp, ffmpeg } = await prepareTools();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dl-'));

  // YouTube is the exception: sending account cookies forces yt-dlp onto the
  // web clients (which YouTube now gates behind a proof-of-origin token →
  // "No video formats found") and makes it skip the tv/android_vr clients that
  // still work without one. So for YouTube we deliberately go cookie-less.
  const isYouTube = /(?:^|\.)(youtube\.com|youtu\.be)$/i.test(safeHost(url));
  const cookies = isYouTube ? null : await prepareCookies();

  const args = [
    url,
    '-o', path.join(dir, '%(autonumber)03d.%(ext)s'),
    '--no-progress', '--no-warnings', '--no-part',
    '--playlist-items', `1-${MAX_ITEMS}`,
    '--max-filesize', MAX_BYTES,
    '--write-info-json',
    // Prefer mp4/m4a so the result plays inline in Telegram, but don't *fail*
    // when a platform only offers webm — just take the best available.
    '-S', 'ext:mp4:m4a,res,br',
    '--merge-output-format', 'mp4',
    '--restrict-filenames',
    '--retries', '3', '--socket-timeout', '20',
    // YouTube withholds formats from datacenter IPs on the default web client
    // ("No video formats found"); these clients are the most reliable from
    // cloud hosts. Scoped to youtube, so it's a no-op for other extractors.
    '--extractor-args', 'youtube:player_client=android_vr,tv,web_safari,default',
    ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
    ...(cookies ? ['--cookies', cookies] : []),
  ];

  const { code, stderr } = await run(ytdlp, args);

  const names = await readdir(dir).catch(() => [] as string[]);
  const files = names.sort().map((f) => path.join(dir, f));
  const items = classifyFiles(files);

  if (items.length) {
    await enrichVideoDimensions(items);
    return { ok: true, items, dir };
  }

  if (/max.?filesize|larger than|too large|aborting due to/i.test(stderr)) {
    return { ok: false, reason: 'too-big', dir };
  }
  if (/authentication|log ?in required|login required|account|cookies|rate.?limit|blocked|403|429/i.test(stderr)) {
    return { ok: false, reason: 'auth', detail: tail(stderr), dir };
  }
  if (code !== 0) return { ok: false, reason: 'error', detail: tail(stderr), dir };
  return { ok: false, reason: 'unsupported', dir };
}

// Fill in width/height/duration for each video from the sibling
// <name>.info.json yt-dlp wrote (--write-info-json). Best-effort: a missing or
// unparseable sidecar just leaves the video without dimensions.
async function enrichVideoDimensions(items: MediaItem[]): Promise<void> {
  for (const it of items) {
    if (it.kind !== 'video') continue;
    const infoPath = it.path.replace(/\.[^.]+$/, '.info.json');
    try {
      const meta = JSON.parse(await readFile(infoPath, 'utf8')) as { width?: number; height?: number; duration?: number };
      if (meta.width) it.width = meta.width;
      if (meta.height) it.height = meta.height;
      if (meta.duration) it.duration = Math.round(meta.duration);
    } catch { /* no usable sidecar */ }
  }
}

export async function cleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
