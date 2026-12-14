import { eq, inArray } from 'drizzle-orm';
import type { Database } from '../../../kernel/db/client.js';
import { articleFeedContents, articles, karakeepImports } from '../../../kernel/db/schema/index.js';
import { feedHtmlToText } from '../../../kernel/text/html-to-text.js';
import type { KarakeepActivePage } from '../application/karakeep.js';
import { canonicalManualUrl } from '../application/manual-url.js';
import { upsertManualArticle } from './manual-reading-list.js';
import { NativeReadingList } from './native-reading-list.js';

export type KarakeepImportReport = { created: number; linked: number; alreadyImported: number; skipped: number; /** Articles bookmarked by this run. */ articleIds: string[] };
const MAX_PAGES = 200;

/**
 * One-time, repeatable takeover of the active (not archived) Karakeep bookmarks: each becomes a bookmark in
 * Feedrafter with its Karakeep save time. A URL that matches an existing article bookmarks that article;
 * otherwise a manual article is created and prepared like a manually added link. The text Karakeep saved
 * is stored as feed evidence, which preparation uses when the page itself is no longer usable. Nothing is
 * sent to Karakeep; a rerun skips bookmarks that were already taken over.
 */
export async function importActiveKarakeepBookmarks(db: Database, client: { listActive(cursor: string | null, signal?: AbortSignal): Promise<KarakeepActivePage> }, signal?: AbortSignal): Promise<KarakeepImportReport> {
  const report: KarakeepImportReport = { created: 0, linked: 0, alreadyImported: 0, skipped: 0, articleIds: [] };
  const bookmarks = new NativeReadingList(db);
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await client.listActive(cursor, signal);
    report.skipped += result.skipped;
    for (const bookmark of result.bookmarks) {
      let url: string;
      try { url = canonicalManualUrl(bookmark.url); } catch { report.skipped++; continue; }
      const text = feedHtmlToText(bookmark.html);
      // The primary key on karakeep_id makes a concurrent second run fail instead of duplicating.
      const outcome = await db.transaction(async tx => {
        const [known] = await tx.select({ id: karakeepImports.articleId }).from(karakeepImports).where(eq(karakeepImports.karakeepId, bookmark.id));
        if (known) return { kind: 'alreadyImported' as const };
        const [existing] = await tx.select({ id: articles.id }).from(articles)
          .where(inArray(articles.url, [...new Set([bookmark.url, url])])).orderBy(articles.importedAt, articles.id).limit(1);
        const article = existing ? { id: existing.id, inserted: false } : await upsertManualArticle(tx, url, new Date(), bookmark.title);
        if (text) await tx.insert(articleFeedContents).values({ articleId: article.id, text, updatedAt: new Date() }).onConflictDoNothing();
        await bookmarks.saveInTransaction(tx, article.id, 'karakeep', { addedAt: bookmark.createdAt, mirror: false });
        await tx.insert(karakeepImports).values({ karakeepId: bookmark.id, articleId: article.id });
        return { kind: article.inserted ? 'created' as const : 'linked' as const, articleId: article.id };
      });
      report[outcome.kind]++;
      if ('articleId' in outcome) report.articleIds.push(outcome.articleId);
    }
    if (!result.nextCursor) return report;
    cursor = result.nextCursor;
  }
  throw new Error('Karakeep bookmark list did not end');
}
