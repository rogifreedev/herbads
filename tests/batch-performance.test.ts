import { describe, expect, it } from "vitest";
import {
  buildBatchPerformanceDetailHref,
  buildBatchPerformanceListHref,
  buildDateRangeQueryString,
  computeAdSharesAndWinner,
  expandBatchOverviewVersions,
  formatLandingPageShort,
  isActiveBatchAdSet,
  parseMetaDailyBudget,
  summarizeBatchPerformanceTotals,
  type BatchAdPerformanceRow,
  type BatchPerformanceItem
} from "@/lib/batch-performance-helpers";
import type { BatchOverviewItem } from "@/lib/batches";
import type { BatchLaunchVersion } from "@/lib/batch-launch-types";
import type { CreativePerformanceScore } from "@/lib/creative-score";
import type { PerformanceMetrics } from "@/lib/metrics";

function metrics(overrides: Partial<PerformanceMetrics> = {}): PerformanceMetrics {
  return {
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
  };
}

function score(value: number): CreativePerformanceScore {
  return {
    score: value,
    confidence: 50,
    components: { roas: null, cpa: null, ctr: null, outboundCvr: null, hookRate: null, holdRate: null, conversionVolume: 0, dataQuality: 0 }
  };
}

function item(overrides: Partial<BatchOverviewItem> = {}): BatchOverviewItem {
  return {
    id: "batch-1",
    sourceFolderId: "src-1",
    sourceFolderLabel: "Drive",
    name: "B01 Summer",
    path: "Ads/B01 Summer",
    depth: 1,
    webViewLink: "https://drive.google.com/drive/folders/abc",
    modifiedTime: "2026-11-01T00:00:00Z",
    checkedAt: "2026-11-02T00:00:00Z",
    status: "found",
    match: null,
    ...overrides
  };
}

function match(id: string, name = "B01 Summer") {
  return { id, type: "adset" as const, name, status: "ACTIVE", effectiveStatus: "ACTIVE", href: `https://ads/${id}`, startTime: null };
}

function version(overrides: Partial<BatchLaunchVersion> = {}): BatchLaunchVersion {
  return {
    configuredStatus: "ACTIVE",
    effectiveStatus: "ACTIVE",
    id: "job-1",
    folderId: "batch-1",
    accountId: "acc-1",
    accountName: "Account",
    metaAccountId: "act_123",
    campaignId: "camp-meta-1",
    campaignName: "Prospecting",
    name: "B01 Summer v1",
    variantNumber: 1,
    variantLabel: "v1",
    sourceJobId: null,
    uploadStatus: "completed",
    createdAt: "2026-11-01T00:00:00Z",
    error: null,
    metaAdsetId: "999001",
    adsetId: "adset-v1",
    metaStatus: "live",
    startTime: null,
    step: "done",
    fileCount: 3,
    filesDone: 3,
    adCount: 3,
    adsDone: 3,
    ...overrides
  };
}

