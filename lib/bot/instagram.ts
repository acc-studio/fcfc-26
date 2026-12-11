// Instagram posts: albums (carousels) of photos and videos, plus the caption
// under the sharer's username in bold.
//
// yt-dlp extracts the whole post — every carousel slide and the caption — but
// only *downloads* videos; a photo slide comes back with no formats and its
// image sizes listed as thumbnails. planInstagram() turns that metadata into a
// per-slide plan: videos are downloaded by yt-dlp from the same metadata (no
// second request to Instagram), photos are fetched straight from the CDN.
// Pure and unit-tested.

import { firstSentences, formatCaption } from './caption';
import type { RemoteMedia } from './reddit';

// Instagram carousels hold at most 20 slides.
const MAX_ITEMS = 20;

/** The parts of yt-dlp's info JSON (`-J`) we read. */
export interface YtInfo {
  _type?: string;
  description?: string | null;
  // yt-dlp puts the Instagram username in `channel` (`uploader` is the
  // display name).
  channel?: string | null;
  entries?: (YtInfo | null)[];
  formats?: unknown[];
  thumbnails?: { url?: string; width?: number; height?: number }[];
  width?: number;
  height?: number;
  duration?: number;
}

export type Slide =
  | { kind: 'video'; info: YtInfo }
  | { kind: 'photo'; media: RemoteMedia };

export interface InstagramPlan {
  caption: string; // Telegram HTML (see formatCaption); '' for none
  slides: Slide[];
}

function photoOf(info: YtInfo): RemoteMedia | null {
  const candidates = (info.thumbnails ?? [])
    .filter((t): t is { url: string; width?: number; height?: number } => Boolean(t.url))
    // yt-dlp lists sizes smallest-first; keep that order among equals so the
    // later (preferred) entry wins after reversing.
    .map((t, i) => ({ ...t, i }))
    .sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0) || b.i - a.i)
    .map(({ url, width, height }) => ({ url, width, height }));
  return candidates.length ? { kind: 'photo', candidates } : null;
}

export function planInstagram(info: YtInfo): InstagramPlan {
  const entries = (info._type === 'playlist' ? info.entries ?? [] : [info])
    .filter((e): e is YtInfo => Boolean(e))
    .slice(0, MAX_ITEMS);

  const slides: Slide[] = [];
  for (const entry of entries) {
    if (entry.formats?.length) {
      slides.push({ kind: 'video', info: entry });
      continue;
    }
    const photo = photoOf(entry);
    if (photo) slides.push({ kind: 'photo', media: photo });
  }

  const captionText = info.description ?? entries.find((e) => e.description)?.description;
  const username = info.channel ?? entries.find((e) => e.channel)?.channel;
  return { caption: formatCaption(username, firstSentences(captionText)), slides };
}
