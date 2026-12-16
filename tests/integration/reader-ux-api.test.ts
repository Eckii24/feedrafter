import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { ImportStore } from '../../src/server/modules/feeds/infra/import-store.js';
import { listReaderArticles } from '../../src/server/modules/reader/infra/reader-query.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { fallbackCategoryId } from '../../src/shared/taxonomy.js';
import type { FeedEntry } from '../../src/server/modules/feeds/application/feed-source.js';

const host = { host: 'localhost:3000', origin: 'http://localhost:3000' };
let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let app: Awaited<ReturnType<typeof buildHttpApp>>;
let context: string;
const inject = (method: 'GET' | 'PATCH' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, headers: host, ...(payload === undefined ? {} : { payload: payload as object }) });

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
  return (await db.pool.query('insert into articles(context_id,freshrss_id,source_id,title,published_at,imported_at,is_read,is_favorite,favorited_at) values ($1,$2,$3,$4,$5,now(),$6,$7,case when $7 then now() end) returning id', [context, randomUUID(), sourceId, title, publishedAt, extra.isRead ?? false, extra.isFavorite ?? false])).rows[0].id as string;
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
    const entry: FeedEntry = { id: `fav-${randomUUID()}`, title: 'Imported', url: 'https://example.test/x', author: null, publishedAt: new Date('2026-03-01T00:00:00Z'), feedId: 'feed/fav', feedTitle: 'Imported feed' };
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

it('counts non-neutral category votes, current or detached, as feedback and neutral ones not', async () => {
  const feed = await source('Category feedback feed');
  const topic = (await db.pool.query("insert into categories(label) values ('Reader feedback category') returning id")).rows[0].id;
  const current = await article(feed, 'current', '2026-07-04T00:00:00Z');
  const detached = await article(feed, 'detached', '2026-07-03T00:00:00Z');
  const neutral = await article(feed, 'neutral', '2026-07-02T00:00:00Z');
  const none = await article(feed, 'none', '2026-07-01T00:00:00Z');
  await db.pool.query('update articles set category_id = $1 where id = any($2::uuid[])', [topic, [current, neutral]]);
  await db.pool.query('insert into category_votes(article_id,category_id,value,voted_at) values ($1,$4,1,now()), ($2,$4,-1,now()), ($3,$4,0,now())', [current, detached, neutral, topic]);
  const withFeedback = await inject('GET', `/api/v1/articles?source=${feed}&feedback=true`);
  expect(withFeedback.json().items).toMatchObject([{ id: current, hasFeedback: true }, { id: detached, hasFeedback: true }]);
  expect((await inject('GET', `/api/v1/articles?source=${feed}&feedback=false`)).json().items).toMatchObject([{ id: neutral, hasFeedback: false }, { id: none, hasFeedback: false }]);
  expect((await inject('GET', `/api/v1/articles/${detached}`)).json()).toMatchObject({ hasFeedback: true });
  expect((await inject('GET', `/api/v1/articles/${neutral}`)).json()).toMatchObject({ hasFeedback: false });
});

