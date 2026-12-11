import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { runImport } from '../../src/server/modules/feeds/infra/import-jobs.js';
import { ICON_TTL_MS, SourceIcons } from '../../src/server/modules/feeds/infra/source-icon-store.js';
import { ICON_MAX_BYTES } from '../../src/server/modules/feeds/infra/freshrss/icons.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import type { FeedEntry, FeedSource, FeedSubscription } from '../../src/server/modules/feeds/application/feed-source.js';

const API_BASE = 'https://reader.example/api/greader.php';
const host = { host: 'localhost:3000', origin: 'http://localhost:3000' };
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let app: Awaited<ReturnType<typeof buildHttpApp>>;
let context: string;
let clock = new Date('2026-12-01T00:00:00Z');
let responder: (url: string) => Response | Promise<Response> = () => new Response(null, { status: 404 });
const fetched: string[] = [];
const transport: typeof fetch = async input => { fetched.push(String(input)); return responder(String(input)); };
const inject = (method: 'GET' | 'PATCH' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers: host, ...(payload === undefined ? {} : { payload: payload as object }) });

beforeAll(async () => {
  db = await createUsageDatabase();
  await migrateDatabase(db.pool);
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('reader-ux','test') returning id")).rows[0].id;
  app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [], icons: new SourceIcons(db.pool, API_BASE, transport, () => clock) });
}, 60000);
afterAll(async () => { await app?.close(); if (db) await db.dispose(); });

async function source(title: string, iconKey: string | null = null) {
  return (await db.pool.query('insert into sources(context_id,external_feed_id,title,icon_key) values ($1,$2,$3,$4) returning id', [context, randomUUID(), title, iconKey])).rows[0].id as string;
}

describe('favicons', () => {
  const ok = (type = 'image/png', body: BodyInit = png) => () => new Response(body, { headers: { 'content-type': type } });
  const icon = (id: string) => inject('GET', `/api/v1/sources/${id}/icon`);
  const reset = () => { fetched.length = 0; clock = new Date(clock.getTime() + 400 * 86_400_000); };

  it('lists iconUrl on sources and source settings only when an icon is known', async () => {
    const withIcon = await source('With icon', '0a1b2c3d');
    const without = await source('Without icon');
    const sources = (await inject('GET', '/api/v1/sources')).json().items as Array<{ id: string; iconUrl: string | null }>;
    expect(sources.find(x => x.id === withIcon)).toEqual({ id: withIcon, title: 'With icon', iconUrl: `/api/v1/sources/${withIcon}/icon` });
    expect(sources.find(x => x.id === without)).toEqual({ id: without, title: 'Without icon', iconUrl: null });
    const settings = (await inject('GET', '/api/v1/settings/sources')).json().items as Array<{ id: string; iconUrl: string | null }>;
    expect(settings.find(x => x.id === withIcon)?.iconUrl).toBe(`/api/v1/sources/${withIcon}/icon`);
    expect(settings.find(x => x.id === without)?.iconUrl).toBeNull();
    expect((await inject('PUT', `/api/v1/sources/${withIcon}/defaults`, { categoryId: null, tagIds: [] })).json().iconUrl).toBe(`/api/v1/sources/${withIcon}/icon`);
  });

  it('serves a fetched icon with the exact headers from the configured host only, then from the cache', async () => {
    reset(); responder = ok();
    const id = await source('Cached', 'abcdef0123456789');
    const first = await icon(id);
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('image/png');
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(first.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    expect(first.headers['cache-control']).toBe('private, max-age=86400');
    expect(first.rawPayload.equals(png)).toBe(true);
    expect(fetched).toEqual(['https://reader.example/f.php?h=abcdef0123456789']);
    expect((await icon(id)).statusCode).toBe(200);
    clock = new Date(clock.getTime() + ICON_TTL_MS - 60_000);
    expect((await icon(id)).statusCode).toBe(200);
    expect(fetched).toHaveLength(1);
    clock = new Date(clock.getTime() + 120_000);
    responder = ok('image/webp', Buffer.from('webp'));
    const refreshed = await icon(id);
    expect(refreshed.headers['content-type']).toBe('image/webp');
    expect(fetched).toHaveLength(2);
    // Concurrent requests share one fetch.
    reset(); responder = ok();
    await Promise.all([icon(id), icon(id), icon(id)]);
    expect(fetched).toHaveLength(1);
  });

  it.each(['image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'])('serves %s', async type => {
    reset(); responder = ok(type, '<svg/>');
    const response = await icon(await source(`Type ${type}`, '0a1b2c3d'));
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe(type);
  });

  it('answers 404 without contacting anyone when no icon is known, for unknown sources and without FreshRSS', async () => {
    reset();
    expect((await icon(await source('No key'))).statusCode).toBe(404);
    expect((await icon(randomUUID())).statusCode).toBe(404);
    expect((await icon('not-a-uuid')).statusCode).toBe(400);
    expect(fetched).toEqual([]);
    const unconfigured = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
    try { expect((await unconfigured.inject({ url: `/api/v1/sources/${await source('Unconfigured', '0a1b2c3d')}/icon`, headers: host })).statusCode).toBe(404); }
    finally { await unconfigured.close(); }
    expect(fetched).toEqual([]);
  });

  it('rejects types outside the allowlist and oversized bodies, and retries the failure after 15 minutes', async () => {
    for (const bad of [ok('text/html', '<script>1</script>'), ok('application/octet-stream'), ok('image/png', new Uint8Array(ICON_MAX_BYTES + 1)), () => new Response('x', { status: 500 }), () => { throw new Error('offline'); }]) {
      reset(); responder = bad;
      const id = await source('Failing', '0a1b2c3d');
      const response = await icon(id);
      expect(response.statusCode).toBe(404);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['content-type']).toMatch(/json/);
      expect(response.json().error.code).toBe('NOT_FOUND');
      expect((await icon(id)).statusCode).toBe(404);
      expect(fetched).toHaveLength(1);
      clock = new Date(clock.getTime() + 14 * 60_000);
      expect((await icon(id)).statusCode).toBe(404);
      expect(fetched).toHaveLength(1);
      clock = new Date(clock.getTime() + 120_000);
      responder = ok();
      expect((await icon(id)).statusCode).toBe(200);
      expect(fetched).toHaveLength(2);
    }
  });

  it('refetches when the source icon key changes and never requests a key that violates the format', async () => {
    reset(); responder = ok();
    const id = await source('Rekeyed', '0a1b2c3d');
    await icon(id);
    await db.pool.query("update sources set icon_key = 'ffffffff' where id = $1", [id]);
    await icon(id);
    expect(fetched).toEqual(['https://reader.example/f.php?h=0a1b2c3d', 'https://reader.example/f.php?h=ffffffff']);
    await expect(db.pool.query("update sources set icon_key = '../x' where id = $1", [id])).rejects.toThrow();
  });
});

