import { sql } from "drizzle-orm";
import { boolean, check, customType, doublePrecision, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { categories, scoreDefinitions } from "./enrichment.js";
import { defaultSummaryPrompt } from "../../../../shared/summaries.js";

const time = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const importContextKinds = ['freshrss', 'manual'] as const;
export type ImportContextKind = typeof importContextKinds[number];

export const importContexts = pgTable("import_contexts", {
  id: uuid().defaultRandom().primaryKey(),
  instance: text().notNull(),
  account: text().notNull(),
  kind: text({ enum: importContextKinds }).notNull().default('freshrss'),
}, (t) => [
  unique().on(t.kind, t.instance, t.account),
  check("context_identity_nonempty", sql`length(${t.instance}) > 0 and length(${t.account}) > 0`),
  check("context_kind", sql`${t.kind} = 'freshrss' or (${t.kind} = 'manual' and ${t.instance} = 'local' and ${t.account} = 'reading-list')`),
]);

export const sources = pgTable("sources", {
  id: uuid().defaultRandom().primaryKey(),
  contextId: uuid("context_id").notNull().references(() => importContexts.id),
  externalFeedId: text("external_feed_id").notNull(),
  title: text(),
  manualOffset: doublePrecision("manual_offset").notNull().default(0),
  permissionOverride: boolean("permission_override"),
  /** Category used by the category step instead of the classifier; null lets the classifier decide. */
  defaultCategoryId: uuid("default_category_id").references(() => categories.id),
  /** FreshRSS favicon hash (`f.php?h=`), validated on write; null when FreshRSS advertises none. */
  iconKey: text("icon_key"),
}, (t) => [
  check("source_icon_key_format", sql`${t.iconKey} is null or ${t.iconKey} ~ '^[0-9A-Fa-f]{6,64}$'`),
  check("source_offset_finite", sql`${t.manualOffset} > '-Infinity'::float8 and ${t.manualOffset} < 'Infinity'::float8`),
  unique().on(t.contextId, t.externalFeedId),
  unique().on(t.contextId, t.id),
  check("source_external_id_nonempty", sql`length(${t.externalFeedId}) > 0`),
]);

/** Server-side favicon cache. A row for another `iconKey` than the source's is stale. */
export const sourceIcons = pgTable("source_icons", {
  sourceId: uuid("source_id").primaryKey().references(() => sources.id, { onDelete: "cascade" }),
  iconKey: text("icon_key").notNull(),
  contentType: text("content_type"),
  bytes: bytea(),
  failed: boolean().notNull(),
  fetchedAt: time("fetched_at").notNull(),
}, (t) => [
  check("source_icon_outcome", sql`(${t.failed} = (${t.bytes} is null)) and ((${t.bytes} is null) = (${t.contentType} is null))`),
  check("source_icon_size", sql`${t.bytes} is null or octet_length(${t.bytes}) <= 262144`),
]);

export const articles = pgTable("articles", {
  id: uuid().defaultRandom().primaryKey(),
  contextId: uuid("context_id").notNull().references(() => importContexts.id),
  freshrssId: text("freshrss_id").notNull(),
  sourceId: uuid("source_id"),
  categoryId: uuid("category_id").notNull().default("00000000-0000-4000-8000-000000000001").references(() => categories.id),
  title: text(),
  url: text(),
  author: text(),
  publishedAt: time("published_at"),
  importedAt: time("imported_at").notNull(),
  kind: text().notNull().default("article"),
  isRead: boolean("is_read").notNull().default(false),
  /** Local only; never written to FreshRSS. */
  isFavorite: boolean("is_favorite").notNull().default(false),
  /** Implicit feedback (state, not a log): when the article was last marked read, opened in the reader,
   *  had its summary or raw text expanded, and became a favourite. `read_at` is null for articles read before it existed. */
  readAt: time("read_at"),
  openedAt: time("opened_at"),
  summaryOpenedAt: time("summary_opened_at"),
  contentOpenedAt: time("content_opened_at"),
  favoritedAt: time("favorited_at"),
  /** Outbox ("Weitergeben"): marked for an external system, then done once it acknowledged; can be marked again. */
  outboxState: text("outbox_state").notNull().default("none"),
  outboxMarkedAt: time("outbox_marked_at"),
  assignmentRevision: integer("assignment_revision").notNull().default(0),
  contentRevision: integer("content_revision").notNull().default(0),
}, (t) => [
  unique().on(t.contextId, t.freshrssId),
  unique().on(t.contextId, t.id),
  foreignKey({ columns: [t.contextId, t.sourceId], foreignColumns: [sources.contextId, sources.id] }),
  check("article_external_id_nonempty", sql`length(${t.freshrssId}) > 0`),
  check("article_kind", sql`${t.kind} in ('article', 'video')`),
  check("article_outbox_state", sql`${t.outboxState} in ('none', 'marked', 'done') and ((${t.outboxState} = 'none') = (${t.outboxMarkedAt} is null))`),
  index("articles_outbox_idx").on(t.outboxMarkedAt, t.id).where(sql`${t.outboxState} = 'marked'`),
  check("article_favorited_at", sql`${t.isFavorite} = (${t.favoritedAt} is not null)`),
  check("article_read_at", sql`${t.readAt} is null or ${t.isRead}`),
  check("article_revisions", sql`${t.assignmentRevision} >= 0 and ${t.contentRevision} >= 0`),
  index("articles_reader_date_idx").on(t.isRead, sql`coalesce(${t.publishedAt}, ${t.importedAt}) desc`, t.id),
  index("articles_favorite_idx").on(sql`coalesce(${t.publishedAt}, ${t.importedAt}) desc`, t.id).where(sql`${t.isFavorite}`),
  index("articles_source_idx").on(t.sourceId),
  index("articles_category_idx").on(t.categoryId),
]);

export const acknowledgements = pgTable("freshrss_acknowledgements", {
  id: uuid().defaultRandom().primaryKey(),
  contextId: uuid("context_id").notNull(),
  articleId: uuid("article_id").notNull(),
  status: text().notNull().default("pending"),
  eligible: boolean().notNull().default(false),
  attempts: integer().notNull().default(0),
  lastAttemptAt: time("last_attempt_at"),
  confirmedAt: time("confirmed_at"),
  diagnostic: text(),
}, (t) => [
  foreignKey({ columns: [t.contextId, t.articleId], foreignColumns: [articles.contextId, articles.id] }),
  unique().on(t.contextId, t.articleId),
  check("ack_status", sql`${t.status} in ('pending', 'confirmed')`),
  check("ack_attempts", sql`${t.attempts} >= 0`),
  check("ack_confirmation", sql`(${t.status} = 'confirmed') = (${t.confirmedAt} is not null)`),
  index("ack_pending_idx").on(t.contextId, t.eligible).where(sql`${t.status} = 'pending'`),
]);

export const appSettings = pgTable("app_settings", {
  id: integer().primaryKey().default(1),
  importEnabled: boolean("import_enabled").notNull().default(true),
  importIntervalSeconds: integer("import_interval_seconds").notNull().default(14400),
  nextImportAt: time("next_import_at"),
  /** Also save each new bookmark in Karakeep (one-way, create only); needs the worker's Karakeep configuration. */
  karakeepMirror: boolean("karakeep_mirror").notNull().default(false),
  /** Mark durably imported entries read in FreshRSS. Off by default: the worker then never sends a FreshRSS mutation. */
  freshrssMarkRead: boolean("freshrss_mark_read").notNull().default(false),
  preferenceHalfLifeDays: doublePrecision("preference_half_life_days").notNull().default(90),
  /** Strengths of explicit votes and implicit signals; defaults mirror DEFAULT_SIGNAL_WEIGHTS in src/shared/preferences.ts. */
  signalWeightTarget: doublePrecision("signal_weight_target").notNull().default(5),
  signalWeightArticle: doublePrecision("signal_weight_article").notNull().default(3),
  signalWeightSummaryOpened: doublePrecision("signal_weight_summary_opened").notNull().default(0.5),
  signalWeightContentOpened: doublePrecision("signal_weight_content_opened").notNull().default(0.5),
  signalWeightFavorite: doublePrecision("signal_weight_favorite").notNull().default(1),
  signalWeightBookmark: doublePrecision("signal_weight_bookmark").notNull().default(1.5),
  signalWeightOutbox: doublePrecision("signal_weight_outbox").notNull().default(1.5),
  signalWeightSkip: doublePrecision("signal_weight_skip").notNull().default(-1),
  summaryPrompt: text("summary_prompt").notNull().default(defaultSummaryPrompt),
  /** Formatting of bookmarked articles: editable instructions (null: the built-in ones) and faithfulness thresholds. */
  formattingPrompt: text("formatting_prompt"),
  formatKept: doublePrecision("format_kept").notNull().default(0.9),
  formatKeptTranscript: doublePrecision("format_kept_transcript").notNull().default(0.8),
  formatAdded: doublePrecision("format_added").notNull().default(0.08),
  /** Reader defaults applied on app load. `default_score_id` is set exactly when the sort is `score`. */
  defaultReadFilter: text("default_read_filter").notNull().default("unread"),
  defaultSort: text("default_sort").notNull().default("date"),
  defaultScoreId: uuid("default_score_id").references(() => scoreDefinitions.id),
  defaultDirection: text("default_direction").notNull().default("desc"),
  /** Automatic tag policy. Defaults mirror src/shared/tag-policy.ts; the cleanup target must stay below the limit. */
  tagCatalogLimit: integer("tag_catalog_limit").notNull().default(100),
  tagNewPerArticle: integer("tag_new_per_article").notNull().default(3),
  tagCleanupTarget: integer("tag_cleanup_target").notNull().default(80),
  /** Lower bounds of the score colour levels 2–5 (level 1 starts at 0); see src/shared/grouping.ts. */
  scoreColorThresholds: doublePrecision("score_color_thresholds").array().notNull().default(sql`'{20,40,60,80}'::float8[]`),
  /** One `#rrggbb` colour per score level 0–4; defaults mirror src/shared/grouping.ts. */
  /** Default reader row layout (src/shared/list-layout.ts); null is the built-in one. */
  listLayout: jsonb("list_layout"),
  scoreColors: text("score_colors").array().notNull().default(sql`'{#fb2c36,#ff8904,#ffba00,#7ccf00,#00bc7d}'::text[]`),
}, (t) => [
  check("settings_score_colors", sql`cardinality(${t.scoreColors}) = 5 and array_to_string(${t.scoreColors}, ',') ~ '^#[0-9a-f]{6}(,#[0-9a-f]{6}){4}$'`),
  check("settings_score_color_thresholds", sql`cardinality(${t.scoreColorThresholds}) = 4 and ${t.scoreColorThresholds}[1] > 0 and ${t.scoreColorThresholds}[1] < ${t.scoreColorThresholds}[2] and ${t.scoreColorThresholds}[2] < ${t.scoreColorThresholds}[3] and ${t.scoreColorThresholds}[3] < ${t.scoreColorThresholds}[4] and ${t.scoreColorThresholds}[4] <= 100`),
  check("settings_default_read_filter", sql`${t.defaultReadFilter} in ('unread', 'all', 'read', 'favorites')`),
  check("settings_default_sort", sql`${t.defaultSort} in ('date', 'title', 'score') and (${t.defaultSort} = 'score') = (${t.defaultScoreId} is not null)`),
  check("settings_default_direction", sql`${t.defaultDirection} in ('asc', 'desc')`),
  check("settings_formatting", sql`(${t.formattingPrompt} is null or (length(trim(${t.formattingPrompt})) > 0 and length(${t.formattingPrompt}) <= 8000)) and ${t.formatKept} between 0.5 and 1 and ${t.formatKeptTranscript} between 0.5 and 1 and ${t.formatAdded} between 0 and 0.5`),
  check("settings_summary_prompt", sql`length(trim(${t.summaryPrompt})) > 0 and length(${t.summaryPrompt}) <= 8000`),
  check("settings_preference_half_life", sql`${t.preferenceHalfLifeDays} > 0 and ${t.preferenceHalfLifeDays} < 'Infinity'::float8`),
  check("settings_signal_weights", sql`${t.signalWeightTarget} > 0 and ${t.signalWeightTarget} < 'Infinity'::float8 and ${t.signalWeightArticle} > 0 and ${t.signalWeightArticle} < 'Infinity'::float8 and ${t.signalWeightSummaryOpened} >= 0 and ${t.signalWeightSummaryOpened} < 'Infinity'::float8 and ${t.signalWeightContentOpened} >= 0 and ${t.signalWeightContentOpened} < 'Infinity'::float8 and ${t.signalWeightFavorite} >= 0 and ${t.signalWeightFavorite} < 'Infinity'::float8 and ${t.signalWeightBookmark} >= 0 and ${t.signalWeightBookmark} < 'Infinity'::float8 and ${t.signalWeightOutbox} >= 0 and ${t.signalWeightOutbox} < 'Infinity'::float8 and ${t.signalWeightSkip} <= 0 and ${t.signalWeightSkip} > '-Infinity'::float8`),
  check("settings_tag_catalog_limit", sql`${t.tagCatalogLimit} between 10 and 1000`),
  check("settings_tag_new_per_article", sql`${t.tagNewPerArticle} between 0 and 10`),
  check("settings_tag_cleanup_target", sql`${t.tagCleanupTarget} >= 1 and ${t.tagCleanupTarget} < ${t.tagCatalogLimit}`),
  check("settings_list_layout", sql`${t.listLayout} is null or jsonb_typeof(${t.listLayout}) = 'object'`),
  check("settings_singleton", sql`${t.id} = 1`),
  check("settings_interval", sql`${t.importIntervalSeconds} > 0`),
]);

/** Audit trail for kind corrections so a data migration can be reverted exactly. */
export const articleKindCorrections = pgTable("article_kind_corrections", {
  articleId: uuid("article_id").primaryKey().references(() => articles.id, { onDelete: "cascade" }),
  previousKind: text("previous_kind").notNull(),
  correctedKind: text("corrected_kind").notNull(),
  correctedAt: time("corrected_at").notNull(),
}, (t) => [check("article_kind_correction_values", sql`${t.previousKind} in ('article', 'video') and ${t.correctedKind} in ('article', 'video') and ${t.previousKind} <> ${t.correctedKind}`)]);

/** One page-metadata lookup per manually added article (title, site and favicon); `outcome` is `done` or the failure. */
export const manualPageMetadata = pgTable("manual_page_metadata", {
  articleId: uuid("article_id").primaryKey().references(() => articles.id, { onDelete: "cascade" }),
  checkedAt: time("checked_at").notNull(),
  outcome: text().notNull(),
}, (t) => [check("manual_page_metadata_outcome", sql`length(${t.outcome}) between 1 and 100`)]);

/**
 * Integration access saved in the settings (singleton). Per integration `*_enabled` null leaves it to the environment,
 * false turns it off, true uses the saved endpoint and secret. Secrets are sealed to `public_key` (the worker's X25519
 * key, its private half only in the worker's data volume): the web process seals, only the worker can open.
 * `revision` changes on every save, and both processes restart to pick it up.
 */
export const integrationSettings = pgTable("integration_settings", {
  id: integer().primaryKey().default(1),
  freshrssEnabled: boolean("freshrss_enabled"),
  freshrssBaseUrl: text("freshrss_base_url"),
  freshrssEmail: text("freshrss_email"),
  freshrssPassword: text("freshrss_password"),
  karakeepEnabled: boolean("karakeep_enabled"),
  karakeepBaseUrl: text("karakeep_base_url"),
  karakeepToken: text("karakeep_token"),
  publicKey: text("public_key"),
  revision: integer().notNull().default(0),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (t) => [
  check("integration_singleton", sql`${t.id} = 1`),
  check("integration_freshrss_complete", sql`${t.freshrssEnabled} is not true or (${t.freshrssBaseUrl} is not null and ${t.freshrssEmail} is not null and ${t.freshrssPassword} is not null)`),
  check("integration_karakeep_complete", sql`${t.karakeepEnabled} is not true or (${t.karakeepBaseUrl} is not null and ${t.karakeepToken} is not null)`),
  check("integration_sizes", sql`coalesce(length(${t.freshrssBaseUrl}), 0) <= 2000 and coalesce(length(${t.freshrssEmail}), 0) <= 320 and coalesce(length(${t.freshrssPassword}), 0) <= 2000 and coalesce(length(${t.karakeepBaseUrl}), 0) <= 2000 and coalesce(length(${t.karakeepToken}), 0) <= 6000 and coalesce(length(${t.publicKey}), 0) <= 1000`),
  check("integration_sealed", sql`(${t.freshrssPassword} is null or ${t.freshrssPassword} like 'v1.%') and (${t.karakeepToken} is null or ${t.karakeepToken} like 'v1.%')`),
]);
