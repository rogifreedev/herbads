import { describe, expect, it } from "vitest";
import {
  BatchAiError,
  MIN_RUNNING_DAYS_FOR_RECOMMENDATION,
  buildTooEarlyRecommendation,
  computeAccountBenchmarks,
  computeAdSetRunningDays,
  parseAndValidateAiRecommendations
} from "@/lib/batch-performance-ai-rules";
import type { BatchPerformanceItem } from "@/lib/batch-performance-helpers";

function sampleBatch(overrides: Partial<BatchPerformanceItem["metrics"]>): BatchPerformanceItem {
  return {
    rowKey: "b1:a1",
    batchId: "b1",
    adsetId: "a1",
    metaAdsetId: "123",
    sourceFolderId: null,
    sourceFolderLabel: null,
    batchName: "Batch 1",
    path: "Batch 1",
    status: "live",
    driveHref: null,
    modifiedTime: null,
    checkedAt: null,
    versionNumber: 1,
    versionLabel: null,
    versionCount: 1,
    versionJobId: null,
    campaignId: "c1",
    campaignName: "Campaign",
    adsetName: "Adset 1",
    metaStatus: "ACTIVE",
    effectiveStatus: "ACTIVE",
    adsManagerHref: null,
    startTime: null,
    dailyBudget: 50,
    dailyBudgetSource: "adset",
    landingPages: [],
    adCount: 3,
    activeAdCount: 3,
    creativeCount: 3,
    firstActiveDate: "2026-11-20",
    lastActiveDate: "2026-12-05",
    metrics: {
      spend: 0,
      impressions: 0,
      reach: 0,
      clicks: 0,
      linkClicks: 0,
      outboundClicks: 0,
      purchases: 0,
      purchaseValue: 0,
      engagement: 0,
      video3sViews: 0,
      thruplays: 0,
      ctr: null,
      cpc: null,
      cpm: null,
      roas: null,
      costPerPurchase: null,
      frequency: null,
      hookRate: null,
      holdRate: null,
      outboundCvr: null,
      ...overrides
    },
    performanceScore: {
      score: 70,
      confidence: 80,
      components: { roas: 70, cpa: 70, ctr: 70, outboundCvr: 70, hookRate: 70, holdRate: 70, conversionVolume: 70, dataQuality: 70 }
    }
  };
}

describe("computeAdSetRunningDays", () => {
  const ref = new Date("2026-12-05T20:00:00Z");

  it("counts inclusive calendar days from lifetime first active date", () => {
    expect(computeAdSetRunningDays({ lifetimeFirstActiveDate: "2026-12-05", referenceDate: ref })).toBe(1);
    expect(computeAdSetRunningDays({ lifetimeFirstActiveDate: "2026-11-30", referenceDate: ref })).toBe(6);
    expect(computeAdSetRunningDays({ lifetimeFirstActiveDate: "2026-11-29", referenceDate: ref })).toBe(7);
    expect(computeAdSetRunningDays({ lifetimeFirstActiveDate: "2026-11-01", referenceDate: ref })).toBe(35);
  });

  it("returns 0 when no active delivery date exists or date is in the future", () => {
    expect(computeAdSetRunningDays({ lifetimeFirstActiveDate: null, referenceDate: ref })).toBe(0);
    expect(computeAdSetRunningDays({ lifetimeFirstActiveDate: undefined, referenceDate: ref })).toBe(0);
    expect(computeAdSetRunningDays({ lifetimeFirstActiveDate: "2026-12-10", referenceDate: ref })).toBe(0);
    expect(computeAdSetRunningDays({ lifetimeFirstActiveDate: "not-a-date", referenceDate: ref })).toBe(0);
  });
});

describe("buildTooEarlyRecommendation", () => {
  it("builds deterministic German and Italian learning-phase recommendations under 7 days", () => {
    const de = buildTooEarlyRecommendation("adset-1", 4, "de");
    expect(de.action).toBe("too_early");
    expect(de.budgetDeltaPct).toBeNull();
    expect(de.runningDays).toBe(4);
    expect(de.headline).toContain(`4/${MIN_RUNNING_DAYS_FOR_RECOMMENDATION}`);

    const itRec = buildTooEarlyRecommendation("adset-2", 0, "it");
    expect(itRec.action).toBe("too_early");
    expect(itRec.budgetDeltaPct).toBeNull();
    expect(itRec.runningDays).toBe(0);
    expect(itRec.headline).toContain("0/7");
  });
});

