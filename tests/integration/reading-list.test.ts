import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';

it('upgrades old settings and Karakeep tasks to native bookmarks with a mirror, then manages bookmarks independently of the read state', async () => {
  const database = await createUsageDatabase();
  const folder = await mkdtemp(join(tmpdir(), 'reading-list-old-'));
  try {
    await mkdir(join(folder, 'meta'));
    const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };
    journal.entries = journal.entries.filter(entry => Number(entry.tag.slice(0, 4)) <= 27);
    expect(journal.entries.at(-1)?.tag).toBe('0027_content_opened');
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    for (const entry of journal.entries) await copyFile(`drizzle/${entry.tag}.sql`, join(folder, `${entry.tag}.sql`));
    const { pool, db } = database;
    await migrateDatabase(pool, folder);
    await pool.query("insert into app_settings(id, summary_prompt, signal_weight_karakeep) values (1, 'Eigener Prompt.', 2.5)");
    const { rows: [context] } = await pool.query("insert into import_contexts(instance, account) values ('test', 'reading-list') returning id");
    const { rows: [article, other, failed] } = await pool.query("insert into articles(context_id, freshrss_id, imported_at, is_read, is_favorite, read_at, favorited_at) values ($1, 'a', now(), false, true, null, now()), ($1, 'b', now(), true, false, now(), null), ($1, 'c', now(), false, false, null, null) returning id", [context.id]);
    const { rows: [task] } = await pool.query("insert into processing_tasks(article_id, action, state, created_at, updated_at, ended_at, result) values ($1, 'karakeep', 'succeeded', now(), now(), '2026-01-02T03:04:05Z', '{\"bookmarkId\":\"old-bookmark\"}') returning id", [article.id]);
    await pool.query("insert into processing_tasks(article_id, action, state, created_at, updated_at, result) values ($1, 'karakeep', 'needs_input', now(), now(), '{}')", [failed.id]);
    await migrateDatabase(pool);
    expect((await pool.query('select summary_prompt, karakeep_mirror, signal_weight_bookmark from app_settings')).rows).toEqual([{ summary_prompt: 'Eigener Prompt.', karakeep_mirror: true, signal_weight_bookmark: 2.5 }]);
    expect((await pool.query('select article_id, added_at, added_via, archived_at from reading_list_items')).rows).toEqual([{ article_id: article.id, added_at: new Date('2026-01-02T03:04:05Z'), added_via: 'article', archived_at: null }]);
    const app = await buildHttpApp({ db, pool, origin: 'http://localhost:3000', trustedProxies: [] });
    const config = '/api/v1/reading-list';
    const detail = `/api/v1/articles/${article.id}`;
    const membership = `${detail}/reading-list`;
    const list = '/api/v1/articles?read=all&readingList=true';
    const req = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, headers: { host: 'localhost:3000' }, ...(payload ? { payload } : {}) });
    try {
      expect((await req('GET', config)).json()).toEqual({ karakeepMirror: true, karakeepAvailable: false });
      expect((await req('GET', detail)).json()).toMatchObject({ isRead: false, isFavorite: true, karakeepState: 'saved', readingListState: 'saved' });
      expect((await req('GET', `/api/v1/articles/${failed.id}`)).json()).toMatchObject({ karakeepState: 'uncertain', readingListState: 'none' });
      expect((await req('PUT', config, { karakeepMirror: 'yes' })).statusCode).toBe(400);
      expect((await req('PUT', config, { backend: 'native' })).statusCode).toBe(400);
      expect((await req('PUT', config, { karakeepMirror: false })).json()).toEqual({ karakeepMirror: false, karakeepAvailable: false });
      expect((await req('POST', membership, { backend: 'native' })).statusCode).toBe(400);
      expect((await req('POST', '/api/v1/articles/00000000-0000-4000-8000-000000000001/reading-list', {})).statusCode).toBe(404);
      expect((await req('POST', membership, {})).json()).toEqual({ reused: true, karakeepTaskId: null });
      const saves = await Promise.all([req('POST', `/api/v1/articles/${other.id}/reading-list`, {}), req('POST', `/api/v1/articles/${other.id}/reading-list`, {})]);
      expect(saves.map(response => response.statusCode)).toEqual([200, 200]);
      expect(saves.map(response => response.json().reused).sort()).toEqual([false, true]);
      // Saving never changes the read state.
      expect((await req('GET', list)).json()).toMatchObject({ total: 2, items: expect.arrayContaining([expect.objectContaining({ id: article.id, isRead: false, isFavorite: true, readingListState: 'saved' }), expect.objectContaining({ id: other.id, isRead: true, isFavorite: false })]) });
      const page = (await req('GET', `${list}&limit=1`)).json() as { nextCursor: string };
      expect(page.nextCursor).toBeTruthy();
      expect((await req('GET', `${list}&limit=1&cursor=${page.nextCursor}`)).json().items).toHaveLength(1);
      expect((await req('GET', `/api/v1/articles?read=all&limit=1&cursor=${page.nextCursor}`)).statusCode).toBe(400);
      expect((await req('DELETE', membership, {})).json()).toEqual({ ok: true });
      expect((await req('DELETE', membership, {})).json()).toEqual({ ok: true });
      expect((await req('GET', list)).json().total).toBe(1);
      expect((await req('GET', detail)).json()).toMatchObject({ isRead: false, isFavorite: true, karakeepState: 'saved', readingListState: 'none' });
      expect((await req('POST', membership, {})).json()).toEqual({ reused: false, karakeepTaskId: null });
      expect((await pool.query('select id, state, result from processing_tasks where article_id = $1', [article.id])).rows).toEqual([{ id: task.id, state: 'succeeded', result: { bookmarkId: 'old-bookmark' } }]);
    } finally { await app.close(); }
  } finally { await rm(folder, { recursive: true, force: true }); await database.dispose(); }
}, 90000);
