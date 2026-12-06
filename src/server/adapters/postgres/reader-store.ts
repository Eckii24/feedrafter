import { and, eq, inArray, ne } from "drizzle-orm";
import type { Database } from "./client.js";
import { articles } from "./schema/index.js";

export class ReaderStore {
  constructor(private readonly db: Database) {}
  async getArticle(id: string) {
    const [row] = await this.db.select().from(articles).where(eq(articles.id, id));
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
