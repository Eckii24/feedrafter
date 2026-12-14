import { customType, index, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { articles } from "./import.js";

const tsvector = customType<{ data: string; driverData: string }>({ dataType: () => "tsvector" });

/**
 * Full-text search document of an article: title (weight A), summary (B) and the formatted text, else the raw text (C).
 * Kept current by database triggers on those tables (migration 0038); readers only query it.
 */
export const articleSearch = pgTable("article_search", {
  articleId: uuid("article_id").primaryKey().references(() => articles.id, { onDelete: "cascade" }),
  document: tsvector().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("article_search_document_idx").using("gin", t.document)]);
