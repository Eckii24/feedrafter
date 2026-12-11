import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { ReadingListBackend } from '../../../../shared/reading-list.js';
import type { Database } from '../../../kernel/db/client.js';
import { appSettings, articles, importContexts, processingTasks, sources } from '../../../kernel/db/schema/index.js';
import { articleKindForUrl } from '../../content/index.js';
import { canonicalManualUrl } from '../application/manual-url.js';
import type { KarakeepJobs } from './karakeep-jobs.js';
import { NativeReadingList } from './native-reading-list.js';

const manualContext = { kind: 'manual', instance: 'local', account: 'reading-list' } as const;
const manualSource = { externalFeedId: 'manual', title: 'Manuell hinzugefügt' } as const;

/** Owns the intake transaction. No URL fetch or provider dispatch in the HTTP process. */
export async function saveManualUrl(db: Database, input: string, expectedBackend: ReadingListBackend, karakeep?: KarakeepJobs) {
  let url: string;
  try { url = canonicalManualUrl(input); }
  catch { return { kind: 'invalid_url' as const }; }
  const externalId = 'url:' + createHash('sha256').update(url).digest('hex');
  return db.transaction(async tx => {
    await tx.insert(appSettings).values({ id: 1 }).onConflictDoNothing();
    const [settings] = await tx.select({ backend: appSettings.readingListBackend }).from(appSettings).where(eq(appSettings.id, 1)).for('share');
    const backend = settings!.backend;
    if (expectedBackend !== backend) return { kind: 'backend_changed' as const };
    if (backend === 'karakeep' && !karakeep) return { kind: 'unavailable' as const };

    await tx.insert(importContexts).values(manualContext).onConflictDoNothing();
    const [context] = await tx.select({ id: importContexts.id }).from(importContexts).where(eq(importContexts.kind, 'manual'));
    const contextId = context!.id;
    await tx.insert(sources).values({ contextId, ...manualSource }).onConflictDoNothing();
    const [source] = await tx.select({ id: sources.id }).from(sources)
      .where(and(eq(sources.contextId, contextId), eq(sources.externalFeedId, manualSource.externalFeedId)));
    const at = new Date();
    const [inserted] = await tx.insert(articles).values({
      contextId, sourceId: source!.id, freshrssId: externalId, title: url, url, kind: articleKindForUrl(url), importedAt: at,
    }).onConflictDoNothing({ target: [articles.contextId, articles.freshrssId] }).returning({ id: articles.id });
    // Fresh statement after a conflict sees the concurrent winner. All backend effects use this ID.
    const article = inserted ?? (await tx.select({ id: articles.id }).from(articles)
      .where(and(eq(articles.contextId, contextId), eq(articles.freshrssId, externalId))).for('update'))[0]!;
    if (inserted) await tx.insert(processingTasks).values({
      articleId: article.id, action: 'prepare', generation: 1, state: 'queued',
      result: { automaticImport: { version: 1 } }, createdAt: at, updatedAt: at,
    });
    if (backend === 'native') {
      const result = await new NativeReadingList(db).saveInTransaction(tx, article.id, 'url');
      return { ...result, articleId: article.id };
    }
    const result = await karakeep!.startInTransaction(tx, article.id, false);
    if (result.kind !== 'task') throw new Error('Manual article has no saveable URL');
    return { kind: 'queued' as const, articleId: article.id, reused: result.reused, taskId: result.task.id, state: result.task.state };
  });
}
