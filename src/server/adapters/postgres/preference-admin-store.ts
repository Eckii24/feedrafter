import type pg from 'pg';
import { DEFAULT_PREFERENCE_HALF_LIFE_DAYS, validateHalfLifeDays, validateManualOffset, weight, type VoteValue } from '../../domain/preferences.js';
import { InvalidCursor } from './reader-query.js';
import { fallbackCategoryId } from '../../../shared/taxonomy.js';
import { DEFAULT_SIGNAL_WEIGHTS, SIGNAL_WEIGHT_KEYS, validateSignalWeight, type SignalWeights } from '../../../shared/preferences.js';

export type PreferenceKind = 'tags' | 'sources' | 'categories';
export const VOTE_LIST_LIMIT = 500;
const KINDS = {
  tags: { votes: 'tag_votes', column: 'tag_id', label: 't.label', archivable: true, scope: '', articles: '(select count(*) from article_tags x where x.tag_id = t.id)' },
  sources: { votes: 'source_votes', column: 'source_id', label: 'coalesce(t.title, t.external_feed_id)', archivable: false, scope: '', articles: '(select count(*) from articles x where x.source_id = t.id)' },
  // The fallback category is a placeholder, never a preference target.
  categories: { votes: 'category_votes', column: 'category_id', label: 't.label', archivable: true, scope: ` and t.id <> '${fallbackCategoryId}'`, articles: '(select count(*) from articles x where x.category_id = t.id)' },
} as const;

const WEIGHT_COLUMNS: Record<keyof SignalWeights, string> = { target: 'signal_weight_target', article: 'signal_weight_article', summaryOpened: 'signal_weight_summary_opened', favorite: 'signal_weight_favorite', karakeep: 'signal_weight_karakeep', mail: 'signal_weight_mail', skip: 'signal_weight_skip' };
const SETTINGS_COLUMNS = ['preference_half_life_days', ...Object.values(WEIGHT_COLUMNS)].join(', ');
type SettingsRow = Record<string, number>;
export interface PreferenceSettings { halfLifeDays: number; weights: SignalWeights }
function settingsFromRow(row: SettingsRow | undefined): PreferenceSettings {
  const weights = Object.fromEntries(SIGNAL_WEIGHT_KEYS.map(key => [key, row?.[WEIGHT_COLUMNS[key]] ?? DEFAULT_SIGNAL_WEIGHTS[key]])) as SignalWeights;
  return { halfLifeDays: row?.preference_half_life_days ?? DEFAULT_PREFERENCE_HALF_LIFE_DAYS, weights };
}

export interface PreferenceQuery { query?: string; sort: 'name' | 'weight' | 'positive' | 'negative' | 'votes' | 'articles'; direction: 'asc' | 'desc'; limit: number; cursor?: string; includeArchived?: boolean }
type Cursor = { v: 1; kind: string; query: string; sort: string; direction: string; includeArchived: boolean; key: number | null; id: string; asOf: string; halfLifeDays: number };

