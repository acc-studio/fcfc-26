// Reddit posts: pictures, galleries and the post's title as a caption, under
// the subreddit's name in bold.
//
// yt-dlp only understands Reddit *videos* — an image post or gallery yields
// nothing — so we read the post's own JSON (the same endpoint yt-dlp uses,
// with the same login cookie jar) and pick the media out ourselves. Videos and
// external links are handed back to yt-dlp. parseRedditPost() is pure and
// unit-tested; the rest is thin I/O.

import { firstSentences, formatCaption } from './caption';
import { cookieHeader, cookieJarText } from './cookies';
import type { MediaKind } from './media';

// Reddit galleries allow 20 images; Telegram albums hold 10, so this is at
// most two albums.
const MAX_ITEMS = 20;
// Reddit's API asks for a descriptive, unique User-Agent.
const USER_AGENT = 'fcfc-media-bot/1.0 (Telegram group media converter)';

/** One downloadable photo/clip, with candidate URLs from best to smallest. */
export interface RemoteMedia {
  kind: MediaKind;
  candidates: { url: string; width?: number; height?: number }[];
}

export type MediaPlan =
  // `caption` is Telegram HTML (see formatCaption); '' for none.
  | { type: 'media'; caption: string; media: RemoteMedia[] }
  // Not something we fetch ourselves (a video, an external link…): let yt-dlp
  // try the original URL, and still attach the caption if it succeeds.
  | { type: 'ytdlp'; caption: string };

// --- the bits of Reddit's post JSON we read --------------------------------

interface RImage { u?: string; gif?: string; mp4?: string; x?: number; y?: number; }
interface RMeta { status?: string; e?: string; m?: string; s?: RImage; p?: RImage[]; }
interface RPreviewImage { url?: string; width?: number; height?: number; }
interface RPreview {
  source?: RPreviewImage;
  resolutions?: RPreviewImage[];
  variants?: { mp4?: { source?: RPreviewImage } };
}
export interface RedditPost {
  title?: string;
  subreddit?: string;
  subreddit_name_prefixed?: string;
  url?: string;
  url_overridden_by_dest?: string;
  post_hint?: string;
  is_video?: boolean;
  is_gallery?: boolean;
  gallery_data?: { items?: { media_id?: string }[] };
  media_metadata?: Record<string, RMeta>;
  preview?: { images?: RPreview[] };
  crosspost_parent_list?: RedditPost[];
}

