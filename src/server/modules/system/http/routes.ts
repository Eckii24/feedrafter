import type { FastifyInstance } from 'fastify';
import { readActivity } from '../infra/activity-store.js';
import { CatalogStore } from '../../catalog/index.js';
import { TaskStore } from '../../../kernel/queue/task-store.js';
import { UsageStore } from '../infra/usage-store.js';
import type pg from 'pg';
import type { Database } from '../../../kernel/db/client.js';
import { registerBudgetRoutes, type BucketCeilings } from './budgets.js';
import { registerModelRoutes } from './models.js';
import { registerIntegrationRoutes, type IntegrationStatus } from './integrations.js';

/** Without startup information (tests): nothing from the environment, nothing active. */
const noIntegrations: IntegrationStatus = { environment: { fresh: null, karakeepEnabled: false, karakeepBaseUrl: null }, active: { fresh: null, karakeepEnabled: false } };
import { notFound, type EventHub } from '../../../kernel/http/plumbing.js';
import { commonResponses, idParams, nullableString, runDto, runSchema, uuid } from '../../../kernel/http/schemas.js';
import { databaseReady, workerProcessing } from '../infra/health-store.js';

export type SystemRouteDependencies = {
  db: Database; pool: pg.Pool;
  /** Emergency ceilings from the environment, shown read-only next to the saved budgets. */
  serverCeilings?: BucketCeilings;
  /** False when the worker runs without local processing; absent means true. */
  localProcessingEnabled?: boolean;
  /** Integration access the processes started with (no secrets) and the saved revision at start; absent: none (tests). */
  integrations?: IntegrationStatus; integrationRevision?: number;
};

