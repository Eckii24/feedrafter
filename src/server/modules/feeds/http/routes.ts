import type { FastifyInstance } from 'fastify';
import { ImportStore } from '../infra/import-store.js';
import { sourceIconUrl } from '../../catalog/index.js';
import { TaskStore } from '../../../kernel/queue/task-store.js';
import type pg from 'pg';
import type { Database } from '../../../kernel/db/client.js';
import type { ImportJobs } from '../infra/import-jobs.js';
import type { SourceIcons } from '../infra/source-icon-store.js';
import { notFound, type EventHub } from '../../../kernel/http/plumbing.js';
import { commonResponses, errorSchema, idParams, nullableString, runDto, runSchema, uuid } from '../../../kernel/http/schemas.js';
import { listSourceNames } from '../infra/source-names.js';
import { Type } from 'typebox';
import { bindReadOperation } from '../../../kernel/http/operations.js';
import { defineReadOperation, noInput, type ReadOperation } from '../../../kernel/operations.js';

const settingsSchema = { type: 'object', required: ['importEnabled', 'importIntervalSeconds', 'nextImportAt', 'freshrssMarkRead'], properties: { importEnabled: { type: 'boolean' }, importIntervalSeconds: { type: 'integer' }, nextImportAt: nullableString, freshrssMarkRead: { type: 'boolean' } } } as const;
const importSettingsBody = (row: { importEnabled: boolean; importIntervalSeconds: number; nextImportAt: Date | null; freshrssMarkRead: boolean }) =>
  ({ importEnabled: row.importEnabled, importIntervalSeconds: row.importIntervalSeconds, nextImportAt: row.nextImportAt?.toISOString() ?? null, freshrssMarkRead: row.freshrssMarkRead });
export type FeedRouteDependencies = {
  db: Database; pool: pg.Pool;
  /** Import start for the configured FreshRSS context; absent until the queue is attached or without FreshRSS. */
  imports?: { jobs: ImportJobs; contextId: string };
  icons?: Pick<SourceIcons, 'get'>;
};

/** Feed sources and icons, import runs and import settings. Returns its read operations. */
export function registerFeedRoutes(app: FastifyInstance, deps: FeedRouteDependencies, events: EventHub): ReadOperation[] {
  const { send, broadcast } = events;
  const imports = new ImportStore(deps.db); const tasks = new TaskStore(deps.db);
  // Readable source names for the reader's filter and labels (no permission data).
  const listSources = defineReadOperation({
    name: 'feeds.listSources', description: 'List the feed sources (up to 1000, by title) with their IDs and icon URLs.',
    input: noInput, output: Type.Unsafe<{ items: { id: string; title: string | null; iconUrl: string | null }[] }>({ type: 'object', required: ['items'], properties: { items: { type: 'array', items: { type: 'object', required: ['id', 'title', 'iconUrl'], properties: { id: uuid, title: nullableString, iconUrl: nullableString } } } } }),
  }, async () => ({ items: (await listSourceNames(deps.pool)).map(row => ({ id: row.id, title: row.title, iconUrl: sourceIconUrl(row.id, row.icon_key) })) }));
  bindReadOperation(app, '/api/v1/sources', 'none', listSources);
  // Cached FreshRSS favicon; the advertised icon URL is never requested, only the configured FreshRSS host.
  app.get<{ Params: { id: string } }>('/api/v1/sources/:id/icon', { schema: { params: idParams, response: { 400: errorSchema, 403: errorSchema, 404: errorSchema, 500: errorSchema } } }, async (request, reply) => {
    const icon = await deps.icons?.get(request.params.id);
    if (!icon) return reply.header('cache-control', 'no-store').code(404).send(notFound(request.id));
    return reply.type(icon.contentType).header('x-content-type-options', 'nosniff').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox").header('cache-control', 'private, max-age=86400').send(icon.bytes);
  });
  app.post('/api/v1/pipeline/runs', { schema: { body: { type: 'object', additionalProperties: false }, response: { 202: { type: 'object', required: ['runId', 'state', 'reused'], properties: { runId: uuid, state: { type: 'string' }, reused: { type: 'boolean' } } }, ...commonResponses } } }, async (request, reply) => {
    if (!deps.imports) return reply.code(503).send({ error: { code: 'IMPORT_UNAVAILABLE', message: 'Import unavailable', requestId: request.id } });
    const result = await deps.imports.jobs.startImport(deps.imports.contextId);
    // The only immediate activity message: the user's own import start, not a per-task event.
    send({ type: 'activity.changed', articleIds: [] });
    return reply.code(202).send({ runId: result.run.id, state: result.run.status, reused: result.reused });
  });
  app.get<{ Params: { id: string } }>('/api/v1/pipeline/runs/:id', { schema: { params: idParams, response: { 200: runSchema, ...commonResponses } } }, async (request, reply) => { const row = await tasks.getRun(request.params.id); return row ? runDto(row) : reply.code(404).send(notFound(request.id)); });
  app.get('/api/v1/settings/import', { schema: { response: { 200: settingsSchema, ...commonResponses } } }, async () => importSettingsBody(await imports.getSettings()));
  app.patch<{ Body: { importEnabled?: boolean; importIntervalSeconds?: number; freshrssMarkRead?: boolean } }>('/api/v1/settings/import', { schema: { body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { importEnabled: { type: 'boolean' }, importIntervalSeconds: { type: 'integer', minimum: 60, maximum: 2147483647 }, freshrssMarkRead: { type: 'boolean' } } }, response: { 200: settingsSchema, ...commonResponses } } }, async request => {
    const row = await imports.patchSettings(request.body, new Date()); broadcast('settings.changed', 'import'); return importSettingsBody(row);
  });
  return [listSources];
}
