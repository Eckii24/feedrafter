import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { DEFAULT_SIGNAL_WEIGHTS } from '../../src/shared/preferences.js';
import { PreferenceAdminStore } from '../../src/server/modules/preferences/infra/preference-admin-store.js';
import { PREFERENCE_ARTICLES, preferenceMeta, preferenceTargets } from '../../src/server/modules/preferences/infra/preference-sql.js';
import { computePreferences, type ArticleState } from '../../src/server/modules/preferences/domain/preferences.js';

const host = { host: 'localhost:3000', origin: 'http://localhost:3000' };
let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let app: Awaited<ReturnType<typeof buildHttpApp>>;
let context: string;
const inject = (method: 'GET' | 'PATCH' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, headers: host, ...(payload === undefined ? {} : { payload: payload as object }) });
type State = { is_read: boolean; read_at: Date | null; opened_at: Date | null; summary_opened_at: Date | null; content_opened_at: Date | null; is_favorite: boolean; favorited_at: Date | null };
const state = async (id: string) => (await db.pool.query<State>('select is_read, read_at, opened_at, summary_opened_at, content_opened_at, is_favorite, favorited_at from articles where id=$1', [id])).rows[0]!;
async function article(extra: { isRead?: boolean } = {}) {
  return (await db.pool.query('insert into articles(context_id,freshrss_id,title,imported_at,is_read) values ($1,$2,$3,now(),$4) returning id', [context, randomUUID(), 'Item', extra.isRead ?? false])).rows[0].id as string;
}

beforeAll(async () => {
  db = await createUsageDatabase();
  await migrateDatabase(db.pool);
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('implicit','test') returning id")).rows[0].id;
  app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
}, 60000);
afterAll(async () => { await app?.close(); if (db) await db.dispose(); });

describe('read and favourite timestamps', () => {
  it('sets read_at on the transition to read, keeps it while read and clears it when unread', async () => {
    const id = await article();
    await inject('PATCH', `/api/v1/articles/${id}`, { isRead: true });
    const first = (await state(id)).read_at;
    expect(first).toBeInstanceOf(Date);
    await inject('PATCH', `/api/v1/articles/${id}`, { isRead: true });
    expect((await state(id)).read_at).toEqual(first);
    await inject('PATCH', `/api/v1/articles/${id}`, { isRead: false });
    expect(await state(id)).toMatchObject({ is_read: false, read_at: null });
  });

  it('handles bulk read state per article and leaves legacy read articles without read_at', async () => {
    const [unread, legacy] = [await article(), await article({ isRead: true })];
    expect((await inject('POST', '/api/v1/articles/read-state', { ids: [unread, legacy], isRead: true })).json()).toEqual({ updated: 1 });
    expect((await state(unread)).read_at).toBeInstanceOf(Date);
    expect((await state(legacy)).read_at).toBeNull();
    expect((await inject('POST', '/api/v1/articles/read-state', { ids: [unread, legacy], isRead: false })).json()).toEqual({ updated: 2 });
    expect([(await state(unread)).read_at, (await state(legacy)).read_at]).toEqual([null, null]);
  });

  it('tracks favorited_at with the favourite flag and enforces the pairing in the schema', async () => {
    const id = await article();
    await inject('PATCH', `/api/v1/articles/${id}`, { isFavorite: true });
    const at = (await state(id)).favorited_at;
    expect(at).toBeInstanceOf(Date);
    await inject('PATCH', `/api/v1/articles/${id}`, { isFavorite: true, isRead: true });
    expect((await state(id)).favorited_at).toEqual(at);
    await inject('PATCH', `/api/v1/articles/${id}`, { isFavorite: false });
    expect(await state(id)).toMatchObject({ is_favorite: false, favorited_at: null });
    await expect(db.pool.query('update articles set is_favorite = true where id = $1', [id])).rejects.toThrow(/article_favorited_at/);
    await expect(db.pool.query('update articles set is_read = false, read_at = now() where id = $1', [id])).rejects.toThrow(/article_read_at/);
  });
});