const IMAGE_URL = /^https?:\/\/(?:i\.redd\.it|preview\.redd\.it|i\.imgur\.com)\/[^?#]+\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i;
const isGifUrl = (u: string) => /\.gif(?:[?#]|$)/i.test(u);

const bySizeDesc = (a: { width?: number }, b: { width?: number }) => (b.width ?? 0) - (a.width ?? 0);

function galleryMedia(post: RedditPost): RemoteMedia[] {
  const out: RemoteMedia[] = [];
  for (const item of post.gallery_data?.items ?? []) {
    const meta = item.media_id ? post.media_metadata?.[item.media_id] : undefined;
    if (!meta || meta.status !== 'valid' || !meta.s) continue;
    const s = meta.s;
    if (meta.e === 'AnimatedImage') {
      if (s.mp4) out.push({ kind: 'video', candidates: [{ url: s.mp4, width: s.x, height: s.y }] });
      else if (s.gif) out.push({ kind: 'animation', candidates: [{ url: s.gif, width: s.x, height: s.y }] });
      continue;
    }
    if (meta.e !== 'Image' || !s.u) continue;
    const previews = (meta.p ?? [])
      .filter((p): p is RImage & { u: string } => Boolean(p.u))
      .map((p) => ({ url: p.u, width: p.x, height: p.y }))
      .sort(bySizeDesc);
    out.push({ kind: 'photo', candidates: [{ url: s.u, width: s.x, height: s.y }, ...previews] });
  }
  return out;
}

function singleImage(post: RedditPost): RemoteMedia | null {
  const direct = post.url_overridden_by_dest ?? post.url ?? '';
  const preview = post.preview?.images?.[0];
  if (!IMAGE_URL.test(direct) && post.post_hint !== 'image') return null;

  if (isGifUrl(direct)) {
    // Reddit transcodes GIFs to MP4, which Telegram plays far better.
    const mp4 = preview?.variants?.mp4?.source;
    if (mp4?.url) return { kind: 'video', candidates: [{ url: mp4.url, width: mp4.width, height: mp4.height }] };
    return { kind: 'animation', candidates: [{ url: direct }] };
  }

  const candidates: RemoteMedia['candidates'] = [];
  const src = preview?.source;
  if (IMAGE_URL.test(direct)) candidates.push({ url: direct, width: src?.width, height: src?.height });
  if (src?.url) candidates.push({ url: src.url, width: src.width, height: src.height });
  for (const r of [...(preview?.resolutions ?? [])].sort(bySizeDesc)) {
    if (r.url) candidates.push({ url: r.url, width: r.width, height: r.height });
  }
  return candidates.length ? { kind: 'photo', candidates } : null;
}

/** Decide what to post for a Reddit post's JSON `data` object. */
export function parseRedditPost(post: RedditPost): MediaPlan {
  // The subreddit it was posted to (for a crosspost, the crossposting one).
  const sub = post.subreddit_name_prefixed ?? (post.subreddit ? `r/${post.subreddit}` : '');
  const caption = formatCaption(sub, firstSentences(post.title));
  // A crosspost carries its media on the original post.
  const source = post.crosspost_parent_list?.[0] ?? post;

  if (source.is_video) return { type: 'ytdlp', caption };
  if (source.is_gallery) {
    const media = galleryMedia(source).slice(0, MAX_ITEMS);
    return media.length ? { type: 'media', caption, media } : { type: 'ytdlp', caption };
  }
  const image = singleImage(source);
  return image ? { type: 'media', caption, media: [image] } : { type: 'ytdlp', caption };
}

// --- I/O -------------------------------------------------------------------

/** The base-36 post id in a Reddit URL, or null (e.g. an unresolved share link). */
export function redditPostId(url: string): string | null {
  const u = new URL(url);
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'redd.it') return /^\/([a-z0-9]+)\/?$/i.exec(u.pathname)?.[1] ?? null;
  return /\/(?:comments|gallery)\/([a-z0-9]+)/i.exec(u.pathname)?.[1] ?? null;
}

function headers(url: string): Record<string, string> {
  const cookie = cookieHeader(cookieJarText(), url);
  return { 'user-agent': USER_AGENT, accept: 'application/json', ...(cookie ? { cookie } : {}) };
}

// A share link (/r/{sub}/s/{code}) redirects to the real permalink.
async function resolveShareLink(url: string): Promise<string> {
  const res = await fetch(url, { redirect: 'manual', headers: headers(url) });
  const loc = res.headers.get('location');
  return loc ? new URL(loc, url).toString() : url;
}

/**
 * Work out what to post for a Reddit link. Direct image links need no lookup;
 * anything we can't read (blocked, deleted, a v.redd.it video) falls back to
 * yt-dlp without a caption, exactly as before.
 */
export async function planReddit(url: string): Promise<MediaPlan> {
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  if (host === 'i.redd.it' && IMAGE_URL.test(url)) {
    return { type: 'media', caption: '', media: [{ kind: isGifUrl(url) ? 'animation' : 'photo', candidates: [{ url }] }] };
  }
  if (host === 'v.redd.it') return { type: 'ytdlp', caption: '' };

  try {
    const permalink = /\/s\/[^/]+/.test(u.pathname) ? await resolveShareLink(url) : url;
    const id = redditPostId(permalink);
    if (!id) return { type: 'ytdlp', caption: '' };

    const api = `https://www.reddit.com/comments/${id}.json?raw_json=1`;
    const res = await fetch(api, { headers: headers(api) });
    if (!res.ok) {
      console.warn(`reddit json ${res.status} for ${id}`);
      return { type: 'ytdlp', caption: '' };
    }
    const body = (await res.json()) as { data?: { children?: { data?: RedditPost }[] } }[];
    const post = body?.[0]?.data?.children?.[0]?.data;
    return post ? parseRedditPost(post) : { type: 'ytdlp', caption: '' };
  } catch (e) {
    console.warn(`reddit lookup failed for ${url}:`, (e as Error).message);
    return { type: 'ytdlp', caption: '' };
  }
}
