/** FreshRSS favicons. The advertised icon URL is only parsed for its hash and never requested. */
export const ICON_MAX_BYTES = 256 * 1024;
export const ICON_TIMEOUT_MS = 5000;
export const ICON_CONTENT_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml']);
const ICON_KEY = /^[0-9A-Fa-f]{6,64}$/;
const API_SUFFIX = /\/api\/greader\.php\/?$/;

export function isIconKey(value: unknown): value is string {
  return typeof value === 'string' && ICON_KEY.test(value);
}

/** The `h` hash of an advertised `…/f.php?h=<hex>` URL, else null. Other hosts, paths and parameters are not trusted. */
export function iconKeyFromAdvertisedUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || !url.pathname.endsWith('/f.php')) return null;
  const keys = url.searchParams.getAll('h');
  return keys.length === 1 && isIconKey(keys[0]) ? keys[0] : null;
}

/** `<FreshRSS root>/f.php?h=<key>` on the configured host: the base URL without `/api/greader.php`. */
export function iconUrlFor(apiBaseUrl: string, key: string): URL {
  const url = new URL(apiBaseUrl);
  if (!isIconKey(key) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || !API_SUFFIX.test(url.pathname)) throw new Error('Invalid FreshRSS icon request');
  url.pathname = `${url.pathname.replace(API_SUFFIX, '')}/f.php`;
  url.search = '';
  url.hash = '';
  url.searchParams.set('h', key);
  return url;
}

export type FetchedIcon = { contentType: string; bytes: Buffer };

/** Null for every failure: transport, status, redirect, type outside the allowlist, empty or oversized body. */
export async function fetchFreshRssIcon(apiBaseUrl: string, key: string, transport: typeof fetch = fetch): Promise<FetchedIcon | null> {
  let response: Response | undefined;
  try {
    response = await transport(iconUrlFor(apiBaseUrl, key), { method: 'GET', redirect: 'error', headers: { accept: 'image/*' }, signal: AbortSignal.timeout(ICON_TIMEOUT_MS) });
    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
    const declared = Number(response.headers.get('content-length') ?? 0);
    if (!response.ok || !response.body || !ICON_CONTENT_TYPES.has(contentType) || declared > ICON_MAX_BYTES) { await response.body?.cancel(); return null; }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      length += result.value.byteLength;
      if (length > ICON_MAX_BYTES) { await reader.cancel(); return null; }
      chunks.push(result.value);
    }
    return length === 0 ? null : { contentType, bytes: Buffer.concat(chunks) };
  } catch {
    await response?.body?.cancel().catch(() => undefined);
    return null;
  }
}
