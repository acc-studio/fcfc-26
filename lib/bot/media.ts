// Pure mapping from downloaded file paths to the Telegram media kind used to
// send each one. yt-dlp gives us files; this decides sendVideo vs sendPhoto vs
// sendAnimation (and drops sidecar files like .json/.txt thumbnails).

import path from 'node:path';

export type MediaKind = 'video' | 'photo' | 'animation';

export interface MediaItem {
  path: string;
  kind: MediaKind;
  // Optional video dimensions/length (from yt-dlp metadata). Passing these to
  // Telegram makes videos preview with the correct aspect ratio instead of a
  // square fallback.
  width?: number;
  height?: number;
  duration?: number;
}

const BY_EXT: Record<string, MediaKind> = {
  '.mp4': 'video', '.mov': 'video', '.mkv': 'video', '.webm': 'video', '.m4v': 'video',
  '.jpg': 'photo', '.jpeg': 'photo', '.png': 'photo', '.webp': 'photo', '.heic': 'photo',
  '.gif': 'animation',
};

export interface VideoDims {
  width?: number;
  height?: number;
  duration?: number;
}

/**
 * Pull a video's display dimensions and length out of `ffmpeg -i` stderr — the
 * fallback when yt-dlp's metadata doesn't report them (common for generic
 * sites). A ±90° rotation (portrait phone footage stored landscape) swaps
 * width/height so the preview matches what viewers actually see.
 */
export function parseFfmpegProbe(stderr: string): VideoDims {
  const out: VideoDims = {};

  const dims = /Video:[^\n]*?(\d{2,5})x(\d{2,5})(?=[\s,[])/.exec(stderr);
  if (!dims) return out;
  let width = Number(dims[1]);
  let height = Number(dims[2]);
  if (/rotation of -?(90|270)(\.0+)? degrees/.test(stderr)) [width, height] = [height, width];
  out.width = width;
  out.height = height;

  const dur = /Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  if (dur) out.duration = Math.round(Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]));

  return out;
}

export function classifyFiles(paths: string[]): MediaItem[] {
  const items: MediaItem[] = [];
  for (const p of paths) {
    const kind = BY_EXT[path.extname(p).toLowerCase()];
    if (kind) items.push({ path: p, kind });
  }
  return items;
}
