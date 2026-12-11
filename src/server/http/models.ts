import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isRoleEditable, isServedValue, modelOptions, modelRolePolicies, validateModelRolePatch, type ModelRolePatch } from '../../shared/model-settings.js';
import { modelRoleNames, type ModelReference, type ModelRole } from '../../shared/settings.js';
import type { CatalogStore } from '../modules/catalog/infra/catalog-store.js';

export type ModelRouteDependencies = {
  catalog: Pick<CatalogStore, 'listModelRoles' | 'setModelRolePrimary'>;
  /** False when this deployment runs no local processing: then no role is used and none can be changed. */
  processingEnabled?: boolean;
  /**
   * What the running processes started with, which the stored rows cannot tell: whether the worker refused local
   * processing at startup, and whether the web process attached without summaries although the stored value
   * would enable them. Absent in tests of the route alone, where nothing is pending.
   */
  runtime?: () => Promise<{ workerRefused: boolean; summariesMissing: boolean }>;
  changed?: (entityId: string) => void;
};

const errorSchema = { type: 'object', required: ['error'], properties: { error: { type: 'object', required: ['code', 'message', 'requestId'], properties: { code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string' } } } } } as const;
const commonResponses = { 400: errorSchema, 403: errorSchema, 404: errorSchema, 503: errorSchema };
const nullableString = { type: ['string', 'null'] } as const;
const roleName = { type: 'string', enum: [...modelRoleNames] } as const;
const reference = { type: 'object', additionalProperties: false, required: ['provider', 'model'], properties: { provider: nullableString, model: nullableString } } as const;
const modelItem = {
  type: 'object', additionalProperties: false,
  required: ['role', 'kind', 'provider', 'model', 'fallbackProvider', 'fallbackModel', 'used', 'editable', 'nullable', 'supported', 'defaultValue', 'options', 'restartRequired'],
  properties: {
    role: roleName,
    kind: { type: ['string', 'null'], enum: ['classifier', 'generator', null], description: 'Which runtime route serves the role; null when no code runs it.' },
    provider: { ...nullableString, description: 'Stored primary provider; null is unset.' },
    model: { ...nullableString, description: 'Stored primary model; null is unset.' },
    fallbackProvider: { ...nullableString, description: 'Stored fallback. Nothing fails over to it and it cannot be changed here.' },
    fallbackModel: nullableString,
    used: { type: 'boolean', description: 'Whether this deployment runs the role. Unused roles cannot be changed.' },
    editable: { type: 'boolean', description: 'false when the role has exactly one acceptable value, so there is nothing to choose.' },
    nullable: { type: 'boolean', description: 'Whether the role may be unset.' },
    supported: { type: 'boolean', description: 'Whether the stored value is one the runtime serves. false means tasks of this role fail or the worker refuses to start.' },
    defaultValue: { oneOf: [{ type: 'null' }, reference], description: 'The deployment default; {provider: null, model: null} is unset; null when the code has none.' },
    options: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['provider', 'model', 'label'], properties: { provider: { type: 'string' }, model: { type: 'string' }, label: { type: 'string' } } }, description: 'The pairs the runtime can serve for this role.' },
    restartRequired: { type: 'boolean', description: 'true when the stored value is served but the running web or worker process started without it (the worker refused local processing, or summaries were off at startup) and needs a restart.' },
  },
} as const;
const invalid = (request: FastifyRequest, reply: FastifyReply, message = 'Invalid request') => reply.code(400).send({ error: { code: 'INVALID_REQUEST', message, requestId: request.id } });

type StoredRole = { role: string; provider: string | null; model: string | null; fallbackProvider: string | null; fallbackModel: string | null };
const primaryOf = (row: Pick<StoredRole, 'provider' | 'model'> | undefined): ModelReference | null => row?.provider && row.model ? { provider: row.provider, model: row.model } : null;

/**
 * Model per role for the "Verarbeitung" settings tab. The model a request really uses is pinned in the worker
 * (see shared/model-settings.ts), so this endpoint only accepts what the worker can serve: it never lets an
 * edit break running or queued tasks. A real change advances the catalog epoch like every other configuration
 * edit, so tasks that were prepared with the old value publish as stale instead of with a mixed basis.
 */
export function registerModelRoutes(app: FastifyInstance, deps: ModelRouteDependencies) {
  const processingEnabled = () => deps.processingEnabled !== false;
  const isUsed = (role: ModelRole) => modelRolePolicies[role].kind !== null && processingEnabled();
  function describe(role: ModelRole, row: StoredRole | undefined, restartRequired: boolean) {
    const policy = modelRolePolicies[role];
    const used = isUsed(role);
    const stored = primaryOf(row);
    const defaultValue = policy.default === undefined ? null : policy.default ?? { provider: null, model: null };
    return {
      role, kind: policy.kind, provider: row?.provider ?? null, model: row?.model ?? null,
      fallbackProvider: row?.fallbackProvider ?? null, fallbackModel: row?.fallbackModel ?? null,
      used, editable: used && isRoleEditable(role), nullable: policy.nullable,
      // A role nothing runs is never "unsupported": its stored value changes nothing.
      supported: !used || isServedValue(role, stored),
      defaultValue, options: used ? modelOptions(role) : [], restartRequired,
    };
  }
  /** Roles whose stored value the running processes have not picked up, because both read their roles once at startup. */
  async function pending(rows: Map<string, StoredRole>): Promise<Set<ModelRole>> {
    const result = new Set<ModelRole>();
    if (!deps.runtime || !processingEnabled()) return result;
    const state = await deps.runtime();
    const served = (role: ModelRole) => isServedValue(role, primaryOf(rows.get(role)));
    const processing = modelRoleNames.filter(role => role !== 'summary' && modelRolePolicies[role].kind !== null);
    // The worker refuses to start unless all five hold the pins; restarting helps once every one does.
    if (state.workerRefused && processing.every(served)) for (const role of processing) result.add(role);
    if (state.summariesMissing && served('summary')) result.add('summary');
    return result;
  }
  async function describeAll() {
    const rows = new Map((await deps.catalog.listModelRoles()).map(row => [row.role, row as StoredRole]));
    const restart = await pending(rows);
    return modelRoleNames.map(role => describe(role, rows.get(role), restart.has(role)));
  }

  app.get('/api/v1/settings/models', { schema: { response: { 200: { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: modelItem } } }, ...commonResponses } } }, async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return { items: await describeAll() };
  });

  app.patch<{ Params: { role: ModelRole }; Body: ModelRolePatch }>('/api/v1/settings/models/:role', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['role'], properties: { role: roleName } },
      body: { type: 'object', additionalProperties: false, required: ['provider', 'model'], properties: {
        provider: { ...nullableString, minLength: 1, maxLength: 200, description: 'Both fields null unsets the role, where the role may be unset.' },
        model: { ...nullableString, minLength: 1, maxLength: 200 },
      } },
      response: { 200: modelItem, ...commonResponses },
    },
    // Ajv would coerce 5 to "5"; only real JSON strings and null are model names.
    preValidation: async (request, reply) => {
      const body = request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) return;
      for (const key of ['provider', 'model'] as const) {
        const value = (body as Record<string, unknown>)[key];
        if (key in body && value !== null && typeof value !== 'string') return invalid(request, reply);
      }
    },
  }, async (request, reply) => {
    const { role } = request.params;
    let primary: ModelReference | null;
    try { primary = validateModelRolePatch(role, request.body, isUsed(role)); }
    catch (error) { if (error instanceof RangeError) return invalid(request, reply, error.message); throw error; }
    let result;
    try { result = await deps.catalog.setModelRolePrimary(role, primary); }
    catch (error) { if (error instanceof RangeError) return invalid(request, reply, error.message); throw error; }
    if (result.changed) deps.changed?.('models');
    const rows = new Map((await deps.catalog.listModelRoles()).map(row => [row.role, row as StoredRole]));
    // A role that held a value the runtime does not serve was started (or refused) without it, even when no
    // heartbeat or attach state is known to this process.
    const repaired = result.changed && !isServedValue(role, primaryOf(result.before));
    reply.header('cache-control', 'no-store');
    return describe(role, rows.get(role), repaired || (await pending(rows)).has(role));
  });
}
