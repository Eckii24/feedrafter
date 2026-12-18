import type { FastifyInstance } from 'fastify';
import { countReaderArticles, listReaderGroups, InvalidCursor, MAX_READER_GROUPS, type ReaderQuery } from '../infra/reader-query.js';
import { ReaderSettingsStore, readScoreColors, writeScoreColors, type ReaderSettings } from '../infra/reader-settings-store.js';
import { ReaderStore } from '../infra/reader-store.js';
import { ReaderViewStore, MAX_READER_VIEWS, readListLayout, viewFilterQuery, writeListLayout, type ReaderViewFilters } from '../infra/reader-view-store.js';
import { isNormalListLayout, layoutActions, layoutInfos, menuSeparator, type ListLayout } from '../../../../shared/list-layout.js';
import { groupByValues, scoreColorPattern, timeZonePattern, validColors, validThresholds, type GroupBy, type ScoreThresholds } from '../../../../shared/grouping.js';
import type pg from 'pg';
import type { Database } from '../../../kernel/db/client.js';
import { notFound, type EventHub } from '../../../kernel/http/plumbing.js';
import { bindReadOperation } from '../../../kernel/http/operations.js';
import type { createArticleOperations } from './article-operations.js';
import { articleDto, articleSchema } from './article-schema.js';
import { commonResponses, errorSchema, idParams, nullableString, okResponse, uuid, uuidList, uuidPattern } from '../../../kernel/http/schemas.js';
import { Type } from 'typebox';
import { defineReadOperation, noInput, type ReadOperation } from '../../../kernel/operations.js';