describe("expandBatchOverviewVersions", () => {
  it("expands a single matched batch into one row", () => {
    const rows = expandBatchOverviewVersions([item({ status: "live", match: match("adset-a") })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      rowKey: "batch-1:adset-a",
      batchId: "batch-1",
      adsetId: "adset-a",
      status: "live",
      versionCount: 1,
      versionNumber: null,
      versionJobId: null,
      adsManagerHref: "https://ads/adset-a",
      adsetName: "B01 Summer"
    });
  });

  it("keeps every launched version (v1, v2, v3) of a batch", () => {
    const rows = expandBatchOverviewVersions([
      item({
        status: "live",
        match: match("adset-v1"),
        versions: [
          version({ id: "job-3", variantNumber: 3, variantLabel: "v3", adsetId: "adset-v3", metaAdsetId: "999003", metaStatus: "scheduled", createdAt: "2026-11-03T00:00:00Z" }),
          version(),
          version({ id: "job-2", variantNumber: 2, variantLabel: "v2", adsetId: "adset-v2", metaAdsetId: "999002", metaStatus: "found", createdAt: "2026-11-02T00:00:00Z" })
        ]
      })
    ]);

    expect(rows.map((row) => row.adsetId)).toEqual(["adset-v1", "adset-v2", "adset-v3"]);
    expect(rows.every((row) => row.versionCount === 3)).toBe(true);
    expect(rows.map((row) => row.versionNumber)).toEqual([1, 2, 3]);
    expect(rows.map((row) => row.status)).toEqual(["live", "found", "scheduled"]);
    expect(rows[1]).toMatchObject({
      versionLabel: "v2",
      versionJobId: "job-2",
      campaignName: "Prospecting",
      metaAdsetId: "999002",
      adsManagerHref: "https://adsmanager.facebook.com/adsmanager/manage/adsets?act=123&selected_adset_ids=999002"
    });
  });

  it("deduplicates when the Drive match points to a version's ad set", () => {
    const rows = expandBatchOverviewVersions([
      item({ status: "live", match: match("adset-v1"), versions: [version()] })
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ adsetId: "adset-v1", versionNumber: 1, versionCount: 1 });
  });

  it("deduplicates repeated versions of the same ad set, preferring completed and latest", () => {
    const rows = expandBatchOverviewVersions([
      item({
        versions: [
          version({ id: "job-old", createdAt: "2026-10-01T00:00:00Z" }),
          version({ id: "job-failed", uploadStatus: "failed", createdAt: "2026-12-01T00:00:00Z" }),
          version({ id: "job-new", createdAt: "2026-11-15T00:00:00Z" })
        ]
      })
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].versionJobId).toBe("job-new");
  });

  it("keeps an unmatched original Drive match alongside a newer launched version", () => {
    const rows = expandBatchOverviewVersions([
      item({
        status: "found",
        match: match("adset-original", "B01 Summer original"),
        versions: [version({ variantNumber: 2, variantLabel: "v2", adsetId: "adset-v2", metaStatus: "live" })]
      })
    ]);

    expect(rows.map((row) => row.adsetId)).toEqual(["adset-original", "adset-v2"]);
    expect(rows.every((row) => row.versionCount === 2)).toBe(true);
    expect(rows[0]).toMatchObject({ versionNumber: null, status: "found", adsetName: "B01 Summer original" });
    expect(rows[1]).toMatchObject({ versionNumber: 2, status: "live" });
  });

  it("ignores missing items without any linked ad set", () => {
    const rows = expandBatchOverviewVersions([
      item({ status: "missing", match: null }),
      item({ id: "batch-2", status: "missing", versions: [version({ adsetId: null, uploadStatus: "failed" })] })
    ]);
    expect(rows).toEqual([]);
  });

  it("ignores a stale match on a missing item but keeps its linked versions", () => {
    const rows = expandBatchOverviewVersions([
      item({ status: "missing", match: match("adset-stale"), versions: [version({ metaStatus: null })] })
    ]);
    expect(rows.map((row) => row.adsetId)).toEqual(["adset-v1"]);
    expect(rows[0].status).toBe("found");
  });

  it("includes scheduled items", () => {
    const rows = expandBatchOverviewVersions([item({ status: "scheduled", match: match("adset-s") })]);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("scheduled");
  });
});

type BaseAdRow = Omit<BatchAdPerformanceRow, "spendShare" | "purchaseShare" | "isWinner">;

function adRow(id: string, metricOverrides: Partial<PerformanceMetrics>, scoreValue: number): BaseAdRow {
  return {
    ad: { id, creativeId: null, metaAdId: `m-${id}`, name: id, status: "ACTIVE", effectiveStatus: "ACTIVE", createdAt: "", updatedAt: "" },
    creative: null,
    firstActiveDate: null,
    lastActiveDate: null,
    metrics: metrics(metricOverrides),
    performanceScore: score(scoreValue)
  };
}

