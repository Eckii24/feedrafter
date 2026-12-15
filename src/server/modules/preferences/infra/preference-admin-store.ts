import type pg from 'pg';
import type { PreferenceExplanation } from '../../../../shared/preference-explanation.js';
import { DEFAULT_PREFERENCE_HALF_LIFE_DAYS, PREFERENCE_SMOOTHING, decay, validateHalfLifeDays, validateManualOffset, type VoteValue } from '../domain/preferences.js';
import { PREFERENCE_ARTICLES, preferenceMeta, preferenceTargets, type PreferenceType } from './preference-sql.js';
import { InvalidRequest } from '../../../kernel/http/errors.js';
import { fallbackCategoryId } from '../../../../shared/taxonomy.js';
import { DEFAULT_SIGNAL_WEIGHTS, SIGNAL_WEIGHT_KEYS, validateSignalWeight, type SignalWeights } from '../../../../shared/preferences.js';

export type PreferenceKind = 'tags' | 'sources' | 'categories';
const TYPE: Record<PreferenceKind, PreferenceType> = { tags: 'tag', sources: 'source', categories: 'category' };
export const VOTE_LIST_LIMIT = 500;
const KINDS = {
  tags: { votes: 'tag_votes', column: 'tag_id', label: 't.label', archivable: true, scope: '', articles: '(select count(*) from article_tags x where x.tag_id = t.id)' },
  sources: { votes: 'source_votes', column: 'source_id', label: 'coalesce(t.title, t.external_feed_id)', archivable: false, scope: '', articles: '(select count(*) from articles x where x.source_id = t.id)' },
  // The fallback category is a placeholder, never a preference target.
  categories: { votes: 'category_votes', column: 'category_id', label: 't.label', archivable: true, scope: ` and t.id <> '${fallbackCategoryId}'`, articles: '(select count(*) from articles x where x.category_id = t.id)' },
} as const;

const WEIGHT_COLUMNS: Record<keyof SignalWeights, string> = { target: 'signal_weight_target', article: 'signal_weight_article', summaryOpened: 'signal_weight_summary_opened', contentOpened: 'signal_weight_content_opened', favorite: 'signal_weight_favorite', bookmark: 'signal_weight_bookmark', outbox: 'signal_weight_outbox', skip: 'signal_weight_skip' };
const SETTINGS_COLUMNS = ['preference_half_life_days', ...Object.values(WEIGHT_COLUMNS)].join(', ');
type SettingsRow = Record<string, number>;
export interface PreferenceSettings { halfLifeDays: number; weights: SignalWeights }
function settingsFromRow(row: SettingsRow | undefined): PreferenceSettings {
  const weights = Object.fromEntries(SIGNAL_WEIGHT_KEYS.map(key => [key, row?.[WEIGHT_COLUMNS[key]] ?? DEFAULT_SIGNAL_WEIGHTS[key]])) as SignalWeights;
  return { halfLifeDays: row?.preference_half_life_days ?? DEFAULT_PREFERENCE_HALF_LIFE_DAYS, weights };
}

export interface PreferenceQuery { query?: string; sort: 'name' | 'preference' | 'signals' | 'positive' | 'negative' | 'votes' | 'articles'; direction: 'asc' | 'desc'; limit: number; cursor?: string; includeArchived?: boolean }
/** `settings` fingerprints half-life and strengths: a page computed with other settings must not continue the listing. */
type Cursor = { v: 2; kind: string; query: string; sort: string; direction: string; includeArchived: boolean; key: number | null; id: string; asOf: string; settings: string };
const fingerprint = (settings: PreferenceSettings) => JSON.stringify([settings.halfLifeDays, ...SIGNAL_WEIGHT_KEYS.map(key => settings.weights[key])]);

function parseCursor(value: string, kind: string, query: PreferenceQuery, includeArchived: boolean): Cursor {
  try {
    if (!/^[A-Za-z0-9_-]{1,2048}$/.test(value)) throw new Error();
    const c = JSON.parse(Buffer.from(value, 'base64url').toString()) as Cursor;
    if (!c || c.v !== 2 || c.kind !== kind || c.query !== (query.query ?? '') || c.sort !== query.sort || c.direction !== query.direction || c.includeArchived !== includeArchived || typeof c.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(c.id) || typeof c.asOf !== 'string' || c.asOf.startsWith('0000-') || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(c.asOf) || !Number.isFinite(Date.parse(c.asOf)) || new Date(c.asOf).toISOString() !== c.asOf || typeof c.settings !== 'string' || (query.sort === 'name' ? c.key !== null : typeof c.key !== 'number' || !Number.isFinite(c.key))) throw new Error();
    return c;
  } catch { throw new InvalidRequest('Invalid cursor'); }
}

export class PreferenceAdminStore {
  constructor(private readonly pool: pg.Pool) {}

  async settings(): Promise<PreferenceSettings> {
    const result = await this.pool.query<SettingsRow>(`select ${SETTINGS_COLUMNS} from app_settings where id = 1`);
    return settingsFromRow(result.rows[0]);
  }

