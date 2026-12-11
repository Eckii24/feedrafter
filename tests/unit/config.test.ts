import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, loadServeConfig } from '../../src/server/kernel/config/config.js';
const base = { DATABASE_URL: 'postgresql://localhost/test', APP_ORIGIN: 'http://localhost:3000' };
describe('configuration', () => {
  it('keeps optional FreshRSS disabled and rejects empty or malformed inputs', () => {
    expect(loadConfig(base).fresh).toBeUndefined();
    for (const env of [{ PORT: '' }, { PORT: '0' }, { APP_ORIGIN: 'http://user:secret@localhost/' }, { TRUSTED_PROXIES: '1.2.3.4/33' }, { FRESHRSS_ENABLED: 'true' }, { FRESHRSS_ENABLED: 'yes' }]) expect(() => loadConfig({ ...base, ...env })).toThrow();
  });
  it('accepts further exact browser origins in APP_EXTRA_ORIGINS and rejects malformed or duplicate ones', () => {
    expect(loadServeConfig({ ...base, APP_EXTRA_ORIGINS: '' })).not.toHaveProperty('extraOrigins');
    expect(loadServeConfig({ ...base, APP_EXTRA_ORIGINS: ' http://localhost:4000 , https://Tunnel.example:8443/ ' }).extraOrigins).toEqual(['http://localhost:4000', 'https://tunnel.example:8443']);
    for (const extra of ['localhost:4000', 'ftp://localhost:4000', 'http://user:secret@localhost:4000', 'http://localhost:4000/path', 'http://localhost:4000?x', 'http://localhost:3000', 'http://localhost:4000,http://LOCALHOST:4000']) {
      expect(() => loadServeConfig({ ...base, APP_EXTRA_ORIGINS: extra }), extra).toThrow(/APP_EXTRA_ORIGINS/);
    }
  });
  it('gives the web process endpoints and enablement flags only; the worker still requires every secret', () => {
    const env = { ...base, FRESHRSS_ENABLED: 'true', FRESHRSS_BASE_URL: 'https://rss.example/api/greader.php', FRESHRSS_EMAIL: 'test', KARAKEEP_ENABLED: 'true', LOCAL_PROCESSING_ENABLED: 'true' };
    expect(loadServeConfig(env)).toEqual({ databaseUrl: base.DATABASE_URL, origin: 'http://localhost:3000', host: '127.0.0.1', port: 3000, trustedProxies: [], fresh: { baseUrl: env.FRESHRSS_BASE_URL, email: 'test' }, karakeepEnabled: true, localProcessingEnabled: true, localCeilings: { classifierConcurrency: null, automaticDaily: null, automaticConcurrency: null } });
    expect(loadServeConfig(base)).toEqual({ databaseUrl: base.DATABASE_URL, origin: 'http://localhost:3000', host: '127.0.0.1', port: 3000, trustedProxies: [], karakeepEnabled: false, localProcessingEnabled: false });
    expect(() => loadConfig(env)).toThrow();
    expect(() => loadServeConfig({ ...base, FRESHRSS_ENABLED: 'true' })).toThrow();
    expect(() => loadServeConfig({ ...base, LOCAL_PROCESSING_ENABLED: 'yes' })).toThrow();
  });
  it('requires every local processing acknowledgement; the caps are optional ceilings but validated when set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feedrafter-local-'));
    try {
      const path = join(dir, 'key'); writeFileSync(path, 'synthetic-key\n', { mode: 0o600 });
      const env = { ...base, LOCAL_PROCESSING_ENABLED: 'true', LOCAL_EXCLUSIVE_DB_ACK: 'true', LOCAL_UNVERIFIED_SIZING_ACK: 'true', LOCAL_CODEX_COST_ACK: 'true', LOCAL_CLASSIFIER_DAILY: '10', LOCAL_CLASSIFIER_CONCURRENCY: '1', LOCAL_AUTOMATIC_DAILY: '5', LOCAL_AUTOMATIC_CONCURRENCY: '1', TYPESAFE_API_KEY_FILE: path };
      expect(loadConfig(base).localProcessing).toBeUndefined();
      expect(loadConfig(env).localProcessing).toEqual({ classifierConcurrency: 1, automaticDaily: 5, automaticConcurrency: 1, typesafeKey: 'synthetic-key' });
      for (const key of ['LOCAL_EXCLUSIVE_DB_ACK', 'LOCAL_UNVERIFIED_SIZING_ACK', 'LOCAL_CODEX_COST_ACK', 'TYPESAFE_API_KEY_FILE'] as const) expect(() => loadConfig({ ...env, [key]: '' })).toThrow();
      // JEV has no daily cap: the old variable is ignored (with a warning), not required.
      const withoutDaily: Record<string, string> = { ...env }; delete withoutDaily.LOCAL_CLASSIFIER_DAILY;
      expect(loadConfig(withoutDaily).localProcessing).toEqual(loadConfig(env).localProcessing);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('treats unset or empty caps as no server ceiling and rejects malformed ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feedrafter-local-'));
    try {
      const path = join(dir, 'key'); writeFileSync(path, 'synthetic-key\n', { mode: 0o600 });
      const env: Record<string, string> = { ...base, LOCAL_PROCESSING_ENABLED: 'true', LOCAL_EXCLUSIVE_DB_ACK: 'true', LOCAL_UNVERIFIED_SIZING_ACK: 'true', LOCAL_CODEX_COST_ACK: 'true', TYPESAFE_API_KEY_FILE: path };
      const none = { classifierConcurrency: null, automaticDaily: null, automaticConcurrency: null };
      expect(loadConfig(env).localProcessing).toEqual({ ...none, typesafeKey: 'synthetic-key' });
      // Compose passes ${VAR:-} as an empty string for an unset variable.
      expect(loadConfig({ ...env, LOCAL_CLASSIFIER_CONCURRENCY: '', LOCAL_AUTOMATIC_DAILY: '', LOCAL_AUTOMATIC_CONCURRENCY: '' }).localProcessing).toEqual({ ...none, typesafeKey: 'synthetic-key' });
      expect(loadConfig({ ...env, LOCAL_AUTOMATIC_DAILY: '0' }).localProcessing).toMatchObject({ automaticDaily: 0, automaticConcurrency: null });
      expect(loadConfig({ ...env, LOCAL_AUTOMATIC_DAILY: '250' }).localProcessing).toMatchObject({ automaticDaily: 250, classifierConcurrency: null });
      for (const name of ['LOCAL_CLASSIFIER_CONCURRENCY', 'LOCAL_AUTOMATIC_DAILY', 'LOCAL_AUTOMATIC_CONCURRENCY']) {
        for (const bad of ['-1', '1.5', 'abc', ' 5', '5 ', '2147483648', '1e3']) {
          expect(() => loadConfig({ ...env, [name]: bad }), `${name}=${bad}`).toThrow(`Invalid ${name}`);
          expect(() => loadServeConfig({ ...env, [name]: bad }), `serve ${name}=${bad}`).toThrow(`Invalid ${name}`);
        }
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('hands the web process the same optional ceilings, only while local processing is enabled', () => {
    const env = { ...base, LOCAL_AUTOMATIC_DAILY: '250', LOCAL_CLASSIFIER_CONCURRENCY: '' };
    expect(loadServeConfig(env).localCeilings).toBeUndefined();
    expect(loadServeConfig({ ...env, LOCAL_PROCESSING_ENABLED: 'true' }).localCeilings).toEqual({ classifierConcurrency: null, automaticDaily: 250, automaticConcurrency: null });
  });
  it('validates optional Karakeep authority and exclusive secret sources', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feedrafter-karakeep-'));
    try {
      const path = join(dir, 'token'); writeFileSync(path, 'fixture-token\n');
      const env = { ...base, KARAKEEP_ENABLED: 'true', KARAKEEP_BASE_URL: 'http://127.0.0.1:3001', KARAKEEP_TOKEN_FILE: path };
      expect(loadConfig(base).karakeep).toBeUndefined();
      expect(loadConfig(env).karakeep).toEqual({ baseUrl: env.KARAKEEP_BASE_URL, token: 'fixture-token' });
      expect(loadConfig({ ...base, KARAKEEP_ENABLED: 'true', KARAKEEP_BASE_URL: 'https://keep.example', KARAKEEP_TOKEN: 'fixture-token' }).karakeep?.token).toBe('fixture-token');
      for (const patch of [{ KARAKEEP_TOKEN: 'other' }, { KARAKEEP_BASE_URL: 'https://keep.example/path' }, { KARAKEEP_BASE_URL: 'https://user@keep.example' }, { KARAKEEP_TOKEN_FILE: 'relative' }, { KARAKEEP_ENABLED: 'yes' }]) expect(() => loadConfig({ ...env, ...patch })).toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('loads an explicitly enabled FreshRSS secret file and rejects competing secrets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feedrafter-config-'));
    try {
      const path = join(dir, 'password'); writeFileSync(path, 'test-secret\n');
      const env = { ...base, FRESHRSS_ENABLED: 'true', FRESHRSS_BASE_URL: 'https://rss.example/api/greader.php', FRESHRSS_EMAIL: 'test', FRESHRSS_API_PASSWORD_FILE: path };
      expect(loadConfig(env).fresh?.password).toBe('test-secret');
      expect(() => loadConfig({ ...env, FRESHRSS_API_PASSWORD: 'other' })).toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
