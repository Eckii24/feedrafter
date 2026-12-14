import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { articles } from "./import.js";

export const readingListItems = pgTable("reading_list_items", {
  articleId: uuid("article_id").primaryKey().references(() => articles.id, { onDelete: "cascade" }),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  addedVia: text("added_via", { enum: ["article", "url", "karakeep"] }).notNull(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
}, t => [
  check("reading_list_added_via", sql`${t.addedVia} in ('article', 'url', 'karakeep')`),
]);

/** One-time takeover of active Karakeep bookmarks: which bookmark became which article (makes a rerun a no-op). */
export const karakeepImports = pgTable("karakeep_imports", {
  karakeepId: text("karakeep_id").primaryKey(),
  articleId: uuid("article_id").notNull().references(() => articles.id, { onDelete: "cascade" }),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  check("karakeep_import_id", sql`length(${t.karakeepId}) between 1 and 200`),
]);
