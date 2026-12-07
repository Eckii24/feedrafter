import { and, eq, getTableColumns, inArray, ne, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { articles, articleSummaries, categoryVotes, processingTasks, sourceVotes, tagVotes } from "./schema/index.js";

/** Legacy neutral votes do not count as reader feedback; detached non-neutral votes (tag or category no longer assigned) do. */
export type KarakeepState = 'none' | 'pending' | 'saved' | 'uncertain';
/** State of the article's Karakeep request: the first task decides, as repeated requests reuse it. */
export const articleKarakeepState = sql<KarakeepState>`coalesce((select case when ${processingTasks.state} = 'succeeded' then 'saved' when ${processingTasks.state} in ('queued', 'running', 'paused_auth') then 'pending' else 'uncertain' end from ${processingTasks} where ${processingTasks.articleId} = ${articles.id} and ${processingTasks.action} = 'karakeep' order by ${processingTasks.createdAt}, ${processingTasks.id} limit 1), 'none')`;
export const articleHasFeedback = sql<boolean>`(exists (select 1 from ${tagVotes} where ${tagVotes.articleId} = ${articles.id} and ${tagVotes.value} <> 0) or exists (select 1 from ${sourceVotes} where ${sourceVotes.articleId} = ${articles.id} and ${sourceVotes.value} <> 0) or exists (select 1 from ${categoryVotes} where ${categoryVotes.articleId} = ${articles.id} and ${categoryVotes.value} <> 0))`;

export class ReaderStore {
  constructor(private readonly db: Database) {}
  async getArticle(id: string) {
    const [row] = await this.db.select({ ...getTableColumns(articles), hasSummary: sql<boolean>`${articleSummaries.articleId} is not null`, hasFeedback: articleHasFeedback, karakeepState: articleKarakeepState })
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
