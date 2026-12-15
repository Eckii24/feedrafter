import { parseHTML } from 'linkedom';

export type PageMetadata = { title: string | null; siteName: string | null; iconUrls: string[]; publishedAt: Date | null };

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
  return { title, siteName, iconUrls: iconUrls.slice(0, 4), publishedAt: publishedDate(document, html) };
}

/** A publication date is plausible from 1990 until one day ahead (time zones, clock skew). */
export function plausibleDate(value: string | null | undefined, now = new Date()): Date | null {
  if (!value) return null;
  const date = new Date(value.trim());
  const time = date.getTime();
  return Number.isFinite(time) && time >= Date.UTC(1990, 0, 1) && time <= now.getTime() + 86_400_000 ? date : null;
}

/** The first `datePublished` anywhere in a JSON-LD value (objects, arrays and @graph). */
function jsonLdDate(value: unknown, depth = 0): string | null {
  if (depth > 6 || !value || typeof value !== 'object') return null;
  if (Array.isArray(value)) { for (const item of value) { const found = jsonLdDate(item, depth + 1); if (found) return found; } return null; }
  const record = value as Record<string, unknown>;
  if (typeof record.datePublished === 'string') return record.datePublished;
  for (const item of Object.values(record)) { const found = jsonLdDate(item, depth + 1); if (found) return found; }
  return null;
}

/**
 * The page's publication date from its metadata: Open Graph / article tags, schema.org (microdata or JSON-LD) and
 * common date meta tags, in that order. Body text and <time> elements are not guessed from.
 */
function publishedDate(document: Document, html: string): Date | null {
  const meta = (selector: string) => document.querySelector(selector)?.getAttribute('content');
  for (const value of [meta('meta[property="article:published_time"]'), meta('meta[property="og:published_time"]'), meta('meta[itemprop="datePublished"]'),
    meta('meta[itemprop="uploadDate"]'), meta('meta[name="date"]'), meta('meta[name="pubdate"]'), meta('meta[name="publishdate"]'), meta('meta[name="DC.date.issued"]'),
    meta('meta[name="dcterms.created"]'), meta('meta[name="sailthru.date"]'), meta('meta[name="parsely-pub-date"]')]) {
    const date = plausibleDate(value);
    if (date) return date;
  }
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { const date = plausibleDate(jsonLdDate(JSON.parse(script.textContent ?? ''))); if (date) return date; } catch { /* a broken block is skipped */ }
  }
  // Some pages (YouTube) carry it only in an inline JSON blob.
  const inline = html.match(/"(?:publishDate|uploadDate|datePublished)"\s*:\s*"([^"]{8,40})"/)?.[1];
  return plausibleDate(inline);
}

/** The source of a page: its host without "www." (lower case). */
export const siteHost = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
