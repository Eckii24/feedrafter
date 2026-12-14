import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { readPublishedContent } from '../infra/article-content-reads.js';

/** Only published article_contents is readable; transient task results and source URLs are excluded. */
export function registerArticleContentRoute(app: FastifyInstance, pool: pg.Pool) {
  app.get<{ Params: { id: string } }>('/api/v1/articles/:id/content', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      response: { 200: { oneOf: [
        { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { const: 'missing' } } },
        { type: 'object', additionalProperties: false, required: ['status', 'text', 'revision', 'quality', 'limitation', 'capturedAt'], properties: {
          status: { enum: ['available', 'outdated'] }, text: { type: 'string' }, revision: { type: 'integer', minimum: 1 },
          quality: { type: 'string' }, limitation: { type: ['string', 'null'] }, capturedAt: { type: 'string', format: 'date-time' },
          formatted: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['text', 'current', 'completedAt', 'model'], properties: {
            text: { type: 'string' }, current: { type: 'boolean', description: 'Made from the current content revision' },
            completedAt: { type: 'string', format: 'date-time' }, model: { type: ['string', 'null'] },
          } }], description: 'Markdown formatting of the text (bookmarked articles)' },
          formatting: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['state', 'errorCode'], properties: { state: { type: 'string' }, errorCode: { type: ['string', 'null'] } } }],
            description: 'Latest formatting request' },
        } },
      ] } },
    },
  }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const row = await readPublishedContent(pool, request.params.id);
    if (!row) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found', requestId: request.id } });
    if (row.revision === null) return { status: 'missing' };
    const formatted = row.formatted_text === null ? null : { text: row.formatted_text, current: row.formatted_revision === row.article_revision, completedAt: row.formatted_at!.toISOString(), model: row.formatted_model };
    const formatting = row.format_state === null ? null : { state: row.format_state, errorCode: row.format_error };
    return { status: row.revision === row.article_revision ? 'available' : 'outdated', text: row.text, revision: row.revision, quality: row.quality, limitation: row.limitation, capturedAt: row.captured_at!.toISOString(), formatted, formatting };
  });
}
