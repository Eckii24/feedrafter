ALTER TABLE "app_settings" ADD COLUMN "tag_catalog_limit" integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "tag_new_per_article" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "tag_cleanup_target" integer DEFAULT 80 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "settings_tag_catalog_limit" CHECK ("app_settings"."tag_catalog_limit" between 10 and 1000);--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "settings_tag_new_per_article" CHECK ("app_settings"."tag_new_per_article" between 0 and 10);--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "settings_tag_cleanup_target" CHECK ("app_settings"."tag_cleanup_target" >= 1 and "app_settings"."tag_cleanup_target" < "app_settings"."tag_catalog_limit");