import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/adapters/postgres/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { DEFAULT_SIGNAL_WEIGHTS } from '../../src/shared/preferences.js';

const host = { host: 'localhost:3000', origin: 'http://localhost:3000' };
let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let app: Awaited<ReturnType<typeof buildHttpApp>>;
let context: string;
const inject = (method: 'GET' | 'PATCH' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, headers: host, ...(payload === undefined ? {} : { payload: payload as object }) });
type State = { is_read: boolean; read_at: Date | null; opened_at: Date | null; summary_opened_at: Date | null; is_favorite: boolean; favorited_at: Date | null };
const state = async (id: string) => (await db.pool.query<State>('select is_read, read_at, opened_at, summary_opened_at, is_favorite, favorited_at from articles where id=$1', [id])).rows[0]!;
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

describe('opened and summary-opened', () => {
  it('records the first expansion idempotently and 404s for unknown articles', async () => {
    const id = await article();
    for (const [path, column] of [['opened', 'opened_at'], ['summary-opened', 'summary_opened_at']] as const) {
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
    for (const payload of [{}, { weights: {} }, { weights: { target: 0 } }, { weights: { article: -1 } }, { weights: { favorite: -0.5 } }, { weights: { skip: 1 } }, { weights: { mail: '1' } }, { weights: { other: 1 } }, { halfLifeDays: 0 }]) {
      expect((await inject('PATCH', '/api/v1/settings/preferences', payload)).statusCode, JSON.stringify(payload)).toBe(400);
    }
    const epoch = (await db.pool.query('select revision from catalog_epoch')).rows[0].revision;
    const patched = await inject('PATCH', '/api/v1/settings/preferences', { weights: { skip: -2, summaryOpened: 0 } });
    expect(patched.json()).toEqual({ halfLifeDays: 90, weights: { ...DEFAULT_SIGNAL_WEIGHTS, skip: -2, summaryOpened: 0 } });
    expect((await db.pool.query('select revision from catalog_epoch')).rows[0].revision).toBe(epoch + 1);
    expect((await inject('PATCH', '/api/v1/settings/preferences', { halfLifeDays: 30 })).json()).toEqual({ halfLifeDays: 30, weights: { ...DEFAULT_SIGNAL_WEIGHTS, skip: -2, summaryOpened: 0 } });
  });
});