/** OpenAPI document, health, budgets and model roles, worker activity, task status and the live event stream. */
export function registerSystemRoutes(app: FastifyInstance, deps: SystemRouteDependencies, events: EventHub, migrationVersion: string, summariesMissing: () => boolean) {
  const { broadcast, clients, dropClient, pollActivity } = events;
  const catalog = new CatalogStore(deps.db); const tasks = new TaskStore(deps.db);
  app.get('/api/v1/openapi.json', async () => app.swagger());
  app.get('/api/v1/health/live', { schema: { response: { 200: { type: 'object', properties: { status: { const: 'ok' } }, required: ['status'] } } } }, async () => ({ status: 'ok' }));
  app.get('/api/v1/health/ready', { schema: { response: { 200: { type: 'object', properties: { status: { const: 'ok' } }, required: ['status'] }, ...commonResponses } } }, async (req, reply) => {
    try { if (await databaseReady(deps.pool, migrationVersion)) return { status: 'ok' }; } catch { /* reported as not ready */ }
    return reply.code(503).send({ error: { code: 'NOT_READY', message: 'Not ready', requestId: req.id } });
  });
  registerIntegrationRoutes(app, { pool: deps.pool, integrations: deps.integrations ?? noIntegrations, startRevision: deps.integrationRevision ?? 0 }, () => broadcast('settings.changed', 'integrations'));
  registerBudgetRoutes(app, { usage: new UsageStore(deps.db), ...(deps.serverCeilings ? { ceilings: deps.serverCeilings } : {}), changed: id => broadcast('settings.changed', id) });
  registerModelRoutes(app, { catalog, runtime: async () => ({ workerRefused: await workerProcessing(deps.pool) === 'refused', summariesMissing: summariesMissing() }), ...(deps.localProcessingEnabled === undefined ? {} : { processingEnabled: deps.localProcessingEnabled }), changed: id => broadcast('settings.changed', id) });
  // Worker liveness, latest import run, task counts and the active/recently failed task list (max 50).
  const activityItem = { type: 'object', required: ['taskId', 'articleId', 'articleTitle', 'action', 'scoreName', 'state', 'errorCode', 'startedAt', 'updatedAt'], properties: {
    taskId: uuid, articleId: uuid, articleTitle: nullableString, action: { enum: ['prepare', 'category', 'tags', 'scores', 'summary', 'format'] }, scoreName: nullableString, state: { type: 'string' }, errorCode: nullableString, startedAt: nullableString, updatedAt: { type: 'string' },
  } } as const;
  const activitySchema = { type: 'object', required: ['worker', 'import', 'counts', 'items', 'failures'], properties: {
    worker: { type: 'object', required: ['state', 'lastSeenAt', 'processing'], properties: { state: { enum: ['online', 'offline', 'unknown'] }, lastSeenAt: nullableString, processing: { type: ['string', 'null'], enum: ['enabled', 'disabled', 'refused', null] } } },
    import: { anyOf: [{ type: 'null' }, runSchema] },
    counts: { type: 'object', required: ['running', 'queued', 'waiting', 'paused', 'failedRecent'], properties: { running: { type: 'integer' }, queued: { type: 'integer' }, waiting: { type: 'integer' }, paused: { type: 'integer' }, failedRecent: { type: 'integer' } } },
    items: { type: 'array', maxItems: 50, items: activityItem, description: 'Running, then waiting or paused steps' },
    failures: { type: 'array', maxItems: 200, items: activityItem, description: 'Steps that failed in the last 24 hours, newest first' },
  } } as const;
  app.get('/api/v1/activity', { schema: { response: { 200: activitySchema, ...commonResponses } } }, async () => {
    const snapshot = await readActivity(deps.db);
    return { worker: snapshot.worker, import: snapshot.run ? runDto(snapshot.run) : null, counts: snapshot.counts, items: snapshot.items, failures: snapshot.failures };
  });
  app.get<{ Params: { id: string } }>('/api/v1/processing-tasks/:id', { schema: { params: idParams, response: { 200: { oneOf: [
    { type: 'object', required: ['id', 'articleId', 'action', 'state', 'outcome', 'bookmarkId', 'nextStep'], properties: { id: uuid, articleId: uuid, action: { const: 'karakeep' }, state: { type: 'string' }, outcome: nullableString, bookmarkId: nullableString, nextStep: nullableString } },
    ...(['category', 'tags', 'scores'] as const).map(action => ({ type: 'object', required: ['id', 'articleId', 'action', 'scoreTargetId', 'generation', 'state', 'errorCode', 'createdAt', 'updatedAt', 'endedAt'], properties: { id: uuid, articleId: uuid, action: { const: action }, scoreTargetId: action === 'scores' ? { type: ['string', 'null'] } : { type: 'null' }, generation: { type: 'integer' }, state: { type: 'string' }, errorCode: nullableString, createdAt: { type: 'string' }, updatedAt: { type: 'string' }, endedAt: nullableString } })),
  ] }, ...commonResponses } } }, async (request, reply) => {
    const task = await tasks.getTask(request.params.id);
    if (!task || !['karakeep', 'category', 'tags', 'scores'].includes(task.action)) return reply.code(404).send(notFound(request.id));
    if (task.action !== 'karakeep') return { id: task.id, articleId: task.articleId, action: task.action, scoreTargetId: task.action === 'scores' ? task.scoreTargetId : null, generation: task.generation, state: task.state, errorCode: task.errorCode, createdAt: task.createdAt.toISOString(), updatedAt: task.updatedAt.toISOString(), endedAt: task.endedAt?.toISOString() ?? null };
    return { id: task.id, articleId: task.articleId, action: task.action, state: task.state, outcome: typeof task.result?.outcome === 'string' ? task.result.outcome : null, bookmarkId: typeof task.result?.bookmarkId === 'string' ? task.result.bookmarkId : null, nextStep: task.state === 'needs_input' ? 'Check Karakeep manually before taking further action; this request will not be retried automatically.' : task.state === 'paused_auth' ? 'Repair Karakeep credentials and restart the worker to resume.' : null };
  });
  app.get('/api/v1/events', async (request, reply) => { if (clients.size >= 100) return reply.code(503).send({ error: { code: 'STREAM_LIMIT', message: 'Stream limit reached', requestId: request.id } }); reply.hijack(); const res = reply.raw; res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive', 'content-security-policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'", 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }); res.write(': connected\n\n'); clients.add(res); if (clients.size === 1) void pollActivity().catch(() => {}); request.raw.on('close', () => dropClient(res)); });
}
