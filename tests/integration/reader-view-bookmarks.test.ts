import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';

async function migrateUpTo(pool: Parameters<typeof migrateDatabase>[0], last: number) {
  const folder = await mkdtemp(join(tmpdir(), 'views-old-'));
  await mkdir(join(folder, 'meta'));
  const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };
  journal.entries = journal.entries.filter(entry => Number(entry.tag.slice(0, 4)) <= last);
  await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
  for (const entry of journal.entries) await copyFile(`drizzle/${entry.tag}.sql`, join(folder, `${entry.tag}.sql`));
  try { await migrateDatabase(pool, folder); } finally { await rm(folder, { recursive: true, force: true }); }
}

it('splits the seeded unread view into "without bookmark" and a new "Später" view; changed views stay', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateUpTo(pool, 36);
    expect((await pool.query('select name from reader_views order by position')).rows.map(row => row.name)).toEqual(['Ungelesen', 'Alle', 'Gelesen', '★ Favoriten']);
    await migrateDatabase(pool);
    const views = (await pool.query('select name, position, filters from reader_views order by position')).rows;
    expect(views.map(view => view.name)).toEqual(['Ungelesen', 'Später', 'Alle', 'Gelesen', '★ Favoriten']);
    expect(views[0].filters).toMatchObject({ read: 'unread', bookmark: 'without' });
    expect(views[1].filters).toMatchObject({ read: 'unread', bookmark: 'with', sort: 'date', direction: 'desc' });
    expect(views[2].filters).not.toHaveProperty('bookmark');
    // Running again changes nothing.
    await pool.query("delete from drizzle.__drizzle_migrations where id = (select max(id) from drizzle.__drizzle_migrations)");
    await migrateDatabase(pool);
    expect((await pool.query('select count(*)::int n from reader_views')).rows[0].n).toBe(5);
    const app = await buildHttpApp({ db, pool, origin: 'http://localhost:3000', trustedProxies: [] });
    try {
      const headers = { host: 'localhost:3000' };
      const { rows: [context] } = await pool.query("insert into import_contexts(instance, account) values ('test', 'account') returning id");
      const { rows: articles } = await pool.query("insert into articles(context_id, freshrss_id, imported_at, is_read) values ($1,'u1',now(),false),($1,'u2',now(),false),($1,'r1',now(),true) returning id", [context.id]);
      await pool.query("insert into reading_list_items(article_id, added_via) values ($1, 'article')", [articles[1].id]);
      const counts = (await app.inject({ url: '/api/v1/reader-views/counts', headers })).json().items as { id: string; count: number | null }[];
      const byName = Object.fromEntries(views.map((view, index) => [view.name, counts[index]?.count]));
      expect(byName).toEqual({ Ungelesen: 1, Später: 1, Alle: 3, Gelesen: 1, '★ Favoriten': 0 });
      const base = { ...views[1].filters, read: 'all', bookmark: 'with' };
      const { rows: [score] } = await pool.query("insert into score_definitions(name, description, prompt) values ('Relevanz', 'd', 'p') returning id");
      const created = await app.inject({ method: 'POST', url: '/api/v1/reader-views', headers, payload: { name: 'Lange Reads', filters: { ...base, minScoreId: score.id, minScore: 70, since: '30' } } });
      expect(created.statusCode).toBe(201);
      expect(created.json().filters).toMatchObject({ bookmark: 'with', minScoreId: score.id, minScore: 70, since: '30' });
      for (const filters of [{ ...base, minScoreId: score.id, minScore: null }, { ...base, minScore: 70 }, { ...base, since: '3' }, { ...base, bookmark: 'maybe' }]) {
        expect((await app.inject({ method: 'POST', url: '/api/v1/reader-views', headers, payload: { name: 'Bad', filters } })).statusCode).toBe(400);
      }
    } finally { await app.close(); }
  } finally { await database.dispose(); }
}, 90000);

it('leaves a customized unread view alone and still adds "Später"', async () => {
  const database = await createUsageDatabase();
  const { pool } = database;
  try {
    await migrateUpTo(pool, 36);
    await pool.query(`update reader_views set filters = filters || '{"kind":"video"}'::jsonb where name = 'Ungelesen'`);
    await migrateDatabase(pool);
    const views = (await pool.query('select name, filters from reader_views order by position')).rows;
    expect(views[0]).toMatchObject({ name: 'Ungelesen', filters: { kind: 'video' } });
    expect(views[0].filters).not.toHaveProperty('bookmark');
    expect(views[1].name).toBe('Später');
  } finally { await database.dispose(); }
}, 90000);
