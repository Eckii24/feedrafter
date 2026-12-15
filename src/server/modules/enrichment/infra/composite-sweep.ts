import type pg from 'pg';
import type { Database } from '../../../kernel/db/client.js';
import { compositeSummaryWanted, recomputeComposite, type CompositeResult } from '../../catalog/index.js';
import type { SummaryRequests } from '../../summaries/index.js';

/**
 * Provisional totals whose missing scores will not come any more (every score task ended, e.g. failed) become final:
 * recomputed, and at the total's threshold an automatic summary is asked for. Runs every minute in the worker.
 */
export async function settleProvisionalTotals(db: Database, pool: pg.Pool, summaries: Pick<SummaryRequests, 'request'> | undefined): Promise<number> {
  const { rows } = await pool.query<{ article_id: string }>(`select s.article_id from article_scores s
      join score_definitions d on d.id = s.score_id and d.kind = 'composite'
    where s.provisional and not exists (select 1 from processing_tasks t where t.article_id = s.article_id and t.action = 'scores'
      and t.state in ('waiting_dependency', 'queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input'))
    limit 200`);
  if (!rows.length) return 0;
  const totals = (await db.execute(recomputeComposite(rows.map(row => row.article_id)))).rows as CompositeResult[];
  for (const articleId of compositeSummaryWanted(totals)) {
    try { await summaries?.request(articleId, { onlyIfNoSummary: true, automatic: true }); }
    catch { console.error('Automatic summary request for a total failed'); }
  }
  return rows.length;
}

export function startCompositeSweep(db: Database, pool: pg.Pool, summaries: Pick<SummaryRequests, 'request'> | undefined, intervalMs = 60_000): { close(): Promise<void> } {
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (running) return;
    running = settleProvisionalTotals(db, pool, summaries).then(() => undefined, () => { console.error('Total sweep failed'); }).finally(() => { running = undefined; });
  }, intervalMs);
  timer.unref();
  return { async close() { clearInterval(timer); await running; } };
}
