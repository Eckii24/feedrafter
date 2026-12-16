import { defaultListLayout, type ListLayout } from '../../src/shared/list-layout.js';
import type { Page, Route } from '@playwright/test';
import { DEFAULT_TAG_POLICY, tagPolicyProblem, type TagPolicy } from '../../src/shared/tag-policy.js';
import type { SavedSummary } from '../../src/web/lib/api.js';
import { createProcessingState, handleProcessing } from './processing-api';
import { computePreferences, type ArticleState } from '../../src/server/modules/preferences/domain/preferences.js';
import { DEFAULT_SIGNAL_WEIGHTS, type SignalWeights } from '../../src/shared/preferences.js';

/**
 * Stateful fake of the reader API for browser tests. Every request is recorded in `calls`
 * (as "METHOD /path") so tests can assert request counts. SSE is replaced by a controllable
 * fake: `window.__feed.emit(message)` delivers exactly the messages a test chooses.
 */
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Category for articles without a classification: it is never listed as a vote target. */
export const fallbackCategory = { id: uuid(1), label: 'Nicht zugeordnet' };

export const scoreDefinitions = [
  { id: uuid(101), name: 'Facts', active: true, deletedAt: null },
  { id: uuid(102), name: 'Signal', active: true, deletedAt: null },
  { id: uuid(103), name: 'Persönliche Relevanz', active: true, deletedAt: null },
];

export type MockArticle = {
  id: string; sourceId: string | null; title: string | null; url: string | null; author: string | null;
  publishedAt: string | null; importedAt: string; kind: 'article' | 'video'; isRead: boolean; isFavorite: boolean;
  outboxState: 'none' | 'marked' | 'done'; hasFeedback: boolean; scoreValue: number | null; category: { id: string; label: string } | null;
  karakeepState?: 'none' | 'pending' | 'saved' | 'uncertain';
};

export type ReaderMock = ReturnType<typeof createState>;
export type MockVoteTarget = 'tag' | 'source' | 'category';
/** One article's vote on a tag, the source or a category; `votedAt` is an ISO timestamp. */
export type MockVote = { articleId: string; type: MockVoteTarget; targetId: string; value: -1 | 0 | 1; votedAt: string };

export type MockViewFilters = { read: string; kind: string; sources: string[]; tags: string[]; categories: string[]; summary: string; feedback: string; title: string; sort: string; scoreId: string; direction: string };
export type MockView = { id: string; name: string; filters: MockViewFilters };
export const viewFilters = (patch: Partial<MockViewFilters> = {}): MockViewFilters =>
  ({ read: 'unread', kind: '', sources: [], tags: [], categories: [], summary: '', feedback: '', title: '', sort: 'date', scoreId: '', direction: 'desc', ...patch });
/** The four views the migration seeds from the former status buttons. */
export const defaultViews = (patch: Partial<MockViewFilters> = {}): MockView[] =>
  ([['Ungelesen', 'unread'], ['Alle', 'all'], ['Gelesen', 'read'], ['★ Favoriten', 'favorites']] as const)
    .map(([name, read], index) => ({ id: uuid(501 + index), name, filters: viewFilters({ ...patch, read }) }));

