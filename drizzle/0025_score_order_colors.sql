ALTER TABLE "app_settings" ADD COLUMN "score_colors" text[] DEFAULT '{#fb2c36,#ff8904,#ffba00,#7ccf00,#00bc7d}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "score_definitions" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "settings_score_colors" CHECK (cardinality("app_settings"."score_colors") = 5 and array_to_string("app_settings"."score_colors", ',') ~ '^#[0-9a-f]{6}(,#[0-9a-f]{6}){4}$');--> statement-breakpoint
-- Keep the order shown so far (by name) as the initial display order.
UPDATE "score_definitions" d SET "position" = o.n FROM (SELECT id, row_number() OVER (ORDER BY name, id)::int - 1 AS n FROM "score_definitions") o WHERE d.id = o.id;