  /** Changes the half-life and/or signal strengths; the catalog epoch moves so pending score inputs are recaptured. */
  async setSettings(patch: { halfLifeDays?: number; weights?: Partial<SignalWeights> }): Promise<PreferenceSettings> {
    if (patch.halfLifeDays !== undefined) validateHalfLifeDays(patch.halfLifeDays);
    const weights = Object.entries(patch.weights ?? {}) as [keyof SignalWeights, number][];
    for (const [key, value] of weights) {
      if (!(SIGNAL_WEIGHT_KEYS as readonly string[]).includes(key)) throw new RangeError('Unknown weight');
      validateSignalWeight(key, value);
    }
    const assignments: [string, number][] = [...(patch.halfLifeDays !== undefined ? [['preference_half_life_days', patch.halfLifeDays] as [string, number]] : []), ...weights.map(([key, value]) => [WEIGHT_COLUMNS[key], value] as [string, number])];
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      if (!(await client.query('select revision from catalog_epoch where id = 1 for update')).rowCount) throw new Error('Missing catalog epoch');
      if (assignments.length) {
        const columns = assignments.map(([column]) => column);
        await client.query(`insert into app_settings (id, ${columns.join(', ')}) values (1, ${columns.map((_, i) => `$${i + 1}`).join(', ')}) on conflict (id) do update set ${columns.map(c => `${c} = excluded.${c}`).join(', ')}`, assignments.map(([, value]) => value));
        await client.query('update catalog_epoch set revision = revision + 1 where id = 1');
      }
      const result = await client.query<SettingsRow>(`select ${SETTINGS_COLUMNS} from app_settings where id = 1`);
      await client.query('commit');
      return settingsFromRow(result.rows[0]);
    } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
  }

  async setOffset(kind: PreferenceKind, id: string, manualOffset: number) {
    validateManualOffset(manualOffset);
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      if (!(await client.query('select revision from catalog_epoch where id = 1 for update')).rowCount) throw new Error('Missing catalog epoch');
      const result = await client.query(`update ${kind} t set manual_offset = $2 where t.id = $1${KINDS[kind].scope} returning t.id`, [id, manualOffset]);
      if (!result.rowCount) { await client.query('rollback'); return null; }
      await client.query('update catalog_epoch set revision = revision + 1 where id = 1');
      await client.query('commit');
      return { id: result.rows[0].id as string, manualOffset };
    } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
  }

  /** This target's own votes by recency with their current decayed contribution (vote × target strength × decay); null when the target is unknown. */
  async listVotes(kind: PreferenceKind, id: string) {
    const { votes, column, scope } = KINDS[kind];
    const client = await this.pool.connect();
    try {
      await client.query('begin isolation level repeatable read read only');
      if (!(await client.query(`select 1 from ${kind} t where t.id = $1${scope}`, [id])).rowCount) { await client.query('rollback'); return null; }
      const asOf = (await client.query<{ as_of: Date }>('select clock_timestamp() as as_of')).rows[0]!.as_of;
      const settings = settingsFromRow((await client.query<SettingsRow>(`select ${SETTINGS_COLUMNS} from app_settings where id = 1`)).rows[0]);
      const result = await client.query<{ article_id: string; title: string | null; value: VoteValue; voted_at: Date }>(`select v.article_id, a.title, v.value, v.voted_at from ${votes} v join articles a on a.id = v.article_id where v.${column} = $1 order by v.voted_at desc, v.article_id limit $2`, [id, VOTE_LIST_LIMIT + 1]);
      await client.query('commit');
      const items = result.rows.slice(0, VOTE_LIST_LIMIT).map(row => ({ articleId: row.article_id, title: row.title, value: row.value, votedAt: row.voted_at.toISOString(), contribution: row.value * settings.weights.target * decay(asOf, row.voted_at, settings.halfLifeDays) }));
      return { asOf: asOf.toISOString(), halfLifeDays: settings.halfLifeDays, truncated: result.rows.length > VOTE_LIST_LIMIT, items };
    } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
  }

  /** One snapshot, using the same evidence, aggregates and rank as the preference lists. */
  async explain(kind: PreferenceKind, id: string): Promise<PreferenceExplanation | null> {
    const type = TYPE[kind];
    const p = `pref_${type}`;
    const limit = 30;
    const { rows } = await this.pool.query<Omit<PreferenceExplanation, 'asOf'> & { asOf: Date }>(`
      with ${preferenceMeta('statement_timestamp()')}, ${PREFERENCE_ARTICLES}, ${preferenceTargets(type)},
      evidence as (select article_id, signal, at, c, d, c * d as contribution from ${p}_exposed where id = $1),
      breakdown as (select signal, count(*)::int as count, sum(contribution) as contribution, sum(d) as exposure from evidence group by signal),
      examples as (
        select article_id as "articleId", left(a.title, 300) as title, signal, at, c as value, d as decay, contribution
        from evidence join articles a on a.id = evidence.article_id
        order by abs(contribution) desc, at desc, article_id limit $2
      )
      select p.preference, m.as_of as "asOf", m.half_life as "halfLifeDays", r.baseline,
        r.baseline + r.deviation as "smoothedRate", p.deviation,
        r.numerator as "signalTotal", r.exposure, r.manual_offset as "manualOffset",
        r.offset_contribution as "offsetContribution", ${PREFERENCE_SMOOTHING} as smoothing,
        coalesce((select jsonb_agg(b order by b.signal) from breakdown b), '[]') as signals,
        coalesce((select jsonb_agg(e order by abs(e.contribution) desc, e.at desc, e."articleId") from examples e), '[]') as articles,
        (select count(*) > $2 from evidence) as truncated
      from ${p} p join ${p}_raw r using (id) cross join pref_meta m where p.id = $1`, [id, limit]);
    const row = rows[0];
    return row ? { ...row, asOf: row.asOf.toISOString() } : null;
  }

  async list(kind: PreferenceKind, query: PreferenceQuery) {
    // Archiving exists for tags and categories; the filter is part of the cursor so pages never mix both views.
    const includeArchived = !KINDS[kind].archivable || query.includeArchived !== false;
    const cursor = query.cursor ? parseCursor(query.cursor, kind, query, includeArchived) : null;
    const client = await this.pool.connect();
    try {
      await client.query('begin isolation level repeatable read read only');
      const now = (await client.query<{ as_of: Date }>(`select date_trunc('milliseconds', clock_timestamp()) as as_of`)).rows[0]!.as_of;
      const settings = settingsFromRow((await client.query<SettingsRow>(`select ${SETTINGS_COLUMNS} from app_settings where id = 1`)).rows[0]);
      if (cursor && (cursor.settings !== fingerprint(settings) || Date.parse(cursor.asOf) > now.getTime())) throw new InvalidRequest('Stale cursor');
      const asOf = cursor ? new Date(cursor.asOf) : now;
      const { label, scope } = KINDS[kind];
      let anchor: string | number | null = cursor?.key ?? null;
      if (cursor && query.sort === 'name') {
        const found = await client.query<{ label: string }>(`select ${label} as label from ${kind} t where t.id = $1${scope}`, [cursor.id]);
        if (!found.rowCount) throw new InvalidRequest('Stale cursor');
        anchor = found.rows[0]!.label;
      }
      const { votes: voteTable, column: voteColumn } = KINDS[kind];
      const type = TYPE[kind];
      const sortColumn = { name: 'label', preference: 'preference', signals: 'signals', positive: 'positive', negative: 'negative', votes: 'votes_total', articles: 'article_count' }[query.sort];
      const direction = query.direction === 'asc' ? 'asc' : 'desc';
      const comparison = query.direction === 'asc' ? '>' : '<';
      // The ranking spans every target of the type; search and archive filters apply afterwards.
      const result = await client.query<{ id: string; label: string; archived_at: Date | null; manual_offset: number; positive: number; negative: number; votes_total: number; article_count: number; preference: number; signals: number }>(`
        with ${preferenceMeta('$1::timestamptz')}, ${PREFERENCE_ARTICLES}, ${preferenceTargets(type)},
        calculated as (
          select t.id, ${label} as label, ${KINDS[kind].archivable ? 't.archived_at' : 'null::timestamptz'} as archived_at, t.manual_offset,
            count(v.value) filter (where v.value = 1)::int as positive,
            count(v.value) filter (where v.value = -1)::int as negative,
            count(v.value) filter (where v.value <> 0)::int as votes_total,
            ${KINDS[kind].articles}::int as article_count,
            p.preference, p.signals
          from ${kind} t join pref_${type} p on p.id = t.id left join ${voteTable} v on v.${voteColumn} = t.id
          where strpos(lower(${label}), lower($2)) > 0${scope}${includeArchived ? '' : ' and t.archived_at is null'}
          group by t.id, p.preference, p.signals
        )
        select * from calculated
        ${cursor ? `where (${sortColumn} ${comparison} $3 or (${sortColumn} = $3 and id > $4::uuid))` : ''}
        order by ${sortColumn} ${direction}, id asc limit $${cursor ? 5 : 3}`, cursor ? [asOf, query.query ?? '', anchor, cursor.id, query.limit + 1] : [asOf, query.query ?? '', query.limit + 1]);
      const rows = result.rows.slice(0, query.limit);
      const last = rows.at(-1);
      const nextCursor = result.rows.length > query.limit && last ? Buffer.from(JSON.stringify({ v: 2, kind, query: query.query ?? '', sort: query.sort, direction: query.direction, includeArchived, key: query.sort === 'name' ? null : last[sortColumn as keyof typeof last] as number, id: last.id, asOf: asOf.toISOString(), settings: fingerprint(settings) } satisfies Cursor)).toString('base64url') : null;
      const items = rows.map(row => ({ id: row.id, label: row.label, archivedAt: row.archived_at?.toISOString() ?? null, manualOffset: row.manual_offset, positive: row.positive, negative: row.negative, articleCount: row.article_count, preference: row.preference, signals: row.signals }));
      await client.query('commit');
      return { asOf: asOf.toISOString(), halfLifeDays: settings.halfLifeDays, items, nextCursor };
    } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
  }
}
