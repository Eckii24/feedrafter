import { parseHTML } from 'linkedom';

const MAX_HTML = 1024 * 1024;
export const MAX_FEED_TEXT = 200_000;
const BLOCK = 'address, article, aside, blockquote, br, dd, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, main, ol, p, pre, section, table, tr, ul';

/**
 * Plain text of an HTML fragment (a FreshRSS feed body or text saved in Karakeep). Best effort:
 * oversized or empty bodies yield null and never fail the import.
 * linkedom parses markup only; it does not run scripts or fetch resources.
 */
export function feedHtmlToText(html: string | null): string | null {
  if (!html || html.length > MAX_HTML || html.includes('\0')) return null;
  let text: string;
  try {
    const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
    for (const node of document.querySelectorAll('script, style, noscript, template, iframe, object, embed')) node.remove();
    for (const node of document.querySelectorAll(BLOCK)) node.after(document.createTextNode('\n'));
    text = document.body?.textContent ?? '';
  } catch { return null; }
  text = text.replace(/\r\n?/g, '\n').replace(/[ \t\f\v\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return null;
  return text.length > MAX_FEED_TEXT ? text.slice(0, MAX_FEED_TEXT).trimEnd() : text;
}
