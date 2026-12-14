CREATE TABLE "article_search" (
	"article_id" uuid PRIMARY KEY NOT NULL,
	"document" "tsvector" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "article_search" ADD CONSTRAINT "article_search_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "article_search_document_idx" ON "article_search" USING gin ("document");--> statement-breakpoint
-- The search document of one article: title (A), summary (B), and the formatted text, else the raw text, else the
-- saved feed or Karakeep text (C). 'simple' keeps every language searchable; queries match word prefixes.
CREATE FUNCTION refresh_article_search(target uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO article_search (article_id, document, updated_at)
  SELECT a.id,
    setweight(to_tsvector('simple', coalesce(a.title, '')), 'A') ||
    setweight(to_tsvector('simple', left(coalesce(s.text, ''), 50000)), 'B') ||
    setweight(to_tsvector('simple', left(coalesce(f.text, c.text, fc.text, ''), 200000)), 'C'),
    now()
  FROM articles a
  LEFT JOIN article_summaries s ON s.article_id = a.id
  LEFT JOIN article_formatted_contents f ON f.article_id = a.id
  LEFT JOIN article_contents c ON c.article_id = a.id
  LEFT JOIN article_feed_contents fc ON fc.article_id = a.id
  WHERE a.id = target
  ON CONFLICT (article_id) DO UPDATE SET document = excluded.document, updated_at = excluded.updated_at;
$$;
--> statement-breakpoint
CREATE FUNCTION article_search_from_article() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM refresh_article_search(NEW.id); RETURN NULL; END $$;
--> statement-breakpoint
CREATE FUNCTION article_search_from_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN PERFORM refresh_article_search(OLD.article_id); ELSE PERFORM refresh_article_search(NEW.article_id); END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER article_search_article AFTER INSERT OR UPDATE OF title ON articles FOR EACH ROW EXECUTE FUNCTION article_search_from_article();
--> statement-breakpoint
CREATE TRIGGER article_search_content AFTER INSERT OR UPDATE OF text OR DELETE ON article_contents FOR EACH ROW EXECUTE FUNCTION article_search_from_text();
--> statement-breakpoint
CREATE TRIGGER article_search_formatted AFTER INSERT OR UPDATE OF text OR DELETE ON article_formatted_contents FOR EACH ROW EXECUTE FUNCTION article_search_from_text();
--> statement-breakpoint
CREATE TRIGGER article_search_summary AFTER INSERT OR UPDATE OF text OR DELETE ON article_summaries FOR EACH ROW EXECUTE FUNCTION article_search_from_text();
--> statement-breakpoint
CREATE TRIGGER article_search_feed AFTER INSERT OR UPDATE OF text OR DELETE ON article_feed_contents FOR EACH ROW EXECUTE FUNCTION article_search_from_text();
--> statement-breakpoint
SELECT refresh_article_search(id) FROM articles;
