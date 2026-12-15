import type pg from 'pg';
import type { Database } from '../../../kernel/db/client.js';
import { SummaryRequests, summaryModelEnabled } from '../../summaries/index.js';
import { OutboxStore } from './outbox-store.js';

/**
 * Worker sweep for marked articles: asks for the summary once the text is there (once per marking), and for the
 * text when nothing asked for it yet. Covers what the marking request missed, e.g. text that arrives later.
 */
export function startOutboxWorker(db: Database, pool: pg.Pool, prepare: (articleId: string) => Promise<void>, intervalMs = 30_000): { close(): Promise<void> } {
  const store = new OutboxStore(pool);
  const summaries = new SummaryRequests(db);
  let running: Promise<void> | undefined;
  const tick = async () => {
    if (!(await summaryModelEnabled(pool))) return;
    const work = await store.needingWork();
    for (const id of work.summarize) await summaries.request(id, { onlyIfNoSummary: true });
    for (const id of work.prepare) await prepare(id);
  };
  const timer = setInterval(() => {
    if (running) return;
    running = tick().catch(() => { console.error('Outbox sweep failed'); }).finally(() => { running = undefined; });
  }, intervalMs);
  timer.unref();
  return { async close() { clearInterval(timer); await running; } };
}
