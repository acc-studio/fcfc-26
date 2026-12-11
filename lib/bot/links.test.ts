import { describe, it, expect } from 'vitest';
import { extractLinks, hasEmbeddedVideo, MAX_LINKS_PER_MESSAGE } from './links';

// A minimal Telegram message stub — only the fields extractLinks reads.
const msg = (over: Partial<Parameters<typeof extractLinks>[0]>) =>
  ({ message_id: 1, chat: { id: -100 }, ...over }) as Parameters<typeof extractLinks>[0];

describe('extractLinks — platform recognition', () => {
  it('recognizes an Instagram reel', () => {
    expect(extractLinks(msg({ text: 'look https://www.instagram.com/reel/Cabc123/' })))
      .toEqual([{ platform: 'instagram', url: 'https://www.instagram.com/reel/Cabc123/' }]);
  });

  it('recognizes an Instagram post and instagr.am short host', () => {
    expect(extractLinks(msg({ text: 'https://instagram.com/p/Cxyz/ and https://instagr.am/p/Cxyz2/' })))
      .toEqual([
        { platform: 'instagram', url: 'https://instagram.com/p/Cxyz/' },
        { platform: 'instagram', url: 'https://instagr.am/p/Cxyz2/' },
      ]);
  });

  it('recognizes Reddit comments, share, and redd.it/v.redd.it hosts', () => {
    const links = extractLinks(msg({
      text: [
        'https://www.reddit.com/r/aww/comments/abc123/title/',
        'https://old.reddit.com/r/aww/s/shareId',
        'https://v.redd.it/xyz789',
        'https://redd.it/abc123',
      ].join('\n'),
    }));
    expect(links.map(l => l.platform)).toEqual(['reddit', 'reddit', 'reddit', 'reddit']);
  });

  it('recognizes Reddit gallery and direct i.redd.it image links', () => {
    const links = extractLinks(msg({ text: 'https://www.reddit.com/gallery/1h2x3y https://i.redd.it/abc.jpeg' }));
    expect(links.map(l => l.platform)).toEqual(['reddit', 'reddit']);
  });

  it('recognizes TikTok full and vm/vt short links', () => {
    const links = extractLinks(msg({
      text: 'https://www.tiktok.com/@user/video/7123 https://vm.tiktok.com/ZAbc/ https://vt.tiktok.com/ZXyz/',
    }));
    expect(links.map(l => l.platform)).toEqual(['tiktok', 'tiktok', 'tiktok']);
  });

  it('recognizes twitter.com and x.com status links', () => {
    const links = extractLinks(msg({
      text: 'https://twitter.com/jack/status/20 https://x.com/jack/status/21',
    }));
    expect(links.map(l => l.platform)).toEqual(['twitter', 'twitter']);
  });

  it('ignores YouTube links (unsupported — YouTube blocks datacenter IPs)', () => {
    expect(extractLinks(msg({
      text: [
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'https://youtu.be/dQw4w9WgXcQ',
        'https://www.youtube.com/shorts/abc123',
      ].join(' '),
    }))).toEqual([]);
  });
});

describe('extractLinks — generic websites', () => {
  it('treats any other website as a generic candidate', () => {
    expect(extractLinks(msg({ text: 'https://streamin.link/v/a3b5e865 and https://vimeo.com/12345' })))
      .toEqual([
        { platform: 'generic', url: 'https://streamin.link/v/a3b5e865' },
        { platform: 'generic', url: 'https://vimeo.com/12345' },
      ]);
  });

  it('never treats Telegram links as generic', () => {
    expect(extractLinks(msg({ text: 'https://t.me/somechannel/12 https://telegram.me/x' }))).toEqual([]);
  });

  it('never fetches localhost or raw IP addresses', () => {
    expect(extractLinks(msg({
      text: 'http://localhost:3000/a http://127.0.0.1/v http://169.254.169.254/latest http://[::1]/x',
    }))).toEqual([]);
  });

  it('does not let a known platform\'s non-media page fall through to generic', () => {
    expect(extractLinks(msg({
      text: 'https://instagram.com/someuser https://x.com/someuser https://www.reddit.com/r/aww/',
    }))).toEqual([]);
  });
});

