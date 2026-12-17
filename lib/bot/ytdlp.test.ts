import { describe, expect, it } from 'vitest';
import { failureReason } from './ytdlp';

const reason = (stderr: string) => failureReason(1, stderr).reason;

describe('failureReason', () => {
  it('treats a post with nothing to download as unsupported, not as a failure', () => {
    expect(reason('ERROR: [twitter] 20: No video could be found in this tweet')).toBe('unsupported');
    expect(reason('ERROR: [Reddit] 6rrwyj: No media found')).toBe('unsupported');
    expect(reason('ERROR: Unsupported URL: https://www.tiktok.com/@a/photo/7300000000000000000')).toBe('unsupported');
  });

  it('recognises an expired login', () => {
    // What yt-dlp prints when Instagram answers a dead session with HTML.
    expect(reason(`ERROR: [Instagram] Dg_EpCngWv0: Failed to parse JSON (caused by JSONDecodeError("Expecting value in '<!DOCTYPE ': line 1 column 1 (char 0)"))`)).toBe('auth');
    expect(reason('ERROR: [Instagram] a: Requested content is not available. Use --cookies-from-browser or --cookies for the authentication.')).toBe('auth');
  });

  it('does not blame cookies for blocks and rate limits', () => {
    expect(reason('ERROR: [TikTok] 1: Your IP address is blocked from accessing this post')).toBe('error');
    expect(reason('ERROR: [twitter] 20: HTTP Error 429: Too Many Requests')).toBe('error');
    expect(reason('ERROR: unable to download video data: HTTP Error 403: Forbidden')).toBe('error');
  });

  it('still reports real failures', () => {
    expect(reason('ERROR: [Reddit] 6rrwyj: Account authentication is required.')).toBe('auth');
    expect(reason('ERROR: [twitter] 20: NSFW tweet requires authentication')).toBe('auth');
    expect(reason('ERROR: [TikTok] 1: Unable to solve JS challenge')).toBe('error');
  });
});
