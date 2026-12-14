CREATE TABLE "karakeep_imports" (
	"karakeep_id" text PRIMARY KEY NOT NULL,
	"article_id" uuid NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "karakeep_import_id" CHECK (length("karakeep_imports"."karakeep_id") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "reading_list_items" DROP CONSTRAINT "reading_list_added_via";--> statement-breakpoint
ALTER TABLE "karakeep_imports" ADD CONSTRAINT "karakeep_imports_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_list_items" ADD CONSTRAINT "reading_list_added_via" CHECK ("reading_list_items"."added_via" in ('article', 'url', 'karakeep'));