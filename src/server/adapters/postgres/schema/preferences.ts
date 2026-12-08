import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, primaryKey, smallint, timestamp, uuid } from 'drizzle-orm/pg-core';
import { articles, sources } from './import.js';
import { categories, tags } from './enrichment.js';

export const tagVotes = pgTable('tag_votes', {
  articleId: uuid('article_id').notNull().references(() => articles.id, { onDelete: 'cascade' }),
  tagId: uuid('tag_id').notNull().references(() => tags.id),
  value: integer().notNull(),
  votedAt: timestamp('voted_at', { withTimezone: true }).notNull(),
}, t => [primaryKey({ columns: [t.articleId, t.tagId] }), check('tag_vote_value', sql`${t.value} in (-1, 0, 1)`)]);
export const sourceVotes = pgTable('source_votes', {
  articleId: uuid('article_id').notNull().references(() => articles.id, { onDelete: 'cascade' }),
  sourceId: uuid('source_id').notNull().references(() => sources.id),
  value: integer().notNull(),
  votedAt: timestamp('voted_at', { withTimezone: true }).notNull(),
}, t => [primaryKey({ columns: [t.articleId, t.sourceId] }), check('source_vote_value', sql`${t.value} in (-1, 0, 1)`)]);
export const categoryVotes = pgTable('category_votes', {
  articleId: uuid('article_id').notNull().references(() => articles.id, { onDelete: 'cascade' }),
  categoryId: uuid('category_id').notNull().references(() => categories.id),
  value: integer().notNull(),
  votedAt: timestamp('voted_at', { withTimezone: true }).notNull(),
}, t => [primaryKey({ columns: [t.articleId, t.categoryId] }), check('category_vote_value', sql`${t.value} in (-1, 0, 1)`), index('category_votes_category_idx').on(t.categoryId)]);
/** One thumbs-up/down for the whole article: applies to every target without its own vote on that article. */
export const articleVotes = pgTable('article_votes', {
  articleId: uuid('article_id').primaryKey().references(() => articles.id, { onDelete: 'cascade' }),
  value: smallint().notNull(),
  votedAt: timestamp('voted_at', { withTimezone: true }).notNull(),
}, t => [check('article_vote_value', sql`${t.value} in (-1, 0, 1)`)]);
