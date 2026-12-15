import type { FastifyInstance } from 'fastify';
import { PreferenceAdminStore, type PreferenceKind, type PreferenceQuery } from '../infra/preference-admin-store.js';
import { PreferenceStore, type FeedbackTarget } from '../infra/preference-store.js';
import { ArticleVoteStore } from '../infra/article-vote-store.js';
import type { VoteValue } from '../domain/preferences.js';
import { preferenceExplanationSchema } from '../../../../shared/preference-explanation.js';
import { SIGNAL_WEIGHT_KEYS, type SignalWeights } from '../../../../shared/preferences.js';
import type pg from 'pg';
import type { Database } from '../../../kernel/db/client.js';
import { notFound, type EventHub } from '../../../kernel/http/plumbing.js';
import { commonResponses, idParams, nullableString, uuid } from '../../../kernel/http/schemas.js';
import { Type } from 'typebox';
import { bindReadOperation } from '../../../kernel/http/operations.js';
import { defineReadOperation, type ReadOperation } from '../../../kernel/operations.js';

export type PreferenceRouteDependencies = { db: Database; pool: pg.Pool };

const explained = { tags: ['Tag', 'tag'], sources: ['Source', 'source'], categories: ['Category', 'category'] } as const satisfies Record<PreferenceKind, readonly [string, string]>;
type Explanation = NonNullable<Awaited<ReturnType<PreferenceAdminStore['explain']>>>;

/** `preferences.explainTag|Source|Category`: how one target's preference comes about (read only). */
function createPreferenceOperations(store: PreferenceAdminStore) {
  const explain = (kind: PreferenceKind) => defineReadOperation({
    name: `preferences.explain${explained[kind][0]}`,
    description: `Explain the current preference of one ${explained[kind][1]}: its signals, manual adjustment, baseline and rank.`,
    input: Type.Unsafe<{ id: string }>(idParams), output: Type.Unsafe<Explanation>(preferenceExplanationSchema),
  }, ({ id }) => store.explain(kind, id));
  return { tags: explain('tags'), sources: explain('sources'), categories: explain('categories') };
}

