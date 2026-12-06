import type pg from 'pg';
import { DEFAULT_PREFERENCE_HALF_LIFE_DAYS, weight, type VoteValue } from '../../domain/preferences.js';
import { fallbackCategoryId } from '../../../shared/taxonomy.js';

export type FeedbackTargetType = 'tag' | 'source' | 'category';
export interface FeedbackTarget { type: FeedbackTargetType; id: string }
/** `value`/`votedAt` are this article's vote; `weight` is the target's current total (offset + decayed votes of all articles). */
export interface ListedTarget extends FeedbackTarget { label: string; detached: boolean; value: VoteValue | null; votedAt: string | null; weight: number }

const VOTES = {
  tag: { table: 'tag_votes', column: 'tag_id' },
  source: { table: 'source_votes', column: 'source_id' },
  category: { table: 'category_votes', column: 'category_id' },
} as const;
const CATALOG_TABLE = { tag: 'tags', category: 'categories' } as const;

export class PreferenceStore {
  constructor(private readonly pool: pg.Pool) {}

  async list(articleId: string): Promise<ListedTarget[] | null> {
    const exists = await this.pool.query('select 1 from articles where id = $1', [articleId]);
    if (!exists.rowCount) return null;
    // One statement = one snapshot, and as_of is read inside it: a visible vote can never lie in the future of as_of.
    const result = await this.pool.query<{ type: FeedbackTargetType; id: string; label: string; detached: boolean; value: VoteValue | null; voted_at: Date | null; manual_offset: number; votes: { value: VoteValue; votedAt: string }[]; as_of: Date; half_life: number }>(`
      with meta as (select clock_timestamp() as as_of, coalesce((select preference_half_life_days from app_settings where id = 1), ${DEFAULT_PREFERENCE_HALF_LIFE_DAYS}::float8) as half_life)
      select * from (
        select 'tag' as type, t.id, t.label, (at.article_id is null) as detached, v.value, v.voted_at, t.manual_offset,
          coalesce((select json_agg(json_build_object('value', x.value, 'votedAt', x.voted_at)) from tag_votes x where x.tag_id = t.id), '[]'::json) as votes
        from tags t
        left join article_tags at on at.tag_id = t.id and at.article_id = $1
        left join tag_votes v on v.tag_id = t.id and v.article_id = $1
        where at.article_id is not null or v.article_id is not null
        union all
        select 'source', s.id, coalesce(s.title, s.external_feed_id), false, v.value, v.voted_at, s.manual_offset,
          coalesce((select json_agg(json_build_object('value', x.value, 'votedAt', x.voted_at)) from source_votes x where x.source_id = s.id), '[]'::json)
        from articles a join sources s on s.id = a.source_id
        left join source_votes v on v.article_id = a.id and v.source_id = s.id
        where a.id = $1
        union all
        select 'category', c.id, c.label, (c.id <> a.category_id), v.value, v.voted_at, c.manual_offset,
          coalesce((select json_agg(json_build_object('value', x.value, 'votedAt', x.voted_at)) from category_votes x where x.category_id = c.id), '[]'::json)
        from articles a
        join categories c on c.id <> $2 and (c.id = a.category_id or exists (select 1 from category_votes x where x.article_id = a.id and x.category_id = c.id))
        left join category_votes v on v.article_id = a.id and v.category_id = c.id
        where a.id = $1
      ) targets cross join meta
      order by type, label, id`, [articleId, fallbackCategoryId]);
    return result.rows.map(row => ({
      type: row.type, id: row.id, label: row.label, detached: row.detached, value: row.value, votedAt: row.voted_at?.toISOString() ?? null,
      weight: weight(row.manual_offset, row.votes.map(v => ({ value: v.value, votedAt: new Date(v.votedAt) })), row.as_of, row.half_life),
    }));
  }

  async vote(articleId: string, value: VoteValue, targets: FeedbackTarget[]): Promise<'ok' | 'not_found' | 'invalid'> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      if (![-1, 0, 1].includes(value) || !targets.length || new Set(targets.map(t => `${t.type}:${t.id.toLowerCase()}`)).size !== targets.length || targets.some(t => !(t.type in VOTES))) { await client.query('rollback'); return 'invalid'; }
      // Catalog targets (tags, then categories) are locked before the article, like the catalog assignment paths.
      for (const type of ['tag', 'category'] as const) {
        const ids = targets.filter(t => t.type === type).map(t => t.id.toLowerCase()).sort();
        if (!ids.length) continue;
        const guarded = await client.query(`select id from ${CATALOG_TABLE[type]} where id = any($1::uuid[]) order by id for share`, [ids]);
        if (guarded.rowCount !== ids.length) { await client.query('rollback'); return 'invalid'; }
      }
      const article = await client.query<{ source_id: string | null; category_id: string }>('select source_id, category_id from articles where id = $1 for update', [articleId]);
      if (!article.rowCount) { await client.query('rollback'); return 'not_found'; }
      for (const target of targets) {
        if (target.type === 'source') {
          if (article.rows[0]!.source_id !== target.id.toLowerCase()) { await client.query('rollback'); return 'invalid'; }
        } else if (target.type === 'category') {
          // Votes on the fallback category are meaningless; the current category or an existing detached vote may be voted on.
          if (target.id.toLowerCase() === fallbackCategoryId) { await client.query('rollback'); return 'invalid'; }
          const current = article.rows[0]!.category_id === target.id.toLowerCase();
          const voted = current ? null : await client.query('select 1 from category_votes where article_id = $1 and category_id = $2 for share', [articleId, target.id]);
          if (!current && !voted?.rowCount) { await client.query('rollback'); return 'invalid'; }
        } else {
          const attached = await client.query('select 1 from article_tags where article_id = $1 and tag_id = $2 for share', [articleId, target.id]);
          const voted = attached.rowCount ? null : await client.query('select 1 from tag_votes where article_id = $1 and tag_id = $2 for share', [articleId, target.id]);
          if (!attached.rowCount && !voted?.rowCount) { await client.query('rollback'); return 'invalid'; }
        }
      }
      const votedAt = (await client.query<{ at: Date }>('select clock_timestamp() as at')).rows[0]!.at;
      for (const target of targets) {
        const { table, column } = VOTES[target.type];
        await client.query(`insert into ${table} (article_id, ${column}, value, voted_at) values ($1, $2, $3, $4) on conflict (article_id, ${column}) do update set value = excluded.value, voted_at = excluded.voted_at`, [articleId, target.id, value, votedAt]);
      }
      await client.query('commit');
      return 'ok';
    } catch (error) { await client.query('rollback'); throw error; }
    finally { client.release(); }
  }

  async remove(articleId: string, type: FeedbackTargetType, targetId: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      if (type !== 'source') await client.query(`select id from ${CATALOG_TABLE[type]} where id = $1 for share`, [targetId]);
      const article = await client.query('select 1 from articles where id = $1 for update', [articleId]);
      if (!article.rowCount) { await client.query('rollback'); return false; }
      const { table, column } = VOTES[type];
      await client.query(`delete from ${table} where article_id = $1 and ${column} = $2`, [articleId, targetId]);
      await client.query('commit'); return true;
    } catch (error) { await client.query('rollback'); throw error; }
    finally { client.release(); }
  }
}
