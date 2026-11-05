import { describe, it, expect } from 'vitest';
import { classifyFiles, parseFfmpegProbe } from './media';

// Real `ffmpeg -i` stderr captured from the streamin.link sample.
const LANDSCAPE = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '001.mp4':
  Duration: 00:00:38.00, start: 0.000000, bitrate: 4127 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuvj420p(pc, smpte170m, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 4023 kb/s, 30 fps, 30 tbr, 15360 tbn (default)`;

describe('parseFfmpegProbe', () => {
  it('reads width, height and rounded duration from ffmpeg -i output', () => {
    expect(parseFfmpegProbe(LANDSCAPE)).toEqual({ width: 1920, height: 1080, duration: 38 });
  });

  it('swaps width/height when the stream is rotated 90° (phone portrait video)', () => {
    const rotated = `${LANDSCAPE}
      Side data:
        displaymatrix: rotation of -90.00 degrees`;
    expect(parseFfmpegProbe(rotated)).toEqual({ width: 1080, height: 1920, duration: 38 });
  });

  it('includes hours in the duration', () => {
    const long = LANDSCAPE.replace('00:00:38.00', '01:02:03.60');
    expect(parseFfmpegProbe(long).duration).toBe(3724);
  });

  it('returns an empty object for output with no video stream', () => {
    expect(parseFfmpegProbe('Input #0, mp3, from x.mp3:\n  Stream #0:0: Audio: mp3, 44100 Hz')).toEqual({});
  });
});

describe('classifyFiles', () => {
  it('maps common video extensions to video', () => {
    expect(classifyFiles(['/t/1.mp4', '/t/2.MOV', '/t/3.webm', '/t/4.mkv']).map(m => m.kind))
      .toEqual(['video', 'video', 'video', 'video']);
  });

  it('maps image extensions to photo and .gif to animation', () => {
    const items = classifyFiles(['/t/a.jpg', '/t/b.PNG', '/t/c.webp', '/t/d.gif']);
    expect(items.map(m => m.kind)).toEqual(['photo', 'photo', 'photo', 'animation']);
  });

  it('drops files with unrecognized extensions', () => {
    expect(classifyFiles(['/t/info.json', '/t/thumb.txt', '/t/clip.mp4']).map(m => m.path))
      .toEqual(['/t/clip.mp4']);
  });

  it('preserves input order (carousel ordering matters)', () => {
    expect(classifyFiles(['/t/002.jpg', '/t/001.mp4']).map(m => m.path))
      .toEqual(['/t/002.jpg', '/t/001.mp4']);
  });

  it('returns [] for no files', () => {
    expect(classifyFiles([])).toEqual([]);
  });
});
