import { expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { CatalogStore } from '../../src/server/modules/catalog/infra/catalog-store.js';
import { refreshTagCleanup, tagCleanupGroups } from '../../src/server/modules/catalog/infra/tag-cleanup.js';
import { buildHttpApp } from '../../src/server/http/app.js';

it('proposes disjoint merge groups at 100, never changes the catalog, and hides obsolete proposals', async () => {
  const database = await createUsageDatabase();
  try {
    await migrateDatabase(database.pool);
    const catalog = new CatalogStore(database.db);
    const preferred = await catalog.createTag('Coding Agents');
    const alias = await catalog.createTag('Coding-Agenten');
    const software = await catalog.createTag('Software Agent');
    const plural = await catalog.createTag('Software Agents');
    await catalog.createTag('C#');
    await catalog.createTag('C++');
    const filler = await catalog.createTag('Trains');
    await database.pool.query("insert into tags(label,key) select 'Unique topic ' || n, '' from generate_series(1,92) as n");
    const active = async () => (await database.pool.query('select count(*)::int as n from tags where archived_at is null')).rows[0].n;
    const low = await refreshTagCleanup(database.pool);
    expect(await active()).toBe(99);
    expect(await tagCleanupGroups(database.pool)).toEqual([]);

    await catalog.createTag('One Hundred');
    const high = await refreshTagCleanup(database.pool, low);
    const proposal = (target: typeof preferred, source: typeof alias) => ({ target: { id: target.id, label: target.label }, sources: [{ id: source.id, label: source.label }] });
    expect(await tagCleanupGroups(database.pool)).toEqual([proposal(preferred, alias), proposal(software, plural)]);
    expect(await active()).toBe(100);

    await catalog.archiveTag(filler.id, new Date());
    const between = await refreshTagCleanup(database.pool, high);
    expect(await tagCleanupGroups(database.pool)).toHaveLength(2);
    await catalog.renameTag(alias.id, 'Unrelated renamed topic');
    expect(await tagCleanupGroups(database.pool)).toEqual([proposal(software, plural)]);

    const app = await buildHttpApp({ db: database.db, pool: database.pool, origin: 'http://localhost:3000', trustedProxies: [] });
    try {
      const response = await app.inject({ url: '/api/v1/tags/merge-suggestions', headers: { host: 'localhost:3000' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ items: [proposal(software, plural)] });
    } finally { await app.close(); }
    await database.pool.query("update tags set archived_at=now() where id in (select id from tags where label like 'Unique topic %' limit 19)");
    await refreshTagCleanup(database.pool, between);
    expect(await active()).toBe(80);
    expect(await tagCleanupGroups(database.pool)).toEqual([]);
  } finally { await database.dispose(); }
}, 30000);
