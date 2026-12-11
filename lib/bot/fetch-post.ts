// One entry point for turning a detected link into local media + a caption.
// Instagram and Reddit go through their own planners (so photos, albums and
// captions work); every other platform uses the plain yt-dlp download.
// Server-only. The caller owns the returned `dir` and must clean it up.

import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DetectedLink } from './links';
import type { MediaItem } from './media';
import { planInstagram } from './instagram';
import { planReddit, type RemoteMedia } from './reddit';
import { download, downloadFromInfo, extractInfo, type DownloadResult } from './ytdlp';

// Telegram's limits for a photo sent by a bot: 10 MB, width + height ≤ 10000,
// aspect ratio ≤ 20. Other files (clips) may be up to 50 MB.
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const FILE_MAX_BYTES = 50 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;

const EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/webp': '.webp',
  'image/gif': '.gif', 'video/mp4': '.mp4',
};

function photoFits(c: { width?: number; height?: number }): boolean {
  if (!c.width || !c.height) return true; // unknown — try it, the byte cap still applies
  return c.width + c.height <= 10_000 && Math.max(c.width, c.height) / Math.min(c.width, c.height) <= 20;
}

/**
 * Fetch the first candidate URL that Telegram will accept into
 * `<dir>/<stem>.<ext>`. Photos fall back to smaller renditions when the
 * original is too large. Returns null if none could be fetched.
 */
async function fetchRemote(media: RemoteMedia, dir: string, stem: string): Promise<MediaItem | null> {
  const isPhoto = media.kind === 'photo';
  const maxBytes = isPhoto ? PHOTO_MAX_BYTES : FILE_MAX_BYTES;
  for (const c of media.candidates) {
    if (isPhoto && !photoFits(c)) continue;
    try {
      const res = await fetch(c.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) continue;
      const declared = Number(res.headers.get('content-length') ?? 0);
      if (declared > maxBytes) { await res.body?.cancel(); continue; }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes || buf.length === 0) continue;

      const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      const urlExt = path.extname(new URL(c.url).pathname).toLowerCase();
      const ext = EXT_BY_TYPE[type] ?? (urlExt || (isPhoto ? '.jpg' : '.mp4'));
      const file = path.join(dir, `${stem}${ext}`);
      await writeFile(file, buf);
      return {
        path: file,
        kind: media.kind,
        ...(media.kind === 'video' && c.width && c.height ? { width: c.width, height: c.height } : {}),
      };
    } catch (e) {
      console.warn(`media fetch failed (${c.url.slice(0, 80)}):`, (e as Error).message);
    }
  }
  return null;
}

const stemOf = (i: number) => String(i + 1).padStart(3, '0');

async function fetchInstagram(url: string): Promise<DownloadResult> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ig-'));
  const meta = await extractInfo(url, 20);
  if (!meta.ok) return { ...meta, dir };

  const { caption, slides } = planInstagram(meta.info);
  // Slides download in parallel but keep the album's order.
  const results = await Promise.all(slides.map((slide, i) =>
    slide.kind === 'photo'
      ? fetchRemote(slide.media, dir, stemOf(i))
      : downloadFromInfo(slide.info, dir, stemOf(i)),
  ));

  const items = results.filter((r): r is MediaItem => Boolean(r && 'path' in r));
  if (items.length) return { ok: true, items, dir, caption };

  // Nothing usable: report the most telling failure (a too-big video beats a
  // generic one), else treat the post as having no media.
  const fails = results.filter((r) => r && !('path' in r)) as Exclude<(typeof results)[number], MediaItem | null>[];
  const fail = fails.find((f) => f.reason === 'too-big') ?? fails[0];
  return fail ? { ...fail, dir } : { ok: false, reason: 'unsupported', dir };
}

async function fetchReddit(url: string): Promise<DownloadResult> {
  const plan = await planReddit(url);

  if (plan.type === 'media') {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'rd-'));
    const results = await Promise.all(plan.media.map((m, i) => fetchRemote(m, dir, stemOf(i))));
    const items = results.filter((r): r is MediaItem => Boolean(r));
    if (items.length) return { ok: true, items, dir, caption: plan.caption };
    return { ok: false, reason: 'error', detail: 'no reddit media could be fetched', dir };
  }

  // A video or external link: yt-dlp as before, now with the post's caption.
  const res = await download(url);
  return res.ok && plan.caption ? { ...res, caption: plan.caption } : res;
}

/** Download what `link` points at, with a caption where the platform has one. */
export function fetchPost(link: DetectedLink): Promise<DownloadResult> {
  if (link.platform === 'instagram') return fetchInstagram(link.url);
  if (link.platform === 'reddit') return fetchReddit(link.url);
  return download(link.url);
}
