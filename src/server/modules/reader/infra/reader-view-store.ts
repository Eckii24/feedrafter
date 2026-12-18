import type pg from 'pg';
import { defaultListLayout, isEmptyListLayout, normalizeListLayout, type ListLayout } from '../../../../shared/list-layout.js';

/** List filter of a saved view, exactly as the reader uses it. Validated by the route schema. */
export type ReaderViewFilters = {
  read: 'unread' | 'all' | 'read' | 'favorites'; kind: '' | 'article' | 'video';
  sources: string[]; tags: string[]; categories: string[];
  summary: '' | 'with' | 'without'; feedback: '' | 'with' | 'without'; title: string;
  sort: 'date' | 'title' | 'score'; scoreId: string; direction: 'desc' | 'asc';
  /** Optional: views saved before grouping existed have neither. */
  group?: '' | 'category' | 'source' | 'tag' | 'score' | 'day'; groupScoreId?: string;
  /** Optional: views saved before these conditions existed have none. */
  bookmark?: '' | 'with' | 'without'; minScoreId?: string; minScore?: number | null; since?: '' | '1' | '7' | '30' | '365'; q?: string;
};
/** `layout` null: the view uses the default row layout. */
export type ReaderView = { id: string; name: string; filters: ReaderViewFilters; layout: ListLayout | null };

export const MAX_READER_VIEWS = 20;

type Row = { id: string; name: string; filters: ReaderViewFilters; layout: unknown };
const view = (row: Row): ReaderView => ({ id: row.id, name: row.name, filters: row.filters, layout: row.layout ? normalizeListLayout(row.layout) : null });
/** A view layout that sets no group inherits everything: stored as null. */
const stored = (layout: ListLayout | null | undefined): string | null => layout && !isEmptyListLayout(layout) ? JSON.stringify(layout) : null;

/** Saved reader views in display order; the first one is the start view. */
export class ReaderViewStore {
  constructor(private readonly pool: pg.Pool) {}

  async list(): Promise<ReaderView[]> {
    const { rows } = await this.pool.query<Row>('select id, name, filters, layout from reader_views order by position, created_at, id');
    return rows.map(view);
  }

  /** Appends a view; null once `MAX_READER_VIEWS` exist. */
  async create(name: string, filters: ReaderViewFilters, layout: ListLayout | null = null): Promise<ReaderView | null> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      // Serializes concurrent creates so the limit and the positions stay exact.
      await client.query('lock table reader_views in share row exclusive mode');
      const { rows: [count] } = await client.query<{ n: number; next: number }>('select count(*)::int as n, coalesce(max(position) + 1, 0)::int as next from reader_views');
      if (count!.n >= MAX_READER_VIEWS) { await client.query('rollback'); return null; }
      const { rows: [row] } = await client.query<Row>('insert into reader_views (name, position, filters, layout) values ($1, $2, $3, $4) returning id, name, filters, layout', [name.trim(), count!.next, JSON.stringify(filters), stored(layout)]);
      await client.query('commit');
      return view(row!);
    } catch (error) { await client.query('rollback').catch(() => undefined); throw error; } finally { client.release(); }
  }

  /** `layout: null` returns the view to the default layout; absent keeps it. */
  async update(id: string, patch: { name?: string; filters?: ReaderViewFilters; layout?: ListLayout | null }): Promise<ReaderView | null> {
    const { rows: [row] } = await this.pool.query<Row>(
      'update reader_views set name = coalesce($2, name), filters = coalesce($3::jsonb, filters), layout = case when $4 then $5::jsonb else layout end where id = $1 returning id, name, filters, layout',
      [id, patch.name?.trim() ?? null, patch.filters ? JSON.stringify(patch.filters) : null, patch.layout !== undefined, stored(patch.layout)]);
    return row ? view(row) : null;
  }

  async remove(id: string): Promise<boolean> {
    return ((await this.pool.query('delete from reader_views where id = $1', [id])).rowCount ?? 0) > 0;
  }

  /** Sets the display order. Null unless `ids` names every view exactly once. */
  async reorder(ids: string[]): Promise<ReaderView[] | null> {
    const wanted = ids.map(id => id.toLowerCase());
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const { rows } = await client.query<{ id: string }>('select id from reader_views for update');
      const existing = new Set(rows.map(row => row.id));
      if (wanted.length !== existing.size || new Set(wanted).size !== wanted.length || !wanted.every(id => existing.has(id))) { await client.query('rollback'); return null; }
      await client.query('update reader_views v set position = o.position - 1 from unnest($1::uuid[]) with ordinality as o(id, position) where v.id = o.id', [wanted]);
      await client.query('commit');
    } catch (error) { await client.query('rollback').catch(() => undefined); throw error; } finally { client.release(); }
    return this.list();
  }
}

/** The list filter of a view as the article list takes it (what the reader sends for that view). */
export function viewFilterQuery(filters: ReaderViewFilters) {
  const withState = (value: 'with' | 'without') => value === 'with';
  return {
    read: filters.read === 'favorites' ? 'all' as const : filters.read, ...(filters.read === 'favorites' ? { favorite: true } : {}),
    ...(filters.kind ? { kind: filters.kind } : {}),
    ...(filters.sources.length ? { source: filters.sources.join(',') } : {}), ...(filters.tags.length ? { tag: filters.tags.join(',') } : {}),
    ...(filters.categories.length ? { category: filters.categories.join(',') } : {}),
    ...(filters.summary ? { summary: withState(filters.summary) } : {}), ...(filters.feedback ? { feedback: withState(filters.feedback) } : {}),
    ...(filters.title ? { title: filters.title } : {}), ...(filters.bookmark ? { readingList: withState(filters.bookmark) } : {}),
    ...(filters.minScoreId && filters.minScore !== null && filters.minScore !== undefined ? { minScoreId: filters.minScoreId, minScore: filters.minScore } : {}),
    ...(filters.since ? { since: Number(filters.since) } : {}), ...(filters.q ? { q: filters.q } : {}),
  };
}

/** The default row layout; the built-in one until someone saves another. */
export async function readListLayout(pool: pg.Pool): Promise<{ layout: ListLayout; custom: boolean }> {
  const { rows: [row] } = await pool.query<{ list_layout: unknown }>('select list_layout from app_settings where id = 1');
  return row?.list_layout ? { layout: normalizeListLayout(row.list_layout), custom: true } : { layout: structuredClone(defaultListLayout), custom: false };
}

/** Saves the default row layout; null returns to the built-in one. */
export async function writeListLayout(pool: pg.Pool, layout: ListLayout | null): Promise<{ layout: ListLayout; custom: boolean }> {
  await pool.query('insert into app_settings (id, list_layout) values (1, $1) on conflict (id) do update set list_layout = excluded.list_layout', [layout ? JSON.stringify(layout) : null]);
  return readListLayout(pool);
}
