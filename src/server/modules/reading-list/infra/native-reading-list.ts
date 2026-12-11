import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Database } from '../../../kernel/db/client.js';
import { appSettings, articles, readingListItems } from '../../../kernel/db/schema/index.js';
import type { ReadingListBackend } from '../../../../shared/reading-list.js';
import type { ReadingList, SaveArticleResult } from '../application/reading-list.js';

export class NativeReadingList implements ReadingList {
  readonly backend = 'native';
  constructor(private readonly db: Database) {}

  async saveArticle(id: string): Promise<SaveArticleResult> {
    return this.db.transaction(async tx => {
      const [article] = await tx.select({ id: articles.id }).from(articles).where(eq(articles.id, id)).for('key share');
      if (!article) return { kind: 'not_found' };
      const added = await tx.insert(readingListItems).values({ articleId: id, addedVia: 'article' })
        .onConflictDoUpdate({ target: readingListItems.articleId, set: { addedAt: sql`now()`, addedVia: 'article', archivedAt: null },
          setWhere: isNotNull(readingListItems.archivedAt) }).returning({ id: readingListItems.articleId });
      return { kind: 'saved', reused: added.length === 0 };
    });
  }

  async removeArticle(id: string): Promise<boolean> {
    const removed = await this.db.update(readingListItems).set({ archivedAt: sql`now()` })
      .where(and(eq(readingListItems.articleId, id), isNull(readingListItems.archivedAt))).returning({ id: readingListItems.articleId });
    return removed.length !== 0;
  }
}

export async function getReadingListBackend(db: Database): Promise<ReadingListBackend> {
  const [settings] = await db.select({ backend: appSettings.readingListBackend }).from(appSettings).where(eq(appSettings.id, 1));
  return settings?.backend ?? 'karakeep';
}

export async function setReadingListBackend(db: Database, backend: ReadingListBackend): Promise<void> {
  await db.insert(appSettings).values({ id: 1, readingListBackend: backend })
    .onConflictDoUpdate({ target: appSettings.id, set: { readingListBackend: backend } });
}
