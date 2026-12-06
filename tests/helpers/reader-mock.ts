import type { Page, Route } from '@playwright/test';
import type { SavedSummary } from '../../src/web/api.js';

/**
 * Stateful fake of the reader API for browser tests. Every request is recorded in `calls`
 * (as "METHOD /path") so tests can assert request counts. SSE is replaced by a controllable
 * fake: `window.__feed.emit(message)` delivers exactly the messages a test chooses.
 */
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const scoreDefinitions = [
  { id: uuid(101), name: 'Facts', active: true, deletedAt: null },
  { id: uuid(102), name: 'Signal', active: true, deletedAt: null },
  { id: uuid(103), name: 'Persönliche Relevanz', active: true, deletedAt: null },
];

export type MockArticle = {
  id: string; sourceId: string | null; title: string | null; url: string | null; author: string | null;
  publishedAt: string | null; importedAt: string; kind: 'article' | 'video'; isRead: boolean; isFavorite: boolean;
  mailState: 'not_selected' | 'selected' | 'sent'; hasFeedback: boolean; scoreValue: number | null; category: { id: string; label: string } | null;
};

export type ReaderMock = ReturnType<typeof createState>;

function createState(articles: MockArticle[]) {
  return {
    articles,
    calls: [] as string[],
    sources: [{ id: uuid(401), title: 'Quelle Eins', iconUrl: `/api/v1/sources/${uuid(401)}/icon` as string | null }],
    /** Answer of GET /api/v1/settings/reader; the list starts from these filters. */
    readerSettings: { read: 'unread', sort: 'date', scoreId: null, direction: 'desc' } as { read: string; sort: string; scoreId: string | null; direction: string },
    tags: [{ id: uuid(201), label: 'Kubernetes', archivedAt: null }, { id: uuid(202), label: 'Sicherheit', archivedAt: null }, { id: uuid(203), label: 'Altlast', archivedAt: '2026-01-01T00:00:00Z' }],
    categories: [{ id: uuid(301), label: 'Technik', archivedAt: null }, { id: uuid(302), label: 'Politik', archivedAt: null }],
    attached: {} as Record<string, string[]>,
    summaries: {} as Record<string, SavedSummary>,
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
    mailState: 'not_selected', hasFeedback: false, scoreValue: null, category: { id: uuid(301), label: 'Technik' }, ...overrides,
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
    const withSummaryFlag = (item: MockArticle) => {
      const summary = state.summaries[item.id];
      return { ...item, hasSummary: !!summary && summary.status !== 'missing' };
    };
    const catalogOf = (id: string) => {
      const article = find(id);
      const attachedTags = (state.attached[id] ?? []).map(tagId => state.tags.find(tag => tag.id === tagId)!).filter(Boolean);
      return { category: article?.category ?? { id: uuid(301), label: 'Technik', archivedAt: null }, tags: attachedTags, assignmentRevision: 1 };
    };
    if (method === 'GET' && path === '/api/v1/articles') {
      const read = url.searchParams.get('read') ?? 'unread';
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const favorite = url.searchParams.get('favorite') === 'true';
      const source = url.searchParams.get('source');
      const feedback = url.searchParams.get('feedback');
      const kind = url.searchParams.get('kind');
      const tag = url.searchParams.get('tag');
      const category = url.searchParams.get('category');
      const summary = url.searchParams.get('summary');
      const items = state.articles.filter(item => (read === 'all' || (read === 'read') === item.isRead) && (!favorite || item.isFavorite)
        && (!source || item.sourceId === source) && (feedback === null || item.hasFeedback === (feedback === 'true')) && (!kind || item.kind === kind)
        && (!tag || (state.attached[item.id] ?? []).includes(tag)) && (!category || item.category?.id === category)
        && (summary === null || withSummaryFlag(item).hasSummary === (summary === 'true'))).slice(0, limit);
      return json({ items: items.map(withSummaryFlag), nextCursor: null });
    }
    if (method === 'GET' && path === '/api/v1/article-scores') {
      const requested = (url.searchParams.get('ids') ?? '').split(',');
      return json({ items: requested.map(articleId => ({ articleId, scores: scoreRows(state, articleId) })) });
    }
    if (method === 'GET' && path === '/api/v1/scores') return json({ items: scoreDefinitions });
    if (method === 'GET' && path === '/api/v1/sources') return json({ items: state.sources });
    if (method === 'GET' && path === '/api/v1/settings/reader') return json(state.readerSettings);
    const icon = /^\/api\/v1\/sources\/([^/]+)\/icon$/.exec(path);
    if (method === 'GET' && icon) {
      if (!state.sources.some(source => source.id === icon[1] && source.iconUrl)) return json({ error: { code: 'NOT_FOUND', message: 'No icon', requestId: 'r' } }, 404);
      return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#0a7"/></svg>' });
    }
    if (method === 'GET' && path === '/api/v1/activity') return json(state.activity);
    if (method === 'POST' && path === '/api/v1/pipeline/runs') return json({ runId: uuid(999), state: 'queued', reused: false }, 202);
    if (method === 'GET' && path === '/api/v1/karakeep') return json({ available: false });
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
      if (method === 'GET' && rest === '') return json(withSummaryFlag(item));
      if (method === 'PATCH' && rest === '') {
        if ('isRead' in body) item.isRead = Boolean(body.isRead);
        if ('isFavorite' in body) item.isFavorite = Boolean(body.isFavorite);
        return json(item);
      }
      if (method === 'PUT' && rest === 'mail-selection') { item.mailState = body.selected ? 'selected' : 'not_selected'; return json(item); }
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
      if (method === 'GET' && rest === 'feedback') return json({ targets: [{ type: 'source', id: uuid(401), label: 'Quelle Eins', detached: false, value: null, votedAt: null }, ...(state.attached[id] ?? []).map(tagId => ({ type: 'tag', id: tagId, label: state.tags.find(t => t.id === tagId)?.label ?? '', detached: false, value: null, votedAt: null }))] });
      if (method === 'POST' && rest === 'feedback') return json({ targets: [] });
      if (method === 'POST' && rest === 'reevaluations') return json({ tasks: [] }, 202);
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