function createState(articles: MockArticle[]) {
  return {
    articles,
    calls: [] as string[],
    sources: [{ id: uuid(401), title: 'Quelle Eins', iconUrl: `/api/v1/sources/${uuid(401)}/icon` as string | null }],
    /** Saved reader views (GET/POST/PATCH/DELETE /api/v1/reader-views); the first is the start view. Seeded like migration 0022. */
    views: defaultViews(),
    /** Answer of GET /api/v1/reader-views/counts by view ID; views without an entry have no count. */
    viewCounts: {} as Record<string, number>,
    /** Stored default row layout (GET/PUT /api/v1/settings/list-layout); null is the built-in one. */
    listLayout: null as ListLayout | null,
    /** Lower bounds of the score colour levels (GET/PUT /api/v1/settings/score-colors). */
    scoreThresholds: [20, 40, 60, 80] as number[],
    /** One #rrggbb colour per level 0–4 (same endpoint). */
    scoreColors: ['#fb2c36', '#ff8904', '#ffba00', '#7ccf00', '#00bc7d'] as string[],
    tags: [{ id: uuid(201), label: 'Kubernetes', archivedAt: null }, { id: uuid(202), label: 'Sicherheit', archivedAt: null }, { id: uuid(203), label: 'Altlast', archivedAt: '2026-01-01T00:00:00Z' }],
    categories: [{ id: uuid(301), label: 'Technik', archivedAt: null }, { id: uuid(302), label: 'Politik', archivedAt: null }],
    attached: {} as Record<string, string[]>,
    /** Per-article votes behind feedback targets, preference lists and vote lists. Seed with `state.votes.push(...)`. */
    votes: [] as MockVote[],
    /** manualOffset by target id (tags, sources and categories share one id space in the mock). */
    offsets: {} as Record<string, number>,
    halfLifeDays: 90,
    /** Signal strengths behind GET/PATCH /api/v1/settings/preferences. */
    weights: { ...DEFAULT_SIGNAL_WEIGHTS } as SignalWeights,
    /** Thumbs-up/down on whole articles (PUT/DELETE /api/v1/articles/:id/vote). */
    articleVotes: {} as Record<string, { value: -1 | 0 | 1; votedAt: string }>,
    /** Limits, usage and import schedule behind the Verarbeitung tab; see processing-api.ts. */
    processing: createProcessingState(),
    /** Answer of GET/PATCH /api/v1/settings/tag-policy; PATCH validates like the server and merges partial bodies. */
    tagPolicy: { ...DEFAULT_TAG_POLICY } as TagPolicy,
    /** When set, the next tag-policy PATCH fails with this status instead of saving. */
    tagPolicyFailure: null as { status: number; message: string } | null,
    summaries: {} as Record<string, SavedSummary>,
    /** Karakeep configured; with `karakeepMirror` a new bookmark is mirrored and its task succeeds at once. */
    karakeepAvailable: false,
    karakeepMirror: false,
    nativeReadingList: new Set<string>(),
    activity: {
      worker: { state: 'online', lastSeenAt: new Date().toISOString(), processing: 'enabled' },
      import: null,
      counts: { running: 2, queued: 10, waiting: 2, paused: 0, failedRecent: 0 },
      items: [] as object[],
    } as Record<string, unknown>,
    content: { status: 'available', text: 'Rohtext Zeile eins\nZeile zwei', revision: 1, quality: 'usable', limitation: null, capturedAt: '2026-12-05T10:00:00Z' },
  };
}

export function article(n: number, overrides: Partial<MockArticle> = {}): MockArticle {
  return {
    id: uuid(n), sourceId: uuid(401), title: `Artikel ${n}`, url: `https://example.com/artikel-${n}`, author: null,
    publishedAt: '2026-12-04T08:00:00Z', importedAt: '2026-12-04T08:00:00Z', kind: 'article', isRead: false, isFavorite: false,
    outboxState: 'none', hasFeedback: false, scoreValue: null, category: { id: uuid(301), label: 'Technik' }, ...overrides,
  };
}

/** Init script: replaces EventSource with a fake that only delivers what the test emits. */
export const fakeEventSource = () => {
  class FakeEventSource {
    static CONNECTING = 0; static OPEN = 1; static CLOSED = 2;
    static instances: FakeEventSource[] = [];
    readyState = 0; onopen: ((event: Event) => void) | null = null; onmessage: ((event: MessageEvent) => void) | null = null; onerror: ((event: Event) => void) | null = null;
    constructor(readonly url: string) {
      FakeEventSource.instances.push(this);
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(new Event('open')); });
    }
    close() { this.readyState = 2; }
  }
  Object.defineProperty(window, 'EventSource', { value: FakeEventSource, configurable: true, writable: true });
  Object.defineProperty(window, '__feed', {
    value: {
      emit: (message: unknown) => {
        for (const source of FakeEventSource.instances) if (source.readyState === 1) source.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }));
      },
      /** Simulates a reconnect: the same stream reports open again. */
      reopen: () => {
        for (const source of FakeEventSource.instances) if (source.readyState === 1) source.onopen?.(new Event('open'));
      },
    },
  });
};

