import type pg from 'pg';

/** Up to 1000 sources by title (case-insensitive), for the reader's filter and labels; no permission data. */
export async function listSourceNames(pool: pg.Pool): Promise<{ id: string; title: string | null; icon_key: string | null }[]> {
  return (await pool.query<{ id: string; title: string | null; icon_key: string | null }>('select id, title, icon_key from sources order by lower(coalesce(title, \'\')), id limit 1000')).rows;
}
