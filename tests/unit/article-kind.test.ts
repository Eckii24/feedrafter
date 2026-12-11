import { describe, expect, it } from 'vitest';
import { articleKindForUrl, youtubeVideoId } from '../../src/server/modules/content/domain/article-kind.js';

describe('article kind', () => {
  it.each([
    'https://www.youtube.com/watch?v=abcdefghijk',
    'https://youtube.com/watch?feature=share&v=abcdefghijk',
    'https://m.youtube.com/watch?v=abcdefghijk&t=10',
    'https://WWW.YouTube.com/watch?v=abcdefghijk',
    'https://youtu.be/abcdefghijk',
    'https://youtu.be/abcdefghijk?si=x',
    'https://www.youtube.com/shorts/abcdefghijk',
    'https://www.youtube.com/live/abcdefghijk/',
    'https://www.youtube.com/embed/abcdefghijk',
  ])('classifies %s as video', url => {
    expect(youtubeVideoId(url)).toBe('abcdefghijk');
    expect(articleKindForUrl(url)).toBe('video');
  });
  it.each([
    null, '', 'not a url', 'http://www.youtube.com/watch?v=abcdefghijk', 'https://www.youtube.com/', 'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/channel/UCabcdefghijk', 'https://youtube.com.evil.example/watch?v=abcdefghijk', 'https://example.com/watch?v=abcdefghijk',
    'https://user@youtube.com/watch?v=abcdefghijk', 'https://youtu.be/abcdefghijk/extra',
  ])('keeps %s as article', url => {
    expect(articleKindForUrl(url)).toBe('article');
  });
});
