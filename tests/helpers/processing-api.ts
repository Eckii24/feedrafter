/**
 * Fake of the "Verarbeitung" endpoints, shared by `mockReader` and `mockSettingsApi`:
 * GET/PATCH /api/v1/settings/budgets[/:bucket], GET /api/v1/usage and GET/PATCH /api/v1/settings/import.
 * It follows the server's rules (ranges, the classifier without a daily limit, transcription not editable,
 * the stricter of limit and server ceiling, the import interval restarting on every save) so a test
 * fails when the page sends something the server would reject.
 */
export type Bucket = 'automatic' | 'interactive' | 'classifier' | 'transcription';
export type MockBudget = { bucket: Bucket; dailyRequests: number | null; concurrency: number | null; serverCeiling: { daily: number | null; concurrency: number | null } | null };

export type ProcessingState = {
  /** Order and values of the server's seed: automatic 250/1, interactive 50/1, classifier no daily limit/2. */
  budgets: MockBudget[];
  /** Requests per UTC day, `usage[bucket][dayUtc]`; days without an entry count 0. */
  usage: Partial<Record<Bucket, Record<string, number>>>;
  today: string;
  import: { importEnabled: boolean; importIntervalSeconds: number; nextImportAt: string | null };
  /** Written by PATCH, newest last, so a test can assert exactly what the page sent. */
  patches: { path: string; body: Record<string, unknown> }[];
};

export const createProcessingState = (): ProcessingState => ({
  budgets: [
    { bucket: 'automatic', dailyRequests: 250, concurrency: 1, serverCeiling: null },
    { bucket: 'interactive', dailyRequests: 50, concurrency: 1, serverCeiling: null },
    { bucket: 'classifier', dailyRequests: null, concurrency: 2, serverCeiling: null },
    { bucket: 'transcription', dailyRequests: null, concurrency: null, serverCeiling: null },
  ],
  usage: { automatic: { '2026-12-07': 6, '2026-12-06': 120, '2026-12-04': 33 }, interactive: { '2026-12-07': 2, '2026-12-05': 9 }, classifier: { '2026-12-07': 41, '2026-12-06': 380 } },
  today: '2026-12-07',
  import: { importEnabled: true, importIntervalSeconds: 14400, nextImportAt: new Date(Date.now() + 90 * 60_000).toISOString() },
  patches: [],
});

const inUse = (bucket: Bucket) => bucket !== 'transcription';
const stricter = (a: number | null, b: number | null) => a === null ? b : b === null ? a : Math.min(a, b);
const isWhole = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

const described = (budget: MockBudget) => {
  const ceiling = budget.serverCeiling && (budget.serverCeiling.daily !== null || budget.serverCeiling.concurrency !== null) ? budget.serverCeiling : null;
  return {
    bucket: budget.bucket, dailyRequests: budget.dailyRequests, concurrency: budget.concurrency,
    dailyEditable: budget.bucket !== 'classifier' && inUse(budget.bucket), concurrencyEditable: inUse(budget.bucket), inUse: inUse(budget.bucket),
    serverCeiling: ceiling,
    effective: { dailyRequests: stricter(budget.dailyRequests, ceiling?.daily ?? null), concurrency: stricter(budget.concurrency, ceiling?.concurrency ?? null) },
  };
};

const failure = (message: string) => ({ status: 400, body: { error: { code: 'INVALID_REQUEST', message, requestId: 'r' } } });
export type ProcessingResponse = { status: number; body: unknown };

/** Answers a request for one of the endpoints above, or returns null when the path belongs to another feature. */
export function handleProcessing(state: ProcessingState, method: string, path: string, query: URLSearchParams, body: Record<string, unknown>): ProcessingResponse | null {
  if (method === 'GET' && path === '/api/v1/settings/budgets') return { status: 200, body: { items: state.budgets.map(described) } };
  const bucketMatch = /^\/api\/v1\/settings\/budgets\/([^/]+)$/.exec(path);
  if (bucketMatch && method === 'PATCH') {
    const budget = state.budgets.find(entry => entry.bucket === bucketMatch[1]);
    if (!budget) return failure('Unknown bucket');
    const keys = Object.keys(body);
    if (!keys.length || keys.some(key => key !== 'dailyRequests' && key !== 'concurrency')) return failure('Body must contain dailyRequests and/or concurrency');
    if (!inUse(budget.bucket)) return failure('This bucket is not in use');
    if ('dailyRequests' in body) {
      if (budget.bucket === 'classifier' && body.dailyRequests !== null) return failure('The classifier has no daily limit');
      if (body.dailyRequests !== null && !isWhole(body.dailyRequests, 1, 2147483647)) return failure('dailyRequests must be an integer from 1 to 2147483647, or null');
    }
    if ('concurrency' in body && !isWhole(body.concurrency, 1, 8)) return failure('concurrency must be an integer from 1 to 8');
    state.patches.push({ path, body });
    if ('dailyRequests' in body) budget.dailyRequests = body.dailyRequests as number | null;
    if ('concurrency' in body) budget.concurrency = body.concurrency as number;
    return { status: 200, body: described(budget) };
  }
  if (method === 'GET' && path === '/api/v1/usage') {
    const count = Number(query.get('days') ?? 7);
    const end = Date.parse(`${state.today}T00:00:00Z`);
    const days = Array.from({ length: count }, (_, i) => new Date(end - i * 86_400_000).toISOString().slice(0, 10));
    const items = state.budgets
      .filter(budget => inUse(budget.bucket) || days.some(day => state.usage[budget.bucket]?.[day]))
      .map(budget => ({ bucket: budget.bucket, dailyLimit: described(budget).effective.dailyRequests, days: days.map(dayUtc => ({ dayUtc, requests: state.usage[budget.bucket]?.[dayUtc] ?? 0 })) }));
    return { status: 200, body: { today: state.today, days, items } };
  }
  if (path === '/api/v1/settings/import' && (method === 'GET' || method === 'PATCH')) {
    if (method === 'PATCH') {
      const keys = Object.keys(body);
      if (!keys.length || keys.some(key => key !== 'importEnabled' && key !== 'importIntervalSeconds')) return failure('Body must contain importEnabled and/or importIntervalSeconds');
      if ('importEnabled' in body && typeof body.importEnabled !== 'boolean') return failure('importEnabled must be a boolean');
      if ('importIntervalSeconds' in body && !isWhole(body.importIntervalSeconds, 60, 2147483647)) return failure('importIntervalSeconds must be an integer of at least 60');
      state.patches.push({ path, body });
      if ('importEnabled' in body) state.import.importEnabled = body.importEnabled as boolean;
      if ('importIntervalSeconds' in body) state.import.importIntervalSeconds = body.importIntervalSeconds as number;
      // The server restarts the interval on every save, even when only the switch changed.
      state.import.nextImportAt = new Date(Date.now() + state.import.importIntervalSeconds * 1000).toISOString();
    }
    return { status: 200, body: state.import };
  }
  return null;
}
