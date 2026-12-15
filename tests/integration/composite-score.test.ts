import { expect, it, vi } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { recomputeComposite } from '../../src/server/modules/catalog/index.js';
import { settleProvisionalTotals } from '../../src/server/modules/enrichment/infra/composite-sweep.js';

it('the total: one fixed definition, weighted mean, recomputed on weight changes, provisional while scores run', async () => {
  const database = await createUsageDatabase();
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    const app = await buildHttpApp({ db, pool, origin: 'http://localhost:3000', trustedProxies: [] });
    const req = (method: 'GET' | 'PATCH' | 'POST' | 'DELETE', url: string, payload: object = {}) => app.inject({ method, url, headers: { host: 'localhost:3000' }, ...(method === 'GET' ? {} : { payload }) });
    try {
      const items = (await req('GET', '/api/v1/scores')).json().items as { id: string; kind: string; name: string; autoSummaryMinScore: number | null; weight: number }[];
      const total = items.find(item => item.kind === 'composite')!;
      expect(items.filter(item => item.kind === 'composite')).toHaveLength(1);
      expect(total).toMatchObject({ name: 'Gesamtwert', autoSummaryMinScore: 80 });
      expect(items[0]!.id).toBe(total.id);
      const definition = { description: 'd', prompt: 'p', active: true, includeTitle: true, includeContent: true, includeCategory: false, includeTagWeights: false, includeSourceWeight: false };
      const relevance = (await req('POST', '/api/v1/scores', { ...definition, name: 'Relevanz' })).json().id as string;
      const hype = (await req('POST', '/api/v1/scores', { ...definition, name: 'Hype', lowerIsBetter: true })).json().id as string;
      const facts = (await req('POST', '/api/v1/scores', { ...definition, name: 'Facts', weight: 0 })).json().id as string;

      const context = (await pool.query("insert into import_contexts (instance, account) values ('total', 'a') returning id")).rows[0].id as string;
      const article = async (name: string) => (await pool.query<{ id: string }>("insert into articles (context_id, freshrss_id, imported_at) values ($1, $2, now()) returning id", [context, name])).rows[0]!.id;
      const a = await article('a'), b = await article('b');
      const score = (articleId: string, scoreId: string, value: number) => pool.query('insert into article_scores (article_id, score_id, value, calculated_at, content_revision, assignment_revision) values ($1, $2, $3, now(), 0, 0)', [articleId, scoreId, value]);
      await score(a, relevance, 80); await score(a, hype, 30); await score(a, facts, 10);
      await score(b, relevance, 60);
      // b's hype score is still running.
      await pool.query("insert into processing_tasks (article_id, action, score_target_id, generation, state, created_at, updated_at) values ($1, 'scores', $2, 1, 'queued', now(), now())", [b, hype]);
      const totals = (await db.execute(recomputeComposite([a, b]))).rows as { articleId: string; value: number; threshold: number }[];
      // Only the final total is reported for the automatic summary: a = (80 + 70) / 2 = 75.
      expect(totals).toEqual([{ articleId: a, value: 75, threshold: 80 }]);
      const stored = async () => (await pool.query('select article_id, value, provisional from article_scores where score_id = $1 order by value', [total.id])).rows;
      expect(await stored()).toEqual([{ article_id: b, value: 60, provisional: true }, { article_id: a, value: 75, provisional: false }]);

      // A weight change recomputes every total right away: a = (2·80 + 70) / 3.
      expect((await req('PATCH', `/api/v1/scores/${relevance}`, { weight: 2 })).json()).toMatchObject({ weight: 2 });
      expect((await stored()).find(row => row.article_id === a)?.value).toBeCloseTo(230 / 3);
      // The total takes no prompt or weight and cannot be deleted; it can be switched off.
      expect((await req('PATCH', `/api/v1/scores/${total.id}`, { prompt: 'x' })).statusCode).toBe(400);
      expect((await req('PATCH', `/api/v1/scores/${total.id}`, { weight: 2 })).statusCode).toBe(400);
      expect((await req('DELETE', `/api/v1/scores/${total.id}`)).json().error.code).toBe('COMPOSITE');
      expect((await req('PATCH', `/api/v1/scores/${total.id}`, { autoSummaryMinScore: 70 })).json()).toMatchObject({ autoSummaryMinScore: 70 });

      // The running score fails: the sweep makes b's total final and asks for a summary when it reaches the threshold.
      await pool.query("update processing_tasks set state = 'failed' where article_id = $1", [b]);
      await pool.query('update article_scores set value = 90 where article_id = $1 and score_id = $2', [b, relevance]);
      const request = vi.fn(async () => ({ kind: 'started' as const, taskId: 'x' }));
      expect(await settleProvisionalTotals(db, pool, { request } as never)).toBe(1);
      expect((await stored()).find(row => row.article_id === b)).toMatchObject({ value: 90, provisional: false });
      expect(request).toHaveBeenCalledWith(b, { onlyIfNoSummary: true, automatic: true });
      expect(await settleProvisionalTotals(db, pool, { request } as never)).toBe(0);

      // Deleting a score recomputes too; an article without any weighted value loses its total.
      await req('DELETE', `/api/v1/scores/${relevance}`);
      expect((await stored()).map(row => row.article_id)).toEqual([a]);
      // The article view lists the total with its kind.
      const view = (await req('GET', `/api/v1/articles/${a}/scores`)).json().items as { kind: string; value: number | null; provisional: boolean }[];
      expect(view.find(item => item.kind === 'composite')).toMatchObject({ value: 70, provisional: false });
    } finally { await app.close(); }
  } finally { await database.dispose(); }
});

