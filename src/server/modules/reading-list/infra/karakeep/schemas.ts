import type { KarakeepActiveBookmark, KarakeepActivePage, KarakeepCreateResult, KarakeepLookupResult } from '../../application/karakeep.js';

const uncertain = { kind: 'uncertain' } as const;

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function validOriginalUrl(value: string): boolean {
  if (typeof value !== 'string' || value !== value.trim() || value.includes('\\') ||
      Array.from(value).some(character => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127)) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

/**
 * Provisional minimal representation, not a deployed API contract.
 * Require exact URL equality until normalization semantics are verified.
 */
export function parseCreate(status: number, value: unknown, originalUrl: string): KarakeepCreateResult {
  if (status !== 200 && status !== 201) return uncertain;
  const bookmark = object(value);
  const content = object(bookmark?.content);
  if (typeof bookmark?.id !== 'string' || !bookmark.id.trim() ||
      bookmark.id !== bookmark.id.trim() || bookmark.id.length > 4096 ||
      content?.type !== 'link' || content.url !== originalUrl) return uncertain;
  return { kind: status === 201 ? 'created' : 'existing', bookmark: { id: bookmark.id, url: originalUrl } };
}

/** The plan does not specify a reliable check-url wire shape or absent semantics. */
export function parseLookup(): KarakeepLookupResult {
  return uncertain;
}

const MAX_HTML = 1024 * 1024;
const shortString = (value: unknown, max: number) => typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim();

/**
 * One page of `GET /api/v1/bookmarks?archived=false&includeContent=true` (verified 2026-12-14 against the
 * deployed instance). Anything but a valid link bookmark that is not archived is skipped and counted;
 * an unexpected page shape is rejected as a whole.
 */
export function parseActivePage(value: unknown): KarakeepActivePage | undefined {
  const page = object(value);
  if (!page || !Array.isArray(page.bookmarks) || page.bookmarks.length > 100) return undefined;
  const cursor = page.nextCursor;
  if (cursor !== null && cursor !== undefined && !shortString(cursor, 1000)) return undefined;
  const bookmarks: KarakeepActiveBookmark[] = [];
  let skipped = 0;
  for (const entry of page.bookmarks) {
    const bookmark = object(entry);
    const content = object(bookmark?.content);
    const createdAt = typeof bookmark?.createdAt === 'string' ? new Date(bookmark.createdAt) : null;
    if (!bookmark || !shortString(bookmark.id, 200) || bookmark.archived !== false || content?.type !== 'link' ||
        typeof content.url !== 'string' || content.url.length > 4000 || !validOriginalUrl(content.url) || !createdAt || Number.isNaN(createdAt.getTime())) { skipped++; continue; }
    const titleValue = [bookmark.title, content.title].find(item => typeof item === 'string' && item.trim());
    const title = typeof titleValue === 'string' ? titleValue.trim().slice(0, 1000) : null;
    const html = typeof content.htmlContent === 'string' && content.htmlContent.length <= MAX_HTML ? content.htmlContent : null;
    bookmarks.push({ id: bookmark.id as string, url: content.url, title, createdAt, html });
  }
  return { bookmarks, skipped, nextCursor: typeof cursor === 'string' ? cursor : null };
}