describe("computeAccountBenchmarks", () => {
  it("computes blended ROAS, CAC, CTR, CPM, frequency, hook, hold and outbound CVR", () => {
    const benchmarks = computeAccountBenchmarks([
      sampleBatch({ spend: 200, impressions: 10000, reach: 5000, clicks: 200, outboundClicks: 100, purchases: 8, purchaseValue: 800, video3sViews: 3000, thruplays: 900 }),
      sampleBatch({ spend: 100, impressions: 10000, reach: 5000, clicks: 100, outboundClicks: 50, purchases: 2, purchaseValue: 100, video3sViews: 1000, thruplays: 300 })
    ]);

    expect(benchmarks.activeCount).toBe(2);
    expect(benchmarks.totalSpend).toBe(300);
    expect(benchmarks.totalPurchases).toBe(10);
    expect(benchmarks.blendedRoas).toBe(3);
    expect(benchmarks.blendedCac).toBe(30);
    expect(benchmarks.avgCtr).toBeCloseTo(1.5);
    expect(benchmarks.avgCpm).toBe(15);
    expect(benchmarks.avgFrequency).toBe(2);
    expect(benchmarks.avgHookRate).toBe(20);
    expect(benchmarks.avgHoldRate).toBe(30);
    expect(benchmarks.avgOutboundCvr).toBeCloseTo(10 / 150 * 100);
  });
});

describe("parseAndValidateAiRecommendations", () => {
  it("clamps budget deltas to safe Meta bounds and removes adset delta for CBO campaigns", () => {
    const parsed = parseAndValidateAiRecommendations(
      {
        recommendations: [
          {
            adsetId: "abo-scale",
            action: "scale_up",
            budgetDeltaPct: 120,
            confidence: "high",
            headline: "Budget +20 %",
            reason: "Starker ROAS 4,5x und niedriger CAC.",
            signals: ["ROAS 4,5x", "CAC stark", "Freq. 1,4", "extra-ignored"]
          },
          {
            adsetId: "cbo-scale",
            action: "scale_up",
            budgetDeltaPct: 25,
            confidence: "medium",
            headline: "Skalieren (CBO)",
            reason: "Top Adset in CBO Kampagne.",
            signals: ["CBO Winner"]
          },
          {
            adsetId: "abo-down",
            action: "scale_down",
            budgetDeltaPct: 80,
            confidence: "high",
            headline: "Budget -30 %",
            reason: "CAC zu hoch.",
            signals: ["Hoher CAC"]
          },
          {
            adsetId: "unknown-id",
            action: "pause",
            reason: "Should be ignored"
          }
        ]
      },
      [
        { adsetId: "abo-scale", dailyBudgetSource: "adset", runningDays: 14 },
        { adsetId: "cbo-scale", dailyBudgetSource: "campaign", runningDays: 10 },
        { adsetId: "abo-down", dailyBudgetSource: "adset", runningDays: 21 },
        { adsetId: "omitted-by-llm", dailyBudgetSource: "adset", runningDays: 9 }
      ],
      "de"
    );

    expect(parsed["abo-scale"]).toMatchObject({
      action: "scale_up",
      budgetDeltaPct: 30,
      confidence: "high",
      runningDays: 14
    });
    expect(parsed["abo-scale"].signals).toHaveLength(3);
    expect(parsed["cbo-scale"].budgetDeltaPct).toBeNull();
    expect(parsed["abo-down"].budgetDeltaPct).toBe(-30);
    expect(parsed["unknown-id"]).toBeUndefined();
    expect(parsed["omitted-by-llm"]).toMatchObject({ action: "hold", confidence: "low", runningDays: 9 });
  });

  it("throws BatchAiError(invalidResult) when payload lacks recommendations array", () => {
    expect(() =>
      parseAndValidateAiRecommendations({ bad: true }, [{ adsetId: "a1", dailyBudgetSource: "adset", runningDays: 10 }], "de")
    ).toThrow(BatchAiError);
  });
});
