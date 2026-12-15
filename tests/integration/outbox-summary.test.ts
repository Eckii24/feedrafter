import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { SummaryRequests } from '../../src/server/modules/summaries/index.js';
import { OutboxStore } from '../../src/server/modules/outbox/infra/outbox-store.js';

it('marking asks for the summary; pick-up waits for it and releases on success, failure or unobtainable text', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    const context = randomUUID();
    await pool.query("insert into import_contexts (id, instance, account) values ($1, 'outbox', 'account')", [context]);
    const article = async (name: string, text: string | null, url: string | null = `https://example.test/${name}`) => {
      const { rows: [row] } = await pool.query<{ id: string }>("insert into articles (context_id, freshrss_id, imported_at, url, content_revision) values ($1, $2, now(), $3, $4) returning id", [context, name, url, text ? 1 : 0]);
      if (text) await pool.query("insert into article_contents (article_id, revision, text, quality, captured_at) values ($1, 1, $2, 'usable', now())", [row!.id, text]);
      return row!.id;
    };
    const withText = await article('text', 'Langer Artikeltext.');
    const noText = await article('no-text', null);
    const noUrl = await article('no-url', null, null);
    const prepare = vi.fn(async () => {});
    const app = await buildHttpApp({ db, pool, origin: 'http://localhost:3000', trustedProxies: [], summaries: new SummaryRequests(db), prepareBookmark: prepare });
    const req = (method: 'GET' | 'PUT', url: string, payload?: object) => app.inject({ method, url, headers: { host: 'localhost:3000' }, ...(payload ? { payload } : {}) });
    const pickup = async () => (await req('GET', '/api/v1/outbox')).json() as { items: { id: string; summary: { status: string; failureCode: string | null } }[]; waiting: number };
    try {
      for (const id of [withText, noText, noUrl]) expect((await req('PUT', `/api/v1/articles/${id}/outbox`, { marked: true })).json()).toMatchObject({ outboxState: 'marked' });
      // With text: a summary request is queued. Without text: the text is asked for. Without a URL nothing can come.
      expect((await pool.query("select article_id, state from processing_tasks where action = 'summary'")).rows).toEqual([{ article_id: withText, state: 'queued' }]);
      expect(prepare).toHaveBeenCalledWith(noText);
      expect(await pickup()).toMatchObject({ waiting: 2, items: [{ id: noUrl, summary: { status: 'missing' } }] });

      // The worker sweep would prepare the text-less article (nothing asked for it yet), never the one with a URL-less row.
      expect(await new OutboxStore(pool).needingWork()).toEqual({ summarize: [], prepare: [noText] });
      // Its preparation fails: it is released without a summary.
      await pool.query("insert into processing_tasks (article_id, action, generation, state, error_code, created_at, updated_at) values ($1, 'prepare', 1, 'failed', 'fetch_failed', now(), now())", [noText]);
      expect((await pickup()).items.map(item => item.id).sort()).toEqual([noText, noUrl].sort());

      // The summary request fails: released with the failure code; the sweep does not ask again for this marking.
      await pool.query("update processing_tasks set state = 'failed', error_code = 'budget_exhausted' where action = 'summary' and article_id = $1", [withText]);
      expect((await pickup()).items.find(item => item.id === withText)?.summary).toEqual({ status: 'missing', text: null, failureCode: 'budget_exhausted' });
      expect((await new OutboxStore(pool).needingWork()).summarize).toEqual([]);
      // Marked again later: a new round asks again.
      await req('PUT', `/api/v1/articles/${withText}/outbox`, { marked: false });
      await req('PUT', `/api/v1/articles/${withText}/outbox`, { marked: true });
      expect((await pool.query("select count(*)::int n from processing_tasks where action = 'summary' and article_id = $1", [withText])).rows[0].n).toBe(2);
      expect((await pickup()).waiting).toBe(1);
      // The summary arrives: released with it.
      await pool.query("update processing_tasks set state = 'succeeded' where action = 'summary' and article_id = $1 and state = 'queued'", [withText]);
      await pool.query("insert into article_summaries (article_id, text, content_revision, completed_at) values ($1, 'Kurz.', 1, now())", [withText]);
      expect((await pickup())).toMatchObject({ waiting: 0 });
      expect((await pickup()).items.find(item => item.id === withText)?.summary).toEqual({ status: 'available', text: 'Kurz.', failureCode: null });
    } finally { await app.close(); }
  } finally { await database.dispose(); }
});

it('migration 0047 maps the mail states and renames the action in saved row layouts', async () => {
  const database = await createUsageDatabase();
  const folder = await mkdtemp(join(tmpdir(), 'feedrafter-outbox-migration-'));
  try {
    // The database as it was before the outbox (migrations up to 0046).
    await mkdir(join(folder, 'meta'));
    const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as { entries: { idx: number; tag: string }[] };
    journal.entries = journal.entries.filter(entry => entry.idx < 47);
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    for (const entry of journal.entries) await copyFile(`drizzle/${entry.tag}.sql`, join(folder, `${entry.tag}.sql`));
    await migrateDatabase(database.pool, folder);
    const context = randomUUID();
    await database.pool.query("insert into import_contexts (id, instance, account) values ($1, 'old', 'account')", [context]);
    const insert = async (name: string, state: string, at: string | null) => (await database.pool.query<{ id: string }>(
      'insert into articles (context_id, freshrss_id, imported_at, mail_state, mail_selected_at) values ($1, $2, now(), $3, $4) returning id', [context, name, state, at])).rows[0]!.id;
    const none = await insert('a', 'not_selected', null), selected = await insert('b', 'selected', '2026-01-01T00:00:00Z'), sent = await insert('c', 'sent', '2026-01-02T00:00:00Z');
    const layout = { desktop: { lines: [['title'], [], []], left: [], right: ['mail'], menu: ['favorite', 'mail'] }, mobile: { lines: [['title'], [], []], left: [], right: [], menu: ['mail'] } };
    await database.pool.query('insert into app_settings (id, list_layout, signal_weight_mail) values (1, $1, 2) on conflict (id) do update set list_layout = excluded.list_layout, signal_weight_mail = 2', [layout]);
    await migrateDatabase(database.pool);
    expect((await database.pool.query('select id, outbox_state, outbox_marked_at is not null as at from articles order by freshrss_id')).rows)
      .toEqual([{ id: none, outbox_state: 'none', at: false }, { id: selected, outbox_state: 'marked', at: true }, { id: sent, outbox_state: 'done', at: true }]);
    const settings = (await database.pool.query('select list_layout, signal_weight_outbox from app_settings')).rows[0];
    expect(settings.signal_weight_outbox).toBe(2);
    expect(settings.list_layout.desktop).toMatchObject({ right: ['outbox'], menu: ['favorite', 'outbox'] });
    expect(settings.list_layout.mobile.menu).toEqual(['outbox']);
  } finally { await rm(folder, { recursive: true, force: true }); await database.dispose(); }
});
