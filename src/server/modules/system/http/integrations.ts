import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { karakeepOrigin, validFreshBaseUrl } from '../../../kernel/config/config.js';
import { readStoredIntegrations, saveIntegration, type FreshInput, type KarakeepInput } from '../../../kernel/config/integrations.js';
import { commonResponses } from '../../../kernel/http/schemas.js';

/** What the web process started with: from the environment, and in effect after the saved settings. No secrets. */
export type IntegrationStatus = {
  environment: { fresh: { baseUrl: string; email: string } | null; karakeepEnabled: boolean; karakeepBaseUrl: string | null };
  active: { fresh: { baseUrl: string; email: string } | null; karakeepEnabled: boolean };
};

const nullable = { type: ['string', 'null'] } as const;
const mode = { type: 'string', enum: ['environment', 'off', 'settings'], description: 'environment: the deployment decides; off; settings: the saved access below' } as const;
const integration = (extra: Record<string, unknown>) => ({ type: 'object', required: ['mode', 'baseUrl', 'secretSaved', 'environment', 'active'], properties: {
  mode, baseUrl: nullable, secretSaved: { type: 'boolean', description: 'A secret is saved (never returned)' },
  environment: { type: 'object', required: ['configured', 'baseUrl'], properties: { configured: { type: 'boolean' }, baseUrl: nullable, ...extra } },
  active: { type: 'boolean', description: 'Enabled in the running processes' }, ...extra,
} });
const statusSchema = { type: 'object', required: ['freshrss', 'karakeep', 'sealing', 'restarting'], properties: {
  freshrss: integration({ email: nullable }), karakeep: integration({}),
  sealing: { type: 'boolean', description: 'The worker has published its key, so new secrets can be saved' },
  restarting: { type: 'boolean', description: 'Saved access differs from what the processes started with; they restart within seconds' },
} } as const;
const secretText = { type: 'string', minLength: 1, maxLength: 4000 } as const;

/** Integration access in the settings: secrets are write-only and sealed to the worker's key; a save restarts web process and worker. */
export function registerIntegrationRoutes(app: FastifyInstance, deps: { pool: pg.Pool; integrations: IntegrationStatus; startRevision: number }, changed: () => void) {
  const modeOf = (enabled: boolean | null | undefined) => enabled === null || enabled === undefined ? 'environment' : enabled ? 'settings' : 'off';
  const status = async () => {
    const stored = await readStoredIntegrations(deps.pool, false);
    const secrets = await deps.pool.query<{ fresh: boolean; karakeep: boolean; sealing: boolean }>('select freshrss_password is not null as fresh, karakeep_token is not null as karakeep, public_key is not null as sealing from integration_settings where id = 1')
      .then(r => r.rows[0]).catch(() => undefined);
    const env = deps.integrations.environment;
    return {
      freshrss: { mode: modeOf(stored?.freshrss_enabled), baseUrl: stored?.freshrss_base_url ?? null, email: stored?.freshrss_email ?? null, secretSaved: !!secrets?.fresh,
        environment: { configured: !!env.fresh, baseUrl: env.fresh?.baseUrl ?? null, email: env.fresh?.email ?? null }, active: !!deps.integrations.active.fresh },
      karakeep: { mode: modeOf(stored?.karakeep_enabled), baseUrl: stored?.karakeep_base_url ?? null, secretSaved: !!secrets?.karakeep,
        environment: { configured: env.karakeepEnabled, baseUrl: env.karakeepBaseUrl }, active: deps.integrations.active.karakeepEnabled },
      sealing: !!secrets?.sealing,
      restarting: (stored?.revision ?? 0) !== deps.startRevision,
    };
  };
  app.get('/api/v1/settings/integrations', { schema: { response: { 200: statusSchema, ...commonResponses } } }, status);
  const save = (kind: 'freshrss' | 'karakeep', validate: (baseUrl: string, secret: string | null) => boolean) => async (request: { body: FreshInput | KarakeepInput; id: string }, reply: { code(n: number): { send(v: unknown): unknown } }) => {
    const error = await saveIntegration(deps.pool, kind, request.body, validate);
    if (error) return reply.code(400).send({ error: { code: 'INVALID_REQUEST', message: error, requestId: request.id } });
    changed();
    return status();
  };
  app.put<{ Body: FreshInput }>('/api/v1/settings/integrations/freshrss', { schema: {
    body: { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode, baseUrl: { type: 'string', maxLength: 2000 }, email: { type: 'string', maxLength: 320 }, password: { ...secretText, maxLength: 1000 } } },
    response: { 200: statusSchema, ...commonResponses },
  } }, save('freshrss', baseUrl => validFreshBaseUrl(baseUrl)));
  app.put<{ Body: KarakeepInput }>('/api/v1/settings/integrations/karakeep', { schema: {
    body: { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode, baseUrl: { type: 'string', maxLength: 2000 }, token: secretText } },
    response: { 200: statusSchema, ...commonResponses },
  } }, save('karakeep', (baseUrl, token) => { try { karakeepOrigin(baseUrl, token ?? 'kept'); return true; } catch { return false; } }));
}
