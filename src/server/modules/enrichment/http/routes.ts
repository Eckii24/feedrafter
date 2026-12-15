import type { FastifyInstance } from 'fastify';
import { scoreInputSnapshotSchema } from '../../../../shared/score-input-snapshot.js';
import { ScoreReaderStore } from '../infra/score-reader-store.js';
import type pg from 'pg';
import type { ArticleJobs, ReclassifyScope } from '../infra/article-jobs.js';
import type { ScoreAdmission } from '../infra/score-admission.js';
import { notFound } from '../../../kernel/http/plumbing.js';
import { commonResponses, idParams, nullableString, uuid } from '../../../kernel/http/schemas.js';

const scoreResultItem = { type: 'object', additionalProperties: false, required: ['scoreTargetId', 'name', 'active', 'deleted', 'value', 'calculatedAt', 'contentRevision', 'assignmentRevision', 'stale', 'condensed', 'limited', 'latestTask'], properties: {
  scoreTargetId: uuid, name: { type: 'string' }, active: { type: 'boolean' }, deleted: { type: 'boolean' },
  value: { type: ['number', 'null'] }, calculatedAt: nullableString, contentRevision: { type: ['integer', 'null'] }, assignmentRevision: { type: ['integer', 'null'] },
  model: nullableString, tagsUnavailable: { type: ['boolean', 'null'] },
  kind: { enum: ['model', 'composite'], description: 'composite: the total (Gesamtwert)' }, provisional: { type: 'boolean', description: 'Total only: a weighted score is still being calculated' },
  stale: { type: ['boolean', 'null'] }, condensed: { type: ['boolean', 'null'] }, limited: { type: ['boolean', 'null'] },
  latestTask: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['generation', 'state', 'errorCode'], properties: { generation: { type: 'integer' }, state: { type: 'string' }, errorCode: nullableString } }] },
} } as const;
const detailedScoreResultItem = { ...scoreResultItem, properties: { ...scoreResultItem.properties,
  inputSnapshot: { anyOf: [scoreInputSnapshotSchema, { type: 'null' }] },
} } as const;

export type EnrichmentRouteDependencies = {
  pool: pg.Pool;
  scoreAdmission?: ScoreAdmission;
  retryScore?: ScoreAdmission['retryFailed'];
  retryPipeline?: (articleId: string, failedTaskId: string) => ReturnType<ArticleJobs['retryFailedPipeline']>;
  reclassify?: (articleId: string, scope?: ReclassifyScope) => ReturnType<ArticleJobs['reclassify']>;
};

/** Score results, pipeline and score retries, reclassification and score re-evaluation. */
export function registerEnrichmentRoutes(app: FastifyInstance, deps: EnrichmentRouteDependencies) {
  app.get<{ Querystring: { ids: string } }>('/api/v1/article-scores', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'string', maxLength: 1109, pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(,[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}){0,29}$' } } }, response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: { type: 'object', required: ['articleId', 'scores'], properties: { articleId: uuid, scores: { type: 'array', items: scoreResultItem } } } } } }, ...commonResponses } } }, async request => ({ items: (await new ScoreReaderStore(deps.pool).getManyForReader(request.query.ids.split(','))).map(item => ({ articleId: item.articleId, scores: item.items })) }));
  app.get<{ Params: { id: string } }>('/api/v1/articles/:id/scores', { schema: { params: idParams, response: { 200: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: detailedScoreResultItem } } }, ...commonResponses } } }, async (request, reply) => (await new ScoreReaderStore(deps.pool).getForReader(request.params.id)) ?? reply.code(404).send(notFound(request.id)));
  app.post<{ Params: { id: string }; Body: { failedTaskId: string } }>('/api/v1/articles/:id/pipeline/retry', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['failedTaskId'], properties: { failedTaskId: uuid } }, response: { 202: { type: 'object', required: ['kind'], properties: { kind: { enum: ['admitted', 'not_eligible', 'not_found', 'needs_input', 'already_started'] }, categoryTaskId: uuid, tagsTaskId: uuid, scoreTaskIds: { type: 'array', items: uuid } } }, ...commonResponses } } }, async (request, reply) => {
    if (!deps.retryPipeline) return reply.code(503).send({ error: { code: 'PROCESSING_UNAVAILABLE', message: 'Article processing unavailable', requestId: request.id } });
    const result = await deps.retryPipeline(request.params.id, request.body.failedTaskId);
    return reply.code(202).send(result);
  });
  // Explicit recalculation of category and tags (and the scores after them) from the latest successful preparation.
  // `scope` (optional): `category` or `tags` asks only that model; without it both are asked again.
  app.post<{ Params: { id: string }; Body: { scope?: 'category' | 'tags' } }>('/api/v1/articles/:id/reclassify', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, properties: { scope: { enum: ['category', 'tags'] } } }, response: { 202: { type: 'object', required: ['kind'], properties: { kind: { enum: ['admitted', 'not_found', 'needs_input', 'already_started', 'not_eligible'] }, categoryTaskId: uuid, tagsTaskId: uuid, scoreTaskIds: { type: 'array', items: uuid } } }, ...commonResponses } } }, async (request, reply) => {
    if (!deps.reclassify) return reply.code(503).send({ error: { code: 'PROCESSING_UNAVAILABLE', message: 'Article processing unavailable', requestId: request.id } });
    const result = await deps.reclassify(request.params.id, request.body?.scope ?? 'all');
    if (result.kind === 'not_found') return reply.code(404).send(notFound(request.id));
    return reply.code(202).send(result);
  });
  app.post<{ Params: { id: string }; Body: { failedTaskId: string } }>('/api/v1/articles/:id/scores/retry', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['failedTaskId'], properties: { failedTaskId: uuid } }, response: { 202: { type: 'object', required: ['result'], properties: { result: { enum: ['ok', 'not_eligible'] }, task: { type: 'object', required: ['taskId', 'scoreTargetId', 'generation', 'state'], properties: { taskId: uuid, scoreTargetId: uuid, generation: { type: 'integer' }, state: { type: 'string' } } } } }, ...commonResponses } } }, async (request, reply) => {
    if (!deps.retryScore) return reply.code(503).send({ error: { code: 'SCORE_UNAVAILABLE', message: 'Score retry unavailable', requestId: request.id } });
    const result = await deps.retryScore(request.params.id, request.body.failedTaskId);
    if (result.result === 'not_eligible') return reply.code(202).send(result);
    return reply.code(202).send({ result: 'ok', task: { taskId: result.task.id, scoreTargetId: result.task.scoreTargetId, generation: result.task.generation, state: result.task.state } });
  });
  app.post<{ Params: { id: string } }>('/api/v1/articles/:id/reevaluations', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, maxProperties: 0 }, response: { 202: { type: 'object', required: ['tasks'], properties: { tasks: { type: 'array', items: { type: 'object', required: ['taskId', 'scoreTargetId', 'generation', 'state'], properties: { taskId: uuid, scoreTargetId: uuid, generation: { type: 'integer' }, state: { type: 'string' } } } } } }, ...commonResponses } } }, async (request, reply) => {
    if (!deps.scoreAdmission) return reply.code(503).send({ error: { code: 'SCORE_UNAVAILABLE', message: 'Score admission unavailable', requestId: request.id } });
    const result = await deps.scoreAdmission.admit(request.params.id);
    if (result.result === 'not_found') return reply.code(404).send(notFound(request.id));
    return reply.code(202).send({ tasks: result.tasks.map(task => ({ taskId: task.id, scoreTargetId: task.scoreTargetId, generation: task.generation, state: task.state })) });
  });
}
