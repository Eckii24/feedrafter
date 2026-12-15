import { and, eq, gte, lte, sql } from "drizzle-orm";
import { validateBudgetPatch, type BudgetPatch } from "../../../../shared/budgets.js";
import { validateBudgetSettings, type BudgetSettings, type UsageBucket } from "../../../../shared/settings.js";
import type { Database } from "../../../kernel/db/client.js";
import { budgetSettings, requestCounters, usageLedger } from "../../../kernel/db/schema/enrichment.js";

export class UsageStore {
  constructor(private readonly db: Database) {}
  listBudgets() { return this.db.select().from(budgetSettings); }
  async saveBudget(settings: BudgetSettings) {
    validateBudgetSettings(settings);
    await this.db.insert(budgetSettings).values(settings).onConflictDoUpdate({ target: budgetSettings.bucket, set: settings });
  }
  /**
   * Changes only the keys present in `patch`, in one statement, so two edits of different fields never overwrite each other.
   * Creates the row (other limits null) if a database predates the seed. Admission reads the row on every request.
   */
  async patchBudget(bucket: UsageBucket, patch: BudgetPatch) {
    validateBudgetPatch(bucket, patch);
    const set: Partial<typeof budgetSettings.$inferInsert> = {};
    if ("dailyRequests" in patch) set.dailyRequests = patch.dailyRequests ?? null;
    if ("concurrency" in patch) set.concurrency = patch.concurrency ?? null;
    const [row] = await this.db.insert(budgetSettings).values({ bucket, dailyRequests: set.dailyRequests ?? null, concurrency: set.concurrency ?? null }).onConflictDoUpdate({ target: budgetSettings.bucket, set }).returning();
    return row!;
  }
  /** Adds `requests` to today's limit of a bucket (on top of an extra already granted today; a stale one is replaced). */
  async addTodayExtra(bucket: UsageBucket, requests: number, dayUtc: string, at: Date) {
    const [row] = await this.db.insert(budgetSettings).values({ bucket, extraRequests: requests, extraDayUtc: dayUtc, extraGrantedAt: at })
      .onConflictDoUpdate({ target: budgetSettings.bucket, set: {
        extraRequests: sql`case when ${budgetSettings.extraDayUtc} = ${dayUtc}::date then least(${budgetSettings.extraRequests} + ${requests}, 100000) else ${requests} end`,
        extraDayUtc: dayUtc, extraGrantedAt: at,
      } }).returning();
    return row!;
  }
  /** Request counters for the inclusive UTC day range (`YYYY-MM-DD`); days without requests have no row. */
  listCounters(fromDayUtc: string, toDayUtc: string) {
    return this.db.select().from(requestCounters).where(and(gte(requestCounters.dayUtc, fromDayUtc), lte(requestCounters.dayUtc, toDayUtc)));
  }
  async getEntry(id: string) {
    const [row] = await this.db.select().from(usageLedger).where(eq(usageLedger.id, id));
    return row ?? null;
  }
  async getCounter(dayUtc: string, bucket: UsageBucket) {
    const [row] = await this.db.select().from(requestCounters).where(and(eq(requestCounters.dayUtc, dayUtc), eq(requestCounters.bucket, bucket)));
    return row ?? null;
  }
}
