import { index, int, mysqlEnum, mysqlTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

/**
 * Core user table backing auth flow.
 * Extend this file with additional tables as your product grows.
 * Columns use camelCase to match both database fields and generated types.
 */
export const users = mysqlTable("users", {
  /**
   * Surrogate primary key. Auto-incremented numeric value managed by the database.
   * Use this for relations between tables.
   */
  id: int("id").autoincrement().primaryKey(),
  /** Manus OAuth identifier (openId) returned from the OAuth callback. Unique per user. */
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  /** Current Manus team role, separate from this site's role. */
  teamRole: varchar("teamRole", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

export const twProviders = mysqlTable("tw_providers", {
  id: int("id").autoincrement().primaryKey(),
  slug: varchar("slug", { length: 96 }).notNull().unique(),
  name: varchar("name", { length: 160 }).notNull(),
  category: varchar("category", { length: 48 }).notNull(),
  status: varchar("status", { length: 40 }).notNull().default("UNCERTAIN"),
  websiteUrl: text("websiteUrl"),
  pricingUrl: text("pricingUrl"),
  limitsUrl: text("limitsUrl"),
  termsUrl: text("termsUrl"),
  changelogUrl: text("changelogUrl"),
  tagsJson: text("tagsJson").notNull(),
  freeTierEvidence: text("freeTierEvidence"),
  quotaSummary: text("quotaSummary"),
  resetExpiryNote: text("resetExpiryNote"),
  pivotRiskScore: int("pivotRiskScore").notNull().default(0),
  lastCheckedAt: timestamp("lastCheckedAt"),
  isWatched: int("isWatched").notNull().default(1),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [index("tw_providers_category_idx").on(table.category), index("tw_providers_status_idx").on(table.status)]);

export const twRuns = mysqlTable("tw_runs", {
  id: int("id").autoincrement().primaryKey(),
  runKey: varchar("runKey", { length: 128 }).notNull().unique(),
  mode: varchar("mode", { length: 24 }).notNull(),
  localDate: varchar("localDate", { length: 10 }),
  status: varchar("status", { length: 24 }).notNull().default("running"),
  startedAt: timestamp("startedAt").defaultNow().notNull(),
  finishedAt: timestamp("finishedAt"),
  providersChecked: int("providersChecked").notNull().default(0),
  changesFound: int("changesFound").notNull().default(0),
  candidatesFound: int("candidatesFound").notNull().default(0),
  warningsFound: int("warningsFound").notNull().default(0),
  reportMarkdown: text("reportMarkdown"),
  errorSummary: text("errorSummary"),
}, (table) => [index("tw_runs_started_idx").on(table.startedAt), index("tw_runs_localdate_idx").on(table.localDate)]);

export const twSnapshots = mysqlTable("tw_snapshots", {
  id: int("id").autoincrement().primaryKey(),
  runId: int("runId").notNull().references(() => twRuns.id, { onDelete: "cascade" }),
  providerId: int("providerId").notNull().references(() => twProviders.id, { onDelete: "cascade" }),
  sourceKey: varchar("sourceKey", { length: 48 }).notNull(),
  sourceUrl: text("sourceUrl").notNull(),
  responseStatus: int("responseStatus"),
  contentHash: varchar("contentHash", { length: 64 }),
  retrievedAt: timestamp("retrievedAt").defaultNow().notNull(),
  rawExtract: text("rawExtract"),
  normalizedStatus: varchar("normalizedStatus", { length: 40 }),
  freeTierSummary: text("freeTierSummary"),
  quotaFactsJson: text("quotaFactsJson"),
  resetExpiryNote: text("resetExpiryNote"),
  fetchWarning: text("fetchWarning"),
}, (table) => [
  uniqueIndex("tw_snapshots_run_provider_source_uq").on(table.runId, table.providerId, table.sourceKey),
  index("tw_snapshots_provider_time_idx").on(table.providerId, table.retrievedAt),
]);

export const twChanges = mysqlTable("tw_changes", {
  id: int("id").autoincrement().primaryKey(),
  runId: int("runId").notNull().references(() => twRuns.id, { onDelete: "cascade" }),
  providerId: int("providerId").notNull().references(() => twProviders.id, { onDelete: "cascade" }),
  signalCode: varchar("signalCode", { length: 48 }).notNull(),
  points: int("points").notNull().default(0),
  beforeValue: text("beforeValue"),
  afterValue: text("afterValue"),
  evidenceUrl: text("evidenceUrl"),
  evidenceExcerpt: text("evidenceExcerpt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("tw_changes_run_provider_signal_uq").on(table.runId, table.providerId, table.signalCode),
  index("tw_changes_provider_time_idx").on(table.providerId, table.createdAt),
  index("tw_changes_run_idx").on(table.runId),
]);

export const twCandidates = mysqlTable("tw_candidates", {
  id: int("id").autoincrement().primaryKey(),
  urlHash: varchar("urlHash", { length: 64 }).notNull().unique(),
  name: varchar("name", { length: 240 }).notNull(),
  category: varchar("category", { length: 48 }).notNull().default("unclassified"),
  candidateUrl: text("candidateUrl").notNull(),
  sourceName: varchar("sourceName", { length: 96 }).notNull(),
  sourceUrl: text("sourceUrl").notNull(),
  summary: text("summary"),
  freeTierEvidence: text("freeTierEvidence"),
  reviewStatus: varchar("reviewStatus", { length: 24 }).notNull().default("new"),
  firstSeenAt: timestamp("firstSeenAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => [index("tw_candidates_status_idx").on(table.reviewStatus), index("tw_candidates_firstseen_idx").on(table.firstSeenAt)]);

export const twWarnings = mysqlTable("tw_warnings", {
  id: int("id").autoincrement().primaryKey(),
  runId: int("runId").notNull().references(() => twRuns.id, { onDelete: "cascade" }),
  providerId: int("providerId").references(() => twProviders.id, { onDelete: "set null" }),
  sourceName: varchar("sourceName", { length: 160 }).notNull(),
  sourceUrl: text("sourceUrl"),
  warningCode: varchar("warningCode", { length: 48 }).notNull(),
  detail: text("detail").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => [index("tw_warnings_run_idx").on(table.runId), index("tw_warnings_created_idx").on(table.createdAt)]);

export type TierWatchProvider = typeof twProviders.$inferSelect;
export type TierWatchRun = typeof twRuns.$inferSelect;
export type TierWatchSnapshot = typeof twSnapshots.$inferSelect;
export type TierWatchChange = typeof twChanges.$inferSelect;
export type TierWatchCandidate = typeof twCandidates.$inferSelect;
export type TierWatchWarning = typeof twWarnings.$inferSelect;
