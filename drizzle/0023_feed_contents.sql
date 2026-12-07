CREATE TABLE "article_feed_contents" (
	"article_id" uuid PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "feed_content_bounds" CHECK (length(trim("article_feed_contents"."text")) > 0 and length("article_feed_contents"."text") <= 200000)
);
--> statement-breakpoint
ALTER TABLE "article_feed_contents" ADD CONSTRAINT "article_feed_contents_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;