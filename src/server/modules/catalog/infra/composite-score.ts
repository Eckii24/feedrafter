import { sql, type SQL } from 'drizzle-orm';

/** Score task states after which no value comes any more are everything but these. */
const unfinished = `'waiting_dependency', 'queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input'`;

/**
 * Recomputes the total (the `composite` score definition) for the articles in `scope` (`$1::uuid[]`, null: all):
 * weighted mean of the active model scores with weight > 0, `100 − value` for lower-is-better ones. `provisional` while
 * a weighted score is missing and still being calculated. An article without any weighted value gets no total.
 * Returns the articles whose total is final, with value and threshold, for the automatic summary.
 */
export const recomputeCompositeSql = `
with comp as (select id, auto_summary_min_score from score_definitions where kind = 'composite' and active and deleted_at is null),
parts as (select id, weight, invert_colors from score_definitions where kind = 'model' and active and deleted_at is null and weight > 0),
scope as (select a.id, a.content_revision, a.assignment_revision from articles a where $1::uuid[] is null or a.id = any($1::uuid[])),
agg as (
  select sc.id article_id, sc.content_revision, sc.assignment_revision,
    sum(p.weight * case when p.invert_colors then 100 - s.value else s.value end) filter (where s.value is not null)
      / nullif(sum(p.weight) filter (where s.value is not null), 0) as value,
    bool_or(s.value is null and exists (select 1 from processing_tasks t where t.article_id = sc.id and t.action = 'scores'
      and t.score_target_id = p.id and t.state in (${unfinished}))) as provisional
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
select saved.article_id as "articleId", saved.value, comp.auto_summary_min_score as threshold from saved cross join comp where not saved.provisional`;

export type CompositeResult = { articleId: string; value: number; threshold: number | null };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Drizzle form for a transaction; `articleIds` null recomputes every article. The IDs go in as one bound parameter. */
export function recomputeComposite(articleIds: readonly string[] | null): SQL {
  if (articleIds?.some(id => !uuid.test(id))) throw new RangeError('Expected article UUIDs');
  const scope = articleIds === null ? null : `{${articleIds.join(',')}}`;
  return sql.join(recomputeCompositeSql.split('$1::uuid[]').map(part => sql.raw(part)), sql`${scope}::uuid[]`);
}

/** Final totals at or above the automatic-summary threshold of the total. */
export const summaryWanted = (rows: readonly CompositeResult[]) => rows.filter(row => row.threshold !== null && row.value >= row.threshold).map(row => row.articleId);
