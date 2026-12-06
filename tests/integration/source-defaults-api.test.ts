import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/adapters/postgres/migrate.js';
import { CatalogStore } from '../../src/server/adapters/postgres/catalog-store.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { fallbackCategoryId } from '../../src/shared/taxonomy.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let app: Awaited<ReturnType<typeof buildHttpApp>>;
let context: string;
let feed: string;
let catalog: CatalogStore;
const host = { host: 'localhost:3000' };
const inject = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, headers: host, ...(payload === undefined ? {} : { payload: payload as object }) });

beforeAll(async () => {
  db = await createUsageDatabase();
  await migrateDatabase(db.pool);
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('source-defaults-api','test') returning id")).rows[0].id;
  feed = (await db.pool.query("insert into sources(context_id,external_feed_id,title) values ($1,'feed','Reader feed') returning id", [context])).rows[0].id;
  catalog = new CatalogStore(db.db);
  app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
}, 30000);
afterAll(async () => { await app?.close(); if (db) await db.dispose(); });

async function article(isRead = false) {
  return (await db.pool.query("insert into articles(context_id,freshrss_id,title,imported_at,source_id,is_read) values ($1,$2,'Item',now(),$3,$4) returning id", [context, randomUUID(), feed, isRead])).rows[0].id as string;
}

it('lists sources with counts and defaults, then validates and saves defaults', async () => {
  const unread = await article();
  await article(true);
  const category = (await catalog.createCategory(`Api ${randomUUID().slice(0, 8)}`)).id;
  const tag = (await catalog.createTag(`Api tag ${randomUUID().slice(0, 8)}`)).id;

  const initial = await inject('GET', '/api/v1/settings/sources');
  expect(initial.statusCode).toBe(200);
  expect(initial.json().items.find((item: { id: string }) => item.id === feed)).toEqual({ id: feed, title: 'Reader feed', iconUrl: null, articleCount: 2, unreadCount: 1, defaultCategory: null, defaultTags: [], manualOffset: 0 });

  const url = `/api/v1/sources/${feed}/defaults`;
  expect((await inject('PUT', `/api/v1/sources/${randomUUID()}/defaults`, { categoryId: null, tagIds: [] })).statusCode).toBe(404);
  for (const payload of [
    { categoryId: 'bad', tagIds: [] },
    { categoryId: null },
    { categoryId: null, tagIds: [], extra: true },
    { categoryId: null, tagIds: ['bad'] },
    { categoryId: null, tagIds: [tag, tag] },
    { categoryId: null, tagIds: Array.from({ length: 21 }, () => randomUUID()) },
    { categoryId: randomUUID(), tagIds: [] },
    { categoryId: fallbackCategoryId, tagIds: [] },
    { categoryId: fallbackCategoryId.toUpperCase(), tagIds: [] },
    { categoryId: null, tagIds: [randomUUID()] },
  ]) expect((await inject('PUT', url, payload)).statusCode).toBe(400);
  expect((await inject('PUT', `/api/v1/sources/bad/defaults`, { categoryId: null, tagIds: [] })).statusCode).toBe(400);

  const saved = await inject('PUT', url, { categoryId: category, tagIds: [tag] });
  expect(saved.statusCode).toBe(200);
  expect(saved.json()).toMatchObject({ id: feed, defaultCategory: { id: category, archivedAt: null }, defaultTags: [{ id: tag, archivedAt: null }] });
  expect((await db.pool.query('select category_id, assignment_revision from articles where id=$1', [unread])).rows[0]).toEqual({ category_id: fallbackCategoryId, assignment_revision: 0 });

  await catalog.archiveCategory(category, new Date());
  expect((await inject('PUT', url, { categoryId: category, tagIds: [] })).statusCode).toBe(400);
  expect((await inject('PUT', url, { categoryId: null, tagIds: [] })).json()).toMatchObject({ defaultCategory: null, defaultTags: [] });
});

it('bulk read state is local, bounded and reports changed articles', async () => {
  const first = await article();
  const second = await article();
  const url = '/api/v1/articles/read-state';
  for (const payload of [{ ids: [], isRead: true }, { ids: [randomUUID()], isRead: 'yes' }, { ids: ['bad'], isRead: true }, { ids: Array.from({ length: 101 }, () => randomUUID()), isRead: true }, { ids: [first] }, { ids: [first], isRead: true, extra: 1 }]) {
    expect((await inject('POST', url, payload)).statusCode).toBe(400);
  }
  expect((await inject('POST', url, { ids: [first, second], isRead: true })).json()).toEqual({ updated: 2 });
  expect((await inject('POST', url, { ids: [first, second, randomUUID()], isRead: true })).json()).toEqual({ updated: 0 });
  expect((await inject('POST', url, { ids: [first], isRead: false })).json()).toEqual({ updated: 1 });
  expect((await db.pool.query('select count(*)::int as n from freshrss_acknowledgements where article_id = any($1::uuid[])', [[first, second]])).rows[0].n).toBe(0);
  expect((await db.pool.query('select id, is_read from articles where id = any($1::uuid[]) order by id', [[first, second]])).rows.map(row => row.is_read).sort()).toEqual([false, true]);
});

it('documents the new routes in the generated OpenAPI document', async () => {
  const spec = (await inject('GET', '/api/v1/openapi.json')).json();
  expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining(['/api/v1/settings/sources', '/api/v1/sources/{id}/defaults', '/api/v1/articles/read-state']));
});

it('article list items carry their category', async () => {
  const category = (await catalog.createCategory(`Listed ${randomUUID().slice(0, 8)}`)).id;
  const item = await article();
  await catalog.setCategory(item, category);
  const response = await inject('GET', `/api/v1/articles?source=${feed}&read=all&limit=100`);
  expect(response.statusCode).toBe(200);
  const listed = response.json().items.find((row: { id: string }) => row.id === item);
  expect(listed).toMatchObject({ category: { id: category, label: expect.any(String) } });
  const fallback = response.json().items.find((row: { id: string; category: unknown }) => row.id !== item && row.category !== null);
  expect(fallback).toMatchObject({ category: { id: expect.any(String), label: expect.any(String) } });
});
