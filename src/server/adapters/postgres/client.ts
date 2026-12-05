import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema/index.js";

// Explicit pool bounds: a slow query or a waiting worker must not starve every request indefinitely.
export function createDatabase(connectionString: string) {
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000 });
  pool.on("error", () => { console.error("Database connection error; the pool reconnects on next use"); });
  return { pool, db: drizzle({ client: pool, schema }), close: () => pool.end() };
}
export type Database = NodePgDatabase<typeof schema>;
