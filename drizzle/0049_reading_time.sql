ALTER TABLE "article_contents" ADD COLUMN "media_seconds" integer;--> statement-breakpoint
ALTER TABLE "article_contents" ADD COLUMN "word_count" integer GENERATED ALWAYS AS (regexp_count("text", '\S+')) STORED;--> statement-breakpoint
ALTER TABLE "article_contents" ADD CONSTRAINT "content_media_seconds" CHECK ("article_contents"."media_seconds" is null or ("article_contents"."media_seconds" > 0 and "article_contents"."media_seconds" <= 86400));--> statement-breakpoint
-- The time cost ("duration": reading time or video length) joins every stored layout: right after the date, else at
-- the end of the first line; once per device, untouched where it already appears.
CREATE FUNCTION pg_temp.with_duration(layout jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  device text;
  lines jsonb;
  target int;
  line jsonb;
  item jsonb;
  result jsonb;
BEGIN
  IF layout IS NULL OR jsonb_typeof(layout) <> 'object' THEN RETURN layout; END IF;
  FOREACH device IN ARRAY ARRAY['mobile', 'desktop'] LOOP
    lines := layout -> device -> 'lines';
    CONTINUE WHEN lines IS NULL OR jsonb_typeof(lines) <> 'array' OR jsonb_array_length(lines) = 0;
    CONTINUE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(lines) l WHERE jsonb_typeof(l) = 'array' AND l ? 'duration');
    target := coalesce((SELECT min(i - 1) FROM jsonb_array_elements(lines) WITH ORDINALITY e(l, i) WHERE jsonb_typeof(l) = 'array' AND l ? 'date'), 0);
    line := lines -> target;
    IF jsonb_typeof(line) <> 'array' THEN line := '[]'::jsonb; END IF;
    IF line ? 'date' THEN
      result := '[]'::jsonb;
      FOR item IN SELECT value FROM jsonb_array_elements(line) LOOP
        result := result || jsonb_build_array(item);
        IF item = '"date"'::jsonb THEN result := result || '["duration"]'::jsonb; END IF;
      END LOOP;
    ELSE
      result := line || '["duration"]'::jsonb;
    END IF;
    layout := jsonb_set(layout, ARRAY[device, 'lines', target::text], result);
  END LOOP;
  RETURN layout;
END $$;--> statement-breakpoint
UPDATE "app_settings" SET "list_layout" = pg_temp.with_duration("list_layout") WHERE "list_layout" IS NOT NULL;--> statement-breakpoint
UPDATE "reader_views" SET "layout" = pg_temp.with_duration("layout") WHERE "layout" IS NOT NULL;--> statement-breakpoint
DROP FUNCTION pg_temp.with_duration(jsonb);
