import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { articles } from "./import.js";

export const readingListItems = pgTable("reading_list_items", {
  articleId: uuid("article_id").primaryKey().references(() => articles.id, { onDelete: "cascade" }),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  addedVia: text("added_via", { enum: ["article", "url"] }).notNull(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
}, t => [
  check("reading_list_added_via", sql`${t.addedVia} in ('article', 'url')`),
]);
