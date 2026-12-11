import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { decay } from '../../src/server/modules/preferences/domain/preferences.js';
import { fallbackCategoryId } from '../../src/shared/taxonomy.js';

type Target = { type: string; id: string; label: string; detached: boolean; value: number | null; votedAt: string | null; preference: number; signals: number };
const json = { host: 'localhost:3000', 'content-type': 'application/json' };
const day = 86_400_000;
let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let app: Awaited<ReturnType<typeof buildHttpApp>>;
let context: string;
let source: string;
const get = (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: json });
const patch = (url: string, payload: object) => app.inject({ method: 'PATCH', url: `/api/v1${url}`, headers: json, payload });
const post = (url: string, payload: object) => app.inject({ method: 'POST', url: `/api/v1${url}`, headers: json, payload });
const del = (url: string) => app.inject({ method: 'DELETE', url: `/api/v1${url}`, headers: json, payload: {} });
const vote = (article: string, value: number, ...categories: string[]) => post(`/articles/${article}/feedback`, { value, targets: categories.map(id => ({ type: 'category', id })) });
const targets = async (article: string) => ((await get(`/articles/${article}/feedback`)).json().targets as Target[]).filter(t => t.type === 'category');
const category = async (label: string, archived = false) => (await db.pool.query(`insert into categories(label, archived_at) values ($1, ${archived ? 'now()' : 'null'}) returning id`, [label])).rows[0].id as string;
const article = async (categoryId = fallbackCategoryId, sourceId = source) => (await db.pool.query('insert into articles(context_id,freshrss_id,source_id,title,imported_at,category_id) values ($1,$2,$3,$4,now(),$5) returning id', [context, randomUUID(), sourceId, `Article ${randomUUID().slice(0, 8)}`, categoryId])).rows[0].id as string;
const votesAt = (articleId: string, categoryId: string, value: number, age: number) => db.pool.query('insert into category_votes values ($1,$2,$3,$4)', [articleId, categoryId, value, new Date(Date.now() - age * day)]);

beforeAll(async () => {
  db = await createUsageDatabase();
  await migrateDatabase(db.pool);
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('category-votes','test') returning id")).rows[0].id;
  source = (await db.pool.query("insert into sources(context_id,external_feed_id,title) values ($1,'cat-feed','Category Feed') returning id", [context])).rows[0].id;
  app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
}, 60000);
afterAll(async () => { await app?.close(); if (db) await db.dispose(); });

