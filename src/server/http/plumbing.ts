import swagger from '@fastify/swagger';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { resolve } from 'node:path';
import { InvalidCursor } from '../adapters/postgres/reader-query.js';
import type { HttpDependencies } from './app.js';
import { scoreBooleanFields, scoreTextFields } from './schemas.js';

export const notFound = (requestId: string) => ({ error: { code: 'NOT_FOUND', message: 'Not found', requestId } });

export async function registerSwagger(app: FastifyInstance) {
  await app.register(swagger, { openapi: { info: { title: 'Feedrafter API', version: '1.0.0' } } });
}

/** Live event stream (SSE): connected clients, heartbeat, worker-activity polling and broadcasts. */
export function createEventHub(app: FastifyInstance, deps: Pick<HttpDependencies, 'pool'>) {
  const clients = new Set<import('node:http').ServerResponse>();
  // Worker progress is visible only in the database. Each poll sends at most one activity.changed;
  // articleIds lists changed task articles (import-only changes send none). Clients reload authoritative state.
  let lastTasks: Map<string, { articleId: string; value: string }> | undefined;
  let lastRuns: string | undefined;
  // Without clients nothing is polled. Dropping the last client forgets the snapshot, so the next client
  // starts from a fresh baseline instead of a diff against activity from before it was idle.
  const dropClient = (client: import('node:http').ServerResponse) => {
    clients.delete(client);
    if (clients.size === 0) { lastTasks = undefined; lastRuns = undefined; }
  };
  const send = (payload: object) => {
    const message = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) { if (client.writableLength > 16384 || !client.write(message)) { dropClient(client); client.destroy(); } }
  };
  const broadcast = (type: string, entityId: string) => send({ type, entityId });
  const heartbeat = setInterval(() => { for (const client of clients) { if (client.writableLength > 16384 || !client.write(': heartbeat\n\n')) { dropClient(client); client.destroy(); } } }, 15000); heartbeat.unref();
  const diffActivity = async () => {
    const [tasks, runs] = await Promise.all([
      deps.pool.query<{ id: string; article_id: string; state: string; updated_at: Date }>(`select id, article_id, state, updated_at from processing_tasks
        where action in ('prepare', 'category', 'tags', 'scores', 'summary') and (state in ('waiting_dependency', 'queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input') or updated_at > now() - interval '1 hour')
        order by updated_at desc, id desc limit 500`),
      deps.pool.query('select id, status, phase, fetched_count, confirmed_count, pending_count, error_code from processing_runs order by started_at desc limit 100'),
    ]);
    const next = new Map(tasks.rows.map(row => [row.id, { articleId: row.article_id, value: `${row.state}:${row.updated_at.toISOString()}` }]));
    const runSnapshot = JSON.stringify(runs.rows);
    const previous = lastTasks; const previousRuns = lastRuns;
    lastTasks = next; lastRuns = runSnapshot;
    if (!previous || previousRuns === undefined) return;
    const articleIds = new Set<string>();
    for (const [id, task] of next) if (previous.get(id)?.value !== task.value) articleIds.add(task.articleId);
    if (articleIds.size || runSnapshot !== previousRuns) send({ type: 'activity.changed', articleIds: [...articleIds].slice(0, 100) });
  };
  let polling = false;
  const pollActivity = async () => {
    if (polling || clients.size === 0) return;
    polling = true;
    try { await diffActivity(); } finally { polling = false; }
  };
  const activityPoll = setInterval(() => { void pollActivity().catch(() => {}); }, 2000); activityPoll.unref();
  app.addHook('preClose', async () => { for (const client of clients) client.destroy(); clients.clear(); });
  app.addHook('onClose', async () => { clearInterval(heartbeat); clearInterval(activityPoll); });
  return { clients, dropClient, pollActivity, send, broadcast };
}
export type EventHub = ReturnType<typeof createEventHub>;

