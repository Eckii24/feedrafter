import type pg from 'pg';
import { WORKER_NAME } from '../../../kernel/queue/worker-heartbeat.js';

/** Required tables exist, the newest applied migration is `migrationVersion` and the catalog epoch row is seeded. */
export async function databaseReady(pool: pg.Pool, migrationVersion: string): Promise<boolean> {
  const tables = await pool.query<{ ready: boolean }>("select to_regclass('public.articles') is not null and to_regclass('public.processing_runs') is not null and to_regclass('public.app_settings') is not null and to_regclass('drizzle.__drizzle_migrations') is not null as ready");
  if (!tables.rows[0]?.ready) return false;
  const version = await pool.query<{ version: string | null }>('select max(created_at)::text as version from drizzle.__drizzle_migrations');
  if (version.rows[0]?.version !== migrationVersion) return false;
  return !!(await pool.query('select 1 from catalog_epoch where id = 1')).rowCount;
}

/** The processing state the worker last reported, or undefined before its first heartbeat. */
export async function workerProcessing(pool: pg.Pool): Promise<string | undefined> {
  return (await pool.query<{ processing: string }>('select processing from worker_heartbeats where worker=$1', [WORKER_NAME])).rows[0]?.processing;
}
