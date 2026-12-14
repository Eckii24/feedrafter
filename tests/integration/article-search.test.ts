import { expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';

it('searches title, summary and the formatted or raw text, follows changes and keeps deletes working', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    const { rows: [context] } = await pool.query("insert into import_contexts(instance, account) values ('test', 'account') returning id");
    const insert = async (id: string, title: string) => (await pool.query("insert into articles(context_id, freshrss_id, title, imported_at, content_revision) values ($1, $2, $3, now(), 1) returning id", [context.id, id, title])).rows[0].id as string;
    const titled = await insert('t', 'Kubernetes im Betrieb');
    const raw = await insert('r', 'Ohne Treffer im Titel');
    const formatted = await insert('f', 'Noch ein Artikel');
    const summarized = await insert('s', 'Dritter Artikel');
    await pool.query("insert into article_contents(article_id, revision, text, quality, captured_at) values ($1, 1, 'Ein Text über Datenbanksicherungen und Helm.', 'usable', now()), ($2, 1, 'roh ohne struktur', 'usable', now())", [raw, formatted]);
    await pool.query("insert into article_formatted_contents(article_id, text, content_revision, completed_at) values ($1, '## Struktur\n\nDatenbank und Backups.', 1, now())", [formatted]);
    await pool.query("insert into article_summaries(article_id, text, content_revision, completed_at) values ($1, 'Fasst Kubernetes zusammen.', 1, now())", [summarized]);
    const app = await buildHttpApp({ db, pool, origin: 'http://localhost:3000', trustedProxies: [] });
    const search = async (q: string) => ((await app.inject({ url: `/api/v1/articles?read=all&sort=title&direction=asc&q=${encodeURIComponent(q)}`, headers: { host: 'localhost:3000' } })).json() as { items: { id: string }[] }).items.map(item => item.id);
    try {
      expect(await search('kubernetes')).toEqual([summarized, titled]);
      expect(await search('datenbank')).toEqual([formatted, raw]);
      // The formatted text replaces the raw text in the document; the raw words of a formatted article are not found.
      expect(await search('roh struktur')).toEqual([]);
      expect(await search('struktur')).toEqual([formatted]);
      expect(await search('datenbank -helm')).toEqual([formatted]);
      expect(await search('!!!')).toHaveLength(4);
      // Triggers keep the document current.
      await pool.query("update articles set title = 'Helm Charts' where id = $1", [titled]);
      expect(await search('kubernetes')).toEqual([summarized]);
      await pool.query('delete from article_formatted_contents where article_id = $1', [formatted]);
      expect(await search('roh struktur')).toEqual([formatted]);
      await pool.query("insert into article_feed_contents(article_id, text, updated_at) values ($1, 'Karakeep Zwischenstand', now())", [summarized]);
      expect(await search('zwischenstand')).toEqual([summarized]);
      // A search is bound to the cursor like every filter.
      const page = (await app.inject({ url: '/api/v1/articles?read=all&limit=1&q=artikel', headers: { host: 'localhost:3000' } })).json();
      expect((await app.inject({ url: `/api/v1/articles?read=all&limit=1&q=anders&cursor=${page.nextCursor}`, headers: { host: 'localhost:3000' } })).statusCode).toBe(400);
      await pool.query('delete from articles where id = $1', [raw]);
      expect((await pool.query('select count(*)::int n from article_search')).rows[0].n).toBe(3);
    } finally { await app.close(); }
  } finally { await database.dispose(); }
}, 60000);
