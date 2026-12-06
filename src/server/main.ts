import { PgBoss } from 'pg-boss';
import { loadConfig, loadServeConfig } from './config.js';
import { buildApplication } from './composition-root.js';
import { createDatabase } from './adapters/postgres/client.js';
import { migrateDatabase } from './adapters/postgres/migrate.js';
import { provisionImportQueues } from './adapters/postgres/import-runner.js';
import { KARAKEEP_QUEUE } from './adapters/postgres/karakeep-jobs.js';
import { provisionScoreQueue } from './adapters/postgres/score-admission.js';
import { provisionArticleQueues } from './adapters/postgres/article-worker.js';
import { startWorker } from './worker.js';

const commands = ['serve', 'worker', 'migrate'] as const;

/**
 * Stops once on signal or on loss of the worker lock; a second signal is ignored while stopping.
 * Loss of the lock is a failure (exit 1) so the container restart policy starts a fresh worker.
 */
function onStop(close: () => Promise<void>, lost?: Promise<void>) {
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    const timer = setTimeout(() => process.exit(1), 35000);
    timer.unref();
    void close().then(() => clearTimeout(timer)).catch(() => { process.exitCode = 1; });
  };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  // Loss during a normal shutdown (the unlock query can fail then) is not a failure.
  void lost?.then(() => { if (!stopping) process.exitCode = 1; stop(); });
}

async function main() {
  const command = process.argv[2] ?? 'serve';
  if (process.argv.length > 3 || !(commands as readonly string[]).includes(command)) throw new Error('Invalid command');
  if (command === 'migrate') {
    const config = loadServeConfig(process.env);
    const database = createDatabase(config.databaseUrl);
    const boss = new PgBoss({ connectionString: config.databaseUrl });
    boss.on('error', () => { console.error('Job queue error'); });
    try {
      const lock = await database.pool.connect();
      try { await lock.query('select pg_advisory_lock($1, $2)', [18420, 2]); await migrateDatabase(database.pool); await boss.start(); await provisionImportQueues(boss); await boss.createQueue(KARAKEEP_QUEUE); await provisionScoreQueue(boss); await provisionArticleQueues(boss); }
      finally { try { await lock.query('select pg_advisory_unlock($1, $2)', [18420, 2]); } finally { lock.release(); } }
    } finally { await boss.stop().catch(() => {}); await database.close(); }
    return;
  }
  if (command === 'worker') {
    const worker = await startWorker(loadConfig(process.env));
    onStop(() => worker.close(), worker.lost);
    return;
  }
  const config = loadServeConfig(process.env);
  const application = await buildApplication(config);
  try { await application.app.listen({ host: config.host, port: config.port }); }
  catch (error) { await application.close(); throw error; }
  onStop(() => application.close());
}
main().catch(() => { console.error('Application failed'); process.exitCode = 1; });
