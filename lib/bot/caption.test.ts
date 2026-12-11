import { describe, it, expect } from 'vitest';
import { firstSentences, formatCaption, CAPTION_MAX } from './caption';

describe('firstSentences', () => {
  it('keeps only the first three sentences', () => {
    expect(firstSentences('One here. Two here! Three here? Four here. Five.'))
      .toBe('One here. Two here! Three here?');
  });

  it('stops at the first line break', () => {
    expect(firstSentences('Sunset in Kaş 🌅\nBest week of the summer\nWho is coming next year'))
      .toBe('Sunset in Kaş 🌅');
    expect(firstSentences('One. Two.\nThree. Four.')).toBe('One. Two.');
  });

  it('skips leading blank, filler and hashtag lines to find the first real line', () => {
    expect(firstSentences('\n.\n#tbt\nActual caption here. More.\nNext line')).toBe('Actual caption here. More.');
  });

  it('drops hashtag-only lines and a trailing hashtag run', () => {
    expect(firstSentences('Great match tonight. #football #derby\n.\n.\n#fcfc #istanbul #matchday'))
      .toBe('Great match tonight.');
    expect(firstSentences('@friend1 @friend2\nLine two.')).toBe('Line two.');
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

});

describe('formatCaption', () => {
  it('puts the source in bold before the text', () => {
    expect(formatCaption('natgeo', 'Into the wild.')).toBe('<b>natgeo</b> Into the wild.');
    expect(formatCaption('r/pics', 'My cat')).toBe('<b>r/pics</b> My cat');
  });

  it('works with only one part, and returns empty for neither', () => {
    expect(formatCaption('natgeo', '')).toBe('<b>natgeo</b>');
    expect(formatCaption(undefined, 'Just text')).toBe('Just text');
    expect(formatCaption(null, null)).toBe('');
  });

  it('escapes HTML in both parts', () => {
    expect(formatCaption('a<b', 'Tom & Jerry <3')).toBe('<b>a&lt;b</b> Tom &amp; Jerry &lt;3');
  });

  it("keeps the visible text within Telegram's caption limit", () => {
    const out = formatCaption('someone', 'word '.repeat(600) + 'end.');
    const visible = out.replace(/<\/?b>/g, '');
    expect(visible.length).toBeLessThanOrEqual(CAPTION_MAX);
    expect(out.endsWith('…')).toBe(true);
  });
});
