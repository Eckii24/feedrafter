const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Pure syntactic check; network safety is validated separately by publicUrl. */
export function youtubeVideoId(input: string | null | undefined): string | null {
  if (typeof input !== 'string' || input.length > 4000) return null;
  let url: URL;
  try { url = new URL(input); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  let id: string | null = null;
  if (host === 'youtu.be' && /^\/[A-Za-z0-9_-]{11}\/?$/.test(url.pathname)) id = url.pathname.split('/')[1]!;
  else if (YOUTUBE_HOSTS.has(host) && url.pathname === '/watch') id = url.searchParams.get('v');
  else if (YOUTUBE_HOSTS.has(host) && /^\/(?:shorts|embed|live)\/[A-Za-z0-9_-]{11}\/?$/.test(url.pathname)) id = url.pathname.split('/')[2]!;
  return id && VIDEO_ID.test(id) ? id : null;
}

export type ArticleKind = 'article' | 'video';
export function articleKindForUrl(url: string | null | undefined): ArticleKind {
  return youtubeVideoId(url) ? 'video' : 'article';
}
