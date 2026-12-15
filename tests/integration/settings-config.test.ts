import { expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { defaultFormattingPrompt } from '../../src/shared/formatting.js';
import { generateKeyPairSync } from 'node:crypto';
import { openStoredIntegrations, publishIntegrationKey, readStoredIntegrations, workerWithStoredIntegrations, serveWithStoredIntegrations } from '../../src/server/kernel/config/integrations.js';
import type { AppConfig, ServeConfig } from '../../src/server/kernel/config/config.js';

it('formatting instructions and thresholds are editable and resettable; invalid values are refused', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    const app = await buildHttpApp({ db, pool, origin: 'http://localhost:3000', trustedProxies: [] });
    const req = (method: 'GET' | 'PUT', payload?: object) => app.inject({ method, url: '/api/v1/settings/formatting', headers: { host: 'localhost:3000' }, ...(payload ? { payload } : {}) });
    try {
      expect((await req('GET')).json()).toMatchObject({ prompt: defaultFormattingPrompt, custom: false, kept: 0.9, keptTranscript: 0.8, added: 0.08 });
      expect((await req('PUT', { prompt: 'Nur Absätze.', kept: 0.85, keptTranscript: 0.7, added: 0.1 })).json()).toMatchObject({ prompt: 'Nur Absätze.', custom: true, kept: 0.85, keptTranscript: 0.7, added: 0.1 });
      for (const bad of [{ prompt: 'x', kept: 0.4, keptTranscript: 0.8, added: 0.08 }, { prompt: 'x', kept: 0.9, keptTranscript: 0.8, added: 0.6 }, { prompt: '', kept: 0.9, keptTranscript: 0.8, added: 0.08 }, { prompt: '   ', kept: 0.9, keptTranscript: 0.8, added: 0.08 }])
        expect((await req('PUT', bad)).statusCode).toBe(400);
      expect((await req('PUT', { prompt: null, kept: 0.9, keptTranscript: 0.8, added: 0.08 })).json()).toMatchObject({ prompt: defaultFormattingPrompt, custom: false });
    } finally { await app.close(); }
  } finally { await database.dispose(); }
});

it('integration access: secrets are write-only and kept when left empty; the saved access wins over the environment', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    expect(await readStoredIntegrations(pool, false)).toBeNull();
    const integrations = { environment: { fresh: { baseUrl: 'http://env/api/greader.php', email: 'env' }, karakeepEnabled: false, karakeepBaseUrl: null }, active: { fresh: { baseUrl: 'http://env/api/greader.php', email: 'env' }, karakeepEnabled: false } };
    const app = await buildHttpApp({ db, pool, origin: 'http://localhost:3000', trustedProxies: [], integrations, integrationRevision: 0 });
    const req = (method: 'GET' | 'PUT', url: string, payload?: object) => app.inject({ method, url, headers: { host: 'localhost:3000' }, ...(payload ? { payload } : {}) });
    try {
      const initial = (await req('GET', '/api/v1/settings/integrations')).json();
      expect(initial).toMatchObject({ sealing: false, restarting: false, freshrss: { mode: 'environment', secretSaved: false, active: true, environment: { configured: true, baseUrl: 'http://env/api/greader.php' } }, karakeep: { mode: 'environment', active: false } });
      // Without the worker's key no secret can be saved.
      expect((await req('PUT', '/api/v1/settings/integrations/karakeep', { mode: 'settings', baseUrl: 'https://kk.example', token: 'secret-token' })).json().error.message).toMatch(/Schlüssel/);
      const { privateKey } = generateKeyPairSync('x25519');
      await publishIntegrationKey(pool, privateKey);
      expect((await req('GET', '/api/v1/settings/integrations')).json()).toMatchObject({ sealing: true, restarting: false });
      // Own access needs a secret the first time and a valid format.
      expect((await req('PUT', '/api/v1/settings/integrations/karakeep', { mode: 'settings', baseUrl: 'https://kk.example' })).statusCode).toBe(400);
      expect((await req('PUT', '/api/v1/settings/integrations/karakeep', { mode: 'settings', baseUrl: 'https://kk.example/path', token: 'abc' })).statusCode).toBe(400);
      expect((await req('PUT', '/api/v1/settings/integrations/freshrss', { mode: 'settings', baseUrl: 'https://fr.example/', email: 'me', password: 'pw' })).statusCode).toBe(400);
      const saved = await req('PUT', '/api/v1/settings/integrations/karakeep', { mode: 'settings', baseUrl: 'https://kk.example', token: 'secret-token' });
      expect(saved.statusCode).toBe(200);
      expect(saved.body).not.toContain('secret-token');
      expect(saved.json()).toMatchObject({ restarting: true, karakeep: { mode: 'settings', baseUrl: 'https://kk.example', secretSaved: true } });
      // Changing only the address keeps the saved token.
      expect((await req('PUT', '/api/v1/settings/integrations/karakeep', { mode: 'settings', baseUrl: 'https://kk2.example' })).statusCode).toBe(200);
      expect((await req('PUT', '/api/v1/settings/integrations/freshrss', { mode: 'off' })).statusCode).toBe(200);

      const sealed = await readStoredIntegrations(pool, true);
      // Only the sealed value reaches the database; the worker's key opens it, another key does not.
      expect(sealed!.karakeep_token).toMatch(/^v1\./);
      expect(JSON.stringify(sealed)).not.toContain('secret-token');
      expect(openStoredIntegrations(sealed, generateKeyPairSync('x25519').privateKey)).toMatchObject({ karakeep_enabled: null, karakeep_token: null });
      const withSecrets = openStoredIntegrations(sealed, privateKey);
      expect(withSecrets).toMatchObject({ karakeep_enabled: true, karakeep_base_url: 'https://kk2.example', karakeep_token: 'secret-token', freshrss_enabled: false, revision: 3 });
      expect(await readStoredIntegrations(pool, false)).not.toHaveProperty('karakeep_token');
      const worker = workerWithStoredIntegrations({ databaseUrl: 'x', fresh: { baseUrl: 'http://env/api/greader.php', email: 'env', password: 'p' } } as AppConfig, withSecrets);
      expect(worker.fresh).toBeUndefined();
      expect(worker.karakeep).toEqual({ baseUrl: 'https://kk2.example', token: 'secret-token' });
      const serve = serveWithStoredIntegrations({ databaseUrl: 'x', karakeepEnabled: false, fresh: { baseUrl: 'http://env/api/greader.php', email: 'env' } } as ServeConfig, withSecrets);
      expect(serve).toMatchObject({ karakeepEnabled: true, karakeepBaseUrl: 'https://kk2.example' });
      expect(serve.fresh).toBeUndefined();
      // A new worker key drops the secrets sealed to the old one; own access falls back to the environment.
      await publishIntegrationKey(pool, generateKeyPairSync('x25519').privateKey);
      expect(await readStoredIntegrations(pool, true)).toMatchObject({ karakeep_enabled: null, karakeep_token: null, freshrss_enabled: false, revision: 4 });
      expect((await req('GET', '/api/v1/settings/integrations')).json()).toMatchObject({ karakeep: { mode: 'environment', secretSaved: false } });
    } finally { await app.close(); }
  } finally { await database.dispose(); }
});
