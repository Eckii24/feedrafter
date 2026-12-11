import type { PgBoss } from 'pg-boss';
import type { AppConfig } from '../../kernel/config/config.js';
import type { Database } from '../../kernel/db/client.js';
import { recoverKarakeep, startKarakeepWorker } from './infra/karakeep-jobs.js';
import { KarakeepClient } from './infra/karakeep/client.js';

export async function registerReadingListWorker(db: Database, boss: PgBoss, config: NonNullable<AppConfig['karakeep']>): Promise<{ close(): void }> {
  await startKarakeepWorker(db, boss, new KarakeepClient(config));
  const recovery = setInterval(() => { void recoverKarakeep(db, boss).catch(() => { console.error('Karakeep recovery failed'); }); }, 60_000);
  recovery.unref();
  return { close: () => clearInterval(recovery) };
}
