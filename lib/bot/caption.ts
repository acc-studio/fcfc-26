// Pure caption shaping for re-posted media: take a post's caption (Instagram)
// or title + body (Reddit) and keep just the opening few sentences, the way a
// person would quote it. No I/O — unit-tested.

// Telegram's hard limit on a media caption, in characters.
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

// Sentence boundaries per Unicode (UAX #29): punctuation-ended sentences, and
// a line break also ends one, so an unpunctuated multi-line caption counts its
// lines. Locale-neutral, so Turkish captions split the same way.
const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });

/**
 * The first `n` sentences of `text`, with hashtag blocks dropped and line
 * breaks between the kept sentences preserved. Returns '' when nothing is
 * left; never exceeds Telegram's caption limit.
 */
export function firstSentences(text: string | null | undefined, n = 3): string {
  if (!text) return '';
  const body = clean(text);
  if (!body) return '';

  let out = '';
  let count = 0;
  for (const { segment } of segmenter.segment(body)) {
    if (!segment.trim()) { out += segment; continue; }
    if (count === n) break;
    out += segment;
    count++;
  }
  return clamp(out.trim().replace(/\n{3,}/g, '\n\n'));
}

function clamp(s: string): string {
  if (s.length <= CAPTION_MAX) return s;
  // Cut on a word boundary so the ellipsis doesn't split a word.
  const cut = s.slice(0, CAPTION_MAX - 1);
  const space = cut.lastIndexOf(' ');
  return (space > CAPTION_MAX * 0.8 ? cut.slice(0, space) : cut).trimEnd() + '…';
}
