import type pg from 'pg';
import { fallbackCategoryId } from '../../../../shared/taxonomy.js';

export const MAX_SOURCE_DEFAULT_TAGS = 20;
/** Same-origin icon route of a source; null while FreshRSS reported no icon. */
export const sourceIconUrl = (id: string, iconKey: string | null) => iconKey === null ? null : `/api/v1/sources/${id}/icon`;

export type CatalogRef = { id: string; label: string; archivedAt: string | null };
export type SourceDefaults = {
  id: string; title: string | null; iconUrl: string | null; articleCount: number; unreadCount: number;
  defaultCategory: CatalogRef | null; defaultTags: CatalogRef[]; manualOffset: number;
};
export type SourceDefaultsResult = { kind: 'ok'; item: SourceDefaults } | { kind: 'not_found' | 'invalid_category' | 'invalid_tag' };

type Queryable = Pick<pg.PoolClient, 'query'>;
type SourceRow = { id: string; title: string | null; icon_key: string | null; manual_offset: number; article_count: number; unread_count: number; category_id: string | null; category_label: string | null; category_archived_at: Date | null };
type TagRow = { source_id: string; id: string; label: string; archived_at: Date | null };

const ref = (id: string, label: string, archivedAt: Date | null): CatalogRef => ({ id, label, archivedAt: archivedAt?.toISOString() ?? null });

/** Per-source category and tag defaults. Processing reads them at category-step capture; no backfill. */
export class SourceDefaultsStore {
  constructor(private readonly pool: pg.Pool) {}

  async list(): Promise<SourceDefaults[]> {
    return this.read(this.pool, null);
  }

  async setDefaults(sourceId: string, categoryId: string | null, tagIds: string[]): Promise<SourceDefaultsResult> {
    const tags = tagIds.map(id => id.toLowerCase());
    if (new Set(tags).size !== tags.length) return { kind: 'invalid_tag' };
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const source = await client.query('select id from sources where id=$1 for update', [sourceId]);
      const reject = async (kind: 'not_found' | 'invalid_category' | 'invalid_tag'): Promise<SourceDefaultsResult> => { await client.query('rollback'); return { kind }; };
      if (!source.rowCount) return reject('not_found');
      if (categoryId !== null) {
        // Fallback is processing's own category for unassigned articles; manual assignment rejects it too.
        if (categoryId.toLowerCase() === fallbackCategoryId) return reject('invalid_category');
        const category = await client.query<{ archived_at: Date | null }>('select archived_at from categories where id=$1 for share', [categoryId]);
        if (!category.rows[0] || category.rows[0].archived_at) return reject('invalid_category');
      }
      if (tags.length) {
        const found = await client.query<{ archived_at: Date | null }>('select archived_at from tags where id = any($1::uuid[]) for share', [tags]);
        if (found.rows.length !== tags.length || found.rows.some(row => row.archived_at)) return reject('invalid_tag');
      }
      await client.query('update sources set default_category_id=$2 where id=$1', [sourceId, categoryId]);
      await client.query('delete from source_default_tags where source_id=$1', [sourceId]);
      if (tags.length) await client.query('insert into source_default_tags (source_id, tag_id) select $1::uuid, unnest($2::uuid[])', [sourceId, tags]);
      const [item] = await this.read(client, sourceId);
      await client.query('commit');
      return { kind: 'ok', item: item! };
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  private async read(db: Queryable, sourceId: string | null): Promise<SourceDefaults[]> {
    const params = sourceId ? [sourceId] : [];
    const sources = await db.query<SourceRow>(`select s.id, s.title, s.icon_key, s.manual_offset, c.id as category_id, c.label as category_label, c.archived_at as category_archived_at,
        (select count(*)::int from articles a where a.source_id=s.id) as article_count,
        (select count(*)::int from articles a where a.source_id=s.id and not a.is_read) as unread_count
        from sources s left join categories c on c.id=s.default_category_id ${sourceId ? 'where s.id=$1' : ''}
        order by lower(coalesce(s.title, '')), s.id`, params);
    const tags = await db.query<TagRow>(`select d.source_id, t.id, t.label, t.archived_at from source_default_tags d join tags t on t.id=d.tag_id ${sourceId ? 'where d.source_id=$1' : ''}
        order by t.label, t.id`, params);
    const bySource = new Map<string, CatalogRef[]>();
    for (const tag of tags.rows) bySource.set(tag.source_id, [...(bySource.get(tag.source_id) ?? []), ref(tag.id, tag.label, tag.archived_at)]);
    return sources.rows.map(row => ({
      id: row.id, title: row.title, iconUrl: sourceIconUrl(row.id, row.icon_key), articleCount: row.article_count, unreadCount: row.unread_count, manualOffset: row.manual_offset,
      defaultCategory: row.category_id && row.category_label !== null ? ref(row.category_id, row.category_label, row.category_archived_at) : null,
      defaultTags: bySource.get(row.id) ?? [],
    }));
  }
}