describe('tag, category and summary filters', () => {
  async function fixture() {
    const feed = await source('Filter feed');
    const other = await source('Other filter feed');
    const ids = {
      a: await article(feed, 'a', '2026-08-01T00:00:00Z', { isFavorite: true }),
      b: await article(feed, 'b', '2026-08-02T00:00:00Z'),
      c: await article(feed, 'c', '2026-08-03T00:00:00Z'),
      d: await article(feed, 'd', '2026-08-04T00:00:00Z'),
      x: await article(other, 'x', '2026-08-05T00:00:00Z'),
    };
    const tag = async (label: string) => (await db.pool.query("insert into tags(label,key) values ($1,'') returning id", [`${label} ${randomUUID().slice(0, 8)}`])).rows[0].id as string;
    const category = async (label: string) => (await db.pool.query('insert into categories(label) values ($1) returning id', [`${label} ${randomUUID().slice(0, 8)}`])).rows[0].id as string;
    const t1 = await tag('One'); const t2 = await tag('Two');
    const c1 = await category('Cat one'); const c2 = await category('Cat two');
    await db.pool.query('insert into article_tags(article_id,tag_id) values ($1,$3),($2,$3),($2,$4),($5,$3)', [ids.a, ids.b, t1, t2, ids.x]);
    await db.pool.query('update articles set category_id = $2 where id = any($1)', [[ids.a, ids.c], c1]);
    await db.pool.query('update articles set category_id = $2 where id = $1', [ids.d, c2]);
    await db.pool.query("insert into article_summaries(article_id,text,content_revision,completed_at) values ($1,'S',1,now()),($2,'S',1,now())", [ids.a, ids.d]);
    const list = async (query: string) => (await inject('GET', `/api/v1/articles?source=${feed}&read=all&${query}`)).json() as { items: Array<{ title: string; hasSummary: boolean; category: { id: string } | null }>; nextCursor: string | null };
    const titles = async (query: string) => (await list(query)).items.map(x => x.title);
    return { feed, ids, t1, t2, c1, c2, list, titles };
  }

  it('filters by tag, category and saved summary, alone and combined', async () => {
    const { t1, t2, c1, c2, list, titles, feed } = await fixture();
    expect(await titles(`tag=${t1}`)).toEqual(['b', 'a']);
    expect(await titles(`tag=${t2}`)).toEqual(['b']);
    expect(await titles(`tag=${randomUUID()}`)).toEqual([]);
    expect(await titles(`category=${c1}`)).toEqual(['c', 'a']);
    expect(await titles(`category=${c2}`)).toEqual(['d']);
    expect(await titles('summary=true')).toEqual(['d', 'a']);
    expect(await titles('summary=false')).toEqual(['c', 'b']);
    expect((await list('summary=true')).items.every(x => x.hasSummary)).toBe(true);
    expect((await list(`category=${c1}`)).items.every(x => x.category?.id === c1)).toBe(true);
    // Filters narrow each other; the tag join never duplicates an article that carries several tags.
    expect(await titles(`tag=${t1}&category=${c1}`)).toEqual(['a']);
    expect(await titles(`tag=${t1}&summary=false`)).toEqual(['b']);
    expect(await titles(`tag=${t1}&category=${c2}`)).toEqual([]);
    expect(await titles(`category=${c1}&summary=true&favorite=true`)).toEqual(['a']);
    expect(await titles(`tag=${t1}&category=${c1}&summary=true&kind=article`)).toEqual(['a']);
    expect(await titles(`tag=${t1}&kind=video`)).toEqual([]);
    // The source filter still applies: the tagged article of the other feed is excluded.
    expect((await inject('GET', `/api/v1/articles?read=all&tag=${t1}`)).json().items).toHaveLength(3);
    expect((await inject('GET', `/api/v1/articles?read=all&source=${feed}&tag=${t1}`)).json().items).toHaveLength(2);
  });

  it('filters by bookmark, minimum score and time window, also for group counts, and binds them to the cursor', async () => {
    const { ids, titles, feed } = await fixture();
    await db.pool.query("insert into reading_list_items(article_id, added_via) values ($1,'article'),($2,'article'),($3,'article')", [ids.a, ids.c, ids.x]);
    await db.pool.query('update reading_list_items set archived_at = now() where article_id = $1', [ids.c]);
    expect(await titles('readingList=true')).toEqual(['a']);
    expect(await titles('readingList=false')).toEqual(['d', 'c', 'b']);
    const { rows: [score] } = await db.pool.query("insert into score_definitions(name, description, prompt) values ($1, 'd', 'p') returning id", [`Min ${randomUUID().slice(0, 8)}`]);
    await db.pool.query("insert into article_scores(article_id, score_id, value, calculated_at, content_revision, assignment_revision) values ($1,$3,80,now(),1,1),($2,$3,40,now(),1,1)", [ids.b, ids.d, score.id]);
    expect(await titles(`minScoreId=${score.id}&minScore=50`)).toEqual(['b']);
    expect(await titles(`minScoreId=${score.id}&minScore=40`)).toEqual(['d', 'b']);
    for (const bad of [`minScoreId=${score.id}`, 'minScore=40', `minScoreId=${score.id}&minScore=101`, 'since=0', 'since=x']) expect((await inject('GET', `/api/v1/articles?${bad}`)).statusCode, bad).toBe(400);
    await db.pool.query("update articles set published_at = now() - interval '2 days' where id = $1", [ids.b]);
    expect(await titles('since=7')).toEqual(['b']);
    expect(await titles('since=7&readingList=true')).toEqual([]);
    const groups = (await inject('GET', `/api/v1/article-groups?by=source&read=all&source=${feed}&readingList=false`)).json();
    expect(groups.items).toEqual([expect.objectContaining({ count: 3 })]);
    const page = (await inject('GET', `/api/v1/articles?read=all&source=${feed}&readingList=false&limit=1`)).json();
    expect((await inject('GET', `/api/v1/articles?read=all&source=${feed}&readingList=true&limit=1&cursor=${page.nextCursor}`)).statusCode).toBe(400);
  });

  it('treats several IDs within one filter as alternatives', async () => {
    const { t1, t2, c1, c2, titles, feed } = await fixture();
    expect(await titles(`tag=${t1},${t2}`)).toEqual(['b', 'a']);
    expect(await titles(`category=${c1},${c2}`)).toEqual(['d', 'c', 'a']);
    expect(await titles(`category=${c2},${c1}&tag=${t1}`)).toEqual(['a']);
    const other = await source('Other OR feed');
    await article(other, 'o', '2026-08-09T00:00:00Z');
    expect((await inject('GET', `/api/v1/articles?read=all&source=${feed},${other}`)).json().items).toHaveLength(5);
    // The order of the IDs does not change the cursor.
    const page = (await inject('GET', `/api/v1/articles?read=all&limit=1&category=${c1},${c2}`)).json();
    expect((await inject('GET', `/api/v1/articles?read=all&limit=1&category=${c2},${c1}&cursor=${page.nextCursor}`)).statusCode).toBe(200);
  });

  it('rejects malformed values', async () => {
    for (const query of ['tag=nope', 'tag=', 'category=nope', 'category=1234', 'summary=maybe', 'summary=1x', `tag=${randomUUID()},`, `source=${randomUUID()},nope`, `category=${Array.from({ length: 51 }, () => randomUUID()).join(',')}`]) {
      expect((await inject('GET', `/api/v1/articles?${query}`)).statusCode, query).toBe(400);
    }
  });

  it('binds cursors to tag, category and summary', async () => {
    const { t1, t2, c1, c2, list, feed } = await fixture();
    const get = async (query: string) => (await inject('GET', `/api/v1/articles?source=${feed}&read=all&limit=1&${query}`)).statusCode;
    for (const [filter, other] of [[`tag=${t1}`, `tag=${t2}`], [`category=${c1}`, `category=${c2}`], ['summary=true', 'summary=false']] as const) {
      const page = await list(`limit=1&${filter}`);
      expect(page.nextCursor, filter).not.toBeNull();
      expect(await get(`${filter}&cursor=${page.nextCursor}`), filter).toBe(200);
      expect(await get(`${other}&cursor=${page.nextCursor}`), `${filter} -> ${other}`).toBe(400);
      expect(await get(`cursor=${page.nextCursor}`), `${filter} -> none`).toBe(400);
      const plain = await list('limit=1');
      expect(await get(`${filter}&cursor=${plain.nextCursor}`), `none -> ${filter}`).toBe(400);
    }
    // Adding a filter to a paged list invalidates its cursor as well.
    const tagged = await list(`limit=1&tag=${t1}`);
    expect(await get(`tag=${t1}&category=${c1}&cursor=${tagged.nextCursor}`)).toBe(400);
    expect(await get(`tag=${t1}&summary=false&cursor=${tagged.nextCursor}`)).toBe(400);
  });

  it('pages a filtered list to the end on every sort order', async () => {
    const { ids, t1, feed } = await fixture();
    for (const sort of ['date', 'title'] as const) for (const direction of ['asc', 'desc'] as const) {
      const seen: string[] = []; let cursor: string | undefined;
      do { const page = await listReaderArticles(db.db, { read: 'all', sort, direction, limit: 1, source: feed, tag: t1, ...(cursor ? { cursor } : {}) }); seen.push(...page.items.map(x => x.id)); cursor = page.nextCursor ?? undefined; } while (cursor);
      expect(seen, `${sort} ${direction}`).toHaveLength(2);
      expect(new Set(seen), `${sort} ${direction}`).toEqual(new Set([ids.a, ids.b]));
    }
  });
});

