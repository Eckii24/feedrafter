-- Row layouts become layered (src/shared/list-layout.ts): per device the groups line1–3, left, right and menu are each
-- set ("own") or absent ("inherited"). Every stored layout keeps its look: a group equal to what it would inherit is
-- left out, every other group stays own. Chains: settings desktop -> built-in desktop; settings mobile -> settings
-- desktop; view desktop -> settings desktop; view mobile -> settings mobile -> view desktop -> settings desktop.
CREATE FUNCTION pg_temp.layer(device jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('line1', device -> 'lines' -> 0, 'line2', device -> 'lines' -> 1, 'line3', device -> 'lines' -> 2,
    'left', device -> 'left', 'right', device -> 'right', 'menu', device -> 'menu'))
$$;--> statement-breakpoint
-- The groups of `layer` that differ from `inherited` (resolved: every group present).
CREATE FUNCTION pg_temp.own(layer jsonb, inherited jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) FROM jsonb_each(layer) WHERE inherited -> key IS DISTINCT FROM value
$$;--> statement-breakpoint
CREATE FUNCTION pg_temp.builtin(device text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE device
    WHEN 'desktop' THEN '{"line1": ["source", "date", "duration", "category", "summaryChip", "feedbackChip"], "line2": ["title", "scores"], "line3": [], "left": ["read"], "right": ["favorite", "outbox", "bookmark"], "menu": ["summarize", "original", "vote", "|", "reevaluate", "recategorize", "retag"]}'::jsonb
    ELSE '{"line1": ["source", "date", "duration", "category", "states"], "line2": ["title", "scores"], "line3": [], "left": ["read"], "right": [], "menu": ["favorite", "outbox", "bookmark", "|", "summarize", "original", "vote", "|", "reevaluate", "recategorize", "retag"]}'::jsonb
  END
$$;--> statement-breakpoint
CREATE TEMP TABLE old_settings AS SELECT list_layout FROM app_settings WHERE id = 1 AND list_layout IS NOT NULL AND list_layout -> 'desktop' ? 'lines';--> statement-breakpoint
UPDATE app_settings SET list_layout = jsonb_build_object(
  'desktop', pg_temp.own(pg_temp.layer(list_layout -> 'desktop'), pg_temp.builtin('desktop')),
  'mobile', pg_temp.own(pg_temp.layer(list_layout -> 'mobile'), pg_temp.layer(list_layout -> 'desktop')))
WHERE list_layout IS NOT NULL AND list_layout -> 'desktop' ? 'lines';--> statement-breakpoint
-- The settings as views inherit them, resolved per device (the built-in layout while none is saved).
CREATE TEMP TABLE base AS
  SELECT coalesce((SELECT pg_temp.layer(list_layout -> 'desktop') FROM old_settings), pg_temp.builtin('desktop')) AS desktop,
    -- Mobile as saved, else nothing: groups the settings' mobile layer leaves out come from the desktop chain.
    coalesce((SELECT pg_temp.own(pg_temp.layer(list_layout -> 'mobile'), pg_temp.layer(list_layout -> 'desktop')) FROM old_settings), pg_temp.builtin('mobile')) AS mobile;--> statement-breakpoint
WITH converted AS (
  SELECT v.id, pg_temp.own(pg_temp.layer(v.layout -> 'desktop'), b.desktop) AS desktop, pg_temp.layer(v.layout -> 'mobile') AS mobile, b.desktop AS base_desktop, b.mobile AS base_mobile
  FROM reader_views v CROSS JOIN base b WHERE v.layout IS NOT NULL AND v.layout -> 'desktop' ? 'lines'
), layered AS (
  -- Mobile inherits: settings mobile, then the view's desktop, then settings desktop (`||`: the right side wins).
  SELECT id, desktop, pg_temp.own(mobile, base_desktop || desktop || base_mobile) AS mobile FROM converted
)
UPDATE reader_views v SET layout = CASE WHEN l.desktop = '{}'::jsonb AND l.mobile = '{}'::jsonb THEN NULL ELSE jsonb_build_object('desktop', l.desktop, 'mobile', l.mobile) END
FROM layered l WHERE v.id = l.id;--> statement-breakpoint
DROP TABLE base;--> statement-breakpoint
DROP TABLE old_settings;--> statement-breakpoint
DROP FUNCTION pg_temp.builtin(text);--> statement-breakpoint
DROP FUNCTION pg_temp.own(jsonb, jsonb);--> statement-breakpoint
DROP FUNCTION pg_temp.layer(jsonb);
