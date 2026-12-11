import { describe, it, expect } from 'vitest';
import { parseRedditPost, redditPostId, type RedditPost } from './reddit';

const gallery: RedditPost = {
  title: 'Weekend in Cappadocia. Balloons everywhere',
  subreddit: 'travel',
  subreddit_name_prefixed: 'r/travel',
  url: 'https://www.reddit.com/gallery/1abcde',
  is_gallery: true,
  gallery_data: { items: [{ media_id: 'm2' }, { media_id: 'm1' }, { media_id: 'gone' }, { media_id: 'anim' }] },
  media_metadata: {
    m1: { status: 'valid', e: 'Image', m: 'image/jpg', s: { u: 'https://i.redd.it/m1.jpg', x: 4000, y: 3000 },
      p: [{ u: 'https://preview.redd.it/m1.jpg?width=108', x: 108, y: 81 }, { u: 'https://preview.redd.it/m1.jpg?width=1080', x: 1080, y: 810 }] },
    m2: { status: 'valid', e: 'Image', m: 'image/png', s: { u: 'https://i.redd.it/m2.png', x: 800, y: 600 } },
    gone: { status: 'failed' },
    anim: { status: 'valid', e: 'AnimatedImage', s: { gif: 'https://i.redd.it/a.gif', mp4: 'https://i.redd.it/a.mp4', x: 320, y: 240 } },
  },
};

describe('parseRedditPost', () => {
  it('turns a gallery into photos in gallery order, skipping broken items', () => {
    const plan = parseRedditPost(gallery);
    expect(plan.type).toBe('media');
    if (plan.type !== 'media') return;
    expect(plan.media.map((m) => m.kind)).toEqual(['photo', 'photo', 'video']);
    expect(plan.media[0].candidates[0].url).toBe('https://i.redd.it/m2.png');
    // Original first, then previews largest-first as fallbacks.
    expect(plan.media[1].candidates.map((c) => c.width)).toEqual([4000, 1080, 108]);
    expect(plan.media[2].candidates[0].url).toBe('https://i.redd.it/a.mp4');
  });

  it('captions with the subreddit in bold, then the title', () => {
    expect(parseRedditPost(gallery).caption).toBe('<b>r/travel</b> Weekend in Cappadocia. Balloons everywhere');
    expect(parseRedditPost({ ...gallery, subreddit_name_prefixed: undefined, title: 'A. B. C. D.' }).caption)
      .toBe('<b>r/travel</b> A. B. C.');
  });

  it('turns a single image post into one photo with preview fallbacks', () => {
    const plan = parseRedditPost({
      title: 'Found this',
      url_overridden_by_dest: 'https://i.redd.it/single.jpeg',
      post_hint: 'image',
      preview: { images: [{
        source: { url: 'https://preview.redd.it/single.jpeg?src', width: 3000, height: 2000 },
        resolutions: [{ url: 'https://preview.redd.it/single.jpeg?w=640', width: 640, height: 426 }],
      }] },
    });
    expect(plan).toMatchObject({ type: 'media', caption: 'Found this' }); // no subreddit known
    if (plan.type !== 'media') return;
    expect(plan.media[0].candidates.map((c) => c.url)).toEqual([
      'https://i.redd.it/single.jpeg',
      'https://preview.redd.it/single.jpeg?src',
      'https://preview.redd.it/single.jpeg?w=640',
    ]);
  });

  it("sends a GIF post as Reddit's MP4 transcode", () => {
    const plan = parseRedditPost({
      title: 'lol',
      url: 'https://i.redd.it/funny.gif',
      preview: { images: [{ variants: { mp4: { source: { url: 'https://preview.redd.it/funny.gif?format=mp4', width: 400, height: 300 } } } }] },
    });
    expect(plan).toMatchObject({ type: 'media', media: [{ kind: 'video' }] });
  });

  it('hands videos, links and text posts to yt-dlp, keeping the caption', () => {
    expect(parseRedditPost({ title: 'Goal!', subreddit: 'soccer', is_video: true }))
      .toEqual({ type: 'ytdlp', caption: '<b>r/soccer</b> Goal!' });
    expect(parseRedditPost({ title: 'Article', url: 'https://example.com/news' }).type).toBe('ytdlp');
  });

  it("uses a crosspost's original media", () => {
    const plan = parseRedditPost({ title: 'xpost', subreddit: 'a', url: 'https://www.reddit.com/r/a/comments/1/', crosspost_parent_list: [gallery] });
    expect(plan).toMatchObject({ type: 'media', caption: '<b>r/a</b> xpost' });
  });
});

describe('redditPostId', () => {
  it('reads the id from permalinks, galleries and redd.it short links', () => {
    expect(redditPostId('https://www.reddit.com/r/pics/comments/1h2x3y/some_title/')).toBe('1h2x3y');
    expect(redditPostId('https://old.reddit.com/comments/1h2x3y')).toBe('1h2x3y');
    expect(redditPostId('https://www.reddit.com/gallery/1h2x3y')).toBe('1h2x3y');
    expect(redditPostId('https://redd.it/1h2x3y')).toBe('1h2x3y');
    expect(redditPostId('https://www.reddit.com/r/pics/s/AbCdEf')).toBeNull();
  });
});
