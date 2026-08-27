// Telegram webhook for the media-converter bot.
//
// Telegram POSTs every group message here (privacy mode is disabled on the
// bot). We detect supported links, and — after acking fast so Telegram never
// times out and retries — download each one with yt-dlp and re-post it as
// native media, replied to the original. Failures surface as a single reaction
// (falling back to a terse reply if the group blocks bot reactions).

import { after } from 'next/server';
import { extractLinks, type TgMessage } from '@/lib/bot/links';
import { download, cleanup } from '@/lib/bot/ytdlp';
import { postMedia, react, sendText } from '@/lib/bot/telegram-media';

export const runtime = 'nodejs';
export const maxDuration = 300;

// A too-large or unsupported link is an expected, low-noise outcome: a quiet
// shrug reaction (must be from Telegram's allowed reaction set). A genuine
// error (auth/cookies, or anything unexpected) gets a prominent text reply so
// it's actionable — ❗ isn't a valid reaction, so it can only live in text.
const REACT_QUIET = '🤷';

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

async function convertOne(chatId: number, messageId: number, url: string): Promise<void> {
  const res = await download(url);
  try {
    if (res.ok) {
      const posted = await postMedia(chatId, messageId, res.items);
      if (!posted) await sendText(chatId, '❗ Got the media but Telegram rejected the upload.', messageId);
      return;
    }
    switch (res.reason) {
      case 'too-big':
      case 'unsupported':
        await react(chatId, messageId, REACT_QUIET);
        break;
      case 'auth':
        await sendText(chatId, '❗ Could not fetch this — the site needs a fresh login (my cookies may have expired).', messageId);
        break;
      default:
        await sendText(chatId, '❗ Could not fetch media from that link.', messageId);
    }
  } finally {
    await cleanup(res.dir);
  }
}

async function handleMessage(message: TgMessage): Promise<void> {
  const links = extractLinks(message);
  for (const { url } of links) {
    try {
      await convertOne(message.chat.id, message.message_id, url);
    } catch (e) {
      console.error(`convert failed for ${url}:`, e);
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
      `links=${links.length} -> ${actionable ? 'convert' : 'skip'}`,
    );

    // Always ack fast; do the heavy lifting after the response is sent.
    if (actionable) after(handleMessage(message));
  }

  return new Response('ok');
}

// Lightweight health check + secret-gated, download-only diagnostics.
//   ?probe=<secret>&url=<url>  -> run download() and report the outcome
export async function GET(req: Request): Promise<Response> {
  const u = new URL(req.url);
  const probe = u.searchParams.get('probe');
  const target = u.searchParams.get('url');
  if (!process.env.TELEGRAM_WEBHOOK_SECRET || probe !== process.env.TELEGRAM_WEBHOOK_SECRET || !target) {
    return Response.json({ ok: true, bot: 'media-converter' });
  }
  try {
    const res = await download(target);
    const out = res.ok
      ? { ok: true, items: res.items.map((i) => ({ kind: i.kind, width: i.width, height: i.height, duration: i.duration })) }
      : { ok: false, reason: res.reason, detail: res.detail };
    await cleanup(res.dir);
    return Response.json(out);
  } catch (e) {
    return Response.json({ threw: (e as Error).message });
  }
}
