import { parseHTML } from 'linkedom';

export type PageMetadata = { title: string | null; siteName: string | null; iconUrls: string[] };

const clean = (value: string | null | undefined, max: number) => {
  const text = value?.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
};

/**
 * Title, site name and favicon candidates from a page's HTML. linkedom parses markup only (no scripts, no fetches).
 * Icon URLs are resolved against the page and limited to HTTP(S); the caller still checks every target it fetches.
 */
export function parsePageMetadata(html: string, pageUrl: string): PageMetadata {
  const { document } = parseHTML(html.slice(0, 2_000_000));
  const meta = (selector: string) => document.querySelector(selector)?.getAttribute('content');
  const title = clean(meta('meta[property="og:title"]') ?? meta('meta[name="twitter:title"]') ?? document.querySelector('title')?.textContent, 300);
  const siteName = clean(meta('meta[property="og:site_name"]') ?? meta('meta[name="application-name"]'), 120);
  const icons: { href: string; size: number; apple: boolean }[] = [];
  for (const link of document.querySelectorAll('link[rel][href]')) {
    const rel = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
    if (!rel.includes('icon') && !rel.includes('apple-touch-icon')) continue;
    const size = Math.max(0, ...(link.getAttribute('sizes') ?? '').split(/\s+/).map(item => Number(item.split('x')[0]) || 0));
    icons.push({ href: link.getAttribute('href')!, size, apple: rel.includes('apple-touch-icon') });
  }
  // Small square icons first (closest to 32 px), touch icons after them; /favicon.ico as the last resort.
  icons.sort((a, b) => Number(a.apple) - Number(b.apple) || Math.abs((a.size || 32) - 32) - Math.abs((b.size || 32) - 32));
  const iconUrls: string[] = [];
  for (const href of [...icons.map(icon => icon.href), '/favicon.ico']) {
    try {
      const url = new URL(href, pageUrl);
      if (['http:', 'https:'].includes(url.protocol) && !iconUrls.includes(url.href)) iconUrls.push(url.href);
    } catch { /* ignore an unusable href */ }
  }
  return { title, siteName, iconUrls: iconUrls.slice(0, 4) };
}

/** The source of a page: its host without "www." (lower case). */
export const siteHost = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
