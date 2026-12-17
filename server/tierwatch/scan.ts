import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { getDb } from "../db";
import { twCandidates, twChanges, twProviders, twRuns, twSnapshots, twWarnings } from "../../drizzle/schema";
import {
  classifyTier,
  detectPivotSignals,
  extractEvidenceExcerpt,
  htmlToText,
  pivotRiskScore,
  summaryFromText,
  type PivotSignal,
} from "./signals";

const MAX_PAGE_CHARS = 18_000;
const MAX_BODY_BYTES = 600_000;
const FETCH_TIMEOUT_MS = 9_000;
const USER_AGENT = "TierWatch/1.0 (+public free-tier monitoring; contact: tierwatch)";

export type ScanMode = "manual" | "scheduled";
export type ScanResult = {
  runId: number;
  status: string;
  localDate: string;
  providersChecked: number;
  changesFound: number;
  candidatesFound: number;
  warningsFound: number;
  reportMarkdown: string;
  reused: boolean;
};

type SourceResult = {
  sourceKey: string;
  url: string;
  responseStatus: number | null;
  contentHash: string | null;
  text: string;
  warning?: { code: string; detail: string };
};

type CandidateRecord = {
  name: string;
  category: string;
  candidateUrl: string;
  sourceName: string;
  sourceUrl: string;
  summary: string;
  freeTierEvidence: string;
};

function requireDb() {
  return getDb().then((db) => {
    if (!db) throw new Error("TierWatch database is unavailable");
    return db;
  });
}

export function mountainDateParts(date = new Date()): { date: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Denver",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    hour: Number(values.hour),
    minute: Number(values.minute),
  };
}

export function normalizeCandidateUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|ref$|source$|campaign$)/i.test(key)) url.searchParams.delete(key);
    }
    url.hostname = url.hostname.toLowerCase();
    url.pathname = url.pathname.replace(/\/$/, "") || "/";
    return url.toString();
  } catch {
    return null;
  }
}

function assertPublicUrl(raw: string): URL {
  const url = new URL(raw);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only HTTP(S) sources are supported");
  if (!host.includes(".") || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Private or local host is not allowed");
  }
  if (isIP(host)) throw new Error("Literal IP source is not allowed");
  return url;
}

async function readBoundedBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new Error("Response exceeded the 600 KB safety limit");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let output = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new Error("Response exceeded the 600 KB safety limit");
      }
      output += decoder.decode(value, { stream: true });
    }
    output += decoder.decode();
    return output;
  } finally {
    reader.releaseLock();
  }
}