describe('page count and offset', () => {
  it('counts every match regardless of the page and jumps to a page by offset; a cursor continues from there', async () => {
    const feed = await source('Paged feed');
    const titles = ['p1', 'p2', 'p3', 'p4', 'p5'];
    for (const [index, title] of titles.entries()) await article(feed, title, `2026-04-0${index + 1}T00:00:00Z`);
    await article(feed, 'read one', '2026-04-09T00:00:00Z', { isRead: true });
    type Listed = { items: Array<{ title: string }>; nextCursor: string | null; total: number };
    const list = async (query: string) => (await inject('GET', `/api/v1/articles?source=${feed}&limit=2&${query}`)).json() as Listed;
    const first = await list('');
    expect(first.total).toBe(5);
    expect(first.items.map(x => x.title)).toEqual(['p5', 'p4']);
    // The total ignores the cursor; it counts the whole filtered list.
    const second = await list(`cursor=${first.nextCursor}`);
    expect(second).toMatchObject({ total: 5 });
    expect(second.items.map(x => x.title)).toEqual(['p3', 'p2']);
    expect((await list('read=all')).total).toBe(6);
    // The last page by offset, without a next page.
    const last = await list('offset=4');
    expect(last).toMatchObject({ total: 5, nextCursor: null });
    expect(last.items.map(x => x.title)).toEqual(['p1']);
    // A page reached by offset hands out a cursor for the next one.
    const middle = await list('offset=2');
    expect(middle.items.map(x => x.title)).toEqual(['p3', 'p2']);
    expect((await list(`cursor=${middle.nextCursor}`)).items.map(x => x.title)).toEqual(['p1']);
    // Offset and cursor do not combine; a negative offset is invalid.
    expect((await inject('GET', `/api/v1/articles?source=${feed}&limit=2&offset=2&cursor=${first.nextCursor}`)).statusCode).toBe(400);
    expect((await inject('GET', `/api/v1/articles?source=${feed}&offset=-1`)).statusCode).toBe(400);
  });
});

