import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Database, DatabaseTransaction } from '../../../kernel/db/client.js';
import { articles, importContexts, processingTasks, sources } from '../../../kernel/db/schema/index.js';
import { articleKindForUrl } from '../../content/index.js';
import { canonicalManualUrl } from '../application/manual-url.js';
import type { KarakeepJobs } from './karakeep-jobs.js';
import { NativeReadingList } from './native-reading-list.js';

const manualContext = { kind: 'manual', instance: 'local', account: 'reading-list' } as const;
const manualSource = { externalFeedId: 'manual', title: 'Manuell hinzugefügt' } as const;

/**
 * Creates or reuses the manual article for a canonical URL, inside the caller's transaction. A new article gets the
 * automatic preparation task. No URL fetch or provider dispatch here.
 */
export async function upsertManualArticle(tx: DatabaseTransaction, url: string, at: Date, title?: string | null) {
  const externalId = 'url:' + createHash('sha256').update(url).digest('hex');
  await tx.insert(importContexts).values(manualContext).onConflictDoNothing();
  const [context] = await tx.select({ id: importContexts.id }).from(importContexts).where(eq(importContexts.kind, 'manual'));
  const contextId = context!.id;
  await tx.insert(sources).values({ contextId, ...manualSource }).onConflictDoNothing();
  const [source] = await tx.select({ id: sources.id }).from(sources)
    .where(and(eq(sources.contextId, contextId), eq(sources.externalFeedId, manualSource.externalFeedId)));
  const [inserted] = await tx.insert(articles).values({
    contextId, sourceId: source!.id, freshrssId: externalId, title: title || url, url, kind: articleKindForUrl(url), importedAt: at,
  }).onConflictDoNothing({ target: [articles.contextId, articles.freshrssId] }).returning({ id: articles.id });
  // Fresh statement after a conflict sees the concurrent winner. The bookmark (and mirror) use this ID.
  const article = inserted ?? (await tx.select({ id: articles.id }).from(articles)
    .where(and(eq(articles.contextId, contextId), eq(articles.freshrssId, externalId))).for('update'))[0]!;
  if (inserted) await tx.insert(processingTasks).values({
    articleId: article.id, action: 'prepare', generation: 1, state: 'queued',
    result: { automaticImport: { version: 1 } }, createdAt: at, updatedAt: at,
  });
  return { id: article.id, inserted: Boolean(inserted) };
}

/** Owns the intake transaction: a manual article is always bookmarked. */
export async function saveManualUrl(db: Database, input: string, karakeep?: KarakeepJobs) {
  let url: string;
  try { url = canonicalManualUrl(input); }
  catch { return { kind: 'invalid_url' as const }; }
  return db.transaction(async tx => {
    const article = await upsertManualArticle(tx, url, new Date());
    const result = await new NativeReadingList(db, karakeep).saveInTransaction(tx, article.id, 'url');
    return { ...result, articleId: article.id };
  });
}
