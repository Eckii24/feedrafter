import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { eventually } from '../helpers/article-processing-fixture.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { recoverInterruptedSummaries, startSummaryWorker, SummaryRequests } from '../../src/server/modules/summaries/infra/summary-jobs.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { UsageAttemptError } from '../../src/server/kernel/ai/usage-service.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';
import { defaultSummaryPrompt } from '../../src/shared/summaries.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let context: string;
const headers = { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json' };
const policy = { kind: 'unverified' as const, model: { provider: 'openai-codex', model: 'gpt-6-luna' }, limits: { contextTokens: 40000, outputTokens: 4096, framingTokens: 1024, maxRequestBytes: 30000 } };

beforeAll(async () => {
  db = await createUsageDatabase();
  await migrateDatabase(db.pool);
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('summary-request','account') returning id")).rows[0].id;
}, 30000);
afterAll(async () => { if (db) await db.dispose(); });

async function article(quality = 'usable', text = 'Stored article text with concrete details.') {
  const id = (await db.pool.query("insert into articles(context_id,freshrss_id,title,imported_at,content_revision) values ($1,$2,'Title',now(),1) returning id", [context, randomUUID()])).rows[0].id as string;
  await db.pool.query("insert into article_contents(article_id,revision,text,quality,captured_at) values ($1,1,$2,$3,now())", [id, text, quality]);
  return id;
}
/** Web requests are recorded; the worker loop, the only executor, runs them. */
async function app(generate: AiPort['generate']) {
  const jobs = startSummaryWorker(db.db, { generate }, () => policy);
  const http = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [], summaries: new SummaryRequests(db.db) });
  return { http, jobs, request: (id: string, body: object = {}) => http.inject({ method: 'POST', url: `/api/v1/articles/${id}/summary`, headers, payload: JSON.stringify(body) }),
    read: async (id: string) => (await http.inject({ url: `/api/v1/articles/${id}/summary`, headers: { host: 'localhost:3000' } })).json() };
}

