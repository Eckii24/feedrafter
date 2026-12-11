import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { KarakeepJobs } from '../infra/karakeep-jobs.js';
import { notFound, type EventHub } from '../../../kernel/http/plumbing.js';
import { commonResponses, errorSchema, idParams, okResponse, uuid } from '../../../kernel/http/schemas.js';

import type { Database } from '../../../kernel/db/client.js';
import { InvalidRequest } from '../../../kernel/http/errors.js';
import { readingListBackends, type ReadingListBackend } from '../../../../shared/reading-list.js';
import type { ReadingList } from '../application/reading-list.js';
import { maxManualUrlLength } from '../application/manual-url.js';
import { saveManualUrl } from '../infra/manual-reading-list.js';
import { getReadingListBackend, NativeReadingList, setReadingListBackend } from '../infra/native-reading-list.js';

export type ReadingListRouteDependencies = { db: Database; karakeep?: KarakeepJobs };

const backendSchema = { type: 'string', enum: readingListBackends } as const;
const backendBody = { type: 'object', additionalProperties: false, properties: { backend: backendSchema } } as const;
const configSchema = { type: 'object', required: ['backend', 'karakeepAvailable'], properties: { backend: backendSchema, karakeepAvailable: { type: 'boolean' } } } as const;
const reused = { type: 'boolean' } as const;
const nativeSave = { type: 'object', required: ['backend', 'reused'], properties: { backend: { const: 'native', type: 'string' }, reused } } as const;
const queueSave = { type: 'object', required: ['backend', 'taskId', 'state', 'reused'], properties: { backend: { const: 'karakeep', type: 'string' }, taskId: uuid, state: { type: 'string' }, reused } } as const;
// Fastify can coerce singleton arrays before enum validation; require a JSON string.
async function validateBackendBody(request: FastifyRequest) {
  const body = request.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) || ('backend' in body && typeof body.backend !== 'string')) throw new InvalidRequest('Invalid reading list body');
}

const backendChanged = (requestId: string) => ({ error: { code: 'READING_LIST_BACKEND_CHANGED', message: 'The current reading list backend does not support this request', requestId } });