function parseCursor(value: string, kind: string, query: PreferenceQuery, includeArchived: boolean): Cursor {
  try {
    if (!/^[A-Za-z0-9_-]{1,2048}$/.test(value)) throw new Error();
    const c = JSON.parse(Buffer.from(value, 'base64url').toString()) as Cursor;
    if (!c || c.v !== 1 || c.kind !== kind || c.query !== (query.query ?? '') || c.sort !== query.sort || c.direction !== query.direction || c.includeArchived !== includeArchived || typeof c.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(c.id) || typeof c.asOf !== 'string' || c.asOf.startsWith('0000-') || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(c.asOf) || !Number.isFinite(Date.parse(c.asOf)) || new Date(c.asOf).toISOString() !== c.asOf || typeof c.halfLifeDays !== 'number' || !Number.isFinite(c.halfLifeDays) || c.halfLifeDays <= 0 || (query.sort === 'name' ? c.key !== null : typeof c.key !== 'number' || !Number.isFinite(c.key))) throw new Error();
    return c;
  } catch { throw new InvalidCursor('Invalid cursor'); }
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

  /** This target's votes by recency with their current decayed contribution; null when the target is unknown. */
  async listVotes(kind: PreferenceKind, id: string) {
    const { votes, column, scope } = KINDS[kind];
    const client = await this.pool.connect();
    try {
      await client.query('begin isolation level repeatable read read only');
      if (!(await client.query(`select 1 from ${kind} t where t.id = $1${scope}`, [id])).rowCount) { await client.query('rollback'); return null; }
      const meta = await client.query<{ as_of: Date; half_life: number }>(`select clock_timestamp() as as_of, coalesce((select preference_half_life_days from app_settings where id=1), ${DEFAULT_PREFERENCE_HALF_LIFE_DAYS}::float8) as half_life`);
      const { as_of: asOf, half_life: halfLife } = meta.rows[0]!;
      const result = await client.query<{ article_id: string; title: string | null; value: VoteValue; voted_at: Date }>(`select v.article_id, a.title, v.value, v.voted_at from ${votes} v join articles a on a.id = v.article_id where v.${column} = $1 order by v.voted_at desc, v.article_id limit $2`, [id, VOTE_LIST_LIMIT + 1]);
      await client.query('commit');
      const items = result.rows.slice(0, VOTE_LIST_LIMIT).map(row => ({ articleId: row.article_id, title: row.title, value: row.value, votedAt: row.voted_at.toISOString(), contribution: weight(0, [{ value: row.value, votedAt: row.voted_at }], asOf, halfLife) }));
      return { asOf: asOf.toISOString(), halfLifeDays: halfLife, truncated: result.rows.length > VOTE_LIST_LIMIT, items };
    } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
  }

  async list(kind: PreferenceKind, query: PreferenceQuery) {
    // Archiving exists for tags and categories; the filter is part of the cursor so pages never mix both views.
    const includeArchived = !KINDS[kind].archivable || query.includeArchived !== false;
    const cursor = query.cursor ? parseCursor(query.cursor, kind, query, includeArchived) : null;
    const client = await this.pool.connect();
    try {
      await client.query('begin isolation level repeatable read read only');
      const meta = await client.query<{ as_of: Date; half_life: number }>(`select date_trunc('milliseconds', clock_timestamp()) as as_of, coalesce((select preference_half_life_days from app_settings where id=1), 90::float8) as half_life`);
      const { as_of: now, half_life: halfLife } = meta.rows[0]!;
      if (cursor && (cursor.halfLifeDays !== halfLife || Date.parse(cursor.asOf) > now.getTime())) throw new InvalidCursor('Stale cursor');
      const asOf = cursor ? new Date(cursor.asOf) : now;
      const { label, scope } = KINDS[kind];
      let anchor: string | number | null = cursor?.key ?? null;
      if (cursor && query.sort === 'name') {
        const found = await client.query<{ label: string }>(`select ${label} as label from ${kind} t where t.id = $1${scope}`, [cursor.id]);
        if (!found.rowCount) throw new InvalidCursor('Stale cursor');
        anchor = found.rows[0]!.label;
      }
      const { votes: voteTable, column: voteColumn } = KINDS[kind];
      const sortColumn = { name: 'label', weight: 'raw_weight', positive: 'positive', negative: 'negative', votes: 'votes_total', articles: 'article_count' }[query.sort];
      const direction = query.direction === 'asc' ? 'asc' : 'desc';
      const comparison = query.direction === 'asc' ? '>' : '<';
      const result = await client.query<{ id: string; label: string; archived_at: Date | null; manual_offset: number; positive: number; negative: number; votes_total: number; article_count: number; raw_weight: number; votes: { value: VoteValue; votedAt: string }[] }>(`
        with calculated as (
          select t.id, ${label} as label, ${KINDS[kind].archivable ? 't.archived_at' : 'null::timestamptz'} as archived_at, t.manual_offset,
            count(v.value) filter (where v.value = 1)::int as positive,
            count(v.value) filter (where v.value = -1)::int as negative,
            count(v.value) filter (where v.value <> 0)::int as votes_total,
            ${KINDS[kind].articles}::int as article_count,
            t.manual_offset + coalesce(sum(v.value * case
              when date_trunc('milliseconds', v.voted_at) > $1::timestamptz then 0::float8
              when extract(epoch from ($1::timestamptz - date_trunc('milliseconds', v.voted_at)))::float8 / 86400 / 1075 >= $2::float8 then 0::float8
              else power(2::float8, -extract(epoch from ($1::timestamptz - date_trunc('milliseconds', v.voted_at)))::float8 / 86400 / $2::float8)
            end order by v.article_id), 0) as raw_weight,
            coalesce(json_agg(json_build_object('value', v.value, 'votedAt', v.voted_at) order by v.article_id) filter (where v.article_id is not null), '[]'::json) as votes
          from ${kind} t left join ${voteTable} v on v.${voteColumn} = t.id
          where strpos(lower(${label}), lower($3)) > 0${scope}${includeArchived ? '' : ' and t.archived_at is null'}
          group by t.id
        )
        select * from calculated
        ${cursor ? `where (${sortColumn} ${comparison} $4 or (${sortColumn} = $4 and id > $5::uuid))` : ''}
        order by ${sortColumn} ${direction}, id asc limit $${cursor ? 6 : 4}`, cursor ? [asOf, halfLife, query.query ?? '', anchor, cursor.id, query.limit + 1] : [asOf, halfLife, query.query ?? '', query.limit + 1]);
      const rows = result.rows.slice(0, query.limit);
      const last = rows.at(-1);
      const nextCursor = result.rows.length > query.limit && last ? Buffer.from(JSON.stringify({ v: 1, kind, query: query.query ?? '', sort: query.sort, direction: query.direction, includeArchived, key: query.sort === 'name' ? null : last[sortColumn as keyof typeof last], id: last.id, asOf: asOf.toISOString(), halfLifeDays: halfLife })).toString('base64url') : null;
      if (cursor && rows.some(row => row.votes.some(v => new Date(v.votedAt).getTime() > asOf.getTime()))) throw new InvalidCursor('Stale cursor');
      const items = rows.map(row => ({ id: row.id, label: row.label, archivedAt: row.archived_at?.toISOString() ?? null, manualOffset: row.manual_offset, positive: row.positive, negative: row.negative, articleCount: row.article_count, weight: weight(row.manual_offset, row.votes.map(v => ({ value: v.value, votedAt: new Date(v.votedAt) })), asOf, halfLife) }));
      await client.query('commit');
      return { asOf: asOf.toISOString(), halfLifeDays: halfLife, items, nextCursor };
    } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
  }
}
