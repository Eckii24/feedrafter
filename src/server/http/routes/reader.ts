import type { FastifyInstance } from 'fastify';
import { listReaderArticles, listReaderGroups, InvalidCursor, MAX_READER_GROUPS, type ReaderQuery } from '../../adapters/postgres/reader-query.js';
import { ReaderSettingsStore, readScoreColors, writeScoreColors, type ReaderSettings } from '../../adapters/postgres/reader-settings-store.js';
import { ReaderStore } from '../../adapters/postgres/reader-store.js';
import { ReaderViewStore, MAX_READER_VIEWS, type ReaderViewFilters } from '../../adapters/postgres/reader-view-store.js';
import { groupByValues, groupKeyPattern, scoreColorPattern, validColors, validThresholds, type GroupBy, type ScoreThresholds } from '../../../shared/grouping.js';
import type { HttpDependencies } from '../app.js';
import { notFound, type EventHub } from '../../kernel/http/plumbing.js';
import { articleDto, articleSchema } from '../article-schema.js';
import { commonResponses, errorSchema, idParams, nullableString, okResponse, uuid, uuidList, uuidPattern } from '../../kernel/http/schemas.js';

const categoryRef = { type: 'object', required: ['id', 'label'], properties: { id: uuid, label: { type: 'string' } } } as const;
const articleReadSchema = { ...articleSchema, required: [...articleSchema.required, 'hasSummary', 'hasFeedback', 'karakeepState'], properties: { ...articleSchema.properties, karakeepState: { enum: ['none', 'pending', 'saved', 'uncertain'], description: 'Karakeep request of the article: none, queued/running, confirmed saved, or needs a manual check' }, hasFeedback: { type: 'boolean', description: 'At least one saved non-neutral vote on a tag, the source or a category (current or detached)' }, hasSummary: { type: 'boolean', description: 'A saved summary exists, even if it is limited or outdated' } } } as const;
const articleListItemSchema = { ...articleReadSchema, required: [...articleReadSchema.required, 'category'], properties: { ...articleReadSchema.properties, category: { oneOf: [{ type: 'null' }, categoryRef] } } } as const;
/** Article list, groups and state, implicit open signals, reader settings, score colours and saved views. */
export function registerReaderRoutes(app: FastifyInstance, deps: HttpDependencies, events: EventHub) {
  const { broadcast } = events;
  const reader = new ReaderStore(deps.db);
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
  // Implicit feedback: the first expansion of the article, its summary or its raw text. Idempotent; no event, the reader list does not change.
  for (const [path, what] of [['opened', 'article'], ['summary-opened', 'summary'], ['content-opened', 'content']] as const) {
    app.post<{ Params: { id: string } }>(`/api/v1/articles/:id/${path}`, { schema: { params: idParams, body: { type: 'object', additionalProperties: false, maxProperties: 0 }, response: { 200: okResponse, ...commonResponses } } }, async (request, reply) => (await reader.markOpened(request.params.id, what)) ? { ok: true } : reply.code(404).send(notFound(request.id)));
  }
  app.patch<{ Params: { id: string }; Body: { isRead?: boolean; isFavorite?: boolean } }>('/api/v1/articles/:id', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { isRead: { type: 'boolean' }, isFavorite: { type: 'boolean' } } }, response: { 200: articleSchema, ...commonResponses } } }, async (request, reply) => { const row = await reader.patch(request.params.id, request.body); if (!row) return reply.code(404).send(notFound(request.id)); broadcast('article.changed', row.id); return articleDto(row); });
  // Bulk local read state for the screening toolbar; no FreshRSS acknowledgement and no per-article event.
  app.post<{ Body: { ids: string[]; isRead: boolean } }>('/api/v1/articles/read-state', { schema: { body: { type: 'object', additionalProperties: false, required: ['ids', 'isRead'], properties: { ids: { type: 'array', minItems: 1, maxItems: 100, items: uuid }, isRead: { type: 'boolean' } } }, response: { 200: { type: 'object', required: ['updated'], properties: { updated: { type: 'integer' } } }, ...commonResponses } } }, async request => ({ updated: await reader.setReadState(request.body.ids, request.body.isRead) }));
}
