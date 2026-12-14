CREATE TABLE "article_formatted_contents" (
	"article_id" uuid PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"content_revision" integer NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"model" text,
	CONSTRAINT "formatted_text_valid" CHECK (length(trim("article_formatted_contents"."text")) > 0 and length("article_formatted_contents"."text") <= 1200000),
	CONSTRAINT "formatted_revision_positive" CHECK ("article_formatted_contents"."content_revision" > 0),
	CONSTRAINT "formatted_model_size" CHECK ("article_formatted_contents"."model" is null or length("article_formatted_contents"."model") <= 200)
);
--> statement-breakpoint
ALTER TABLE "model_roles" DROP CONSTRAINT "model_role_name";--> statement-breakpoint
ALTER TABLE "article_formatted_contents" ADD CONSTRAINT "article_formatted_contents_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_roles" ADD CONSTRAINT "model_role_name" CHECK ("model_roles"."role" in ('quality', 'category', 'tags', 'scores', 'extraction_agent', 'context_reduction', 'summary', 'formatting', 'chat', 'transcription'));--> statement-breakpoint
INSERT INTO "model_roles" ("role", "provider", "model") VALUES ('formatting', NULL, NULL) ON CONFLICT ("role") DO NOTHING;