describe('grouping', () => {
  async function fixture() {
    const alpha = await source(`Alpha ${randomUUID().slice(0, 8)}`);
    const beta = await source(`Beta ${randomUUID().slice(0, 8)}`);
    const ids = {
      a: await article(alpha, 'a', '2026-09-01T00:00:00Z'),
      b: await article(alpha, 'b', '2026-09-02T00:00:00Z'),
      c: await article(beta, 'c', '2026-09-03T00:00:00Z'),
      d: await article(beta, 'd', '2026-09-04T00:00:00Z', { isRead: true }),
    };
    const tag = async (label: string) => (await db.pool.query("insert into tags(label,key) values ($1,'') returning id", [label])).rows[0].id as string;
    const t1 = await tag(`Zeta ${randomUUID().slice(0, 8)}`); const t2 = await tag(`Eta ${randomUUID().slice(0, 8)}`);
    const c1 = (await db.pool.query('insert into categories(label) values ($1) returning id', [`Kat ${randomUUID().slice(0, 8)}`])).rows[0].id as string;
    await db.pool.query('insert into article_tags(article_id,tag_id) values ($1,$3),($2,$3),($2,$4)', [ids.a, ids.b, t1, t2]);
    await db.pool.query('update articles set category_id = $2 where id = any($1)', [[ids.a, ids.c], c1]);
    const score = (await db.pool.query("insert into score_definitions(name,description,prompt,active) values ($1,'','p',true) returning id", [`g-${randomUUID()}`])).rows[0].id as string;
    await db.pool.query('insert into article_scores(article_id,score_id,value,calculated_at,content_revision,assignment_revision) values ($1,$4,90,now(),0,0),($2,$4,70,now(),0,0),($3,$4,39.5,now(),0,0)', [ids.a, ids.b, ids.c, score]);
    const scope = `source=${[alpha, beta].sort().join(',')}&read=all`;
    const groups = async (query: string) => (await inject('GET', `/api/v1/article-groups?${scope}&${query}`)).json() as { items: Array<{ key: string; id: string | null; label: string | null; count: number }>; truncated: boolean };
    const titles = async (group: string) => ((await inject('GET', `/api/v1/articles?${scope}&group=${group}`)).json() as { items: Array<{ title: string }> }).items.map(x => x.title);
    return { alpha, beta, ids, t1, t2, c1, score, scope, groups, titles };
  }

  it('counts every group over the whole filtered result and lists one group with group=<key>', async () => {
    const { alpha, beta, t1, t2, c1, score, groups, titles } = await fixture();
    const bySource = await groups('by=source');
    expect(bySource.items.map(g => [g.key, g.count])).toEqual([[`source:${alpha}`, 2], [`source:${beta}`, 2]]);
    expect(bySource.truncated).toBe(false);
    expect((await groups('by=category')).items.map(g => [g.key, g.count])).toEqual([[`category:${c1}`, 2], [`category:${fallbackCategoryId}`, 2]]);
    // An article with two tags counts in both; articles without tags form the last group. Labels sort alphabetically.
    expect((await groups('by=tag')).items.map(g => [g.key, g.count])).toEqual([[`tag:${t2}`, 1], [`tag:${t1}`, 2], ['tag:none', 2]]);
    // Bands of ten, independent of the colour bounds: 90 → band 9, 70 → band 7, 39.5 → band 3.
    expect((await groups(`by=score&scoreId=${score}`)).items.map(g => [g.key, g.count])).toEqual(
      [...['9', '8', '7', '6', '5', '4', '3', '2', '1', '0', 'none'].map(band => [`score:${score}:${band}`, { '9': 1, '7': 1, '3': 1, none: 1 }[band] ?? 0])]);
    // Calendar days of the article date in the requested time zone, newest first.
    expect((await groups('by=day')).items.map(g => [g.key, g.count])).toEqual([['day:2026-09-04', 1], ['day:2026-09-03', 1], ['day:2026-09-02', 1], ['day:2026-09-01', 1]]);
    expect((await groups('by=day&tz=America/New_York')).items.map(g => g.key)).toEqual(['day:2026-09-03', 'day:2026-09-02', 'day:2026-09-01', 'day:2026-08-31']);
    expect(await titles('day:2026-09-02')).toEqual(['b']);
    expect(await titles('day:2026-09-02&tz=America/New_York')).toEqual(['c']);
    expect((await inject('GET', `/api/v1/article-groups?by=source&read=unread&source=${beta}`)).json().items.map((g: { count: number }) => g.count)).toEqual([1]);
    expect(await titles(`tag:${t1}`)).toEqual(['b', 'a']);
    expect(await titles('tag:none')).toEqual(['d', 'c']);
    expect(await titles(`category:${c1}`)).toEqual(['c', 'a']);
    expect(await titles(`category:${fallbackCategoryId}`)).toEqual(['d', 'b']);
    expect(await titles('category:none')).toEqual([]);
    expect(await titles(`source:${alpha}`)).toEqual(['b', 'a']);
    expect(await titles(`score:${score}:9`)).toEqual(['a']);
    expect(await titles(`score:${score}:3`)).toEqual(['c']);
    expect(await titles(`score:${score}:none`)).toEqual(['d']);
  });

  it('binds cursors to the group and rejects malformed groupings', async () => {
    const { alpha, beta, scope } = await fixture();
    const first = (await inject('GET', `/api/v1/articles?${scope}&group=source:${alpha}&limit=1`)).json() as { nextCursor: string };
    expect(first.nextCursor).toBeTruthy();
    expect((await inject('GET', `/api/v1/articles?${scope}&group=source:${alpha}&limit=1&cursor=${first.nextCursor}`)).json().items.map((x: { title: string }) => x.title)).toEqual(['a']);
    expect((await inject('GET', `/api/v1/articles?${scope}&group=source:${beta}&limit=1&cursor=${first.nextCursor}`)).statusCode).toBe(400);
    for (const query of ['group=source:x', 'group=score:none', `group=score:${alpha}`, `group=score:${alpha}:high`, `group=kind:${alpha}`, 'group=day:2026-02-30', 'group=day:2026-09-01&tz=Mars/Olympus', 'group=day:2026-09-01&tz=a%20b']) {
      expect((await inject('GET', `/api/v1/articles?${scope}&${query}`)).statusCode, query).toBe(400);
    }
    for (const query of ['by=kind', 'by=score', `by=source&scoreId=${randomUUID()}`, `by=score&scoreId=${randomUUID()}`, 'by=day&tz=Mars/Olympus', '']) {
      expect((await inject('GET', `/api/v1/article-groups?${scope}&${query}`)).statusCode, query).toBe(400);
    }
  });
});

