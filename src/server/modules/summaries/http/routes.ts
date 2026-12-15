import type { FastifyInstance } from 'fastify';
import type { Database } from '../../../kernel/db/client.js';
import { SummarySettings, type SummaryRequests } from '../infra/summary-jobs.js';
import { SummaryStore } from '../infra/summary-store.js';
import { FormattingSettingsStore } from '../infra/formatting-jobs.js';
import { MAX_FORMATTING_PROMPT } from '../../../../shared/formatting.js';
import { MAX_SUMMARY_PROMPT } from '../../../../shared/summaries.js';
import { notFound } from '../../../kernel/http/plumbing.js';
import { commonResponses, idParams, nullableString, uuid } from '../../../kernel/http/schemas.js';

// Latest request (null when none): a running request never hides an older saved summary.
const summaryRequestSchema = { oneOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['taskId', 'state', 'errorCode', 'updatedAt'], properties: { taskId: { type: 'string', format: 'uuid' }, state: { type: 'string' }, errorCode: nullableString, updatedAt: { type: 'string', format: 'date-time' } } }] } as const;
const summarySchema = { oneOf: [
  { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { const: 'missing' }, request: summaryRequestSchema } },
  ...(['current', 'limited', 'outdated'] as const).map(status => ({ type: 'object', additionalProperties: false, required: ['status', 'text', 'contentRevision', 'limitation', 'completedAt'], properties: { status: { const: status }, text: { type: 'string' }, contentRevision: { type: 'integer', minimum: 1 }, limitation: status === 'current' ? { type: 'null' } : status === 'limited' ? { type: 'string' } : nullableString, completedAt: { type: 'string', format: 'date-time' }, model: nullableString, request: summaryRequestSchema } })),
] } as const;
export type SummaryRouteDependencies = {
  db: Database;
  /** Explicit summary requests; absent until the queue is attached or while the summary role is mapped elsewhere. */
  summaries?: Pick<SummaryRequests, 'request'>;
};

/** Saved summary, explicit summary request and the summary prompt setting. */
export function registerSummaryRoutes(app: FastifyInstance, deps: SummaryRouteDependencies) {
  const summaries = new SummaryStore(deps.db); const summarySettings = new SummarySettings(deps.db);
  app.get<{ Params: { id: string } }>('/api/v1/articles/:id/summary', { schema: { params: idParams, response: { 200: summarySchema, ...commonResponses } } }, async (request, reply) => (await summaries.getForReader(request.params.id)) ?? reply.code(404).send(notFound(request.id)));
  // This route requests an interactive summary. Automatic requests use their own worker flow.
  app.post<{ Params: { id: string }; Body: { confirmRetry?: boolean } }>('/api/v1/articles/:id/summary', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, properties: { confirmRetry: { type: 'boolean' } } }, response: {
    202: { type: 'object', required: ['kind', 'taskId'], properties: { kind: { enum: ['started', 'already_running'] }, taskId: uuid } },
    409: { type: 'object', required: ['kind'], properties: { kind: { enum: ['confirmation_required', 'content_missing'] }, taskId: uuid } }, ...commonResponses } } }, async (request, reply) => {
    if (!deps.summaries) return reply.code(503).send({ error: { code: 'SUMMARY_UNAVAILABLE', message: 'Summary generation unavailable', requestId: request.id } });
    const result = await deps.summaries.request(request.params.id, { confirmRetry: request.body?.confirmRetry === true });
    if (result.kind === 'not_found') return reply.code(404).send(notFound(request.id));
    if (result.kind === 'content_missing') return reply.code(409).send({ kind: 'content_missing' });
    if (result.kind === 'confirmation_required') return reply.code(409).send({ kind: 'confirmation_required', taskId: result.taskId });
    return reply.code(202).send(result);
  });
  const summarySettingsSchema = { type: 'object', additionalProperties: false, required: ['prompt', 'defaultPrompt'], properties: { prompt: { type: 'string' }, defaultPrompt: { type: 'string' } } } as const;
  // Formatting of bookmarked articles: editable instructions and faithfulness thresholds; the worker reads them per request.
  const formattingSettings = new FormattingSettingsStore(deps.db);
  const share = (min: number, max: number) => ({ type: 'number', minimum: min, maximum: max }) as const;
  const thresholdProps = { kept: share(0.5, 1), keptTranscript: share(0.5, 1), added: share(0, 0.5) } as const;
  const formattingSchema = { type: 'object', required: ['prompt', 'defaultPrompt', 'custom', 'kept', 'keptTranscript', 'added', 'defaults'], properties: {
    prompt: { type: 'string' }, defaultPrompt: { type: 'string' }, custom: { type: 'boolean', description: 'false: the built-in instructions' }, ...thresholdProps,
    defaults: { type: 'object', required: ['kept', 'keptTranscript', 'added'], properties: thresholdProps },
  } } as const;
  app.get('/api/v1/settings/formatting', { schema: { response: { 200: formattingSchema, ...commonResponses } } }, async () => formattingSettings.get());
  app.put<{ Body: { prompt: string | null; kept: number; keptTranscript: number; added: number } }>('/api/v1/settings/formatting', { schema: {
    body: { type: 'object', additionalProperties: false, required: ['prompt', 'kept', 'keptTranscript', 'added'], properties: { prompt: { anyOf: [{ type: 'null' }, { type: 'string', minLength: 1, maxLength: MAX_FORMATTING_PROMPT }] }, ...thresholdProps } },
    response: { 200: formattingSchema, ...commonResponses },
  } }, async (request, reply) => {
    try { return await formattingSettings.set(request.body); }
    catch (error) { if (error instanceof RangeError) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: error.message, requestId: request.id } }); throw error; }
  });
  app.get('/api/v1/settings/summary', { schema: { response: { 200: summarySettingsSchema, ...commonResponses } } }, async () => summarySettings.get());
  app.put<{ Body: { prompt: string } }>('/api/v1/settings/summary', { schema: { body: { type: 'object', additionalProperties: false, required: ['prompt'], properties: { prompt: { type: 'string', minLength: 1, maxLength: MAX_SUMMARY_PROMPT } } }, response: { 200: summarySettingsSchema, ...commonResponses } } }, async (request, reply) => {
    try { return await summarySettings.set(request.body.prompt); }
    catch (error) { if (error instanceof RangeError) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } }); throw error; }
  });
}
