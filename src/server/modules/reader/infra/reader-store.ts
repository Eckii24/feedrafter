import { and, eq, getTableColumns, inArray, ne, sql } from "drizzle-orm";
import type { Database } from "../../../kernel/db/client.js";
import { articleContents, articles, articleSummaries, importContexts, articleVotes, categoryVotes, processingTasks, readingListItems, sourceVotes, tagVotes } from "../../../kernel/db/schema/index.js";

import type { ReadingListState } from "../../../../shared/reading-list.js";

export type KarakeepState = 'none' | 'pending' | 'saved' | 'uncertain';
/** State of the article's Karakeep request: the first task decides, as repeated requests reuse it. */
export const articleKarakeepState = sql<KarakeepState>`coalesce((select case when ${processingTasks.state} = 'succeeded' then 'saved' when ${processingTasks.state} in ('queued', 'running', 'paused_auth') then 'pending' else 'uncertain' end from ${processingTasks} where ${processingTasks.articleId} = ${articles.id} and ${processingTasks.action} = 'karakeep' order by ${processingTasks.createdAt}, ${processingTasks.id} limit 1), 'none')`;
export const articleInNativeReadingList = sql<boolean>`exists (select 1 from ${readingListItems} where ${readingListItems.articleId} = ${articles.id} and ${readingListItems.archivedAt} is null)`;
export const articleReadingListState = sql<ReadingListState>`case when ${articleInNativeReadingList} then 'saved' else 'none' end`;

/** Words per minute of the estimated reading time. */
export const READING_WORDS_PER_MINUTE = 230;
/** Time cost in seconds: a video's length; an article's reading time from its text (none for a bare feed excerpt). */
export const articleDurationSeconds = sql<number | null>`(select case when ${articles.kind} = 'video' then ${articleContents.mediaSeconds} when ${articleContents.quality} = 'metadata' or ${articleContents.wordCount} = 0 then null else ceil(${articleContents.wordCount} * 60.0 / ${sql.raw(String(READING_WORDS_PER_MINUTE))})::int end from ${articleContents} where ${articleContents.articleId} = ${articles.id})`;

/** Legacy neutral votes do not count as reader feedback; detached non-neutral votes (tag or category no longer assigned) do. */
export const articleHasFeedback = sql<boolean>`(exists (select 1 from ${articleVotes} where ${articleVotes.articleId} = ${articles.id} and ${articleVotes.value} <> 0) or exists (select 1 from ${tagVotes} where ${tagVotes.articleId} = ${articles.id} and ${tagVotes.value} <> 0) or exists (select 1 from ${sourceVotes} where ${sourceVotes.articleId} = ${articles.id} and ${sourceVotes.value} <> 0) or exists (select 1 from ${categoryVotes} where ${categoryVotes.articleId} = ${articles.id} and ${categoryVotes.value} <> 0))`;

export class ReaderStore {
  constructor(private readonly db: Database) {}
  async getArticle(id: string) {
    const [row] = await this.db.select({ ...getTableColumns(articles), origin: importContexts.kind, hasSummary: sql<boolean>`${articleSummaries.articleId} is not null`, hasFeedback: articleHasFeedback, karakeepState: articleKarakeepState, readingListState: articleReadingListState, durationSeconds: articleDurationSeconds })
      .from(articles).innerJoin(importContexts, eq(importContexts.id, articles.contextId)).leftJoin(articleSummaries, eq(articleSummaries.articleId, articles.id)).where(eq(articles.id, id));
    return row ?? null;
  }
  async setRead(id: string, isRead: boolean) {
    return this.patch(id, { isRead });
  }
  /** Local state only: neither flag is acknowledged to FreshRSS. `read_at`/`favorited_at` follow the transitions. */
  async patch(id: string, values: { isRead?: boolean; isFavorite?: boolean }) {
    const [row] = await this.db.update(articles).set({
      ...(values.isRead !== undefined ? readStateValues(values.isRead) : {}),
      ...(values.isFavorite !== undefined ? { isFavorite: values.isFavorite, favoritedAt: values.isFavorite ? sql`case when ${articles.isFavorite} then ${articles.favoritedAt} else now() end` : null } : {}),
    }).where(eq(articles.id, id)).returning();
    return row ?? null;
  }
  /** Local read state only; returns how many articles changed (FreshRSS is not acknowledged). */
  async setReadState(ids: string[], isRead: boolean) {
    const rows = await this.db.update(articles).set(readStateValues(isRead)).where(and(inArray(articles.id, ids), ne(articles.isRead, isRead))).returning({ id: articles.id });
    return rows.length;
  }
  /** Records the first time the article (or its summary or raw text) was expanded; idempotent, never cleared. False when unknown. */
  async markOpened(id: string, what: 'article' | 'summary' | 'content') {
    const key = ({ article: 'openedAt', summary: 'summaryOpenedAt', content: 'contentOpenedAt' } as const)[what];
    const [row] = await this.db.update(articles).set({ [key]: sql`coalesce(${articles[key]}, now())` })
      .where(eq(articles.id, id)).returning({ id: articles.id });
    return Boolean(row);
  }
}

/** Read state plus its timestamp: set on the transition to read, kept while read, cleared when unread. */
export function readStateValues(isRead: boolean) {
  return { isRead, readAt: isRead ? sql`case when ${articles.isRead} then ${articles.readAt} else now() end` : null };
}
