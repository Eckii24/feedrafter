import { describe, expect, it } from 'vitest';
import { buildHttpApp, type HttpDependencies } from '../../src/server/http/app.js';
import { createArticleOperations } from '../../src/server/modules/reader/index.js';
import { InvalidOperationInput } from '../../src/server/kernel/operations.js';

// Building the app touches no database; routes are registered unconditionally, so the document does not depend on optional deps.
const deps = { db: {}, pool: { query: async () => { throw new Error('unexpected database access'); } }, origin: 'http://localhost:3000', trustedProxies: [] } as unknown as HttpDependencies;

// Object keys sorted recursively, array order kept: route registration order is not part of the contract, everything else is.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]));
  return value;
}

describe('Operation catalog', () => {
  it('lists only registered read operations and rejects invalid direct inputs before database access', async () => {
    const app = await buildHttpApp(deps);
    try {
      const response = await app.inject({ url: '/api/v1/operations', headers: { host: 'localhost:3000' } });
      expect(response.statusCode).toBe(200);
      const operations = createArticleOperations(deps.db);
      const items = response.json().items as { name: string; safety: string; input: unknown; output: unknown }[];
      expect(items.map(item => item.name)).toEqual(['catalog.listScores', 'reader.searchArticles', 'reader.getArticle', 'reader.listViews', 'feeds.listSources', 'preferences.explainTag', 'preferences.explainSource', 'preferences.explainCategory']);
      expect(items.every(item => item.safety === 'read' && typeof item.input === 'object' && typeof item.output === 'object')).toBe(true);
      expect(items.find(item => item.name === 'reader.getArticle')).toEqual((({ name, description, safety, input, output }) => ({ name, description, safety, input, output }))(operations.get));
      await expect(operations.get.execute({ id: 'invalid id' })).rejects.toBeInstanceOf(InvalidOperationInput);
      await expect(operations.search.execute({ limit: '1' })).rejects.toBeInstanceOf(InvalidOperationInput);
      await expect(operations.search.execute({ unknown: true })).rejects.toBeInstanceOf(InvalidOperationInput);
    } finally { await app.close(); }
  });
});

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

describe('OpenAPI for agents', () => {
  it('every operation has a unique operationId, a tag and a summary; the document explains the conventions', async () => {
    const app = await buildHttpApp(deps);
    try {
      await app.ready();
      const document = app.swagger() as { info: { description?: string }; paths: Record<string, Record<string, { operationId?: string; tags?: string[]; summary?: string }>> };
      const operations = Object.entries(document.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) => ({ at: `${method.toUpperCase()} ${path}`, ...operation })));
      expect(operations.filter(operation => !operation.operationId || !operation.tags?.length || !operation.summary).map(operation => operation.at)).toEqual([]);
      const ids = operations.map(operation => operation.operationId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(document.info.description).toContain('Content-Type: application/json');
    } finally { await app.close(); }
  });
});
