import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/adapters/postgres/migrate.js';
import { ImportStore } from '../../src/server/adapters/postgres/import-store.js';
import { listReaderArticles } from '../../src/server/adapters/postgres/reader-query.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import type { FreshRssEntry } from '../../src/server/ports/freshrss.js';

const host = { host: 'localhost:3000', origin: 'http://localhost:3000' };
let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let app: Awaited<ReturnType<typeof buildHttpApp>>;
let context: string;
const inject = (method: 'GET' | 'PATCH' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers: host, ...(payload === undefined ? {} : { payload: payload as object }) });

beforeAll(async () => {
  db = await createUsageDatabase();
  await migrateDatabase(db.pool);
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('reader-ux','test') returning id")).rows[0].id;
  app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
}, 60000);
afterAll(async () => { await app?.close(); if (db) await db.dispose(); });

async function source(title: string) {
  return (await db.pool.query('insert into sources(context_id,external_feed_id,title) values ($1,$2,$3) returning id', [context, randomUUID(), title])).rows[0].id as string;
}
async function article(sourceId: string | null, title: string, publishedAt: string, extra: { isRead?: boolean; isFavorite?: boolean } = {}) {
  return (await db.pool.query('insert into articles(context_id,freshrss_id,source_id,title,published_at,imported_at,is_read,is_favorite) values ($1,$2,$3,$4,$5,now(),$6,$7) returning id', [context, randomUUID(), sourceId, title, publishedAt, extra.isRead ?? false, extra.isFavorite ?? false])).rows[0].id as string;
}