/** Article list, groups and state, implicit open signals, reader settings, score colours and saved views. */
export function registerReaderRoutes(app: FastifyInstance, deps: { db: Database; pool: pg.Pool }, events: EventHub, operations: ReturnType<typeof createArticleOperations>): ReadOperation[] {
  const { broadcast } = events;
  const reader = new ReaderStore(deps.db);
  bindReadOperation(app, '/api/v1/articles', 'querystring', operations.search);
  // Groups of the filtered reader list with article counts over the whole result; each group is then listed with `group=<key>`.
  app.get<{ Querystring: Omit<ReaderQuery, 'sort' | 'direction' | 'limit' | 'cursor' | 'scoreId' | 'group'> & { by: GroupBy; scoreId?: string } }>('/api/v1/article-groups', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['by'], properties: {
    by: { enum: [...groupByValues] }, scoreId: { ...uuid, description: 'Required for by=score: an active score whose value bands of ten (90–100, 80–89, …, 0–9, none) are the groups' },
    tz: { type: 'string', maxLength: 64, pattern: timeZonePattern, description: 'IANA time zone of the calendar days for by=day (default UTC)' },
    read: { enum: ['unread', 'read', 'all'], default: 'unread' }, source: uuidList('Articles from any of these sources'), kind: { enum: ['article', 'video'] }, title: { type: 'string', minLength: 1, maxLength: 200 }, favorite: { type: 'boolean' }, feedback: { type: 'boolean' }, tag: uuidList('Articles carrying any of these tags'), category: uuidList('Articles in any of these categories'), summary: { type: 'boolean' },
    readingList: { type: 'boolean', description: 'true: only bookmarked articles; false: only articles without a bookmark' },
  minScoreId: { ...uuid, description: 'Score of the minScore filter (together with minScore)' }, minScore: { type: 'number', minimum: 0, maximum: 100, description: 'Only articles whose minScoreId value is at least this' },
  since: { type: 'integer', minimum: 1, maximum: 3650, description: 'Only articles published (or imported) within the last this many days' },
  q: { type: 'string', minLength: 1, maxLength: 200, description: 'Full-text search over title, summary and text; every word as a prefix, -word excludes' },
  } }, response: { 200: { type: 'object', required: ['items', 'truncated'], properties: { items: { type: 'array', maxItems: MAX_READER_GROUPS + 4, items: { type: 'object', required: ['key', 'id', 'label', 'count'], properties: { key: { type: 'string' }, id: nullableString, label: nullableString, count: { type: 'integer' } } } }, truncated: { type: 'boolean', description: 'More groups exist than listed; the smallest are left out' } } }, ...commonResponses } } }, async request => {
    const { by, scoreId, ...filters } = request.query;
    if ((by === 'score') !== (scoreId !== undefined)) throw new InvalidCursor('scoreId is required for by=score and only allowed there');
    return listReaderGroups(deps.db, { ...filters, by, ...(scoreId ? { scoreId } : {}) });
  });
  bindReadOperation(app, '/api/v1/articles/:id', 'params', operations.get);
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
    bookmark: { ...withState, description: 'Bookmarked (with) or not (without); absent in older views (both)' },
    minScoreId: { type: 'string', pattern: `^(${uuidPattern})?$`, description: 'Score of the minimum-score condition; empty for none' },
    minScore: { anyOf: [{ type: 'null' }, { type: 'number', minimum: 0, maximum: 100 }], description: 'Minimum value of minScoreId; null for none' },
    since: { enum: ['', '1', '7', '30', '365'], description: 'Published within the last this many days; empty for any time' },
    q: { type: 'string', maxLength: 200, description: 'Full-text search; empty for none' },
  } } as const;
  const viewName = { type: 'string', minLength: 1, maxLength: 60, pattern: '\\S' } as const;
  // Row layout per device; the shape is checked here, consistency (each item once per layer, tidy menu) by isNormalListLayout.
  // Besides the fixed items, one chip per score (`score:<definition id>`, see isScoreItem).
  const infoList = { type: 'array', maxItems: 50, items: { anyOf: [{ enum: [...layoutInfos] }, { type: 'string', pattern: '^score:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' }] } } as const;
  const actionList = { type: 'array', maxItems: layoutActions.length, items: { enum: [...layoutActions] } } as const;
  const deviceLayer = { type: 'object', additionalProperties: false, properties: {
    line1: infoList, line2: infoList, line3: infoList, left: actionList, right: actionList,
    menu: { type: 'array', maxItems: layoutActions.length + 10, items: { enum: [...layoutActions, menuSeparator] } },
  } } as const;
  const listLayoutSchema = { type: 'object', additionalProperties: false, required: ['mobile', 'desktop'], properties: { mobile: deviceLayer, desktop: deviceLayer },
    description: 'Row layout per device, in layers: each group (line1–3, left, right, menu; | separates menu items) is either set here or absent and then inherited. Desktop inherits from the settings, then the built-in row; mobile from its own settings layer, then the desktop chain. Items set in no group of the resolved row are hidden' } as const;
  const nullableLayout = { anyOf: [{ type: 'null' }, listLayoutSchema] } as const;
  const invalidLayout = (requestId: string) => ({ error: { code: 'INVALID_REQUEST', message: 'Each item may appear once per device layer, separators only between menu items', requestId } });
  const layoutValid = (layout: ListLayout | null | undefined) => layout === undefined || layout === null || isNormalListLayout(layout);
  const readerViewSchema = { type: 'object', required: ['id', 'name', 'filters', 'layout'], properties: { id: uuid, name: { type: 'string' }, filters: readerViewFiltersSchema, layout: nullableLayout } } as const;
  const readerViewList = { type: 'object', required: ['items'], properties: { items: { type: 'array', items: readerViewSchema } } } as const;
  const readerViews = new ReaderViewStore(deps.pool);
  const scoreFilterValid = (filters: ReaderViewFilters | undefined) => !filters || ((filters.sort === 'score') === (filters.scoreId !== '') && (filters.group === 'score') === Boolean(filters.groupScoreId)
    && Boolean(filters.minScoreId) === (filters.minScore !== undefined && filters.minScore !== null));
  const invalidView = (requestId: string) => ({ error: { code: 'INVALID_REQUEST', message: 'A score sort, score grouping or minimum score needs a score, and only those may name one', requestId } });
  const listViews = defineReadOperation({
    name: 'reader.listViews', description: 'List the saved reader views (name and complete list filter) in display order; the first is the start view.',
    input: noInput, output: Type.Unsafe<{ items: Awaited<ReturnType<ReaderViewStore['list']>> }>(readerViewList),
  }, async () => ({ items: await readerViews.list() }));
  bindReadOperation(app, '/api/v1/reader-views', 'none', listViews);
  // Default row layout of every view without its own.
  const listLayoutResponse = { type: 'object', required: ['layout', 'custom'], properties: { layout: listLayoutSchema, custom: { type: 'boolean', description: 'false: the built-in layout' } } } as const;
  app.get('/api/v1/settings/list-layout', { schema: { response: { 200: listLayoutResponse, ...commonResponses } } }, async () => readListLayout(deps.pool));
  app.put<{ Body: { layout: ListLayout | null } }>('/api/v1/settings/list-layout', { schema: { body: { type: 'object', additionalProperties: false, required: ['layout'], properties: { layout: nullableLayout } },
    response: { 200: listLayoutResponse, ...commonResponses } } }, async (request, reply) => {
    if (!layoutValid(request.body.layout)) return reply.code(400).send(invalidLayout(request.id));
    return writeListLayout(deps.pool, request.body.layout);
  });
  // How many articles each saved view lists right now (for the sidebar); null when a view's filter cannot be counted.
  app.get('/api/v1/reader-views/counts', { schema: { response: { 200: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: {
    type: 'object', required: ['id', 'count'], properties: { id: uuid, count: { type: ['integer', 'null'] } } } } } }, ...commonResponses } } }, async () => {
    const items = [];
    for (const view of await readerViews.list()) {
      let count: number | null = null;
      try { count = await countReaderArticles(deps.db, viewFilterQuery(view.filters)); } catch { /* an invalid stored filter counts as unknown */ }
      items.push({ id: view.id, count });
    }
    return { items };
  });
  app.post<{ Body: { name: string; filters: ReaderViewFilters; layout?: ListLayout | null } }>('/api/v1/reader-views', { schema: { body: { type: 'object', additionalProperties: false, required: ['name', 'filters'], properties: { name: viewName, filters: readerViewFiltersSchema, layout: nullableLayout } }, response: { 201: readerViewSchema, 409: errorSchema, ...commonResponses } } }, async (request, reply) => {
    if (!scoreFilterValid(request.body.filters)) return reply.code(400).send(invalidView(request.id));
    if (!layoutValid(request.body.layout)) return reply.code(400).send(invalidLayout(request.id));
    const created = await readerViews.create(request.body.name, request.body.filters, request.body.layout ?? null);
    return created ? reply.code(201).send(created) : reply.code(409).send({ error: { code: 'LIMIT', message: `At most ${MAX_READER_VIEWS} views`, requestId: request.id } });
  });
  // Static path before the :id routes; Fastify prefers it anyway, this keeps the reading order obvious.
  app.put<{ Body: { ids: string[] } }>('/api/v1/reader-views/order', { schema: { body: { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', maxItems: MAX_READER_VIEWS, items: uuid } } }, response: { 200: readerViewList, ...commonResponses } } }, async (request, reply) => {
    const items = await readerViews.reorder(request.body.ids);
    return items ? { items } : reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'The order must name every view exactly once', requestId: request.id } });
  });
  app.patch<{ Params: { id: string }; Body: { name?: string; filters?: ReaderViewFilters; layout?: ListLayout | null } }>('/api/v1/reader-views/:id', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { name: viewName, filters: readerViewFiltersSchema, layout: nullableLayout } }, response: { 200: readerViewSchema, ...commonResponses } } }, async (request, reply) => {
    if (!scoreFilterValid(request.body.filters)) return reply.code(400).send(invalidView(request.id));
    if (!layoutValid(request.body.layout)) return reply.code(400).send(invalidLayout(request.id));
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
  return [listViews];
}
