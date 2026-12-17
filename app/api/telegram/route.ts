// Telegram webhook for the media-converter bot.
//
// Telegram POSTs every group message here (privacy mode is disabled on the
// bot). We detect links, and — after acking fast so Telegram never times out
// and retries — download each one (yt-dlp, plus direct photo fetches for
// Instagram/Reddit) and re-post it as native media, replied to the original.
// Instagram/Reddit posts carry the opening of their caption; otherwise all
// feedback is emoji only (reactions, or a 🍪 reply for login problems).

import { after } from 'next/server';
import { extractLinks, hasEmbeddedVideo, type DetectedLink, type TgMessage } from '@/lib/bot/links';
import { cleanup } from '@/lib/bot/ytdlp';
import { fetchPost } from '@/lib/bot/fetch-post';
import { postMedia, react, replyEmoji } from '@/lib/bot/telegram-media';

export const runtime = 'nodejs';
export const maxDuration = 300;

// Reactions must come from Telegram's fixed allowed set (no 💙 or ❗ — see
// ReactionTypeEmoji in the Bot API docs), so these are the closest allowed.
const REACT_QUIET = '🤷'; // too large / nothing to fetch: expected, low-noise
const REACT_ERROR = '🤨'; // genuine failure
// Login rejected: YTDLP_COOKIES needs refreshing. 🍪 is not an allowed reaction,
// so this one is sent as a reply.
const REPLY_COOKIES = '🍪';
const REACT_ALREADY_HAVE = '❤'; // message already carries the video

// In-memory de-dupe of update_ids. We ack 200 unconditionally so Telegram won't
// retry, but a rare double-delivery to two warm instances is still cheap to
// guard against. Bounded so it can't grow without limit.
const seen = new Set<number>();
const remember = (id: number): boolean => {
  if (seen.has(id)) return false;
  seen.add(id);
  if (seen.size > 1000) seen.clear();
  return true;
};

// Private chats (DMs) are always allowed. For groups, an optional allowlist
// (TG_ALLOWED_CHAT_IDS, comma-separated) restricts which groups the bot acts
// in; empty/unset ⇒ any group. The webhook secret still gates the endpoint.
function chatAllowed(chat: { id: number; type?: string }): boolean {
  if (chat.type === 'private') return true;
  const raw = process.env.TG_ALLOWED_CHAT_IDS?.trim();
  if (!raw) return true;
  return raw.split(',').map((s) => s.trim()).includes(String(chat.id));
}

async function convertOne(chatId: number, messageId: number, link: DetectedLink): Promise<void> {
  const res = await fetchPost(link);
  try {
    if (res.ok) {
      const posted = await postMedia(chatId, messageId, res.items, res.caption);
      if (!posted) await react(chatId, messageId, REACT_ERROR);
      return;
    }
    // The reaction only says *that* it failed; keep the why for the Vercel logs.
    console.error(`[tg] ${link.platform} failed (${res.reason}) ${link.url}: ${res.detail ?? 'no detail'}`);
    if (res.reason === 'too-big') {
      await react(chatId, messageId, REACT_QUIET);
      return;
    }
    // A generic website usually just has no video — any other failure there is
    // the normal case, so stay silent rather than reacting to every link.
    if (link.platform === 'generic') return;
    if (res.reason === 'auth') {
      await replyEmoji(chatId, messageId, REPLY_COOKIES);
      return;
    }
    await react(chatId, messageId, res.reason === 'unsupported' ? REACT_QUIET : REACT_ERROR);
  } finally {
    await cleanup(res.dir);
  }
}

async function handleMessage(message: TgMessage, links: DetectedLink[]): Promise<void> {
  // A share that already attached the video (TikTok's app does this) would
  // just be posted twice — acknowledge it instead of converting.
  if (hasEmbeddedVideo(message)) {
    await react(message.chat.id, message.message_id, REACT_ALREADY_HAVE);
    return;
  }
  for (const link of links) {
    try {
      await convertOne(message.chat.id, message.message_id, link);
    } catch (e) {
      console.error(`convert failed for ${link.url}:`, e);
    }
  }
}

interface Update {
  update_id: number;
  message?: TgMessage & { from?: { is_bot?: boolean } };
}

export async function POST(req: Request): Promise<Response> {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || req.headers.get('x-telegram-bot-api-secret-token') !== secret) {
    return new Response('unauthorized', { status: 401 });
  }

  let update: Update;
  try {
    update = await req.json();
  } catch {
    return new Response('bad request', { status: 400 });
  }

  const message = update.message;
  if (message) {
    const links = extractLinks(message);
    const actionable =
      typeof update.update_id === 'number' &&
      remember(update.update_id) &&
      !message.from?.is_bot &&
      chatAllowed(message.chat) &&
      links.length > 0;

    console.log(
      `[tg] update=${update.update_id} chat=${message.chat.id} type=${message.chat.type} ` +
      `links=${links.map((l) => l.platform).join(',') || 0} embedded=${hasEmbeddedVideo(message)} ` +
      `-> ${actionable ? 'handle' : 'skip'}`,
    );

    // Always ack fast; do the heavy lifting after the response is sent.
    if (actionable) after(handleMessage(message, links));
  }

  return new Response('ok');
}

// Lightweight health check for manual verification (Telegram only ever POSTs).
export function GET(): Response {
  return Response.json({ ok: true, bot: 'media-converter' });
}
