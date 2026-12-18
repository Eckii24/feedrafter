-- All scores come in two row items: `scores` (badges with values, long) and `scoreDots` (coloured dots, short). Until now
-- `scores` in the title's line showed dots on narrow screens. Every stored mobile layer keeps its look: its lines are
-- resolved as before (src/shared/list-layout.ts, resolveLayout), `scores` in the title's line becomes `scoreDots`, and
-- every line the new chain would resolve differently becomes an own line. Desktop rows do not change.
-- Chains: settings mobile -> settings desktop -> built-in desktop; view mobile -> settings mobile -> view desktop ->
-- settings desktop -> built-in desktop (the built-in mobile row instead of the settings while none are saved).
CREATE FUNCTION pg_temp.builtin(name text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE name
    WHEN 'desktop' THEN '{"line1": ["source", "date", "duration", "category", "summaryChip", "feedbackChip"], "line2": ["title", "scores"], "line3": []}'::jsonb
    WHEN 'old-mobile' THEN '{"line1": ["source", "date", "duration", "category", "states"], "line2": ["title", "scores"], "line3": []}'::jsonb
    ELSE '{"line1": ["source", "date", "duration", "category", "states"], "line2": ["title", "scoreDots"], "line3": []}'::jsonb
  END
$$;--> statement-breakpoint
-- The three lines of a chain (most specific layer first): each from the first layer that sets it; items go to the line
-- of the lowest layer, then the earliest line; a missing title goes first into line 2.
CREATE FUNCTION pg_temp.resolve(chain jsonb[]) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  lines jsonb[] := ARRAY['[]'::jsonb, '[]'::jsonb, '[]'::jsonb];
  seen text[] := '{}';
  line record;
  item text;
BEGIN
  FOR line IN
    SELECT g.n, (SELECT min(c.level) FROM unnest(chain) WITH ORDINALITY AS c(layer, level) WHERE c.layer ? ('line' || g.n)) AS level
    FROM generate_series(1, 3) AS g(n) ORDER BY 2 NULLS LAST, 1
  LOOP
    IF line.level IS NULL THEN CONTINUE; END IF;
    FOR item IN SELECT jsonb_array_elements_text(chain[line.level] -> ('line' || line.n)) LOOP
      IF NOT item = ANY(seen) THEN seen := seen || item; lines[line.n] := lines[line.n] || to_jsonb(item); END IF;
    END LOOP;
  END LOOP;
  IF NOT 'title' = ANY(seen) THEN lines[2] := '["title"]'::jsonb || lines[2]; END IF;
  RETURN to_jsonb(lines);
END
$$;--> statement-breakpoint
-- Resolved lines as the mobile row showed them: `scores` in the title's line as dots.
CREATE FUNCTION pg_temp.dotted(lines jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_agg(CASE WHEN line ? 'title' THEN
    (SELECT coalesce(jsonb_agg(CASE WHEN e = '"scores"'::jsonb THEN '"scoreDots"'::jsonb ELSE e END ORDER BY i), '[]'::jsonb) FROM jsonb_array_elements(line) WITH ORDINALITY AS t(e, i))
    ELSE line END ORDER BY n) FROM jsonb_array_elements(lines) WITH ORDINALITY AS l(line, n)
$$;--> statement-breakpoint
-- `layer` (the first of a mobile chain, followed by `rest`) with its lines changed until the chain resolves to `expected`.
CREATE FUNCTION pg_temp.fit(layer jsonb, rest jsonb[], expected jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  n int;
  resolved jsonb;
BEGIN
  -- Own lines keep their order with `scores` as dots wherever the title is.
  FOR n IN 1..3 LOOP
    IF layer ? ('line' || n) THEN layer := jsonb_set(layer, ARRAY['line' || n], pg_temp.dotted(jsonb_build_array(layer -> ('line' || n))) -> 0); END IF;
  END LOOP;
  -- Each pass makes at least one more line own, so three passes suffice.
  FOR pass IN 1..3 LOOP
    resolved := pg_temp.resolve(ARRAY[layer] || rest);
    EXIT WHEN resolved = expected;
    FOR n IN 1..3 LOOP
      IF resolved -> (n - 1) IS DISTINCT FROM expected -> (n - 1) THEN layer := jsonb_set(layer, ARRAY['line' || n], expected -> (n - 1)); EXIT; END IF;
    END LOOP;
  END LOOP;
  RETURN layer;
END
$$;--> statement-breakpoint
CREATE TEMP TABLE old_settings AS
  SELECT list_layout -> 'desktop' AS desktop, list_layout -> 'mobile' AS mobile FROM app_settings
  WHERE id = 1 AND jsonb_typeof(list_layout -> 'mobile') = 'object' AND jsonb_typeof(list_layout -> 'desktop') = 'object';--> statement-breakpoint
UPDATE app_settings SET list_layout = jsonb_set(list_layout, '{mobile}', pg_temp.fit(o.mobile, ARRAY[o.desktop, pg_temp.builtin('desktop')],
  pg_temp.dotted(pg_temp.resolve(ARRAY[o.mobile, o.desktop, pg_temp.builtin('desktop')]))))
FROM old_settings o WHERE id = 1;--> statement-breakpoint
WITH s AS (
  SELECT coalesce((SELECT desktop FROM old_settings), '{}'::jsonb) AS desktop,
    coalesce((SELECT mobile FROM old_settings), pg_temp.builtin('old-mobile')) AS old_mobile,
    coalesce((SELECT list_layout -> 'mobile' FROM app_settings WHERE id = 1 AND EXISTS (SELECT FROM old_settings)), pg_temp.builtin('mobile')) AS new_mobile
)
UPDATE reader_views v SET layout = jsonb_set(v.layout, '{mobile}', pg_temp.fit(v.layout -> 'mobile', ARRAY[s.new_mobile, v.layout -> 'desktop', s.desktop, pg_temp.builtin('desktop')],
  pg_temp.dotted(pg_temp.resolve(ARRAY[v.layout -> 'mobile', s.old_mobile, v.layout -> 'desktop', s.desktop, pg_temp.builtin('desktop')]))))
FROM s WHERE jsonb_typeof(v.layout -> 'mobile') = 'object' AND jsonb_typeof(v.layout -> 'desktop') = 'object';--> statement-breakpoint
DROP TABLE old_settings;--> statement-breakpoint
DROP FUNCTION pg_temp.fit(jsonb, jsonb[], jsonb);--> statement-breakpoint
DROP FUNCTION pg_temp.dotted(jsonb);--> statement-breakpoint
DROP FUNCTION pg_temp.resolve(jsonb[]);--> statement-breakpoint
DROP FUNCTION pg_temp.builtin(text);
