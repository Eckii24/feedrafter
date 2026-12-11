import type { FastifyInstance } from 'fastify';
import { SourcePermissionStore } from '../infra/source-permission-store.js';
import { normalizePermissionHost } from '../domain/source-permission.js';
import type pg from 'pg';
import type { ExplicitEnqueueResult } from '../application/explicit-preparation.js';
import { registerArticleContentRoute } from './article-content.js';
import { notFound, type EventHub } from '../../../kernel/http/plumbing.js';
import { commonResponses, idParams, nullableString, okResponse, uuid } from '../../../kernel/http/schemas.js';

export type ContentRouteDependencies = {
  pool: pg.Pool;
  /** Enqueue-only explicit preparation; absent until the queue is attached or without local processing. */
  processArticles?: (ids: readonly string[]) => Promise<ExplicitEnqueueResult[]>;
  retryPreparation?: (attempts: readonly { articleId: string; failedTaskId: string }[]) => Promise<ExplicitEnqueueResult[]>;
};

/** Article content, explicit preparation (start, status, retry) and source fallback permissions. */
export function registerContentRoutes(app: FastifyInstance, deps: ContentRouteDependencies, events: EventHub) {
  const { broadcast } = events;
  registerArticleContentRoute(app, deps.pool);
  // Read task metadata only: result payloads and execution credentials stay private.
  app.get<{ Params: { id: string } }>('/api/v1/articles/:id/processing', { schema: { params: idParams, response: { 200: { type: 'object', required: ['eligibility', 'tasks'], properties: {
    eligibility: { enum: ['eligible', 'ineligible', 'already_started', 'unavailable'] },
    retryFailedTaskId: nullableString,
    tasks: { type: 'array', items: { type: 'object', required: ['id', 'action', 'generation', 'state', 'errorCode', 'scoreTargetId', 'createdAt', 'updatedAt', 'endedAt'], properties: { id: uuid, action: { enum: ['prepare', 'category', 'tags', 'scores'] }, generation: { type: 'integer' }, state: { type: 'string' }, errorCode: nullableString, scoreTargetId: nullableString, createdAt: { type: 'string' }, updatedAt: { type: 'string' }, endedAt: nullableString } } },
  } }, ...commonResponses } } }, async (request, reply) => {
    const result = await deps.pool.query<{ kind: string; url: string | null; content_revision: number; has_content: boolean; has_conflicting_task: boolean; task_id: string | null; action: string; generation: number; state: string; error_code: string | null; score_target_id: string | null; created_at: Date; updated_at: Date; ended_at: Date | null }>(`select a.kind, a.url, a.content_revision, exists(select 1 from article_contents c where c.article_id = a.id) as has_content, exists(select 1 from processing_tasks x where x.article_id = a.id and (x.action in ('category', 'tags', 'scores') or x.state in ('waiting_dependency', 'queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input'))) as has_conflicting_task, t.id as task_id, t.action, t.generation, t.state, t.error_code, t.score_target_id, t.created_at, t.updated_at, t.ended_at
      from articles a left join processing_tasks t on t.article_id = a.id and t.action in ('prepare', 'category', 'tags', 'scores')
      where a.id = $1 order by t.created_at, t.id`, [request.params.id]);
    const article = result.rows[0];
    if (!article) return reply.code(404).send(notFound(request.id));
    const history = result.rows.filter(row => row.task_id !== null).map(row => ({ id: row.task_id, action: row.action, generation: row.generation, state: row.state, errorCode: row.error_code, scoreTargetId: row.score_target_id, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), endedAt: row.ended_at?.toISOString() ?? null }));
    const eligibility = !['article', 'video'].includes(article.kind) || !article.url ? 'ineligible' : history.length || article.content_revision !== 0 ? 'already_started' : !deps.processArticles ? 'unavailable' : 'eligible';
    const prepares = history.filter(task => task.action === 'prepare').sort((a, b) => b.generation - a.generation);
    const last = prepares[0];
    const retryFailedTaskId = deps.retryPreparation && ['article', 'video'].includes(article.kind) && article.url && article.content_revision === 0 && !article.has_content && !article.has_conflicting_task && last && last.generation < 2147483647 && prepares.every(task => task.state === 'failed' && task.endedAt && task.generation >= 1) && new Set(prepares.map(task => task.generation)).size === prepares.length ? last.id : null;
    return { eligibility, retryFailedTaskId, tasks: history };
  });
  // Explicit single-article opt-in.
  app.post<{ Params: { id: string } }>('/api/v1/articles/:id/processing', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, maxProperties: 0 }, response: { 200: { type: 'object', required: ['kind'], properties: { kind: { type: 'string' } } }, 202: { type: 'object', required: ['kind', 'prepareTaskId'], properties: { kind: { const: 'queued' }, prepareTaskId: uuid } }, ...commonResponses } } }, async (request, reply) => {
    if (!deps.processArticles) return reply.code(503).send({ error: { code: 'PROCESSING_UNAVAILABLE', message: 'Article processing unavailable', requestId: request.id } });
    const [result] = await deps.processArticles([request.params.id]);
    if (!result) throw new Error('Missing processing result');
    if (result.kind === 'queued') return reply.code(202).send({ kind: 'queued', prepareTaskId: result.prepareTaskId });
    return { kind: result.kind };
  });
  app.post<{ Params: { id: string }; Body: { failedTaskId: string } }>('/api/v1/articles/:id/processing/retry', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['failedTaskId'], properties: { failedTaskId: uuid } }, response: { 200: { type: 'object', required: ['kind'], properties: { kind: { type: 'string' } } }, 202: { type: 'object', required: ['kind', 'prepareTaskId'], properties: { kind: { const: 'queued' }, prepareTaskId: uuid } }, ...commonResponses } } }, async (request, reply) => {
    if (!deps.retryPreparation) return reply.code(503).send({ error: { code: 'PROCESSING_UNAVAILABLE', message: 'Article processing unavailable', requestId: request.id } });
    const [result] = await deps.retryPreparation([{ articleId: request.params.id, failedTaskId: request.body.failedTaskId }]);
    if (!result) throw new Error('Missing processing result');
    if (result.kind === 'queued') return reply.code(202).send({ kind: 'queued', prepareTaskId: result.prepareTaskId });
    return { kind: result.kind };
  });
  const sourcePermissions = new SourcePermissionStore(deps.pool);
  const permissionOverride = { type: ['boolean', 'null'] } as const;
  const hostRule = { type: 'object', additionalProperties: false, required: ['host', 'allowed'], properties: { host: { type: 'string' }, allowed: { type: 'boolean' } } } as const;
  const permissionSource = { type: 'object', additionalProperties: false, required: ['id', 'contextId', 'externalFeedId', 'title', 'override'], properties: { id: uuid, contextId: uuid, externalFeedId: { type: 'string' }, title: nullableString, override: permissionOverride } } as const;
  app.get('/api/v1/settings/source-permissions', { schema: { response: { 200: { type: 'object', additionalProperties: false, required: ['sources', 'hostRules'], properties: { sources: { type: 'array', items: permissionSource }, hostRules: { type: 'array', items: hostRule } } }, ...commonResponses } } }, async () => ({ sources: await sourcePermissions.listSources(), hostRules: await sourcePermissions.listHostRules() }));
  app.patch<{ Params: { id: string }; Body: { override: boolean | null } }>('/api/v1/sources/:id/fallback-permission', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['override'], properties: { override: permissionOverride } }, response: { 200: okResponse, ...commonResponses } } }, async (request, reply) => {
    if (!await sourcePermissions.setSourceOverride(request.params.id, request.body.override)) return reply.code(404).send(notFound(request.id));
    broadcast('settings.changed', 'source-permissions');
    return { ok: true };
  });
  app.put<{ Body: { host: string; allowed: boolean } }>('/api/v1/settings/source-permissions/host', { schema: { body: { ...hostRule, properties: { ...hostRule.properties, host: { type: 'string', minLength: 1, maxLength: 1024 } } }, response: { 200: hostRule, ...commonResponses } } }, async (request, reply) => {
    let host: string;
    try { host = normalizePermissionHost(request.body.host); } catch { return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } }); }
    const rule = await sourcePermissions.upsertHostRule(host, request.body.allowed);
    broadcast('settings.changed', 'source-permissions');
    return rule;
  });
}
