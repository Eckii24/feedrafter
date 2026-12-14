import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Saved reader views: a name plus the complete list filter (status, sources, tags, categories, kind,
 * summary, feedback, title, sort, direction and optionally the grouping). The view with the lowest position is the start view.
 * The filter shape is validated by the API; see `readerViewFiltersSchema` in http/app.ts.
 */
export const readerViews = pgTable("reader_views", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  position: integer().notNull(),
  filters: jsonb().notNull(),
  /** Own row layout (src/shared/list-layout.ts); null uses the default from app_settings. */
  layout: jsonb(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("reader_view_name", sql`length(trim(${t.name})) between 1 and 60`),
  check("reader_view_position", sql`${t.position} >= 0`),
  check("reader_view_filters", sql`jsonb_typeof(${t.filters}) = 'object'`),
  check("reader_view_layout", sql`${t.layout} is null or jsonb_typeof(${t.layout}) = 'object'`),
  index("reader_views_position_idx").on(t.position, t.createdAt),
]);
