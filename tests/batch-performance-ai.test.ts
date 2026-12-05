import { describe, expect, it } from "vitest";
import {
  BatchAiError,
  MIN_RUNNING_DAYS_FOR_RECOMMENDATION,
  buildTooEarlyRecommendation,
  computeAccountBenchmarks,
  computeAdSetRunningDays,
  computeSuggestedDailyBudget,
  isLargeBudgetJump,
  parseAndValidateAiRecommendations,
  parseAndValidateCampaignRecommendations,
  type CampaignPerformanceSummary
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

describe("computeSuggestedDailyBudget", () => {
  it("applies increases and decreases, rounding to whole units at >= 10", () => {
    expect(computeSuggestedDailyBudget(50, 20, "EUR")).toBe(60);
    expect(computeSuggestedDailyBudget(50, -20, "EUR")).toBe(40);
    expect(computeSuggestedDailyBudget(33, 15, "USD")).toBe(38); // 37.95 -> 38
  });

  it("keeps cents below 10 units", () => {
    expect(computeSuggestedDailyBudget(7.5, 15, "EUR")).toBe(8.63); // 8.625 -> 8.63
    expect(computeSuggestedDailyBudget(5, -20, "EUR")).toBe(4);
  });

  it("rounds zero-decimal currencies to integers", () => {
    expect(computeSuggestedDailyBudget(5, 15, "JPY")).toBe(6); // 5.75 -> 6
    expect(computeSuggestedDailyBudget(1000, 25, "JPY")).toBe(1250);
  });

  it("returns the current budget for null/0 delta and null for invalid budgets", () => {
    expect(computeSuggestedDailyBudget(50, null, "EUR")).toBe(50);
    expect(computeSuggestedDailyBudget(50, 0, "EUR")).toBe(50);
    expect(computeSuggestedDailyBudget(null, 20, "EUR")).toBeNull();
    expect(computeSuggestedDailyBudget(0, 20, "EUR")).toBeNull();
    expect(computeSuggestedDailyBudget(Number.NaN, 20, "EUR")).toBeNull();
  });
});

describe("isLargeBudgetJump", () => {
  it("is false within 2x", () => {
    expect(isLargeBudgetJump(50, 60)).toBe(false);
    expect(isLargeBudgetJump(50, 100)).toBe(false);
    expect(isLargeBudgetJump(null, 500)).toBe(false);
  });

  it("is true above 2x, above 10,000 or for non-finite values", () => {
    expect(isLargeBudgetJump(50, 101)).toBe(true);
    expect(isLargeBudgetJump(9000, 10_001)).toBe(true);
    expect(isLargeBudgetJump(null, 20_000)).toBe(true);
    expect(isLargeBudgetJump(50, Number.POSITIVE_INFINITY)).toBe(true);
  });
});

function sampleCampaign(overrides: Partial<CampaignPerformanceSummary> = {}): CampaignPerformanceSummary {
  return {
    campaignId: "c1",
    metaCampaignId: "999",
    campaignName: "CBO Campaign",
    dailyBudget: 200,
    activeAdSetCount: 3,
    runningDays: 14,
    spend: 1400,
    purchases: 40,
    purchaseValue: 5600,
    cac: 35,
    roas: 4,
    ctr: 1.8,
    cpm: 12,
    frequency: 1.9,
    ...overrides
  };
}

describe("parseAndValidateCampaignRecommendations", () => {
  it("accepts valid scale_up, scale_down and hold entries", () => {
    const campaigns = [
      sampleCampaign({ campaignId: "c1" }),
      sampleCampaign({ campaignId: "c2" }),
      sampleCampaign({ campaignId: "c3" })
    ];
    const result = parseAndValidateCampaignRecommendations(
      {
        campaignRecommendations: [
          { campaignId: "c1", action: "scale_up", budgetDeltaPct: 20, headline: "CBO-Budget +20 %", reason: "Stark." },
          { campaignId: "c2", action: "scale_down", budgetDeltaPct: -15, headline: "", reason: "" },
          { campaignId: "c3", action: "hold", budgetDeltaPct: 25, headline: "Halten", reason: "Gemischt." }
        ]
      },
      campaigns,
      "de"
    );

    expect(result.c1).toMatchObject({ action: "scale_up", budgetDeltaPct: 20, headline: "CBO-Budget +20 %", reason: "Stark." });
    expect(result.c1.performance.campaignId).toBe("c1");
    expect(result.c2).toMatchObject({ action: "scale_down", budgetDeltaPct: -15 });
    expect(result.c2.headline).toContain("-15");
    expect(result.c2.reason.length).toBeGreaterThan(0);
    expect(result.c3).toMatchObject({ action: "hold", budgetDeltaPct: null });
  });

  it("clamps deltas and defaults missing ones", () => {
    const campaigns = [
      sampleCampaign({ campaignId: "up-high" }),
      sampleCampaign({ campaignId: "up-low" }),
      sampleCampaign({ campaignId: "down-high" }),
      sampleCampaign({ campaignId: "down-default" }),
      sampleCampaign({ campaignId: "up-default" })
    ];
    const result = parseAndValidateCampaignRecommendations(
      {
        campaignRecommendations: [
          { campaignId: "up-high", action: "scale_up", budgetDeltaPct: 80 },
          { campaignId: "up-low", action: "scale_up", budgetDeltaPct: 3 },
          { campaignId: "down-high", action: "scale_down", budgetDeltaPct: 60 },
          { campaignId: "down-default", action: "scale_down", budgetDeltaPct: null },
          { campaignId: "up-default", action: "scale_up", budgetDeltaPct: "abc" }
        ]
      },
      campaigns,
      "de"
    );

    expect(result["up-high"].budgetDeltaPct).toBe(30);
    expect(result["up-low"].budgetDeltaPct).toBe(10);
    expect(result["down-high"].budgetDeltaPct).toBe(-30);
    expect(result["down-default"].budgetDeltaPct).toBe(-20);
    expect(result["up-default"].budgetDeltaPct).toBe(20);
  });

  it("sanitizes headline and reason lengths and maps invalid actions to hold", () => {
    const result = parseAndValidateCampaignRecommendations(
      {
        campaignRecommendations: [
          { campaignId: "c1", action: "pause", budgetDeltaPct: 20, headline: "x".repeat(100), reason: "y".repeat(1000) }
        ]
      },
      [sampleCampaign()],
      "de"
    );
    expect(result.c1.action).toBe("hold");
    expect(result.c1.budgetDeltaPct).toBeNull();
    expect(result.c1.headline).toHaveLength(48);
    expect(result.c1.reason).toHaveLength(420);
  });

  it("deterministically overrides campaigns under 7 days even if the model says scale_up", () => {
    const young = sampleCampaign({ campaignId: "young", runningDays: 4 });
    const result = parseAndValidateCampaignRecommendations(
      { campaignRecommendations: [{ campaignId: "young", action: "scale_up", budgetDeltaPct: 25 }] },
      [young],
      "de"
    );
    expect(result.young.action).toBe("too_early");
    expect(result.young.budgetDeltaPct).toBeNull();
    expect(result.young.headline).toContain(`4/${MIN_RUNNING_DAYS_FOR_RECOMMENDATION}`);
  });

  it("falls back to hold for mature campaigns omitted by the model and ignores unknown ids", () => {
    const result = parseAndValidateCampaignRecommendations(
      { campaignRecommendations: [{ campaignId: "unknown", action: "scale_up", budgetDeltaPct: 20 }] },
      [sampleCampaign({ campaignId: "c1" })],
      "it"
    );
    expect(Object.keys(result)).toEqual(["c1"]);
    expect(result.c1).toMatchObject({ action: "hold", budgetDeltaPct: null });

    const empty = parseAndValidateCampaignRecommendations({ recommendations: [] }, [sampleCampaign()], "de");
    expect(empty.c1.action).toBe("hold");
  });
});