/** Security headers, host/origin/CSRF checks and JSON body type checks Fastify would otherwise coerce. */
export function registerSecurityHooks(app: FastifyInstance, deps: Pick<HttpDependencies, 'origin' | 'extraOrigins'>) {
  const allowedOrigins = [deps.origin, ...(deps.extraOrigins ?? [])].map(item => { const url = new URL(item); return { origin: url.origin, host: url.host.toLowerCase() }; });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('content-security-policy', "default-src 'self'; script-src 'self'; connect-src 'self'; frame-src https://www.youtube-nocookie.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'").header('referrer-policy', 'no-referrer').header('x-content-type-options', 'nosniff');
    // The Host header picks one of the allowed origins; an Origin header must then be exactly that one.
    const host = request.headers.host?.toLowerCase();
    const expected = allowedOrigins.find(item => item.host === host);
    if (!expected) return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Forbidden', requestId: request.id } });
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== expected.origin) return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Forbidden', requestId: request.id } });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      if (request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site'])) return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Forbidden', requestId: request.id } });
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'JSON content type required', requestId: request.id } });
    }
  });
  app.addHook('preValidation', async (request, reply) => {
    if (request.method === 'PATCH' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const body = request.body as Record<string, unknown>;
      const preferenceSettingsRoute = request.routeOptions.url === '/api/v1/settings/preferences';
      const key = preferenceSettingsRoute ? (('halfLifeDays' in body) ? 'halfLifeDays' : null) : /^\/api\/v1\/(tags|sources|categories)\/:id\/preference$/.test(request.routeOptions.url ?? '') ? 'manualOffset' : null;
      if (key && (typeof body[key] !== 'number' || !Number.isFinite(body[key]) || (key === 'halfLifeDays' && body[key] <= 0))) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
      // Signal strengths must be real JSON numbers, not strings coerced by Fastify.
      if (preferenceSettingsRoute && body.weights && typeof body.weights === 'object' && Object.values(body.weights).some(value => typeof value !== 'number')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    // Fastify coerces strings and booleans to integers; a policy value must really be a JSON number.
    if (request.method === 'PATCH' && request.routeOptions.url === '/api/v1/settings/tag-policy' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      if (Object.values(request.body).some(value => typeof value !== 'number')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (request.method === 'POST' && request.routeOptions.url === '/api/v1/tags/merge' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const body = request.body as Record<string, unknown>;
      if (typeof body.targetId !== 'string' || !Array.isArray(body.sourceIds) || body.sourceIds.some(id => typeof id !== 'string')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (request.method === 'POST' && request.routeOptions.url === '/api/v1/articles/:id/feedback' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const body = request.body as Record<string, unknown>;
      if (typeof body.value !== 'number' || !Array.isArray(body.targets) || body.targets.some(target => !target || typeof target !== 'object' || Array.isArray(target) || typeof target.id !== 'string' || typeof target.type !== 'string')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (request.method === 'POST' && request.routeOptions.url === '/api/v1/mail-queue/acknowledgements' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const ids = (request.body as Record<string, unknown>).articleIds;
      if (ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string'))) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (['POST', 'PATCH'].includes(request.method) && /^\/api\/v1\/(categories|tags)(\/:id)?$/.test(request.routeOptions.url ?? '') && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const body = request.body as Record<string, unknown>;
      if (('label' in body && typeof body.label !== 'string') || ('archived' in body && typeof body.archived !== 'boolean')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (['POST', 'PATCH'].includes(request.method) && /^\/api\/v1\/scores(\/:id)?$/.test(request.routeOptions.url ?? '') && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const body = request.body as Record<string, unknown>;
      const invalidText = Object.entries(scoreTextFields).some(([key, max]) => key in body && (typeof body[key] !== 'string' || !(body[key] as string).trim() || (body[key] as string).length > max || (body[key] as string).includes('\0')));
      if (invalidText || scoreBooleanFields.some(key => key in body && typeof body[key] !== 'boolean')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (request.method === 'PUT' && request.routeOptions.url === '/api/v1/scores/:id/category-prompts/:categoryId' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const prompt = (request.body as Record<string, unknown>).prompt;
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 10000 || prompt.includes('\0')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid prompt', requestId: request.id } });
    }
    if (!['PATCH', 'PUT'].includes(request.method) || !request.body || typeof request.body !== 'object' || Array.isArray(request.body)) return;
    const body = request.body as Record<string, unknown>;
    if (request.routeOptions.url === '/api/v1/sources/:id/fallback-permission' && body.override !== null && typeof body.override !== 'boolean') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    if (request.routeOptions.url === '/api/v1/settings/source-permissions/host' && (typeof body.host !== 'string' || typeof body.allowed !== 'boolean')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    if (request.routeOptions.url === '/api/v1/articles/:id/category' && typeof body.categoryId !== 'string') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid category ID', requestId: request.id } });
    if (('selected' in body && typeof body.selected !== 'boolean') || ('isRead' in body && typeof body.isRead !== 'boolean') || ('isFavorite' in body && typeof body.isFavorite !== 'boolean') || ('importEnabled' in body && typeof body.importEnabled !== 'boolean') || ('freshrssMarkRead' in body && typeof body.freshrssMarkRead !== 'boolean') || ('importIntervalSeconds' in body && typeof body.importIntervalSeconds !== 'number')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
  });
}

export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((error, request, reply) => {
    const e = error as { validation?: unknown; statusCode?: number };
    const status = error instanceof InvalidCursor || e.validation || (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) ? 400 : 500;
    void reply.code(status).send({ error: { code: status === 400 ? 'INVALID_REQUEST' : 'INTERNAL_ERROR', message: status === 400 ? 'Invalid request' : 'Internal error', requestId: request.id } });
  });
}

/** The built web app from dist/web and the JSON 404 for everything else. */
export async function registerStatic(app: FastifyInstance) {
  await app.register(fastifyStatic, { root: resolve('dist/web'), prefix: '/', wildcard: false });
  app.setNotFoundHandler((request, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found', requestId: request.id } }));
}
