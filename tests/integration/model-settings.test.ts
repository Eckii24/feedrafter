import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CatalogStore } from '../../src/server/modules/catalog/infra/catalog-store.js';
import { ContentStore } from '../../src/server/modules/content/infra/content-store.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { ScoreStore } from '../../src/server/modules/enrichment/infra/score-store.js';
import { ScoreTaskInputStore } from '../../src/server/modules/enrichment/infra/score-task-input-store.js';
import { registerModelRoutes } from '../../src/server/modules/system/http/models.js';
import { modelRoleNames } from '../../src/shared/settings.js';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { schemaController } from '../../src/server/kernel/http/validation.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
const jev = { provider: 'typesafe', model: 'jev-latest' };
const luna = { provider: 'openai-codex', model: 'gpt-6-luna' };
const json = { 'content-type': 'application/json' };

/** A bare route instance with the production Ajv options and real PostgreSQL; `changed` records the events the page would receive. */
async function routes(processingEnabled?: boolean, runtime?: { workerRefused: boolean; summariesMissing: boolean }): Promise<{ app: FastifyInstance; events: string[] }> {
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } }, schemaController });
  app.setErrorHandler((error, request, reply) => {
    const status = (error as { validation?: unknown }).validation ? 400 : 500;
    void reply.code(status).send({ error: { code: status === 400 ? 'INVALID_REQUEST' : 'INTERNAL_ERROR', message: String((error as Error).message), requestId: request.id } });
  });
  const events: string[] = [];
  registerModelRoutes(app, { catalog: new CatalogStore(db.db), ...(processingEnabled === undefined ? {} : { processingEnabled }), ...(runtime ? { runtime: async () => runtime } : {}), changed: id => events.push(id) });
  await app.ready();
  return { app, events };
}
const patch = (app: FastifyInstance, role: string, payload: unknown) => app.inject({ method: 'PATCH', url: `/api/v1/settings/models/${role}`, headers: json, payload: JSON.stringify(payload) });
const items = async (app: FastifyInstance) => (await app.inject({ url: '/api/v1/settings/models' })).json().items as Record<string, unknown>[];
const item = async (app: FastifyInstance, role: string) => (await items(app)).find(entry => entry.role === role)!;
const epoch = async () => (await db.pool.query<{ revision: number }>('select revision from catalog_epoch where id=1')).rows[0]!.revision;
const stored = async (role: string) => (await db.pool.query('select provider, model, fallback_provider, fallback_model from model_roles where role=$1', [role])).rows[0];
const setRole = (role: string, provider: string | null, model: string | null, fallback: [string, string] | null = null) =>
  db.pool.query('update model_roles set provider=$2, model=$3, fallback_provider=$4, fallback_model=$5 where role=$1', [role, provider, model, fallback?.[0] ?? null, fallback?.[1] ?? null]);

beforeAll(async () => { db = await createUsageDatabase(); await migrateDatabase(db.pool); }, 30000);
afterAll(async () => { await db?.dispose(); }, 30000);
beforeEach(async () => {
  // The deployment's shipped values: the classifier roles, the generator roles, everything else unset.
  await db.pool.query('update model_roles set provider=null, model=null, fallback_provider=null, fallback_model=null');
  for (const role of ['quality', 'category', 'scores']) await setRole(role, jev.provider, jev.model);
  for (const role of ['tags', 'context_reduction']) await setRole(role, luna.provider, luna.model);
});

