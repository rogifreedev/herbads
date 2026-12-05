// Pure, client-safe helpers for Batch Performance. Only type imports from server modules
// (they are erased at compile time), so this file can be bundled into client components.
import type { BatchOverviewItem } from "@/lib/batches";
import type { CreativePerformanceScore } from "@/lib/creative-score";
import type { InsightDateRange } from "@/lib/date-filters";
import type { PerformanceMetrics } from "@/lib/metrics";

export type BatchPerformanceStatus = "live" | "scheduled" | "found";

export type BatchPerformanceItem = {
  rowKey: string; // `${batchId}:${adsetId}`
  batchId: string;
  adsetId: string;
  metaAdsetId: string | null;
  sourceFolderId: string | null;
  sourceFolderLabel: string | null;
  batchName: string;
  path: string;
  status: BatchPerformanceStatus;
  driveHref: string | null;
  modifiedTime: string | null;
  checkedAt: string | null;
  versionNumber: number | null;
  versionLabel: string | null;
  versionCount: number;
  versionJobId: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adsetName: string;
  metaStatus: string | null;
  effectiveStatus: string | null;
  adsManagerHref: string | null;
  startTime: string | null;
  dailyBudget: number | null;
  dailyBudgetSource: "adset" | "campaign" | null;
  landingPages: string[];
  adCount: number;
  activeAdCount: number;
  creativeCount: number;
  firstActiveDate: string | null;
  lastActiveDate: string | null;
  metrics: PerformanceMetrics;
  performanceScore: CreativePerformanceScore;
};

export type BatchAdPerformanceRow = {
  ad: {
    id: string;
    creativeId: string | null;
    metaAdId: string;
    name: string;
    status: string | null;
    effectiveStatus: string | null;
    createdAt: string;
    updatedAt: string;
  };
  creative: {
    id: string;
    metaCreativeId: string;
    type: string | null;
    name: string;
    title: string | null;
    body: string | null;
    imageUrl: string | null;
    thumbnailUrl: string | null;
    landingUrl: string | null;
  } | null;
  firstActiveDate: string | null;
  lastActiveDate: string | null;
  metrics: PerformanceMetrics;
  performanceScore: CreativePerformanceScore;
  spendShare: number | null;
  purchaseShare: number | null;
  isWinner: boolean;
};

export type BatchAdSetPerformanceDetail = {
  adSet: {
    id: string;
    campaignId: string | null;
    metaAdsetId: string;
    name: string;
    optimizationGoal: string | null;
    billingEvent: string | null;
    status: string | null;
    effectiveStatus: string | null;
    createdAt: string;
    updatedAt: string;
  };
  campaign: {
    id: string;
    metaCampaignId: string;
    name: string;
    status: string | null;
    effectiveStatus: string | null;
  } | null;
  batchContext: {
    batchId: string;
    batchName: string;
    path: string;
    sourceFolderLabel: string | null;
    driveHref: string | null;
    status: BatchPerformanceStatus;
    versionNumber: number | null;
    versionLabel: string | null;
    versionCount: number;
    adsManagerHref: string | null;
    siblingVersions: Array<{
      adsetId: string;
      adsetName: string;
      versionNumber: number | null;
      versionLabel: string | null;
      status: BatchPerformanceStatus;
    }>;
  } | null;
  landingPages: string[];
  firstActiveDate: string | null;
  lastActiveDate: string | null;
  metrics: PerformanceMetrics;
  performanceScore: CreativePerformanceScore;
  ads: BatchAdPerformanceRow[];
};

export type BatchPerformanceTotals = {
  batchCount: number;
  uniqueBatchCount: number;
  adCount: number;
  activeAdCount: number;
  creativeCount: number;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  linkClicks: number;
  outboundClicks: number;
  purchases: number;
  purchaseValue: number;
  video3sViews: number;
  thruplays: number;
  roas: number | null;
  cpa: number | null;
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
  frequency: number | null;
  hookRate: number | null;
  holdRate: number | null;
  outboundCvr: number | null;
};

/** One linked Meta ad set of a Drive batch, before insights/metadata are attached. */
export type ExpandedBatchAdSetCandidate = Pick<
  BatchPerformanceItem,
  | "rowKey"
  | "batchId"
  | "adsetId"
  | "metaAdsetId"
  | "sourceFolderId"
  | "sourceFolderLabel"
  | "batchName"
  | "path"
  | "status"
  | "driveHref"
  | "modifiedTime"
  | "checkedAt"
  | "versionNumber"
  | "versionLabel"
  | "versionCount"
  | "versionJobId"
  | "campaignName"
  | "adsetName"
  | "metaStatus"
  | "effectiveStatus"
  | "adsManagerHref"
  | "startTime"
>;

type BatchVersion = NonNullable<BatchOverviewItem["versions"]>[number];

