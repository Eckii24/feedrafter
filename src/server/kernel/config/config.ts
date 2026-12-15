import { isIP } from 'node:net';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { BucketCeiling } from '../ai/usage.js';

/** `extraOrigins`: further exact browser origins accepted besides `origin` (APP_EXTRA_ORIGINS), e.g. an SSH tunnel. */
type Base = { databaseUrl: string; origin: string; extraOrigins?: string[]; host: string; port: number; trustedProxies: string[] };
/** Worker configuration including secrets. Only the worker process loads this. */
export interface AppConfig extends Base { fresh?: { baseUrl: string; email: string; password: string }; karakeep?: { baseUrl: string; token: string }; localProcessing?: LocalCeilings & { typesafeKey: string };
  /** Private key that opens integration secrets saved in the settings (worker only); absent: saved secrets are not used. */
  integrationKeyFile?: string }
/**
 * Optional emergency ceilings from LOCAL_CLASSIFIER_CONCURRENCY, LOCAL_AUTOMATIC_DAILY and LOCAL_AUTOMATIC_CONCURRENCY.
 * Unset or empty means the server adds no ceiling and the budget saved in the settings UI alone applies.
 */
export interface LocalCeilings { classifierConcurrency: number | null; automaticDaily: number | null; automaticConcurrency: number | null }
/** The ceilings per usage bucket; the classifier never has a daily ceiling (no daily cap by product decision). */
export function ceilingsByBucket(ceilings: LocalCeilings): { automatic: BucketCeiling; classifier: BucketCeiling } {
  return {
    classifier: { daily: null, concurrency: ceilings.classifierConcurrency },
    automatic: { daily: ceilings.automaticDaily, concurrency: ceilings.automaticConcurrency },
  };
}
/** Web configuration: no provider, FreshRSS or Karakeep secrets; enablement flags only. `localCeilings` is set when local processing is enabled (display only). */
export interface ServeConfig extends Base { fresh?: { baseUrl: string; email: string }; karakeepEnabled: boolean; /** Display only (not a secret). */ karakeepBaseUrl?: string; localProcessingEnabled: boolean; localCeilings?: LocalCeilings }

