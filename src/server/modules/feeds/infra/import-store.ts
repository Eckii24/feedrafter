import { and, eq, sql } from "drizzle-orm";
import { articleKindForUrl } from "../../content/index.js";
import type { FeedEntry, FeedSubscription } from "../application/feed-source.js";
import type { Database } from "../../../kernel/db/client.js";
import { acknowledgements, appSettings, articleFeedContents, articles, importContexts, sources } from "../../../kernel/db/schema/index.js";

export type ImportTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type ImportedArticleIdentity = { id: string; inserted: boolean };

export class ImportStore {
  constructor(private readonly db: Database) {}

  async ensureContext(instance: string, account: string) {
    const [row] = await this.db.insert(importContexts).values({ instance, account })
      .onConflictDoUpdate({ target: [importContexts.kind, importContexts.instance, importContexts.account], set: { instance } }).returning();
    return row!;
  }

  // A page commits article identities and acknowledgement intents atomically.
  async importPage(contextId: string, entries: readonly FeedEntry[], importedAt: Date) {
    return this.db.transaction((tx) => this.importPageInTransaction(tx, contextId, entries, importedAt));
  }

  async importPageInTransaction(tx: ImportTransaction, contextId: string, entries: readonly FeedEntry[], importedAt: Date) {
    return (await this.importPageWithIdentitiesInTransaction(tx, contextId, entries, importedAt)).map(article => article.id);
  }

  async importPageWithIdentities(contextId: string, entries: readonly FeedEntry[], importedAt: Date): Promise<ImportedArticleIdentity[]> {
    return this.db.transaction((tx) => this.importPageWithIdentitiesInTransaction(tx, contextId, entries, importedAt));
  }

  // `inserted` describes this occurrence, and is durable only if the transaction commits.
  async importPageWithIdentitiesInTransaction(tx: ImportTransaction, contextId: string, entries: readonly FeedEntry[], importedAt: Date): Promise<ImportedArticleIdentity[]> {
    // Merge takes this row exclusively before locking tags or articles.
    const epoch = await tx.execute(sql`select revision from catalog_epoch where id = 1 for share`);
    if (!epoch.rowCount) throw new Error("Missing catalog epoch");
    const [context] = await tx.select({ kind: importContexts.kind }).from(importContexts).where(eq(importContexts.id, contextId));
    if (context?.kind !== 'freshrss') throw new Error('FreshRSS import context not found');
    const identities: ImportedArticleIdentity[] = [];
    for (const entry of entries) {
      let sourceId: string | null = null;
      if (entry.feedId !== null) {
        const [source] = await tx.insert(sources).values({ contextId, externalFeedId: entry.feedId, title: entry.feedTitle })
          .onConflictDoUpdate({ target: [sources.contextId, sources.externalFeedId], set: { title: entry.feedTitle } }).returning();
        sourceId = source!.id;
      }
      // PostgreSQL 18 exposes the old row for a conflict update, and NULL for an insert.
      const [article] = await tx.insert(articles).values({
        contextId, freshrssId: entry.id, sourceId, title: entry.title, url: entry.url,
        author: entry.author, publishedAt: entry.publishedAt, importedAt, kind: articleKindForUrl(entry.url),
      }).onConflictDoUpdate({
        target: [articles.contextId, articles.freshrssId],
        set: { sourceId, title: entry.title, url: entry.url, author: entry.author, publishedAt: entry.publishedAt, kind: articleKindForUrl(entry.url) },
      }).returning({ id: articles.id, inserted: sql<boolean>`old.id is null` });
      identities.push(article!);
      // A later import without a body keeps the earlier evidence.
      if (entry.feedText) {
        await tx.insert(articleFeedContents).values({ articleId: article!.id, text: entry.feedText, updatedAt: importedAt })
          .onConflictDoUpdate({ target: articleFeedContents.articleId, set: { text: entry.feedText, updatedAt: importedAt },
            setWhere: sql`${articleFeedContents.text} is distinct from excluded.text` });
      }
      // An entry observed unread again needs a new confirmation; existing pending
      // intents keep their eligibility and diagnostics until reconciliation.
      await tx.insert(acknowledgements).values({ contextId, articleId: article!.id })
        .onConflictDoUpdate({
          target: [acknowledgements.contextId, acknowledgements.articleId],
          set: { status: "pending", eligible: false, confirmedAt: null },
          setWhere: eq(acknowledgements.status, "confirmed"),
        });
    }
    return identities;
  }