/** Preference settings and lists, manual offsets, per-article feedback and the article vote. Returns its read operations. */
export function registerPreferenceRoutes(app: FastifyInstance, deps: PreferenceRouteDependencies, events: EventHub): ReadOperation[] {
  const { broadcast } = events;
  const votes = new ArticleVoteStore(deps.db); const preferences = new PreferenceStore(deps.pool);
  const preferenceAdmin = new PreferenceAdminStore(deps.pool);
  const explainOperations = createPreferenceOperations(preferenceAdmin);
  const signalWeightProperties = {
    target: { type: 'number', exclusiveMinimum: 0, description: 'A vote on one source, category or tag' }, article: { type: 'number', exclusiveMinimum: 0, description: 'A thumbs-up/down on the whole article' },
    summaryOpened: { type: 'number', minimum: 0 }, contentOpened: { type: 'number', minimum: 0, description: 'Raw text expanded' }, favorite: { type: 'number', minimum: 0 }, bookmark: { type: 'number', minimum: 0, description: 'Active bookmark' }, outbox: { type: 'number', minimum: 0, description: 'Marked for the outbox (Weitergeben)' },
    skip: { type: 'number', maximum: 0, description: 'Marked read without opening it' },
  } as const;
  const signalWeights = { type: 'object', additionalProperties: false, required: [...SIGNAL_WEIGHT_KEYS], properties: signalWeightProperties } as const;
  const preferenceSettings = { type: 'object', required: ['halfLifeDays', 'weights'], properties: { halfLifeDays: { type: 'number', exclusiveMinimum: 0 }, weights: signalWeights } } as const;
  const preferenceSettingsPatch = { type: 'object', additionalProperties: false, minProperties: 1, properties: { halfLifeDays: { type: 'number', exclusiveMinimum: 0 }, weights: { type: 'object', additionalProperties: false, minProperties: 1, properties: signalWeightProperties } } } as const;
  app.get('/api/v1/settings/preferences', { schema: { response: { 200: preferenceSettings, ...commonResponses } } }, async () => preferenceAdmin.settings());
  app.patch<{ Body: { halfLifeDays?: number; weights?: Partial<SignalWeights> } }>('/api/v1/settings/preferences', { schema: { body: preferenceSettingsPatch, response: { 200: preferenceSettings, ...commonResponses } } }, async (request, reply) => {
    try { return await preferenceAdmin.setSettings(request.body); }
    catch (error) { if (error instanceof RangeError) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: error.message, requestId: request.id } }); throw error; }
  });
  const offsetBody = { type: 'object', additionalProperties: false, required: ['manualOffset'], properties: { manualOffset: { type: 'number' } } } as const;
  const offsetResponse = { type: 'object', required: ['id', 'manualOffset'], properties: { id: uuid, manualOffset: { type: 'number' } } } as const;
  const preferenceValue = { type: 'number', minimum: -1, maximum: 1, description: 'Personal preference relative to the average article: −1..+1, ranked separately per type; 0 = average or no evidence' } as const;
  const signalCount = { type: 'integer', minimum: 0, description: 'Articles with a vote or implicit signal for this target (evidence, not decayed)' } as const;
  const preferenceItem = { type: 'object', required: ['id', 'label', 'archivedAt', 'manualOffset', 'preference', 'signals', 'positive', 'negative', 'articleCount'], properties: { id: uuid, label: { type: 'string' }, archivedAt: nullableString, manualOffset: { type: 'number', description: 'Counts as that many extra own +1 votes' }, preference: preferenceValue, signals: signalCount, positive: { type: 'integer' }, negative: { type: 'integer' }, articleCount: { type: 'integer', description: 'Articles carrying it (tags) or in it (sources, categories)' } } } as const;
  const preferencePage = { type: 'object', required: ['asOf', 'halfLifeDays', 'items', 'nextCursor'], properties: { asOf: { type: 'string' }, halfLifeDays: { type: 'number' }, items: { type: 'array', items: preferenceItem }, nextCursor: nullableString } } as const;
  const preferenceVotes = { type: 'object', required: ['asOf', 'halfLifeDays', 'truncated', 'items'], properties: { asOf: { type: 'string' }, halfLifeDays: { type: 'number' }, truncated: { type: 'boolean' }, items: { type: 'array', items: { type: 'object', required: ['articleId', 'title', 'value', 'votedAt', 'contribution'], properties: { articleId: uuid, title: nullableString, value: { enum: [-1, 0, 1] }, votedAt: { type: 'string' }, contribution: { type: 'number' } } } } } } as const;
  for (const kind of ['tags', 'sources', 'categories'] as const satisfies readonly PreferenceKind[]) {
    bindReadOperation(app, `/api/v1/preferences/${kind}/:id/explanation`, 'params', explainOperations[kind]);
    app.get<{ Params: { id: string } }>(`/api/v1/preferences/${kind}/:id/votes`, { schema: { params: idParams, response: { 200: preferenceVotes, ...commonResponses } } }, async (request, reply) => (await preferenceAdmin.listVotes(kind, request.params.id)) ?? reply.code(404).send(notFound(request.id)));
    app.patch<{ Params: { id: string }; Body: { manualOffset: number } }>(`/api/v1/${kind}/:id/preference`, { schema: { params: idParams, body: offsetBody, response: { 200: offsetResponse, ...commonResponses } } }, async (request, reply) => (await preferenceAdmin.setOffset(kind, request.params.id, request.body.manualOffset)) ?? reply.code(404).send(notFound(request.id)));
    app.get<{ Querystring: PreferenceQuery }>(`/api/v1/preferences/${kind}`, { schema: { querystring: { type: 'object', additionalProperties: false, properties: { query: { type: 'string', maxLength: 200, pattern: '^[^\\u0000]*$' }, sort: { enum: ['name', 'preference', 'signals', 'positive', 'negative', 'votes', 'articles'], default: 'name' }, direction: { enum: ['asc', 'desc'], default: 'asc' }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 }, cursor: { type: 'string', minLength: 1, maxLength: 2048 }, includeArchived: { type: 'boolean', default: true } } }, response: { 200: preferencePage, ...commonResponses } } }, async request => preferenceAdmin.list(kind, request.query));
  }
  const feedbackTarget = { type: 'object', additionalProperties: false, required: ['type', 'id'], properties: { type: { enum: ['tag', 'source', 'category'] }, id: uuid } } as const;
  const articleVote = { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['value', 'votedAt'], properties: { value: { enum: [-1, 0, 1] }, votedAt: { type: 'string' } } }] } as const;
  const feedbackResponse = { type: 'object', required: ['targets', 'articleVote'], properties: { articleVote: { ...articleVote, description: 'Thumbs-up/down on the whole article; applies to every target without its own vote' }, targets: { type: 'array', items: { type: 'object', required: ['type', 'id', 'label', 'detached', 'value', 'votedAt', 'preference', 'signals'], properties: { type: { enum: ['tag', 'source', 'category'] }, id: uuid, label: { type: 'string' }, detached: { type: 'boolean' }, value: { enum: [-1, 0, 1, null] }, votedAt: nullableString, preference: preferenceValue, signals: signalCount } } } } } as const;
  app.get<{ Params: { id: string } }>('/api/v1/articles/:id/feedback', { schema: { params: idParams, response: { 200: feedbackResponse, ...commonResponses } } }, async (request, reply) => {
    const targets = await preferences.list(request.params.id); return targets ? { targets, articleVote: await votes.getArticleVote(request.params.id) } : reply.code(404).send(notFound(request.id));
  });
  app.post<{ Params: { id: string }; Body: { value: VoteValue; targets: FeedbackTarget[] } }>('/api/v1/articles/:id/feedback', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['value', 'targets'], properties: { value: { enum: [-1, 0, 1] }, targets: { type: 'array', minItems: 1, maxItems: 100, items: feedbackTarget } } }, response: { 200: feedbackResponse, ...commonResponses } } }, async (request, reply) => {
    const result = await preferences.vote(request.params.id, request.body.value, request.body.targets);
    if (result === 'not_found') return reply.code(404).send(notFound(request.id));
    if (result === 'invalid') return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: 'Invalid target', requestId: request.id } });
    broadcast('article.changed', request.params.id);
    return { targets: (await preferences.list(request.params.id)) ?? [], articleVote: await votes.getArticleVote(request.params.id) };
  });
  // Thumbs-up/down on the whole article; DELETE removes it. The response is the refreshed feedback state.
  const articleVoteReply = async (request: { id: string; params: { id: string } }, reply: { code: (status: number) => { send: (body: unknown) => unknown } }, value: VoteValue | null) => {
    if (!await votes.setArticleVote(request.params.id, value)) return reply.code(404).send(notFound(request.id));
    broadcast('article.changed', request.params.id);
    return { targets: (await preferences.list(request.params.id)) ?? [], articleVote: await votes.getArticleVote(request.params.id) };
  };
  app.put<{ Params: { id: string }; Body: { value: VoteValue } }>('/api/v1/articles/:id/vote', { schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['value'], properties: { value: { enum: [-1, 0, 1] } } }, response: { 200: feedbackResponse, ...commonResponses } } }, async (request, reply) => articleVoteReply(request, reply, request.body.value));
  app.delete<{ Params: { id: string } }>('/api/v1/articles/:id/vote', { schema: { params: idParams, response: { 200: feedbackResponse, ...commonResponses } } }, async (request, reply) => articleVoteReply(request, reply, null));
  app.delete<{ Params: { id: string; kind: 'tags' | 'sources' | 'categories'; targetId: string } }>('/api/v1/articles/:id/feedback/:kind/:targetId', { schema: { params: { type: 'object', additionalProperties: false, required: ['id', 'kind', 'targetId'], properties: { id: uuid, kind: { enum: ['tags', 'sources', 'categories'] }, targetId: uuid } }, response: { 200: { type: 'object', required: ['ok'], properties: { ok: { const: true } } }, ...commonResponses } } }, async (request, reply) => {
    if (!await preferences.remove(request.params.id, { tags: 'tag', sources: 'source', categories: 'category' }[request.params.kind] as FeedbackTarget['type'], request.params.targetId)) return reply.code(404).send(notFound(request.id));
    broadcast('article.changed', request.params.id);
    return { ok: true };
  });
  return Object.values(explainOperations);
}
