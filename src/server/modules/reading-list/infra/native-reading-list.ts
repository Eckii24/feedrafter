import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Database, DatabaseTransaction } from '../../../kernel/db/client.js';
import { appSettings, articles, readingListItems } from '../../../kernel/db/schema/index.js';
import type { SaveArticleResult } from '../application/reading-list.js';
import type { KarakeepJobs } from './karakeep-jobs.js';

/**
 * Bookmarks are stored natively. With the mirror enabled and Karakeep configured, saving also queues the Karakeep
 * request in the same transaction (one per article ever; removing a bookmark never deletes it in Karakeep).
 */
export class NativeReadingList {
  constructor(private readonly db: Database, private readonly karakeep?: KarakeepJobs) {}

  async saveArticle(id: string): Promise<SaveArticleResult> {
    return this.db.transaction(async tx => {
      const [article] = await tx.select({ id: articles.id }).from(articles).where(eq(articles.id, id)).for('key share');
      if (!article) return { kind: 'not_found' };
      return this.saveInTransaction(tx, id, 'article');
    });
  }

  /** `addedAt` keeps an earlier save time (Karakeep takeover); `mirror: false` skips Karakeep for bookmarks that came from there. */
  async saveInTransaction(tx: DatabaseTransaction, id: string, addedVia: 'article' | 'url' | 'karakeep', options: { addedAt?: Date; mirror?: boolean } = {}) {
    const addedAt = options.addedAt ?? sql`now()`;
    const added = await tx.insert(readingListItems).values({ articleId: id, addedVia, addedAt })
      .onConflictDoUpdate({ target: readingListItems.articleId, set: { addedAt, addedVia, archivedAt: null },
        setWhere: isNotNull(readingListItems.archivedAt) }).returning({ id: readingListItems.articleId });
    let karakeepTaskId: string | null = null;
    if (options.mirror !== false && this.karakeep && await karakeepMirror(tx)) {
      const mirrored = await this.karakeep.startInTransaction(tx, id);
      if (mirrored.kind === 'task') karakeepTaskId = mirrored.task.id;
    }
    return { kind: 'saved' as const, reused: added.length === 0, karakeepTaskId };
  }

  async removeArticle(id: string): Promise<boolean> {
    const removed = await this.db.update(readingListItems).set({ archivedAt: sql`now()` })
      .where(and(eq(readingListItems.articleId, id), isNull(readingListItems.archivedAt))).returning({ id: readingListItems.articleId });
    return removed.length !== 0;
  }
}

async function karakeepMirror(db: Database | DatabaseTransaction): Promise<boolean> {
  const [settings] = await db.select({ mirror: appSettings.karakeepMirror }).from(appSettings).where(eq(appSettings.id, 1));
  return settings?.mirror ?? false;
}

export async function getKarakeepMirror(db: Database): Promise<boolean> {
  return karakeepMirror(db);
}

export async function setKarakeepMirror(db: Database, enabled: boolean): Promise<void> {
  await db.insert(appSettings).values({ id: 1, karakeepMirror: enabled })
    .onConflictDoUpdate({ target: appSettings.id, set: { karakeepMirror: enabled } });
}
