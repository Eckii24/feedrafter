import { eq, sql } from "drizzle-orm";
import type { Database } from "../../../kernel/db/client.js";
import { articles, articleVotes } from "../../../kernel/db/schema/index.js";

/** The reader's whole-article vote (-1, 0 or +1), an explicit preference signal. */
export class ArticleVoteStore {
  constructor(private readonly db: Database) {}
  async getArticleVote(id: string) {
    const [row] = await this.db.select({ value: articleVotes.value, votedAt: articleVotes.votedAt }).from(articleVotes).where(eq(articleVotes.articleId, id));
    return row ? { value: row.value as -1 | 0 | 1, votedAt: row.votedAt.toISOString() } : null;
  }
  /** Sets (or with null removes) the article vote; false when the article does not exist. */
  async setArticleVote(id: string, value: -1 | 0 | 1 | null) {
    return this.db.transaction(async tx => {
      const [article] = await tx.select({ id: articles.id }).from(articles).where(eq(articles.id, id)).for('update');
      if (!article) return false;
      if (value === null) await tx.delete(articleVotes).where(eq(articleVotes.articleId, id));
      else await tx.insert(articleVotes).values({ articleId: id, value, votedAt: sql`clock_timestamp()` })
        .onConflictDoUpdate({ target: articleVotes.articleId, set: { value, votedAt: sql`clock_timestamp()` } });
      return true;
    });
  }
}
