import { expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { importActiveKarakeepBookmarks } from '../../src/server/modules/reading-list/infra/karakeep-import.js';
import type { KarakeepActivePage } from '../../src/server/modules/reading-list/application/karakeep.js';

it('takes over active Karakeep bookmarks once: existing articles are bookmarked, new ones created with Karakeep text, nothing mirrored', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    await pool.query("insert into app_settings(id, karakeep_mirror) values (1, true)");
    const { rows: [context] } = await pool.query("insert into import_contexts(instance, account) values ('test', 'account') returning id");
    const { rows: [existing] } = await pool.query("insert into articles(context_id, freshrss_id, title, url, imported_at, is_read) values ($1, 'f1', 'From FreshRSS', 'https://example.com/existing', now(), true) returning id", [context.id]);
    const pages: Record<string, KarakeepActivePage> = {
      first: { skipped: 1, nextCursor: 'second', bookmarks: [
        { id: 'k-existing', url: 'https://example.com/existing', title: 'Ignored', createdAt: new Date('2026-11-01T08:00:00Z'), html: null },
        { id: 'k-new', url: 'HTTPS://Example.com/new#frag', title: 'Neuer Artikel', createdAt: new Date('2026-11-02T08:00:00Z'), html: '<h1>Kopf</h1><p>Erster <b>Absatz</b>.</p><script>x()</script>' },
      ] },
      second: { skipped: 0, nextCursor: null, bookmarks: [
        { id: 'k-video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Ein Video', createdAt: new Date('2026-11-03T08:00:00Z'), html: null },
        { id: 'k-invalid', url: 'http://127.0.0.1/', title: null, createdAt: new Date('2026-11-04T08:00:00Z'), html: null },
      ] },
    };
    const client = { calls: [] as (string | null)[], async listActive(cursor: string | null) { this.calls.push(cursor); return pages[cursor ?? 'first']!; } };
    expect(await importActiveKarakeepBookmarks(db, client)).toMatchObject({ created: 2, linked: 1, alreadyImported: 0, skipped: 2, articleIds: [existing.id, expect.any(String), expect.any(String)] });
    expect(client.calls).toEqual([null, 'second']);
    const bookmarks = (await pool.query(`select a.title, a.url, a.kind, a.is_read, r.added_at, r.added_via, r.archived_at, f.text as feed_text, c.kind as origin
      from reading_list_items r join articles a on a.id = r.article_id join import_contexts c on c.id = a.context_id
      left join article_feed_contents f on f.article_id = a.id order by r.added_at`)).rows;
    expect(bookmarks).toEqual([
      { title: 'From FreshRSS', url: 'https://example.com/existing', kind: 'article', is_read: true, added_at: new Date('2026-11-01T08:00:00Z'), added_via: 'karakeep', archived_at: null, feed_text: null, origin: 'freshrss' },
      { title: 'Neuer Artikel', url: 'https://example.com/new', kind: 'article', is_read: false, added_at: new Date('2026-11-02T08:00:00Z'), added_via: 'karakeep', archived_at: null, feed_text: 'Kopf\nErster Absatz.', origin: 'manual' },
      { title: 'Ein Video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', kind: 'video', is_read: false, added_at: new Date('2026-11-03T08:00:00Z'), added_via: 'karakeep', archived_at: null, feed_text: null, origin: 'manual' },
    ]);
    expect((await pool.query("select action, state from processing_tasks order by action")).rows).toEqual([{ action: 'prepare', state: 'queued' }, { action: 'prepare', state: 'queued' }]);
    expect((await pool.query('select count(*)::int n from karakeep_imports')).rows[0].n).toBe(3);
    // A removed bookmark stays removed on a rerun: the takeover is done once per Karakeep bookmark.
    await pool.query('update reading_list_items set archived_at = now() where article_id = $1', [existing.id]);
    expect(await importActiveKarakeepBookmarks(db, client)).toEqual({ created: 0, linked: 0, alreadyImported: 3, skipped: 2, articleIds: [] });
    expect((await pool.query('select archived_at from reading_list_items where article_id = $1', [existing.id])).rows[0].archived_at).toBeInstanceOf(Date);
  } finally { await database.dispose(); }
}, 60000);