export async function mockReader(page: Page, articles: MockArticle[]): Promise<ReaderMock> {
  const state = createState(articles);
  await page.addInitScript(fakeEventSource);
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    state.calls.push(`${method} ${path}`);
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const body = (request.postData() ? JSON.parse(request.postData()!) : {}) as Record<string, unknown>;
    const find = (id: string) => state.articles.find(item => item.id === id);
    const withReaderFlags = (item: MockArticle) => {
      const summary = state.summaries[item.id];
      const readingListState = state.nativeReadingList.has(item.id) ? 'saved' : 'none';
      return { ...item, hasSummary: !!summary && summary.status !== 'missing', readingListState };
    };
    const catalogOf = (id: string) => {
      const article = find(id);
      const attachedTags = (state.attached[id] ?? []).map(tagId => state.tags.find(tag => tag.id === tagId)!).filter(Boolean);
      return { category: article?.category ?? { id: uuid(301), label: 'Technik', archivedAt: null }, tags: attachedTags, assignmentRevision: 1 };
    };
    // The list filters, shared by the list and the group counts like on the server.
    const matching = () => {
      const read = url.searchParams.get('read') ?? 'unread';
      const favorite = url.searchParams.get('favorite') === 'true';
      const list = (key: string) => url.searchParams.get(key)?.split(',') ?? null;
      const sources = list('source');
      const feedback = url.searchParams.get('feedback');
      const kind = url.searchParams.get('kind');
      const tags = list('tag');
      const categories = list('category');
      const summary = url.searchParams.get('summary');
      const bookmarked = url.searchParams.get('readingList');
      // The mock searches titles only, for both the old title filter and the full-text `q`.
      const title = (url.searchParams.get('title') ?? url.searchParams.get('q'))?.toLowerCase();
      return state.articles.filter(item => (read === 'all' || (read === 'read') === item.isRead) && (!favorite || item.isFavorite)
        && (!sources || sources.includes(item.sourceId ?? '')) && (feedback === null || item.hasFeedback === (feedback === 'true')) && (!kind || item.kind === kind)
        && (!tags || (state.attached[item.id] ?? []).some(id => tags.includes(id))) && (!categories || categories.includes(item.category?.id ?? ''))
        && (bookmarked === null || state.nativeReadingList.has(item.id) === (bookmarked === 'true')) && (!title || item.title?.toLowerCase().includes(title))
        && (summary === null || withReaderFlags(item).hasSummary === (summary === 'true')));
    };
    /** Group keys of an article, as /api/v1/article-groups names them. */
    const groupKeys = (item: MockArticle, by: string, scoreId: string | null): string[] => {
      if (by === 'category') return [`category:${item.category?.id ?? 'none'}`];
      if (by === 'source') return [`source:${item.sourceId ?? 'none'}`];
      if (by === 'tag') { const ids = state.attached[item.id] ?? []; return ids.length ? ids.map(id => `tag:${id}`) : ['tag:none']; }
      if (by === 'day') return [`day:${(item.publishedAt ?? item.importedAt).slice(0, 10)}`];
      const value = scoreRows(state, item.id).find(row => row.scoreTargetId === scoreId)?.value ?? null;
      return [`score:${scoreId}:${value === null ? 'none' : Math.min(9, Math.floor(value / 10))}`];
    };
    if (method === 'GET' && path === '/api/v1/articles') {
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const group = url.searchParams.get('group');
      const by = group?.split(':')[0] ?? '';
      const scoreId = by === 'score' ? group!.split(':')[1]! : null;
      // Offset cursors: enough for paging inside a group.
      const offset = group ? Number(url.searchParams.get('cursor') ?? 0) : 0;
      const all = matching().filter(item => !group || groupKeys(item, by, scoreId).includes(group));
      const items = all.slice(offset, offset + limit);
      return json({ items: items.map(withReaderFlags), nextCursor: group && offset + limit < all.length ? String(offset + limit) : null });
    }
    if (path === '/api/v1/settings/score-colors') {
      if (method === 'PUT') {
        const put = body as { thresholds: number[]; colors?: string[] };
        state.scoreThresholds = put.thresholds;
        if (put.colors) state.scoreColors = put.colors.map(color => color.toLowerCase());
      }
      return json({ thresholds: state.scoreThresholds, colors: state.scoreColors });
    }
    if (method === 'GET' && path === '/api/v1/article-groups') {
      const by = url.searchParams.get('by') ?? '';
      const scoreId = url.searchParams.get('scoreId');
      const counts = new Map<string, number>();
      for (const item of matching()) for (const key of groupKeys(item, by, scoreId)) counts.set(key, (counts.get(key) ?? 0) + 1);
      const label = (key: string) => {
        const id = key.split(':')[1]!;
        if (by === 'category') return state.categories.find(c => c.id === id)?.label ?? state.articles.find(a => a.category?.id === id)?.category?.label ?? null;
        if (by === 'source') return state.sources.find(source => source.id === id)?.title ?? null;
        if (by === 'tag') return state.tags.find(tag => tag.id === id)?.label ?? null;
        return null;
      };
      const items = by === 'score'
        ? ['9', '8', '7', '6', '5', '4', '3', '2', '1', '0', 'none'].map(band => ({ key: `score:${scoreId}:${band}`, id: band, label: null, count: counts.get(`score:${scoreId}:${band}`) ?? 0 }))
        : by === 'day' ? [...counts].map(([key, count]) => ({ key, id: key.slice(4), label: null, count })).sort((a, b) => b.id.localeCompare(a.id))
        : [...counts].map(([key, count]) => ({ key, id: key.endsWith(':none') ? null : key.split(':')[1]!, label: label(key), count }))
          .sort((a, b) => Number(a.id === null) - Number(b.id === null) || (a.label ?? '').localeCompare(b.label ?? ''));
      return json({ items, truncated: false });
    }
    if (method === 'GET' && path === '/api/v1/article-scores') {
      const requested = (url.searchParams.get('ids') ?? '').split(',');
      return json({ items: requested.map(articleId => ({ articleId, scores: scoreRows(state, articleId) })) });
    }
    // Preferences follow the server's reference model (domain/preferences.ts), fed with votes and article votes only:
    // the mock does not track read, opened or other implicit signals.
    const now = Date.now();
    const decay = (votedAt: string) => 2 ** (-(now - Date.parse(votedAt)) / 86_400_000 / state.halfLifeDays);
    const votesOf = (type: MockVoteTarget, targetId: string) => state.votes.filter(vote => vote.type === type && vote.targetId === targetId);
    const preferencesOf = (type: MockVoteTarget) => {
      const entries: { target: string; state: ArticleState }[] = [];
      for (const article of state.articles) {
        const attached = type === 'tag' ? state.attached[article.id] ?? [] : type === 'source' ? (article.sourceId ? [article.sourceId] : []) : article.category && article.category.id !== fallbackCategory.id ? [article.category.id] : [];
        const voted = state.votes.filter(vote => vote.articleId === article.id && vote.type === type).map(vote => vote.targetId);
        const articleVote = state.articleVotes[article.id];
        for (const target of new Set([...attached, ...voted])) {
          const vote = state.votes.find(v => v.articleId === article.id && v.type === type && v.targetId === target);
          entries.push({ target, state: { attached: attached.includes(target), targetVote: vote ? { value: vote.value, votedAt: new Date(vote.votedAt) } : null, articleVote: articleVote ? { value: articleVote.value, votedAt: new Date(articleVote.votedAt) } : null,
            summaryOpenedAt: null, contentOpenedAt: null, favoritedAt: null, bookmarkedAt: null, outboxAt: null, isRead: false, readAt: null, openedAt: null, importedAt: new Date(article.importedAt) } });
        }
      }
      return computePreferences(entries, new Map(Object.entries(state.offsets)), new Date(now), state.halfLifeDays, state.weights);
    };
    const preferenceOf = (type: MockVoteTarget, targetId: string) => preferencesOf(type).get(targetId) ?? { preference: 0, signals: 0 };
    const notFound = () => json({ error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'r' } }, 404);
    const catalog = {
      tags: { type: 'tag' as const, items: () => state.tags },
      sources: { type: 'source' as const, items: () => state.sources.map(source => ({ id: source.id, label: source.title, archivedAt: null })) },
      // The server lists, votes on and weighs every category except the fallback.
      categories: { type: 'category' as const, items: () => state.categories.filter(category => category.id !== fallbackCategory.id) },
    };
    const preferenceMatch = /^\/api\/v1\/preferences\/(tags|sources|categories)(?:\/([^/]+)\/votes)?$/.exec(path);
    if (method === 'GET' && preferenceMatch) {
      const [, kind, targetId] = preferenceMatch as unknown as [string, keyof typeof catalog, string | undefined];
      const { type, items } = catalog[kind];
      if (targetId) {
        if (!items().some(entry => entry.id === targetId)) return notFound();
        const rows = votesOf(type, targetId).sort((a, b) => b.votedAt.localeCompare(a.votedAt)).slice(0, 500)
          .map(vote => ({ articleId: vote.articleId, title: find(vote.articleId)?.title ?? null, value: vote.value, votedAt: vote.votedAt, contribution: vote.value * state.weights.target * decay(vote.votedAt) }));
        return json({ asOf: new Date(now).toISOString(), halfLifeDays: state.halfLifeDays, truncated: false, items: rows });
      }
      const query = (url.searchParams.get('query') ?? '').toLowerCase();
      const sort = url.searchParams.get('sort') ?? 'name';
      const direction = url.searchParams.get('direction') === 'desc' ? -1 : 1;
      const ranked = preferencesOf(type);
      const rows = items().filter(entry => entry.label.toLowerCase().includes(query) && (url.searchParams.get('includeArchived') !== 'false' || !entry.archivedAt))
        .map(entry => ({ id: entry.id, label: entry.label, archivedAt: entry.archivedAt, manualOffset: state.offsets[entry.id] ?? 0, preference: ranked.get(entry.id)?.preference ?? 0, signals: ranked.get(entry.id)?.signals ?? 0, positive: votesOf(type, entry.id).filter(v => v.value === 1).length, negative: votesOf(type, entry.id).filter(v => v.value === -1).length , articleCount: type === 'tag' ? state.articles.filter(article => (state.attached[article.id] ?? []).includes(entry.id)).length : type === 'source' ? state.articles.filter(article => article.sourceId === entry.id).length : state.articles.filter(article => article.category?.id === entry.id).length}));
      rows.sort((a, b) => direction * (sort === 'name' ? a.label.localeCompare(b.label) : (a[sort as 'preference' | 'signals' | 'positive' | 'negative'] - b[sort as 'preference' | 'signals' | 'positive' | 'negative'])) || a.id.localeCompare(b.id));
      return json({ asOf: new Date(now).toISOString(), halfLifeDays: state.halfLifeDays, items: rows.slice(0, Number(url.searchParams.get('limit') ?? 50)), nextCursor: null });
    }
    const offsetMatch = /^\/api\/v1\/(tags|sources|categories)\/([^/]+)\/preference$/.exec(path);
    if (method === 'PATCH' && offsetMatch) {
      const [, kind, targetId] = offsetMatch as unknown as [string, keyof typeof catalog, string];
      if (!catalog[kind].items().some(entry => entry.id === targetId)) return notFound();
      state.offsets[targetId] = Number(body.manualOffset);
      return json({ id: targetId, manualOffset: state.offsets[targetId] });
    }
    if (path === '/api/v1/settings/preferences') {
      if (method === 'PATCH') {
        if ('halfLifeDays' in body) state.halfLifeDays = Number(body.halfLifeDays);
        if (body.weights && typeof body.weights === 'object') Object.assign(state.weights, body.weights);
      }
      return json({ halfLifeDays: state.halfLifeDays, weights: state.weights });
    }
    if (path === '/api/v1/settings/tag-policy' && (method === 'GET' || method === 'PATCH')) {
      if (method === 'PATCH') {
        if (state.tagPolicyFailure) { const { status, message } = state.tagPolicyFailure; state.tagPolicyFailure = null; return json({ error: { code: status === 400 ? 'INVALID_REQUEST' : 'INTERNAL', message, requestId: 'r' } }, status); }
        const next = { ...state.tagPolicy, ...body } as TagPolicy;
        const problem = tagPolicyProblem(next);
        if (problem) return json({ error: { code: 'INVALID_REQUEST', message: problem, requestId: 'r' } }, 400);
        state.tagPolicy = next;
      }
      return json(state.tagPolicy);
    }
    if (method === 'GET' && path === '/api/v1/scores') return json({ items: scoreDefinitions });
    if (method === 'GET' && path === '/api/v1/sources') return json({ items: state.sources });
    // Source settings: one row per source, no defaults and no permission rules.
    if (method === 'GET' && path === '/api/v1/settings/sources') return json({ items: state.sources.map(source => ({ id: source.id, title: source.title, articleCount: state.articles.filter(item => item.sourceId === source.id).length, unreadCount: 0, defaultCategory: null, defaultTags: [], manualOffset: state.offsets[source.id] ?? 0 })) });
    if (method === 'GET' && path === '/api/v1/settings/source-permissions') return json({ sources: state.sources.map(source => ({ id: source.id, contextId: 'c', externalFeedId: source.id, title: source.title, override: null })), hostRules: [] });
    if (path === '/api/v1/reader-views' && method === 'GET') return json({ items: state.views });
    if (path === '/api/v1/settings/list-layout' && (method === 'GET' || method === 'PUT')) {
      if (method === 'PUT') state.listLayout = (body.layout as typeof state.listLayout) ?? null;
      return json({ layout: state.listLayout ?? defaultListLayout, custom: state.listLayout !== null });
    }
    if (path === '/api/v1/reader-views/counts' && method === 'GET') return json({ items: state.views.map(view => ({ id: view.id, count: state.viewCounts[view.id] ?? null })) });
    if (path === '/api/v1/reader-views' && method === 'POST') {
      const view = { id: uuid(600 + state.views.length), name: String(body.name).trim(), filters: body.filters as MockViewFilters };
      state.views.push(view);
      return json(view, 201);
    }
    if (path === '/api/v1/reader-views/order' && method === 'PUT') {
      state.views = (body.ids as string[]).map(id => state.views.find(view => view.id === id)!);
      return json({ items: state.views });
    }
    const viewMatch = /^\/api\/v1\/reader-views\/([^/]+)$/.exec(path);
    if (viewMatch && (method === 'PATCH' || method === 'DELETE')) {
      const view = state.views.find(item => item.id === viewMatch[1]);
      if (!view) return json({ error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'r' } }, 404);
      if (method === 'DELETE') { state.views = state.views.filter(item => item !== view); return json({ removed: true }); }
      if (typeof body.name === 'string') view.name = body.name.trim();
      if (body.filters) view.filters = body.filters as MockViewFilters;
      if ('layout' in body) (view as MockView & { layout?: unknown }).layout = body.layout;
      return json(view);
    }
    const processed = handleProcessing(state.processing, method, path, url.searchParams, body);
    if (processed) return json(processed.body, processed.status);
    const icon = /^\/api\/v1\/sources\/([^/]+)\/icon$/.exec(path);
    if (method === 'GET' && icon) {
      if (!state.sources.some(source => source.id === icon[1] && source.iconUrl)) return json({ error: { code: 'NOT_FOUND', message: 'No icon', requestId: 'r' } }, 404);
      return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#0a7"/></svg>' });
    }
    if (method === 'GET' && path === '/api/v1/activity') return json(state.activity);
    if (method === 'POST' && path === '/api/v1/pipeline/runs') return json({ runId: uuid(999), state: 'queued', reused: false }, 202);
    if (path === '/api/v1/reading-list' && (method === 'GET' || method === 'PUT')) {
      if (method === 'PUT') state.karakeepMirror = Boolean(body.karakeepMirror);
      return json({ karakeepMirror: state.karakeepMirror, karakeepAvailable: state.karakeepAvailable });
    }
    if (method === 'POST' && path === '/api/v1/articles/read-state') {
      const ids = body.ids as string[];
      let updated = 0;
      for (const id of ids) { const item = find(id); if (item && item.isRead !== body.isRead) { item.isRead = Boolean(body.isRead); updated += 1; } }
      return json({ updated });
    }
    if (method === 'POST' && path === '/api/v1/tags') {
      const label = String(body.label);
      if (state.tags.some(tag => tag.label.toLowerCase() === label.toLowerCase())) return json({ error: { code: 'CONFLICT', message: 'Label already exists', requestId: 'r' } }, 409);
      const created = { id: uuid(210 + state.tags.length), label, archivedAt: null };
      state.tags.push(created);
      return json(created, 201);
    }
    if (method === 'GET' && path === '/api/v1/tags') return json({ items: state.tags });
    if (method === 'GET' && path === '/api/v1/categories') return json({ items: state.categories });
    const match = /^\/api\/v1\/articles\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (match) {
      const [, id, rest = ''] = match;
      const item = find(id);
      if (!item) return json({ error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'r' } }, 404);
      if (method === 'GET' && rest === '') return json(withReaderFlags(item));
      if (method === 'PATCH' && rest === '') {
        if ('isRead' in body) item.isRead = Boolean(body.isRead);
        if ('isFavorite' in body) item.isFavorite = Boolean(body.isFavorite);
        return json(item);
      }
      if (method === 'DELETE' && rest === 'reading-list') {
        state.nativeReadingList.delete(id);
        return json({ ok: true });
      }
      if (method === 'POST' && rest === 'reading-list') {
        const reused = state.nativeReadingList.has(id);
        state.nativeReadingList.add(id);
        if (state.karakeepMirror && state.karakeepAvailable && item.url) item.karakeepState = 'saved';
        return json({ reused, karakeepTaskId: item.karakeepState && item.karakeepState !== 'none' ? `karakeep-${id}` : null });
      }
      if (method === 'PUT' && rest === 'outbox') { item.outboxState = body.marked ? 'marked' : 'none'; return json(item); }
      if (method === 'GET' && rest === 'scores') return json({ items: scoreRows(state, id).map(row => ({ ...row, name: scoreDefinitions.find(d => d.id === row.scoreTargetId)?.name ?? '', active: true, deleted: false, calculatedAt: null, contentRevision: 1, assignmentRevision: 1, condensed: null, limited: null, model: null, tagsUnavailable: null })) });
      if (method === 'GET' && rest === 'summary') return json(state.summaries[id] ?? { status: 'missing' });
      if (method === 'POST' && rest === 'summary') {
        state.summaries[id] = { status: 'missing' };
        return json({ kind: 'started', taskId: uuid(501) }, 202);
      }
      if (method === 'GET' && rest === 'processing') return json({ eligibility: 'already_started', tasks: [{ id: uuid(601), action: 'category', generation: 1, state: 'succeeded', errorCode: null, scoreTargetId: null, endedAt: '2026-12-05T10:00:00Z' }] });
      if (method === 'GET' && rest === 'catalog') return json({ ...catalogOf(id), assignmentRevision: 1 });
      if (method === 'PATCH' && rest === 'category') { item.category = state.categories.find(c => c.id === body.categoryId) ? { id: String(body.categoryId), label: state.categories.find(c => c.id === body.categoryId)!.label } : item.category; return json({ ok: true }); }
      const tagMatch = /^tags\/([^/]+)$/.exec(rest);
      if (tagMatch && method === 'PUT') { state.attached[id] = [...new Set([...(state.attached[id] ?? []), tagMatch[1]])]; return json({ ok: true }); }
      if (tagMatch && method === 'DELETE') { state.attached[id] = (state.attached[id] ?? []).filter(tagId => tagId !== tagMatch[1]); return json({ ok: true }); }
      if (method === 'GET' && rest === 'content') return json(state.content);
      // Feedback targets as the server lists them: current category (none for a null category), the source, attached tags,
      // plus detached tags/categories that still carry this article's vote; sorted by type, then label.
      const feedbackTargets = () => {
        const own = state.votes.filter(vote => vote.articleId === id);
        const target = (type: MockVoteTarget, targetId: string, label: string, detached: boolean) => {
          const vote = own.find(v => v.type === type && v.targetId === targetId);
          const { preference, signals } = preferenceOf(type, targetId);
          return { type, id: targetId, label, detached, value: vote?.value ?? null, votedAt: vote?.votedAt ?? null, preference, signals };
        };
        const tagIds = [...new Set([...(state.attached[id] ?? []), ...own.filter(v => v.type === 'tag').map(v => v.targetId)])];
        const categoryIds = [...new Set([...(item.category && item.category.id !== fallbackCategory.id ? [item.category.id] : []), ...own.filter(v => v.type === 'category').map(v => v.targetId)])];
        const source = state.sources.find(entry => entry.id === item.sourceId);
        return [
          ...categoryIds.map(categoryId => target('category', categoryId, state.categories.find(c => c.id === categoryId)?.label ?? '', categoryId !== item.category?.id)),
          ...(source ? [target('source', source.id, source.title, false)] : []),
          ...tagIds.map(tagId => target('tag', tagId, state.tags.find(t => t.id === tagId)?.label ?? '', !(state.attached[id] ?? []).includes(tagId))),
        ].sort((a, b) => a.type.localeCompare(b.type) || a.label.localeCompare(b.label));
      };
      const syncFeedbackFlag = () => { item.hasFeedback = state.votes.some(vote => vote.articleId === id && vote.value !== 0) || (state.articleVotes[id]?.value ?? 0) !== 0; };
      const feedback = () => ({ targets: feedbackTargets(), articleVote: state.articleVotes[id] ?? null });
      if (method === 'GET' && rest === 'feedback') return json(feedback());
      if (rest === 'vote' && (method === 'PUT' || method === 'DELETE')) {
        if (method === 'DELETE') delete state.articleVotes[id];
        else if ([-1, 0, 1].includes(body.value as number)) state.articleVotes[id] = { value: body.value as -1 | 0 | 1, votedAt: new Date().toISOString() };
        else return json({ error: { code: 'INVALID_REQUEST', message: 'Invalid request', requestId: 'r' } }, 400);
        syncFeedbackFlag();
        return json(feedback());
      }
      if (method === 'POST' && (rest === 'opened' || rest === 'summary-opened' || rest === 'content-opened')) return json({ ok: true });
      if (method === 'POST' && rest === 'feedback') {
        const requested = (Array.isArray(body.targets) ? body.targets : []) as { type: MockVoteTarget; id: string }[];
        const listed = feedbackTargets();
        if (![-1, 0, 1].includes(body.value as number) || !requested.length || !requested.every(t => listed.some(l => l.type === t.type && l.id === t.id))) return json({ error: { code: 'INVALID_REQUEST', message: 'Invalid target', requestId: 'r' } }, 400);
        for (const { type, id: targetId } of requested) {
          state.votes = state.votes.filter(vote => !(vote.articleId === id && vote.type === type && vote.targetId === targetId));
          state.votes.push({ articleId: id, type, targetId, value: body.value as -1 | 0 | 1, votedAt: new Date().toISOString() });
        }
        syncFeedbackFlag();
        return json(feedback());
      }
      const removal = /^feedback\/(tags|sources|categories)\/([^/]+)$/.exec(rest);
      if (method === 'DELETE' && removal) {
        const type = catalog[removal[1] as keyof typeof catalog].type;
        state.votes = state.votes.filter(vote => !(vote.articleId === id && vote.type === type && vote.targetId === removal[2]));
        syncFeedbackFlag();
        return json({ ok: true });
      }
      if (method === 'POST' && rest === 'reevaluations') return json({ tasks: [] }, 202);
      if (method === 'POST' && rest === 'reclassify') return json({ kind: 'admitted', categoryTaskId: uuid(9001), tagsTaskId: uuid(9002), scoreTaskIds: [] }, 202);
    }
    return json({ error: { code: 'NOT_FOUND', message: `Unmocked ${method} ${path}`, requestId: 'r' } }, 404);
  });
  return state;
}

/** Score values per article: deterministic from the article number, so tests can assert them. */
function scoreRows(_state: ReaderMock, articleId: string) {
  const n = Number(articleId.slice(-4));
  return [
    { scoreTargetId: uuid(101), value: n % 100, stale: false, latestTask: { state: 'succeeded' } },
    { scoreTargetId: uuid(102), value: 55, stale: n % 2 === 0, latestTask: { state: 'succeeded' } },
    { scoreTargetId: uuid(103), value: null, stale: null, latestTask: { state: 'failed' } },
  ];
}