describe('category votes on an article', () => {
  it('lists the current category, votes, replaces and removes; fallback and foreign categories are rejected', async () => {
    const politics = await category('Politik');
    const economy = await category('Wirtschaft');
    const a = await article(politics);
    const plain = await article();
    expect(await targets(a)).toEqual([{ type: 'category', id: politics, label: 'Politik', detached: false, value: null, votedAt: null, preference: 0, signals: 0 }]);
    expect(await targets(plain)).toEqual([]);
    // Source and category share one atomic vote; the response lists both with the new value.
    const both = await post(`/articles/${a}/feedback`, { value: 1, targets: [{ type: 'source', id: source }, { type: 'category', id: politics }] });
    expect(both.statusCode, both.body).toBe(200);
    const listed = (both.json().targets as Target[]);
    expect(listed.map(t => t.type)).toEqual(['category', 'source']);
    expect(listed[0]).toMatchObject({ id: politics, detached: false, value: 1 });
    expect(listed[0]!.votedAt).toEqual(expect.any(String));
    // The only category with evidence is the average: preference 0, one signal.
    expect(listed[0]).toMatchObject({ preference: 0, signals: 1 });
    // Rejected: fallback (also when it is the current category), not current and never voted, unknown, duplicates; nothing is written.
    for (const [article, ids] of [[a, [fallbackCategoryId]], [plain, [fallbackCategoryId]], [a, [economy]], [a, [randomUUID()]], [a, [politics, economy]], [a, [politics, politics]], [plain, [politics]]] as const) expect((await vote(article, 1, ...ids)).statusCode, `${article} ${ids}`).toBe(400);
    expect((await post(`/articles/${a}/feedback`, { value: 1, targets: [{ type: 'category', id: 'nope' }] })).statusCode).toBe(400);
    expect((await post(`/articles/${a}/feedback`, { value: 1, targets: [{ type: 'bogus', id: politics }] })).statusCode).toBe(400);
    expect((await vote(randomUUID(), 1, politics)).statusCode).toBe(404);
    expect((await db.pool.query('select article_id, category_id, value from category_votes')).rows).toEqual([{ article_id: a, category_id: politics, value: 1 }]);
    // Neutral stays valid data and is listed; replacing refreshes voted_at.
    await db.pool.query("update category_votes set voted_at = '2000-01-01'");
    expect((await vote(a, 0, politics)).statusCode).toBe(200);
    expect((await targets(a))[0]).toMatchObject({ value: 0 });
    expect(new Date((await targets(a))[0]!.votedAt!).getUTCFullYear()).toBeGreaterThan(2000);
    // The article moves on: the vote stays listed, detached, votable and removable; the new category is attached.
    expect((await patch(`/articles/${a}/category`, { categoryId: economy })).statusCode).toBe(200);
    expect(await targets(a)).toMatchObject([{ id: politics, detached: true, value: 0 }, { id: economy, detached: false, value: null }]);
    expect((await vote(a, -1, politics)).statusCode).toBe(200);
    expect((await targets(a)).find(t => t.id === politics)).toMatchObject({ detached: true, value: -1 });
    expect((await vote(a, 1, economy, politics)).statusCode).toBe(200);
    // Archiving keeps the vote; back to the fallback leaves only the detached vote(s).
    await db.pool.query('update categories set archived_at = now() where id = $1', [economy]);
    expect((await patch(`/articles/${a}/category`, { categoryId: fallbackCategoryId })).statusCode).toBe(200);
    expect(await targets(a)).toMatchObject([{ id: politics, detached: true, value: 1 }, { id: economy, detached: true, value: 1 }]);
    const removed = await del(`/articles/${a}/feedback/categories/${politics}`);
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await del(`/articles/${a}/feedback/categories/${politics}`)).statusCode).toBe(200);
    expect((await del(`/articles/${a}/feedback/categories/${randomUUID()}`)).statusCode).toBe(200);
    expect((await del(`/articles/${randomUUID()}/feedback/categories/${politics}`)).statusCode).toBe(404);
    expect((await del(`/articles/${a}/feedback/categories/nope`)).statusCode).toBe(400);
    expect(await targets(a)).toMatchObject([{ id: economy, detached: true, value: 1 }]);
    // A removed detached vote cannot be revived.
    expect((await vote(a, 1, politics)).statusCode).toBe(400);
  });

  it('reports each target\'s preference and evidence next to this article\'s vote, for tags and sources too', async () => {
    expect((await patch('/settings/preferences', { halfLifeDays: 30 })).statusCode).toBe(200);
    const topic = await category('Gewicht');
    const tag = (await db.pool.query("insert into tags(label,key,manual_offset) values ('Weight Tag','',0.25) returning id")).rows[0].id as string;
    const own = (await db.pool.query("insert into sources(context_id,external_feed_id,title,manual_offset) values ($1,'weight-feed','Weight Feed',-2) returning id", [context])).rows[0].id as string;
    const mine = await article(topic, own);
    const older = await article(topic);
    const detachedOnly = await article();
    await db.pool.query('insert into article_tags values ($1,$2)', [mine, tag]);
    await votesAt(older, topic, -1, 30);
    await votesAt(detachedOnly, topic, 1, 60);
    expect((await patch(`/categories/${topic}/preference`, { manualOffset: 0.5 })).json()).toEqual({ id: topic, manualOffset: 0.5 });
    const other = await article(fallbackCategoryId, own);
    await db.pool.query('insert into source_votes values ($1,$2,1,$3)', [other, own, new Date(Date.now() - 30 * day)]);
    expect((await vote(mine, 1, topic)).statusCode).toBe(200);
    expect((await post(`/articles/${mine}/feedback`, { value: -1, targets: [{ type: 'tag', id: tag }] })).statusCode).toBe(200);
    const all = (await get(`/articles/${mine}/feedback`)).json().targets as Target[];
    const byType = Object.fromEntries(all.map(t => [t.type, t]));
    // Votes count ×5 and decay (half-life 30 days); offsets count as own +1 votes.
    // category: +1 now, −1 (30d), +1 (60d), offset 0.5 → below the category average (Wirtschaft's +1 from above): the only negative one.
    expect(byType.category).toMatchObject({ id: topic, value: 1, detached: false, preference: -1, signals: 3 });
    // tag: this vote −1 now is the type's whole evidence, but the positive offset lifts it above that average.
    expect(byType.tag).toMatchObject({ id: tag, value: -1, preference: 1, signals: 1 });
    // source: offset −2 against one other article's +1; this article has no source vote (value null) and no signal for it.
    expect(byType.source).toMatchObject({ id: own, value: null, votedAt: null, preference: -1, signals: 1 });
    // The same figures the settings list reports.
    const page = (await get('/preferences/categories?query=gewicht')).json();
    expect(page.items[0]).toMatchObject({ preference: byType.category!.preference, signals: 3 });
    // Detached targets carry them too.
    expect((await patch(`/articles/${mine}/category`, { categoryId: fallbackCategoryId })).statusCode).toBe(200);
    const detached = (await targets(mine))[0]!;
    expect(detached).toMatchObject({ id: topic, detached: true, value: 1, preference: byType.category!.preference, signals: 3 });
  });
});

