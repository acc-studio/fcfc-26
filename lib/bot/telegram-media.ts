// Telegram Bot API senders for the media converter. Server-only.
//
// Uploads local files via multipart (the reliable path up to Telegram's 50 MB
// bot limit) rather than passing source URLs, which Telegram caps at ~20 MB and
// often can't fetch from the platforms' CDNs. postMedia() is the single entry
// point the webhook calls; the rest are thin API helpers.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { MediaItem } from './media';

const API = (method: string) =>
  `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`;

// A Telegram media group holds 2–10 items; photos and videos may mix, but
// animations (GIFs) cannot be grouped and are sent on their own.
const GROUP_MAX = 10;

async function asFile(p: string): Promise<File> {
  const buf = await readFile(p);
  return new File([buf], path.basename(p));
}

const replyField = (replyTo?: number): Record<string, string> =>
  replyTo ? { reply_parameters: JSON.stringify({ message_id: replyTo, allow_sending_without_reply: true }) } : {};

async function postForm(method: string, fields: Record<string, string>, files: Record<string, File> = {}): Promise<boolean> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  for (const [k, f] of Object.entries(files)) fd.set(k, f, f.name);
  const res = await fetch(API(method), { method: 'POST', body: fd });
  if (res.ok) return true;
  console.warn(`telegram ${method} failed (${res.status}): ${await res.text().catch(() => '')}`);
  return false;
}

async function postJson(method: string, body: Record<string, unknown>): Promise<boolean> {
  const res = await fetch(API(method), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.ok) return true;
  console.warn(`telegram ${method} failed (${res.status}): ${await res.text().catch(() => '')}`);
  return false;
}

/**
 * A single emoji reaction on a message — the bot's main feedback channel. The
 * emoji must be in the Bot API's fixed ReactionTypeEmoji set.
 */
export function react(chatId: number, messageId: number, emoji: string): Promise<boolean> {
  return postJson('setMessageReaction', {
    chat_id: chatId,
    message_id: messageId,
    reaction: [{ type: 'emoji', emoji }],
  });
}

/**
 * Reply to a message with a lone emoji, silently. For signals whose emoji
 * Telegram does not allow as a reaction.
 */
export function replyEmoji(chatId: number, messageId: number, emoji: string): Promise<boolean> {
  return postJson('sendMessage', {
    chat_id: chatId,
    text: emoji,
    disable_notification: true,
    reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
  });
}

const SINGLE_METHOD = { video: 'sendVideo', photo: 'sendPhoto', animation: 'sendAnimation' } as const;
const SINGLE_FIELD = { video: 'video', photo: 'photo', animation: 'animation' } as const;

// Dimension fields Telegram uses to render a video's preview at the right
// aspect ratio (without them it shows a square placeholder).
function videoDims(item: MediaItem): Record<string, string> {
  const d: Record<string, string> = {};
  if (item.width) d.width = String(item.width);
  if (item.height) d.height = String(item.height);
  if (item.duration) d.duration = String(item.duration);
  return d;
}

async function sendSingle(chatId: number, item: MediaItem, replyTo?: number, caption?: string): Promise<boolean> {
  const extra: Record<string, string> = item.kind === 'video' ? { supports_streaming: 'true', ...videoDims(item) } : {};
  return postForm(
    SINGLE_METHOD[item.kind],
    { chat_id: String(chatId), ...extra, ...(caption ? { caption, parse_mode: 'HTML' } : {}), ...replyField(replyTo) },
    { [SINGLE_FIELD[item.kind]]: await asFile(item.path) },
  );
}

async function sendGroup(chatId: number, items: MediaItem[], replyTo?: number, caption?: string): Promise<boolean> {
  // An album's caption is the first item's caption; Telegram shows it under
  // the whole group.
  const media = items.map((it, i) => ({
    type: it.kind === 'video' ? 'video' : 'photo',
    media: `attach://f${i}`,
    ...(it.kind === 'video' ? videoDims(it) : {}),
    ...(i === 0 && caption ? { caption, parse_mode: 'HTML' } : {}),
  }));
  const files: Record<string, File> = {};
  await Promise.all(items.map(async (it, i) => { files[`f${i}`] = await asFile(it.path); }));
  return postForm('sendMediaGroup', { chat_id: String(chatId), media: JSON.stringify(media), ...replyField(replyTo) }, files);
}

const chunk = <T>(arr: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

/**
 * Post the downloaded media back to the chat as a reply. Photos/videos go as a
 * single message or a media group (chunked at 10); GIFs are sent individually.
 * The caption, if any, goes on the first message only. Returns true only if
 * every send succeeded.
 */
export async function postMedia(chatId: number, replyTo: number, items: MediaItem[], caption?: string): Promise<boolean> {
  if (!items.length) return false;

  const animations = items.filter((i) => i.kind === 'animation');
  const groupable = items.filter((i) => i.kind !== 'animation');

  let ok = true;
  // Hand the caption to whichever send happens first, then drop it.
  let pending = caption || undefined;
  const take = () => { const c = pending; pending = undefined; return c; };

  for (const batch of chunk(groupable, GROUP_MAX)) {
    ok = (await (batch.length === 1
      ? sendSingle(chatId, batch[0], replyTo, take())
      : sendGroup(chatId, batch, replyTo, take()))) && ok;
  }

  for (const gif of animations) ok = (await sendSingle(chatId, gif, replyTo, take())) && ok;

  return ok;
}
