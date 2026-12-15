/**
 * Fake of the "Verarbeitung" endpoints, shared by `mockReader` and `mockSettingsApi`:
 * GET/PATCH /api/v1/settings/budgets[/:bucket], GET /api/v1/usage, GET/PATCH /api/v1/settings/import and
 * GET/PATCH /api/v1/settings/models[/:role].
 * It follows the server's rules (ranges, the classifier without a daily limit, transcription not editable,
 * the stricter of limit and server ceiling, the import interval restarting on every save, only offered model
 * pairs, only the summary unset) so a test fails when the page sends something the server would reject.
 */
export type Bucket = 'automatic' | 'interactive' | 'classifier' | 'transcription';
export type MockBudget = { bucket: Bucket; dailyRequests: number | null; concurrency: number | null; serverCeiling: { daily: number | null; concurrency: number | null } | null; todayExtra?: number };

export type ModelRole = 'quality' | 'category' | 'tags' | 'scores' | 'extraction_agent' | 'context_reduction' | 'summary' | 'chat' | 'transcription';
export type MockModelRole = { role: ModelRole; provider: string | null; model: string | null; fallbackProvider: string | null; fallbackModel: string | null };

/** The two pairs the worker can run, as `src/shared/model-settings.ts` lists them. */
const classifier = { provider: 'typesafe', model: 'jev-latest', label: 'TypeSafe · jev-latest (Klassifizierer)' };
const generator = { provider: 'openai-codex', model: 'gpt-6-luna', label: 'OpenAI Codex · gpt-6-luna (Textmodell)' };
const roleKinds: Record<ModelRole, { kind: 'classifier' | 'generator' | null; nullable: boolean; default: { provider: string | null; model: string | null } | null }> = {
  quality: { kind: 'classifier', nullable: false, default: classifier },
  category: { kind: 'classifier', nullable: false, default: classifier },
  tags: { kind: 'generator', nullable: false, default: generator },
  scores: { kind: 'classifier', nullable: false, default: classifier },
  extraction_agent: { kind: null, nullable: true, default: null },
  context_reduction: { kind: 'generator', nullable: false, default: generator },
  summary: { kind: 'generator', nullable: true, default: { provider: null, model: null } },
  chat: { kind: null, nullable: true, default: null },
  transcription: { kind: null, nullable: true, default: null },
};
const modelRoles = Object.keys(roleKinds) as ModelRole[];

export type ProcessingState = {
  /** The stored `model_roles` rows in the server's order. */
  models: MockModelRole[];
  /** false when the deployment runs no local processing: no role is used. */
  processingEnabled: boolean;
  /** Roles whose stored value the running worker or web process has not picked up. */
  restartPending: ModelRole[];
  /** Counts the catalog epoch bumps a real change causes. */
  epoch: number;
  /** Order and values of the server's seed: automatic 250/1, interactive 50/1, classifier no daily limit/2. */
  budgets: MockBudget[];
  /** Requests per UTC day, `usage[bucket][dayUtc]`; days without an entry count 0. */
  usage: Partial<Record<Bucket, Record<string, number>>>;
  today: string;
  import: { importEnabled: boolean; importIntervalSeconds: number; nextImportAt: string | null; freshrssMarkRead: boolean };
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
  import: { importEnabled: true, importIntervalSeconds: 14400, nextImportAt: new Date(Date.now() + 90 * 60_000).toISOString(), freshrssMarkRead: false },
  patches: [],
  models: modelRoles.map(role => {
    const value = roleKinds[role].kind === 'classifier' ? classifier : roleKinds[role].kind === 'generator' && role !== 'summary' ? generator : null;
    return { role, provider: value?.provider ?? null, model: value?.model ?? null, fallbackProvider: null, fallbackModel: null };
  }),
  processingEnabled: true,
  restartPending: [],
  epoch: 1,
});

const inUse = (bucket: Bucket) => bucket !== 'transcription';
const stricter = (a: number | null, b: number | null) => a === null ? b : b === null ? a : Math.min(a, b);
const isWhole = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

const described = (budget: MockBudget) => {
  const ceiling = budget.serverCeiling && (budget.serverCeiling.daily !== null || budget.serverCeiling.concurrency !== null) ? budget.serverCeiling : null;
  return {
    bucket: budget.bucket, dailyRequests: budget.dailyRequests, concurrency: budget.concurrency,
    dailyEditable: budget.bucket !== 'classifier' && inUse(budget.bucket), concurrencyEditable: inUse(budget.bucket), inUse: inUse(budget.bucket),
    serverCeiling: ceiling, todayExtra: budget.todayExtra ?? 0,
    effective: { dailyRequests: stricter(budget.dailyRequests === null ? null : budget.dailyRequests + (budget.todayExtra ?? 0), ceiling?.daily ?? null), concurrency: stricter(budget.concurrency, ceiling?.concurrency ?? null) },
  };
};

