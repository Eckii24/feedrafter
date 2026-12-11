import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema/index.js";

// Explicit pool bounds: a slow query or a waiting worker must not starve every request indefinitely.
// The web process keeps the default; the worker sizes its own pool (see worker.ts).
export function createDatabase(connectionString: string, max = 10) {
  const pool = new pg.Pool({ connectionString, max, connectionTimeoutMillis: 5000 });
  pool.on("error", () => { console.error("Database connection error; the pool reconnects on next use"); });
  return { pool, db: drizzle({ client: pool, schema }), close: () => pool.end() };
}
export type Database = NodePgDatabase<typeof schema>;
export type DatabaseTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];