describe('GET /api/v1/settings/models', () => {
  it('lists every role with its stored value, what runs it and the pairs the runtime serves', async () => {
    const { app } = await routes();
    try {
      const response = await app.inject({ url: '/api/v1/settings/models' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      const list = response.json().items as Record<string, unknown>[];
      expect(list.map(entry => entry.role)).toEqual([...modelRoleNames]);
      const jevOption = { ...jev, label: expect.stringContaining('jev-latest') };
      const lunaOption = { ...luna, label: expect.stringContaining('gpt-6-luna') };
      const base = { fallbackProvider: null, fallbackModel: null, restartRequired: false };
      expect(list.find(entry => entry.role === 'quality')).toEqual({ ...base, role: 'quality', kind: 'classifier', provider: 'typesafe', model: 'jev-latest', used: true, editable: false, nullable: false, supported: true, defaultValue: jev, options: [jevOption] });
      expect(list.find(entry => entry.role === 'tags')).toEqual({ ...base, role: 'tags', kind: 'generator', provider: 'openai-codex', model: 'gpt-6-luna', used: true, editable: false, nullable: false, supported: true, defaultValue: luna, options: [lunaOption] });
      // Summaries are optional: unset (the default) and the generator pair both enable them.
      expect(list.find(entry => entry.role === 'summary')).toEqual({ ...base, role: 'summary', kind: 'generator', provider: null, model: null, used: true, editable: true, nullable: true, supported: true, defaultValue: { provider: null, model: null }, options: [lunaOption] });
      for (const role of ['extraction_agent', 'chat', 'transcription']) {
        expect(list.find(entry => entry.role === role)).toEqual({ ...base, role, kind: null, provider: null, model: null, used: false, editable: false, nullable: true, supported: true, defaultValue: null, options: [] });
      }
      expect(list.filter(entry => entry.used).map(entry => entry.role)).toEqual(['quality', 'category', 'tags', 'scores', 'context_reduction', 'summary', 'formatting']);
    } finally { await app.close(); }
  });

  it('reports a stored value the runtime does not serve, with the stored fallback unchanged', async () => {
    await setRole('scores', 'fake', 'other', ['fake', 'backup']);
    await setRole('tags', null, null);
    const { app } = await routes();
    try {
      expect(await item(app, 'scores')).toMatchObject({ provider: 'fake', model: 'other', fallbackProvider: 'fake', fallbackModel: 'backup', supported: false, options: [expect.objectContaining(jev)] });
      expect(await item(app, 'tags')).toMatchObject({ provider: null, model: null, supported: false });
    } finally { await app.close(); }
  });

  it('says a restart is needed once the stored values are served but the running processes started without them', async () => {
    const refused = { workerRefused: true, summariesMissing: false };
    const missing = { workerRefused: false, summariesMissing: true };
    const flagged = async (app: FastifyInstance) => (await items(app)).filter(entry => entry.restartRequired).map(entry => entry.role);
    // Healthy processes: nothing to restart.
    let { app } = await routes(undefined, { workerRefused: false, summariesMissing: false });
    try { expect(await flagged(app)).toEqual([]); } finally { await app.close(); }
    // The worker refused at startup and the values have since been repaired: it needs a restart to pick them up.
    ({ app } = await routes(undefined, refused));
    try { expect(await flagged(app)).toEqual(['quality', 'category', 'tags', 'scores', 'context_reduction']); } finally { await app.close(); }
    // While one processing role is still wrong a restart would refuse again, so the page asks for the repair first.
    await setRole('scores', 'fake', 'other');
    ({ app } = await routes(undefined, refused));
    try { expect(await flagged(app)).toEqual([]); expect(await item(app, 'scores')).toMatchObject({ supported: false }); } finally { await app.close(); }
    await setRole('scores', jev.provider, jev.model);
    // Summaries were off at attach time but the stored value would enable them now.
    ({ app } = await routes(undefined, missing));
    try {
      expect(await flagged(app)).toEqual(['summary']);
      // A save that keeps the value served still reports the pending restart.
      expect((await patch(app, 'summary', luna)).json()).toMatchObject({ restartRequired: true });
    } finally { await app.close(); }
    // A summary value that would still disable summaries needs no restart; it needs a repair.
    await setRole('summary', 'openai', 'other');
    ({ app } = await routes(undefined, missing));
    try { expect(await flagged(app)).toEqual([]); } finally { await app.close(); }
    // No local processing: nothing is used, so nothing restarts.
    ({ app } = await routes(false, { workerRefused: true, summariesMissing: true }));
    try { expect(await flagged(app)).toEqual([]); } finally { await app.close(); }
  });

  it('shows no role as used when the deployment runs no local processing', async () => {
    const { app } = await routes(false);
    try {
      const list = await items(app);
      expect(list.every(entry => entry.used === false && entry.editable === false && (entry.options as unknown[]).length === 0 && entry.supported === true)).toBe(true);
      expect((await patch(app, 'summary', { provider: null, model: null })).statusCode).toBe(400);
    } finally { await app.close(); }
  });
});

describe('PATCH /api/v1/settings/models/:role', () => {
  it('rejects everything the runtime cannot serve and changes neither the row nor the epoch', async () => {
    const { app, events } = await routes();
    try {
      const before = await epoch();
      const rows = (await db.pool.query('select * from model_roles order by role')).rows;
      const cases: [string, unknown][] = [
        // Unused roles, whatever the value.
        ['chat', luna], ['chat', { provider: null, model: null }], ['transcription', jev], ['extraction_agent', luna],
        // A pair the runtime does not serve: another model, another provider, the other kind's model.
        ['quality', { provider: 'fake', model: 'x' }], ['scores', { provider: 'typesafe', model: 'jev-other' }], ['tags', { provider: 'openai-codex', model: 'gpt-6-sol' }],
        ['quality', luna], ['tags', jev], ['summary', jev], ['summary', { provider: 'openai', model: 'gpt-6-luna' }],
        // Roles that cannot be unset: the worker would refuse to start.
        ['quality', { provider: null, model: null }], ['tags', { provider: null, model: null }], ['context_reduction', { provider: null, model: null }],
        // Half a pair, empty names, wrong types, extra or missing fields, no body.
        ['summary', { provider: 'openai-codex', model: null }], ['summary', { provider: null, model: 'gpt-6-luna' }], ['summary', { provider: '', model: '' }],
        ['summary', { provider: 5, model: 6 }], ['summary', { provider: true, model: false }], ['summary', { provider: ['openai-codex'], model: ['gpt-6-luna'] }],
        ['summary', { ...luna, fallbackProvider: 'x', fallbackModel: 'y' }], ['summary', { ...luna, extra: 1 }], ['summary', { provider: 'openai-codex' }], ['summary', {}], ['summary', null], ['summary', [luna]],
        // Not a role.
        ['nonsense', luna], ['SUMMARY', luna],
      ];
      for (const [role, payload] of cases) {
        const response = await patch(app, role, payload);
        expect(response.statusCode, `${role} ${JSON.stringify(payload)}`).toBe(400);
        expect(response.json().error.code).toBe('INVALID_REQUEST');
      }
      expect((await db.pool.query('select * from model_roles order by role')).rows).toEqual(rows);
      expect(await epoch()).toBe(before);
      expect(events).toEqual([]);
    } finally { await app.close(); }
  });

  it('gives a reason that names what is wrong', async () => {
    const { app } = await routes();
    try {
      expect((await patch(app, 'chat', luna)).json().error.message).toMatch(/not used/);
      expect((await patch(app, 'quality', { provider: 'fake', model: 'x' })).json().error.message).toMatch(/not offered/);
      expect((await patch(app, 'quality', { provider: null, model: null })).json().error.message).toMatch(/cannot be unset/);
    } finally { await app.close(); }
  });

  it('saves the summary role, advances the epoch only on a real change and announces it once', async () => {
    const { app, events } = await routes();
    try {
      const start = await epoch();
      // Unset is already the stored value: accepted, nothing changes.
      const same = await patch(app, 'summary', { provider: null, model: null });
      expect(same.statusCode).toBe(200);
      expect(same.json()).toMatchObject({ role: 'summary', provider: null, model: null, supported: true, restartRequired: false });
      expect(await epoch()).toBe(start);
      expect(events).toEqual([]);

      const pinned = await patch(app, 'summary', luna);
      expect(pinned.statusCode).toBe(200);
      expect(pinned.json()).toMatchObject({ role: 'summary', ...luna, supported: true, restartRequired: false });
      expect(await stored('summary')).toMatchObject({ provider: 'openai-codex', model: 'gpt-6-luna' });
      expect(await epoch()).toBe(start + 1);
      expect(events).toEqual(['models']);

      expect((await patch(app, 'summary', luna)).statusCode).toBe(200);
      expect(await epoch()).toBe(start + 1);
      expect(events).toEqual(['models']);

      const unset = await patch(app, 'summary', { provider: null, model: null });
      expect(unset.statusCode).toBe(200);
      expect(await stored('summary')).toMatchObject({ provider: null, model: null });
      expect(await epoch()).toBe(start + 2);
      expect((await item(app, 'summary'))).toMatchObject({ provider: null, model: null });
    } finally { await app.close(); }
  });

  it('accepts the pair a processing role already holds without touching the epoch', async () => {
    const { app } = await routes();
    try {
      const start = await epoch();
      for (const [role, pair] of [['quality', jev], ['category', jev], ['scores', jev], ['tags', luna], ['context_reduction', luna]] as const) {
        const response = await patch(app, role, pair);
        expect(response.statusCode, role).toBe(200);
        expect(response.json()).toMatchObject({ role, ...pair, supported: true, restartRequired: false });
      }
      expect(await epoch()).toBe(start);
    } finally { await app.close(); }
  });

  it('repairs a stored value the runtime does not serve and says a restart is needed', async () => {
    await setRole('scores', 'fake', 'other', ['fake', 'backup']);
    await setRole('summary', 'openai', 'other');
    const { app, events } = await routes();
    try {
      const start = await epoch();
      const repaired = await patch(app, 'scores', jev);
      expect(repaired.statusCode).toBe(200);
      // The fallback is not editable here and stays as stored.
      expect(repaired.json()).toMatchObject({ role: 'scores', ...jev, supported: true, restartRequired: true, fallbackProvider: 'fake', fallbackModel: 'backup' });
      expect(await stored('scores')).toEqual({ provider: 'typesafe', model: 'jev-latest', fallback_provider: 'fake', fallback_model: 'backup' });
      const summary = await patch(app, 'summary', { provider: null, model: null });
      expect(summary.json()).toMatchObject({ provider: null, model: null, supported: true, restartRequired: true });
      expect(await epoch()).toBe(start + 2);
      expect(events).toEqual(['models', 'models']);
      // Once the stored value is served, a later save needs no restart.
      expect((await patch(app, 'summary', luna)).json().restartRequired).toBe(false);
    } finally { await app.close(); }
  });

  it('refuses to unset a role that still has a fallback, which would orphan it', async () => {
    await setRole('summary', luna.provider, luna.model, ['fake', 'backup']);
    const { app } = await routes();
    try {
      const start = await epoch();
      const response = await patch(app, 'summary', { provider: null, model: null });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.message).toMatch(/fallback requires a primary/);
      expect(await stored('summary')).toMatchObject({ provider: 'openai-codex', model: 'gpt-6-luna', fallback_provider: 'fake', fallback_model: 'backup' });
      expect(await epoch()).toBe(start);
    } finally { await app.close(); }
  });

  it('creates the row when it is missing', async () => {
    await db.pool.query("delete from model_roles where role='summary'");
    const { app } = await routes();
    try {
      expect(await item(app, 'summary')).toMatchObject({ provider: null, model: null, supported: true });
      const start = await epoch();
      expect((await patch(app, 'summary', luna)).statusCode).toBe(200);
      expect(await stored('summary')).toMatchObject({ provider: 'openai-codex', model: 'gpt-6-luna' });
      expect(await epoch()).toBe(start + 1);
    } finally { await app.close(); await db.pool.query("insert into model_roles(role) values ('summary') on conflict do nothing"); }
  });
});

describe('role changes and in-flight tasks', () => {
  const score = '10000000-0000-4000-8000-000000000001';
  const category = '00000000-0000-4000-8000-000000000002';
  const capability = (model: { provider: string; model: string }) => ({ model, limits: { contextTokens: 10000, outputTokens: 100, framingTokens: 1 }, countTokens: () => 1 });
  const models = { classifier: capability(jev), generator: capability(luna) };
  const signal = new AbortController().signal;
  let article: string, task: string, token: string, inputs: ScoreTaskInputStore;

  beforeAll(async () => {
    inputs = new ScoreTaskInputStore(db.pool);
    const context = (await db.pool.query("insert into import_contexts(instance,account) values ('model-settings','test') returning id")).rows[0].id;
    const source = (await db.pool.query("insert into sources(context_id,external_feed_id,manual_offset) values ($1,'feed',2) returning id", [context])).rows[0].id;
    article = (await db.pool.query("insert into articles(context_id,freshrss_id,source_id,category_id,title,imported_at) values ($1,'one',$2,$3,'Title',now()) returning id", [context, source, category])).rows[0].id;
    await db.pool.query("update score_definitions set prompt='global', include_title=true, include_content=true where id=$1", [score]);
    await new ContentStore(db.db).saveSuccessful(article, { text: 'Body', quality: 'usable', capturedAt: new Date() });
    token = randomUUID();
    task = (await db.pool.query("insert into processing_tasks(article_id,action,score_target_id,generation,state,execution_token,created_at,updated_at) values ($1,'scores',$2,3,'running',$3,now(),now()) returning id", [article, score, token])).rows[0].id;
  });

  // Publishing settles the task, so every capture starts from a running task again.
  const reopen = () => db.pool.query("update processing_tasks set state='running' where id=$1", [task]);
  const load = async () => { await reopen(); return inputs.loadResult(task, token, models, signal); };
  const candidate = async () => {
    const loaded = await load();
    if (loaded.kind !== 'loaded') throw new Error(`score input: ${loaded.kind}`);
    const { owner } = loaded.input;
    return { value: 50, inputSnapshot: { version: 1 as const, mode: 'classifier' as const, titleIncluded: true, contentIncluded: true }, basis: { ...owner, articleId: article, scoreId: score, generation: loaded.input.generation, contentRevision: loaded.input.article.contentRevision, condensed: false as const, limited: false as const }, coverage: { selected: false, length: 0, intervals: [], missing: [], complete: true as const } };
  };

  it('publishes a prepared score after a repeated save but marks it stale after a real change', async () => {
    const { app } = await routes();
    try {
      const scores = new ScoreStore(db.db);
      // Positive control: with no change in between, this candidate publishes.
      const control = await candidate();
      expect(control.basis.catalogEpoch).toBe(await epoch());
      expect(await patch(app, 'summary', { provider: null, model: null })).toMatchObject({ statusCode: 200 });
      expect(control.basis.catalogEpoch).toBe(await epoch());
      expect(await scores.publishCandidate(control, new Date())).toBe(true);

      const prepared = await candidate();
      expect((await patch(app, 'summary', luna)).statusCode).toBe(200);
      expect(await epoch()).toBe(prepared.basis.catalogEpoch + 1);
      // A task that captured its inputs before the change must not publish with a mixed basis.
      expect(await scores.publishCandidate(prepared, new Date())).toBe(false);
      // The task input captured afterwards carries the new epoch and publishes.
      const fresh = await candidate();
      expect(fresh.basis.catalogEpoch).toBe(await epoch());
      expect(await scores.publishCandidate(fresh, new Date())).toBe(true);
    } finally { await app.close(); }
  });

  it('keeps stored scores and reports configuration_required when a stored role no longer matches the worker', async () => {
    const { app } = await routes();
    try {
      const existing = (await db.pool.query('select count(*)::int as n from article_scores where article_id=$1', [article])).rows[0].n;
      expect(existing).toBeGreaterThan(0);
      // A role edited behind the API (psql): the worker's capabilities no longer match, so the input is not loaded.
      await setRole('scores', 'fake', 'other');
      expect((await load()).kind).toBe('configuration_required');
      expect((await db.pool.query('select count(*)::int as n from article_scores where article_id=$1', [article])).rows[0].n).toBe(existing);
      // Repairing it through the API makes the same task loadable again.
      expect((await patch(app, 'scores', jev)).statusCode).toBe(200);
      expect((await load()).kind).toBe('loaded');
    } finally { await app.close(); }
  });
});
