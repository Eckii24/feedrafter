-- Manual articles looked up before publication dates were read get one more lookup: the worker takes the page's
-- date (title and source only change while they are still the placeholders). The import time stays the fallback.
DELETE FROM "manual_page_metadata" m USING "articles" a
WHERE a."id" = m."article_id" AND a."published_at" IS NULL AND m."outcome" = 'done';