export function buildAdsManagerAdSetHref(metaAccountId: string | null | undefined, metaAdsetId: string | null | undefined) {
  if (!metaAccountId || !metaAdsetId) return null;
  return `https://adsmanager.facebook.com/adsmanager/manage/adsets?${new URLSearchParams({
    act: metaAccountId.replace(/^act_/, ""),
    selected_adset_ids: metaAdsetId
  })}`;
}

function pickPreferredVersion(current: BatchVersion, candidate: BatchVersion) {
  const currentCompleted = current.uploadStatus === "completed";
  const candidateCompleted = candidate.uploadStatus === "completed";
  if (currentCompleted !== candidateCompleted) return candidateCompleted ? candidate : current;
  return candidate.createdAt.localeCompare(current.createdAt) > 0 ? candidate : current;
}

/**
 * Expands every Drive batch into one row per linked Meta ad set. All launched versions are kept
 * (versions usually differ by landing page), deduplicated by ad set id; the Drive-name match is
 * added when it points to an ad set no version already covers.
 */
export function expandBatchOverviewVersions(items: BatchOverviewItem[]): ExpandedBatchAdSetCandidate[] {
  const rows: ExpandedBatchAdSetCandidate[] = [];

  for (const item of items) {
    const versionsByAdset = new Map<string, BatchVersion>();
    for (const version of item.versions ?? []) {
      if (!version.adsetId) continue;
      const existing = versionsByAdset.get(version.adsetId);
      versionsByAdset.set(version.adsetId, existing ? pickPreferredVersion(existing, version) : version);
    }

    const versions = Array.from(versionsByAdset.values()).sort(
      (left, right) => left.variantNumber - right.variantNumber || left.createdAt.localeCompare(right.createdAt)
    );
    const match = item.match?.id && item.status !== "missing" && !versionsByAdset.has(item.match.id) ? item.match : null;
    const versionCount = versions.length + (match ? 1 : 0);
    if (versionCount === 0) continue;

    const base = {
      batchId: item.id,
      sourceFolderId: item.sourceFolderId,
      sourceFolderLabel: item.sourceFolderLabel,
      batchName: item.name,
      path: item.path,
      driveHref: item.webViewLink,
      modifiedTime: item.modifiedTime,
      checkedAt: item.checkedAt,
      versionCount
    };

    if (match && item.status !== "missing") {
      rows.push({
        ...base,
        rowKey: `${item.id}:${match.id}`,
        adsetId: match.id,
        metaAdsetId: null,
        status: item.status,
        versionNumber: null,
        versionLabel: null,
        versionJobId: null,
        campaignName: null,
        adsetName: match.name,
        metaStatus: match.status,
        effectiveStatus: match.effectiveStatus,
        adsManagerHref: match.href,
        startTime: match.startTime ?? null
      });
    }

    for (const version of versions) {
      const adsetId = version.adsetId!;
      // A version without its own Meta state only inherits the batch status when it is the matched ad set.
      const inheritedStatus: BatchPerformanceStatus =
        item.match?.id === adsetId && item.status !== "missing" ? item.status : "found";
      rows.push({
        ...base,
        rowKey: `${item.id}:${adsetId}`,
        adsetId,
        metaAdsetId: version.metaAdsetId,
        status: version.metaStatus ?? inheritedStatus,
        versionNumber: version.variantNumber,
        versionLabel: version.variantLabel,
        versionJobId: version.id,
        campaignName: version.campaignName || null,
        adsetName: version.name,
        metaStatus: version.configuredStatus,
        effectiveStatus: version.effectiveStatus,
        adsManagerHref: buildAdsManagerAdSetHref(version.metaAccountId, version.metaAdsetId),
        startTime: version.startTime
      });
    }
  }

  return rows;
}

export function buildDateRangeQueryString(dateRange?: InsightDateRange): string {
  if (dateRange?.range === "all") return "?range=all";
  if (!dateRange || dateRange.dateError) return "";
  const params = new URLSearchParams();
  if (dateRange.since) params.set("since", dateRange.since);
  if (dateRange.until) params.set("until", dateRange.until);
  const query = params.toString();
  return query ? `?${query}` : "";
}

export function buildBatchPerformanceDetailHref(clientId: string, adsetId: string, dateRange?: InsightDateRange): string {
  return `/clients/${clientId}/batches/performance/${adsetId}${buildDateRangeQueryString(dateRange)}`;
}

export function buildBatchPerformanceListHref(clientId: string, dateRange?: InsightDateRange): string {
  return `/clients/${clientId}/batches/performance${buildDateRangeQueryString(dateRange)}`;
}

