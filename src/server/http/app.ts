import Fastify from 'fastify';
import swagger from '@fastify/swagger';
import fastifyStatic from '@fastify/static';
import { resolve } from 'node:path';
import { registerArticleContentRoute } from './article-content.js';
import { registerBudgetRoutes, type BucketCeilings } from './budgets.js';
import { registerModelRoutes } from './models.js';
import { SummarySettings, type SummaryRequests } from '../adapters/postgres/summary-jobs.js';
import { readActivity } from '../adapters/postgres/activity-store.js';
import { MAX_SUMMARY_PROMPT } from '../../shared/summaries.js';
import { listReaderArticles, listReaderGroups, InvalidCursor, MAX_READER_GROUPS, type ReaderQuery } from '../adapters/postgres/reader-query.js';
import { groupByValues, groupKeyPattern, scoreColorPattern, validColors, validThresholds, type GroupBy, type ScoreThresholds } from '../../shared/grouping.js';
import { ReaderStore } from '../adapters/postgres/reader-store.js';
import { SummaryStore } from '../adapters/postgres/summary-store.js';
import { ScoreReaderStore } from '../adapters/postgres/score-reader-store.js';
import { CatalogStore, CatalogCollision } from '../adapters/postgres/catalog-store.js';
import { fallbackCategoryId, normalizeTagLabel } from '../../shared/taxonomy.js';
import type { ScoreDefinitionInput } from '../../shared/scores.js';
import { PreferenceStore, type FeedbackTarget } from '../adapters/postgres/preference-store.js';
import { tagCleanupGroups } from '../adapters/postgres/tag-cleanup.js';
import { TagMergeStore } from '../adapters/postgres/tag-merge-store.js';
import { TagPolicyStore } from '../adapters/postgres/tag-policy-store.js';
import { TAG_POLICY_BOUNDS, type TagPolicy } from '../../shared/tag-policy.js';
import { PreferenceAdminStore, type PreferenceKind, type PreferenceQuery } from '../adapters/postgres/preference-admin-store.js';
import { ReaderSettingsStore, readScoreColors, writeScoreColors, type ReaderSettings } from '../adapters/postgres/reader-settings-store.js';
import { ReaderViewStore, MAX_READER_VIEWS, type ReaderViewFilters } from '../adapters/postgres/reader-view-store.js';
import { sourceIconUrl, type SourceIcons } from '../adapters/postgres/source-icon-store.js';
import { SourcePermissionStore } from '../adapters/postgres/source-permission-store.js';
import { MAX_SOURCE_DEFAULT_TAGS, SourceDefaultsStore } from '../adapters/postgres/source-defaults-store.js';
import { normalizePermissionHost } from '../domain/source-permission.js';
import type { VoteValue } from '../domain/preferences.js';
import { SIGNAL_WEIGHT_KEYS, type SignalWeights } from '../../shared/preferences.js';
import { MailStore } from '../adapters/postgres/mail-store.js';
import { ImportStore } from '../adapters/postgres/import-store.js';
import { TaskStore } from '../adapters/postgres/task-store.js';
import { UsageStore } from '../adapters/postgres/usage-store.js';
import type { Database } from '../adapters/postgres/client.js';
import type { ImportJobs } from '../adapters/postgres/import-jobs.js';
import type { KarakeepJobs } from '../adapters/postgres/karakeep-jobs.js';
import type { ScoreAdmission } from '../adapters/postgres/score-admission.js';
import { WORKER_NAME } from '../adapters/postgres/worker-heartbeat.js';
import { latestMigrationVersion } from '../adapters/postgres/migrate.js';
import type { ArticleJobs, ReclassifyScope } from '../adapters/postgres/article-jobs.js';
import type { ExplicitEnqueueResult } from '../adapters/postgres/explicit-article-processing.js';
import type pg from 'pg';

export interface HttpDependencies { db: Database; pool: pg.Pool; origin: string; /** Further exact browser origins accepted besides `origin`. */ extraOrigins?: string[]; trustedProxies: string[]; /** Emergency ceilings from the server environment, shown read-only next to the saved budgets. */ serverCeilings?: BucketCeilings; /** False when the worker runs no local processing, so no model role is used; absent means true. */ localProcessingEnabled?: boolean; imports?: { jobs: ImportJobs; contextId: string }; karakeep?: KarakeepJobs; scoreAdmission?: ScoreAdmission; retryScore?: ScoreAdmission['retryFailed']; retryPipeline?: (articleId: string, failedTaskId: string) => ReturnType<ArticleJobs['retryFailedPipeline']>; reclassify?: (articleId: string, scope?: ReclassifyScope) => ReturnType<ArticleJobs['reclassify']>; processArticles?: (ids: readonly string[]) => Promise<ExplicitEnqueueResult[]>; retryPreparation?: (attempts: readonly { articleId: string; failedTaskId: string }[]) => Promise<ExplicitEnqueueResult[]>; summaries?: Pick<SummaryRequests, 'request'>; icons?: Pick<SourceIcons, 'get'> }
const uuid = { type: 'string', format: 'uuid' } as const;
const uuidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
/** Comma-separated list of up to 50 UUIDs; a single UUID is the one-element list. */
const uuidList = (description: string) => ({ type: 'string', maxLength: 50 * 37, pattern: `^${uuidPattern}(,${uuidPattern}){0,49}$`, description } as const);
const idParams = { type: 'object', additionalProperties: false, required: ['id'], properties: { id: uuid } } as const;
const errorSchema = { type: 'object', required: ['error'], properties: { error: { type: 'object', required: ['code', 'message', 'requestId'], properties: { code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string' } } } } } as const;
const commonResponses = { 400: errorSchema, 403: errorSchema, 404: errorSchema, 503: errorSchema };
const nullableString = { type: ['string', 'null'] };
const catalogLabel = { type: 'string', description: 'After normalization, 1–200 characters; must not contain NUL.' } as const;
const catalogCreateBody = { type: 'object', additionalProperties: false, required: ['label'], properties: { label: catalogLabel } } as const;
const catalogPatchBody = { oneOf: [catalogCreateBody, { type: 'object', additionalProperties: false, required: ['archived'], properties: { archived: { const: true } } }] } as const;
const scoreTextFields = { name: 200, description: 2000, prompt: 10000 } as const;
const scoreBooleanFields = ['active', 'includeTitle', 'includeContent', 'includeCategory', 'includeTagWeights', 'includeSourceWeight', 'includeCategoryWeight', 'invertColors'] as const;
const scoreProperties = { name: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' }, description: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S' }, prompt: { type: 'string', minLength: 1, maxLength: 10000, pattern: '\\S' }, autoSummaryMinScore: { type: ['number', 'null'], minimum: 0, maximum: 100 }, ...Object.fromEntries(scoreBooleanFields.map(key => [key, { type: 'boolean' }])) };
// autoSummaryMinScore (null), includeCategoryWeight and invertColors (false) are optional on creation so clients written before them keep working.
const scoreBody = { type: 'object', additionalProperties: false, required: Object.keys(scoreProperties).filter(key => !['autoSummaryMinScore', 'includeCategoryWeight', 'invertColors'].includes(key)), properties: scoreProperties };
const scorePatchBody = { type: 'object', additionalProperties: false, minProperties: 1, properties: scoreProperties };
const scoreRecord = { type: 'object', required: ['id', ...Object.keys(scoreProperties), 'deletedAt'], properties: { id: uuid, ...scoreProperties, name: { type: 'string' }, description: { type: 'string' }, prompt: { type: 'string' }, deletedAt: nullableString } };
const catalogRecord = (kind: 'categories' | 'tags') => ({ type: 'object', required: kind === 'tags' ? ['id', 'label', 'key', 'archivedAt'] : ['id', 'label', 'archivedAt'], properties: { id: uuid, label: { type: 'string' }, ...(kind === 'tags' ? { key: { type: 'string' } } : {}), archivedAt: nullableString } });
const articleSchema = { type: 'object', required: ['id', 'contextId', 'freshrssId', 'sourceId', 'title', 'url', 'author', 'publishedAt', 'importedAt', 'kind', 'isRead', 'isFavorite', 'mailState', 'scoreValue', 'preparation'], properties: {
  id: uuid, contextId: uuid, freshrssId: { type: 'string' }, sourceId: { type: ['string', 'null'] }, title: nullableString, url: nullableString, author: nullableString,
  publishedAt: nullableString, importedAt: { type: 'string' }, kind: { enum: ['article', 'video'] }, isRead: { type: 'boolean' }, isFavorite: { type: 'boolean' }, mailState: { enum: ['not_selected', 'selected', 'sent'] }, scoreValue: { type: ['number', 'null'], description: 'Selected score value for score sorting; null when absent or no score selected' }, preparation: { const: 'unavailable' },
} } as const;
const scoreResultItem = { type: 'object', additionalProperties: false, required: ['scoreTargetId', 'name', 'active', 'deleted', 'value', 'calculatedAt', 'contentRevision', 'assignmentRevision', 'stale', 'condensed', 'limited', 'latestTask'], properties: {
  scoreTargetId: uuid, name: { type: 'string' }, active: { type: 'boolean' }, deleted: { type: 'boolean' },
  value: { type: ['number', 'null'] }, calculatedAt: nullableString, contentRevision: { type: ['integer', 'null'] }, assignmentRevision: { type: ['integer', 'null'] },
  model: nullableString, tagsUnavailable: { type: ['boolean', 'null'] },
  stale: { type: ['boolean', 'null'] }, condensed: { type: ['boolean', 'null'] }, limited: { type: ['boolean', 'null'] },
  latestTask: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['generation', 'state', 'errorCode'], properties: { generation: { type: 'integer' }, state: { type: 'string' }, errorCode: nullableString } }] },
} } as const;
// Latest explicit request (null when none): a running request never hides an older saved summary.
const summaryRequestSchema = { oneOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['taskId', 'state', 'errorCode', 'updatedAt'], properties: { taskId: { type: 'string', format: 'uuid' }, state: { type: 'string' }, errorCode: nullableString, updatedAt: { type: 'string', format: 'date-time' } } }] } as const;
const summarySchema = { oneOf: [
  { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { const: 'missing' }, request: summaryRequestSchema } },
  ...(['current', 'limited', 'outdated'] as const).map(status => ({ type: 'object', additionalProperties: false, required: ['status', 'text', 'contentRevision', 'limitation', 'completedAt'], properties: { status: { const: status }, text: { type: 'string' }, contentRevision: { type: 'integer', minimum: 1 }, limitation: status === 'current' ? { type: 'null' } : status === 'limited' ? { type: 'string' } : nullableString, completedAt: { type: 'string', format: 'date-time' }, model: nullableString, request: summaryRequestSchema } })),
] } as const;
const mailContentSchema = { type: 'object', required: ['status', 'text', 'quality', 'limitation', 'failureCode', 'sourceUrl', 'capturedAt'], properties: { status: { enum: ['missing', 'limited', 'available'] }, text: nullableString, quality: nullableString, limitation: nullableString, failureCode: nullableString, sourceUrl: nullableString, capturedAt: nullableString } } as const;
const missingContentSchema = { type: 'object', required: ['status', 'text'], properties: { status: { const: 'missing' }, text: { type: 'null' } } } as const;
const mailItemSchema = { type: 'object', required: ['id', 'url', 'title', 'sourceId', 'sourceTitle', 'author', 'publishedAt', 'importedAt', 'kind', 'selectedAt', 'content', 'transcript', 'summary'], properties: { id: uuid, url: nullableString, title: nullableString, sourceId: nullableString, sourceTitle: nullableString, author: nullableString, publishedAt: nullableString, importedAt: { type: 'string' }, kind: { enum: ['article', 'video'] }, selectedAt: { type: 'string' }, content: mailContentSchema, transcript: missingContentSchema, summary: { oneOf: [missingContentSchema, { type: 'object', required: ['status', 'text'], properties: { status: { enum: ['available', 'limited'] }, text: { type: 'string' } } }] } } } as const;
const runSchema = { type: 'object', required: ['id', 'contextId', 'status', 'phase', 'fetchedCount', 'confirmedCount', 'pendingCount', 'startedAt', 'endedAt', 'errorCode'], properties: {
  id: uuid, contextId: uuid, status: { type: 'string' }, phase: { type: 'string' }, fetchedCount: { type: 'integer' }, confirmedCount: { type: 'integer' }, pendingCount: { type: 'integer' }, startedAt: { type: 'string' }, endedAt: nullableString, errorCode: nullableString,
} } as const;
const settingsSchema = { type: 'object', required: ['importEnabled', 'importIntervalSeconds', 'nextImportAt', 'freshrssMarkRead'], properties: { importEnabled: { type: 'boolean' }, importIntervalSeconds: { type: 'integer' }, nextImportAt: nullableString, freshrssMarkRead: { type: 'boolean' } } } as const;
const importSettingsBody = (row: { importEnabled: boolean; importIntervalSeconds: number; nextImportAt: Date | null; freshrssMarkRead: boolean }) =>
  ({ importEnabled: row.importEnabled, importIntervalSeconds: row.importIntervalSeconds, nextImportAt: row.nextImportAt?.toISOString() ?? null, freshrssMarkRead: row.freshrssMarkRead });
