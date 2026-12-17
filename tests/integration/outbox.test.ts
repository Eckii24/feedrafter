import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { createDatabase } from '../../src/server/kernel/db/client.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { ImportStore } from '../../src/server/modules/feeds/infra/import-store.js';
import { OutboxStore } from '../../src/server/modules/outbox/infra/outbox-store.js';
import { buildHttpApp } from '../../src/server/http/app.js';

const docker = (...args: string[]) => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { encoding: 'utf8' }).trim();
let container = '';
let database: ReturnType<typeof createDatabase>;
let app: Awaited<ReturnType<typeof buildHttpApp>>;
let ids: string[];
const headers = { host: 'localhost:3000' };
const entry = { title: 'Article', url: 'https://example.test/article', author: 'Author', publishedAt: null, feedId: 'feed/test', feedTitle: 'Feed' };

beforeAll(async () => {
  container = docker('run', '--detach', '--rm', '--pull=never', '--name', `feedrafter-outbox-${randomUUID()}`, '-e', 'POSTGRES_PASSWORD=disposable-test-only', '-e', 'POSTGRES_DB=feedrafter_test', '-p', '127.0.0.1::5432', 'postgres:18');
  const match = /^127\.0\.0\.1:(\d+)$/.exec(docker('port', container, '5432/tcp'));
  if (!match) throw new Error('Unexpected PostgreSQL port');
  database = createDatabase(`postgresql://postgres:disposable-test-only@127.0.0.1:${match[1]}/feedrafter_test`);
  let ready = false;
  for (let i = 0; i < 100; i++) { try { await database.pool.query('select 1'); ready = true; break; } catch { await delay(200); } }
  if (!ready) throw new Error('Disposable PostgreSQL did not become ready');
  const folder = await mkdtemp(join(tmpdir(), 'feedrafter-old-migrations-'));
  try {
    await mkdir(join(folder, 'meta'));
    const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8'));
    journal.entries = journal.entries.slice(0, 3);
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    for (const name of ['0000_import.sql', '0001_enrichment.sql', '0002_budget_settings.sql']) await copyFile(`drizzle/${name}`, join(folder, name));
    await migrateDatabase(database.pool, folder);
    const context = randomUUID();
    await database.pool.query('insert into import_contexts (id, instance, account) values ($1, $2, $3)', [context, 'legacy', 'account']);
    await database.pool.query("insert into articles (context_id, freshrss_id, imported_at) values ($1, 'legacy', now())", [context]);
    await migrateDatabase(database.pool);
    expect((await database.pool.query("select outbox_state, outbox_marked_at from articles where freshrss_id = 'legacy'")).rows[0]).toEqual({ outbox_state: 'none', outbox_marked_at: null });
  } finally { await rm(folder, { recursive: true, force: true }); }
  const store = new ImportStore(database.db);
  const context = await store.ensureContext('outbox-test', 'account');
  ids = await store.importPage(context.id, Array.from({ length: 6 }, (_, i) => ({ ...entry, id: `outbox-${i}` })), new Date());
  app = await buildHttpApp({ db: database.db, pool: database.pool, origin: 'http://localhost:3000', trustedProxies: [] });
}, 30000);
afterAll(async () => { try { if (app) await app.close(); if (database) await database.close(); } finally { if (container) docker('rm', '--force', '--volumes', container); } });

