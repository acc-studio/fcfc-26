// Pure caption shaping for re-posted media: take a post's caption (Instagram)
// or title (Reddit), keep just its opening, and put the source in bold in
// front. No I/O — unit-tested.

// Telegram's hard limit on a media caption, in visible characters.
export const CAPTION_MAX = 1024;

// A line that is nothing but hashtags / @mentions (the usual tail of an
// Instagram caption) says nothing worth quoting.
const TAG_ONLY_LINE = /^\s*(?:[#@][\p{L}\p{N}_.]+[\s,.·•|]*)+$/u;
// A run of hashtags glued to the end of a line of real text.
const TRAILING_TAGS = /(?:\s+#[\p{L}\p{N}_]+)+\s*$/u;
// Spacer lines Instagram users put above a hashtag block: ".", "-", "•", or
// invisible padding characters (e.g. the Braille blank U+2800).
const FILLER_LINE = /^[\s.\-–—_•·|⠀ㅤ]+$/u;

function clean(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').replace(TRAILING_TAGS, '').trimEnd())
    // Keep blank lines (paragraph breaks) but drop tag-only and filler lines.
    .filter((l) => !l || (!TAG_ONLY_LINE.test(l) && !FILLER_LINE.test(l)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Sentence boundaries per Unicode (UAX #29), locale-neutral so Turkish
// captions split the same way as English ones.
const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });

/**
 * The opening of a caption: its first line of real text (hashtag and spacer
 * lines skipped), cut further to at most `n` sentences. A line break always
 * ends the quote. Returns '' when there is no text.
 */
export function firstSentences(text: string | null | undefined, n = 3): string {
  if (!text) return '';
  const firstLine = clean(text).split('\n')[0]?.trim() ?? '';
  if (!firstLine) return '';

  let out = '';
  let count = 0;
  for (const { segment } of segmenter.segment(firstLine)) {
    if (!segment.trim()) { out += segment; continue; }
    if (count === n) break;
    out += segment;
    count++;
  }
  return out.trim();
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The Telegram caption (HTML parse mode): the source in bold — the Instagram
 * account or the subreddit — followed by the quoted text, the way Instagram
 * shows "username caption". Either part may be empty; returns '' if both are.
 * Fits Telegram's limit, which counts the visible text.
 */
export function formatCaption(source: string | null | undefined, text: string | null | undefined): string {
  const label = (source ?? '').trim();
  const head = label ? `<b>${escapeHtml(label)}</b>` : '';
  const budget = CAPTION_MAX - (label ? label.length + 1 : 0);
  const body = text ? escapeHtml(clamp(text.trim(), budget)) : '';
  return [head, body].filter(Boolean).join(' ');
}

function clamp(s: string, max: number): string {
  if (s.length <= max) return s;
  // Cut on a word boundary so the ellipsis doesn't split a word.
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.8 ? cut.slice(0, space) : cut).trimEnd() + '…';
}
