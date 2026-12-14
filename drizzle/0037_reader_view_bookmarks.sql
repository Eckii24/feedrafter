-- Bookmarks are a list of their own: the seeded "Ungelesen" view (only while it still has its original filter)
-- shows unread articles without a bookmark, and a new "Später" view shows the unread bookmarked ones.
UPDATE "reader_views" SET "filters" = "filters" || '{"bookmark":"without"}'::jsonb
WHERE "name" = 'Ungelesen' AND NOT ("filters" ? 'bookmark') AND "filters"->>'read' = 'unread'
  AND "filters"->>'kind' = '' AND "filters"->'sources' = '[]'::jsonb AND "filters"->'tags' = '[]'::jsonb AND "filters"->'categories' = '[]'::jsonb
  AND "filters"->>'summary' = '' AND "filters"->>'feedback' = '' AND "filters"->>'title' = '' AND coalesce("filters"->>'group', '') = '';
--> statement-breakpoint
WITH anchor AS (
  SELECT coalesce((SELECT "position" + 1 FROM "reader_views" WHERE "name" = 'Ungelesen' ORDER BY "position", "created_at" LIMIT 1), 1) AS "at"
), shifted AS (
  UPDATE "reader_views" SET "position" = "position" + 1 FROM anchor
  WHERE "reader_views"."position" >= anchor."at"
    AND NOT EXISTS (SELECT 1 FROM "reader_views" WHERE "name" = 'Später') AND (SELECT count(*) FROM "reader_views") < 20
  RETURNING 1
)
INSERT INTO "reader_views" ("name", "position", "filters")
SELECT 'Später', anchor."at", '{"read":"unread","kind":"","sources":[],"tags":[],"categories":[],"summary":"","feedback":"","title":"","sort":"date","scoreId":"","direction":"desc","group":"","groupScoreId":"","bookmark":"with"}'::jsonb
FROM anchor
WHERE NOT EXISTS (SELECT 1 FROM "reader_views" WHERE "name" = 'Später') AND (SELECT count(*) FROM "reader_views") < 20
  AND (SELECT count(*) FROM shifted) >= 0;
