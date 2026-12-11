import { describe, it, expect } from 'vitest';
import { cookieHeader, cookieJarText } from './cookies';

const JAR = [
  '# Netscape HTTP Cookie File',
  '.reddit.com\tTRUE\t/\tTRUE\t4102444800\treddit_session\tabc',
  '#HttpOnly_.reddit.com\tTRUE\t/\tTRUE\t0\ttoken_v2\txyz',
  '.reddit.com\tTRUE\t/\tTRUE\t1000\told\texpired',
  'www.instagram.com\tFALSE\t/\tTRUE\t4102444800\tsessionid\tig',
  '.reddit.com\tTRUE\t/settings\tTRUE\t4102444800\tpathonly\tp',
].join('\n');

describe('cookieHeader', () => {
  it('sends unexpired cookies for the domain and its subdomains, including HttpOnly ones', () => {
    expect(cookieHeader(JAR, 'https://www.reddit.com/comments/abc.json', 2000))
      .toBe('reddit_session=abc; token_v2=xyz');
  });

  it('does not leak cookies to other domains', () => {
    expect(cookieHeader(JAR, 'https://www.instagram.com/p/x/', 2000)).toBe('sessionid=ig');
    expect(cookieHeader(JAR, 'https://example.com/', 2000)).toBe('');
    expect(cookieHeader(JAR, 'https://evilreddit.com/', 2000)).toBe('');
  });

  it('returns an empty header without a jar', () => {
    expect(cookieHeader(null, 'https://www.reddit.com/')).toBe('');
  });
});

describe('cookieJarText', () => {
  it('accepts a raw jar or a base64-encoded one', () => {
    expect(cookieJarText(JAR)).toBe(JAR);
    expect(cookieJarText(Buffer.from(JAR).toString('base64'))).toBe(JAR);
    expect(cookieJarText(undefined)).toBeNull();
  });
});