function value(env: NodeJS.ProcessEnv, name: string, fallback?: string): string {
  const v = env[name] ?? fallback;
  if (v === undefined || !v.trim() || v !== v.trim()) throw new Error(`Invalid ${name}`);
  return v;
}
function flag(env: NodeJS.ProcessEnv, name: string): boolean {
  if (env[name] !== undefined && !['true', 'false'].includes(env[name])) throw new Error(`Invalid ${name}`);
  return env[name] === 'true';
}
/** Optional non-negative integer; unset and the empty string (Compose's `${VAR:-}`) mean no ceiling, anything else must be digits. */
function optionalCap(env: NodeJS.ProcessEnv, name: string): number | null {
  const v = env[name];
  if (v === undefined || v === '') return null;
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) > 2147483647) throw new Error(`Invalid ${name}`);
  return Number(v);
}
function parseCeilings(env: NodeJS.ProcessEnv): LocalCeilings {
  return { classifierConcurrency: optionalCap(env, 'LOCAL_CLASSIFIER_CONCURRENCY'), automaticDaily: optionalCap(env, 'LOCAL_AUTOMATIC_DAILY'), automaticConcurrency: optionalCap(env, 'LOCAL_AUTOMATIC_CONCURRENCY') };
}
function parseOrigin(text: string, name: string): string {
  let url: URL;
  try { url = new URL(text); } catch { throw new Error(`Invalid ${name}`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error(`Invalid ${name}`);
  return url.origin;
}
function parseBase(env: NodeJS.ProcessEnv): Base {
  const databaseUrl = value(env, 'DATABASE_URL');
  const db = new URL(databaseUrl);
  if (!['postgres:', 'postgresql:'].includes(db.protocol) || !db.hostname || !db.pathname.slice(1)) throw new Error('Invalid DATABASE_URL');
  const origin = parseOrigin(value(env, 'APP_ORIGIN'), 'APP_ORIGIN');
  // Optional, comma-separated; empty means none. Each is an exact origin like APP_ORIGIN and must differ from it by host.
  const extraOrigins = (env.APP_EXTRA_ORIGINS ?? '').split(',').map(item => item.trim()).filter(Boolean).map(item => parseOrigin(item, 'APP_EXTRA_ORIGINS'));
  const hosts = [origin, ...extraOrigins].map(item => new URL(item).host.toLowerCase());
  if (new Set(hosts).size !== hosts.length) throw new Error('Invalid APP_EXTRA_ORIGINS');
  const host = value(env, 'HOST', '127.0.0.1');
  const portText = value(env, 'PORT', '3000');
  if (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) throw new Error('Invalid PORT');
  const trustedProxies = env.TRUSTED_PROXIES === undefined ? [] : value(env, 'TRUSTED_PROXIES').split(',');
  for (const address of trustedProxies) {
    const [ip, prefix, ...rest] = address.split('/');
    const version = isIP(ip ?? '');
    if (!version || rest.length || (prefix !== undefined && (!/^\d+$/.test(prefix) || Number(prefix) > (version === 4 ? 32 : 128)))) throw new Error('Invalid TRUSTED_PROXIES');
  }
  return { databaseUrl, origin, ...(extraOrigins.length ? { extraOrigins } : {}), host, port: Number(portText), trustedProxies };
}
/** A FreshRSS Google Reader API URL: http(s), no credentials, query or fragment, ending in /api/greader.php. */
export function validFreshBaseUrl(baseUrl: string): boolean {
  let url: URL;
  try { url = new URL(baseUrl); } catch { return false; }
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash && url.pathname.replace(/\/$/, '').endsWith('/api/greader.php');
}

/** Endpoint and account only; the password is a worker secret. */
function parseFreshEndpoint(env: NodeJS.ProcessEnv): { baseUrl: string; email: string } | undefined {
  if (!flag(env, 'FRESHRSS_ENABLED')) {
    if (['FRESHRSS_BASE_URL', 'FRESHRSS_EMAIL', 'FRESHRSS_API_PASSWORD', 'FRESHRSS_API_PASSWORD_FILE'].some(k => env[k] !== undefined && !env[k]?.trim())) throw new Error('Invalid FreshRSS configuration');
    return undefined;
  }
  const baseUrl = value(env, 'FRESHRSS_BASE_URL');
  if (!validFreshBaseUrl(baseUrl)) throw new Error('Invalid FRESHRSS_BASE_URL');
  return { baseUrl, email: value(env, 'FRESHRSS_EMAIL') };
}
function readFreshPassword(env: NodeJS.ProcessEnv): string {
  if (env.FRESHRSS_API_PASSWORD !== undefined && env.FRESHRSS_API_PASSWORD_FILE !== undefined) throw new Error('Invalid FreshRSS secret configuration');
  if (env.FRESHRSS_API_PASSWORD_FILE === undefined) return value(env, 'FRESHRSS_API_PASSWORD');
  const path = value(env, 'FRESHRSS_API_PASSWORD_FILE');
  if (!isAbsolute(path) || !statSync(path).isFile() || statSync(path).size > 16384) throw new Error('Invalid FreshRSS secret file');
  const password = readFileSync(path, 'utf8').replace(/\r?\n$/, '');
  if (!password || password !== password.trim()) throw new Error('Invalid FreshRSS secret file');
  return password;
}

/** Web process: validates everything it uses and never reads a provider or service secret. */
export function loadServeConfig(env: NodeJS.ProcessEnv): ServeConfig {
  const fresh = parseFreshEndpoint(env);
  const karakeepEnabled = flag(env, 'KARAKEEP_ENABLED');
  const localProcessingEnabled = flag(env, 'LOCAL_PROCESSING_ENABLED');
  const karakeepBaseUrl = env.KARAKEEP_BASE_URL?.trim();
  return { ...parseBase(env), ...(fresh ? { fresh } : {}), karakeepEnabled, ...(karakeepEnabled && karakeepBaseUrl ? { karakeepBaseUrl } : {}), localProcessingEnabled, ...(localProcessingEnabled ? { localCeilings: parseCeilings(env) } : {}) };
}

/**
 * Karakeep root URL (scheme and authority only) and bearer token syntax; returns the origin.
 * Shared by worker config validation and the Karakeep client, so both accept exactly the same values.
 */
export function karakeepOrigin(baseUrl: string, token: string): string {
  let base: URL;
  try {
    if (!/^https?:\/\/[^/?#\\\s]+\/?$/i.test(baseUrl)) throw new Error();
    base = new URL(baseUrl);
  } catch { throw new Error('Invalid Karakeep configuration'); }
  if (!['http:', 'https:'].includes(base.protocol) || !base.hostname || base.username || base.password ||
      base.pathname !== '/' || base.search || base.hash ||
      !/^[A-Za-z0-9\-._~+/]+=*$/.test(token)) throw new Error('Invalid Karakeep configuration');
  return base.origin;
}

/** Worker process: full validation, including every secret it executes with. */
export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const base = parseBase(env);
  const endpoint = parseFreshEndpoint(env);
  const fresh = endpoint ? { ...endpoint, password: readFreshPassword(env) } : undefined;
  let karakeep: AppConfig['karakeep'];
  if (flag(env, 'KARAKEEP_ENABLED')) {
    if (env.KARAKEEP_TOKEN !== undefined && env.KARAKEEP_TOKEN_FILE !== undefined) throw new Error('Invalid Karakeep secret configuration');
    let token: string;
    if (env.KARAKEEP_TOKEN_FILE !== undefined) {
      const path = value(env, 'KARAKEEP_TOKEN_FILE');
      if (!isAbsolute(path) || !statSync(path).isFile() || statSync(path).size > 16384) throw new Error('Invalid Karakeep secret file');
      token = readFileSync(path, 'utf8').replace(/\r?\n$/, '');
    } else token = value(env, 'KARAKEEP_TOKEN');
    karakeep = { baseUrl: value(env, 'KARAKEEP_BASE_URL'), token };
    karakeepOrigin(karakeep.baseUrl, karakeep.token); // Validate exactly the authority and bearer syntax used by the client.
  }
  let localProcessing: AppConfig['localProcessing'];
  if (flag(env, 'LOCAL_PROCESSING_ENABLED')) {
    for (const name of ['LOCAL_EXCLUSIVE_DB_ACK', 'LOCAL_UNVERIFIED_SIZING_ACK', 'LOCAL_CODEX_COST_ACK']) if (env[name] !== 'true') throw new Error(`Required acknowledgement: ${name}`);
    const path = value(env, 'TYPESAFE_API_KEY_FILE');
    if (!isAbsolute(path)) throw new Error('Invalid TypeSafe secret file');
    const secretStat = lstatSync(path);
    if (!secretStat.isFile() || secretStat.size > 16384 || (secretStat.mode & 0o077) !== 0 || secretStat.uid !== process.getuid?.()) throw new Error('Invalid TypeSafe secret file');
    const typesafeKey = readFileSync(path, 'utf8').replace(/\r?\n$/, '');
    if (!/^[\x21-\x7e]+$/.test(typesafeKey)) throw new Error('Invalid TypeSafe secret file');
    // JEV has no daily request cap by product decision; usage is still recorded.
    if (env.LOCAL_CLASSIFIER_DAILY?.trim()) console.error('LOCAL_CLASSIFIER_DAILY is no longer applied: TypeSafe/JEV has no daily request cap. Remove it from the environment.');
    localProcessing = { ...parseCeilings(env), typesafeKey };
  }
  // Private key for integration secrets saved in the settings; created on first worker start.
  const integrationKeyFile = env.INTEGRATION_KEY_FILE?.trim() || '/data/integration-key.pem';
  if (!isAbsolute(integrationKeyFile)) throw new Error('Invalid INTEGRATION_KEY_FILE');
  return { ...base, ...(fresh ? { fresh } : {}), ...(karakeep ? { karakeep } : {}), ...(localProcessing ? { localProcessing } : {}), integrationKeyFile };
}