function describedModel(state: ProcessingState, row: MockModelRole) {
  const policy = roleKinds[row.role];
  const used = policy.kind !== null && state.processingEnabled;
  const options = used && policy.kind ? [policy.kind === 'classifier' ? classifier : generator] : [];
  const stored = row.provider && row.model ? options.some(option => option.provider === row.provider && option.model === row.model) : policy.nullable;
  return {
    role: row.role, kind: policy.kind, provider: row.provider, model: row.model, fallbackProvider: row.fallbackProvider, fallbackModel: row.fallbackModel,
    used, editable: used && options.length + (policy.nullable ? 1 : 0) > 1, nullable: policy.nullable, supported: !used || stored,
    defaultValue: policy.default && { provider: policy.default.provider, model: policy.default.model },
    options, restartRequired: state.restartPending.includes(row.role),
  };
}

const failure = (message: string) => ({ status: 400, body: { error: { code: 'INVALID_REQUEST', message, requestId: 'r' } } });
export type ProcessingResponse = { status: number; body: unknown };

/** Answers a request for one of the endpoints above, or returns null when the path belongs to another feature. */
export function handleProcessing(state: ProcessingState, method: string, path: string, query: URLSearchParams, body: Record<string, unknown>): ProcessingResponse | null {
  if (method === 'GET' && path === '/api/v1/settings/budgets') return { status: 200, body: { items: state.budgets.map(described) } };
  const extraMatch = /^\/api\/v1\/settings\/budgets\/([^/]+)\/today-extra$/.exec(path);
  if (method === 'POST' && extraMatch) {
    const budget = state.budgets.find(entry => entry.bucket === extraMatch[1]);
    if (!budget || budget.dailyRequests === null) return { status: 400, body: { error: { code: 'INVALID_REQUEST', message: 'This bucket has no daily limit', requestId: 'r' } } };
    budget.todayExtra = (budget.todayExtra ?? 0) + Number((body as { requests?: unknown }).requests);
    return { status: 200, body: described(budget) };
  }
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
  if (method === 'GET' && path === '/api/v1/settings/models') return { status: 200, body: { items: state.models.map(row => describedModel(state, row)) } };
  const modelMatch = /^\/api\/v1\/settings\/models\/([^/]+)$/.exec(path);
  if (modelMatch && method === 'PATCH') {
    const row = state.models.find(entry => entry.role === modelMatch[1]);
    if (!row) return failure('Unknown model role');
    const keys = Object.keys(body);
    if (keys.length !== 2 || !('provider' in body) || !('model' in body)) return failure('Body must contain provider and model');
    const { provider, model } = body;
    const described = describedModel(state, row);
    if (!described.used) return failure('This role is not used by this deployment');
    if ((provider === null) !== (model === null)) return failure('provider and model must both be set or both be null');
    if (provider === null) {
      if (!roleKinds[row.role].nullable) return failure(`The role ${row.role} cannot be unset`);
      if (row.fallbackProvider) return failure('A fallback requires a primary');
    } else if (!described.options.some(option => option.provider === provider && option.model === model)) return failure(`${String(provider)}/${String(model)} is not offered for the role ${row.role}`);
    state.patches.push({ path, body });
    const changed = row.provider !== provider || row.model !== model;
    // A value the runtime could not serve was never picked up; saving a served one needs a restart to take effect.
    const repaired = changed && !described.supported;
    if (changed) { row.provider = provider as string | null; row.model = model as string | null; state.epoch++; }
    if (repaired && !state.restartPending.includes(row.role)) state.restartPending.push(row.role);
    return { status: 200, body: describedModel(state, row) };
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
      if (!keys.length || keys.some(key => key !== 'importEnabled' && key !== 'importIntervalSeconds' && key !== 'freshrssMarkRead')) return failure('Body must contain importEnabled, importIntervalSeconds and/or freshrssMarkRead');
      if ('importEnabled' in body && typeof body.importEnabled !== 'boolean') return failure('importEnabled must be a boolean');
      if ('freshrssMarkRead' in body && typeof body.freshrssMarkRead !== 'boolean') return failure('freshrssMarkRead must be a boolean');
      if ('importIntervalSeconds' in body && !isWhole(body.importIntervalSeconds, 60, 2147483647)) return failure('importIntervalSeconds must be an integer of at least 60');
      state.patches.push({ path, body });
      if ('importEnabled' in body) state.import.importEnabled = body.importEnabled as boolean;
      if ('importIntervalSeconds' in body) state.import.importIntervalSeconds = body.importIntervalSeconds as number;
      if ('freshrssMarkRead' in body) state.import.freshrssMarkRead = body.freshrssMarkRead as boolean;
      // The server restarts the interval when the import switch or interval is sent, even when only the switch changed.
      if ('importEnabled' in body || 'importIntervalSeconds' in body) state.import.nextImportAt = new Date(Date.now() + state.import.importIntervalSeconds * 1000).toISOString();
    }
    return { status: 200, body: state.import };
  }
  return null;
}