describe('favorites', () => {
  it('PATCH sets favorite and read independently, returns the DTO and validates the body', async () => {
    const id = await article(null, 'Patch me', '2026-01-01T00:00:00Z');
    expect((await inject('GET', `/api/v1/articles/${id}`)).json()).toMatchObject({ id, isRead: false, isFavorite: false });
    const fav = await inject('PATCH', `/api/v1/articles/${id}`, { isFavorite: true });
    expect(fav.statusCode).toBe(200);
    expect(fav.json()).toMatchObject({ id, isRead: false, isFavorite: true });
    expect((await inject('PATCH', `/api/v1/articles/${id}`, { isRead: true })).json()).toMatchObject({ isRead: true, isFavorite: true });
    expect((await inject('PATCH', `/api/v1/articles/${id}`, { isRead: false, isFavorite: false })).json()).toMatchObject({ isRead: false, isFavorite: false });
    expect((await db.pool.query('select is_read, is_favorite from articles where id=$1', [id])).rows[0]).toEqual({ is_read: false, is_favorite: false });
    for (const payload of [{}, { isFavorite: 'true' }, { isFavorite: 1 }, { isFavorite: null }, { isRead: true, extra: 1 }, { surprise: true }]) {
      expect((await inject('PATCH', `/api/v1/articles/${id}`, payload)).statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect((await inject('PATCH', `/api/v1/articles/${randomUUID()}`, { isFavorite: true })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/articles/${id}`, headers: { ...host, 'sec-fetch-site': 'cross-site' }, payload: { isFavorite: true } })).statusCode).toBe(403);
  });

  it('lists favorites regardless of read state and keeps cursors tied to the filter', async () => {
    const feed = await source('Fav feed');
    const ids = {
      a: await article(feed, 'a', '2026-02-01T00:00:00Z', { isFavorite: true }),
      b: await article(feed, 'b', '2026-02-02T00:00:00Z', { isFavorite: true, isRead: true }),
      c: await article(feed, 'c', '2026-02-03T00:00:00Z'),
      d: await article(feed, 'd', '2026-02-04T00:00:00Z', { isFavorite: true }),
    };
    const list = async (query: string) => (await inject('GET', `/api/v1/articles?source=${feed}&${query}`)).json() as { items: Array<{ title: string; isFavorite: boolean }>; nextCursor: string | null };
    expect((await list('favorite=true&read=all')).items.map(x => x.title)).toEqual(['d', 'b', 'a']);
    expect((await list('favorite=true&read=all')).items.every(x => x.isFavorite)).toBe(true);
    expect((await list('favorite=true')).items.map(x => x.title)).toEqual(['d', 'a']);
    expect((await list('favorite=true&read=read')).items.map(x => x.title)).toEqual(['b']);
    expect((await list('favorite=false&read=all')).items.map(x => x.title)).toEqual(['d', 'c', 'b', 'a']);
    expect((await list('read=all')).items.find(x => x.title === 'c')).toMatchObject({ isFavorite: false });
    expect((await inject('GET', `/api/v1/articles?source=${feed}&favorite=maybe`)).statusCode).toBe(400);

    const first = await list('favorite=true&read=all&limit=2');
    expect(first.items.map(x => x.title)).toEqual(['d', 'b']);
    const second = await list(`favorite=true&read=all&limit=2&cursor=${first.nextCursor}`);
    expect(second.items.map(x => x.title)).toEqual(['a']);
    expect(second.nextCursor).toBeNull();
    // The cursor fingerprint covers the favorite filter in both directions.
    expect((await inject('GET', `/api/v1/articles?source=${feed}&read=all&limit=2&cursor=${first.nextCursor}`)).statusCode).toBe(400);
    const plain = await list('read=all&limit=2');
    expect((await inject('GET', `/api/v1/articles?source=${feed}&favorite=true&read=all&limit=2&cursor=${plain.nextCursor}`)).statusCode).toBe(400);
    expect((await inject('GET', `/api/v1/articles?source=${feed}&favorite=false&read=all&limit=2&cursor=${plain.nextCursor}`)).statusCode).toBe(200);

    // Same filter on every sort order, paged to the end.
    for (const sort of ['date', 'title'] as const) for (const direction of ['asc', 'desc'] as const) {
      const base = { read: 'all' as const, sort, direction, limit: 1, source: feed, favorite: true };
      const seen: string[] = []; let cursor: string | undefined;
      do { const page = await listReaderArticles(db.db, { ...base, ...(cursor ? { cursor } : {}) }); seen.push(...page.items.map(x => x.id)); cursor = page.nextCursor ?? undefined; } while (cursor);
      expect(new Set(seen), `${sort} ${direction}`).toEqual(new Set([ids.a, ids.b, ids.d]));
      expect(seen).toHaveLength(3);
    }
  });

  it('survives a re-import of the same entry and a bulk read-state change', async () => {
    const store = new ImportStore(db.db);
    const entry: FreshRssEntry = { id: `fav-${randomUUID()}`, title: 'Imported', url: 'https://example.test/x', author: null, publishedAt: new Date('2026-03-01T00:00:00Z'), feedId: 'feed/fav', feedTitle: 'Imported feed' };
    const [id] = await store.importPage(context, [entry], new Date());
    await inject('PATCH', `/api/v1/articles/${id}`, { isFavorite: true });
    await store.importPage(context, [{ ...entry, title: 'Imported again' }], new Date());
    await app.inject({ method: 'POST', url: '/api/v1/articles/read-state', headers: host, payload: { ids: [id], isRead: true } });
    expect((await inject('GET', `/api/v1/articles/${id}`)).json()).toMatchObject({ title: 'Imported again', isRead: true, isFavorite: true });
  });
});

it('filters by saved non-neutral source or tag votes before paginating, not by neutral votes', async () => {
  const feed = await source('Feedback feed');
  const positive = await article(feed, 'positive', '2026-07-04T00:00:00Z');
  const negative = await article(feed, 'negative', '2026-07-02T00:00:00Z');
  const neutral = await article(feed, 'neutral', '2026-07-03T00:00:00Z');
  const none = await article(feed, 'none', '2026-07-01T00:00:00Z');
  const tag = (await db.pool.query("insert into tags(label,key) values ('Reader feedback test','') returning id")).rows[0].id;
  await db.pool.query('insert into source_votes(article_id,source_id,value,voted_at) values ($1,$3,1,now()), ($2,$3,0,now())', [positive, neutral, feed]);
  await db.pool.query('insert into tag_votes(article_id,tag_id,value,voted_at) values ($1,$2,-1,now())', [negative, tag]);
  const path = `/api/v1/articles?source=${feed}&limit=1`;
  const withFeedback = await inject('GET', `${path}&feedback=true`);
  expect(withFeedback.statusCode).toBe(200);
  expect(withFeedback.json().items).toMatchObject([{ id: positive, hasFeedback: true }]);
  const cursor = withFeedback.json().nextCursor as string;
  expect((await inject('GET', `${path}&feedback=true&cursor=${cursor}`)).json().items).toMatchObject([{ id: negative, hasFeedback: true }]);
  expect((await inject('GET', `${path}&feedback=false&cursor=${cursor}`)).statusCode).toBe(400);
  const withoutFeedback = await inject('GET', `/api/v1/articles?source=${feed}&feedback=false`);
  expect(withoutFeedback.json().items).toMatchObject([{ id: neutral, hasFeedback: false }, { id: none, hasFeedback: false }]);
  expect((await inject('GET', `/api/v1/articles/${negative}`)).json()).toMatchObject({ hasFeedback: true });
});

describe('reader defaults', () => {
  const def = { read: 'unread', sort: 'date', scoreId: null, direction: 'desc' };
  const score = async (active = true) => (await db.pool.query("insert into score_definitions(name, description, prompt, active) values ($1, 'd', 'p', $2) returning id", [`Reader ${randomUUID().slice(0, 8)}`, active])).rows[0].id as string;

  it('answers the built-in defaults before anything is stored', async () => {
    expect((await inject('GET', '/api/v1/settings/reader')).json()).toEqual(def);
  });

  it('stores validated defaults and returns the stored value', async () => {
    const id = await score();
    const saved = await inject('PUT', '/api/v1/settings/reader', { read: 'favorites', sort: 'score', scoreId: id, direction: 'asc' });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ read: 'favorites', sort: 'score', scoreId: id, direction: 'asc' });
    expect((await inject('GET', '/api/v1/settings/reader')).json()).toEqual({ read: 'favorites', sort: 'score', scoreId: id, direction: 'asc' });
    expect((await inject('PUT', '/api/v1/settings/reader', { read: 'all', sort: 'title', scoreId: null, direction: 'desc' })).json()).toEqual({ read: 'all', sort: 'title', scoreId: null, direction: 'desc' });
    expect((await db.pool.query('select default_score_id from app_settings')).rows[0].default_score_id).toBeNull();
  });

  it('rejects invalid bodies and unusable scores without changing the stored value', async () => {
    const stored = (await inject('GET', '/api/v1/settings/reader')).json();
    const active = await score();
    const inactive = await score(false);
    const deleted = await score();
    await db.pool.query('update score_definitions set deleted_at = now() where id = $1', [deleted]);
    for (const body of [
      {}, { read: 'all', sort: 'date', scoreId: null }, { read: 'all', sort: 'date', direction: 'desc' },
      { read: 'favourites', sort: 'date', scoreId: null, direction: 'desc' }, { read: 'all', sort: 'size', scoreId: null, direction: 'desc' }, { read: 'all', sort: 'date', scoreId: null, direction: 'up' },
      { read: 'all', sort: 'date', scoreId: null, direction: 'desc', extra: 1 }, { read: 'all', sort: 'date', scoreId: 'not-a-uuid', direction: 'desc' }, { read: 'all', sort: 'date', scoreId: 5, direction: 'desc' },
      { read: 'all', sort: 'score', scoreId: null, direction: 'desc' },
      { read: 'all', sort: 'date', scoreId: active, direction: 'desc' },
      { read: 'all', sort: 'title', scoreId: active, direction: 'desc' },
      { read: 'all', sort: 'score', scoreId: inactive, direction: 'desc' },
      { read: 'all', sort: 'score', scoreId: deleted, direction: 'desc' },
      { read: 'all', sort: 'score', scoreId: randomUUID(), direction: 'desc' },
    ]) expect((await inject('PUT', '/api/v1/settings/reader', body)).statusCode, JSON.stringify(body)).toBe(400);
    expect((await inject('GET', '/api/v1/settings/reader')).json()).toEqual(stored);
    expect((await app.inject({ method: 'PUT', url: '/api/v1/settings/reader', headers: { ...host, 'sec-fetch-site': 'cross-site' }, payload: { ...def } })).statusCode).toBe(403);
  });

  it('falls back to date when the stored score becomes inactive or deleted, and recovers when it is usable again', async () => {
    const id = await score();
    const body = { read: 'read', sort: 'score', scoreId: id, direction: 'asc' };
    await inject('PUT', '/api/v1/settings/reader', body);
    await db.pool.query('update score_definitions set active = false where id = $1', [id]);
    expect((await inject('GET', '/api/v1/settings/reader')).json()).toEqual({ read: 'read', sort: 'date', scoreId: null, direction: 'asc' });
    await db.pool.query('update score_definitions set active = true where id = $1', [id]);
    expect((await inject('GET', '/api/v1/settings/reader')).json()).toEqual(body);
    await db.pool.query('update score_definitions set deleted_at = now() where id = $1', [id]);
    expect((await inject('GET', '/api/v1/settings/reader')).json()).toEqual({ read: 'read', sort: 'date', scoreId: null, direction: 'asc' });
  });
});

describe('preference archivedAt', () => {
  it('reports the archive time for tags and null for sources', async () => {
    const tag = (await db.pool.query("insert into tags(label,key) values ('Archived UX tag','') returning id")).rows[0].id;
    const live = (await db.pool.query("insert into tags(label,key) values ('Live UX tag','') returning id")).rows[0].id;
    await db.pool.query("update tags set archived_at = '2026-05-01T00:00:00Z' where id = $1", [tag]);
    const tags = (await inject('GET', '/api/v1/preferences/tags?query=UX%20tag&limit=100')).json().items as Array<{ id: string; archivedAt: string | null }>;
    expect(tags.find(x => x.id === tag)?.archivedAt).toBe('2026-05-01T00:00:00.000Z');
    expect(tags.find(x => x.id === live)?.archivedAt).toBeNull();
    const feed = await source('UX preference source');
    const sources = (await inject('GET', '/api/v1/preferences/sources?query=UX%20preference&limit=100')).json().items as Array<{ id: string; archivedAt: string | null }>;
    expect(sources.find(x => x.id === feed)).toMatchObject({ archivedAt: null });
  });
});
