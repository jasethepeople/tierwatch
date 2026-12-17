import { and, desc, eq, like, or } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { adminProcedure, publicProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { twCandidates, twChanges, twProviders, twRuns, twSnapshots, twWarnings } from "../drizzle/schema";
import { runTierWatchScan, normalizeCandidateUrl } from "./tierwatch/scan";
import { seedTierWatchProviders } from "./tierwatch/seed";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

function dbOrThrow() {
  return getDb().then((db) => {
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "TierWatch database is unavailable" });
    return db;
  });
}

function validatePublicSource(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null || value.trim() === "") return value === undefined ? undefined : null;
  const normalized = normalizeCandidateUrl(value);
  if (!normalized) throw new TRPCError({ code: "BAD_REQUEST", message: "Source URLs must use HTTP or HTTPS" });
  const host = new URL(normalized).hostname.toLowerCase();
  if (!host.includes(".") || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Local or private network source URLs are not allowed" });
  }
  return normalized;
}

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),
  tierwatch: router({
    overview: adminProcedure.query(async () => {
      await seedTierWatchProviders();
      const db = await dbOrThrow();
      const providers = await db.select().from(twProviders).where(eq(twProviders.isWatched, 1));
      const runs = await db.select().from(twRuns).orderBy(desc(twRuns.startedAt)).limit(5);
      const candidates = await db.select().from(twCandidates).where(eq(twCandidates.reviewStatus, "new"));
      const changes = await db.select().from(twChanges).orderBy(desc(twChanges.createdAt)).limit(100);
      return {
        providerCount: providers.length,
        alertCount: providers.filter((provider) => provider.status === "ZO_PIVOT_ALERT").length,
        candidateCount: candidates.length,
        recentChangeCount: changes.length,
        lastRun: runs[0] ?? null,
        recentRuns: runs,
      };
    }),
    providers: adminProcedure.input(z.object({ category: z.string().optional(), status: z.string().optional(), search: z.string().optional() }).optional()).query(async ({ input }) => {
      await seedTierWatchProviders();
      const db = await dbOrThrow();
      const filters = [eq(twProviders.isWatched, 1)];
      if (input?.category && input.category !== "all") filters.push(eq(twProviders.category, input.category));
      if (input?.status && input.status !== "all") filters.push(eq(twProviders.status, input.status));
      if (input?.search?.trim()) {
        const term = `%${input.search.trim().slice(0, 100)}%`;
        filters.push(or(like(twProviders.name, term), like(twProviders.category, term), like(twProviders.freeTierEvidence, term))!);
      }
      const rows = await db.select().from(twProviders).where(and(...filters)).orderBy(desc(twProviders.pivotRiskScore), twProviders.name).limit(250);
      return rows.map((provider) => ({ ...provider, tags: parseJson<string[]>(provider.tagsJson, []) }));
    }),
    providerDetail: adminProcedure.input(z.object({ providerId: z.number().int().positive() })).query(async ({ input }) => {
      const db = await dbOrThrow();
      const [provider] = await db.select().from(twProviders).where(eq(twProviders.id, input.providerId)).limit(1);
      if (!provider) throw new TRPCError({ code: "NOT_FOUND", message: "Provider not found" });
      const [snapshots, changes, warnings] = await Promise.all([
        db.select().from(twSnapshots).where(eq(twSnapshots.providerId, provider.id)).orderBy(desc(twSnapshots.retrievedAt)).limit(32),
        db.select().from(twChanges).where(eq(twChanges.providerId, provider.id)).orderBy(desc(twChanges.createdAt)).limit(40),
        db.select().from(twWarnings).where(eq(twWarnings.providerId, provider.id)).orderBy(desc(twWarnings.createdAt)).limit(20),
      ]);
      return { provider: { ...provider, tags: parseJson<string[]>(provider.tagsJson, []), quotaFacts: parseJson<unknown[]>(provider.quotaSummary, []) }, snapshots, changes, warnings };
    }),
    candidates: adminProcedure.input(z.object({ status: z.string().optional() }).optional()).query(async ({ input }) => {
      const db = await dbOrThrow();
      const status = input?.status ?? "new";
      const rows = await db.select().from(twCandidates).where(status === "all" ? undefined : eq(twCandidates.reviewStatus, status)).orderBy(desc(twCandidates.firstSeenAt)).limit(100);
      return rows;
    }),
    runs: adminProcedure.query(async () => {
      const db = await dbOrThrow();
      return db.select().from(twRuns).orderBy(desc(twRuns.startedAt)).limit(100);
    }),
    report: adminProcedure.query(async () => {
      const db = await dbOrThrow();
      const [run] = await db.select().from(twRuns).orderBy(desc(twRuns.startedAt)).limit(1);
      return { run: run ?? null, markdown: run?.reportMarkdown ?? "# TierWatch\n\nNo monitoring run has completed yet." };
    }),
    runNow: adminProcedure.mutation(async () => {
      const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      return runTierWatchScan({ mode: "manual", localDate, runKey: `manual:${Date.now()}` });
    }),
    approveCandidate: adminProcedure.input(z.object({ candidateId: z.number().int().positive() })).mutation(async ({ input }) => {
      const db = await dbOrThrow();
      const [candidate] = await db.select().from(twCandidates).where(eq(twCandidates.id, input.candidateId)).limit(1);
      if (!candidate) throw new TRPCError({ code: "NOT_FOUND", message: "Candidate not found" });
      if (candidate.reviewStatus !== "new") throw new TRPCError({ code: "CONFLICT", message: "Candidate was already reviewed" });
      const url = validatePublicSource(candidate.candidateUrl);
      if (!url) throw new TRPCError({ code: "BAD_REQUEST", message: "Candidate URL is invalid" });
      const slugBase = candidate.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 82) || "provider";
      const slug = `${slugBase}-${candidate.id}`;
      await db.insert(twProviders).values({
        slug,
        name: candidate.name.slice(0, 160),
        category: candidate.category,
        status: "UNCERTAIN",
        websiteUrl: url,
        tagsJson: JSON.stringify([candidate.category]),
        freeTierEvidence: "Added from a launch-source lead. Verify official free-tier terms and add pricing/limits/changelog URLs before relying on status.",
        isWatched: 1,
      });
      await db.update(twCandidates).set({ reviewStatus: "approved" }).where(eq(twCandidates.id, candidate.id));
      return { success: true, providerName: candidate.name };
    }),
    dismissCandidate: adminProcedure.input(z.object({ candidateId: z.number().int().positive() })).mutation(async ({ input }) => {
      const db = await dbOrThrow();
      await db.update(twCandidates).set({ reviewStatus: "dismissed" }).where(eq(twCandidates.id, input.candidateId));
      return { success: true };
    }),
    updateProviderSources: adminProcedure.input(z.object({
      providerId: z.number().int().positive(),
      websiteUrl: z.string().max(2048).nullable().optional(),
      pricingUrl: z.string().max(2048).nullable().optional(),
      limitsUrl: z.string().max(2048).nullable().optional(),
      termsUrl: z.string().max(2048).nullable().optional(),
      changelogUrl: z.string().max(2048).nullable().optional(),
    })).mutation(async ({ input }) => {
      const db = await dbOrThrow();
      const [provider] = await db.select().from(twProviders).where(eq(twProviders.id, input.providerId)).limit(1);
      if (!provider) throw new TRPCError({ code: "NOT_FOUND", message: "Provider not found" });
      const values: Partial<typeof twProviders.$inferInsert> = {};
      for (const key of ["websiteUrl", "pricingUrl", "limitsUrl", "termsUrl", "changelogUrl"] as const) {
        const value = input[key];
        if (value !== undefined) values[key] = validatePublicSource(value) ?? null;
      }
      await db.update(twProviders).set(values).where(eq(twProviders.id, provider.id));
      return { success: true };
    }),
    exportWatchlist: adminProcedure.query(async () => {
      const db = await dbOrThrow();
      const providers = await db.select().from(twProviders).orderBy(twProviders.name);
      return { exportedAt: new Date().toISOString(), watchlist: providers.map((provider) => ({
        slug: provider.slug,
        name: provider.name,
        websiteUrl: provider.websiteUrl,
        pricingUrl: provider.pricingUrl,
        limitsUrl: provider.limitsUrl,
        termsUrl: provider.termsUrl,
        changelogUrl: provider.changelogUrl,
        tags: parseJson<string[]>(provider.tagsJson, []),
        status: provider.status,
        pivotRiskScore: provider.pivotRiskScore,
      })) };
    }),
    exportSnapshots: adminProcedure.input(z.object({ providerId: z.number().int().positive().optional() }).optional()).query(async ({ input }) => {
      const db = await dbOrThrow();
      const snapshots = input?.providerId
        ? await db.select().from(twSnapshots).where(eq(twSnapshots.providerId, input.providerId)).orderBy(desc(twSnapshots.retrievedAt)).limit(500)
        : await db.select().from(twSnapshots).orderBy(desc(twSnapshots.retrievedAt)).limit(1000);
      return { exportedAt: new Date().toISOString(), snapshots };
    }),
  }),
});

export type AppRouter = typeof appRouter;
