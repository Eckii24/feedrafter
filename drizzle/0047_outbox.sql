-- "Mail" becomes the generic outbox ("Weitergeben"): marked for an external system, done once acknowledged.
ALTER TABLE "articles" DROP CONSTRAINT "article_mail_state";--> statement-breakpoint
DROP INDEX "articles_mail_queue_idx";--> statement-breakpoint
ALTER TABLE "articles" RENAME COLUMN "mail_state" TO "outbox_state";--> statement-breakpoint
ALTER TABLE "articles" RENAME COLUMN "mail_selected_at" TO "outbox_marked_at";--> statement-breakpoint
ALTER TABLE "articles" ALTER COLUMN "outbox_state" SET DEFAULT 'none';--> statement-breakpoint
UPDATE "articles" SET "outbox_state" = CASE "outbox_state" WHEN 'not_selected' THEN 'none' WHEN 'selected' THEN 'marked' ELSE 'done' END;--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "article_outbox_state" CHECK ("articles"."outbox_state" in ('none', 'marked', 'done') and (("articles"."outbox_state" = 'none') = ("articles"."outbox_marked_at" is null)));--> statement-breakpoint
CREATE INDEX "articles_outbox_idx" ON "articles" USING btree ("outbox_marked_at","id") WHERE "articles"."outbox_state" = 'marked';--> statement-breakpoint
ALTER TABLE "app_settings" RENAME COLUMN "signal_weight_mail" TO "signal_weight_outbox";--> statement-breakpoint
-- Saved row layouts name the action "outbox" now.
UPDATE "app_settings" SET "list_layout" = replace("list_layout"::text, '"mail"', '"outbox"')::jsonb WHERE "list_layout" IS NOT NULL;--> statement-breakpoint
UPDATE "reader_views" SET "layout" = replace("layout"::text, '"mail"', '"outbox"')::jsonb WHERE "layout" IS NOT NULL;
