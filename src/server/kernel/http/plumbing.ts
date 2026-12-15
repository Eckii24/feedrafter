import swagger from '@fastify/swagger';
import { apiDescription, documentRoutes } from './openapi-docs.js';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { resolve } from 'node:path';
import type pg from 'pg';
import { InvalidRequest } from './errors.js';
import { scoreTextFields } from './schemas.js';

export const notFound = (requestId: string) => ({ error: { code: 'NOT_FOUND', message: 'Not found', requestId } });

export async function registerSwagger(app: FastifyInstance) {
  documentRoutes(app);
  await app.register(swagger, { openapi: { info: { title: 'Feedrafter API', version: '1.0.0', description: apiDescription } } });
}

/** Live event stream (SSE): connected clients, heartbeat, worker-activity polling and broadcasts. */
export function createEventHub(app: FastifyInstance, deps: { pool: pg.Pool }) {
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

/** Security headers, host/origin/CSRF checks and the body rules the schemas cannot express. */
export function registerSecurityHooks(app: FastifyInstance, deps: { origin: string; extraOrigins?: string[] }) {
  const allowedOrigins = [deps.origin, ...(deps.extraOrigins ?? [])].map(item => { const url = new URL(item); return { origin: url.origin, host: url.host.toLowerCase() }; });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('content-security-policy', "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' blob:; frame-src https://www.youtube-nocookie.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'").header('referrer-policy', 'no-referrer').header('x-content-type-options', 'nosniff');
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
  // Rejected and failed requests leave one line in the container log (method, path without query, status, error code),
  // so a client such as a phone shortcut can be diagnosed. No bodies, queries or headers are logged.
  app.addHook('onSend', async (request, reply, payload) => {
    if (reply.statusCode >= 400 && request.url.startsWith('/api/')) {
      let code: unknown;
      try { code = typeof payload === 'string' ? (JSON.parse(payload) as { error?: { code?: unknown } }).error?.code : undefined; } catch { /* not JSON */ }
      console.warn(JSON.stringify({ request: request.id, method: request.method, path: request.url.split('?')[0], status: reply.statusCode, ...(typeof code === 'string' ? { code } : {}),
        ...(request.headers['content-type'] ? { contentType: String(request.headers['content-type']).slice(0, 80) } : {}) }));
    }
    return payload;
  });
  // Types are checked by the (non-coercing) body schemas; these are the rules JSON Schema cannot express.
  app.addHook('preValidation', async (request, reply) => {
    if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) return;
    const body = request.body as Record<string, unknown>;
    const route = request.routeOptions.url ?? '';
    const blank = (value: unknown) => typeof value === 'string' && (!value.trim() || value.includes('\0'));
    if (['POST', 'PATCH'].includes(request.method) && /^\/api\/v1\/scores(\/:id)?$/.test(route) && Object.keys(scoreTextFields).some(key => blank(body[key]))) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    if (request.method === 'PUT' && route === '/api/v1/scores/:id/category-prompts/:categoryId' && blank(body.prompt)) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid prompt', requestId: request.id } });
  });
}

export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((error, request, reply) => {
    const e = error as { validation?: unknown; statusCode?: number };
    const clientError = !!e.statusCode && e.statusCode >= 400 && e.statusCode < 500;
    // Framework errors whose status tells the client something keep it; any other client error is a plain 400.
    const kept = !(error instanceof InvalidRequest || e.validation) && clientError ? keptClientErrors[e.statusCode!] : undefined;
    const [status, code, message] = kept ? [e.statusCode!, ...kept]
      : error instanceof InvalidRequest || e.validation || clientError ? [400, 'INVALID_REQUEST', 'Invalid request'] : [500, 'INTERNAL_ERROR', 'Internal error'];
    void reply.code(status).send({ error: { code, message, requestId: request.id } });
  });
}

/** Client errors raised by Fastify itself (body size, content type, unknown method) that are reported as they are. */
const keptClientErrors: Record<number, readonly [code: string, message: string]> = {
  404: ['NOT_FOUND', 'Not found'],
  405: ['METHOD_NOT_ALLOWED', 'Method not allowed'],
  406: ['NOT_ACCEPTABLE', 'Not acceptable'],
  413: ['PAYLOAD_TOO_LARGE', 'Request body too large'],
  415: ['UNSUPPORTED_MEDIA_TYPE', 'Unsupported media type'],
  429: ['RATE_LIMITED', 'Too many requests'],
};

/** The built web app from dist/web and the JSON 404 for everything else. */
export async function registerStatic(app: FastifyInstance) {
  await app.register(fastifyStatic, { root: resolve('dist/web'), prefix: '/', wildcard: false });
  app.setNotFoundHandler((request, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found', requestId: request.id } }));
}
