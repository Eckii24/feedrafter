import { sql } from 'drizzle-orm';
import { check, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { articles } from './import.js';

export const articleSummaries = pgTable('article_summaries', {
  articleId: uuid('article_id').primaryKey().references(() => articles.id, { onDelete: 'cascade' }),
  text: text().notNull(),
  contentRevision: integer('content_revision').notNull(),
  limitation: text(),
  completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }).notNull(),
  /** Base prompt and model used for this summary (null for summaries from before provenance). */
  prompt: text(),
  model: text(),
}, t => [
  check('summary_prompt_size', sql`${t.prompt} is null or length(${t.prompt}) <= 8000`),
  check('summary_text_valid', sql`length(trim(${t.text})) > 0 and octet_length(${t.text}) <= 16384`),
  check('summary_revision_positive', sql`${t.contentRevision} > 0`),
]);

/**
 * Markdown formatting of an article's stored text (bookmarked articles only): the same content, structured for
 * reading. One row per article, for the content revision it was made from; the raw text stays the evidence.
 */
export const articleFormattedContents = pgTable('article_formatted_contents', {
  articleId: uuid('article_id').primaryKey().references(() => articles.id, { onDelete: 'cascade' }),
  text: text().notNull(),
  contentRevision: integer('content_revision').notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }).notNull(),
  model: text(),
}, t => [
  check('formatted_text_valid', sql`length(trim(${t.text})) > 0 and length(${t.text}) <= 1200000`),
  check('formatted_revision_positive', sql`${t.contentRevision} > 0`),
  check('formatted_model_size', sql`${t.model} is null or length(${t.model}) <= 200`),
]);