function currencyDigits(currency: string | null | undefined) {
  const code = (currency ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return 2;
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

function parseRawBudget(raw: Record<string, unknown> | null | undefined, divisor: number): number | null {
  if (!raw) return null;
  const minor = Number(raw.daily_budget ?? 0);
  if (!Number.isFinite(minor) || minor <= 0) return null;
  return minor / divisor;
}

export function parseMetaDailyBudget(
  adSetRaw: Record<string, unknown> | null | undefined,
  campaignRaw: Record<string, unknown> | null | undefined,
  currency?: string | null
): { dailyBudget: number | null; dailyBudgetSource: "adset" | "campaign" | null } {
  const divisor = 10 ** currencyDigits(currency);
  const adSetBudget = parseRawBudget(adSetRaw, divisor);
  if (adSetBudget !== null) return { dailyBudget: adSetBudget, dailyBudgetSource: "adset" };
  const campaignBudget = parseRawBudget(campaignRaw, divisor);
  if (campaignBudget !== null) return { dailyBudget: campaignBudget, dailyBudgetSource: "campaign" };
  return { dailyBudget: null, dailyBudgetSource: null };
}

export function isActiveBatchAdSet(
  batch: Pick<BatchPerformanceItem, "status" | "metaStatus" | "effectiveStatus">
): boolean {
  const effective = (batch.effectiveStatus ?? batch.metaStatus ?? "").trim().toUpperCase();
  if (effective) return effective === "ACTIVE";
  return batch.status === "live";
}

export function formatLandingPageShort(url: string): string {
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, "");
    const path = parsed.pathname.replace(/\/$/, "");
    return host ? `${host}${path}` : trimmed;
  } catch {
    return trimmed;
  }
}

function compareWinnerCandidates(
  left: { metrics: PerformanceMetrics; performanceScore: CreativePerformanceScore },
  right: { metrics: PerformanceMetrics; performanceScore: CreativePerformanceScore }
) {
  return (
    right.performanceScore.score - left.performanceScore.score ||
    (right.metrics.roas ?? -1) - (left.metrics.roas ?? -1) ||
    right.metrics.purchases - left.metrics.purchases ||
    right.metrics.spend - left.metrics.spend
  );
}

export function computeAdSharesAndWinner(
  rows: Omit<BatchAdPerformanceRow, "spendShare" | "purchaseShare" | "isWinner">[],
  totalSpend: number,
  totalPurchases: number
): BatchAdPerformanceRow[] {
  let winnerIndex = -1;
  if (rows.length >= 2) {
    rows.forEach((row, index) => {
      if (row.metrics.spend <= 0 || row.performanceScore.score <= 0) return;
      if (winnerIndex === -1 || compareWinnerCandidates(row, rows[winnerIndex]) < 0) winnerIndex = index;
    });
  }

  return rows.map((row, index) => ({
    ...row,
    spendShare: totalSpend > 0 ? (row.metrics.spend / totalSpend) * 100 : null,
    purchaseShare: totalPurchases > 0 ? (row.metrics.purchases / totalPurchases) * 100 : null,
    isWinner: index === winnerIndex
  }));
}

export function summarizeBatchPerformanceTotals(batches: BatchPerformanceItem[]): BatchPerformanceTotals {
  const sums = batches.reduce(
    (total, batch) => ({
      adCount: total.adCount + batch.adCount,
      activeAdCount: total.activeAdCount + batch.activeAdCount,
      creativeCount: total.creativeCount + batch.creativeCount,
      spend: total.spend + batch.metrics.spend,
      impressions: total.impressions + batch.metrics.impressions,
      reach: total.reach + batch.metrics.reach,
      clicks: total.clicks + batch.metrics.clicks,
      linkClicks: total.linkClicks + batch.metrics.linkClicks,
      outboundClicks: total.outboundClicks + batch.metrics.outboundClicks,
      purchases: total.purchases + batch.metrics.purchases,
      purchaseValue: total.purchaseValue + batch.metrics.purchaseValue,
      video3sViews: total.video3sViews + batch.metrics.video3sViews,
      thruplays: total.thruplays + batch.metrics.thruplays
    }),
    {
      adCount: 0,
      activeAdCount: 0,
      creativeCount: 0,
      spend: 0,
      impressions: 0,
      reach: 0,
      clicks: 0,
      linkClicks: 0,
      outboundClicks: 0,
      purchases: 0,
      purchaseValue: 0,
      video3sViews: 0,
      thruplays: 0
    }
  );

  return {
    batchCount: batches.length,
    uniqueBatchCount: new Set(batches.map((batch) => batch.batchId)).size,
    ...sums,
    roas: sums.spend > 0 ? sums.purchaseValue / sums.spend : null,
    cpa: sums.purchases > 0 ? sums.spend / sums.purchases : null,
    ctr: sums.impressions > 0 ? (sums.clicks / sums.impressions) * 100 : null,
    cpc: sums.clicks > 0 ? sums.spend / sums.clicks : null,
    cpm: sums.impressions > 0 ? (sums.spend / sums.impressions) * 1000 : null,
    frequency: sums.reach > 0 ? sums.impressions / sums.reach : null,
    hookRate: sums.impressions > 0 ? (sums.video3sViews / sums.impressions) * 100 : null,
    holdRate: sums.video3sViews > 0 ? (sums.thruplays / sums.video3sViews) * 100 : null,
    outboundCvr: sums.outboundClicks > 0 ? (sums.purchases / sums.outboundClicks) * 100 : null
  };
}
