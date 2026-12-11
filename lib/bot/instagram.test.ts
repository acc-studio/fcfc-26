import { describe, it, expect } from 'vitest';
import { planInstagram } from './instagram';

const thumbs = (id: string) => [
  { url: `https://cdn/${id}-150.jpg`, width: 150, height: 150 },
  { url: `https://cdn/${id}-1080.jpg`, width: 1080, height: 1350 },
  { url: `https://cdn/${id}-640.jpg`, width: 640, height: 800 },
];

describe('planInstagram', () => {
  it('turns a mixed carousel into ordered photo and video slides with the caption', () => {
    const plan = planInstagram({
      _type: 'playlist',
      channel: 'konser_ist',
      description: 'Last night was unreal. Thank you all for coming! See you next year. ❤️\n#concert #istanbul',
      entries: [
        { formats: [], thumbnails: thumbs('a') },
        { formats: [{ format_id: 'dash' }], thumbnails: thumbs('v'), width: 720, height: 1280 },
        { formats: [], thumbnails: thumbs('b') },
      ],
    });
    expect(plan.caption).toBe('<b>konser_ist</b> Last night was unreal. Thank you all for coming! See you next year.');
    expect(plan.slides.map((s) => s.kind)).toEqual(['photo', 'video', 'photo']);
    const first = plan.slides[0];
    expect(first.kind === 'photo' && first.media.candidates[0].url).toBe('https://cdn/a-1080.jpg');
  });

  it('handles a single photo post (no playlist)', () => {
    const plan = planInstagram({ description: 'Just one.\nSecond line', formats: [], thumbnails: thumbs('x') });
    expect(plan.slides).toHaveLength(1);
    expect(plan.slides[0].kind).toBe('photo');
    expect(plan.caption).toBe('Just one.');
  });

  it('treats a reel as one video and tolerates a missing caption', () => {
    const plan = planInstagram({ formats: [{}], description: null });
    expect(plan).toEqual({ caption: '', slides: [{ kind: 'video', info: { formats: [{}], description: null } }] });
  });
});
