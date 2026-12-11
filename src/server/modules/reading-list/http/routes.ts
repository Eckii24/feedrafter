import type { FastifyInstance } from 'fastify';
import type { KarakeepJobs } from '../infra/karakeep-jobs.js';
import { notFound, type EventHub } from '../../../kernel/http/plumbing.js';
import { commonResponses, errorSchema, idParams, uuid } from '../../../kernel/http/schemas.js';

export type ReadingListRouteDependencies = { karakeep?: KarakeepJobs };

/** Karakeep availability and saving an article to Karakeep. */
export function registerReadingListRoutes(app: FastifyInstance, deps: ReadingListRouteDependencies, events: EventHub) {
  const { broadcast } = events;
  app.get('/api/v1/karakeep', { schema: { response: { 200: { type: 'object', required: ['available'], properties: { available: { type: 'boolean' } } }, ...commonResponses } } }, async () => ({ available: Boolean(deps.karakeep) }));
  app.post<{ Params: { id: string } }>('/api/v1/articles/:id/karakeep', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, maxProperties: 0 }, response: { 202: { type: 'object', required: ['taskId', 'state', 'reused'], properties: { taskId: uuid, state: { type: 'string' }, reused: { type: 'boolean' } } }, 422: errorSchema, ...commonResponses } } }, async (request, reply) => {
    if (!deps.karakeep) return reply.code(503).send({ error: { code: 'KARAKEEP_UNAVAILABLE', message: 'Karakeep unavailable', requestId: request.id } });
    const result = await deps.karakeep.start(request.params.id);
    if (result.kind === 'not_found') return reply.code(404).send(notFound(request.id));
    if (result.kind === 'invalid_url') return reply.code(422).send({ error: { code: 'INVALID_ARTICLE_URL', message: 'Article has no suitable original URL', requestId: request.id } });
    if (result.markedRead) broadcast('article.changed', request.params.id);
    return reply.code(202).send({ taskId: result.task.id, state: result.task.state, reused: result.reused });
  });
}