describe("computeAdSharesAndWinner", () => {
  it("computes spend and purchase shares", () => {
    const rows = computeAdSharesAndWinner(
      [adRow("a", { spend: 75, purchases: 3 }, 60), adRow("b", { spend: 25, purchases: 1 }, 40)],
      100,
      4
    );
    expect(rows[0].spendShare).toBe(75);
    expect(rows[0].purchaseShare).toBe(75);
    expect(rows[1].spendShare).toBe(25);
    expect(rows[1].purchaseShare).toBe(25);
  });

  it("returns null shares when totals are zero", () => {
    const rows = computeAdSharesAndWinner([adRow("a", {}, 0), adRow("b", {}, 0)], 0, 0);
    expect(rows.every((row) => row.spendShare === null && row.purchaseShare === null)).toBe(true);
  });

  it("marks exactly one winner by highest score", () => {
    const rows = computeAdSharesAndWinner(
      [adRow("a", { spend: 50 }, 40), adRow("b", { spend: 10 }, 80), adRow("c", { spend: 40 }, 70)],
      100,
      0
    );
    expect(rows.filter((row) => row.isWinner).map((row) => row.ad.id)).toEqual(["b"]);
  });

  it("breaks score ties by ROAS, then purchases, then spend", () => {
    const byRoas = computeAdSharesAndWinner(
      [adRow("a", { spend: 50, roas: 2 }, 70), adRow("b", { spend: 50, roas: 3 }, 70)],
      100,
      0
    );
    expect(byRoas.find((row) => row.isWinner)?.ad.id).toBe("b");

    const byPurchases = computeAdSharesAndWinner(
      [adRow("a", { spend: 50, roas: 2, purchases: 4 }, 70), adRow("b", { spend: 50, roas: 2, purchases: 2 }, 70)],
      100,
      6
    );
    expect(byPurchases.find((row) => row.isWinner)?.ad.id).toBe("a");

    const bySpend = computeAdSharesAndWinner(
      [adRow("a", { spend: 30, roas: null }, 70), adRow("b", { spend: 60, roas: null }, 70)],
      90,
      0
    );
    expect(bySpend.find((row) => row.isWinner)?.ad.id).toBe("b");
  });

  it("never picks an ad without spend, even with a higher score", () => {
    const rows = computeAdSharesAndWinner([adRow("a", { spend: 0 }, 90), adRow("b", { spend: 10 }, 30)], 10, 0);
    expect(rows.find((row) => row.isWinner)?.ad.id).toBe("b");
  });

  it("has no winner for a single ad or when all spend is zero", () => {
    expect(computeAdSharesAndWinner([adRow("a", { spend: 100 }, 90)], 100, 0)[0].isWinner).toBe(false);
    const zero = computeAdSharesAndWinner([adRow("a", {}, 0), adRow("b", {}, 0)], 0, 0);
    expect(zero.some((row) => row.isWinner)).toBe(false);
  });
});

function batch(overrides: Partial<BatchPerformanceItem>, metricOverrides: Partial<PerformanceMetrics>): BatchPerformanceItem {
  return {
    rowKey: "b:a",
    batchId: "b",
    adsetId: "a",
    metaAdsetId: null,
    sourceFolderId: null,
    sourceFolderLabel: null,
    batchName: "Batch",
    path: "Batch",
    status: "live",
    driveHref: null,
    modifiedTime: null,
    checkedAt: null,
    versionNumber: null,
    versionLabel: null,
    versionCount: 1,
    versionJobId: null,
    campaignId: null,
    campaignName: null,
    adsetName: "Ad Set",
    metaStatus: null,
    effectiveStatus: null,
    adsManagerHref: null,
    startTime: null,
    dailyBudget: null,
    dailyBudgetSource: null,
    landingPages: [],
    adCount: 2,
    activeAdCount: 1,
    creativeCount: 2,
    firstActiveDate: null,
    lastActiveDate: null,
    metrics: metrics(metricOverrides),
    performanceScore: score(0),
    ...overrides
  };
}

describe("summarizeBatchPerformanceTotals", () => {
  it("aggregates numerators and derives KPIs", () => {
    const totals = summarizeBatchPerformanceTotals([
      batch(
        { rowKey: "b1:a1", batchId: "b1", adsetId: "a1", versionNumber: 1, versionCount: 2 },
        { spend: 100, impressions: 10000, reach: 5000, clicks: 200, linkClicks: 150, outboundClicks: 100, purchases: 4, purchaseValue: 300, video3sViews: 2000, thruplays: 500 }
      ),
      batch(
        { rowKey: "b1:a2", batchId: "b1", adsetId: "a2", versionNumber: 2, versionCount: 2 },
        { spend: 100, impressions: 10000, reach: 5000, clicks: 100, linkClicks: 80, outboundClicks: 100, purchases: 6, purchaseValue: 500, video3sViews: 3000, thruplays: 1000 }
      ),
      batch({ rowKey: "b2:a3", batchId: "b2", adsetId: "a3", activeAdCount: 0 }, {})
    ]);

    expect(totals.batchCount).toBe(3);
    expect(totals.uniqueBatchCount).toBe(2);
    expect(totals.adCount).toBe(6);
    expect(totals.activeAdCount).toBe(2);
    expect(totals.spend).toBe(200);
    expect(totals.purchases).toBe(10);
    expect(totals.roas).toBe(4);
    expect(totals.cpa).toBe(20);
    expect(totals.ctr).toBeCloseTo(1.5);
    expect(totals.cpc).toBeCloseTo(200 / 300);
    expect(totals.cpm).toBe(10);
    expect(totals.frequency).toBe(2);
    expect(totals.hookRate).toBe(25);
    expect(totals.holdRate).toBe(30);
    expect(totals.outboundCvr).toBe(5);
  });

  it("returns null ratios for empty input", () => {
    const totals = summarizeBatchPerformanceTotals([]);
    expect(totals).toMatchObject({ batchCount: 0, uniqueBatchCount: 0, spend: 0, roas: null, cpa: null, ctr: null, hookRate: null, holdRate: null, outboundCvr: null });
  });
});