describe('score colours', () => {
  it('stores four ascending bounds and rejects anything else; scores keep an invert switch', async () => {
    expect((await inject('GET', '/api/v1/settings/score-colors')).json()).toEqual({ thresholds: [20, 40, 60, 80], colors: ['#fb2c36', '#ff8904', '#ffba00', '#7ccf00', '#00bc7d'] });
    for (const thresholds of [[20, 40, 60], [0, 40, 60, 80], [40, 20, 60, 80], [20, 40, 60, 101], [20, 40, 60, 60]]) {
      expect((await inject('PUT', '/api/v1/settings/score-colors', { thresholds })).statusCode, JSON.stringify(thresholds)).toBe(400);
    }
    expect((await inject('GET', '/api/v1/settings/score-colors')).json()).toEqual({ thresholds: [20, 40, 60, 80], colors: ['#fb2c36', '#ff8904', '#ffba00', '#7ccf00', '#00bc7d'] });
    const created = await inject('POST', '/api/v1/scores', { name: `inv-${randomUUID()}`, description: 'd', prompt: 'p', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false });
    expect(created.json()).toMatchObject({ lowerIsBetter: false, weight: 1, kind: 'model' });
    expect((await inject('PATCH', `/api/v1/scores/${created.json().id}`, { lowerIsBetter: true, weight: 2 })).json()).toMatchObject({ lowerIsBetter: true, weight: 2 });
    // The former name still works (an open tab from before, an agent); lowerIsBetter wins when both are sent.
    expect((await inject('PATCH', `/api/v1/scores/${created.json().id}`, { invertColors: false, autoSummaryMinScore: null })).json()).toMatchObject({ lowerIsBetter: false, autoSummaryMinScore: null });
    expect((await inject('PATCH', `/api/v1/scores/${created.json().id}`, { invertColors: false, lowerIsBetter: true })).json()).toMatchObject({ lowerIsBetter: true });
  });

  it('stores five #rrggbb colours in lower case; without colours the stored ones stay', async () => {
    const colors = ['#112233', '#AABBCC', '#ffba00', '#7ccf00', '#00bc7d'];
    expect((await inject('PUT', '/api/v1/settings/score-colors', { thresholds: [20, 40, 60, 80], colors })).json()).toEqual({ thresholds: [20, 40, 60, 80], colors: ['#112233', '#aabbcc', '#ffba00', '#7ccf00', '#00bc7d'] });
    expect((await inject('PUT', '/api/v1/settings/score-colors', { thresholds: [10, 40, 60, 80] })).json()).toEqual({ thresholds: [10, 40, 60, 80], colors: ['#112233', '#aabbcc', '#ffba00', '#7ccf00', '#00bc7d'] });
    for (const bad of [colors.slice(0, 4), [...colors.slice(0, 4), 'red'], [...colors.slice(0, 4), '#12345'], [...colors.slice(0, 4), '#1234567']]) {
      expect((await inject('PUT', '/api/v1/settings/score-colors', { thresholds: [20, 40, 60, 80], colors: bad })).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await inject('PUT', '/api/v1/settings/score-colors', { thresholds: [20, 40, 60, 80], colors: ['#fb2c36', '#ff8904', '#ffba00', '#7ccf00', '#00bc7d'] })).statusCode).toBe(200);
  });
});

