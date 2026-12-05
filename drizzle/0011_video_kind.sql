CREATE TABLE "article_kind_corrections" (
	"article_id" uuid PRIMARY KEY NOT NULL,
	"previous_kind" text NOT NULL,
	"corrected_kind" text NOT NULL,
	"corrected_at" timestamp with time zone NOT NULL,
	CONSTRAINT "article_kind_correction_values" CHECK ("article_kind_corrections"."previous_kind" in ('article', 'video') and "article_kind_corrections"."corrected_kind" in ('article', 'video') and "article_kind_corrections"."previous_kind" <> "article_kind_corrections"."corrected_kind")
);
--> statement-breakpoint
ALTER TABLE "article_kind_corrections" ADD CONSTRAINT "article_kind_corrections_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Correct stored YouTube links that were imported as articles. Only the kind
-- changes; URLs, read flags, scores and history stay untouched. Each change is
-- recorded so it can be reverted exactly:
--   update articles a set kind = c.previous_kind from article_kind_corrections c where c.article_id = a.id;
-- The pattern mirrors src/server/domain/article-kind.ts.
INSERT INTO "article_kind_corrections" ("article_id", "previous_kind", "corrected_kind", "corrected_at")
SELECT a.id, a.kind, 'video', now() FROM "articles" a
WHERE a.kind = 'article' AND a.url IS NOT NULL AND (
  a.url ~ '^https://(?:[Ww][Ww][Ww]\.|[Mm]\.)?[Yy][Oo][Uu][Tt][Uu][Bb][Ee]\.[Cc][Oo][Mm]/watch\?(?:[^#]*&)?v=[A-Za-z0-9_-]{11}(?:[&#]|$)'
  OR a.url ~ '^https://(?:[Ww][Ww][Ww]\.|[Mm]\.)?[Yy][Oo][Uu][Tt][Uu][Bb][Ee]\.[Cc][Oo][Mm]/(?:shorts|embed|live)/[A-Za-z0-9_-]{11}/?(?:[?#]|$)'
  OR a.url ~ '^https://[Yy][Oo][Uu][Tt][Uu]\.[Bb][Ee]/[A-Za-z0-9_-]{11}/?(?:[?#]|$)'
)
ON CONFLICT ("article_id") DO NOTHING;
--> statement-breakpoint
UPDATE "articles" a SET kind = 'video' FROM "article_kind_corrections" c
WHERE c.article_id = a.id AND c.corrected_kind = 'video' AND a.kind = 'article';
