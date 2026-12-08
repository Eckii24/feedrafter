CREATE TABLE "article_votes" (
	"article_id" uuid PRIMARY KEY NOT NULL,
	"value" smallint NOT NULL,
	"voted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "article_vote_value" CHECK ("article_votes"."value" in (-1, 0, 1))
);
--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "signal_weight_target" double precision DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "signal_weight_article" double precision DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "signal_weight_summary_opened" double precision DEFAULT 0.5 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "signal_weight_favorite" double precision DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "signal_weight_karakeep" double precision DEFAULT 1.5 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "signal_weight_mail" double precision DEFAULT 1.5 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "signal_weight_skip" double precision DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "summary_opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "favorited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "article_votes" ADD CONSTRAINT "article_votes_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "settings_signal_weights" CHECK ("app_settings"."signal_weight_target" > 0 and "app_settings"."signal_weight_target" < 'Infinity'::float8 and "app_settings"."signal_weight_article" > 0 and "app_settings"."signal_weight_article" < 'Infinity'::float8 and "app_settings"."signal_weight_summary_opened" >= 0 and "app_settings"."signal_weight_summary_opened" < 'Infinity'::float8 and "app_settings"."signal_weight_favorite" >= 0 and "app_settings"."signal_weight_favorite" < 'Infinity'::float8 and "app_settings"."signal_weight_karakeep" >= 0 and "app_settings"."signal_weight_karakeep" < 'Infinity'::float8 and "app_settings"."signal_weight_mail" >= 0 and "app_settings"."signal_weight_mail" < 'Infinity'::float8 and "app_settings"."signal_weight_skip" <= 0 and "app_settings"."signal_weight_skip" > '-Infinity'::float8);--> statement-breakpoint
-- Existing favourites keep counting; their import time approximates when they became favourites.
UPDATE "articles" SET "favorited_at" = "imported_at" WHERE "is_favorite";--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "article_favorited_at" CHECK ("articles"."is_favorite" = ("articles"."favorited_at" is not null));--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "article_read_at" CHECK ("articles"."read_at" is null or "articles"."is_read");