describe('opened, summary-opened and content-opened', () => {
  it('records the first expansion idempotently and 404s for unknown articles', async () => {
    const id = await article();
    for (const [path, column] of [['opened', 'opened_at'], ['summary-opened', 'summary_opened_at'], ['content-opened', 'content_opened_at']] as const) {
      expect((await inject('POST', `/api/v1/articles/${id}/${path}`, {})).json()).toEqual({ ok: true });
      const first = (await state(id))[column];
      expect(first).toBeInstanceOf(Date);
      expect((await inject('POST', `/api/v1/articles/${id}/${path}`, {})).statusCode).toBe(200);
      expect((await state(id))[column]).toEqual(first);
      expect((await inject('POST', `/api/v1/articles/${randomUUID()}/${path}`, {})).statusCode).toBe(404);
      expect((await inject('POST', `/api/v1/articles/${id}/${path}`, { extra: 1 })).statusCode).toBe(400);
    }
    // Neither marks the article read.
    expect((await state(id)).is_read).toBe(false);
  });
});

describe('article vote', () => {
  it('creates, replaces and removes the vote, validates input and feeds the feedback filter', async () => {
    const id = await article();
    const hasFeedback = async () => (await inject('GET', `/api/v1/articles/${id}`)).json().hasFeedback as boolean;
    expect((await inject('GET', `/api/v1/articles/${id}/feedback`)).json()).toEqual({ targets: [], articleVote: null });
    for (const value of [2, '1', null]) expect((await inject('PUT', `/api/v1/articles/${id}/vote`, { value })).statusCode).toBe(400);
    expect((await inject('PUT', `/api/v1/articles/${id}/vote`, {})).statusCode).toBe(400);
    expect((await inject('PUT', `/api/v1/articles/${randomUUID()}/vote`, { value: 1 })).statusCode).toBe(404);
    const up = await inject('PUT', `/api/v1/articles/${id}/vote`, { value: 1 });
    expect(up.statusCode).toBe(200);
    expect(up.json().articleVote).toMatchObject({ value: 1 });
    expect(await hasFeedback()).toBe(true);
    const listed = async () => ((await inject('GET', '/api/v1/articles?read=all&feedback=true&limit=100')).json() as { items: { id: string }[] }).items.map(item => item.id);
    expect(await listed()).toContain(id);
    expect((await inject('PUT', `/api/v1/articles/${id}/vote`, { value: 0 })).json().articleVote).toMatchObject({ value: 0 });
    // A neutral article vote is no feedback, like neutral target votes.
    expect(await hasFeedback()).toBe(false);
    expect((await inject('PUT', `/api/v1/articles/${id}/vote`, { value: -1 })).json().articleVote).toMatchObject({ value: -1 });
    expect((await inject('DELETE', `/api/v1/articles/${id}/vote`, {})).json().articleVote).toBeNull();
    expect((await db.pool.query('select count(*)::int n from article_votes where article_id=$1', [id])).rows[0].n).toBe(0);
    expect((await inject('DELETE', `/api/v1/articles/${randomUUID()}/vote`, {})).statusCode).toBe(404);
    await db.pool.query('insert into article_votes(article_id, value, voted_at) values ($1, 1, now())', [id]);
    await db.pool.query('delete from articles where id=$1', [id]);
    expect((await db.pool.query('select count(*)::int n from article_votes where article_id=$1', [id])).rows[0].n).toBe(0);
  });
});

