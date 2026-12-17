import { PgBoss } from 'pg-boss';
import { existsSync } from 'node:fs';
import { openStoredIntegrations, readStoredIntegrations, workerWithStoredIntegrations } from './kernel/config/integrations.js';
import { loadOrCreateIntegrationKey } from './kernel/config/integration-crypto.js';
import { loadConfig, loadServeConfig } from './kernel/config/config.js';
import { buildApplication } from './serve.js';
import { createDatabase } from './kernel/db/client.js';
import { migrateDatabase } from './kernel/db/migrate.js';
import { provisionQueues } from './queues.js';
import { startWorker } from './worker.js';
import { importActiveKarakeepBookmarks, KarakeepClient } from './modules/reading-list/index.js';
import { prepareBookmarkedArticle } from './modules/enrichment/index.js';
import { backfillVideoDurations } from './modules/content/index.js';
import { createPublicWeb } from './kernel/net/request.js';

const commands = ['serve', 'worker', 'migrate', 'import-karakeep', 'backfill-durations'] as const;

/**
 * Stops once on signal or on loss of the worker lock; a second signal is ignored while stopping.
 * Loss of the lock is a failure (exit 1) so the container restart policy starts a fresh worker.
 */
function onStop(close: () => Promise<void>, lost?: Promise<void>, restart?: Promise<void>) {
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
  // Saved integration access changed: a clean stop; the container restart policy starts the process with it.
  void restart?.then(() => stop());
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
      try { await lock.query('select pg_advisory_lock($1, $2)', [18420, 2]); await migrateDatabase(database.pool); await boss.start(); await provisionQueues(boss); }
      finally { try { await lock.query('select pg_advisory_unlock($1, $2)', [18420, 2]); } finally { lock.release(); } }
    } finally { await boss.stop().catch(() => {}); await database.close(); }
    return;
  }
  if (command === 'import-karakeep') {
    // One-time takeover of the active Karakeep bookmarks; uses the worker's Karakeep configuration.
    const environment = loadConfig(process.env);
    const database = createDatabase(environment.databaseUrl);
    try {
      // Saved access only with the worker's existing key (never created here); else the environment.
      let key;
      try { key = environment.integrationKeyFile && existsSync(environment.integrationKeyFile) ? loadOrCreateIntegrationKey(environment.integrationKeyFile) : undefined; } catch { key = undefined; }
      const config = workerWithStoredIntegrations(environment, openStoredIntegrations(await readStoredIntegrations(database.pool, true), key));
      if (!config.karakeep) throw new Error('Karakeep is not configured');
      const report = await importActiveKarakeepBookmarks(database.db, new KarakeepClient(config.karakeep));
      // Like any new bookmark: ask for the text now; formatting and the summary follow in the worker.
      for (const articleId of report.articleIds) await prepareBookmarkedArticle({ db: database.db }, articleId);
      console.log(`Karakeep takeover: ${report.created} created, ${report.linked} linked to existing articles, ${report.alreadyImported} already taken over, ${report.skipped} skipped`);
    } catch (error) {
      // Own messages only (no response bodies or secrets); anything else stays generic.
      console.error(error instanceof Error && /^(Karakeep|Unexpected Karakeep)/.test(error.message) ? error.message : 'Karakeep takeover failed');
      process.exitCode = 1;
    } finally { await database.close(); }
    return;
  }
  if (command === 'backfill-durations') {
    // One-time: the length of unread videos prepared before it was recorded (YouTube player details only).
    const database = createDatabase(loadServeConfig(process.env).databaseUrl);
    try {
      const report = await backfillVideoDurations(database.db, createPublicWeb(), { pauseMs: 1000 });
      console.log(`Video lengths: ${report.updated} added, ${report.failed} not available`);
    } finally { await database.close(); }
    return;
  }
  if (command === 'worker') {
    const worker = await startWorker(loadConfig(process.env));
    onStop(() => worker.close(), worker.lost, worker.restart);
    return;
  }
  const config = loadServeConfig(process.env);
  const application = await buildApplication(config);
  try { await application.app.listen({ host: config.host, port: config.port }); }
  catch (error) { await application.close(); throw error; }
  onStop(() => application.close(), undefined, application.restart);
}
main().catch(() => { console.error('Application failed'); process.exitCode = 1; });
