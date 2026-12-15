import type { FastifyInstance } from 'fastify';
import { CatalogStore, CatalogCollision } from '../infra/catalog-store.js';
import { MAX_SOURCE_DEFAULT_TAGS, SourceDefaultsStore } from '../infra/source-defaults-store.js';
import { tagCleanupGroups } from '../infra/tag-cleanup.js';
import { TagMergeStore } from '../infra/tag-merge-store.js';
import { TagPolicyStore } from '../infra/tag-policy-store.js';
import type { ScoreDefinitionInput } from '../../../../shared/scores.js';
import { TAG_POLICY_BOUNDS, type TagPolicy } from '../../../../shared/tag-policy.js';
import { fallbackCategoryId, normalizeTagLabel } from '../../../../shared/taxonomy.js';
import type pg from 'pg';
import type { Database } from '../../../kernel/db/client.js';
import { notFound, type EventHub } from '../../../kernel/http/plumbing.js';
import { commonResponses, errorSchema, idParams, nullableString, okResponse, scoreBooleanFields, uuid } from '../../../kernel/http/schemas.js';
import { Type } from 'typebox';
import { bindReadOperation } from '../../../kernel/http/operations.js';
import { defineReadOperation, noInput, type ReadOperation } from '../../../kernel/operations.js';

const catalogLabel = { type: 'string', description: 'After normalization, 1–200 characters; must not contain NUL.' } as const;
const catalogCreateBody = { type: 'object', additionalProperties: false, required: ['label'], properties: { label: catalogLabel } } as const;
const catalogPatchBody = { oneOf: [catalogCreateBody, { type: 'object', additionalProperties: false, required: ['archived'], properties: { archived: { const: true } } }] } as const;
const scoreProperties = { name: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' }, description: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S' }, prompt: { type: 'string', minLength: 1, maxLength: 10000, pattern: '\\S' }, autoSummaryMinScore: { type: ['number', 'null'], minimum: 0, maximum: 100 }, weight: { type: 'number', minimum: 0, maximum: 5, description: 'Share in the total (Gesamtwert); 0 leaves it out' }, ...Object.fromEntries(scoreBooleanFields.map(key => [key, { type: 'boolean' }])) };
// autoSummaryMinScore (null), includeCategoryWeight and lowerIsBetter (false) and weight (1) are optional on creation so clients written before them keep working.
// `invertColors` is the former name of `lowerIsBetter`, still accepted so older clients (an open tab, an agent) keep working.
const inputProperties = { ...scoreProperties, invertColors: { type: 'boolean', deprecated: true, description: 'Former name of lowerIsBetter' } };
const scoreBody = { type: 'object', additionalProperties: false, required: Object.keys(scoreProperties).filter(key => !['autoSummaryMinScore', 'includeCategoryWeight', 'lowerIsBetter', 'weight'].includes(key)), properties: inputProperties };
const scorePatchBody = { type: 'object', additionalProperties: false, minProperties: 1, properties: inputProperties };
/** Maps the former `invertColors` onto `lowerIsBetter` (which wins when both are sent). */
function scoreInput<T extends { lowerIsBetter?: boolean; invertColors?: boolean }>(body: T): Omit<T, 'invertColors'> {
  const { invertColors, ...rest } = body;
  return invertColors === undefined || rest.lowerIsBetter !== undefined ? rest : { ...rest, lowerIsBetter: invertColors };
}
const scoreRecord = { type: 'object', required: ['id', 'kind', ...Object.keys(scoreProperties), 'deletedAt'], properties: { id: uuid, kind: { enum: ['model', 'composite'], description: 'composite: the total (Gesamtwert), computed from the model scores; it has no prompt of its own' }, ...scoreProperties, name: { type: 'string' }, description: { type: 'string' }, prompt: { type: 'string' }, deletedAt: nullableString } };
const catalogRecord = (kind: 'categories' | 'tags') => ({ type: 'object', required: kind === 'tags' ? ['id', 'label', 'key', 'archivedAt'] : ['id', 'label', 'archivedAt'], properties: { id: uuid, label: { type: 'string' }, ...(kind === 'tags' ? { key: { type: 'string' } } : {}), archivedAt: nullableString } });
const catalogRefSchema = { type: 'object', required: ['id', 'label', 'archivedAt'], properties: { id: uuid, label: { type: 'string' }, archivedAt: nullableString } } as const;
const sourceDefaultsItemSchema = { type: 'object', required: ['id', 'title', 'iconUrl', 'articleCount', 'unreadCount', 'defaultCategory', 'defaultTags', 'manualOffset'], properties: { id: uuid, title: nullableString, iconUrl: nullableString, articleCount: { type: 'integer' }, unreadCount: { type: 'integer' }, defaultCategory: { oneOf: [{ type: 'null' }, catalogRefSchema] }, defaultTags: { type: 'array', maxItems: MAX_SOURCE_DEFAULT_TAGS, items: catalogRefSchema }, manualOffset: { type: 'number' } } } as const;
const sourceDefaultsBody = { type: 'object', additionalProperties: false, required: ['categoryId', 'tagIds'], properties: { categoryId: { type: ['string', 'null'], format: 'uuid' }, tagIds: { type: 'array', maxItems: MAX_SOURCE_DEFAULT_TAGS, uniqueItems: true, items: uuid } } } as const;
export type CatalogRouteDependencies = { db: Database; pool: pg.Pool };

