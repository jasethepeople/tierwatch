import { describe, expect, it } from "vitest";
import {
  classifyTier,
  detectPivotSignals,
  extractQuotaFacts,
  htmlToText,
  pivotRiskScore,
  summaryFromText,
} from "./signals";

describe("TierWatch source normalization", () => {
  it("removes page markup and decodes common entities", () => {
    expect(htmlToText("<nav>Menu</nav><main><p>Free &amp; useful</p><script>ignore me</script></main>")).toBe("Free & useful");
  });

  it("extracts comparable quota facts without inventing periods", () => {
    const facts = extractQuotaFacts("Free users receive 1,000 credits per month and 20 requests per day.");
    expect(facts).toEqual([
      { amount: 1000, unit: "credit", period: "month", display: "1,000 credits per month" },
      { amount: 20, unit: "request", period: "day", display: "20 requests per day" },
    ]);
  });

  it("adds only the configured weighted signals and caps the score", () => {
    const before = "Free tier includes 1,000 credits per month with flat free access.";
    const after = "The free tier has been removed. Pay as you go with 200 credits per month. Acquired by Acme.";
    const signals = detectPivotSignals(before, after);
    expect(signals.map((signal) => signal.code)).toEqual([
      "free_tier_removed",
      "quota_reduced",
      "metering_or_paid_cloud",
      "acquisition_or_cost_warning",
    ]);
    expect(pivotRiskScore(signals)).toBe(100);
  });

  it("distinguishes a free trial from a recurring free tier", () => {
    expect(classifyTier("Start a free trial with trial credits", 0)).toBe("PAID_ONLY / TRIAL_ONLY");
    expect(classifyTier("Free tier, 50 requests per day", 0)).toBe("FREE_RESTRICTED");
    expect(classifyTier("Free tier with core builder access", 0)).toBe("FREE_GENEROUS");
  });

  it("preserves quota and reset clues in its normalized summary", () => {
    const normalized = summaryFromText("Free plan includes 50 credits per month. Credits reset monthly and unused credits expire.");
    expect(normalized.quotaFacts[0]?.display).toBe("50 credits per month");
    expect(normalized.resetExpiryNote).toMatch(/reset|expire/i);
  });
});