async function fetchSource(sourceKey: string, rawUrl: string): Promise<SourceResult> {
  try {
    let current = assertPublicUrl(rawUrl);
    let response: Response | undefined;
    for (let redirects = 0; redirects <= 3; redirects++) {
      response = await fetch(current, {
        headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.8,*/*;q=0.5" },
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location || redirects === 3) throw new Error("Redirect could not be followed safely");
        current = assertPublicUrl(new URL(location, current).toString());
        continue;
      }
      break;
    }
    if (!response) throw new Error("No response received");
    if (!response.ok) {
      const code = response.status === 403 || response.status === 429 ? "blocked_or_rate_limited" : `http_${response.status}`;
      return { sourceKey, url: current.toString(), responseStatus: response.status, contentHash: null, text: "", warning: { code, detail: `Source returned HTTP ${response.status}` } };
    }
    const type = response.headers.get("content-type") ?? "";
    if (/application\/pdf|application\/octet-stream/i.test(type)) {
      return { sourceKey, url: current.toString(), responseStatus: response.status, contentHash: null, text: "", warning: { code: "unsupported_content_type", detail: `Source content type is not readable HTML/text (${type.slice(0, 80)})` } };
    }
    const body = await readBoundedBody(response);
    const text = htmlToText(body).slice(0, MAX_PAGE_CHARS);
    if (text.length < 40) {
      return { sourceKey, url: current.toString(), responseStatus: response.status, contentHash: null, text, warning: { code: "empty_or_changed_layout", detail: "The response contained too little readable text; the prior baseline was retained" } };
    }
    const contentHash = createHash("sha256").update(text).digest("hex");
    return { sourceKey, url: current.toString(), responseStatus: response.status, contentHash, text, };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Network or parsing error";
    const code = /timed out|timeout|abort/i.test(detail) ? "timeout" : /safety limit/i.test(detail) ? "response_too_large" : "fetch_error";
    return { sourceKey, url: rawUrl, responseStatus: null, contentHash: null, text: "", warning: { code, detail: detail.slice(0, 360) } };
  }
}

async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const output = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      output[index] = await work(items[index]);
    }
  });
  await Promise.all(workers);
  return output;
}

function providerSources(provider: typeof twProviders.$inferSelect): Array<{ sourceKey: string; url: string }> {
  const sources = [
    ["pricing", provider.pricingUrl],
    ["limits", provider.limitsUrl],
    ["terms", provider.termsUrl],
    ["changelog", provider.changelogUrl],
  ] as const;
  const unique = new Map<string, { sourceKey: string; url: string }>();
  for (const [sourceKey, url] of sources) {
    if (!url) continue;
    const existing = [...unique.values()].find((source) => source.url === url);
    if (!existing) unique.set(sourceKey, { sourceKey, url });
  }
  return [...unique.values()];
}

async function recordWarning(runId: number, providerId: number | null, sourceName: string, sourceUrl: string | null, warningCode: string, detail: string) {
  const db = await requireDb();
  await db.insert(twWarnings).values({ runId, providerId, sourceName, sourceUrl, warningCode: warningCode.slice(0, 48), detail: detail.slice(0, 1200) });
}

async function getJson(url: string): Promise<{ data: any; finalUrl: string }> {
  const target = assertPublicUrl(url);
  const response = await fetch(target, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json,application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.5", "X-GitHub-Api-Version": "2022-11-28" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await readBoundedBody(response);
  return { data: JSON.parse(text), finalUrl: response.url || target.toString() };
}

function stripMarkup(value: unknown): string {
  if (typeof value !== "string") return "";
  return htmlToText(value).replace(/\s+/g, " ").trim();
}

function candidateCategory(text: string): string {
  if (/sandbox|container|runtime|workspace/i.test(text)) return "sandbox";
  if (/inference|api|model serving|llm provider/i.test(text)) return "inference-api";
  if (/computer use|browser agent|autonomous agent|agent framework/i.test(text)) return "computer-agent";
  if (/ide|coding agent|code editor/i.test(text)) return "ide-agent";
  if (/builder|vibe coding|app generator|no[- ]code/i.test(text)) return "app-builder";
  return "unclassified";
}

function normalizeCandidate(item: CandidateRecord): CandidateRecord | null {
  const url = normalizeCandidateUrl(item.candidateUrl);
  if (!url) return null;
  const name = item.name.trim().slice(0, 240);
  if (!name || name.length < 3) return null;
  const evidence = item.freeTierEvidence || "Launch-source text mentions free access or credits; official provider terms remain unverified.";
  return { ...item, name, candidateUrl: url, freeTierEvidence: evidence.slice(0, 1200), summary: item.summary.slice(0, 1400) };
}

async function discoverCandidates(runId: number): Promise<number> {
  const queries = [
    { source: "Hacker News", query: "AI agent free tier", kind: "hn" },
    { source: "Hacker News", query: "AI app builder free credits", kind: "hn" },
    { source: "GitHub", query: "AI agent sandbox free", kind: "github" },
  ];
  const discovered: CandidateRecord[] = [];
  for (const query of queries) {
    const encoded = encodeURIComponent(query.query);
    const url = query.kind === "hn"
      ? `https://hn.algolia.com/api/v1/search_by_date?tags=story&query=${encoded}&hitsPerPage=12`
      : `https://api.github.com/search/repositories?q=${encoded}&sort=updated&order=desc&per_page=12`;
    try {
      const { data } = await getJson(url);
      const records: CandidateRecord[] = query.kind === "hn"
        ? (Array.isArray(data.hits) ? data.hits : []).map((hit: any) => {
          const title = stripMarkup(hit.title ?? hit.story_title ?? "");
          const description = stripMarkup(hit.story_text ?? hit.comment_text ?? "");
          const sourceUrl = `https://news.ycombinator.com/item?id=${encodeURIComponent(String(hit.objectID ?? ""))}`;
          return { name: title || "Untitled launch thread", category: candidateCategory(`${title} ${description}`), candidateUrl: typeof hit.url === "string" ? hit.url : sourceUrl, sourceName: query.source, sourceUrl, summary: description || title, freeTierEvidence: `${title} ${description}` };
        })
        : (Array.isArray(data.items) ? data.items : []).map((repo: any) => {
          const title = stripMarkup(repo.full_name ?? repo.name ?? "");
          const description = stripMarkup(repo.description ?? "");
          const sourceUrl = typeof repo.html_url === "string" ? repo.html_url : url;
          return { name: title, category: candidateCategory(`${title} ${description}`), candidateUrl: sourceUrl, sourceName: query.source, sourceUrl, summary: description, freeTierEvidence: `${title} ${description}` };
        });
      for (const record of records) {
        const combined = `${record.name} ${record.summary} ${record.freeTierEvidence}`;
        const relevant = /\b(ai|llm|agent|sandbox|builder|coding|inference|model)\b/i.test(combined);
        const mentionsFree = /\b(free|credits?|open source|open[- ]weights)\b/i.test(combined);
        const candidate = normalizeCandidate({ ...record, category: candidateCategory(combined) });
        if (candidate && relevant && mentionsFree) discovered.push(candidate);
      }
    } catch (error) {
      await recordWarning(runId, null, query.source, url, "discovery_fetch_failed", error instanceof Error ? error.message : "Discovery source could not be read");
    }
  }

  const db = await requireDb();
  let added = 0;
  const seen = new Set<string>();
  for (const candidate of discovered) {
    const hash = createHash("sha256").update(candidate.candidateUrl.toLowerCase()).digest("hex");
    if (seen.has(hash)) continue;
    seen.add(hash);
    try {
      await db.insert(twCandidates).values({
        urlHash: hash,
        name: candidate.name,
        category: candidate.category,
        candidateUrl: candidate.candidateUrl,
        sourceName: candidate.sourceName,
        sourceUrl: candidate.sourceUrl,
        summary: candidate.summary,
        freeTierEvidence: candidate.freeTierEvidence,
        reviewStatus: "new",
      });
      added++;
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      if (code !== "ER_DUP_ENTRY") {
        await recordWarning(runId, null, candidate.sourceName, candidate.sourceUrl, "candidate_store_failed", "A discovery candidate could not be saved");
      }
    }
  }
  return added;
}

function asJson(value: unknown): string {
  return JSON.stringify(value);
}

function buildReport(input: {
  localDate: string;
  runId: number;
  providerChanges: Array<{ name: string; category: string; previous: string; current: string; score: number; keyChange: string; url: string }>;
  candidates: Array<{ name: string; category: string; url: string; source: string }>;
  resets: Array<{ name: string; note: string }>;
  warnings: Array<{ source: string; url: string; detail: string }>;
  providersChecked: number;
}): string {
  const lines = [
    `# TierWatch — ${input.localDate}`,
    "",
    `Run #${input.runId} · ${input.providersChecked} providers checked · Mountain time`,
    "",
    "## New free-tier candidates (unverified)",
    ...(input.candidates.length ? input.candidates.map((candidate) => `- **${candidate.name}** | ${candidate.category} | source: ${candidate.source} | [candidate](${candidate.url}) — verify official pricing before adding.`) : ["- No new candidates matched the current discovery filters."]),
    "",
    "## Newly flagged Zo Pivot changes",
    ...(input.providerChanges.filter((change) => change.current === "ZO_PIVOT_ALERT").length
      ? input.providerChanges.filter((change) => change.current === "ZO_PIVOT_ALERT").map((change) => `- **${change.name}** | ${change.category} | ${change.previous} → ${change.current} | risk ${change.score}/100 | ${change.keyChange} | [evidence](${change.url})`)
      : ["- No new high-confidence pivot alert detected." ]),
    "",
    "## Other verified provider changes",
    ...(input.providerChanges.filter((change) => change.current !== "ZO_PIVOT_ALERT").length
      ? input.providerChanges.filter((change) => change.current !== "ZO_PIVOT_ALERT").map((change) => `- **${change.name}** | ${change.previous} → ${change.current} | risk ${change.score}/100 | ${change.keyChange} | [source](${change.url})`)
      : ["- No material normalized changes detected." ]),
    "",
    "## Upcoming quota resets or expirations",
    ...(input.resets.length ? input.resets.map((reset) => `- **${reset.name}:** ${reset.note}`) : ["- No explicit upcoming reset or expiration date was found in the monitored pages." ]),
    "",
    "## Fetch warnings",
    ...(input.warnings.length ? input.warnings.map((warning) => `- **${warning.source}:** ${warning.detail}${warning.url ? ` ([source](${warning.url}))` : ""}`) : ["- No source fetch warnings." ]),
    "",
    "Discovery-source scope: Hacker News Algolia and GitHub public search are checked; launch-source candidates are leads, not verified provider terms. Social/X search is not treated as checked unless an accessible public source is configured.",
  ];
  return lines.join("\n");
}

export async function runTierWatchScan(options: { mode: ScanMode; runKey?: string; localDate?: string }): Promise<ScanResult> {
  const db = await requireDb();
  const clock = mountainDateParts();
  const localDate = options.localDate ?? clock.date;
  const runKey = options.runKey ?? `${options.mode}:${localDate}:${Date.now()}`;
  let runId: number;
  let reused = false;
  const existing = await db.select().from(twRuns).where(eq(twRuns.runKey, runKey)).limit(1);
  if (existing.length && existing[0].status === "completed") {
    return {
      runId: existing[0].id,
      status: existing[0].status,
      localDate: existing[0].localDate ?? localDate,
      providersChecked: existing[0].providersChecked,
      changesFound: existing[0].changesFound,
      candidatesFound: existing[0].candidatesFound,
      warningsFound: existing[0].warningsFound,
      reportMarkdown: existing[0].reportMarkdown ?? "",
      reused: true,
    };
  }
  if (existing.length) {
    runId = existing[0].id;
    reused = true;
    await db.update(twRuns).set({ status: "running", errorSummary: null }).where(eq(twRuns.id, runId));
  } else {
    try {
      await db.insert(twRuns).values({ runKey, mode: options.mode, localDate, status: "running" });
    } catch (error) {
      if ((error as { code?: unknown })?.code !== "ER_DUP_ENTRY") throw error;
    }
    const created = await db.select().from(twRuns).where(eq(twRuns.runKey, runKey)).limit(1);
    if (!created.length) throw new Error("Could not create monitoring run");
    runId = created[0].id;
  }

  try {
    const [activeRun] = await db.select({ startedAt: twRuns.startedAt }).from(twRuns).where(eq(twRuns.id, runId)).limit(1);
    const reportFrom = activeRun?.startedAt ?? new Date();
    const providers = await db.select().from(twProviders).where(eq(twProviders.isWatched, 1));
    const providerChanges: Array<{ name: string; category: string; previous: string; current: string; score: number; keyChange: string; url: string }> = [];
    let checked = 0;
    let changeCount = 0;

    const providerResults = await mapLimit(providers, 4, async (provider) => {
      const sourceList = providerSources(provider);
      if (!sourceList.length) {
        await recordWarning(runId, provider.id, provider.name, provider.websiteUrl, "no_monitoring_urls", "No pricing, limits, terms, or changelog URL is configured; add official source URLs to start monitoring this provider.");
        await db.update(twProviders).set({ lastCheckedAt: new Date() }).where(eq(twProviders.id, provider.id));
        return null;
      }
      const fetched = await mapLimit(sourceList, 3, (source) => fetchSource(source.sourceKey, source.url));
      for (const result of fetched) {
        if (result.warning) await recordWarning(runId, provider.id, provider.name, result.url, result.warning.code, result.warning.detail);
      }
      const usable = fetched.filter((result) => !result.warning && result.text.length >= 40);
      if (!usable.length) {
        await db.update(twProviders).set({ lastCheckedAt: new Date() }).where(eq(twProviders.id, provider.id));
        return null;
      }
      const prior = await db.select().from(twSnapshots).where(and(
        eq(twSnapshots.providerId, provider.id),
        isNotNull(twSnapshots.contentHash),
        isNull(twSnapshots.fetchWarning),
      )).orderBy(desc(twSnapshots.retrievedAt)).limit(20);
      const oldBySource = new Map<string, typeof prior[number]>();
      for (const snapshot of prior) if (!oldBySource.has(snapshot.sourceKey)) oldBySource.set(snapshot.sourceKey, snapshot);
      const previousText = [...oldBySource.values()].map((snapshot) => snapshot.rawExtract ?? "").filter(Boolean).join("\n");
      const currentText = usable.map((result) => `[${result.sourceKey}]\n${result.text}`).join("\n");

      for (const result of fetched) {
        const summary = result.text ? summaryFromText(result.text) : null;
        await db.insert(twSnapshots).values({
          runId,
          providerId: provider.id,
          sourceKey: result.sourceKey,
          sourceUrl: result.url,
          responseStatus: result.responseStatus,
          contentHash: result.contentHash,
          rawExtract: result.text.slice(0, MAX_PAGE_CHARS),
          normalizedStatus: summary?.status ?? provider.status,
          freeTierSummary: summary?.summary ?? null,
          quotaFactsJson: summary ? asJson(summary.quotaFacts) : null,
          resetExpiryNote: summary?.resetExpiryNote ?? null,
          fetchWarning: result.warning?.detail ?? null,
        }).onDuplicateKeyUpdate({ set: {
          sourceUrl: result.url,
          responseStatus: result.responseStatus,
          contentHash: result.contentHash,
          rawExtract: result.text.slice(0, MAX_PAGE_CHARS),
          normalizedStatus: summary?.status ?? provider.status,
          freeTierSummary: summary?.summary ?? null,
          quotaFactsJson: summary ? asJson(summary.quotaFacts) : null,
          resetExpiryNote: summary?.resetExpiryNote ?? null,
          fetchWarning: result.warning?.detail ?? null,
        } });
      }

      const signals: PivotSignal[] = detectPivotSignals(previousText, currentText);
      const score = pivotRiskScore(signals);
      const normalized = summaryFromText(currentText);
      const detected = classifyTier(currentText, score);
      const previousStatus = provider.status;
      const currentStatus = detected === "UNCERTAIN" && score < 35 && previousStatus !== "UNCERTAIN" ? previousStatus : detected;
      const keyUrl = usable.find((source) => /pricing|limits/.test(source.sourceKey))?.url ?? usable[0].url;
      const summaryChanged = (provider.freeTierEvidence ?? "") !== normalized.summary || previousStatus !== currentStatus;
      const hashChanged = usable.some((source) => oldBySource.get(source.sourceKey)?.contentHash !== source.contentHash);
      const effectiveSignals = [...signals];
      if (!effectiveSignals.length && summaryChanged && hashChanged) {
        effectiveSignals.push({ code: "quota_reduced", points: 0, beforeValue: provider.freeTierEvidence ?? "No prior normalized summary", afterValue: normalized.summary || "Source content changed; no quota-specific delta could be extracted" });
      }
      for (const signal of effectiveSignals) {
        const evidence = extractEvidenceExcerpt(currentText, 500);
        await db.insert(twChanges).values({
          runId,
          providerId: provider.id,
          signalCode: signal.points === 0 ? "source_summary_changed" : signal.code,
          points: signal.points,
          beforeValue: signal.beforeValue,
          afterValue: signal.afterValue,
          evidenceUrl: keyUrl,
          evidenceExcerpt: evidence,
        }).onDuplicateKeyUpdate({ set: { points: signal.points, beforeValue: signal.beforeValue, afterValue: signal.afterValue, evidenceUrl: keyUrl, evidenceExcerpt: evidence } });
      }
      if (signals.length || summaryChanged) {
        changeCount++;
        providerChanges.push({
          name: provider.name,
          category: provider.category,
          previous: previousStatus,
          current: currentStatus,
          score,
          keyChange: signals.map((signal) => `${signal.code} (+${signal.points})`).join(", ") || "Source summary changed; verify the linked evidence",
          url: keyUrl,
        });
      }
      await db.update(twProviders).set({
        status: currentStatus,
        pivotRiskScore: score,
        freeTierEvidence: normalized.summary || provider.freeTierEvidence,
        quotaSummary: asJson(normalized.quotaFacts),
        resetExpiryNote: normalized.resetExpiryNote || provider.resetExpiryNote,
        lastCheckedAt: new Date(),
      }).where(eq(twProviders.id, provider.id));
      checked++;
      return { provider, currentStatus, resetExpiryNote: normalized.resetExpiryNote };
    });

    const candidatesFound = await discoverCandidates(runId);
    const candidateRows = (await db.select().from(twCandidates).where(eq(twCandidates.reviewStatus, "new")).orderBy(desc(twCandidates.firstSeenAt)).limit(100))
      .filter((candidate) => candidate.firstSeenAt >= reportFrom)
      .slice(0, 12);
    const warningRows = await db.select().from(twWarnings).where(eq(twWarnings.runId, runId)).orderBy(desc(twWarnings.createdAt)).limit(100);
    const resets = providerResults.filter((result) => result?.resetExpiryNote).map((result) => ({ name: result!.provider.name, note: result!.resetExpiryNote! }));
    const reportMarkdown = buildReport({
      localDate,
      runId,
      providerChanges,
      candidates: candidateRows.map((candidate) => ({ name: candidate.name, category: candidate.category, url: candidate.candidateUrl, source: candidate.sourceName })),
      resets,
      warnings: warningRows.map((warning) => ({ source: warning.sourceName, url: warning.sourceUrl ?? "", detail: warning.detail })),
      providersChecked: checked,
    });
    const finalStatus = warningRows.length ? "partial" : "completed";
    await db.update(twRuns).set({
      status: finalStatus,
      finishedAt: new Date(),
      providersChecked: checked,
      changesFound: changeCount,
      candidatesFound,
      warningsFound: warningRows.length,
      reportMarkdown,
    }).where(eq(twRuns.id, runId));
    return { runId, status: finalStatus, localDate, providersChecked: checked, changesFound: changeCount, candidatesFound, warningsFound: warningRows.length, reportMarkdown, reused };
  } catch (error) {
    const safeMessage = error instanceof Error ? error.message : "Unexpected scan failure";
    await db.update(twRuns).set({ status: "failed", finishedAt: new Date(), errorSummary: safeMessage.slice(0, 800) }).where(eq(twRuns.id, runId));
    throw error;
  }
}

export async function buildCurrentReport(): Promise<string> {
  const db = await requireDb();
  const rows = await db.select().from(twRuns).orderBy(desc(twRuns.startedAt)).limit(1);
  return rows[0]?.reportMarkdown ?? "# TierWatch\n\nNo monitoring run has completed yet.";
}
