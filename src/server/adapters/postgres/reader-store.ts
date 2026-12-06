import { and, eq, getTableColumns, inArray, ne, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { articles, articleSummaries } from "./schema/index.js";

export class ReaderStore {
  constructor(private readonly db: Database) {}
  async getArticle(id: string) {
    const [row] = await this.db.select({ ...getTableColumns(articles), hasSummary: sql<boolean>`${articleSummaries.articleId} is not null` })
      .from(articles).leftJoin(articleSummaries, eq(articleSummaries.articleId, articles.id)).where(eq(articles.id, id));
    return row ?? null;
  }
  async setRead(id: string, isRead: boolean) {
    return this.patch(id, { isRead });
  }
  /** Local state only: neither flag is acknowledged to FreshRSS. */
  async patch(id: string, values: { isRead?: boolean; isFavorite?: boolean }) {
    const [row] = await this.db.update(articles).set(values).where(eq(articles.id, id)).returning();
    return row ?? null;
  }
  /** Local read state only; returns how many articles changed (FreshRSS is not acknowledged). */
  async setReadState(ids: string[], isRead: boolean) {
    const rows = await this.db.update(articles).set({ isRead }).where(and(inArray(articles.id, ids), ne(articles.isRead, isRead))).returning({ id: articles.id });
    return rows.length;
  }
}
