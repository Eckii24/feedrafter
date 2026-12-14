ALTER TABLE "app_settings" ADD COLUMN "list_layout" jsonb;--> statement-breakpoint
ALTER TABLE "reader_views" ADD COLUMN "layout" jsonb;--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "settings_list_layout" CHECK ("app_settings"."list_layout" is null or jsonb_typeof("app_settings"."list_layout") = 'object');--> statement-breakpoint
ALTER TABLE "reader_views" ADD CONSTRAINT "reader_view_layout" CHECK ("reader_views"."layout" is null or jsonb_typeof("reader_views"."layout") = 'object');