import type { FastifyInstance } from 'fastify';
import type pg from 'pg';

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
        } },
      ] } },
    },
  }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const result = await pool.query<{ revision: number | null; article_revision: number; text: string | null; quality: string | null; limitation: string | null; captured_at: Date | null }>(
      'select a.content_revision as article_revision, c.revision, c.text, c.quality, c.limitation, c.captured_at from articles a left join article_contents c on c.article_id = a.id where a.id = $1', [request.params.id],
    );
    const row = result.rows[0];
    if (!row) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found', requestId: request.id } });
    if (row.revision === null) return { status: 'missing' };
    return { status: row.revision === row.article_revision ? 'available' : 'outdated', text: row.text, revision: row.revision, quality: row.quality, limitation: row.limitation, capturedAt: row.captured_at!.toISOString() };
  });
}