describe('extractLinks — noise handling', () => {

  it('returns [] when there is no text or caption', () => {
    expect(extractLinks(msg({}))).toEqual([]);
  });

  it('does not treat an instagram.com profile root as media', () => {
    expect(extractLinks(msg({ text: 'https://instagram.com/someuser' }))).toEqual([]);
  });

  it('strips trailing punctuation that is not part of the URL', () => {
    expect(extractLinks(msg({ text: '(see https://x.com/jack/status/22).' })))
      .toEqual([{ platform: 'twitter', url: 'https://x.com/jack/status/22' }]);
  });

  it('ignores a bare subreddit listing or user profile (not a single post)', () => {
    expect(extractLinks(msg({
      text: 'https://www.reddit.com/r/aww/ and https://reddit.com/user/someone',
    }))).toEqual([]);
  });

  it('still accepts i.redd.it direct media links', () => {
    expect(extractLinks(msg({ text: 'https://i.redd.it/abc123.jpg' })))
      .toEqual([{ platform: 'reddit', url: 'https://i.redd.it/abc123.jpg' }]);
  });
});

describe('extractLinks — entities and captions', () => {
  it('reads a URL hidden behind a text_link entity', () => {
    const links = extractLinks(msg({
      text: 'click here',
      entities: [{ type: 'text_link', offset: 0, length: 10, url: 'https://www.tiktok.com/@u/video/9' }],
    }));
    expect(links).toEqual([{ platform: 'tiktok', url: 'https://www.tiktok.com/@u/video/9' }]);
  });

  it('reads links from a media caption and its caption_entities', () => {
    const links = extractLinks(msg({
      caption: 'https://reddit.com/r/x/comments/c1/t/',
      caption_entities: [{ type: 'text_link', offset: 0, length: 3, url: 'https://instagram.com/reel/C9/' }],
    }));
    expect(links.map(l => l.platform).sort()).toEqual(['instagram', 'reddit']);
  });
});

describe('hasEmbeddedVideo', () => {
  it('is true for a message carrying a video (e.g. a TikTok app share)', () => {
    expect(hasEmbeddedVideo(msg({ video: { file_id: 'v' }, caption: 'https://vm.tiktok.com/ZAbc/' }))).toBe(true);
  });

  it('is true for an animation or a round video note', () => {
    expect(hasEmbeddedVideo(msg({ animation: { file_id: 'a' } }))).toBe(true);
    expect(hasEmbeddedVideo(msg({ video_note: { file_id: 'n' } }))).toBe(true);
  });

  it('is true for a video sent as a file (document with a video MIME type)', () => {
    expect(hasEmbeddedVideo(msg({ document: { file_id: 'd', mime_type: 'video/mp4' } }))).toBe(true);
  });

  it('is false for non-video documents, photos, and plain text', () => {
    expect(hasEmbeddedVideo(msg({ document: { file_id: 'd', mime_type: 'application/pdf' } }))).toBe(false);
    expect(hasEmbeddedVideo(msg({ photo: [{ file_id: 'p' }] }))).toBe(false);
    expect(hasEmbeddedVideo(msg({ text: 'https://vm.tiktok.com/ZAbc/' }))).toBe(false);
  });
});

describe('extractLinks — dedupe and cap', () => {
  it('de-duplicates the same URL appearing twice', () => {
    expect(extractLinks(msg({ text: 'https://x.com/a/status/1 https://x.com/a/status/1' })))
      .toEqual([{ platform: 'twitter', url: 'https://x.com/a/status/1' }]);
  });

  it(`caps the result at MAX_LINKS_PER_MESSAGE (${MAX_LINKS_PER_MESSAGE})`, () => {
    const many = Array.from({ length: 6 }, (_, i) => `https://x.com/a/status/${i}`).join(' ');
    expect(extractLinks(msg({ text: many })).length).toBe(MAX_LINKS_PER_MESSAGE);
  });
});