  /** Feed title and icon key for sources that already exist; never creates a source. Returns the changed row count. */
  async applySubscriptions(contextId: string, subscriptions: readonly FeedSubscription[]): Promise<number> {
    if (!subscriptions.length) return 0;
    const result = await this.db.execute(sql`update sources s set title = coalesce(v.title, s.title), icon_key = v."iconKey"
      from jsonb_to_recordset(${JSON.stringify(subscriptions)}::jsonb) as v("feedId" text, title text, "iconKey" text)
      where s.context_id = ${contextId}::uuid and exists (select 1 from import_contexts i where i.id = s.context_id and i.kind = 'freshrss')
      and s.external_feed_id = v."feedId"
      and (s.icon_key is distinct from v."iconKey" or s.title is distinct from coalesce(v.title, s.title))`);
    return result.rowCount ?? 0;
  }

  async pendingAcknowledgements(contextId: string) {
    return this.db.select({ acknowledgement: acknowledgements, freshrssId: articles.freshrssId })
      .from(acknowledgements).innerJoin(articles, eq(acknowledgements.articleId, articles.id))
      .innerJoin(importContexts, eq(importContexts.id, acknowledgements.contextId))
      .where(and(eq(importContexts.kind, 'freshrss'), eq(acknowledgements.contextId, contextId), eq(acknowledgements.status, "pending"), eq(acknowledgements.eligible, true)));
  }

  // Call only after the complete scan has committed; never during pagination.
  async makePendingEligible(contextId: string) {
    return this.db.update(acknowledgements).set({ eligible: true })
      .where(and(eq(acknowledgements.contextId, contextId), eq(acknowledgements.status, "pending"))).returning();
  }

  async recordAttempt(id: string, at: Date, diagnostic: string | null) {
    return this.db.update(acknowledgements).set({ attempts: sql`${acknowledgements.attempts} + 1`, lastAttemptAt: at, diagnostic })
      .where(and(eq(acknowledgements.id, id), eq(acknowledgements.status, "pending"), eq(acknowledgements.eligible, true))).returning();
  }

  async confirm(id: string, at: Date) {
    return this.db.update(acknowledgements).set({ status: "confirmed", confirmedAt: at, diagnostic: null })
      .where(and(eq(acknowledgements.id, id), eq(acknowledgements.status, "pending"), eq(acknowledgements.eligible, true))).returning();
  }

  async getSettings() {
    const [row] = await this.db.select().from(appSettings).where(eq(appSettings.id, 1));
    return row ?? { id: 1, importEnabled: true, importIntervalSeconds: 14400, nextImportAt: null, preferenceHalfLifeDays: 90, freshrssMarkRead: false };
  }

  /** Only a changed switch or interval restarts the schedule; the FreshRSS read-marking switch leaves it alone. */
  async patchSettings(patch: { importEnabled?: boolean; importIntervalSeconds?: number; freshrssMarkRead?: boolean }, now: Date) {
    return this.db.transaction(async tx => {
      await tx.insert(appSettings).values({ id: 1 }).onConflictDoNothing();
      const [old] = await tx.select().from(appSettings).where(eq(appSettings.id, 1)).for('update');
      const interval = patch.importIntervalSeconds ?? old!.importIntervalSeconds;
      const schedule = patch.importEnabled !== undefined || patch.importIntervalSeconds !== undefined;
      const [row] = await tx.update(appSettings).set({ importEnabled: patch.importEnabled ?? old!.importEnabled, importIntervalSeconds: interval,
        freshrssMarkRead: patch.freshrssMarkRead ?? old!.freshrssMarkRead, nextImportAt: schedule ? new Date(now.getTime() + interval * 1000) : old!.nextImportAt }).where(eq(appSettings.id, 1)).returning();
      return row!;
    });
  }

  async saveSettings(settings: { importEnabled: boolean; importIntervalSeconds: number; nextImportAt: Date | null }) {
    if (typeof settings.importEnabled !== "boolean" || !Number.isSafeInteger(settings.importIntervalSeconds) ||
        settings.importIntervalSeconds <= 0 || settings.importIntervalSeconds > 2147483647 ||
        (settings.nextImportAt !== null && (!(settings.nextImportAt instanceof Date) || !Number.isFinite(settings.nextImportAt.getTime())))) {
      throw new TypeError("Invalid import settings");
    }
    const [row] = await this.db.insert(appSettings).values({ id: 1, ...settings })
      .onConflictDoUpdate({ target: appSettings.id, set: settings }).returning();
    return row!;
  }
}
