import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { DEFAULT_SIGNAL_WEIGHTS } from '../../src/shared/preferences.js';
import type { PreferenceExplanation } from '../../src/shared/preference-explanation.js';
import { fallbackCategoryId } from '../../src/shared/taxonomy.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
beforeAll(async () => { db = await createUsageDatabase(); await migrateDatabase(db.pool); }, 30000);
afterAll(async () => { if (db) await db.dispose(); });

it('administers preferences, including detached votes, search, sorting, cursors and merged offsets', async () => {
  const app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
  const headers = { host: 'localhost:3000' };
  const get = (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers });
  const patch = (url: string, payload: object) => app.inject({ method: 'PATCH', url: `/api/v1${url}`, headers, payload });
  try {
    expect((await get('/settings/preferences')).json()).toEqual({ halfLifeDays: 90, weights: DEFAULT_SIGNAL_WEIGHTS });
    for (const halfLifeDays of [0, -1, '90', null]) expect((await patch('/settings/preferences', { halfLifeDays })).statusCode).toBe(400);
    const epoch = (await db.pool.query('select revision from catalog_epoch')).rows[0].revision;
    expect((await patch('/settings/preferences', { halfLifeDays: 30 })).json()).toEqual({ halfLifeDays: 30, weights: DEFAULT_SIGNAL_WEIGHTS });
    expect((await get('/settings/preferences')).json()).toEqual({ halfLifeDays: 30, weights: DEFAULT_SIGNAL_WEIGHTS });
    expect((await db.pool.query('select revision from catalog_epoch')).rows[0].revision).toBe(epoch + 1);
    const context = (await db.pool.query("insert into import_contexts(instance,account) values ('admin','account') returning id")).rows[0].id;
    const source = (await db.pool.query("insert into sources(context_id,external_feed_id,title) values ($1,'feed','Admin Feed') returning id", [context])).rows[0].id;
    const article = (await db.pool.query("insert into articles(context_id,freshrss_id,source_id,imported_at) values ($1,'admin',$2,now()) returning id", [context, source])).rows[0].id;
    const tags = (await db.pool.query("insert into tags(label,key) values ('Admin Alpha',''),('Admin Beta',''),('Admin Gamma','') returning id,label")).rows;
    const alpha = tags.find(r => r.label === 'Admin Alpha').id;
    const beta = tags.find(r => r.label === 'Admin Beta').id;
    const gamma = tags.find(r => r.label === 'Admin Gamma').id;
    const votedAt = new Date(Date.now() - 30 * 86_400_000);
    await db.pool.query('insert into tag_votes values ($1,$2,1,$3),($1,$4,-1,$3)', [article, alpha, votedAt, beta]);
    await db.pool.query('insert into source_votes values ($1,$2,1,$3)', [article, source, votedAt]);
    const lock = await db.pool.connect();
    let pending: ReturnType<typeof patch> | undefined;
    try {
      await lock.query('begin');
      await lock.query('select revision from catalog_epoch where id=1 for update');
      pending = patch(`/tags/${alpha}/preference`, { manualOffset: 4.25 });
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i++) {
        waiting = Boolean((await db.pool.query("select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like 'select revision from catalog_epoch%'")).rowCount);
        if (!waiting) await delay(20);
      }
      expect(waiting).toBe(true);
      expect((await db.pool.query('select manual_offset from tags where id=$1', [alpha])).rows[0].manual_offset).toBe(0);
    } finally { await lock.query('rollback'); lock.release(); }
    expect((await pending!).json()).toEqual({ id: alpha, manualOffset: 4.25 });
    expect((await patch(`/sources/${source}/preference`, { manualOffset: -3 })).statusCode).toBe(200);
    expect((await patch(`/tags/${alpha}/preference`, { manualOffset: '1' })).statusCode).toBe(400);
    expect((await patch(`/tags/${randomUUID()}/preference`, { manualOffset: 1 })).statusCode).toBe(404);
    expect((await patch(`/sources/${randomUUID()}/preference`, { manualOffset: 1 })).statusCode).toBe(404);
    const page = (await get('/preferences/tags?query=admin&sort=preference&direction=desc&limit=1')).json();
    expect(page.items[0]).toMatchObject({ id: alpha, manualOffset: 4.25, positive: 1, negative: 0 });
    // alpha (offset + own vote) is the only positive deviation, beta the only negative one, gamma has no evidence.
    expect(page.items[0]).toMatchObject({ preference: 1, signals: 1 });
    const second = (await get(`/preferences/tags?query=admin&sort=preference&direction=desc&limit=1&cursor=${page.nextCursor}`)).json();
    expect(second.asOf).toBe(page.asOf);
    expect(second.items[0]).toMatchObject({ id: gamma, preference: 0, signals: 0 });
    const third = (await get(`/preferences/tags?query=admin&sort=preference&direction=desc&limit=1&cursor=${second.nextCursor}`)).json();
    expect(third.items[0]).toMatchObject({ id: beta, preference: -1, signals: 1 });
    expect(third.nextCursor).toBeNull();
    expect((await get(`/preferences/tags?query=other&sort=preference&direction=desc&cursor=${page.nextCursor}`)).statusCode).toBe(400);
    expect((await get('/preferences/tags?cursor=bad')).statusCode).toBe(400);
    expect((await get('/preferences/tags?limit=101')).statusCode).toBe(400);
    expect((await get('/preferences/tags?query=%00')).statusCode).toBe(400);
    const names = (await get('/preferences/tags?query=admin&sort=name&limit=1')).json();
    const nextName = (await get(`/preferences/tags?query=admin&sort=name&limit=1&cursor=${names.nextCursor}`)).json();
    expect([names.items[0].id, nextName.items[0].id]).toEqual([alpha, beta]);
    const counts = (await get('/preferences/tags?query=admin&sort=negative&direction=desc')).json();
    expect(counts.items[0]).toMatchObject({ id: beta, negative: 1 });
    const feed = (await get('/preferences/sources?query=ADMIN')).json();
    expect(feed.items[0]).toMatchObject({ id: source, manualOffset: -3, positive: 1, negative: 0 });
    // The negative offset outweighs the source's own +1 vote: below the (vote-only) average.
    expect(feed.items[0]).toMatchObject({ preference: -1, signals: 1 });
    const response = await get(`/preferences/tags/${alpha}/explanation`);
    expect(response.statusCode).toBe(200);
    const explanation = response.json<PreferenceExplanation>();
    expect(explanation).toMatchObject({ preference: page.items[0].preference, halfLifeDays: 30, manualOffset: 4.25, baseline: 0, truncated: false });
    expect(explanation.exposure).toBeCloseTo(0.5);
    expect(explanation.signalTotal).toBeCloseTo(DEFAULT_SIGNAL_WEIGHTS.target * 0.5);
    expect(explanation.smoothedRate).toBeCloseTo((explanation.signalTotal + explanation.offsetContribution) / (explanation.exposure + 4.25 + explanation.smoothing));
    expect(explanation.signals).toMatchObject([{ signal: 'target', count: 1, contribution: explanation.signalTotal }]);
    expect(explanation.articles).toMatchObject([{ articleId: article, signal: 'target', value: DEFAULT_SIGNAL_WEIGHTS.target, contribution: explanation.signalTotal }]);
    expect((await get(`/preferences/tags/${gamma}/explanation`)).json()).toMatchObject({ preference: 0, smoothedRate: null, deviation: null, articles: [] });
    expect((await get(`/preferences/sources/${source}/explanation`)).json()).toMatchObject({ preference: feed.items[0].preference });
    expect((await get(`/preferences/categories/${fallbackCategoryId}/explanation`)).statusCode).toBe(404);
    expect((await patch('/settings/preferences', { halfLifeDays: 0.001 })).statusCode).toBe(200);
    // Votes have decayed away: only alpha's offset remains as evidence; beta drops out of the ranking.
    const decayed = (await get('/preferences/tags?query=admin')).json().items as { id: string; preference: number }[];
    expect(decayed.find(item => item.id === alpha)!.preference).toBe(1);
    expect(decayed.find(item => item.id === beta)!.preference).toBe(0);
    expect((await patch('/settings/preferences', { halfLifeDays: Number.MIN_VALUE })).statusCode).toBe(200);
    expect((await get('/preferences/tags?query=admin')).statusCode).toBe(200);
    await patch('/settings/preferences', { halfLifeDays: 45 });
    expect((await get(`/preferences/tags?query=admin&sort=preference&direction=desc&limit=1&cursor=${page.nextCursor}`)).statusCode).toBe(400);
    expect((await patch(`/tags/${beta}/preference`, { manualOffset: 2 })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/v1/tags/merge', headers, payload: { targetId: alpha, sourceIds: [beta] } })).statusCode).toBe(200);
    expect((await get('/preferences/tags?query=admin%20alpha')).json().items[0]).toMatchObject({ id: alpha, manualOffset: 6.25 });
  } finally { await app.close(); }
}, 30000);

