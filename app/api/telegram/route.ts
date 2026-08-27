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

// Reaction emojis must come from Telegram's allowed set (⚠️ is not in it).
const REACT_TOO_BIG = '🐳';
const REACT_FAILED = '🤷';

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

async function signalFailure(chatId: number, messageId: number, emoji: string, text: string): Promise<void> {
  const reacted = await react(chatId, messageId, emoji);
  if (!reacted) await sendText(chatId, text, messageId);
}

async function convertOne(chatId: number, messageId: number, url: string): Promise<void> {
  const res = await download(url);
  try {
    if (res.ok) {
      const posted = await postMedia(chatId, messageId, res.items);
      if (!posted) await signalFailure(chatId, messageId, REACT_FAILED, "Couldn't send that one.");
    } else if (res.reason === 'too-big') {
      await signalFailure(chatId, messageId, REACT_TOO_BIG, 'That video is over 50 MB — too big for me to re-upload.');
    } else {
      await signalFailure(chatId, messageId, REACT_FAILED, "Couldn't fetch media from that link.");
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
      `[tg] update=${update.update_id} chat=${message.chat.id} type=${message.chat.type} from_bot=${!!message.from?.is_bot} ` +
      `allowed=${chatAllowed(message.chat)} text=${JSON.stringify((message.text ?? message.caption ?? '').slice(0, 80))} ` +
      `links=${links.length} -> ${actionable ? 'convert' : 'skip'}`,
    );

    // Always ack fast; do the heavy lifting after the response is sent.
    if (actionable) after(handleMessage(message));
  }

  return new Response('ok');
}

// Lightweight health check + secret-gated diagnostics (Telegram only POSTs).
//   ?probe=<secret>            -> tool paths / existence / yt-dlp --version
//   ?probe=<secret>&url=<url>  -> also run a synchronous download and report it
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const probe = url.searchParams.get('probe');
  if (!process.env.TELEGRAM_WEBHOOK_SECRET || probe !== process.env.TELEGRAM_WEBHOOK_SECRET) {
    return Response.json({ ok: true, bot: 'media-converter' });
  }

  const { existsSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const path = (await import('node:path')).default;
  const ffmpegPath = (await import('ffmpeg-static')).default;

  const ytdlp = process.env.YTDLP_PATH
    ?? path.join(process.cwd(), 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

  const ffmpegCandidates = [
    process.env.FFMPEG_PATH,
    ffmpegPath ?? undefined,
    path.join(process.cwd(), 'node_modules', 'ffmpeg-static', 'ffmpeg'),
    path.join(process.cwd(), 'bin', 'ffmpeg'),
  ].filter((c): c is string => Boolean(c)).map((c) => ({ path: c, exists: existsSync(c) }));

  const diag: Record<string, unknown> = {
    platform: process.platform,
    cwd: process.cwd(),
    ytdlp: { path: ytdlp, exists: existsSync(ytdlp) },
    ffmpegCandidates,
  };
  try {
    const v = spawnSync(ytdlp, ['--version'], { encoding: 'utf8', timeout: 15000 });
    diag.ytdlpVersion = { status: v.status, stdout: (v.stdout || '').trim(), stderr: (v.stderr || '').trim().slice(-300), error: v.error?.message };
  } catch (e) {
    diag.ytdlpVersion = { threw: (e as Error).message };
  }

  const target = url.searchParams.get('url');
  if (target) {
    try {
      const res = await download(target);
      diag.download = res.ok
        ? { ok: true, items: res.items.map((i) => ({ kind: i.kind, path: i.path })) }
        : { ok: false, reason: res.reason, detail: res.detail };
      const postTo = url.searchParams.get('post');
      if (res.ok && postTo) {
        diag.posted = await postMedia(Number(postTo), 0, res.items);
      }
      await cleanup(res.dir);
    } catch (e) {
      diag.download = { threw: (e as Error).message, stack: (e as Error).stack?.split('\n').slice(0, 4) };
    }
  }

  return Response.json(diag);
}