/** Categories and tags, score definitions and category prompts, article assignments, tag merge and policy, source defaults. */
export function registerCatalogRoutes(app: FastifyInstance, deps: CatalogRouteDependencies, events: EventHub): ReadOperation[] {
  const { broadcast } = events;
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
  const listScores = defineReadOperation({
    name: 'catalog.listScores', description: 'List the score definitions (including inactive and deleted ones) in display order, with their prompts and settings.',
    input: noInput, output: Type.Unsafe<{ items: Awaited<ReturnType<CatalogStore['listScoreDefinitions']>> }>({ type: 'object', required: ['items'], properties: { items: { type: 'array', items: scoreRecord } } }),
  }, async () => ({ items: await catalog.listScoreDefinitions() }));
  bindReadOperation(app, '/api/v1/scores', 'none', listScores, scoreErrors);
  app.post<{ Body: Omit<ScoreDefinitionInput, 'autoSummaryMinScore' | 'includeCategoryWeight'> & { autoSummaryMinScore?: number | null; includeCategoryWeight?: boolean; invertColors?: boolean } }>('/api/v1/scores', { schema: { body: scoreBody, response: { 201: scoreRecord, ...scoreErrors } } }, async (request, reply) => reply.code(201).send(await catalog.createScoreDefinition({ ...scoreInput(request.body), autoSummaryMinScore: request.body.autoSummaryMinScore ?? null, includeCategoryWeight: request.body.includeCategoryWeight ?? false, lowerIsBetter: scoreInput(request.body).lowerIsBetter ?? false, weight: request.body.weight ?? 1 })));
  // Static path before the :id routes. The display order of the scores that are not deleted.
  app.put<{ Body: { ids: string[] } }>('/api/v1/scores/order', { schema: { body: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', maxItems: 500, items: uuid } } }, response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: scoreRecord } } }, ...scoreErrors } } }, async (request, reply) => {
    const items = await catalog.reorderScoreDefinitions(request.body.ids);
    return items ? { items } : reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'The order must name every score that is not deleted exactly once', requestId: request.id } });
  });
  app.patch<{ Params: { id: string }; Body: Partial<ScoreDefinitionInput> & { invertColors?: boolean } }>('/api/v1/scores/:id', { schema: { params: idParams, body: scorePatchBody, response: { 200: scoreRecord, ...scoreErrors } } }, async (request, reply) => {
    const row = await catalog.updateScoreDefinition(request.params.id, scoreInput(request.body));
    if (row === 'composite_fixed') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'The total takes only name, description, active and autoSummaryMinScore', requestId: request.id } });
    if (row) return row;
    const existing = (await catalog.listScoreDefinitions()).find(item => item.id === request.params.id.toLowerCase());
    return existing ? reply.code(409).send({ error: { code: 'DELETED', message: 'Score definition is deleted', requestId: request.id } }) : reply.code(404).send(notFound(request.id));
  });
  const scoreDeleteSchema = { params: idParams, response: { 200: scoreRecord, ...scoreErrors } };
  // Document the JSON object clients send without narrowing the existing accepted JSON bodies.
  app.delete<{ Params: { id: string } }>('/api/v1/scores/:id', { schema: scoreDeleteSchema, config: { swaggerTransform: ({ url, schema }) => ({ url, schema: { ...schema, body: { type: 'object' } } }) } }, async (request, reply) => {
    const row = await catalog.deleteScoreDefinition(request.params.id, new Date());
    if (row === 'composite') return reply.code(409).send({ error: { code: 'COMPOSITE', message: 'The total cannot be deleted; deactivate it instead', requestId: request.id } });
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
  const sourceDefaults = new SourceDefaultsStore(deps.pool);
  app.get('/api/v1/settings/sources', { schema: { response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: sourceDefaultsItemSchema } } }, ...commonResponses } } }, async () => ({ items: await sourceDefaults.list() }));
  app.put<{ Params: { id: string }; Body: { categoryId: string | null; tagIds: string[] } }>('/api/v1/sources/:id/defaults', { schema: { params: idParams, body: sourceDefaultsBody, response: { 200: sourceDefaultsItemSchema, ...commonResponses } } }, async (request, reply) => {
    const result = await sourceDefaults.setDefaults(request.params.id, request.body.categoryId, request.body.tagIds);
    if (result.kind === 'not_found') return reply.code(404).send(notFound(request.id));
    if (result.kind !== 'ok') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: result.kind === 'invalid_category' ? 'Invalid category' : 'Invalid tags', requestId: request.id } });
    broadcast('settings.changed', 'source-defaults');
    return result.item;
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
  return [listScores];
}