describe("hrefs and formatting", () => {
  it("builds date range query strings", () => {
    expect(buildDateRangeQueryString()).toBe("");
    expect(buildDateRangeQueryString({ since: null, until: null, range: "all" })).toBe("?range=all");
    expect(buildDateRangeQueryString({ since: "2026-11-01", until: "2026-11-30" })).toBe("?since=2026-11-01&until=2026-11-30");
    expect(buildDateRangeQueryString({ since: "2026-11-01", until: null })).toBe("?since=2026-11-01");
    expect(buildDateRangeQueryString({ since: "2026-12-01", until: "2026-11-01", dateError: true })).toBe("");
  });

  it("builds list and detail hrefs", () => {
    const range = { since: "2026-11-01", until: "2026-11-30" };
    expect(buildBatchPerformanceListHref("c1", range)).toBe("/clients/c1/batches/performance?since=2026-11-01&until=2026-11-30");
    expect(buildBatchPerformanceDetailHref("c1", "as1", range)).toBe("/clients/c1/batches/performance/as1?since=2026-11-01&until=2026-11-30");
    expect(buildBatchPerformanceDetailHref("c1", "as1")).toBe("/clients/c1/batches/performance/as1");
    expect(buildBatchPerformanceListHref("c1", { since: null, until: null, range: "all" })).toBe("/clients/c1/batches/performance?range=all");
  });

  it("formats landing pages compactly", () => {
    expect(formatLandingPageShort("https://www.example.com/products/tea/")).toBe("example.com/products/tea");
    expect(formatLandingPageShort("https://shop.example.com/?utm_source=meta")).toBe("shop.example.com");
    expect(formatLandingPageShort("  not a url  ")).toBe("not a url");
  });

  it("identifies active ad sets and excludes paused ones", () => {
    expect(isActiveBatchAdSet({ status: "live", metaStatus: "ACTIVE", effectiveStatus: "ACTIVE" })).toBe(true);
    expect(isActiveBatchAdSet({ status: "found", metaStatus: "ACTIVE", effectiveStatus: "CAMPAIGN_PAUSED" })).toBe(false);
    expect(isActiveBatchAdSet({ status: "found", metaStatus: "PAUSED", effectiveStatus: "PAUSED" })).toBe(false);
    expect(isActiveBatchAdSet({ status: "live", metaStatus: null, effectiveStatus: null })).toBe(true);
    expect(isActiveBatchAdSet({ status: "found", metaStatus: null, effectiveStatus: null })).toBe(false);
  });

  it("parses adset and campaign daily budgets with currency minor units", () => {
    expect(parseMetaDailyBudget({ daily_budget: "3000" }, { daily_budget: "10000" }, "EUR")).toEqual({
      dailyBudget: 30,
      dailyBudgetSource: "adset"
    });
    expect(parseMetaDailyBudget({ daily_budget: "0" }, { daily_budget: "1250" }, "EUR")).toEqual({
      dailyBudget: 12.5,
      dailyBudgetSource: "campaign"
    });
    expect(parseMetaDailyBudget({ daily_budget: "5000" }, null, "JPY")).toEqual({
      dailyBudget: 5000,
      dailyBudgetSource: "adset"
    });
    expect(parseMetaDailyBudget(null, null, "EUR")).toEqual({
      dailyBudget: null,
      dailyBudgetSource: null
    });
  });

  it("parses slim raw->>daily_budget selections without the full Meta raw payload", () => {
    // Shape produced by `daily_budget:raw->>daily_budget,lifetime_budget:raw->>lifetime_budget` (CBO ad set + campaign budget).
    expect(
      parseMetaDailyBudget({ daily_budget: null, lifetime_budget: null }, { daily_budget: "2500", lifetime_budget: null }, "EUR")
    ).toEqual({ dailyBudget: 25, dailyBudgetSource: "campaign" });
    expect(parseMetaDailyBudget({ daily_budget: null, lifetime_budget: "90000" }, null, "EUR")).toEqual({
      dailyBudget: null,
      dailyBudgetSource: null
    });
  });
});
