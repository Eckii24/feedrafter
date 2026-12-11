import { describe, expect, it } from 'vitest';
import { youtubeStartSeconds } from '../../src/shared/youtube.js';
import { youtubeEmbedUrl } from '../../src/web/features/reader/video.js';

describe('YouTube embed', () => {
  it.each([
    ['https://www.youtube.com/watch?v=abcdefghijk', 'https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0&playsinline=1'],
    ['https://youtu.be/abcdefghijk?si=x', 'https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0&playsinline=1'],
    ['https://www.youtube.com/shorts/abcdefghijk', 'https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0&playsinline=1'],
    ['https://m.youtube.com/watch?v=abcdefghijk&t=1m30s', 'https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0&playsinline=1&start=90'],
  ])('embeds %s on the no-cookie origin', (url, expected) => {
    expect(youtubeEmbedUrl(url)).toBe(expected);
  });

  it.each([null, 'https://example.com/watch?v=abcdefghijk', 'http://www.youtube.com/watch?v=abcdefghijk', 'https://www.youtube.com/watch?v=short', 'javascript:alert(1)'])('does not embed %s', url => {
    expect(youtubeEmbedUrl(url)).toBeNull();
  });

  it.each([['t=90', 90], ['t=90s', 90], ['t=1h2m3s', 3723], ['start=15', 15], ['t=0', null], ['t=abc', null], ['t=', null], ['x=1', null]] as const)('reads start %s', (query, expected) => {
    expect(youtubeStartSeconds(`https://www.youtube.com/watch?v=abcdefghijk&${query}`)).toBe(expected);
  });
});
