export type TierStatus =
  | "FREE_GENEROUS"
  | "FREE_RESTRICTED"
  | "ZO_PIVOT_ALERT"
  | "PAID_ONLY / TRIAL_ONLY"
  | "UNCERTAIN";

export type PivotSignal = {
  code: "free_tier_removed" | "quota_reduced" | "metering_or_paid_cloud" | "acquisition_or_cost_warning";
  points: number;
  beforeValue: string;
  afterValue: string;
};

export type QuotaFact = {
  amount: number;
  unit: string;
  period: string;
  display: string;
};

const SIGNAL_POINTS = {
  free_tier_removed: 35,
  quota_reduced: 25,
  metering_or_paid_cloud: 25,
  acquisition_or_cost_warning: 15,
} as const;

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|iframe|header|footer|nav)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?\s*>|<\/(p|div|li|section|article|h[1-6]|tr)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function scaleSuffix(value: string | undefined): number {
  if (!value) return 1;
  const suffix = value.toLowerCase();
  if (suffix === "k") return 1_000;
  if (suffix === "m" || suffix === "million") return 1_000_000;
  if (suffix === "billion") return 1_000_000_000;
  return 1;
}

export function extractQuotaFacts(text: string): QuotaFact[] {
  const facts: QuotaFact[] = [];
  const pattern = /\b(\d[\d,.]*)(?:\s*(k|m|million|billion))?\s*(?:free\s+)?(credits?|tokens?|messages?|requests?|builds?|runs?|hours?|minutes?|generations?|sandboxes?|calls?)\s*(?:(?:per|\/)\s*(day|month|year|week|hour|minute))?/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const amount = Number(match[1].replace(/,/g, "")) * scaleSuffix(match[2]);
    if (!Number.isFinite(amount)) continue;
    const unit = match[3].toLowerCase().replace(/s$/, "");
    const period = (match[4] ?? "unspecified period").toLowerCase();
    const display = `${match[1]}${match[2] ? ` ${match[2]}` : ""} ${match[3]}${match[4] ? ` per ${match[4]}` : ""}`;
    const key = `${unit}:${period}`;
    const existing = facts.find((fact) => `${fact.unit}:${fact.period}` === key);
    if (!existing) facts.push({ amount, unit, period, display });
    else if (amount < existing.amount) Object.assign(existing, { amount, display });
  }
  return facts;
}

const FREE_TERMS = /\b(free tier|free plan|free forever|free credits?|free requests?|free messages?|always free|free access)\b/i;
const TRIAL_TERMS = /\b(free trial|trial credits?|trial period|trial ends?|one[- ]time credits?)\b/i;
const RESTRICTED_TERMS = /\b(limited|cap(?:ped)?|daily limit|monthly limit|expires?|watermark|no background|no persistent|short[- ]lived|queue|waitlist|credit card required|metered|pay as you go|usage[- ]based|compute credits?)\b/i;

export function classifyTier(text: string, pivotRiskScore: number): TierStatus {
  if (pivotRiskScore >= 35) return "ZO_PIVOT_ALERT";
  const hasFree = FREE_TERMS.test(text);
  const trialOnly = TRIAL_TERMS.test(text) && !/\b(always free|free forever|ongoing free|free plan|free tier)\b/i.test(text);
  if (!hasFree && trialOnly) return "PAID_ONLY / TRIAL_ONLY";
  if (!hasFree) return "UNCERTAIN";
  const smallRecurringQuota = extractQuotaFacts(text).some((fact) =>
    (fact.period === "day" || fact.period === "month") && fact.amount <= 100,
  );
  if (RESTRICTED_TERMS.test(text) || smallRecurringQuota) return "FREE_RESTRICTED";
  return "FREE_GENEROUS";
}

function getMetricMap(text: string): Map<string, QuotaFact> {
  return new Map(extractQuotaFacts(text).map((fact) => [`${fact.unit}:${fact.period}`, fact]));
}

function includesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

