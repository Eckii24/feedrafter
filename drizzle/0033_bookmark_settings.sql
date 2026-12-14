ALTER TABLE "app_settings" ADD COLUMN "karakeep_mirror" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "signal_weight_bookmark" double precision DEFAULT 1.5 NOT NULL;--> statement-breakpoint
-- Bookmarks are always native now. Whoever used Karakeep as the reading list keeps it as a mirror,
-- and the former Karakeep signal weight becomes the bookmark weight.
UPDATE "app_settings" SET "karakeep_mirror" = ("reading_list_backend" = 'karakeep'), "signal_weight_bookmark" = "signal_weight_karakeep";--> statement-breakpoint
-- Articles confirmed in Karakeep become bookmarks (saved when the request succeeded). An article removed
-- from the native list earlier keeps its removal.
INSERT INTO "reading_list_items" ("article_id", "added_at", "added_via")
SELECT "article_id", max(coalesce("ended_at", "updated_at")), 'article' FROM "processing_tasks"
WHERE "action" = 'karakeep' AND "state" = 'succeeded' GROUP BY "article_id"
ON CONFLICT ("article_id") DO NOTHING;