describe('category preferences administration', () => {
  it('lists categories like tags without the fallback, filters archived ones and pages by cursor', async () => {
    expect((await patch('/settings/preferences', { halfLifeDays: 30 })).statusCode).toBe(200);
    const alpha = await category('Adm Alpha');
    const beta = await category('Adm Beta');
    const gamma = await category('Adm Gamma', true);
    await votesAt(await article(alpha), alpha, 1, 30);
    await votesAt(await article(beta), beta, -1, 0);
    await votesAt(await article(gamma), gamma, 1, 0);
    await votesAt(await article(gamma), gamma, 0, 0);
    const epoch = (await db.pool.query('select revision from catalog_epoch')).rows[0].revision;
    expect((await patch(`/categories/${alpha}/preference`, { manualOffset: 2.5 })).json()).toEqual({ id: alpha, manualOffset: 2.5 });
    expect((await db.pool.query('select revision from catalog_epoch')).rows[0].revision).toBe(epoch + 1);
    for (const body of [{ manualOffset: '1' }, {}, { manualOffset: null }]) expect((await patch(`/categories/${alpha}/preference`, body)).statusCode).toBe(400);
    expect((await patch(`/categories/${randomUUID()}/preference`, { manualOffset: 1 })).statusCode).toBe(404);
    expect((await patch(`/categories/${fallbackCategoryId}/preference`, { manualOffset: 1 })).statusCode).toBe(404);
    expect((await db.pool.query('select manual_offset from categories where id = $1', [fallbackCategoryId])).rows[0].manual_offset).toBe(0);
    await expect(db.pool.query("update categories set manual_offset = 'Infinity' where id = $1", [alpha])).rejects.toThrow();

    const all = (await get('/preferences/categories?query=adm&limit=100')).json();
    expect(all.halfLifeDays).toBe(30);
    expect(all.items.map((i: { label: string }) => i.label)).toEqual(['Adm Alpha', 'Adm Beta', 'Adm Gamma']);
    expect(all.items[0]).toMatchObject({ id: alpha, archivedAt: null, manualOffset: 2.5, positive: 1, negative: 0 });
    expect(all.items[0]).toMatchObject({ preference: 1, signals: 1 });
    expect(all.items[2]).toMatchObject({ id: gamma, positive: 1, negative: 0 });
    expect(all.items[2].archivedAt).toEqual(expect.any(String));
    expect((await get('/preferences/categories?limit=100')).json().items.some((i: { id: string }) => i.id === fallbackCategoryId)).toBe(false);
    expect((await get('/preferences/categories?query=unkat')).json().items).toEqual([]);
    expect((await get('/preferences/categories?query=adm&includeArchived=false')).json().items.map((i: { id: string }) => i.id)).toEqual([alpha, beta]);
    expect((await get('/preferences/categories?query=adm&sort=preference&direction=desc')).json().items.map((i: { id: string }) => i.id)).toEqual([alpha, gamma, beta]);
    const first = (await get('/preferences/categories?query=adm&sort=preference&direction=desc&limit=1')).json();
    const second = (await get(`/preferences/categories?query=adm&sort=preference&direction=desc&limit=1&cursor=${first.nextCursor}`)).json();
    expect([first.items[0].id, second.items[0].id]).toEqual([alpha, gamma]);
    const names = (await get('/preferences/categories?query=adm&limit=2')).json();
    expect((await get(`/preferences/categories?query=adm&limit=2&cursor=${names.nextCursor}`)).json().items.map((i: { id: string }) => i.id)).toEqual([gamma]);
    // A cursor belongs to its kind.
    expect((await get(`/preferences/tags?query=adm&limit=2&cursor=${names.nextCursor}`)).statusCode).toBe(400);
  });

  it('lists a target\'s votes newest first with decayed contributions, for tags, sources and categories', async () => {
    expect((await patch('/settings/preferences', { halfLifeDays: 30 })).statusCode).toBe(200);
    const topic = await category('Stimmen');
    const first = await article(topic); const second = await article(topic); const third = await article(topic);
    await db.pool.query("update articles set title = null where id = $1", [third]);
    await votesAt(first, topic, 1, 30); await votesAt(second, topic, -1, 60); await votesAt(third, topic, 0, 1);
    const result = await get(`/preferences/categories/${topic}/votes`);
    expect(result.statusCode, result.body).toBe(200);
    const body = result.json();
    expect(Object.keys(body).sort()).toEqual(['asOf', 'halfLifeDays', 'items', 'truncated']);
    expect(body).toMatchObject({ halfLifeDays: 30, truncated: false });
    expect(body.items.map((i: { articleId: string }) => i.articleId)).toEqual([third, first, second]);
    expect(body.items[0]).toMatchObject({ articleId: third, title: null, value: 0, contribution: 0 });
    // Own votes count ×5 (default target strength) and decay.
    expect(body.items[1].contribution).toBeCloseTo(2.5, 3);
    expect(body.items[2].contribution).toBeCloseTo(-1.25, 3);
    expect(body.items[1]).toMatchObject({ value: 1, votedAt: expect.any(String), title: expect.any(String) });
    expect(body.items[1].contribution).toBe(5 * decay(new Date(body.asOf), new Date(body.items[1].votedAt), 30));
    // Removal goes through the per-article endpoint and shows up here.
    expect((await del(`/articles/${first}/feedback/categories/${topic}`)).statusCode).toBe(200);
    expect((await get(`/preferences/categories/${topic}/votes`)).json().items.map((i: { articleId: string }) => i.articleId)).toEqual([third, second]);

    const tag = (await db.pool.query("insert into tags(label,key) values ('Votes Tag','') returning id")).rows[0].id as string;
    await db.pool.query('insert into tag_votes values ($1,$2,1,$3)', [second, tag, new Date(Date.now() - 30 * day)]);
    const tagVotes = (await get(`/preferences/tags/${tag}/votes`)).json();
    expect(tagVotes.items).toMatchObject([{ articleId: second, value: 1 }]);
    expect(tagVotes.items[0].contribution).toBeCloseTo(2.5, 3);
    const feed = (await db.pool.query("insert into sources(context_id,external_feed_id,title) values ($1,'votes-feed','Votes Feed') returning id", [context])).rows[0].id as string;
    await db.pool.query('insert into source_votes values ($1,$2,-1,now())', [second, feed]);
    expect((await get(`/preferences/sources/${feed}/votes`)).json().items).toMatchObject([{ articleId: second, value: -1, title: expect.any(String) }]);
    // Unknown targets, the fallback category and bad ids.
    for (const kind of ['tags', 'sources', 'categories']) {
      expect((await get(`/preferences/${kind}/${randomUUID()}/votes`)).statusCode, kind).toBe(404);
      expect((await get(`/preferences/${kind}/nope/votes`)).statusCode, kind).toBe(400);
    }
    expect((await get(`/preferences/categories/${fallbackCategoryId}/votes`)).statusCode).toBe(404);
    expect((await get(`/preferences/categories/${tag}/votes`)).statusCode).toBe(404);
    // An empty target is not an error.
    expect((await get(`/preferences/categories/${await category('Leer')}/votes`)).json()).toMatchObject({ items: [], truncated: false });
  });

  it('caps the vote list at 500 and says so', async () => {
    const crowded = await category('Voll');
    await db.pool.query(`with new_articles as (insert into articles(context_id,freshrss_id,imported_at) select $1, gen_random_uuid()::text, now() from generate_series(1, 501) returning id)
      insert into category_votes select id, $2, 1, now() - (random() * interval '10 days') from new_articles`, [context, crowded]);
    const body = (await get(`/preferences/categories/${crowded}/votes`)).json();
    expect(body.items).toHaveLength(500);
    expect(body.truncated).toBe(true);
    const times = body.items.map((i: { votedAt: string }) => i.votedAt);
    expect(times).toEqual([...times].sort().reverse());
  });
});