const categoryRef = { type: 'object', required: ['id', 'label'], properties: { id: uuid, label: { type: 'string' } } } as const;
const articleReadSchema = { ...articleSchema, required: [...articleSchema.required, 'hasSummary', 'hasFeedback', 'karakeepState'], properties: { ...articleSchema.properties, karakeepState: { enum: ['none', 'pending', 'saved', 'uncertain'], description: 'Karakeep request of the article: none, queued/running, confirmed saved, or needs a manual check' }, hasFeedback: { type: 'boolean', description: 'At least one saved non-neutral vote on a tag, the source or a category (current or detached)' }, hasSummary: { type: 'boolean', description: 'A saved summary exists, even if it is limited or outdated' } } } as const;
const articleListItemSchema = { ...articleReadSchema, required: [...articleReadSchema.required, 'category'], properties: { ...articleReadSchema.properties, category: { oneOf: [{ type: 'null' }, categoryRef] } } } as const;
const catalogRefSchema = { type: 'object', required: ['id', 'label', 'archivedAt'], properties: { id: uuid, label: { type: 'string' }, archivedAt: nullableString } } as const;
const sourceDefaultsItemSchema = { type: 'object', required: ['id', 'title', 'iconUrl', 'articleCount', 'unreadCount', 'defaultCategory', 'defaultTags', 'manualOffset'], properties: { id: uuid, title: nullableString, iconUrl: nullableString, articleCount: { type: 'integer' }, unreadCount: { type: 'integer' }, defaultCategory: { oneOf: [{ type: 'null' }, catalogRefSchema] }, defaultTags: { type: 'array', maxItems: MAX_SOURCE_DEFAULT_TAGS, items: catalogRefSchema }, manualOffset: { type: 'number' } } } as const;
const sourceDefaultsBody = { type: 'object', additionalProperties: false, required: ['categoryId', 'tagIds'], properties: { categoryId: { type: ['string', 'null'], format: 'uuid' }, tagIds: { type: 'array', maxItems: MAX_SOURCE_DEFAULT_TAGS, uniqueItems: true, items: uuid } } } as const;
function articleDto(row: NonNullable<Awaited<ReturnType<ReaderStore['patch']>>>) {
  return { id: row.id, contextId: row.contextId, freshrssId: row.freshrssId, sourceId: row.sourceId, title: row.title, url: row.url, author: row.author, publishedAt: row.publishedAt?.toISOString() ?? null, importedAt: row.importedAt.toISOString(), kind: row.kind, isRead: row.isRead, isFavorite: row.isFavorite, mailState: row.mailState, scoreValue: null, preparation: 'unavailable' };
}
function runDto(row: NonNullable<Awaited<ReturnType<TaskStore['getRun']>>>) {
  return { id: row.id, contextId: row.contextId, status: row.status, phase: row.phase, fetchedCount: row.fetchedCount, confirmedCount: row.confirmedCount, pendingCount: row.pendingCount, startedAt: row.startedAt.toISOString(), endedAt: row.endedAt?.toISOString() ?? null, errorCode: row.errorCode };
}
export async function buildHttpApp(deps: HttpDependencies) {
  // Readiness expects the newest migration shipped with this build (drizzle/ next to dist/ in the image).
  const migrationVersion = latestMigrationVersion();
  const app = Fastify({ logger: false, bodyLimit: 16384, trustProxy: deps.trustedProxies.length ? deps.trustedProxies : false, ajv: { customOptions: { removeAdditional: false } } });
  await app.register(swagger, { openapi: { info: { title: 'Feedrafter API', version: '1.0.0' } } });
  const reader = new ReaderStore(deps.db); const summaries = new SummaryStore(deps.db); const summarySettings = new SummarySettings(deps.db); const preferences = new PreferenceStore(deps.pool); const mail = new MailStore(deps.pool); const imports = new ImportStore(deps.db); const tasks = new TaskStore(deps.db);
  const clients = new Set<import('node:http').ServerResponse>();
  // Worker progress is visible only in the database. Each poll sends at most one activity.changed;
  // articleIds lists changed task articles (import-only changes send none). Clients reload authoritative state.
  let lastTasks: Map<string, { articleId: string; value: string }> | undefined;
  let lastRuns: string | undefined;
  // Without clients nothing is polled. Dropping the last client forgets the snapshot, so the next client
  // starts from a fresh baseline instead of a diff against activity from before it was idle.
  const dropClient = (client: import('node:http').ServerResponse) => {
    clients.delete(client);
    if (clients.size === 0) { lastTasks = undefined; lastRuns = undefined; }
  };
  const send = (payload: object) => {
    const message = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) { if (client.writableLength > 16384 || !client.write(message)) { dropClient(client); client.destroy(); } }
  };
  const broadcast = (type: string, entityId: string) => send({ type, entityId });
  const heartbeat = setInterval(() => { for (const client of clients) { if (client.writableLength > 16384 || !client.write(': heartbeat\n\n')) { dropClient(client); client.destroy(); } } }, 15000); heartbeat.unref();
  const diffActivity = async () => {
    const [tasks, runs] = await Promise.all([
      deps.pool.query<{ id: string; article_id: string; state: string; updated_at: Date }>(`select id, article_id, state, updated_at from processing_tasks
        where action in ('prepare', 'category', 'tags', 'scores', 'summary') and (state in ('waiting_dependency', 'queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input') or updated_at > now() - interval '1 hour')
        order by updated_at desc, id desc limit 500`),
      deps.pool.query('select id, status, phase, fetched_count, confirmed_count, pending_count, error_code from processing_runs order by started_at desc limit 100'),
    ]);
    const next = new Map(tasks.rows.map(row => [row.id, { articleId: row.article_id, value: `${row.state}:${row.updated_at.toISOString()}` }]));
    const runSnapshot = JSON.stringify(runs.rows);
    const previous = lastTasks; const previousRuns = lastRuns;
    lastTasks = next; lastRuns = runSnapshot;
    if (!previous || previousRuns === undefined) return;
    const articleIds = new Set<string>();
    for (const [id, task] of next) if (previous.get(id)?.value !== task.value) articleIds.add(task.articleId);
    if (articleIds.size || runSnapshot !== previousRuns) send({ type: 'activity.changed', articleIds: [...articleIds].slice(0, 100) });
  };
  let polling = false;
  const pollActivity = async () => {
    if (polling || clients.size === 0) return;
    polling = true;
    try { await diffActivity(); } finally { polling = false; }
  };
  const activityPoll = setInterval(() => { void pollActivity().catch(() => {}); }, 2000); activityPoll.unref();
  app.addHook('preClose', async () => { for (const client of clients) client.destroy(); clients.clear(); });
  app.addHook('onClose', async () => { clearInterval(heartbeat); clearInterval(activityPoll); });
  const allowedOrigins = [deps.origin, ...(deps.extraOrigins ?? [])].map(item => { const url = new URL(item); return { origin: url.origin, host: url.host.toLowerCase() }; });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('content-security-policy', "default-src 'self'; script-src 'self'; connect-src 'self'; frame-src https://www.youtube-nocookie.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'").header('referrer-policy', 'no-referrer').header('x-content-type-options', 'nosniff');
    // The Host header picks one of the allowed origins; an Origin header must then be exactly that one.
    const host = request.headers.host?.toLowerCase();
    const expected = allowedOrigins.find(item => item.host === host);
    if (!expected) return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Forbidden', requestId: request.id } });
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== expected.origin) return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Forbidden', requestId: request.id } });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      if (request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site'])) return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Forbidden', requestId: request.id } });
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'JSON content type required', requestId: request.id } });
    }
  });
  app.addHook('preValidation', async (request, reply) => {
    if (request.method === 'PATCH' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const body = request.body as Record<string, unknown>;
      const preferenceSettingsRoute = request.routeOptions.url === '/api/v1/settings/preferences';
      const key = preferenceSettingsRoute ? (('halfLifeDays' in body) ? 'halfLifeDays' : null) : /^\/api\/v1\/(tags|sources|categories)\/:id\/preference$/.test(request.routeOptions.url ?? '') ? 'manualOffset' : null;
      if (key && (typeof body[key] !== 'number' || !Number.isFinite(body[key]) || (key === 'halfLifeDays' && body[key] <= 0))) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
      // Signal strengths must be real JSON numbers, not strings coerced by Fastify.
      if (preferenceSettingsRoute && body.weights && typeof body.weights === 'object' && Object.values(body.weights).some(value => typeof value !== 'number')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    // Fastify coerces strings and booleans to integers; a policy value must really be a JSON number.
    if (request.method === 'PATCH' && request.routeOptions.url === '/api/v1/settings/tag-policy' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      if (Object.values(request.body).some(value => typeof value !== 'number')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (request.method === 'POST' && request.routeOptions.url === '/api/v1/tags/merge' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const body = request.body as Record<string, unknown>;
      if (typeof body.targetId !== 'string' || !Array.isArray(body.sourceIds) || body.sourceIds.some(id => typeof id !== 'string')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (request.method === 'POST' && request.routeOptions.url === '/api/v1/articles/:id/feedback' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const body = request.body as Record<string, unknown>;
      if (typeof body.value !== 'number' || !Array.isArray(body.targets) || body.targets.some(target => !target || typeof target !== 'object' || Array.isArray(target) || typeof target.id !== 'string' || typeof target.type !== 'string')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (request.method === 'POST' && request.routeOptions.url === '/api/v1/mail-queue/acknowledgements' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const ids = (request.body as Record<string, unknown>).articleIds;
      if (ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string'))) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (['POST', 'PATCH'].includes(request.method) && /^\/api\/v1\/(categories|tags)(\/:id)?$/.test(request.routeOptions.url ?? '') && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const body = request.body as Record<string, unknown>;
      if (('label' in body && typeof body.label !== 'string') || ('archived' in body && typeof body.archived !== 'boolean')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (['POST', 'PATCH'].includes(request.method) && /^\/api\/v1\/scores(\/:id)?$/.test(request.routeOptions.url ?? '') && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const body = request.body as Record<string, unknown>;
      const invalidText = Object.entries(scoreTextFields).some(([key, max]) => key in body && (typeof body[key] !== 'string' || !(body[key] as string).trim() || (body[key] as string).length > max || (body[key] as string).includes('\0')));
      if (invalidText || scoreBooleanFields.some(key => key in body && typeof body[key] !== 'boolean')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    }
    if (request.method === 'PUT' && request.routeOptions.url === '/api/v1/scores/:id/category-prompts/:categoryId' && request.body && typeof request.body === 'object' && !Array.isArray(request.body)) {
      const prompt = (request.body as Record<string, unknown>).prompt;
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 10000 || prompt.includes('\0')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid prompt', requestId: request.id } });
    }
    if (!['PATCH', 'PUT'].includes(request.method) || !request.body || typeof request.body !== 'object' || Array.isArray(request.body)) return;
    const body = request.body as Record<string, unknown>;
    if (request.routeOptions.url === '/api/v1/sources/:id/fallback-permission' && body.override !== null && typeof body.override !== 'boolean') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    if (request.routeOptions.url === '/api/v1/settings/source-permissions/host' && (typeof body.host !== 'string' || typeof body.allowed !== 'boolean')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
    if (request.routeOptions.url === '/api/v1/articles/:id/category' && typeof body.categoryId !== 'string') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid category ID', requestId: request.id } });
    if (('selected' in body && typeof body.selected !== 'boolean') || ('isRead' in body && typeof body.isRead !== 'boolean') || ('isFavorite' in body && typeof body.isFavorite !== 'boolean') || ('importEnabled' in body && typeof body.importEnabled !== 'boolean') || ('freshrssMarkRead' in body && typeof body.freshrssMarkRead !== 'boolean') || ('importIntervalSeconds' in body && typeof body.importIntervalSeconds !== 'number')) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } });
  });
  app.setErrorHandler((error, request, reply) => {
    const e = error as { validation?: unknown; statusCode?: number };
    const status = error instanceof InvalidCursor || e.validation || (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) ? 400 : 500;
    void reply.code(status).send({ error: { code: status === 400 ? 'INVALID_REQUEST' : 'INTERNAL_ERROR', message: status === 400 ? 'Invalid request' : 'Internal error', requestId: request.id } });
  });
  await app.register(fastifyStatic, { root: resolve('dist/web'), prefix: '/', wildcard: false });
  app.setNotFoundHandler((request, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found', requestId: request.id } }));
  const notFound = (requestId: string) => ({ error: { code: 'NOT_FOUND', message: 'Not found', requestId } });
  const catalog = new CatalogStore(deps.db);
  for (const kind of ['categories', 'tags'] as const) {
    const path = `/api/v1/${kind}`;
    const list = () => kind === 'categories' ? catalog.listCategories() : catalog.listTags();
    const invalid = (requestId: string, message: string) => ({ error: { code: 'INVALID_REQUEST', message, requestId } });
    const record = catalogRecord(kind);
    app.get(path, { schema: { response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: record } } }, 403: errorSchema, 500: errorSchema } } }, async () => ({ items: await list() }));
    const mutate = async (request: import('fastify').FastifyRequest<{ Params: { id: string }; Body: unknown }>, reply: import('fastify').FastifyReply, create: boolean) => {
      const body = request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reply.code(400).send(invalid(request.id, 'Invalid request'));
      const data = body as Record<string, unknown>;
      const keys = Object.keys(data);
      if (keys.length !== 1 || (keys[0] !== 'label' && (create || keys[0] !== 'archived' || data.archived !== true))) return reply.code(400).send(invalid(request.id, 'Provide a label or archive action'));
      if (!create && data.archived === true && kind === 'categories' && request.params.id === fallbackCategoryId) return reply.code(400).send(invalid(request.id, 'Fallback category cannot be archived'));
      let label = '';
      if ('label' in data) {
        if (typeof data.label !== 'string') return reply.code(400).send(invalid(request.id, 'Label is required'));
        try { label = kind === 'tags' ? normalizeTagLabel(data.label) : data.label.trim(); } catch { return reply.code(400).send(invalid(request.id, 'Label is required')); }
        if (!label || Array.from(label).length > 200 || label.includes('\u0000')) return reply.code(400).send(invalid(request.id, 'Label must contain 1–200 characters'));
      }
      try {
        const row = create ? (kind === 'categories' ? await catalog.createCategory(label) : await catalog.createTag(label)) : data.archived === true ? (kind === 'categories' ? await catalog.archiveCategory(request.params.id, new Date()) : await catalog.archiveTag(request.params.id, new Date())) : (kind === 'categories' ? await catalog.renameCategory(request.params.id, label) : await catalog.renameTag(request.params.id, label));
        return row ? reply.code(create ? 201 : 200).send(row) : reply.code(404).send(notFound(request.id));
      } catch (error) {
        let cause: unknown = error;
        while (cause && typeof cause === 'object') {
          if (cause instanceof CatalogCollision || ('code' in cause && cause.code === '23505')) return reply.code(409).send({ error: { code: 'CONFLICT', message: 'Label already exists', requestId: request.id } });
          cause = 'cause' in cause ? cause.cause : undefined;
        }
        throw error;
      }
    };
    app.post<{ Params: { id: string }; Body: unknown }>(path, { schema: { body: catalogCreateBody, response: { 201: record, 400: errorSchema, 403: errorSchema, 409: errorSchema, 500: errorSchema } } }, async (request, reply) => mutate(request, reply, true));
    app.patch<{ Params: { id: string }; Body: unknown }>(`${path}/:id`, { schema: { params: idParams, body: catalogPatchBody, response: { 200: record, 400: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema, 500: errorSchema } } }, async (request, reply) => mutate(request, reply, false));
  }
  const scoreErrors = { 400: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema, 500: errorSchema };
  app.get('/api/v1/scores', { schema: { response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: scoreRecord } } }, ...scoreErrors } } }, async () => ({ items: await catalog.listScoreDefinitions() }));
  app.post<{ Body: Omit<ScoreDefinitionInput, 'autoSummaryMinScore' | 'includeCategoryWeight'> & { autoSummaryMinScore?: number | null; includeCategoryWeight?: boolean } }>('/api/v1/scores', { schema: { body: scoreBody, response: { 201: scoreRecord, ...scoreErrors } } }, async (request, reply) => reply.code(201).send(await catalog.createScoreDefinition({ ...request.body, autoSummaryMinScore: request.body.autoSummaryMinScore ?? null, includeCategoryWeight: request.body.includeCategoryWeight ?? false, invertColors: request.body.invertColors ?? false })));
  // Static path before the :id routes. The display order of the scores that are not deleted.
  app.put<{ Body: { ids: string[] } }>('/api/v1/scores/order', { schema: { body: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', maxItems: 500, items: uuid } } }, response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: scoreRecord } } }, ...scoreErrors } } }, async (request, reply) => {
    const items = await catalog.reorderScoreDefinitions(request.body.ids);
    return items ? { items } : reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'The order must name every score that is not deleted exactly once', requestId: request.id } });
  });
  app.patch<{ Params: { id: string }; Body: Partial<ScoreDefinitionInput> }>('/api/v1/scores/:id', { schema: { params: idParams, body: scorePatchBody, response: { 200: scoreRecord, ...scoreErrors } } }, async (request, reply) => {
    const row = await catalog.updateScoreDefinition(request.params.id, request.body);
    if (row) return row;
    const existing = (await catalog.listScoreDefinitions()).find(item => item.id === request.params.id.toLowerCase());
    return existing ? reply.code(409).send({ error: { code: 'DELETED', message: 'Score definition is deleted', requestId: request.id } }) : reply.code(404).send(notFound(request.id));
  });
  const scoreDeleteSchema = { params: idParams, response: { 200: scoreRecord, ...scoreErrors } };
  // Document the JSON object clients send without narrowing the existing accepted JSON bodies.
  app.delete<{ Params: { id: string } }>('/api/v1/scores/:id', { schema: scoreDeleteSchema, config: { swaggerTransform: ({ url }) => ({ url, schema: { ...scoreDeleteSchema, body: { type: 'object' } } }) } }, async (request, reply) => {
    const row = await catalog.deleteScoreDefinition(request.params.id, new Date());
    return row ?? reply.code(404).send(notFound(request.id));
  });
  const overrideRecord = { type: 'object', required: ['scoreId', 'categoryId', 'prompt'], properties: { scoreId: uuid, categoryId: uuid, prompt: { type: 'string' } } };
  const overrideParams = { type: 'object', additionalProperties: false, required: ['id', 'categoryId'], properties: { id: uuid, categoryId: uuid } };
  const overrideError = (result: 'not_found' | 'deleted' | 'invalid_category', requestId: string, reply: import('fastify').FastifyReply) => result === 'not_found' ? reply.code(404).send(notFound(requestId)) : reply.code(result === 'deleted' ? 409 : 400).send({ error: { code: result === 'deleted' ? 'DELETED' : 'INVALID_REQUEST', message: result === 'deleted' ? 'Score definition is deleted' : 'Category must be active and not fallback', requestId } });
  app.get<{ Params: { id: string } }>('/api/v1/scores/:id/category-prompts', { schema: { params: idParams, response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: overrideRecord } } }, ...scoreErrors } } }, async (request, reply) => {
    const result = await catalog.scoreCategoryPromptsForScore(request.params.id);
    return result.result === 'ok' ? { items: result.items } : overrideError(result.result, request.id, reply);
  });
  app.put<{ Params: { id: string; categoryId: string }; Body: { prompt: string } }>('/api/v1/scores/:id/category-prompts/:categoryId', { schema: { params: overrideParams, body: { type: 'object', additionalProperties: false, required: ['prompt'], properties: { prompt: scoreProperties.prompt } }, response: { 200: overrideRecord, ...scoreErrors } } }, async (request, reply) => {
    const result = await catalog.saveScoreCategoryPrompt(request.params.id, request.params.categoryId, request.body.prompt);
    return result === 'ok' ? { scoreId: request.params.id.toLowerCase(), categoryId: request.params.categoryId.toLowerCase(), prompt: request.body.prompt } : overrideError(result, request.id, reply);
  });
  app.delete<{ Params: { id: string; categoryId: string }; Body: object }>('/api/v1/scores/:id/category-prompts/:categoryId', { schema: { params: overrideParams, body: { type: 'object', additionalProperties: false, maxProperties: 0 }, response: { 200: { type: 'object', required: ['removed'], properties: { removed: { const: true } } }, ...scoreErrors } } }, async (request, reply) => {
    const result = await catalog.deleteScoreCategoryPrompt(request.params.id, request.params.categoryId);
    return result === 'ok' ? { removed: true } : overrideError(result, request.id, reply);
  });
  app.get('/api/v1/openapi.json', async () => app.swagger());
  app.get('/api/v1/health/live', { schema: { response: { 200: { type: 'object', properties: { status: { const: 'ok' } }, required: ['status'] } } } }, async () => ({ status: 'ok' }));
  app.get('/api/v1/health/ready', { schema: { response: { 200: { type: 'object', properties: { status: { const: 'ok' } }, required: ['status'] }, ...commonResponses } } }, async (req, reply) => {
    try { const result = await deps.pool.query("select to_regclass('public.articles') is not null and to_regclass('public.processing_runs') is not null and to_regclass('public.app_settings') is not null and to_regclass('drizzle.__drizzle_migrations') is not null as ready"); if (!result.rows[0]?.ready) throw new Error(); const version = await deps.pool.query('select max(created_at)::text as version from drizzle.__drizzle_migrations'); if (version.rows[0]?.version !== migrationVersion) throw new Error(); const epoch = await deps.pool.query('select 1 from catalog_epoch where id = 1'); if (!epoch.rowCount) throw new Error(); return { status: 'ok' }; }
    catch { return reply.code(503).send({ error: { code: 'NOT_READY', message: 'Not ready', requestId: req.id } }); }
  });
  app.get<{ Querystring: ReaderQuery }>('/api/v1/articles', { schema: { querystring: { type: 'object', additionalProperties: false, properties: {
    read: { enum: ['unread', 'read', 'all'], default: 'unread' }, sort: { enum: ['date', 'title', 'score'], default: 'date' }, direction: { enum: ['asc', 'desc'], default: 'desc' }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 }, source: uuidList('Articles from any of these sources'), scoreId: { ...uuid, description: 'Required for score sort; must identify an active, non-deleted score' }, kind: { enum: ['article', 'video'] }, title: { type: 'string', minLength: 1, maxLength: 200 }, cursor: { type: 'string', minLength: 1, maxLength: 4096 }, offset: { type: 'integer', minimum: 0, maximum: 1000000, description: 'Skip this many matches (not combinable with cursor)' }, favorite: { type: 'boolean', description: 'Only true filters, independent of read state' }, feedback: { type: 'boolean', description: 'Filter by presence (true) or absence (false) of a non-neutral vote' }, tag: uuidList('Articles carrying any of these tags'), category: uuidList('Articles in any of these categories'), summary: { type: 'boolean', description: 'Filter by presence (true) or absence (false) of a saved summary' },
    group: { type: 'string', pattern: groupKeyPattern, description: 'Only the articles of one group from /api/v1/article-groups (its key)' },
  } }, response: { 200: { type: 'object', required: ['items', 'nextCursor', 'total'], properties: { items: { type: 'array', items: articleListItemSchema }, nextCursor: nullableString, total: { type: 'integer', minimum: 0, description: 'All articles matching the filters' } } }, ...commonResponses } } }, async request => listReaderArticles(deps.db, request.query));
  // Groups of the filtered reader list with article counts over the whole result; each group is then listed with `group=<key>`.
  app.get<{ Querystring: Omit<ReaderQuery, 'sort' | 'direction' | 'limit' | 'cursor' | 'scoreId' | 'group'> & { by: GroupBy; scoreId?: string } }>('/api/v1/article-groups', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['by'], properties: {
    by: { enum: [...groupByValues] }, scoreId: { ...uuid, description: 'Required for by=score: an active score whose value bands (70–100, 40–69, 0–39, none) are the groups' },
    read: { enum: ['unread', 'read', 'all'], default: 'unread' }, source: uuidList('Articles from any of these sources'), kind: { enum: ['article', 'video'] }, title: { type: 'string', minLength: 1, maxLength: 200 }, favorite: { type: 'boolean' }, feedback: { type: 'boolean' }, tag: uuidList('Articles carrying any of these tags'), category: uuidList('Articles in any of these categories'), summary: { type: 'boolean' },
  } }, response: { 200: { type: 'object', required: ['items', 'truncated'], properties: { items: { type: 'array', maxItems: MAX_READER_GROUPS + 4, items: { type: 'object', required: ['key', 'id', 'label', 'count'], properties: { key: { type: 'string' }, id: nullableString, label: nullableString, count: { type: 'integer' } } } }, truncated: { type: 'boolean', description: 'More groups exist than listed; the smallest are left out' } } }, ...commonResponses } } }, async request => {
    const { by, scoreId, ...filters } = request.query;
    if ((by === 'score') !== (scoreId !== undefined)) throw new InvalidCursor('scoreId is required for by=score and only allowed there');
    return listReaderGroups(deps.db, { ...filters, by, ...(scoreId ? { scoreId } : {}) });
  });
  app.get<{ Params: { id: string } }>('/api/v1/articles/:id', { schema: { params: idParams, response: { 200: articleReadSchema, ...commonResponses } } }, async (request, reply) => { const row = await reader.getArticle(request.params.id); return row ? { ...articleDto(row), hasSummary: row.hasSummary, hasFeedback: row.hasFeedback, karakeepState: row.karakeepState } : reply.code(404).send(notFound(request.id)); });
  app.get<{ Querystring: { ids: string } }>('/api/v1/article-scores', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'string', maxLength: 1109, pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(,[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}){0,29}$' } } }, response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: { type: 'object', required: ['articleId', 'scores'], properties: { articleId: uuid, scores: { type: 'array', items: scoreResultItem } } } } } }, ...commonResponses } } }, async request => ({ items: (await new ScoreReaderStore(deps.pool).getManyForReader(request.query.ids.split(','))).map(item => ({ articleId: item.articleId, scores: item.items })) }));
  app.get<{ Params: { id: string } }>('/api/v1/articles/:id/scores', { schema: { params: idParams, response: { 200: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: scoreResultItem } } }, ...commonResponses } } }, async (request, reply) => (await new ScoreReaderStore(deps.pool).getForReader(request.params.id)) ?? reply.code(404).send(notFound(request.id)));
  app.get<{ Params: { id: string } }>('/api/v1/articles/:id/summary', { schema: { params: idParams, response: { 200: summarySchema, ...commonResponses } } }, async (request, reply) => (await summaries.getForReader(request.params.id)) ?? reply.code(404).send(notFound(request.id)));
  // Readable source names for the reader's filter and labels (no permission data).
  app.get('/api/v1/sources', { schema: { response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: { type: 'object', required: ['id', 'title', 'iconUrl'], properties: { id: uuid, title: nullableString, iconUrl: nullableString } } } } }, ...commonResponses } } }, async () => {
    const result = await deps.pool.query<{ id: string; title: string | null; icon_key: string | null }>('select id, title, icon_key from sources order by lower(coalesce(title, \'\')), id limit 1000');
    return { items: result.rows.map(row => ({ id: row.id, title: row.title, iconUrl: sourceIconUrl(row.id, row.icon_key) })) };
  });
  // Cached FreshRSS favicon; the advertised icon URL is never requested, only the configured FreshRSS host.
  app.get<{ Params: { id: string } }>('/api/v1/sources/:id/icon', { schema: { params: idParams, response: { 400: errorSchema, 403: errorSchema, 404: errorSchema, 500: errorSchema } } }, async (request, reply) => {
    const icon = await deps.icons?.get(request.params.id);
    if (!icon) return reply.header('cache-control', 'no-store').code(404).send(notFound(request.id));
    return reply.type(icon.contentType).header('x-content-type-options', 'nosniff').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox").header('cache-control', 'private, max-age=86400').send(icon.bytes);
  });
  // AC8: a summary is generated only on this explicit request, never on import.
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
  app.get('/api/v1/settings/summary', { schema: { response: { 200: summarySettingsSchema, ...commonResponses } } }, async () => summarySettings.get());
  app.put<{ Body: { prompt: string } }>('/api/v1/settings/summary', { schema: { body: { type: 'object', additionalProperties: false, required: ['prompt'], properties: { prompt: { type: 'string', minLength: 1, maxLength: MAX_SUMMARY_PROMPT } } }, response: { 200: summarySettingsSchema, ...commonResponses } } }, async (request, reply) => {
    try { return await summarySettings.set(request.body.prompt); }
    catch (error) { if (error instanceof RangeError) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: request.id } }); throw error; }
  });
  registerArticleContentRoute(app, deps.pool);
  registerBudgetRoutes(app, { usage: new UsageStore(deps.db), ...(deps.serverCeilings ? { ceilings: deps.serverCeilings } : {}), changed: id => broadcast('settings.changed', id) });
  registerModelRoutes(app, { catalog, runtime: async () => ({ workerRefused: (await deps.pool.query<{ processing: string }>('select processing from worker_heartbeats where worker=$1', [WORKER_NAME])).rows[0]?.processing === 'refused', summariesMissing: !!deps.scoreAdmission && !deps.summaries }), ...(deps.localProcessingEnabled === undefined ? {} : { processingEnabled: deps.localProcessingEnabled }), changed: id => broadcast('settings.changed', id) });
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
  // Worker liveness, latest import run, task counts and the active/recently failed task list (max 50).
  const activityItem = { type: 'object', required: ['taskId', 'articleId', 'articleTitle', 'action', 'scoreName', 'state', 'errorCode', 'startedAt', 'updatedAt'], properties: {
    taskId: uuid, articleId: uuid, articleTitle: nullableString, action: { enum: ['prepare', 'category', 'tags', 'scores', 'summary'] }, scoreName: nullableString, state: { type: 'string' }, errorCode: nullableString, startedAt: nullableString, updatedAt: { type: 'string' },
  } } as const;
  const activitySchema = { type: 'object', required: ['worker', 'import', 'counts', 'items'], properties: {
    worker: { type: 'object', required: ['state', 'lastSeenAt', 'processing'], properties: { state: { enum: ['online', 'offline', 'unknown'] }, lastSeenAt: nullableString, processing: { type: ['string', 'null'], enum: ['enabled', 'disabled', 'refused', null] } } },
    import: { anyOf: [{ type: 'null' }, runSchema] },
    counts: { type: 'object', required: ['running', 'queued', 'waiting', 'paused', 'failedRecent'], properties: { running: { type: 'integer' }, queued: { type: 'integer' }, waiting: { type: 'integer' }, paused: { type: 'integer' }, failedRecent: { type: 'integer' } } },
    items: { type: 'array', maxItems: 50, items: activityItem },
  } } as const;
  app.get('/api/v1/activity', { schema: { response: { 200: activitySchema, ...commonResponses } } }, async () => {
    const snapshot = await readActivity(deps.db);
    return { worker: snapshot.worker, import: snapshot.run ? runDto(snapshot.run) : null, counts: snapshot.counts, items: snapshot.items };
  });
  app.get('/api/v1/karakeep', { schema: { response: { 200: { type: 'object', required: ['available'], properties: { available: { type: 'boolean' } } }, ...commonResponses } } }, async () => ({ available: Boolean(deps.karakeep) }));
  app.post<{ Params: { id: string } }>('/api/v1/articles/:id/karakeep', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, maxProperties: 0 }, response: { 202: { type: 'object', required: ['taskId', 'state', 'reused'], properties: { taskId: uuid, state: { type: 'string' }, reused: { type: 'boolean' } } }, 422: errorSchema, ...commonResponses } } }, async (request, reply) => {
    if (!deps.karakeep) return reply.code(503).send({ error: { code: 'KARAKEEP_UNAVAILABLE', message: 'Karakeep unavailable', requestId: request.id } });
    const result = await deps.karakeep.start(request.params.id);
    if (result.kind === 'not_found') return reply.code(404).send(notFound(request.id));
    if (result.kind === 'invalid_url') return reply.code(422).send({ error: { code: 'INVALID_ARTICLE_URL', message: 'Article has no suitable original URL', requestId: request.id } });
    if (result.markedRead) broadcast('article.changed', request.params.id);
    return reply.code(202).send({ taskId: result.task.id, state: result.task.state, reused: result.reused });
  });
  app.get<{ Params: { id: string } }>('/api/v1/processing-tasks/:id', { schema: { params: idParams, response: { 200: { oneOf: [
    { type: 'object', required: ['id', 'articleId', 'action', 'state', 'outcome', 'bookmarkId', 'nextStep'], properties: { id: uuid, articleId: uuid, action: { const: 'karakeep' }, state: { type: 'string' }, outcome: nullableString, bookmarkId: nullableString, nextStep: nullableString } },
    ...(['category', 'tags', 'scores'] as const).map(action => ({ type: 'object', required: ['id', 'articleId', 'action', 'scoreTargetId', 'generation', 'state', 'errorCode', 'createdAt', 'updatedAt', 'endedAt'], properties: { id: uuid, articleId: uuid, action: { const: action }, scoreTargetId: action === 'scores' ? { type: ['string', 'null'] } : { type: 'null' }, generation: { type: 'integer' }, state: { type: 'string' }, errorCode: nullableString, createdAt: { type: 'string' }, updatedAt: { type: 'string' }, endedAt: nullableString } })),
  ] }, ...commonResponses } } }, async (request, reply) => {
    const task = await tasks.getTask(request.params.id);
    if (!task || !['karakeep', 'category', 'tags', 'scores'].includes(task.action)) return reply.code(404).send(notFound(request.id));
    if (task.action !== 'karakeep') return { id: task.id, articleId: task.articleId, action: task.action, scoreTargetId: task.action === 'scores' ? task.scoreTargetId : null, generation: task.generation, state: task.state, errorCode: task.errorCode, createdAt: task.createdAt.toISOString(), updatedAt: task.updatedAt.toISOString(), endedAt: task.endedAt?.toISOString() ?? null };
    return { id: task.id, articleId: task.articleId, action: task.action, state: task.state, outcome: typeof task.result?.outcome === 'string' ? task.result.outcome : null, bookmarkId: typeof task.result?.bookmarkId === 'string' ? task.result.bookmarkId : null, nextStep: task.state === 'needs_input' ? 'Check Karakeep manually before taking further action; this request will not be retried automatically.' : task.state === 'paused_auth' ? 'Repair Karakeep credentials and restart the worker to resume.' : null };
  });
  const tagIdentity = { type: 'object', required: ['id', 'label'], properties: { id: uuid, label: { type: 'string' } } } as const;
  app.get('/api/v1/tags/merge-suggestions', { schema: { response: { 200: { type: 'object', required: ['items'], properties: {
    items: { type: 'array', items: { type: 'object', required: ['target', 'sources'], properties: { target: tagIdentity, sources: { type: 'array', items: tagIdentity } } } },
  } }, ...commonResponses } } }, async () => ({ items: await tagCleanupGroups(deps.pool) }));
  app.post<{ Body: { targetId: string; sourceIds: string[] } }>('/api/v1/tags/merge', { schema: { body: { type: 'object', additionalProperties: false, required: ['targetId', 'sourceIds'], properties: { targetId: uuid, sourceIds: { type: 'array', minItems: 1, maxItems: 100, items: uuid } } }, response: { 200: { type: 'object', required: ['ok'], properties: { ok: { const: true } } }, 409: errorSchema, 500: errorSchema, ...commonResponses } } }, async (request, reply) => {
    const result = await new TagMergeStore(deps.pool).merge(request.body.targetId, request.body.sourceIds);
    if (result === 'not_found') return reply.code(404).send(notFound(request.id));
    if (result === 'invalid') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid source tags', requestId: request.id } });
    if (result === 'archived') return reply.code(409).send({ error: { code: 'ARCHIVED', message: 'Catalog item is archived', requestId: request.id } });
    broadcast('catalog.changed', request.body.targetId.toLowerCase());
    return { ok: true };
  });
  const assignmentResponse = { type: 'object', required: ['category', 'tags', 'assignmentRevision'], properties: { category: catalogRecord('categories'), tags: { type: 'array', items: catalogRecord('tags') }, assignmentRevision: { type: 'integer' } } } as const;
  const okResponse = { type: 'object', required: ['ok'], properties: { ok: { const: true } } } as const;
  const assignmentResponses = { 400: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema, 500: errorSchema };
  app.get<{ Params: { id: string } }>('/api/v1/articles/:id/catalog', { schema: { params: idParams, response: { 200: assignmentResponse, ...assignmentResponses } } }, async (request, reply) => {
    const state = await catalog.articleCatalog(request.params.id);
    return state ?? reply.code(404).send(notFound(request.id));
  });
  const assignmentReply = (result: 'ok' | 'catalog_not_found' | 'article_not_found' | 'archived', requestId: string, reply: import('fastify').FastifyReply, articleId: string) => {
    if (result === 'catalog_not_found' || result === 'article_not_found') return reply.code(404).send({ error: { code: 'NOT_FOUND', message: result === 'catalog_not_found' ? 'Catalog item not found' : 'Article not found', requestId } });
    if (result === 'archived') return reply.code(409).send({ error: { code: 'ARCHIVED', message: 'Catalog item is archived', requestId } });
    broadcast('article.changed', articleId); return { ok: true };
  };
  app.patch<{ Params: { id: string }; Body: { categoryId: string } }>('/api/v1/articles/:id/category', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['categoryId'], properties: { categoryId: uuid } }, response: { 200: okResponse, ...assignmentResponses } } }, async (request, reply) => assignmentReply(await catalog.setCategory(request.params.id, request.body.categoryId), request.id, reply, request.params.id));
  const tagParams = { type: 'object', additionalProperties: false, required: ['id', 'tagId'], properties: { id: uuid, tagId: uuid } } as const;
  for (const method of ['PUT', 'DELETE'] as const) app.route<{ Params: { id: string; tagId: string } }>({ method, url: '/api/v1/articles/:id/tags/:tagId', schema: { params: tagParams, response: { 200: okResponse, ...assignmentResponses } }, handler: async (request, reply) => assignmentReply(await catalog.changeTag(request.params.id, request.params.tagId, method === 'PUT'), request.id, reply, request.params.id) });
  const preferenceAdmin = new PreferenceAdminStore(deps.pool);
  const signalWeightProperties = {
    target: { type: 'number', exclusiveMinimum: 0, description: 'A vote on one source, category or tag' }, article: { type: 'number', exclusiveMinimum: 0, description: 'A thumbs-up/down on the whole article' },
    summaryOpened: { type: 'number', minimum: 0 }, contentOpened: { type: 'number', minimum: 0, description: 'Raw text expanded' }, favorite: { type: 'number', minimum: 0 }, karakeep: { type: 'number', minimum: 0 }, mail: { type: 'number', minimum: 0 },
    skip: { type: 'number', maximum: 0, description: 'Marked read without opening it' },
  } as const;
  const signalWeights = { type: 'object', additionalProperties: false, required: [...SIGNAL_WEIGHT_KEYS], properties: signalWeightProperties } as const;
  const preferenceSettings = { type: 'object', required: ['halfLifeDays', 'weights'], properties: { halfLifeDays: { type: 'number', exclusiveMinimum: 0 }, weights: signalWeights } } as const;
  const preferenceSettingsPatch = { type: 'object', additionalProperties: false, minProperties: 1, properties: { halfLifeDays: { type: 'number', exclusiveMinimum: 0 }, weights: { type: 'object', additionalProperties: false, minProperties: 1, properties: signalWeightProperties } } } as const;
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
  const sourceDefaults = new SourceDefaultsStore(deps.pool);
  app.get('/api/v1/settings/sources', { schema: { response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: sourceDefaultsItemSchema } } }, ...commonResponses } } }, async () => ({ items: await sourceDefaults.list() }));
  app.put<{ Params: { id: string }; Body: { categoryId: string | null; tagIds: string[] } }>('/api/v1/sources/:id/defaults', { schema: { params: idParams, body: sourceDefaultsBody, response: { 200: sourceDefaultsItemSchema, ...commonResponses } } }, async (request, reply) => {
    const result = await sourceDefaults.setDefaults(request.params.id, request.body.categoryId, request.body.tagIds);
    if (result.kind === 'not_found') return reply.code(404).send(notFound(request.id));
    if (result.kind !== 'ok') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: result.kind === 'invalid_category' ? 'Invalid category' : 'Invalid tags', requestId: request.id } });
    broadcast('settings.changed', 'source-defaults');
    return result.item;
  });
  app.get('/api/v1/settings/preferences', { schema: { response: { 200: preferenceSettings, ...commonResponses } } }, async () => preferenceAdmin.settings());
  app.patch<{ Body: { halfLifeDays?: number; weights?: Partial<SignalWeights> } }>('/api/v1/settings/preferences', { schema: { body: preferenceSettingsPatch, response: { 200: preferenceSettings, ...commonResponses } } }, async (request, reply) => {
    try { return await preferenceAdmin.setSettings(request.body); }
    catch (error) { if (error instanceof RangeError) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: error.message, requestId: request.id } }); throw error; }
  });
  const tagPolicyStore = new TagPolicyStore(deps.pool);
  const tagPolicyProperties = {
    catalogLimit: { type: 'integer', minimum: TAG_POLICY_BOUNDS.catalogLimit.min, maximum: TAG_POLICY_BOUNDS.catalogLimit.max },
    newTagsPerArticle: { type: 'integer', minimum: TAG_POLICY_BOUNDS.newTagsPerArticle.min, maximum: TAG_POLICY_BOUNDS.newTagsPerArticle.max },
    cleanupTarget: { type: 'integer', minimum: 1, maximum: TAG_POLICY_BOUNDS.catalogLimit.max - 1 },
  } as const;
  const tagPolicySchema = { type: 'object', additionalProperties: false, required: ['catalogLimit', 'newTagsPerArticle', 'cleanupTarget'], properties: tagPolicyProperties } as const;
  app.get('/api/v1/settings/tag-policy', { schema: { response: { 200: tagPolicySchema, ...commonResponses } } }, async () => tagPolicyStore.get());
  app.patch<{ Body: Partial<TagPolicy> }>('/api/v1/settings/tag-policy', { schema: { body: { type: 'object', additionalProperties: false, minProperties: 1, properties: tagPolicyProperties }, response: { 200: tagPolicySchema, ...commonResponses } } }, async (request, reply) => {
    const result = await tagPolicyStore.patch(request.body);
    if (result.kind === 'invalid') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: result.message, requestId: request.id } });
    broadcast('settings.changed', 'tag-policy');
    return result.policy;
  });
  const readerSettingsSchema = { type: 'object', additionalProperties: false, required: ['read', 'sort', 'scoreId', 'direction'], properties: { read: { enum: ['unread', 'all', 'read', 'favorites'] }, sort: { enum: ['date', 'title', 'score'] }, scoreId: { type: ['string', 'null'], format: 'uuid' }, direction: { enum: ['desc', 'asc'] } } } as const;
  const readerSettings = new ReaderSettingsStore(deps.pool);
  // Score colours: four ascending lower bounds (0 < a < b < c < d <= 100) of the colour levels 1–4, also the score bands of
  // grouping, and one #rrggbb colour per level 0–4. `colors` is optional on PUT: absent, the stored colours stay.
  const thresholdList = { type: 'array', minItems: 4, maxItems: 4, items: { type: 'number', minimum: 0, maximum: 100 } } as const;
  const colorList = { type: 'array', minItems: 5, maxItems: 5, items: { type: 'string', pattern: scoreColorPattern.replace('a-f', 'a-fA-F') } } as const;
  const scoreColors = { type: 'object', additionalProperties: false, required: ['thresholds', 'colors'], properties: { thresholds: thresholdList, colors: colorList } } as const;
  const scoreColorsBody = { type: 'object', additionalProperties: false, required: ['thresholds'], properties: { thresholds: thresholdList, colors: colorList } } as const;
  app.get('/api/v1/settings/score-colors', { schema: { response: { 200: scoreColors, ...commonResponses } } }, async () => readScoreColors(deps.pool));
  app.put<{ Body: { thresholds: number[]; colors?: string[] } }>('/api/v1/settings/score-colors', { schema: { body: scoreColorsBody, response: { 200: scoreColors, ...commonResponses } } }, async (request, reply) => {
    const thresholds = validThresholds(request.body.thresholds);
    if (!thresholds) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Thresholds must ascend strictly, the first above 0 and the last at most 100', requestId: request.id } });
    const colors = request.body.colors === undefined ? undefined : validColors(request.body.colors);
    if (colors === null) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Colors must be five #rrggbb values', requestId: request.id } });
    return writeScoreColors(deps.pool, thresholds as ScoreThresholds, colors);
  });
  app.get('/api/v1/settings/reader', { schema: { response: { 200: readerSettingsSchema, ...commonResponses } } }, async () => readerSettings.get());
  app.put<{ Body: ReaderSettings }>('/api/v1/settings/reader', { schema: { body: readerSettingsSchema, response: { 200: readerSettingsSchema, ...commonResponses } } }, async (request, reply) => {
    const saved = await readerSettings.set(request.body);
    return saved ?? reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid score', requestId: request.id } });
  });
  // Saved reader views. Each holds a complete list filter; the first is the start view.
  const idArray = { type: 'array', maxItems: 50, uniqueItems: true, items: uuid } as const;
  const withState = { enum: ['', 'with', 'without'] } as const;
  const readerViewFiltersSchema = { type: 'object', additionalProperties: false, required: ['read', 'kind', 'sources', 'tags', 'categories', 'summary', 'feedback', 'title', 'sort', 'scoreId', 'direction'], properties: {
    group: { enum: ['', ...groupByValues], description: 'Grouping of the list; absent in views saved before grouping (no grouping)' }, groupScoreId: { type: 'string', pattern: `^(${uuidPattern})?$`, description: 'Empty unless group is score' },
    read: { enum: ['unread', 'all', 'read', 'favorites'] }, kind: { enum: ['', 'article', 'video'] }, sources: idArray, tags: idArray, categories: idArray,
    summary: withState, feedback: withState, title: { type: 'string', maxLength: 200 }, sort: { enum: ['date', 'title', 'score'] },
    scoreId: { type: 'string', pattern: `^(${uuidPattern})?$`, description: 'Empty unless sort is score' }, direction: { enum: ['desc', 'asc'] },
  } } as const;
  const viewName = { type: 'string', minLength: 1, maxLength: 60, pattern: '\\S' } as const;
  const readerViewSchema = { type: 'object', required: ['id', 'name', 'filters'], properties: { id: uuid, name: { type: 'string' }, filters: readerViewFiltersSchema } } as const;
  const readerViewList = { type: 'object', required: ['items'], properties: { items: { type: 'array', items: readerViewSchema } } } as const;
  const readerViews = new ReaderViewStore(deps.pool);
  const scoreFilterValid = (filters: ReaderViewFilters | undefined) => !filters || ((filters.sort === 'score') === (filters.scoreId !== '') && (filters.group === 'score') === Boolean(filters.groupScoreId));
  const invalidView = (requestId: string) => ({ error: { code: 'INVALID_REQUEST', message: 'A score sort needs a score, and only a score sort may name one', requestId } });
  app.get('/api/v1/reader-views', { schema: { response: { 200: readerViewList, ...commonResponses } } }, async () => ({ items: await readerViews.list() }));
  app.post<{ Body: { name: string; filters: ReaderViewFilters } }>('/api/v1/reader-views', { schema: { body: { type: 'object', additionalProperties: false, required: ['name', 'filters'], properties: { name: viewName, filters: readerViewFiltersSchema } }, response: { 201: readerViewSchema, 409: errorSchema, ...commonResponses } } }, async (request, reply) => {
    if (!scoreFilterValid(request.body.filters)) return reply.code(400).send(invalidView(request.id));
    const created = await readerViews.create(request.body.name, request.body.filters);
    return created ? reply.code(201).send(created) : reply.code(409).send({ error: { code: 'LIMIT', message: `At most ${MAX_READER_VIEWS} views`, requestId: request.id } });
  });
  // Static path before the :id routes; Fastify prefers it anyway, this keeps the reading order obvious.
  app.put<{ Body: { ids: string[] } }>('/api/v1/reader-views/order', { schema: { body: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', maxItems: MAX_READER_VIEWS, items: uuid } } }, response: { 200: readerViewList, ...commonResponses } } }, async (request, reply) => {
    const items = await readerViews.reorder(request.body.ids);
    return items ? { items } : reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'The order must name every view exactly once', requestId: request.id } });
  });
  app.patch<{ Params: { id: string }; Body: { name?: string; filters?: ReaderViewFilters } }>('/api/v1/reader-views/:id', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { name: viewName, filters: readerViewFiltersSchema } }, response: { 200: readerViewSchema, ...commonResponses } } }, async (request, reply) => {
    if (!scoreFilterValid(request.body.filters)) return reply.code(400).send(invalidView(request.id));
    return (await readerViews.update(request.params.id, request.body)) ?? reply.code(404).send(notFound(request.id));
  });
  app.delete<{ Params: { id: string }; Body: object }>('/api/v1/reader-views/:id', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, maxProperties: 0 }, response: { 200: { type: 'object', required: ['removed'], properties: { removed: { const: true } } }, ...commonResponses } } }, async (request, reply) =>
    (await readerViews.remove(request.params.id)) ? { removed: true } : reply.code(404).send(notFound(request.id)));
  const offsetBody = { type: 'object', additionalProperties: false, required: ['manualOffset'], properties: { manualOffset: { type: 'number' } } } as const;
  const offsetResponse = { type: 'object', required: ['id', 'manualOffset'], properties: { id: uuid, manualOffset: { type: 'number' } } } as const;
  const preferenceValue = { type: 'number', minimum: -1, maximum: 1, description: 'Personal preference relative to the average article: −1..+1, ranked separately per type; 0 = average or no evidence' } as const;
  const signalCount = { type: 'integer', minimum: 0, description: 'Articles with a vote or implicit signal for this target (evidence, not decayed)' } as const;
  const preferenceItem = { type: 'object', required: ['id', 'label', 'archivedAt', 'manualOffset', 'preference', 'signals', 'positive', 'negative', 'articleCount'], properties: { id: uuid, label: { type: 'string' }, archivedAt: nullableString, manualOffset: { type: 'number', description: 'Counts as that many extra own +1 votes' }, preference: preferenceValue, signals: signalCount, positive: { type: 'integer' }, negative: { type: 'integer' }, articleCount: { type: 'integer', description: 'Articles carrying it (tags) or in it (sources, categories)' } } } as const;
  const preferencePage = { type: 'object', required: ['asOf', 'halfLifeDays', 'items', 'nextCursor'], properties: { asOf: { type: 'string' }, halfLifeDays: { type: 'number' }, items: { type: 'array', items: preferenceItem }, nextCursor: nullableString } } as const;
  const preferenceVotes = { type: 'object', required: ['asOf', 'halfLifeDays', 'truncated', 'items'], properties: { asOf: { type: 'string' }, halfLifeDays: { type: 'number' }, truncated: { type: 'boolean' }, items: { type: 'array', items: { type: 'object', required: ['articleId', 'title', 'value', 'votedAt', 'contribution'], properties: { articleId: uuid, title: nullableString, value: { enum: [-1, 0, 1] }, votedAt: { type: 'string' }, contribution: { type: 'number' } } } } } } as const;
  for (const kind of ['tags', 'sources', 'categories'] as const satisfies readonly PreferenceKind[]) {
    app.get<{ Params: { id: string } }>(`/api/v1/preferences/${kind}/:id/votes`, { schema: { params: idParams, response: { 200: preferenceVotes, ...commonResponses } } }, async (request, reply) => (await preferenceAdmin.listVotes(kind, request.params.id)) ?? reply.code(404).send(notFound(request.id)));
    app.patch<{ Params: { id: string }; Body: { manualOffset: number } }>(`/api/v1/${kind}/:id/preference`, { schema: { params: idParams, body: offsetBody, response: { 200: offsetResponse, ...commonResponses } } }, async (request, reply) => (await preferenceAdmin.setOffset(kind, request.params.id, request.body.manualOffset)) ?? reply.code(404).send(notFound(request.id)));
    app.get<{ Querystring: PreferenceQuery }>(`/api/v1/preferences/${kind}`, { schema: { querystring: { type: 'object', additionalProperties: false, properties: { query: { type: 'string', maxLength: 200, pattern: '^[^\\u0000]*$' }, sort: { enum: ['name', 'preference', 'signals', 'positive', 'negative', 'votes', 'articles'], default: 'name' }, direction: { enum: ['asc', 'desc'], default: 'asc' }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 }, cursor: { type: 'string', minLength: 1, maxLength: 2048 }, includeArchived: { type: 'boolean', default: true } } }, response: { 200: preferencePage, ...commonResponses } } }, async request => preferenceAdmin.list(kind, request.query));
  }
  const feedbackTarget = { type: 'object', additionalProperties: false, required: ['type', 'id'], properties: { type: { enum: ['tag', 'source', 'category'] }, id: uuid } } as const;
  const articleVote = { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['value', 'votedAt'], properties: { value: { enum: [-1, 0, 1] }, votedAt: { type: 'string' } } }] } as const;
  const feedbackResponse = { type: 'object', required: ['targets', 'articleVote'], properties: { articleVote: { ...articleVote, description: 'Thumbs-up/down on the whole article; applies to every target without its own vote' }, targets: { type: 'array', items: { type: 'object', required: ['type', 'id', 'label', 'detached', 'value', 'votedAt', 'preference', 'signals'], properties: { type: { enum: ['tag', 'source', 'category'] }, id: uuid, label: { type: 'string' }, detached: { type: 'boolean' }, value: { enum: [-1, 0, 1, null] }, votedAt: nullableString, preference: preferenceValue, signals: signalCount } } } } } as const;
  app.get<{ Params: { id: string } }>('/api/v1/articles/:id/feedback', { schema: { params: idParams, response: { 200: feedbackResponse, ...commonResponses } } }, async (request, reply) => {
    const targets = await preferences.list(request.params.id); return targets ? { targets, articleVote: await reader.getArticleVote(request.params.id) } : reply.code(404).send(notFound(request.id));
  });
  app.post<{ Params: { id: string }; Body: { value: VoteValue; targets: FeedbackTarget[] } }>('/api/v1/articles/:id/feedback', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['value', 'targets'], properties: { value: { enum: [-1, 0, 1] }, targets: { type: 'array', minItems: 1, maxItems: 100, items: feedbackTarget } } }, response: { 200: feedbackResponse, ...commonResponses } } }, async (request, reply) => {
    const result = await preferences.vote(request.params.id, request.body.value, request.body.targets);
    if (result === 'not_found') return reply.code(404).send(notFound(request.id));
    if (result === 'invalid') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid target', requestId: request.id } });
    broadcast('article.changed', request.params.id);
    return { targets: (await preferences.list(request.params.id)) ?? [], articleVote: await reader.getArticleVote(request.params.id) };
  });
  // Thumbs-up/down on the whole article; DELETE removes it. The response is the refreshed feedback state.
  const articleVoteReply = async (request: { id: string; params: { id: string } }, reply: { code: (status: number) => { send: (body: unknown) => unknown } }, value: VoteValue | null) => {
    if (!await reader.setArticleVote(request.params.id, value)) return reply.code(404).send(notFound(request.id));
    broadcast('article.changed', request.params.id);
    return { targets: (await preferences.list(request.params.id)) ?? [], articleVote: await reader.getArticleVote(request.params.id) };
  };
  app.put<{ Params: { id: string }; Body: { value: VoteValue } }>('/api/v1/articles/:id/vote', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['value'], properties: { value: { enum: [-1, 0, 1] } } }, response: { 200: feedbackResponse, ...commonResponses } } }, async (request, reply) => articleVoteReply(request, reply, request.body.value));
  app.delete<{ Params: { id: string } }>('/api/v1/articles/:id/vote', { schema: { params: idParams, response: { 200: feedbackResponse, ...commonResponses } } }, async (request, reply) => articleVoteReply(request, reply, null));
  // Implicit feedback: the first expansion of the article, its summary or its raw text. Idempotent; no event, the reader list does not change.
  for (const [path, what] of [['opened', 'article'], ['summary-opened', 'summary'], ['content-opened', 'content']] as const) {
    app.post<{ Params: { id: string } }>(`/api/v1/articles/:id/${path}`, { schema: { params: idParams, body: { type: 'object', additionalProperties: false, maxProperties: 0 }, response: { 200: okResponse, ...commonResponses } } }, async (request, reply) => (await reader.markOpened(request.params.id, what)) ? { ok: true } : reply.code(404).send(notFound(request.id)));
  }
  app.delete<{ Params: { id: string; kind: 'tags' | 'sources' | 'categories'; targetId: string } }>('/api/v1/articles/:id/feedback/:kind/:targetId', { schema: { params: { type: 'object', additionalProperties: false, required: ['id', 'kind', 'targetId'], properties: { id: uuid, kind: { enum: ['tags', 'sources', 'categories'] }, targetId: uuid } }, response: { 200: { type: 'object', required: ['ok'], properties: { ok: { const: true } } }, ...commonResponses } } }, async (request, reply) => {
    if (!await preferences.remove(request.params.id, { tags: 'tag', sources: 'source', categories: 'category' }[request.params.kind] as FeedbackTarget['type'], request.params.targetId)) return reply.code(404).send(notFound(request.id));
    broadcast('article.changed', request.params.id);
    return { ok: true };
  });
  app.patch<{ Params: { id: string }; Body: { isRead?: boolean; isFavorite?: boolean } }>('/api/v1/articles/:id', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { isRead: { type: 'boolean' }, isFavorite: { type: 'boolean' } } }, response: { 200: articleSchema, ...commonResponses } } }, async (request, reply) => { const row = await reader.patch(request.params.id, request.body); if (!row) return reply.code(404).send(notFound(request.id)); broadcast('article.changed', row.id); return articleDto(row); });
  // Bulk local read state for the screening toolbar; no FreshRSS acknowledgement and no per-article event.
  app.post<{ Body: { ids: string[]; isRead: boolean } }>('/api/v1/articles/read-state', { schema: { body: { type: 'object', additionalProperties: false, required: ['ids', 'isRead'], properties: { ids: { type: 'array', minItems: 1, maxItems: 100, items: uuid }, isRead: { type: 'boolean' } } }, response: { 200: { type: 'object', required: ['updated'], properties: { updated: { type: 'integer' } } }, ...commonResponses } } }, async request => ({ updated: await reader.setReadState(request.body.ids, request.body.isRead) }));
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
  app.get('/api/v1/events', async (request, reply) => { if (clients.size >= 100) return reply.code(503).send({ error: { code: 'STREAM_LIMIT', message: 'Stream limit reached', requestId: request.id } }); reply.hijack(); const res = reply.raw; res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive', 'content-security-policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'", 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }); res.write(': connected\n\n'); clients.add(res); if (clients.size === 1) void pollActivity().catch(() => {}); request.raw.on('close', () => dropClient(res)); });
  return app;
}
