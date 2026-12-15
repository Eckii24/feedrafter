import type pg from 'pg';
import type { AppConfig, ServeConfig } from './config.js';

/** What the settings hold for one process: the web process never selects a secret column. */
type Stored = {
  freshrss_enabled: boolean | null; freshrss_base_url: string | null; freshrss_email: string | null; freshrss_password?: string | null;
  karakeep_enabled: boolean | null; karakeep_base_url: string | null; karakeep_token?: string | null; revision: number;
};
const missingTable = (error: unknown) => (error as { code?: unknown } | null)?.code === '42P01';

/** The saved integration access, or null (also before the migration created the table). */
export async function readStoredIntegrations(pool: pg.Pool, secrets: boolean): Promise<Stored | null> {
  try {
    const { rows: [row] } = await pool.query<Stored>(`select freshrss_enabled, freshrss_base_url, freshrss_email, karakeep_enabled, karakeep_base_url, revision
      ${secrets ? ', freshrss_password, karakeep_token' : ''} from integration_settings where id = 1`);
    return row ?? null;
  } catch (error) { if (missingTable(error)) return null; throw error; }
}

/** Web process: saved endpoints win over the environment (null: the environment decides, false: off). */
export function serveWithStoredIntegrations(config: ServeConfig, stored: Stored | null): ServeConfig {
  if (!stored) return config;
  const next: ServeConfig = { ...config };
  if (stored.freshrss_enabled === false) delete next.fresh;
  else if (stored.freshrss_enabled) next.fresh = { baseUrl: stored.freshrss_base_url!, email: stored.freshrss_email! };
  if (stored.karakeep_enabled === false) { next.karakeepEnabled = false; delete next.karakeepBaseUrl; }
  else if (stored.karakeep_enabled) { next.karakeepEnabled = true; next.karakeepBaseUrl = stored.karakeep_base_url!; }
  return next;
}

/** Worker: the same, with the saved secrets. */
export function workerWithStoredIntegrations(config: AppConfig, stored: Stored | null): AppConfig {
  if (!stored) return config;
  const next: AppConfig = { ...config };
  if (stored.freshrss_enabled === false) delete next.fresh;
  else if (stored.freshrss_enabled) next.fresh = { baseUrl: stored.freshrss_base_url!, email: stored.freshrss_email!, password: stored.freshrss_password! };
  if (stored.karakeep_enabled === false) delete next.karakeep;
  else if (stored.karakeep_enabled) next.karakeep = { baseUrl: stored.karakeep_base_url!, token: stored.karakeep_token! };
  return next;
}

/**
 * Calls `onChange` once when the saved integration access changes (its revision differs from the one the process
 * started with). Both processes then stop, and the container restart policy starts them with the new access.
 */
export function watchIntegrations(pool: pg.Pool, startRevision: number, onChange: () => void, intervalMs = 10_000): { close(): void } {
  let fired = false;
  const timer = setInterval(() => {
    if (fired) return;
    void readStoredIntegrations(pool, false).then(row => {
      if (!fired && (row?.revision ?? 0) !== startRevision) { fired = true; clearInterval(timer); onChange(); }
    }).catch(() => undefined);
  }, intervalMs);
  timer.unref();
  return { close: () => clearInterval(timer) };
}

export type IntegrationMode = 'environment' | 'off' | 'settings';
export type FreshInput = { mode: IntegrationMode; baseUrl?: string; email?: string; password?: string };
export type KarakeepInput = { mode: IntegrationMode; baseUrl?: string; token?: string };

/**
 * Saves one integration's access and bumps the revision (both processes then restart).
 * A missing secret keeps the saved one; switching to 'settings' without any secret is refused.
 * Returns an error text for the caller to answer with 400, or null.
 */
export async function saveIntegration(pool: pg.Pool, kind: 'freshrss' | 'karakeep', input: FreshInput | KarakeepInput,
  validate: (baseUrl: string, secret: string) => boolean): Promise<string | null> {
  const enabled = input.mode === 'environment' ? null : input.mode === 'settings';
  const secretColumn = kind === 'freshrss' ? 'freshrss_password' : 'karakeep_token';
  const newSecret = kind === 'freshrss' ? (input as FreshInput).password : (input as KarakeepInput).token;
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('insert into integration_settings (id) values (1) on conflict (id) do nothing');
    const { rows: [current] } = await client.query<Record<string, string | null>>(`select ${secretColumn} as secret from integration_settings where id = 1 for update`);
    const baseUrl = input.baseUrl?.trim() ?? '';
    const secret = newSecret?.length ? newSecret : current?.secret ?? null;
    if (enabled) {
      if (!baseUrl || !secret) { await client.query('rollback'); return 'Adresse und Zugangsdaten sind nötig.'; }
      if (kind === 'freshrss' && !(input as FreshInput).email?.trim()) { await client.query('rollback'); return 'E-Mail bzw. Benutzer ist nötig.'; }
      if (!validate(baseUrl, secret)) { await client.query('rollback'); return 'Adresse oder Zugangsdaten haben kein gültiges Format.'; }
    }
    if (kind === 'freshrss') {
      await client.query(`update integration_settings set freshrss_enabled = $1, freshrss_base_url = coalesce($2, freshrss_base_url),
        freshrss_email = coalesce($3, freshrss_email), freshrss_password = $4, revision = revision + 1, updated_at = now() where id = 1`,
        [enabled, baseUrl || null, (input as FreshInput).email?.trim() || null, secret]);
    } else {
      await client.query(`update integration_settings set karakeep_enabled = $1, karakeep_base_url = coalesce($2, karakeep_base_url),
        karakeep_token = $3, revision = revision + 1, updated_at = now() where id = 1`, [enabled, baseUrl || null, secret]);
    }
    await client.query('commit');
    return null;
  } catch (error) { await client.query('rollback').catch(() => undefined); throw error; }
  finally { client.release(); }
}