it('filters archived tags on the server so pages stay full and cursors stay bound to the filter', async () => {
  const app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
  const get = (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { host: 'localhost:3000' } });
  try {
    await db.pool.query("insert into tags(label,key,archived_at) values ('Hide A','',null),('Hide B','',now()),('Hide C','',null),('Hide D','',now()),('Hide E','',null)");
    const labels = (page: { items: { label: string }[] }) => page.items.map(item => item.label);
    // Default and explicit true keep the full list.
    expect(labels((await get('/preferences/tags?query=hide&limit=100')).json())).toEqual(['Hide A', 'Hide B', 'Hide C', 'Hide D', 'Hide E']);
    expect(labels((await get('/preferences/tags?query=hide&limit=100&includeArchived=true')).json())).toEqual(['Hide A', 'Hide B', 'Hide C', 'Hide D', 'Hide E']);
    // Hidden rows never take a place on a page: two full pages, then the end.
    const first = (await get('/preferences/tags?query=hide&limit=2&includeArchived=false')).json();
    expect(labels(first)).toEqual(['Hide A', 'Hide C']);
    const second = (await get(`/preferences/tags?query=hide&limit=2&includeArchived=false&cursor=${first.nextCursor}`)).json();
    expect(labels(second)).toEqual(['Hide E']);
    expect(second.nextCursor).toBeNull();
    for (const sort of ['preference', 'signals', 'positive', 'negative']) {
      const sorted = (await get(`/preferences/tags?query=hide&limit=100&sort=${sort}&includeArchived=false`)).json();
      expect(sorted.items.every((item: { archivedAt: string | null }) => item.archivedAt === null)).toBe(true);
      expect(sorted.items).toHaveLength(3);
    }
    expect(labels((await get('/preferences/tags?query=hide%20c&includeArchived=false')).json())).toEqual(['Hide C']);
    expect(labels((await get('/preferences/tags?query=hide%20b&includeArchived=false')).json())).toEqual([]);
    // A cursor belongs to the view that created it.
    expect((await get(`/preferences/tags?query=hide&limit=2&cursor=${first.nextCursor}`)).statusCode).toBe(400);
    expect((await get('/preferences/tags?includeArchived=maybe')).statusCode).toBe(400);
    // Sources have no archive state: the flag changes nothing.
    expect((await get('/preferences/sources?includeArchived=false')).statusCode).toBe(200);
  } finally { await app.close(); }
}, 30000);

