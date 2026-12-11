import type { FastifyInstance } from 'fastify';
import { MailStore } from '../../adapters/postgres/mail-store.js';
import { ReaderStore } from '../../adapters/postgres/reader-store.js';
import type { HttpDependencies } from '../app.js';
import { notFound, type EventHub } from '../../kernel/http/plumbing.js';
import { articleDto, articleSchema } from '../article-schema.js';
import { commonResponses, errorSchema, idParams, nullableString, uuid } from '../../kernel/http/schemas.js';

const mailContentSchema = { type: 'object', required: ['status', 'text', 'quality', 'limitation', 'failureCode', 'sourceUrl', 'capturedAt'], properties: { status: { enum: ['missing', 'limited', 'available'] }, text: nullableString, quality: nullableString, limitation: nullableString, failureCode: nullableString, sourceUrl: nullableString, capturedAt: nullableString } } as const;
const missingContentSchema = { type: 'object', required: ['status', 'text'], properties: { status: { const: 'missing' }, text: { type: 'null' } } } as const;
const mailItemSchema = { type: 'object', required: ['id', 'url', 'title', 'sourceId', 'sourceTitle', 'author', 'publishedAt', 'importedAt', 'kind', 'selectedAt', 'content', 'transcript', 'summary'], properties: { id: uuid, url: nullableString, title: nullableString, sourceId: nullableString, sourceTitle: nullableString, author: nullableString, publishedAt: nullableString, importedAt: { type: 'string' }, kind: { enum: ['article', 'video'] }, selectedAt: { type: 'string' }, content: mailContentSchema, transcript: missingContentSchema, summary: { oneOf: [missingContentSchema, { type: 'object', required: ['status', 'text'], properties: { status: { enum: ['available', 'limited'] }, text: { type: 'string' } } }] } } } as const;
/** Mail selection, the mail queue and delivery acknowledgements. */
export function registerMailRoutes(app: FastifyInstance, deps: HttpDependencies, events: EventHub) {
  const { broadcast } = events;
  const reader = new ReaderStore(deps.db); const mail = new MailStore(deps.pool);
  app.put<{ Params: { id: string }; Body: { selected: boolean } }>('/api/v1/articles/:id/mail-selection', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['selected'], properties: { selected: { type: 'boolean' } } }, response: { 200: articleSchema, 409: errorSchema, ...commonResponses } } }, async (request, reply) => {
    const result = await mail.select(request.params.id, request.body.selected);
    if (result === 'not_found') return reply.code(404).send(notFound(request.id));
    if (result === 'sent') return reply.code(409).send({ error: { code: 'MAIL_ALREADY_SENT', message: 'Mail already sent', requestId: request.id } });
    const row = await reader.getArticle(request.params.id);
    if (!row) return reply.code(404).send(notFound(request.id));
    broadcast('article.changed', row.id); return articleDto(row);
  });
  app.get<{ Querystring: { limit: number; cursor?: string } }>('/api/v1/mail-queue', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 }, cursor: { type: 'string', minLength: 1, maxLength: 1024 } } }, response: { 200: { type: 'object', required: ['items', 'nextCursor'], properties: { items: { type: 'array', items: mailItemSchema }, nextCursor: nullableString } }, ...commonResponses } } }, async request => mail.list(request.query.limit, request.query.cursor));
  app.post<{ Body: { articleIds: string[] } }>('/api/v1/mail-queue/acknowledgements', { schema: { body: { type: 'object', additionalProperties: false, required: ['articleIds'], properties: { articleIds: { type: 'array', minItems: 1, maxItems: 100, items: uuid } } }, response: { 200: { type: 'object', required: ['confirmed', 'alreadyConfirmed', 'rejected'], properties: { confirmed: { type: 'array', items: uuid }, alreadyConfirmed: { type: 'array', items: uuid }, rejected: { type: 'array', items: { type: 'object', required: ['id', 'code'], properties: { id: uuid, code: { enum: ['NOT_FOUND', 'NOT_SELECTED'] } } } } } }, ...commonResponses } } }, async request => {
    const result = await mail.acknowledge(request.body.articleIds);
    for (const id of result.confirmed) broadcast('article.changed', id);
    return result;
  });
}