describe('signal weight settings', () => {
  it('returns defaults, validates signs and patches single weights', async () => {
    expect((await inject('GET', '/api/v1/settings/preferences')).json()).toEqual({ halfLifeDays: 90, weights: DEFAULT_SIGNAL_WEIGHTS });
    for (const payload of [{}, { weights: {} }, { weights: { target: 0 } }, { weights: { article: -1 } }, { weights: { favorite: -0.5 } }, { weights: { contentOpened: -0.5 } }, { weights: { skip: 1 } }, { weights: { outbox: '1' } }, { weights: { other: 1 } }, { halfLifeDays: 0 }]) {
      expect((await inject('PATCH', '/api/v1/settings/preferences', payload)).statusCode, JSON.stringify(payload)).toBe(400);
    }
    const epoch = (await db.pool.query('select revision from catalog_epoch')).rows[0].revision;
    const patched = await inject('PATCH', '/api/v1/settings/preferences', { weights: { skip: -2, summaryOpened: 0, contentOpened: 0.25 } });
    expect(patched.json()).toEqual({ halfLifeDays: 90, weights: { ...DEFAULT_SIGNAL_WEIGHTS, skip: -2, summaryOpened: 0, contentOpened: 0.25 } });
    expect((await db.pool.query('select revision from catalog_epoch')).rows[0].revision).toBe(epoch + 1);
    expect((await inject('PATCH', '/api/v1/settings/preferences', { halfLifeDays: 30 })).json()).toEqual({ halfLifeDays: 30, weights: { ...DEFAULT_SIGNAL_WEIGHTS, skip: -2, summaryOpened: 0, contentOpened: 0.25 } });
  });
});