describe('subscription refresh during import', () => {
  const entry = (id: string, feedId: string): FeedEntry => ({ id, title: id, url: null, author: null, publishedAt: null, feedId, feedTitle: 'Old title' });
  async function run(fresh: FeedSource) {
    const runId = (await db.pool.query("insert into processing_runs(context_id, started_at) values ($1, now()) returning id", [context])).rows[0].id as string;
    await runImport(db.pool, runId, fresh, { lastAttempt: true });
    return (await db.pool.query('select status, error_code from processing_runs where id = $1', [runId])).rows[0] as { status: string; error_code: string | null };
  }
  const port = (items: FeedEntry[], listSubscriptions?: FeedSource['listSubscriptions']): FeedSource => ({
    async listUnreadPage() { return { items, continuation: null }; },
    async getReadState(ids) { return new Map(ids.map(id => [id, true])); },
    async markRead() { throw new Error('unexpected'); },
    ...(listSubscriptions ? { listSubscriptions } : {}),
  });
  const sourceRow = async (feedId: string) => (await db.pool.query('select title, icon_key from sources where context_id=$1 and external_feed_id=$2', [context, feedId])).rows[0] as { title: string | null; icon_key: string | null } | undefined;

  it('refreshes icon key and title for known sources only and clears a vanished icon', async () => {
    const subs: FeedSubscription[] = [
      { feedId: 'feed/known', title: 'New title', iconKey: '0a1b2c3d' },
      { feedId: 'feed/unknown', title: 'Never read', iconKey: 'ffffffff' },
    ];
    expect(await run(port([entry('i1', 'feed/known')], async () => subs))).toEqual({ status: 'succeeded', error_code: null });
    expect(await sourceRow('feed/known')).toEqual({ title: 'New title', icon_key: '0a1b2c3d' });
    expect(await sourceRow('feed/unknown')).toBeUndefined();
    expect(await run(port([entry('i2', 'feed/known')], async () => [{ feedId: 'feed/known', title: null, iconKey: null }]))).toMatchObject({ status: 'succeeded' });
    expect(await sourceRow('feed/known')).toEqual({ title: 'Old title', icon_key: null });
  });

  it('never fails the import when the subscription call fails or is unavailable', async () => {
    const before = await sourceRow('feed/known');
    expect(await run(port([entry('i3', 'feed/known')], async () => { throw new Error('FreshRSS request failed'); }))).toMatchObject({ status: 'succeeded' });
    expect(await run(port([entry('i4', 'feed/known')]))).toMatchObject({ status: 'succeeded' });
    expect((await sourceRow('feed/known'))?.icon_key).toBe(before?.icon_key);
  });
});
