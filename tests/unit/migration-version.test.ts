import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { latestMigrationVersion } from '../../src/server/adapters/postgres/migrate.js';
import { buildHttpApp, type HttpDependencies } from '../../src/server/http/app.js';

const journalWith = async (entries: unknown) => {
  const folder = await mkdtemp(join(tmpdir(), 'feedrafter-journal-'));
  await mkdir(join(folder, 'meta'));
  await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries }));
  return folder;
};

describe('latest migration version', () => {
  it('is the when of the last journal entry', async () => {
    const folder = await journalWith([{ idx: 0, when: 1700000000000 }, { idx: 1, when: 1700000000001 }]);
    try { expect(latestMigrationVersion(folder)).toBe('1700000000001'); } finally { await rm(folder, { recursive: true }); }
  });

  it('rejects a journal without a usable last entry', async () => {
    for (const entries of [[], [{ idx: 0 }], [{ idx: 0, when: '1700000000000' }], undefined]) {
      const folder = await journalWith(entries);
      try { expect(() => latestMigrationVersion(folder)).toThrow('Migration journal has no latest entry'); } finally { await rm(folder, { recursive: true }); }
    }
  });

  it('readiness requires the newest shipped migration to be applied', async () => {
    const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as { entries: { when: number }[] };
    const shipped = String(journal.entries.at(-1)?.when);
    const ready = async (applied: string) => {
      const pool = { query: async (sql: string) => sql.includes('__drizzle_migrations') && sql.includes('max(created_at)') ? { rows: [{ version: applied }], rowCount: 1 } : { rows: [{ ready: true }], rowCount: 1 } };
      const app = await buildHttpApp({ db: {}, pool, origin: 'http://localhost:3000', trustedProxies: [] } as unknown as HttpDependencies);
      try { return (await app.inject({ url: '/api/v1/health/ready', headers: { host: 'localhost:3000' } })).statusCode; } finally { await app.close(); }
    };
    expect(await ready(shipped)).toBe(200);
    expect(await ready(String(Number(shipped) - 1))).toBe(503);
  });
});
