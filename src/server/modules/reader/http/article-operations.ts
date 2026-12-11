import { Type } from 'typebox';
import { importContextKinds } from '../../../kernel/db/schema/index.js';
import type { Database } from '../../../kernel/db/client.js';
import { idParams, nullableString, uuid, uuidList } from '../../../kernel/http/schemas.js';
import { defineReadOperation } from '../../../kernel/operations.js';
import { groupKeyPattern } from '../../../../shared/grouping.js';
import { listReaderArticles, type ReaderQuery } from '../infra/reader-query.js';
import { ReaderStore } from '../infra/reader-store.js';
import { articleDto, articleSchema } from './article-schema.js';

const categoryRef = { type: 'object', required: ['id', 'label'], properties: { id: uuid, label: { type: 'string' } } } as const;
const articleReadSchema = { ...articleSchema, required: [...articleSchema.required, 'hasSummary', 'hasFeedback', 'karakeepState', 'origin'], properties: { ...articleSchema.properties, origin: { type: 'string', enum: importContextKinds }, karakeepState: { enum: ['none', 'pending', 'saved', 'uncertain'], description: 'Karakeep request of the article: none, queued/running, confirmed saved, or needs a manual check' }, readingListState: { enum: ['none', 'pending', 'saved', 'uncertain'], description: 'Save state in the selected reading list backend' }, hasFeedback: { type: 'boolean', description: 'At least one saved non-neutral vote on a tag, the source or a category (current or detached)' }, hasSummary: { type: 'boolean', description: 'A saved summary exists, even if it is limited or outdated' } } } as const;
const articleListItemSchema = { ...articleReadSchema, required: [...articleReadSchema.required, 'category'], properties: { ...articleReadSchema.properties, category: { oneOf: [{ type: 'null' }, categoryRef] } } } as const;
const defaults = { read: 'unread', sort: 'date', direction: 'desc', limit: 50 } as const;
const searchInput = Type.Unsafe<Partial<ReaderQuery>>({ type: 'object', additionalProperties: false, properties: {
  read: { enum: ['unread', 'read', 'all'], default: defaults.read }, sort: { enum: ['date', 'title', 'score'], default: defaults.sort }, direction: { enum: ['asc', 'desc'], default: defaults.direction }, limit: { type: 'integer', minimum: 1, maximum: 100, default: defaults.limit }, source: uuidList('Articles from any of these sources'), scoreId: { ...uuid, description: 'Required for score sort; must identify an active, non-deleted score' }, kind: { enum: ['article', 'video'] }, title: { type: 'string', minLength: 1, maxLength: 200 }, cursor: { type: 'string', minLength: 1, maxLength: 4096 }, offset: { type: 'integer', minimum: 0, maximum: 1000000, description: 'Skip this many matches (not combinable with cursor)' }, favorite: { type: 'boolean', description: 'Only true filters, independent of read state' }, feedback: { type: 'boolean', description: 'Filter by presence (true) or absence (false) of a non-neutral vote' }, tag: uuidList('Articles carrying any of these tags'), category: uuidList('Articles in any of these categories'), summary: { type: 'boolean', description: 'Filter by presence (true) or absence (false) of a saved summary' },
  readingList: { type: 'boolean', description: 'Only true restricts to active native reading list membership; no remote reads' },
  group: { type: 'string', pattern: groupKeyPattern, description: 'Only the articles of one group from /api/v1/article-groups (its key)' },
} });

function articleDetail(row: NonNullable<Awaited<ReturnType<ReaderStore['getArticle']>>>) {
  const { origin, hasSummary, hasFeedback, karakeepState, readingListState } = row;
  return { ...articleDto(row), origin, hasSummary, hasFeedback, karakeepState, readingListState };
}

export function createArticleOperations(db: Database) {
  const reader = new ReaderStore(db);
  const search = defineReadOperation({
    name: 'reader.searchArticles', description: 'Search reader articles by title, optionally filtered by read state, category, tag, or source.',
    input: searchInput,
    output: Type.Unsafe<Awaited<ReturnType<typeof listReaderArticles>>>({ type: 'object', required: ['items', 'nextCursor', 'total'], properties: { items: { type: 'array', items: articleListItemSchema }, nextCursor: nullableString, total: { type: 'integer', minimum: 0, description: 'All articles matching the filters' } } }),
  }, query => listReaderArticles(db, { ...defaults, ...query }));
  const get = defineReadOperation({
    name: 'reader.getArticle', description: 'Get one reader article’s metadata and reader state by its ID.',
    input: Type.Unsafe<{ id: string }>(idParams), output: Type.Unsafe<ReturnType<typeof articleDetail>>(articleReadSchema),
  }, async ({ id }) => { const row = await reader.getArticle(id); return row ? articleDetail(row) : null; });
  return { search, get };
}