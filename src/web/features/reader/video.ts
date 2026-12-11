import { youtubeStartSeconds, youtubeVideoId } from '../../../shared/youtube.js';

/** Embed origin; the server CSP allows exactly this one as `frame-src`. */
export const YOUTUBE_EMBED_ORIGIN = 'https://www.youtube-nocookie.com';

export function youtubeEmbedUrl(url: string | null): string | null {
  const id = youtubeVideoId(url);
  if (!id) return null;
  const embed = new URL(`/embed/${id}`, YOUTUBE_EMBED_ORIGIN);
  embed.searchParams.set('rel', '0');
  embed.searchParams.set('playsinline', '1');
  const start = youtubeStartSeconds(url);
  if (start) embed.searchParams.set('start', String(start));
  return embed.href;
}