describe('preference computation', () => {
  it('matches the reference model for every stage, signal and target kind', async () => {
    const day = 86_400_000;
    const at = (days: number) => new Date(Date.now() - days * day);
    const tags = (await db.pool.query<{ id: string }>("insert into tags(label,key,manual_offset) values ('Ref A','',0),('Ref B','',0),('Ref C','',1.5),('Ref D','',0),('Ref E','',-0.5),('Ref F','',0) returning id")).rows.map(row => row.id);
    const insert = async (values: Record<string, unknown>) => {
      const columns = ['context_id', 'freshrss_id', 'imported_at', ...Object.keys(values)];
      const params = [context, randomUUID(), at(200), ...Object.values(values)];
      return (await db.pool.query(`insert into articles(${columns.join(',')}) values (${columns.map((_, i) => `$${i + 1}`).join(',')}) returning id`, params)).rows[0].id as string;
    };
    const fixtures: { tags: number[]; values: Record<string, unknown>; articleVote?: [number, Date]; tagVotes?: [number, number, Date][]; bookmark?: Date; removedBookmark?: Date }[] = [
      { tags: [0, 1], values: { summary_opened_at: at(3) } },
      { tags: [0], values: { is_favorite: true, favorited_at: at(5), summary_opened_at: at(1) } },
      { tags: [1, 3], values: { content_opened_at: at(2) } },
      { tags: [0], values: { content_opened_at: at(7), summary_opened_at: at(3) } },
      { tags: [0, 2], values: { outbox_state: 'done', outbox_marked_at: at(8) }, bookmark: at(9) },
      { tags: [2], values: { is_read: true, read_at: at(3), opened_at: at(3) }, bookmark: at(4) },
      { tags: [4], values: {}, removedBookmark: at(2) },
      { tags: [1], values: { is_read: true, read_at: at(2) } },
      { tags: [1, 3], values: { is_read: true, read_at: at(4) }, articleVote: [1, at(4)] },
      { tags: [3], values: { is_read: true, read_at: at(6), opened_at: at(6) } },
      { tags: [3, 4], values: { is_read: true } },
      { tags: [4], values: { is_read: true, read_at: at(12) }, tagVotes: [[4, 1, at(11)]] },
      { tags: [2], values: {}, articleVote: [-1, at(20)], tagVotes: [[2, 0, at(19)]] },
      { tags: [], values: {}, tagVotes: [[5, -1, at(40)]] },
      { tags: [5], values: { is_read: true, read_at: at(70) } },
      { tags: [0], values: {} },
    ];
    for (const fixture of fixtures) {
      const id = await insert(fixture.values);
      for (const tag of fixture.tags) await db.pool.query('insert into article_tags values ($1,$2)', [id, tags[tag]]);
      if (fixture.articleVote) await db.pool.query('insert into article_votes values ($1,$2,$3)', [id, ...fixture.articleVote]);
      for (const [tag, value, votedAt] of fixture.tagVotes ?? []) await db.pool.query('insert into tag_votes values ($1,$2,$3,$4)', [id, tags[tag], value, votedAt]);
      if (fixture.bookmark) await db.pool.query("insert into reading_list_items(article_id,added_at,added_via) values ($1,$2,'article')", [id, fixture.bookmark]);
      // A removed bookmark (archived) no longer counts.
      if (fixture.removedBookmark) await db.pool.query("insert into reading_list_items(article_id,added_at,added_via,archived_at) values ($1,$2,'article',$2)", [id, fixture.removedBookmark]);
    }
    const sql = await db.pool.query<{ id: string; preference: number; signals: number; deviation: number | null; as_of: Date }>(`with ${preferenceMeta('clock_timestamp()')}, ${PREFERENCE_ARTICLES}, ${preferenceTargets('tag')} select p.*, (select as_of from pref_meta) as as_of from pref_tag p`);
    const asOf = sql.rows[0]!.as_of;
    // The same inputs, read back for the reference model.
    const pairs = (await db.pool.query(`
      select x.tag_id, bool_or(x.attached) as attached, a.*, tv.value as tv, tv.voted_at as tv_at, av.value as av, av.voted_at as av_at,
        (select r.added_at from reading_list_items r where r.article_id = a.id and r.archived_at is null) as bookmarked_at
      from (select article_id, tag_id, true as attached from article_tags union all select article_id, tag_id, false from tag_votes) x
      join articles a on a.id = x.article_id
      left join tag_votes tv on tv.article_id = a.id and tv.tag_id = x.tag_id
      left join article_votes av on av.article_id = a.id
      group by x.tag_id, a.id, tv.value, tv.voted_at, av.value, av.voted_at`)).rows;
    const entries = pairs.map(row => ({ target: row.tag_id as string, state: {
      attached: row.attached, targetVote: row.tv === null ? null : { value: row.tv, votedAt: row.tv_at }, articleVote: row.av === null ? null : { value: row.av, votedAt: row.av_at },
      summaryOpenedAt: row.summary_opened_at, contentOpenedAt: row.content_opened_at, favoritedAt: row.favorited_at, bookmarkedAt: row.bookmarked_at, outboxAt: row.outbox_marked_at,
      isRead: row.is_read, readAt: row.read_at, openedAt: row.opened_at, importedAt: row.imported_at,
    } satisfies ArticleState }));
    const offsets = new Map((await db.pool.query<{ id: string; manual_offset: number }>('select id, manual_offset from tags where manual_offset <> 0')).rows.map(row => [row.id, row.manual_offset]));
    const settings = await new PreferenceAdminStore(db.pool).settings();
    const expected = computePreferences(entries, offsets, asOf, settings.halfLifeDays, settings.weights);
    for (const row of sql.rows) {
      const reference = expected.get(row.id) ?? { preference: 0, signals: 0, deviation: null };
      expect(row.signals, row.id).toBe(reference.signals);
      if (reference.deviation === null) expect(row.deviation).toBeNull();
      else expect(row.deviation).toBeCloseTo(reference.deviation, 9);
      expect(row.preference).toBeCloseTo(reference.preference, 9);
    }
    // Sanity on the fixture itself: both signs occur; tag F counts its detached vote and a skip.
    const fixed = new Map(sql.rows.map(row => [row.id, row]));
    expect(sql.rows.some(row => row.preference > 0) && sql.rows.some(row => row.preference < 0)).toBe(true);
    expect(fixed.get(tags[5]!)!.signals).toBe(2);
  });
});
