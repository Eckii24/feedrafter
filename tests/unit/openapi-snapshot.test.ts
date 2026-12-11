import { describe, expect, it } from 'vitest';
import { buildHttpApp, type HttpDependencies } from '../../src/server/http/app.js';

// Building the app touches no database; routes are registered unconditionally, so the document does not depend on optional deps.
const deps = { db: {}, pool: { query: async () => { throw new Error('unexpected database access'); } }, origin: 'http://localhost:3000', trustedProxies: [] } as unknown as HttpDependencies;

// Object keys sorted recursively, array order kept: route registration order is not part of the contract, everything else is.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]));
  return value;
}

describe('OpenAPI wire contract', () => {
  it('matches the committed snapshot (update deliberately with `vitest -u` only for an intended API change)', async () => {
    const app = await buildHttpApp(deps);
    try {
      await app.ready();
      const document = canonical(JSON.parse(JSON.stringify(app.swagger())));
      await expect(`${JSON.stringify(document, null, 2)}\n`).toMatchFileSnapshot('./__snapshots__/openapi.json');
    } finally { await app.close(); }
  });
});
