import { DEFAULT_PREFERENCE_HALF_LIFE_DAYS, DEVIATION_EPSILON, PREFERENCE_SMOOTHING } from '../domain/preferences.js';
import { DEFAULT_SIGNAL_WEIGHTS } from '../../../../shared/preferences.js';
import { fallbackCategoryId } from '../../../../shared/taxonomy.js';

/**
 * SQL building blocks of the personal preference; the rules are documented in domain/preferences.ts
 * (`articleContribution`, `computePreferences`), which tests keep in agreement with this file.
 *
 * Use inside one `with` clause: `preferenceMeta(asOf)`, `PREFERENCE_ARTICLES`, then `preferenceTargets(type)` for each
 * needed type. The result CTE `pref_<type>(id, preference, signals, deviation)` holds every target of the type
 * (`signals` and `preference` 0 without exposure). One statement means one snapshot with `as_of` read inside it.
 */
export type PreferenceType = 'tag' | 'source' | 'category';

/** `asOf` is an SQL expression, e.g. `clock_timestamp()` or a bound `$1::timestamptz`. */
export function preferenceMeta(asOf: string): string {
  const w = DEFAULT_SIGNAL_WEIGHTS;
  return `pref_meta as (
    select ${asOf} as as_of,
      coalesce(s.preference_half_life_days, ${DEFAULT_PREFERENCE_HALF_LIFE_DAYS}::float8) as half_life,
      coalesce(s.signal_weight_target, ${w.target}::float8) as w_target, coalesce(s.signal_weight_article, ${w.article}::float8) as w_article,
      coalesce(s.signal_weight_summary_opened, ${w.summaryOpened}::float8) as w_summary,
      coalesce(s.signal_weight_content_opened, ${w.contentOpened}::float8) as w_content, coalesce(s.signal_weight_favorite, ${w.favorite}::float8) as w_favorite,
      coalesce(s.signal_weight_karakeep, ${w.karakeep}::float8) as w_karakeep, coalesce(s.signal_weight_mail, ${w.mail}::float8) as w_mail,
      coalesce(s.signal_weight_skip, ${w.skip}::float8) as w_skip
    from (select 1) one left join app_settings s on s.id = 1
  )`;
}

/** 2^(−age/halfLife) for a timestamp column; later than as_of counts as age 0, far past underflows to 0 instead of erroring. */
const decay = (at: string) => `(case when ${at} >= m.as_of then 1::float8
  when extract(epoch from (m.as_of - ${at}))::float8 / 86400 / 1075 >= m.half_life then 0::float8
  else power(2::float8, -extract(epoch from (m.as_of - ${at}))::float8 / 86400 / m.half_life) end)`;

/** Target-independent article state: article vote, strongest positive signal (ties: most recent), skip; only articles that can contribute. */
export const PREFERENCE_ARTICLES = `pref_articles as materialized (
    select a.id, a.is_read, a.read_at, a.opened_at, a.imported_at, av.value as av_value, av.voted_at as av_at, pos.c as pos_c, pos.t as pos_t, pos.signal as pos_signal
    from articles a cross join pref_meta m
    left join article_votes av on av.article_id = a.id
    left join (select k.article_id, max(coalesce(k.ended_at, k.updated_at)) as at from processing_tasks k where k.action = 'karakeep' and k.state = 'succeeded' group by k.article_id) kk on kk.article_id = a.id
    left join lateral (
      select x.c, x.t, x.signal from (values
        (m.w_summary, a.summary_opened_at, 'summaryOpened', 1),
        (m.w_content, a.content_opened_at, 'contentOpened', 2),
        (m.w_favorite, a.favorited_at, 'favorite', 3),
        (m.w_karakeep, kk.at, 'karakeep', 4),
        (m.w_mail, a.mail_selected_at, 'mail', 5)
      ) x(c, t, signal, priority) where x.t is not null order by x.c desc, x.t desc, x.priority limit 1
    ) pos on true
    -- Only articles that can count: read (skip or neutral exposure), or carrying a vote or positive signal.
    -- An unread article without any lands in no exposure, so the many unread ones are left out early.
    where a.is_read or av.article_id is not null or pos.signal is not null
      or exists (select 1 from tag_votes v where v.article_id = a.id)
      or exists (select 1 from source_votes v where v.article_id = a.id)
      or exists (select 1 from category_votes v where v.article_id = a.id)
  )`;