it('counts the articles of each entry and sorts by articles or votes with working cursors', async () => {
  const app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
  const get = (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { host: 'localhost:3000' } });
  try {
    const context = (await db.pool.query("insert into import_contexts(instance,account) values ('counts','account') returning id")).rows[0].id;
    const [one, two, three] = (await db.pool.query("insert into articles(context_id,freshrss_id,imported_at) values ($1,'c1',now()),($1,'c2',now()),($1,'c3',now()) returning id", [context])).rows.map(row => row.id as string);
    const tags = (await db.pool.query("insert into tags(label,key) values ('Count Few',''),('Count Many',''),('Count None','') returning id,label")).rows;
    const id = (label: string) => tags.find(row => row.label === label)!.id as string;
    await db.pool.query('insert into article_tags(article_id,tag_id) values ($1,$4),($2,$4),($3,$4),($1,$5)', [one, two, three, id('Count Many'), id('Count Few')]);
    await db.pool.query('insert into tag_votes values ($1,$3,1,now()),($2,$3,-1,now()),($1,$4,1,now())', [one, two, id('Count None'), id('Count Few')]);
    const byArticles = (await get('/preferences/tags?query=count&sort=articles&direction=desc')).json();
    expect(byArticles.items.map((item: { label: string; articleCount: number }) => [item.label, item.articleCount])).toEqual([['Count Many', 3], ['Count Few', 1], ['Count None', 0]]);
    const byVotes = (await get('/preferences/tags?query=count&sort=votes&direction=desc')).json();
    expect(byVotes.items.map((item: { label: string }) => item.label)).toEqual(['Count None', 'Count Few', 'Count Many']);
    const first = (await get('/preferences/tags?query=count&sort=articles&direction=desc&limit=1')).json();
    const next = (await get(`/preferences/tags?query=count&sort=articles&direction=desc&limit=1&cursor=${first.nextCursor}`)).json();
    expect([first.items[0].label, next.items[0].label]).toEqual(['Count Many', 'Count Few']);
    expect((await get('/preferences/sources?sort=articles')).statusCode).toBe(200);
    expect((await get('/preferences/categories?sort=votes')).statusCode).toBe(200);
  } finally { await app.close(); }
});
