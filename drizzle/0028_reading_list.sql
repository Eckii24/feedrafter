CREATE TABLE "reading_list_items" (
	"article_id" uuid PRIMARY KEY NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_via" text NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "reading_list_added_via" CHECK ("reading_list_items"."added_via" in ('article', 'url'))
);
--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "reading_list_backend" text DEFAULT 'karakeep' NOT NULL;--> statement-breakpoint
ALTER TABLE "reading_list_items" ADD CONSTRAINT "reading_list_items_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "settings_reading_list_backend" CHECK ("app_settings"."reading_list_backend" in ('native', 'karakeep'));