describe('score order', () => {
  const body = (name: string) => ({ name, description: 'd', prompt: 'p', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false });
  const live = async () => ((await inject('GET', '/api/v1/scores')).json().items as { id: string; deletedAt: string | null }[]).filter(item => !item.deletedAt).map(item => item.id);

  it('lists new scores last and stores a complete new order of the scores that are not deleted', async () => {
    const before = await live();
    const a = (await inject('POST', '/api/v1/scores', body(`order-a-${randomUUID()}`))).json().id as string;
    const b = (await inject('POST', '/api/v1/scores', body(`order-b-${randomUUID()}`))).json().id as string;
    expect(await live()).toEqual([...before, a, b]);
    const wanted = [b, ...before, a];
    const saved = await inject('PUT', '/api/v1/scores/order', { ids: wanted });
    expect(saved.statusCode).toBe(200);
    expect((saved.json().items as { id: string; deletedAt: string | null }[]).filter(item => !item.deletedAt).map(item => item.id)).toEqual(wanted);
    expect(await live()).toEqual(wanted);
    // Missing, repeated or unknown IDs are rejected and change nothing.
    for (const ids of [wanted.slice(1), [...wanted, b], [...wanted.slice(1), randomUUID()]]) {
      expect((await inject('PUT', '/api/v1/scores/order', { ids })).statusCode, JSON.stringify(ids)).toBe(400);
    }
    expect(await live()).toEqual(wanted);
    // A deleted score leaves the order; the others keep theirs.
    await inject('DELETE', `/api/v1/scores/${b}`, {});
    expect(await live()).toEqual([...before, a]);
    expect((await inject('PUT', '/api/v1/scores/order', { ids: [a, ...before] })).statusCode).toBe(200);
    expect(await live()).toEqual([a, ...before]);
  });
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

describe('reader views', () => {
  const filters = { read: 'unread', kind: '', sources: [], tags: [], categories: [], summary: '', feedback: '', title: '', sort: 'date', scoreId: '', direction: 'desc' };
  type View = { id: string; name: string; filters: typeof filters };
  const list = async () => (await inject('GET', '/api/v1/reader-views')).json().items as View[];

  it('seeds the former status buttons in order, starting with the default status, with bookmarks as their own list', async () => {
    const views = await list();
    expect(views.map(view => view.name)).toEqual(['Ungelesen', 'Später', 'Alle', 'Gelesen', '★ Favoriten']);
    expect(views.map(view => view.filters.read)).toEqual(['unread', 'unread', 'all', 'read', 'favorites']);
    // The start list sorts by the total (migration 0048).
    const total = (await inject('GET', '/api/v1/scores')).json().items.find((item: { kind: string }) => item.kind === 'composite').id as string;
    expect(views[0]!.filters).toEqual({ ...filters, bookmark: 'without', sort: 'score', scoreId: total });
    expect(views[1]!.filters).toEqual({ ...filters, group: '', groupScoreId: '', bookmark: 'with' });
  });

  it('creates, renames, updates, reorders and deletes views', async () => {
    const tag = randomUUID();
    const created = await inject('POST', '/api/v1/reader-views', { name: '  Tech  ', filters: { ...filters, read: 'all', tags: [tag] } });
    expect(created.statusCode).toBe(201);
    const view = created.json() as View;
    expect(view).toMatchObject({ name: 'Tech', filters: { read: 'all', tags: [tag] } });
    expect((await list()).at(-1)!.id).toBe(view.id);
    expect((await inject('PATCH', `/api/v1/reader-views/${view.id}`, { name: 'Technik' })).json()).toMatchObject({ name: 'Technik', filters: { tags: [tag] } });
    expect((await inject('PATCH', `/api/v1/reader-views/${view.id}`, { filters: { ...filters, kind: 'video' } })).json()).toMatchObject({ name: 'Technik', filters: { kind: 'video', tags: [] } });
    const ids = (await list()).map(item => item.id);
    const reordered = await inject('PUT', '/api/v1/reader-views/order', { ids: [view.id, ...ids.filter(id => id !== view.id)] });
    expect(reordered.statusCode).toBe(200);
    expect(reordered.json().items[0].id).toBe(view.id);
    expect((await inject('PUT', '/api/v1/reader-views/order', { ids: ids.slice(1) })).statusCode).toBe(400);
    expect((await inject('PUT', '/api/v1/reader-views/order', { ids: [...ids.slice(1), ids[1]] })).statusCode).toBe(400);
    expect((await inject('DELETE', `/api/v1/reader-views/${view.id}`, {})).json()).toEqual({ removed: true });
    expect((await inject('DELETE', `/api/v1/reader-views/${view.id}`, {})).statusCode).toBe(404);
    expect((await inject('PATCH', `/api/v1/reader-views/${view.id}`, { name: 'x' })).statusCode).toBe(404);
    expect((await list()).map(item => item.name)).toEqual(['Ungelesen', 'Später', 'Alle', 'Gelesen', '★ Favoriten']);
  });

  it('stores the grouping with the view; views without one stay valid', async () => {
    const scoreId = randomUUID();
    const grouped = await inject('POST', '/api/v1/reader-views', { name: 'Gruppiert', filters: { ...filters, group: 'score', groupScoreId: scoreId } });
    expect(grouped.statusCode).toBe(201);
    expect(grouped.json()).toMatchObject({ filters: { group: 'score', groupScoreId: scoreId } });
    expect((await inject('PATCH', `/api/v1/reader-views/${grouped.json().id}`, { filters: { ...filters, group: 'tag', groupScoreId: '' } })).json()).toMatchObject({ filters: { group: 'tag' } });
    expect((await inject('DELETE', `/api/v1/reader-views/${grouped.json().id}`, {})).statusCode).toBe(200);
  });

  it('rejects invalid views', async () => {
    for (const body of [
      { name: '', filters }, { name: '   ', filters }, { name: 'x'.repeat(61), filters }, { name: 'x' },
      { name: 'x', filters: { ...filters, read: 'later' } }, { name: 'x', filters: { ...filters, tags: ['nope'] } },
      { name: 'x', filters: { ...filters, sort: 'score' } }, { name: 'x', filters: { ...filters, scoreId: randomUUID() } },
      { name: 'x', filters: { read: 'all' } },
      { name: 'x', filters: { ...filters, group: 'kind' } }, { name: 'x', filters: { ...filters, group: 'score' } }, { name: 'x', filters: { ...filters, group: 'tag', groupScoreId: randomUUID() } },
    ]) expect((await inject('POST', '/api/v1/reader-views', body)).statusCode, JSON.stringify(body)).toBe(400);
  });

  it('allows at most 20 views', async () => {
    const before = (await list()).length;
    for (let i = before; i < 20; i++) expect((await inject('POST', '/api/v1/reader-views', { name: `V${i}`, filters })).statusCode).toBe(201);
    expect((await inject('POST', '/api/v1/reader-views', { name: 'Too many', filters })).statusCode).toBe(409);
    await db.pool.query("delete from reader_views where name like 'V%'");
  });
});

describe('recalculation scope', () => {
  it('passes the scope of POST /articles/:id/reclassify on, all by default, and rejects anything else', async () => {
    const scopes: unknown[] = [];
    const scoped = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [], reclassify: async (_id, scope) => { scopes.push(scope); return { kind: 'needs_input' as const }; } });
    try {
      const post = (payload: object) => scoped.inject({ method: 'POST', url: `/api/v1/articles/${randomUUID()}/reclassify`, headers: host, payload });
      for (const body of [{}, { scope: 'category' }, { scope: 'tags' }]) expect((await post(body)).statusCode).toBe(202);
      expect(scopes).toEqual(['all', 'category', 'tags']);
      expect((await post({ scope: 'scores' })).statusCode).toBe(400);
      expect((await post({ scope: 'tags', extra: true })).statusCode).toBe(400);
      expect(scopes).toHaveLength(3);
    } finally { await scoped.close(); }
  });
});