describe('outbox contract', () => {
  it('validates API, preserves read state, exposes bounded ordered content, and acknowledges mixed input idempotently', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      expect((await app.inject({ url: '/api/v1/health/ready', headers })).statusCode).toBe(200);
      const openapi = (await app.inject({ url: '/api/v1/openapi.json', headers })).json();
      expect(openapi.paths['/api/v1/outbox'].get.responses['200']).toBeDefined();
      expect(openapi.paths['/api/v1/outbox/acknowledgements'].post.responses['200']).toBeDefined();
      const acknowledgementsBefore = (await database.pool.query('select * from freshrss_acknowledgements order by id')).rows;
      const put = (id: string, marked: unknown) => app.inject({ method: 'PUT', url: `/api/v1/articles/${id}/outbox`, headers, payload: { marked } });
      const ack = (articleIds: unknown[]) => app.inject({ method: 'POST', url: '/api/v1/outbox/acknowledgements', headers, payload: { articleIds } });
      expect((await put(ids[0]!, 'true')).statusCode).toBe(400);
      expect((await ack([])).statusCode).toBe(400);
      expect((await ack(Array(101).fill(ids[0]))).statusCode).toBe(400);
      expect((await ack(['invalid'])).statusCode).toBe(400);
      expect((await app.inject({ method: 'PUT', url: `/api/v1/articles/${ids[0]}/outbox`, headers: { ...headers, origin: 'http://evil.test' }, payload: { marked: true } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url: '/api/v1/outbox/acknowledgements', headers: { ...headers, 'sec-fetch-site': 'cross-site' }, payload: { articleIds: [ids[0]] } })).statusCode).toBe(403);
      for (const id of ids.slice(0, 3)) expect((await put(id, true)).statusCode).toBe(200);
      await database.pool.query("update articles set outbox_marked_at = '2026-01-01 00:00:00.123456+00' where id = any($1::uuid[])", [ids.slice(0, 3)]);
      await database.pool.query("insert into article_contents (article_id, revision, text, quality, limitation, captured_at) values ($1, 1, 'partial text', 'limited', 'paywall', now()), ($2, 1, 'complete text', 'usable', null, now())", [ids[0], ids[2]]);
      await app.inject({ method: 'PATCH', url: `/api/v1/articles/${ids[1]}`, headers, payload: { isRead: true } });
      const get = (url: string) => app.inject({ url, headers });
      const collected = [];
      let cursor: string | null = null;
      do {
        const response = await get(`/api/v1/outbox?limit=1${cursor ? `&cursor=${cursor}` : ''}`);
        expect(response.statusCode).toBe(200);
        collected.push(...response.json().items); cursor = response.json().nextCursor;
      } while (cursor);
      expect(collected.map(x => x.id)).toEqual(ids.slice(0, 3).sort());
      expect(collected.find(x => x.id === ids[0]).content).toMatchObject({ status: 'limited', text: 'partial text', limitation: 'paywall' });
      expect(collected.find(x => x.id === ids[2]).content).toMatchObject({ status: 'available', text: 'complete text' });
      expect(collected.find(x => x.id === ids[1])).toMatchObject({ content: { status: 'missing', text: null, formattedText: null }, summary: { status: 'missing', text: null, failureCode: null }, sourceTitle: 'Feed' });
      // Bookmark filter: an archived bookmark counts as none; `waiting` follows the filter too.
      await database.pool.query("insert into reading_list_items (article_id, added_via, archived_at) values ($1, 'article', null), ($2, 'article', now())", [ids[2], ids[0]]);
      const ofFilter = async (value: boolean) => (await get(`/api/v1/outbox?limit=100&readingList=${value}`)).json();
      expect(await ofFilter(true)).toEqual({ items: [expect.objectContaining({ id: ids[2] })], nextCursor: null, waiting: 0 });
      expect((await ofFilter(false)).items.map((item: { id: string }) => item.id)).toEqual(ids.slice(0, 2).sort());
      // Read filter (ids[1] is read), alone and combined with the bookmark filter.
      const ofQuery = async (query: string) => (await get(`/api/v1/outbox?limit=100&${query}`)).json().items.map((item: { id: string }) => item.id);
      expect(await ofQuery('read=read')).toEqual([ids[1]]);
      expect(await ofQuery('read=unread')).toEqual([ids[0], ids[2]].sort());
      expect(await ofQuery('read=all')).toEqual(ids.slice(0, 3).sort());
      expect(await ofQuery('read=unread&readingList=false')).toEqual([ids[0]]);
      await database.pool.query('delete from reading_list_items where article_id = any($1::uuid[])', [[ids[0], ids[2]]]);
      for (const query of ['limit=0', 'limit=101', 'cursor=invalid', 'readingList=maybe', 'read=yes']) expect((await get(`/api/v1/outbox?${query}`)).statusCode).toBe(400);
      const unknown = randomUUID();
      const first = await ack([ids[0]!, ids[0]!.toUpperCase(), ids[3]!, unknown]);
      expect(first.json()).toEqual({ confirmed: [ids[0]], alreadyConfirmed: [], rejected: [{ id: ids[3], code: 'NOT_MARKED' }, { id: unknown, code: 'NOT_FOUND' }] });
      expect((await get('/api/v1/outbox?limit=100')).json().items.map((item: { id: string }) => item.id)).toEqual(ids.slice(1, 3).sort());
      expect((await ack([ids[0]!, ids[1]!, ids[2]!, ids[3]!, unknown])).json()).toEqual({ confirmed: [ids[1], ids[2]], alreadyConfirmed: [ids[0]], rejected: [{ id: ids[3], code: 'NOT_MARKED' }, { id: unknown, code: 'NOT_FOUND' }] });
      expect((await ack([ids[0]!, ids[1]!, ids[2]!])).json()).toEqual({ confirmed: [], alreadyConfirmed: [ids[0], ids[1], ids[2]], rejected: [] });
      expect((await get('/api/v1/outbox?limit=100')).json()).toEqual({ items: [], nextCursor: null, waiting: 0 });
      expect((await get(`/api/v1/articles/${ids[1]}`)).json()).toMatchObject({ isRead: true, outboxState: 'done' });
      expect((await get(`/api/v1/articles/${ids[0]}`)).json()).toMatchObject({ isRead: false, outboxState: 'done' });
      // A done article can be marked again (new round) and unmarked.
      expect((await put(ids[0]!, true)).json()).toMatchObject({ outboxState: 'marked' });
      expect((await get('/api/v1/outbox?limit=100')).json().items.map((item: { id: string }) => item.id)).toEqual([ids[0]]);
      expect((await put(ids[0]!, false)).json()).toMatchObject({ outboxState: 'none' });
      expect((await database.pool.query('select * from freshrss_acknowledgements order by id')).rows).toEqual(acknowledgementsBefore);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });

  it('conditionally acknowledges the exact marked generation and unchanged bookmarked summary', async () => {
    const imports = new ImportStore(database.db);
    const context = await imports.ensureContext('conditional-outbox', 'account');
    const [id] = await imports.importPage(context.id, [{ ...entry, id: 'conditional-one' }], new Date());
    if (!id) throw new Error('missing test id');
    const store = new OutboxStore(database.pool);
    await store.mark(id, true);
    await database.pool.query("insert into reading_list_items (article_id, added_via) values ($1, 'article')", [id]);
    await database.pool.query("insert into article_summaries (article_id, text, content_revision, completed_at) values ($1, 'Original', 1, now())", [id]);
    const get = async () => (await app.inject({ url: '/api/v1/outbox?readingList=true&read=all', headers })).json().items.find((x: { id: string }) => x.id === id);
    const ack = async (markedAt: string, summaryText = 'Original') => app.inject({ method: 'POST', url: '/api/v1/outbox/conditional-acknowledgements', headers, payload: { articleId: id, markedAt, summaryText } });
    const first = await get();
    expect((await ack('bad')).statusCode).toBe(400);
    expect((await ack(first.markedAt, 'Other')).json()).toEqual({ status: 'summary_changed' });
    await database.pool.query('update reading_list_items set archived_at = now() where article_id = $1', [id]);
    expect((await ack(first.markedAt)).json()).toEqual({ status: 'not_bookmarked' });
    await database.pool.query('update reading_list_items set archived_at = null where article_id = $1', [id]);
    expect((await ack(first.markedAt)).json()).toEqual({ status: 'confirmed' });
    expect((await ack(first.markedAt)).json()).toEqual({ status: 'already_confirmed' });
    await store.mark(id, true);
    const second = await get();
    expect(second.markedAt).not.toEqual(first.markedAt);
    expect((await ack(first.markedAt)).json()).toEqual({ status: 'stale' });
    expect((await get()).id).toBe(id);
    expect((await ack(second.markedAt)).json()).toEqual({ status: 'confirmed' });
    const row = (await database.pool.query('select a.is_read, a.outbox_state, r.archived_at from articles a join reading_list_items r on r.article_id = a.id where a.id = $1', [id])).rows[0];
    expect(row).toEqual({ is_read: false, outbox_state: 'done', archived_at: null });
  });

  it('waits for a concurrent bookmark removal and refuses acknowledgement', async () => {
    const imports = new ImportStore(database.db);
    const context = await imports.ensureContext('conditional-race', 'account');
    const [id] = await imports.importPage(context.id, [{ ...entry, id: 'bookmark-race' }], new Date());
    if (!id) throw new Error('missing test id');
    const store = new OutboxStore(database.pool);
    await store.mark(id, true);
    await database.pool.query("insert into reading_list_items (article_id, added_via) values ($1, 'article')", [id]);
    await database.pool.query("insert into article_summaries (article_id, text, content_revision, completed_at) values ($1, 'Original', 1, now())", [id]);
    const markedAt = (await store.list(100, undefined, false, { readingList: true })).items.find(x => x.id === id)!.markedAt as string;
    const name = `conditional-race-${randomUUID()}`;
    const pool = new pg.Pool({ connectionString: database.pool.options.connectionString, application_name: name, options: '-c statement_timeout=10000' });
    const client = await database.pool.connect();
    try {
      await client.query('begin');
      await client.query('update reading_list_items set archived_at = now() where article_id = $1', [id]);
      const acknowledgement = new OutboxStore(pool).acknowledgeConditional(id, markedAt, 'Original');
      void acknowledgement.catch(() => {});
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        if ((await database.pool.query("select 1 from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'", [name])).rowCount) { waiting = true; break; }
        await delay(20);
      }
      expect(waiting).toBe(true);
      await client.query('commit');
      expect(await acknowledgement).toEqual({ status: 'not_bookmarked' });
      expect((await database.pool.query('select outbox_state from articles where id = $1', [id])).rows[0].outbox_state).toBe('marked');
    } finally { await client.query('rollback'); client.release(); await pool.end(); }
  });

  it.skipIf(!process.env.FEEDRAFTER_IMPORTER_PATH)('runs the configured Wiki importer against the real HTTP app and disposable database', async () => {
    const imports = new ImportStore(database.db);
    const context = await imports.ensureContext('conditional-http-e2e', 'account');
    const [id] = await imports.importPage(context.id, [{ ...entry, id: 'http-e2e' }], new Date());
    if (!id) throw new Error('missing test id');
    await new OutboxStore(database.pool).mark(id, true);
    await database.pool.query("insert into reading_list_items (article_id, added_via) values ($1, 'article')", [id]);
    await database.pool.query("insert into article_summaries (article_id, text, content_revision, completed_at) values ($1, 'Original\\n- Detail', 1, now())", [id]);
    const directory = await mkdtemp(join(tmpdir(), 'feedrafter-importer-e2e-'));
    try {
      const address = await app.listen({ port: 0, host: '127.0.0.1' });
      const python = `import importlib.util, json, pathlib, sys, urllib.request\nspec = importlib.util.spec_from_file_location('importer', sys.argv[1])\nm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)\nclass TestApi(m.Api):\n def __init__(self): pass\n def request(self, path, body=None):\n  data = None if body is None else json.dumps(body).encode()\n  request = urllib.request.Request(sys.argv[2] + path, data=data, headers={'Host':'localhost:3000','Content-Type':'application/json'})\n  with urllib.request.urlopen(request, timeout=10) as response: return json.load(response)\ncounts, details = m.process(TestApi(), pathlib.Path(sys.argv[3]))\nprint(json.dumps([counts,details]))\n`;
      const fixture = join(directory, 'fixture.py');
      await writeFile(fixture, python);
      const { stdout } = await promisify(execFile)('python3', [fixture, process.env.FEEDRAFTER_IMPORTER_PATH!, address, directory]);
      expect(JSON.parse(stdout)[0]).toEqual({ confirmed: 1, missing: 0, failed: 0, waiting: 0 });
      const row = (await database.pool.query('select a.is_read, a.outbox_state, r.archived_at from articles a join reading_list_items r on r.article_id = a.id where a.id = $1', [id])).rows[0];
      expect(row).toEqual({ is_read: false, outbox_state: 'done', archived_at: null });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('retries an acknowledgement deadlocked by a concurrent reimport', async () => {
    const imports = new ImportStore(database.db);
    const context = await imports.ensureContext('outbox-deadlock', 'account');
    const entries = [0, 1].map(i => ({ ...entry, id: `deadlock-${i}` }));
    const imported = await imports.importPage(context.id, entries, new Date());
    const ordered = imported.map((id, i) => ({ id, entry: entries[i]! })).sort((a, b) => a.id.localeCompare(b.id));
    const low = ordered[0]!, high = ordered[1]!;
    const name = `outbox-ack-${randomUUID()}`;
    const ackPool = new pg.Pool({ connectionString: database.pool.options.connectionString, application_name: name, options: '-c deadlock_timeout=100ms -c statement_timeout=10000' });
    const outbox = new OutboxStore(ackPool);
    try {
      await outbox.mark(low.id, true);
      await outbox.mark(high.id, true);
      const freshRssBefore = (await database.pool.query('select * from freshrss_acknowledgements where context_id = $1 order by id', [context.id])).rows;
      let ack: Promise<Awaited<ReturnType<OutboxStore['acknowledge']>>> | undefined;
      await database.db.transaction(async tx => {
        await tx.execute(sql.raw("set local deadlock_timeout = '5s'"));
        await imports.importPageInTransaction(tx, context.id, [high.entry], new Date());
        ack = outbox.acknowledge([low.id, high.id]);
        // Attach a handler immediately: the old implementation rejects during the import.
        void ack.catch(() => {});
        let waiting = false;
        for (let i = 0; i < 100; i++) {
          const result = await database.pool.query("select 1 from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock' and query like 'select id, outbox_state%'", [name]);
          if (result.rowCount) { waiting = true; break; }
          await delay(20);
        }
        expect(waiting).toBe(true);
        await imports.importPageInTransaction(tx, context.id, [low.entry], new Date());
      });
      expect(await ack).toEqual({ confirmed: [low.id, high.id], alreadyConfirmed: [], rejected: [] });
      expect((await database.pool.query('select id, outbox_state from articles where id = any($1::uuid[]) order by id', [[low.id, high.id]])).rows)
        .toEqual([{ id: low.id, outbox_state: 'done' }, { id: high.id, outbox_state: 'done' }]);
      expect(await outbox.acknowledge([low.id, high.id])).toEqual({ confirmed: [], alreadyConfirmed: [low.id, high.id], rejected: [] });
      expect((await database.pool.query('select * from freshrss_acknowledgements where context_id = $1 order by id', [context.id])).rows).toEqual(freshRssBefore);
    } finally { await ackPool.end(); }
  }, 20000);

  it('serializes unmarking and acknowledgement on the same article row', async () => {
    const store = new OutboxStore(database.pool);
    const names = [`outbox-race-first-${randomUUID()}`, `outbox-race-second-${randomUUID()}`];
    const pools = names.map(application_name => new pg.Pool({ connectionString: database.pool.options.connectionString, application_name, options: '-c statement_timeout=10000' }));
    const [firstStore, secondStore] = pools.map(pool => new OutboxStore(pool)) as [OutboxStore, OutboxStore];
    const waitForLock = async (name: string) => {
      for (let i = 0; i < 200; i++) {
        const waiting = await database.pool.query("select 1 from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'", [name]);
        if (waiting.rowCount) return;
        await delay(20);
      }
      throw new Error(`${name} did not wait for a lock`);
    };
    try {
      for (const [id, winner] of [[ids[4]!, 'unselect'], [ids[5]!, 'ack']] as const) {
        await store.mark(id, true);
        const client = await database.pool.connect();
        try {
          await client.query('begin');
          await client.query('select id from articles where id = $1 for update', [id]);
          const first = winner === 'unselect' ? firstStore.mark(id, false) : firstStore.acknowledge([id]);
          void first.catch(() => {});
          await waitForLock(names[0]!);
          const second = winner === 'unselect' ? secondStore.acknowledge([id]) : secondStore.mark(id, false);
          void second.catch(() => {});
          await waitForLock(names[1]!);
          await client.query('commit');
          const [firstResult, secondResult] = await Promise.all([first, second]);
          if (winner === 'unselect') {
            expect(firstResult).toBe('none');
            expect(secondResult).toEqual({ confirmed: [], alreadyConfirmed: [], rejected: [{ id, code: 'NOT_MARKED' }] });
          } else {
            expect(firstResult).toEqual({ confirmed: [id], alreadyConfirmed: [], rejected: [] });
            // Unmarking after pick-up is allowed: the article leaves the outbox state.
            expect(secondResult).toBe('none');
          }
        } finally { await client.query('rollback'); client.release(); }
      }
    } finally { await Promise.all(pools.map(pool => pool.end())); }
  });
});
