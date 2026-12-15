ALTER TABLE "article_scores" ADD COLUMN "provisional" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "score_definitions" ADD COLUMN "weight" double precision DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "score_definitions" ADD COLUMN "kind" text DEFAULT 'model' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "score_definitions_one_composite" ON "score_definitions" USING btree ("kind") WHERE "score_definitions"."kind" = 'composite';--> statement-breakpoint
ALTER TABLE "score_definitions" ADD CONSTRAINT "score_definition_kind" CHECK ("score_definitions"."kind" in ('model', 'composite'));--> statement-breakpoint
ALTER TABLE "score_definitions" ADD CONSTRAINT "score_definition_weight" CHECK ("score_definitions"."weight" >= 0 and "score_definitions"."weight" <= 5);--> statement-breakpoint
-- The total (Gesamtwert): one composite definition, first in order, automatic summary from 80.
INSERT INTO "score_definitions" ("name", "description", "prompt", "kind", "weight", "auto_summary_min_score", "position")
SELECT 'Gesamtwert', 'Gewichteter Mittelwert aller aktiven Bewertungen; umgekehrte Bewertungen zählen als 100 − Wert.', 'Wird berechnet, nicht vom Modell bewertet.', 'composite', 0, 80, coalesce(min("position"), 0) - 1
FROM "score_definitions";--> statement-breakpoint
UPDATE "score_definitions" SET "position" = "position" + 1;--> statement-breakpoint
-- Values for every article (same SQL as src/server/modules/catalog/infra/composite-score.ts).
with comp as (select id, auto_summary_min_score from score_definitions where kind = 'composite' and active and deleted_at is null),
parts as (select id, weight, invert_colors from score_definitions where kind = 'model' and active and deleted_at is null and weight > 0),
scope as (select a.id, a.content_revision, a.assignment_revision from articles a where null::uuid[] is null or a.id = any(null::uuid[])),
agg as (
  select sc.id article_id, sc.content_revision, sc.assignment_revision,
    sum(p.weight * case when p.invert_colors then 100 - s.value else s.value end) filter (where s.value is not null)
      / nullif(sum(p.weight) filter (where s.value is not null), 0) as value,
    bool_or(s.value is null and exists (select 1 from processing_tasks t where t.article_id = sc.id and t.action = 'scores'
      and t.score_target_id = p.id and t.state in ('waiting_dependency', 'queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input'))) as provisional
  from scope sc cross join parts p left join article_scores s on s.article_id = sc.id and s.score_id = p.id
  group by sc.id, sc.content_revision, sc.assignment_revision),
removed as (
  delete from article_scores s using comp where s.score_id = comp.id and s.article_id in (select id from scope)
    and s.article_id not in (select article_id from agg where value is not null)),
saved as (
  insert into article_scores (article_id, score_id, value, calculated_at, content_revision, assignment_revision, provisional)
  select agg.article_id, comp.id, least(100, greatest(0, agg.value)), now(), agg.content_revision, agg.assignment_revision, coalesce(agg.provisional, false)
  from agg cross join comp where agg.value is not null
  on conflict (article_id, score_id) do update set value = excluded.value, calculated_at = excluded.calculated_at,
    content_revision = excluded.content_revision, assignment_revision = excluded.assignment_revision, provisional = excluded.provisional
  returning article_id, value, provisional)
select saved.article_id as "articleId", saved.value, comp.auto_summary_min_score as threshold from saved cross join comp where not saved.provisional;--> statement-breakpoint
-- The start list (first view) sorts by the total.
UPDATE "reader_views" SET "filters" = "filters" || jsonb_build_object('sort', 'score', 'direction', 'desc', 'scoreId', (SELECT "id"::text FROM "score_definitions" WHERE "kind" = 'composite'))
WHERE "id" = (SELECT "id" FROM "reader_views" ORDER BY "position", "created_at" LIMIT 1);