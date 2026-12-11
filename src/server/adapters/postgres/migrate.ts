import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type pg from "pg";

/** `when` of the newest journal entry, as text: drizzle records it as `created_at` of the migration it applied last. */
export function latestMigrationVersion(migrationsFolder = "./drizzle"): string {
  const journal = JSON.parse(readFileSync(join(migrationsFolder, "meta/_journal.json"), "utf8")) as { entries?: { when?: unknown }[] };
  const when = Array.isArray(journal.entries) ? journal.entries.at(-1)?.when : undefined;
  if (typeof when !== "number" || !Number.isSafeInteger(when)) throw new Error("Migration journal has no latest entry");
  return String(when);
}

// Explicit administrative operation; application connections never migrate on startup.
export async function migrateDatabase(pool: pg.Pool, migrationsFolder = "./drizzle"): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock($1, $2)", [18420, 1]);
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    try { await client.query("select pg_advisory_unlock($1, $2)", [18420, 1]); }
    finally { client.release(); }
  }
}
