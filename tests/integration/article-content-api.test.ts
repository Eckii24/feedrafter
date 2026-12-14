import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';

describe('published article content API', () => {
  it('reads published text and metadata, never transient preparation data', async () => {
    const db = await createUsageDatabase();
    let app: Awaited<ReturnType<typeof buildHttpApp>> | undefined;
    try {
      await migrateDatabase(db.pool);
      const context = (await db.pool.query("insert into import_contexts(instance,account) values ('content-api','account') returning id")).rows[0].id;
      const article = (await db.pool.query("insert into articles(context_id,freshrss_id,imported_at,content_revision) values ($1,'one',now(),1) returning id", [context])).rows[0].id;
      app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [] });
      const get = (id: string) => app!.inject({ url: `/api/v1/articles/${id}/content`, headers: { host: 'localhost:3000' } });
      expect((await get(randomUUID())).statusCode).toBe(404);
      expect((await get(article)).json()).toEqual({ status: 'missing' });
      await db.pool.query("insert into article_contents(article_id,revision,text,quality,limitation,captured_at,source_url) values ($1,1,'published transcript','usable','transcript; heuristic','2026-01-02T03:04:05Z','https://example.com/private?token=secret')", [article]);
      const content = await get(article);
      expect(content.headers['cache-control']).toBe('no-store');
      expect(content.json()).toEqual({ status: 'available', text: 'published transcript', revision: 1, quality: 'usable', limitation: 'transcript; heuristic', capturedAt: '2026-01-02T03:04:05.000Z', formatted: null, formatting: null });
      await db.pool.query('update articles set content_revision=2 where id=$1', [article]);
      expect((await get(article)).json()).toMatchObject({ status: 'outdated', revision: 1 });
      expect((await get('invalid')).statusCode).toBe(400);
    } finally { try { await app?.close(); } finally { await db.dispose(); } }
  }, 30000);
});