describe('extra browser origins', () => {
  it('accepts each allowed origin with its own Host; Host and Origin must belong to the same one', async () => {
    const tunnel = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'https://reader.example.ts.net:3000', extraOrigins: ['http://localhost:4000'], trustedProxies: [] });
    try {
      const get = (headers: Record<string, string>) => tunnel.inject({ method: 'GET', url: '/api/v1/settings/score-colors', headers });
      const put = (headers: Record<string, string>) => tunnel.inject({ method: 'PUT', url: '/api/v1/settings/score-colors', headers: { 'content-type': 'application/json', ...headers }, payload: { thresholds: [20, 40, 60, 80] } });
      expect((await get({ host: 'reader.example.ts.net:3000' })).statusCode).toBe(200);
      expect((await get({ host: 'localhost:4000' })).statusCode).toBe(200);
      expect((await get({ host: 'LOCALHOST:4000' })).statusCode).toBe(200);
      expect((await put({ host: 'localhost:4000', origin: 'http://localhost:4000' })).statusCode).toBe(200);
      expect((await put({ host: 'reader.example.ts.net:3000', origin: 'https://reader.example.ts.net:3000' })).statusCode).toBe(200);
      // Anything else stays forbidden: other hosts, other ports, and an Origin of the other allowed entry.
      for (const headers of [{ host: 'localhost:3000' }, { host: 'localhost:4001' }, { host: 'evil.test' }]) expect((await get(headers)).statusCode, JSON.stringify(headers)).toBe(403);
      expect((await put({ host: 'localhost:4000', origin: 'https://reader.example.ts.net:3000' })).statusCode).toBe(403);
      expect((await put({ host: 'localhost:4000', origin: 'http://evil.test' })).statusCode).toBe(403);
      expect((await put({ host: 'localhost:4000', origin: 'http://localhost:4000', 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    } finally { await tunnel.close(); }
  });
});
