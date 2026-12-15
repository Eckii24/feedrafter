CREATE TABLE "manual_page_metadata" (
	"article_id" uuid PRIMARY KEY NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	CONSTRAINT "manual_page_metadata_outcome" CHECK (length("manual_page_metadata"."outcome") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "manual_page_metadata" ADD CONSTRAINT "manual_page_metadata_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;