import { expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { defaultListLayout } from '../../src/shared/list-layout.js';

it('stores a layered default row layout and a layered layout per view; inconsistent layouts are refused', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    const app = await buildHttpApp({ db, pool, origin: 'http://localhost:3000', trustedProxies: [] });
    const req = (method: 'GET' | 'PUT' | 'POST' | 'PATCH', url: string, payload?: object) => app.inject({ method, url, headers: { host: 'localhost:3000' }, ...(payload ? { payload } : {}) });
    try {
      expect((await req('GET', '/api/v1/settings/list-layout')).json()).toEqual({ layout: defaultListLayout, custom: false });
      const score = `score:${(await pool.query<{ id: string }>("select id from score_definitions where kind = 'composite'")).rows[0]!.id}`;
      const compact = { desktop: { line1: ['title', 'scores', score], line2: [], right: ['bookmark'], menu: ['favorite', 'outbox', '|', 'summarize'] }, mobile: {} };
      expect((await req('PUT', '/api/v1/settings/list-layout', { layout: compact })).json()).toEqual({ layout: compact, custom: true });
      expect((await req('GET', '/api/v1/settings/list-layout')).json()).toEqual({ layout: compact, custom: true });
      const broken = [
        { ...compact, desktop: { ...compact.desktop, lines: [[], [], []] } },
        { ...compact, desktop: { ...compact.desktop, line2: ['title'] } },
        { ...compact, desktop: { ...compact.desktop, right: ['bookmark', 'favorite'] } },
        { ...compact, desktop: { ...compact.desktop, menu: ['|', 'summarize'] } },
        { ...compact, desktop: { ...compact.desktop, menu: ['nope'] } },
        { mobile: compact.mobile },
      ];
      for (const layout of broken) expect((await req('PUT', '/api/v1/settings/list-layout', { layout })).statusCode).toBe(400);
      expect((await req('PUT', '/api/v1/settings/list-layout', { layout: null })).json()).toEqual({ layout: defaultListLayout, custom: false });

      const views = (await req('GET', '/api/v1/reader-views')).json().items as { id: string; layout: unknown; filters: object }[];
      expect(views.every(view => view.layout === null)).toBe(true);
      const own = (await req('PATCH', `/api/v1/reader-views/${views[0]!.id}`, { layout: compact })).json();
      expect(own.layout).toEqual(compact);
      expect((await req('PATCH', `/api/v1/reader-views/${views[0]!.id}`, { name: 'Umbenannt' })).json()).toMatchObject({ name: 'Umbenannt', layout: compact });
      expect((await req('PATCH', `/api/v1/reader-views/${views[0]!.id}`, { layout: broken[0] })).statusCode).toBe(400);
      expect((await req('PATCH', `/api/v1/reader-views/${views[0]!.id}`, { layout: null })).json()).toMatchObject({ layout: null });
      // A view layout that sets no group inherits everything.
      expect((await req('PATCH', `/api/v1/reader-views/${views[0]!.id}`, { layout: { desktop: {}, mobile: {} } })).json()).toMatchObject({ layout: null });
      const created = await req('POST', '/api/v1/reader-views', { name: 'Kompakt', filters: views[1]!.filters, layout: compact });
      expect(created.statusCode).toBe(201);
      expect(created.json().layout).toEqual(compact);
    } finally { await app.close(); }
  } finally { await database.dispose(); }
}, 60000);
