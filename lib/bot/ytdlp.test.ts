import { describe, expect, it } from 'vitest';
import { failureReason } from './ytdlp';

const reason = (stderr: string) => failureReason(1, stderr).reason;

describe('failureReason', () => {
  it('treats a post with nothing to download as unsupported, not as a failure', () => {
    expect(reason('ERROR: [twitter] 20: No video could be found in this tweet')).toBe('unsupported');
    expect(reason('ERROR: [Reddit] 6rrwyj: No media found')).toBe('unsupported');
    expect(reason('ERROR: Unsupported URL: https://www.tiktok.com/@a/photo/7300000000000000000')).toBe('unsupported');
  });

  it('is not fooled by 403/429 inside a post id', () => {
    expect(reason('ERROR: [twitter] 1840342900000000000: No video could be found in this tweet')).toBe('unsupported');
  });

  it('still reports real failures', () => {
    expect(reason('ERROR: [Reddit] 6rrwyj: Account authentication is required.')).toBe('auth');
    expect(reason('ERROR: [twitter] 20: NSFW tweet requires authentication')).toBe('auth');
    expect(reason('ERROR: [TikTok] 1: Unable to solve JS challenge')).toBe('error');
  });
});