describe('explicit summary requests', () => {
  it('persists an editable base prompt and uses it for the next explicit request only', async () => {
    const generate = vi.fn<AiPort['generate']>().mockResolvedValue({ kind: 'completed', value: { text: 'Kurze Zusammenfassung.', usage: null } });
    const { http, jobs, request, read } = await app(generate);
    try {
      expect((await http.inject({ url: '/api/v1/settings/summary', headers: { host: 'localhost:3000' } })).json()).toEqual({ prompt: defaultSummaryPrompt, defaultPrompt: defaultSummaryPrompt });
      const saved = await http.inject({ method: 'PUT', url: '/api/v1/settings/summary', headers, payload: JSON.stringify({ prompt: 'Drei Stichpunkte, bitte.' }) });
      expect(saved.statusCode).toBe(200);
      expect((await http.inject({ method: 'PUT', url: '/api/v1/settings/summary', headers, payload: JSON.stringify({ prompt: '   ' }) })).statusCode).toBe(400);
      // Durable readback through a fresh app instance (the equivalent of a reload).
      const reloaded = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
      try { expect((await reloaded.inject({ url: '/api/v1/settings/summary', headers: { host: 'localhost:3000' } })).json().prompt).toBe('Drei Stichpunkte, bitte.'); }
      finally { await reloaded.close(); }
      const id = await article();
      const readArticle = (url: string) => http.inject({ url, headers: { host: 'localhost:3000' } });
      const detail = `/api/v1/articles/${id}`;
      const list = '/api/v1/articles?read=all';
      expect((await readArticle(detail)).json()).toMatchObject({ hasSummary: false });
      expect((await readArticle(list)).json().items).toContainEqual(expect.objectContaining({ id, hasSummary: false }));
      expect(await read(id)).toEqual({ status: 'missing', request: null });
      expect(generate).not.toHaveBeenCalled();
      const response = await request(id);
      expect(response.statusCode).toBe(202);
      expect(response.json()).toMatchObject({ kind: 'started' });
      await eventually(async () => (await read(id)).status === 'current');
      expect(await read(id)).toMatchObject({ status: 'current', text: 'Kurze Zusammenfassung.', contentRevision: 1, model: 'openai-codex/gpt-6-luna', request: { state: 'succeeded', errorCode: null } });
      expect((await readArticle(detail)).json()).toMatchObject({ hasSummary: true });
      const listed = await readArticle(list);
      expect(listed.json().items).toContainEqual(expect.objectContaining({ id, hasSummary: true }));
      expect(listed.body).not.toContain('Kurze Zusammenfassung.');
      const [sent, scope] = generate.mock.calls[0]!;
      expect(sent.system.startsWith('Drei Stichpunkte, bitte.')).toBe(true);
      expect(JSON.parse(sent.user)).toEqual({ title: 'Title', content: 'Stored article text with concrete details.' });
      expect(scope.bucket).toBe('interactive');
      expect((await db.pool.query('select prompt, model from article_summaries where article_id=$1', [id])).rows).toEqual([{ prompt: 'Drei Stichpunkte, bitte.', model: 'openai-codex/gpt-6-luna' }]);
      expect((await db.pool.query("select count(*)::int n from articles where mail_state <> 'not_selected'")).rows[0].n).toBe(0);
      // Content changes mark the saved summary outdated instead of discarding it.
      await db.pool.query('update articles set content_revision=2 where id=$1', [id]);
      expect(await read(id)).toMatchObject({ status: 'outdated', text: 'Kurze Zusammenfassung.' });
      expect((await readArticle(list)).json().items).toContainEqual(expect.objectContaining({ id, hasSummary: true }));
      await jobs.close();
    } finally { await http.close(); }
  }, 60000);

  it('runs one request at a time and refuses missing or unusable content', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const generate = vi.fn<AiPort['generate']>().mockImplementation(async () => { await gate; return { kind: 'completed', value: { text: 'Fertig.', usage: null } }; });
    const { http, jobs, request, read } = await app(generate);
    try {
      const id = await article('uncertain');
      const first = (await request(id)).json();
      const second = (await request(id)).json();
      expect(second).toEqual({ kind: 'already_running', taskId: first.taskId });
      await eventually(async () => generate.mock.calls.length === 1);
      expect((await read(id)).request).toMatchObject({ state: 'running' });
      release();
      await eventually(async () => (await read(id)).status === 'current');
      expect(generate).toHaveBeenCalledOnce();
      expect(generate.mock.calls[0]![0].system).toContain('unvollständig');
      const unusable = await article('unusable');
      expect((await request(unusable)).json()).toEqual({ kind: 'content_missing' });
      expect((await request(randomUUID())).statusCode).toBe(404);
      await jobs.close();
    } finally { await http.close(); }
  }, 60000);

  it('requires an explicit confirmation before repeating a possibly dispatched request, and keeps the old summary', async () => {
    const generate = vi.fn<AiPort['generate']>()
      .mockResolvedValueOnce({ kind: 'completed', value: { text: 'Erste Fassung.', usage: null } })
      .mockRejectedValueOnce(new UsageAttemptError(randomUUID(), 'uncertain'))
      .mockResolvedValueOnce({ kind: 'completed', value: { text: 'Zweite Fassung.', usage: null } });
    const { http, jobs, request, read } = await app(generate);
    try {
      const id = await article();
      await request(id);
      await eventually(async () => (await read(id)).status === 'current');
      await request(id);
      await eventually(async () => (await read(id)).request?.state === 'failed');
      expect(await read(id)).toMatchObject({ status: 'current', text: 'Erste Fassung.', request: { state: 'failed', errorCode: 'dispatch_uncertain' } });
      const refused = await request(id);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ kind: 'confirmation_required' });
      expect(generate).toHaveBeenCalledTimes(2);
      expect((await request(id, { confirmRetry: true })).statusCode).toBe(202);
      await eventually(async () => (await read(id)).text === 'Zweite Fassung.');
      expect(generate).toHaveBeenCalledTimes(3);
      await jobs.close();
    } finally { await http.close(); }
  }, 60000);

  it.each([
    [{ kind: 'paused_auth' as const }, 'auth_required'],
    [new UsageAttemptError('r', 'rate_limited'), 'provider_rate_limited'],
    [{ kind: 'completed' as const, value: { text: '', usage: null } }, 'invalid_summary_output'],
  ])('reports a visible failure without saving a summary (%#)', async (outcome, code) => {
    const generate = vi.fn<AiPort['generate']>();
    if (outcome instanceof Error) generate.mockRejectedValue(outcome); else generate.mockResolvedValue(outcome);
    const { http, jobs, request, read } = await app(generate);
    try {
      const id = await article();
      await request(id);
      await eventually(async () => (await read(id)).request?.state === 'failed');
      expect(await read(id)).toEqual({ status: 'missing', request: expect.objectContaining({ state: 'failed', errorCode: code }) });
      await jobs.close();
    } finally { await http.close(); }
  }, 60000);

  it('keeps a queued request for the worker across restarts and fails only an interrupted running one', async () => {
    const generate = vi.fn<AiPort['generate']>().mockResolvedValue({ kind: 'completed', value: { text: 'Aus der Warteschlange.', usage: null } });
    const id = await article();
    const http = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [], summaries: new SummaryRequests(db.db) });
    try { expect((await http.inject({ method: 'POST', url: `/api/v1/articles/${id}/summary`, headers, payload: '{}' })).statusCode).toBe(202); }
    finally { await http.close(); }
    expect(await recoverInterruptedSummaries(db.db)).toBe(0);
    expect((await db.pool.query("select state from processing_tasks where article_id=$1 and action='summary'", [id])).rows).toEqual([{ state: 'queued' }]);
    expect(generate).not.toHaveBeenCalled();
    const worker = startSummaryWorker(db.db, { generate }, () => policy);
    try {
      await eventually(async () => (await db.pool.query("select state from processing_tasks where article_id=$1 and action='summary'", [id])).rows[0]?.state === 'succeeded');
      expect(generate).toHaveBeenCalledOnce();
    } finally { await worker.close(); }
  }, 30000);

  it('is unavailable without local processing and marks interrupted requests at startup', async () => {
    const http = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
    try {
      const id = await article();
      expect((await http.inject({ method: 'POST', url: `/api/v1/articles/${id}/summary`, headers, payload: '{}' })).statusCode).toBe(503);
      await db.pool.query("insert into processing_tasks(article_id,action,generation,state,execution_token,created_at,updated_at) values ($1,'summary',1,'running',$2,now(),now())", [id, randomUUID()]);
      expect(await recoverInterruptedSummaries(db.db)).toBe(1);
      expect((await db.pool.query("select state,error_code from processing_tasks where article_id=$1 and action='summary'", [id])).rows).toEqual([{ state: 'failed', error_code: 'interrupted' }]);
    } finally { await http.close(); }
  }, 30000);
});