const TARGETS = {
  tag: {
    table: 'tags', scope: '',
    pairs: `select article_id, tag_id as target_id, true as attached from article_tags union all select article_id, tag_id, false from tag_votes`,
    votes: 'tag_votes', column: 'tag_id',
  },
  source: {
    table: 'sources', scope: '',
    pairs: `select id as article_id, source_id as target_id, true as attached from articles where source_id is not null union all select article_id, source_id, false from source_votes`,
    votes: 'source_votes', column: 'source_id',
  },
  // The fallback category is a placeholder, never a preference target.
  category: {
    table: 'categories', scope: ` where t.id <> '${fallbackCategoryId}'`,
    pairs: `select id as article_id, category_id as target_id, true as attached from articles where category_id <> '${fallbackCategoryId}' union all select article_id, category_id, false from category_votes where category_id <> '${fallbackCategoryId}'`,
    votes: 'category_votes', column: 'category_id',
  },
} as const;

export function preferenceTargets(type: PreferenceType): string {
  const { table, scope, pairs, votes, column } = TARGETS[type];
  const p = `pref_${type}`;
  const at = 'case e.stage when 1 then e.tv_at when 2 then e.av_at when 3 then e.pos_t when 4 then e.read_at else coalesce(e.read_at, e.imported_at) end';
  return `${p}_contributions as (
    select x.target_id as id, x.article_id,
      case when v.value is not null then 1 when not x.attached then 5 when a.av_value is not null then 2 when a.pos_c is not null then 3
        when a.read_at is not null and a.opened_at is null then 4 else 5 end as stage,
      x.attached, v.value as tv, v.voted_at as tv_at, a.is_read, a.read_at, a.opened_at, a.imported_at, a.av_value, a.av_at, a.pos_c, a.pos_t, a.pos_signal
    from (select article_id, target_id, bool_or(attached) as attached from (${pairs}) u group by article_id, target_id) x
    join pref_articles a on a.id = x.article_id
    left join ${votes} v on v.article_id = x.article_id and v.${column} = x.target_id
  ),
  ${p}_exposed as (
    select e.id, e.article_id, e.stage < 5 as is_signal, ${at} as at,
      case e.stage when 1 then 'target' when 2 then 'article' when 3 then e.pos_signal when 4 then 'skip' else 'neutral' end as signal,
      case e.stage when 1 then e.tv * m.w_target when 2 then e.av_value * m.w_article when 3 then e.pos_c when 4 then m.w_skip else 0::float8 end as c,
      ${decay(at)} as d
    from ${p}_contributions e cross join pref_meta m
    where e.stage < 5 or (e.attached and e.is_read)
  ),
  ${p}_base as (select coalesce(sum(c * d) / nullif(sum(d), 0), 0::float8) as b from ${p}_exposed),
  ${p}_raw as (
    select t.id, coalesce(x.signals, 0)::int as signals,
      coalesce(x.n, 0) as numerator, coalesce(x.e, 0) as exposure, b.b as baseline,
      t.manual_offset, t.manual_offset * m.w_target as offset_contribution,
      case when coalesce(x.e, 0) + abs(t.manual_offset) > 0
        then (coalesce(x.n, 0) + t.manual_offset * m.w_target + ${PREFERENCE_SMOOTHING} * b.b) / (coalesce(x.e, 0) + abs(t.manual_offset) + ${PREFERENCE_SMOOTHING}) - b.b end as deviation
    from ${table} t cross join pref_meta m cross join ${p}_base b
    left join (select id, sum(c * d) as n, sum(d) as e, count(*) filter (where is_signal) as signals from ${p}_exposed group by id) x on x.id = t.id${scope}
  ),
  -- Rounding noise of the sums must not turn an exactly average target into the most or least liked one.
  ${p}_rates as (select id, signals, case when abs(deviation) < ${DEVIATION_EPSILON} then 0::float8 else deviation end as deviation from ${p}_raw),
  ${p} as (
    select id, signals, deviation,
      case when deviation > 0 then cume_dist() over (partition by sign(deviation) order by deviation)
        when deviation < 0 then -cume_dist() over (partition by sign(deviation) order by deviation desc)
        else 0::float8 end as preference
    from ${p}_rates
  )`;
}
