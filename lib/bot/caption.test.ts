import { describe, it, expect } from 'vitest';
import { firstSentences, CAPTION_MAX } from './caption';

describe('firstSentences', () => {
  it('keeps only the first three sentences', () => {
    expect(firstSentences('One here. Two here! Three here? Four here. Five.'))
      .toBe('One here. Two here! Three here?');
  });

  it('counts unpunctuated lines as sentences and keeps their line breaks', () => {
    expect(firstSentences('Sunset in Kaş 🌅\nBest week of the summer\nWho is coming next year\nfourth line'))
      .toBe('Sunset in Kaş 🌅\nBest week of the summer\nWho is coming next year');
  });

  it('drops hashtag-only lines and a trailing hashtag run', () => {
    expect(firstSentences('Great match tonight. #football #derby\n.\n.\n#fcfc #istanbul #matchday'))
      .toBe('Great match tonight.');
    expect(firstSentences('Line one\n\n@friend1 @friend2\nLine two.')).toBe('Line one\n\nLine two.');
  });

  it('splits Turkish captions the same way', () => {
    expect(firstSentences('Bugün harika bir gündü. Herkese teşekkürler! Yarın görüşürüz. Bir de bu var.'))
      .toBe('Bugün harika bir gündü. Herkese teşekkürler! Yarın görüşürüz.');
  });

  it('returns an empty string for empty or hashtag-only captions', () => {
    expect(firstSentences(undefined)).toBe('');
    expect(firstSentences('')).toBe('');
    expect(firstSentences('#tbt #summer')).toBe('');
  });

  it('never exceeds the Telegram caption limit', () => {
    const long = 'word '.repeat(600) + 'end.';
    const out = firstSentences(long);
    expect(out.length).toBeLessThanOrEqual(CAPTION_MAX);
    expect(out.endsWith('…')).toBe(true);
  });
});
