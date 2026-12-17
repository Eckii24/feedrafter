import type { FastifyInstance } from 'fastify';
import { OutboxStore } from '../infra/outbox-store.js';
import { ReaderStore, articleDto, articleSchema } from '../../reader/index.js';
import type { SummaryRequests } from '../../summaries/index.js';
import type pg from 'pg';
import type { Database } from '../../../kernel/db/client.js';
import { notFound, type EventHub } from '../../../kernel/http/plumbing.js';
import { commonResponses, idParams, nullableString, uuid } from '../../../kernel/http/schemas.js';

export type OutboxRouteDependencies = {
  db: Database; pool: pg.Pool;
  /** Present when summaries can be generated: marking asks for one, and pick-up waits for it. */
  summaries?: Pick<SummaryRequests, 'request'>;
  /** Asks for the article's text when it has none yet (the same preparation a new bookmark gets). */
  prepareBookmark?: (articleId: string) => Promise<void>;
};

const contentSchema = { type: 'object', required: ['status', 'text', 'formattedText', 'quality', 'limitation', 'failureCode', 'sourceUrl', 'capturedAt'], properties: {
  status: { enum: ['missing', 'limited', 'available'] }, text: { ...nullableString, description: 'Raw text' }, formattedText: { ...nullableString, description: 'Markdown-formatted text of the same revision (bookmarked articles), if any' },
  quality: nullableString, limitation: nullableString, failureCode: nullableString, sourceUrl: nullableString, capturedAt: nullableString } } as const;
const summarySchema = { type: 'object', required: ['status', 'text', 'failureCode'], properties: {
  status: { enum: ['missing', 'limited', 'available'], description: 'limited: made from older or incomplete text' },
  text: { ...nullableString, description: 'Markdown summary' }, failureCode: { ...nullableString, description: 'Why the summary requested for this marking failed' } } } as const;
const itemSchema = { type: 'object', required: ['id', 'url', 'title', 'sourceId', 'sourceTitle', 'author', 'publishedAt', 'importedAt', 'kind', 'markedAt', 'content', 'summary'], properties: {
  id: uuid, url: nullableString, title: nullableString, sourceId: nullableString, sourceTitle: nullableString, author: nullableString, publishedAt: nullableString,
  importedAt: { type: 'string' }, kind: { enum: ['article', 'video'] }, markedAt: { type: 'string' }, content: contentSchema, summary: summarySchema } } as const;

/** Outbox ("Weitergeben"): mark articles, let an external system pick them up with their summary, and acknowledge them. */
export function registerOutboxRoutes(app: FastifyInstance, deps: OutboxRouteDependencies, events: EventHub) {
  const { broadcast } = events;
  const reader = new ReaderStore(deps.db); const outbox = new OutboxStore(deps.pool);
  app.put<{ Params: { id: string }; Body: { marked: boolean } }>('/api/v1/articles/:id/outbox', { schema: {
    params: idParams, body: { type: 'object', additionalProperties: false, required: ['marked'], properties: { marked: { type: 'boolean' } } },
    response: { 200: articleSchema, ...commonResponses },
  } }, async (request, reply) => {
    const state = await outbox.mark(request.params.id, request.body.marked);
    if (state === 'not_found') return reply.code(404).send(notFound(request.id));
    if (state === 'marked') {
      // Best effort: the worker sweep asks again for anything this misses.
      try {
        const result = await deps.summaries?.request(request.params.id, { onlyIfNoSummary: true });
        if (result?.kind === 'content_missing') await deps.prepareBookmark?.(request.params.id);
      } catch { app.log.warn('Summary for an outbox article could not be requested'); }
    }
    const row = await reader.getArticle(request.params.id);
    if (!row) return reply.code(404).send(notFound(request.id));
    broadcast('article.changed', row.id); return articleDto(row);
  });
  app.get<{ Querystring: { limit: number; cursor?: string; readingList?: boolean; read: 'read' | 'unread' | 'all' } }>('/api/v1/outbox', { schema: {
    querystring: { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 }, cursor: { type: 'string', minLength: 1, maxLength: 1024 },
      readingList: { type: 'boolean', description: 'true: only bookmarked articles; false: only articles without a bookmark' },
      read: { enum: ['read', 'unread', 'all'], default: 'all', description: 'Only read or unread articles; all: no filter' } } },
    response: { 200: { type: 'object', required: ['items', 'nextCursor', 'waiting'], properties: {
      items: { type: 'array', items: itemSchema }, nextCursor: nullableString,
      waiting: { type: 'integer', description: 'Marked articles held back until their summary is done' },
    } }, ...commonResponses },
  } }, async request => outbox.list(request.query.limit, request.query.cursor, Boolean(deps.summaries), { readingList: request.query.readingList, read: request.query.read }));
  app.post<{ Body: { articleId: string; markedAt: string; summaryText: string } }>('/api/v1/outbox/conditional-acknowledgements', { schema: {
    body: { type: 'object', additionalProperties: false, required: ['articleId', 'markedAt', 'summaryText'], properties: {
      articleId: uuid, markedAt: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{6}Z$' },
      summaryText: { type: 'string', minLength: 1, maxLength: 500000 },
    } },
    response: { 200: { type: 'object', required: ['status'], properties: { status: { enum: ['confirmed', 'already_confirmed', 'not_found', 'not_marked', 'stale', 'not_bookmarked', 'summary_changed'] } } }, ...commonResponses },
  } }, async request => {
    const result = await outbox.acknowledgeConditional(request.body.articleId, request.body.markedAt, request.body.summaryText);
    if (result.status === 'confirmed') broadcast('article.changed', request.body.articleId);
    return result;
  });
  app.post<{ Body: { articleIds: string[] } }>('/api/v1/outbox/acknowledgements', { schema: {
    body: { type: 'object', additionalProperties: false, required: ['articleIds'], properties: { articleIds: { type: 'array', minItems: 1, maxItems: 100, items: uuid } } },
    response: { 200: { type: 'object', required: ['confirmed', 'alreadyConfirmed', 'rejected'], properties: { confirmed: { type: 'array', items: uuid }, alreadyConfirmed: { type: 'array', items: uuid },
      rejected: { type: 'array', items: { type: 'object', required: ['id', 'code'], properties: { id: uuid, code: { enum: ['NOT_FOUND', 'NOT_MARKED'] } } } } } }, ...commonResponses },
  } }, async request => {
    const result = await outbox.acknowledge(request.body.articleIds);
    for (const id of result.confirmed) broadcast('article.changed', id);
    return result;
  });
}