export function detectPivotSignals(beforeText: string, afterText: string): PivotSignal[] {
  const before = beforeText.toLowerCase();
  const after = afterText.toLowerCase();
  const signals: PivotSignal[] = [];
  const removal = /\b(no longer free|free tier (?:has been )?(?:removed|discontinued|retired)|free plan (?:has been )?(?:removed|discontinued|retired)|free access (?:has been )?(?:removed|discontinued)|free tier ends? on)\b/i;
  const previouslyFree = FREE_TERMS.test(before) || TRIAL_TERMS.test(before);
  if (removal.test(after) || (previouslyFree && FREE_TERMS.test(before) && !FREE_TERMS.test(after) && /\b(pricing|plans|paid|subscription|required to pay)\b/i.test(after))) {
    signals.push({ code: "free_tier_removed", points: SIGNAL_POINTS.free_tier_removed, beforeValue: "A free tier or free access was present in the prior source", afterValue: "The current source explicitly removes it or no longer presents it alongside paid-only terms" });
  }

  const oldMetrics = getMetricMap(before);
  const newMetrics = getMetricMap(after);
  const reductions: string[] = [];
  for (const [key, oldFact] of oldMetrics.entries()) {
    const newFact = newMetrics.get(key);
    if (newFact && newFact.amount < oldFact.amount) reductions.push(`${oldFact.display} → ${newFact.display}`);
  }
  const explicitCut = /\b(credits?|quota|limits?|requests?|messages?|runtime) (?:were )?(?:cut|reduced|lowered|decreased)\b/i.test(after);
  if (reductions.length || explicitCut) {
    signals.push({
      code: "quota_reduced",
      points: SIGNAL_POINTS.quota_reduced,
      beforeValue: reductions.length ? reductions.join("; ") : "Prior limits were present",
      afterValue: reductions.length ? "A comparable current limit is lower" : "The current source explicitly states that limits were cut or reduced",
    });
  }

  const metering = /\b(pay[- ]as[- ]you[- ]go|usage[- ]based (?:billing|pricing)|metered (?:billing|usage)|consumption[- ]based|compute credits?|cloud usage charges|credit[- ]based usage)\b/i;
  if (!metering.test(before) && metering.test(after)) {
    signals.push({ code: "metering_or_paid_cloud", points: SIGNAL_POINTS.metering_or_paid_cloud, beforeValue: "No comparable metering/paid-cloud signal found in the previous source", afterValue: "New usage, credit, or cloud-consumption metering language detected" });
  }

  const pivot = /\b(acquired by|acquisition|acquired|enterprise[- ]only|enterprise pivot|compute[- ]costs?|inference costs?|infrastructure costs?|rising compute costs?)\b/i;
  if (!pivot.test(before) && pivot.test(after)) {
    signals.push({ code: "acquisition_or_cost_warning", points: SIGNAL_POINTS.acquisition_or_cost_warning, beforeValue: "No acquisition, enterprise-only, or compute-cost signal found previously", afterValue: "New acquisition, enterprise-only, or compute-cost language detected" });
  }
  return signals;
}

export function pivotRiskScore(signals: PivotSignal[]): number {
  return Math.min(100, signals.reduce((sum, signal) => sum + signal.points, 0));
}

export function extractEvidenceExcerpt(text: string, maxLength = 500): string {
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const relevant = lines.filter((line) => /free|credit|quota|limit|meter|usage|compute|acquired|enterprise|expire|trial/i.test(line));
  const excerpt = (relevant.length ? relevant : lines).slice(0, 8).join(" · ");
  return excerpt.length > maxLength ? `${excerpt.slice(0, maxLength - 1)}…` : excerpt;
}

export function summaryFromText(text: string): { status: TierStatus; summary: string; quotaFacts: QuotaFact[]; resetExpiryNote: string } {
  const quotaFacts = extractQuotaFacts(text);
  const freeLines = text.split(/\n+/).map((line) => line.trim()).filter((line) => /free|credit|quota|limit|trial|expire|reset/i.test(line));
  const summary = (freeLines.length ? freeLines : text.split(/\n+/).filter(Boolean)).slice(0, 5).join(" · ").slice(0, 1200);
  const resetLines = text.split(/\n+/).map((line) => line.trim()).filter((line) => /reset|expires?|expiration|renew(?:s|al)?/i.test(line)).slice(0, 3);
  return { status: classifyTier(text, 0), summary, quotaFacts, resetExpiryNote: resetLines.join(" · ").slice(0, 400) };
}