/** The selected backend handles generic saves. Legacy Karakeep endpoints always address Karakeep. */
export function registerReadingListRoutes(app: FastifyInstance, deps: ReadingListRouteDependencies, events: EventHub) {
  const { broadcast } = events;
  const native = new NativeReadingList(deps.db);
  const config = (backend: ReadingListBackend) => ({ backend, karakeepAvailable: Boolean(deps.karakeep) });
  const karakeepUnavailable = (requestId: string) => ({ error: { code: 'KARAKEEP_UNAVAILABLE', message: 'Karakeep unavailable', requestId } });
  const invalidUrl = (requestId: string) => ({ error: { code: 'INVALID_ARTICLE_URL', message: 'Article has no suitable original URL', requestId } });
  app.get('/api/v1/reading-list', { schema: { response: { 200: configSchema, ...commonResponses } } }, async () => config(await getReadingListBackend(deps.db)));
  app.put<{ Body: { backend: ReadingListBackend } }>('/api/v1/reading-list', { preValidation: validateBackendBody, schema: { body: { ...backendBody, required: ['backend'] }, response: { 200: configSchema, ...commonResponses } } }, async request => {
    await setReadingListBackend(deps.db, request.body.backend);
    return config(request.body.backend);
  });
  app.post<{ Params: { id: string }; Body: { backend?: ReadingListBackend } }>('/api/v1/articles/:id/reading-list', { preValidation: validateBackendBody, schema: { params: idParams, body: backendBody, response: { 200: nativeSave, 202: queueSave, 409: errorSchema, 422: errorSchema, ...commonResponses } } }, async (request, reply) => {
    const backend = await getReadingListBackend(deps.db);
    if (request.body.backend && request.body.backend !== backend) return reply.code(409).send(backendChanged(request.id));
    const adapter: ReadingList | undefined = backend === 'native' ? native : deps.karakeep;
    if (!adapter) return reply.code(503).send(karakeepUnavailable(request.id));
    const result = await adapter.saveArticle(request.params.id);
    switch (result.kind) {
      case 'not_found': return reply.code(404).send(notFound(request.id));
      case 'invalid_url': return reply.code(422).send(invalidUrl(request.id));
      case 'saved':
        if (!result.reused) broadcast('article.changed', request.params.id);
        return reply.code(200).send({ backend: adapter.backend, reused: result.reused });
      case 'queued':
        if (!result.reused || result.markedRead) broadcast('article.changed', request.params.id);
        return reply.code(202).send({ backend: adapter.backend, taskId: result.taskId, state: result.state, reused: result.reused });
    }
  });
  app.post<{ Body: { url: string; backend: ReadingListBackend } }>('/api/v1/reading-list/urls', {
    bodyLimit: 32_000,
    preValidation: async request => {
      await validateBackendBody(request);
      if (typeof request.body.url !== 'string') throw new InvalidRequest('Expected a public HTTP(S) URL');
    },
    schema: {
      body: { type: 'object', additionalProperties: false, required: ['url', 'backend'], properties: {
        url: { type: 'string', minLength: 1, maxLength: maxManualUrlLength }, backend: backendSchema,
      } },
      response: {
        200: { ...nativeSave, required: [...nativeSave.required, 'articleId'], properties: { ...nativeSave.properties, articleId: uuid } },
        202: { ...queueSave, required: [...queueSave.required, 'articleId'], properties: { ...queueSave.properties, articleId: uuid } },
        409: errorSchema, ...commonResponses,
      },
    },
  }, async (request, reply) => {
    const result = await saveManualUrl(deps.db, request.body.url, request.body.backend, deps.karakeep);
    switch (result.kind) {
      case 'invalid_url': throw new InvalidRequest('Expected a public HTTP(S) URL');
      case 'backend_changed': return reply.code(409).send(backendChanged(request.id));
      case 'unavailable': return reply.code(503).send(karakeepUnavailable(request.id));
      case 'saved':
        if (!result.reused) broadcast('article.changed', result.articleId);
        return reply.code(200).send({ backend: 'native', articleId: result.articleId, reused: result.reused });
      case 'queued':
        if (!result.reused) broadcast('article.changed', result.articleId);
        return reply.code(202).send({ backend: 'karakeep', articleId: result.articleId, taskId: result.taskId, state: result.state, reused: result.reused });
    }
  });
  app.delete<{ Params: { id: string } }>('/api/v1/articles/:id/reading-list', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, maxProperties: 0 }, response: { 200: okResponse, 409: errorSchema, ...commonResponses } } }, async (request, reply) => {
    if (await getReadingListBackend(deps.db) !== 'native') return reply.code(409).send(backendChanged(request.id));
    if (await native.removeArticle(request.params.id)) broadcast('article.changed', request.params.id);
    return { ok: true };
  });
  app.get('/api/v1/karakeep', { schema: { response: { 200: { type: 'object', required: ['available'], properties: { available: { type: 'boolean' } } }, ...commonResponses } } }, async () => ({ available: Boolean(deps.karakeep) }));
  app.post<{ Params: { id: string } }>('/api/v1/articles/:id/karakeep', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, maxProperties: 0 }, response: { 202: { type: 'object', required: ['taskId', 'state', 'reused'], properties: { taskId: uuid, state: { type: 'string' }, reused: { type: 'boolean' } } }, 422: errorSchema, ...commonResponses } } }, async (request, reply) => {
    if (!deps.karakeep) return reply.code(503).send(karakeepUnavailable(request.id));
    const result = await deps.karakeep.start(request.params.id);
    if (result.kind === 'not_found') return reply.code(404).send(notFound(request.id));
    if (result.kind === 'invalid_url') return reply.code(422).send(invalidUrl(request.id));
    if (result.markedRead) broadcast('article.changed', request.params.id);
    return reply.code(202).send({ taskId: result.task.id, state: result.task.state, reused: result.reused });
  });
}
