import type pg from 'pg';
import { defaultScoreColors, defaultScoreThresholds, validColors, validThresholds, type ScoreColors, type ScoreThresholds } from '../../../../shared/grouping.js';

export type ReaderSettings = { read: 'unread' | 'all' | 'read' | 'favorites'; sort: 'date' | 'title' | 'score'; scoreId: string | null; direction: 'desc' | 'asc' };
const defaults: ReaderSettings = { read: 'unread', sort: 'date', scoreId: null, direction: 'desc' };

/** Defaults the reader applies on load. The stored score may later become inactive; reads then fall back to date. */
export class ReaderSettingsStore {
  constructor(private readonly pool: pg.Pool) {}

  async get(): Promise<ReaderSettings> {
    const { rows: [row] } = await this.pool.query<{ read: ReaderSettings['read']; sort: ReaderSettings['sort']; direction: ReaderSettings['direction']; score_id: string | null; usable: boolean }>(
      `select a.default_read_filter as read, a.default_sort as sort, a.default_direction as direction, a.default_score_id as score_id, d.id is not null as usable
       from app_settings a left join score_definitions d on d.id = a.default_score_id and d.active and d.deleted_at is null where a.id = 1`);
    if (!row) return { ...defaults };
    return row.sort === 'score' && !row.usable
      ? { read: row.read, sort: 'date', scoreId: null, direction: row.direction }
      : { read: row.read, sort: row.sort, scoreId: row.score_id, direction: row.direction };
  }

  /** Null when the score is required but not an active, non-deleted score, or given without a score sort. */
  async set(settings: ReaderSettings): Promise<ReaderSettings | null> {
    if ((settings.sort === 'score') !== (settings.scoreId !== null)) return null;
    const scoreId = settings.scoreId?.toLowerCase() ?? null;
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      if (scoreId !== null && !(await client.query('select 1 from score_definitions where id = $1 and active and deleted_at is null for share', [scoreId])).rowCount) { await client.query('rollback'); return null; }
      await client.query(
        `insert into app_settings (id, default_read_filter, default_sort, default_score_id, default_direction) values (1, $1, $2, $3, $4)
         on conflict (id) do update set default_read_filter = excluded.default_read_filter, default_sort = excluded.default_sort, default_score_id = excluded.default_score_id, default_direction = excluded.default_direction`,
        [settings.read, settings.sort, scoreId, settings.direction]);
      await client.query('commit');
      return { read: settings.read, sort: settings.sort, scoreId, direction: settings.direction };
    } catch (error) { await client.query('rollback').catch(() => undefined); throw error; } finally { client.release(); }
  }
}

/** Lower bounds and colours of the score colour levels; the defaults when nothing is stored. */
export type ScoreColorSettings = { thresholds: ScoreThresholds; colors: ScoreColors };
export async function readScoreColors(pool: pg.Pool): Promise<ScoreColorSettings> {
  const { rows } = await pool.query<{ thresholds: number[]; colors: string[] }>('select score_color_thresholds as thresholds, score_colors as colors from app_settings where id = 1');
  return { thresholds: validThresholds(rows[0]?.thresholds) ?? defaultScoreThresholds, colors: validColors(rows[0]?.colors) ?? defaultScoreColors };
}

/** Stores the bounds, and the colours when given (otherwise they stay). */
export async function writeScoreColors(pool: pg.Pool, thresholds: ScoreThresholds, colors?: ScoreColors): Promise<ScoreColorSettings> {
  await pool.query(colors
    ? `insert into app_settings (id, score_color_thresholds, score_colors) values (1, $1::float8[], $2::text[]) on conflict (id) do update set score_color_thresholds = excluded.score_color_thresholds, score_colors = excluded.score_colors`
    : `insert into app_settings (id, score_color_thresholds) values (1, $1::float8[]) on conflict (id) do update set score_color_thresholds = excluded.score_color_thresholds`,
  colors ? [thresholds, colors] : [thresholds]);
  return readScoreColors(pool);
}
