CREATE TABLE "reader_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"filters" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reader_view_name" CHECK (length(trim("reader_views"."name")) between 1 and 60),
	CONSTRAINT "reader_view_position" CHECK ("reader_views"."position" >= 0),
	CONSTRAINT "reader_view_filters" CHECK (jsonb_typeof("reader_views"."filters") = 'object')
);
--> statement-breakpoint
CREATE INDEX "reader_views_position_idx" ON "reader_views" USING btree ("position","created_at");--> statement-breakpoint
-- Seed the four former fixed status buttons. They take the saved reader defaults (sort, direction),
-- and the view matching the default status comes first, so the reader starts as before.
INSERT INTO "reader_views" ("name", "position", "filters")
SELECT v.name,
  CASE WHEN v.read = coalesce(a.default_read_filter, 'unread') THEN 0 ELSE v.ord END,
  jsonb_build_object('read', v.read, 'kind', '', 'sources', '[]'::jsonb, 'tags', '[]'::jsonb, 'categories', '[]'::jsonb,
    'summary', '', 'feedback', '', 'title', '', 'sort', coalesce(a.default_sort, 'date'),
    'scoreId', coalesce(a.default_score_id::text, ''), 'direction', coalesce(a.default_direction, 'desc'))
FROM (VALUES ('Ungelesen', 'unread', 1), ('Alle', 'all', 2), ('Gelesen', 'read', 3), ('★ Favoriten', 'favorites', 4)) AS v(name, read, ord)
LEFT JOIN "app_settings" a ON a.id = 1;
