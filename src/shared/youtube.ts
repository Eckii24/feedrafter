const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Pure syntactic check, shared by server (article kind) and reader (embedded player). Network safety is validated separately. */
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

/** Start offset in whole seconds from `t=` / `start=` (e.g. `90`, `90s`, `1m30s`, `1h2m3s`), or null. */
export function youtubeStartSeconds(input: string | null | undefined): number | null {
  if (typeof input !== 'string') return null;
  let url: URL;
  try { url = new URL(input); } catch { return null; }
  const raw = url.searchParams.get('t') ?? url.searchParams.get('start');
  if (!raw) return null;
  const match = /^(?:(\d{1,2})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$/.exec(raw);
  if (!match || !(match[1] || match[2] || match[3])) return null;
  const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return seconds > 0 && seconds <= 86400 ? seconds : null;
}
