import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import type { AppConfig } from '../../kernel/config/config.js';
import type { Database } from '../../kernel/db/client.js';
import { FreshRssClient } from './infra/freshrss/client.js';
import { startImportWorkers } from './infra/import-runner.js';
import { ImportStore } from './infra/import-store.js';

export async function registerFeedWorker({ db, pool, boss, config, automaticProcessing }: {
  db: Database; pool: pg.Pool; boss: PgBoss; config: NonNullable<AppConfig['fresh']>; automaticProcessing: boolean;
}): Promise<void> {
  const fresh = new FreshRssClient(config);
  const context = await new ImportStore(db).ensureContext(config.baseUrl, config.email);
  await startImportWorkers(pool, db, boss, async id => {
    if (id !== context.id) throw new Error('Unknown import context');
    return fresh;
  }, [context.id], automaticProcessing);
}
