import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { bucketPolicies, maxBucketConcurrency, maxDailyRequests, validateBudgetPatch, type BudgetPatch } from '../../../../shared/budgets.js';
import { usageBuckets, type UsageBucket } from '../../../../shared/settings.js';
import type { UsageStore } from '../infra/usage-store.js';
import { effectiveLimit, type BucketCeiling } from '../../../kernel/ai/usage.js';

/** Emergency ceilings from the server environment per bucket; a bucket or dimension without one is not limited by the server. */
export type BucketCeilings = Partial<Record<UsageBucket, BucketCeiling>>;
export type BudgetRouteDependencies = {
  usage: Pick<UsageStore, 'listBudgets' | 'patchBudget' | 'listCounters'>;
  ceilings?: BucketCeilings;
  /** UTC clock; the day boundary is UTC midnight, exactly as admission counts. */
  now?: () => Date;
  changed?: (entityId: string) => void;
};

const errorSchema = { type: 'object', required: ['error'], properties: { error: { type: 'object', required: ['code', 'message', 'requestId'], properties: { code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string' } } } } } as const;
const commonResponses = { 400: errorSchema, 403: errorSchema, 404: errorSchema, 503: errorSchema };
const nullableInt = { type: ['integer', 'null'] } as const;
const limits = { type: 'object', additionalProperties: false, required: ['dailyRequests', 'concurrency'], properties: { dailyRequests: nullableInt, concurrency: nullableInt } } as const;
const bucketName = { type: 'string', enum: [...usageBuckets] } as const;
const budgetItem = {
  type: 'object', additionalProperties: false,
  required: ['bucket', 'dailyRequests', 'concurrency', 'dailyEditable', 'concurrencyEditable', 'inUse', 'serverCeiling', 'effective'],
  properties: {
    bucket: bucketName,
    dailyRequests: { ...nullableInt, description: 'Saved daily request limit; null is unlimited.' },
    concurrency: { ...nullableInt, description: 'Saved number of requests allowed in flight at once; null is unlimited.' },
    dailyEditable: { type: 'boolean', description: 'false for the classifier, which has no daily limit by product decision (only null can be saved).' },
    concurrencyEditable: { type: 'boolean' },
    inUse: { type: 'boolean', description: 'false while no code path admits requests in this bucket.' },
    serverCeiling: { oneOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['daily', 'concurrency'], properties: { daily: nullableInt, concurrency: nullableInt } }], description: 'Optional environment ceiling, enforced by the worker on top of the saved limits.' },
    effective: { ...limits, description: 'The stricter of the saved limit and the server ceiling; null is unlimited.' },
  },
} as const;
const usageDay = { type: 'object', additionalProperties: false, required: ['dayUtc', 'requests'], properties: { dayUtc: { type: 'string', format: 'date' }, requests: { type: 'integer' } } } as const;
const invalid = (request: FastifyRequest, reply: FastifyReply, message = 'Invalid request') => reply.code(400).send({ error: { code: 'INVALID_REQUEST', message, requestId: request.id } });

/** UTC day `YYYY-MM-DD` and the `count` days ending there, newest first. */
export function utcDays(now: Date, count: number): string[] {
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Array.from({ length: count }, (_, i) => new Date(end - i * 86_400_000).toISOString().slice(0, 10));
}

/**
 * Budget limits and request counters for the "Verarbeitung" settings tab. Limits live in budget_settings,
 * which admission reads on every request: a saved change applies to the next request, no restart needed.
 */
export function registerBudgetRoutes(app: FastifyInstance, deps: BudgetRouteDependencies) {
  const now = deps.now ?? (() => new Date());
  async function describe() {
    const saved = new Map((await deps.usage.listBudgets()).map(row => [row.bucket, row]));
    return usageBuckets.map(bucket => {
      const row = saved.get(bucket);
      const dailyRequests = row?.dailyRequests ?? null;
      const concurrency = row?.concurrency ?? null;
      const ceiling = deps.ceilings?.[bucket] ?? null;
      const serverCeiling = ceiling && (ceiling.daily !== null || ceiling.concurrency !== null) ? { daily: ceiling.daily, concurrency: ceiling.concurrency } : null;
      return {
        bucket, dailyRequests, concurrency, ...bucketPolicies[bucket], serverCeiling,
        effective: { dailyRequests: effectiveLimit(dailyRequests, serverCeiling?.daily ?? null), concurrency: effectiveLimit(concurrency, serverCeiling?.concurrency ?? null) },
      };
    });
  }

  app.get('/api/v1/settings/budgets', { schema: { response: { 200: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: budgetItem } } }, ...commonResponses } } }, async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return { items: await describe() };
  });

  app.patch<{ Params: { bucket: UsageBucket }; Body: BudgetPatch }>('/api/v1/settings/budgets/:bucket', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['bucket'], properties: { bucket: bucketName } },
      body: { type: 'object', additionalProperties: false, minProperties: 1, properties: {
        dailyRequests: { type: ['integer', 'null'], minimum: 1, maximum: maxDailyRequests, description: 'null is unlimited. The classifier accepts only null.' },
        concurrency: { type: 'integer', minimum: 1, maximum: maxBucketConcurrency },
      } },
      response: { 200: budgetItem, ...commonResponses },
    },
    // Ajv coerces "5" to 5 and "" to null; only real JSON numbers and null are limits.
    preValidation: async (request, reply) => {
      const body = request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) return;
      const { dailyRequests, concurrency } = body as Record<string, unknown>;
      if (('dailyRequests' in body && dailyRequests !== null && typeof dailyRequests !== 'number') || ('concurrency' in body && typeof concurrency !== 'number')) return invalid(request, reply);
    },
  }, async (request, reply) => {
    try { validateBudgetPatch(request.params.bucket, request.body); }
    catch (error) { if (error instanceof RangeError) return invalid(request, reply, error.message); throw error; }
    await deps.usage.patchBudget(request.params.bucket, request.body);
    deps.changed?.('budgets');
    reply.header('cache-control', 'no-store');
    return (await describe()).find(item => item.bucket === request.params.bucket)!;
  });

  app.get<{ Querystring: { days: number } }>('/api/v1/usage', {
    schema: {
      querystring: { type: 'object', additionalProperties: false, properties: { days: { type: 'integer', minimum: 1, maximum: 31, default: 7 } } },
      response: { 200: { type: 'object', additionalProperties: false, required: ['today', 'days', 'items'], properties: {
        today: { type: 'string', format: 'date', description: 'Current UTC day; the counters reset at UTC midnight.' },
        days: { type: 'array', items: { type: 'string', format: 'date' }, description: 'The requested days, newest first.' },
        items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['bucket', 'dailyLimit', 'days'], properties: {
          bucket: bucketName,
          dailyLimit: { ...nullableInt, description: 'Effective daily limit today (saved limit and server ceiling); null is unlimited.' },
          days: { type: 'array', items: usageDay, description: 'One entry per requested day, newest first; days without requests count 0.' },
        } } },
      } }, ...commonResponses },
    },
  }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const days = utcDays(now(), request.query.days);
    const counters = await deps.usage.listCounters(days[days.length - 1]!, days[0]!);
    const requests = new Map(counters.map(row => [`${row.dayUtc}/${row.bucket}`, row.requests]));
    const budgets = await describe();
    const items = budgets
      .filter(budget => budget.inUse || days.some(day => requests.has(`${day}/${budget.bucket}`)))
      .map(budget => ({ bucket: budget.bucket, dailyLimit: budget.effective.dailyRequests, days: days.map(dayUtc => ({ dayUtc, requests: requests.get(`${dayUtc}/${budget.bucket}`) ?? 0 })) }));
    return { today: days[0]!, days, items };
  });
}
