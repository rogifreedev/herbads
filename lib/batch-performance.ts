import "server-only";

import { BATCH_CACHE_TAGS } from "@/lib/cache-tags";
import { calculateCreativePerformanceScore } from "@/lib/creative-score";
import type { InsightDateRange } from "@/lib/date-filters";
import { aggregateInsightRows, emptyMetrics, toNumber, type PerformanceMetrics } from "@/lib/metrics";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/service-role";
import { getBatchOverview, withServerCache } from "@/lib/batches";
import {
  computeAdSharesAndWinner,
  expandBatchOverviewVersions,
  parseMetaDailyBudget,
  type BatchAdPerformanceRow,
  type BatchAdSetPerformanceDetail,
  type BatchPerformanceItem,
  type ExpandedBatchAdSetCandidate
} from "@/lib/batch-performance-helpers";

export type {
  BatchAdPerformanceRow,
  BatchAdSetPerformanceDetail,
  BatchPerformanceItem,
  BatchPerformanceStatus,
  BatchPerformanceTotals,
  ExpandedBatchAdSetCandidate
} from "@/lib/batch-performance-helpers";

type RawInsightRow = {
  ad_id: string | null;
  adset_id: string | null;
  creative_id: string | null;
  date: string | null;
  spend: number | string | null;
  impressions: number | null;
  reach: number | null;
  clicks: number | null;
  link_clicks: number | null;
  outbound_clicks?: number | null;
  purchases: number | null;
  purchase_value: number | string | null;
  engagement: number | null;
  video_3s_views: number | null;
  thruplays: number | null;
};

/** Shape returned by both performance RPCs (and rebuilt by the JS fallback). */
type AggregatedInsightRow = {
  spend: number | string | null;
  impressions: number | null;
  reach: number | null;
  clicks: number | null;
  link_clicks: number | null;
  outbound_clicks: number | null;
  purchases: number | null;
  purchase_value: number | string | null;
  engagement: number | null;
  video_3s_views: number | null;
  thruplays: number | null;
  first_active_date: string | null;
  last_active_date: string | null;
};

type AdSetAggregateRow = AggregatedInsightRow & {
  adset_id: string;
  insight_ad_count: number | string | null;
  insight_creative_count: number | string | null;
};

type AdAggregateRow = AggregatedInsightRow & { ad_id: string };

type MetaAdSetRow = {
  id: string;
  ad_account_id?: string | null;
  campaign_id: string | null;
  meta_adset_id: string;
  name: string | null;
  optimization_goal?: string | null;
  billing_event?: string | null;
  status: string | null;
  effective_status: string | null;
  raw?: Record<string, unknown> | null;
  /** Extracted via `raw->>daily_budget` so the full Meta JSONB (targeting etc.) is not transferred. */
  daily_budget?: string | null;
  lifetime_budget?: string | null;
  created_at?: string;
  updated_at?: string;
};

type CampaignRow = {
  id: string;
  meta_campaign_id: string;
  name: string | null;
  status?: string | null;
  effective_status?: string | null;
  raw?: Record<string, unknown> | null;
  daily_budget?: string | null;
  lifetime_budget?: string | null;
};

type AdRow = {
  id: string;
  adset_id: string | null;
  creative_id: string | null;
  meta_ad_id?: string;
  name?: string | null;
  status: string | null;
  effective_status: string | null;
  created_at?: string;
  updated_at?: string;
};

type CreativeRow = {
  id: string;
  meta_creative_id?: string;
  creative_type?: string | null;
  name?: string | null;
  title?: string | null;
  body?: string | null;
  image_url?: string | null;
  thumbnail_url?: string | null;
  landing_url: string | null;
};

type QueryResult = PromiseLike<{ data: unknown[] | null; error: { message: string; code?: string | null } | null }>;
type RangeQuery = { range: (from: number, to: number) => QueryResult };
type RpcError = { message: string; code?: string | null } | null;

const PAGE_SIZE = 1000;
const ID_CHUNK_SIZE = 200;
const INSIGHT_SELECT =
  "ad_id,adset_id,creative_id,date,spend,impressions,reach,clicks,link_clicks,outbound_clicks,purchases,purchase_value,engagement,video_3s_views,thruplays";

function chunk<T>(values: T[], size = ID_CHUNK_SIZE) {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

function unique(values: Array<string | null | undefined>) {
  return Array.from(new Set(values.filter((value): value is string => Boolean(value))));
}

async function fetchAllPages<T>(buildQuery: () => RangeQuery) {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await buildQuery().range(from, from + PAGE_SIZE - 1);
    if (error) {
      const err = new Error(error.message) as Error & { code?: string | null };
      err.code = error.code;
      throw err;
    }
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

/** Runs `fetchChunk` for every chunk of ids and flattens the results (keeps PostgREST URLs short). */
async function fetchInChunks<T>(ids: string[], fetchChunk: (ids: string[]) => Promise<T[]>) {
  const results = await Promise.all(chunk(ids).map(fetchChunk));
  return results.flat();
}

function applyDateRange<T extends { gte: (column: string, value: string) => T; lte: (column: string, value: string) => T }>(
  query: T,
  dateRange?: InsightDateRange
) {
  let scopedQuery = query;
  if (dateRange?.since) scopedQuery = scopedQuery.gte("date", dateRange.since);
  if (dateRange?.until) scopedQuery = scopedQuery.lte("date", dateRange.until);
  return scopedQuery;
}

export function isMissingRpcError(error: RpcError) {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    /could not find the function/i.test(error.message) ||
    /function .* does not exist/i.test(error.message)
  );
}

function isActiveDay(row: RawInsightRow) {
  return toNumber(row.spend) > 0 || toNumber(row.impressions) > 0;
}

/** JS equivalent of the SQL aggregation, used while the RPC migration is not deployed. */
function aggregateRawRows(rows: RawInsightRow[]): AggregatedInsightRow & { insight_ad_count: number; insight_creative_count: number } {
  const metrics = aggregateInsightRows(rows);
  const activeDates = rows.filter(isActiveDay).map((row) => row.date).filter((date): date is string => Boolean(date)).sort();
  return {
    spend: metrics.spend,
    impressions: metrics.impressions,
    reach: metrics.reach,
    clicks: metrics.clicks,
    link_clicks: metrics.linkClicks,
    outbound_clicks: metrics.outboundClicks,
    purchases: metrics.purchases,
    purchase_value: metrics.purchaseValue,
    engagement: metrics.engagement,
    video_3s_views: metrics.video3sViews,
    thruplays: metrics.thruplays,
    first_active_date: activeDates[0] ?? null,
    last_active_date: activeDates[activeDates.length - 1] ?? null,
    insight_ad_count: unique(rows.map((row) => row.ad_id)).length,
    insight_creative_count: unique(rows.map((row) => row.creative_id)).length
  };
}

function groupRows<T>(rows: T[], keySelector: (row: T) => string | null | undefined) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const key = keySelector(row);
    if (!key) continue;
    const group = grouped.get(key);
    if (group) group.push(row);
    else grouped.set(key, [row]);
  }
  return grouped;
}

function metricsFromAggregate(row: AggregatedInsightRow | null | undefined): PerformanceMetrics {
  return row ? aggregateInsightRows([row]) : emptyMetrics;
}

async function fetchRawInsightsForAdSets(clientId: string, adsetIds: string[], dateRange?: InsightDateRange) {
  const supabase = createSupabaseServiceRoleClient();
  return fetchInChunks(adsetIds, (ids) =>
    fetchAllPages<RawInsightRow>(() =>
      applyDateRange(
        supabase.from("creative_insights_daily").select(INSIGHT_SELECT).eq("client_id", clientId).in("adset_id", ids),
        dateRange
      ).order("id")
    )
  );
}

async function fetchAdSetAggregates(clientId: string, adsetIds: string[], dateRange?: InsightDateRange): Promise<AdSetAggregateRow[]> {
  if (adsetIds.length === 0) return [];
  const supabase = createSupabaseServiceRoleClient();
  const chunks = chunk(adsetIds);

  const rpcResults = await Promise.all(
    chunks.map((ids) =>
      supabase.rpc("get_batch_adset_performance", {
        p_client_id: clientId,
        p_adset_ids: ids,
        p_since: dateRange?.since ?? null,
        p_until: dateRange?.until ?? null
      })
    )
  );

  const rpcError = rpcResults.find((result) => result.error)?.error ?? null;
  if (!rpcError) return rpcResults.flatMap((result) => (result.data ?? []) as AdSetAggregateRow[]);
  if (!isMissingRpcError(rpcError)) throw new Error(rpcError.message);

  const rawRows = await fetchRawInsightsForAdSets(clientId, adsetIds, dateRange);
  return Array.from(groupRows(rawRows, (row) => row.adset_id)).map(([adsetId, rows]) => ({
    adset_id: adsetId,
    ...aggregateRawRows(rows)
  }));
}

async function fetchAdAggregates(
  clientId: string,
  adsetId: string,
  dateRange?: InsightDateRange
): Promise<{ adRows: AdAggregateRow[]; adSetRow: AdSetAggregateRow | null }> {
  const supabase = createSupabaseServiceRoleClient();
  const params = {
    p_client_id: clientId,
    p_adset_id: adsetId,
    p_since: dateRange?.since ?? null,
    p_until: dateRange?.until ?? null
  };

  try {
    const [adRows, adSetRows] = await Promise.all([
      fetchAllPages<AdAggregateRow>(() => supabase.rpc("get_adset_ad_performance", params).order("ad_id")),
      fetchAdSetAggregates(clientId, [adsetId], dateRange)
    ]);
    return { adRows, adSetRow: adSetRows[0] ?? null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = typeof error === "object" && error !== null && "code" in error ? (error as { code?: string | null }).code : null;
    if (!isMissingRpcError({ message, code })) throw error;
  }

  const rawRows = await fetchRawInsightsForAdSets(clientId, [adsetId], dateRange);
  const adRows = Array.from(groupRows(rawRows, (row) => row.ad_id)).map(([adId, rows]) => ({
    ad_id: adId,
    ...aggregateRawRows(rows)
  }));
  return { adRows, adSetRow: rawRows.length > 0 ? { adset_id: adsetId, ...aggregateRawRows(rawRows) } : null };
}

async function fetchAdSetsByIds(clientId: string, ids: string[]) {
  const supabase = createSupabaseServiceRoleClient();
  return fetchInChunks(ids, async (chunkIds) => {
    const { data, error } = await supabase
      .from("meta_ad_sets")
      .select("id,ad_account_id,campaign_id,meta_adset_id,name,status,effective_status,daily_budget:raw->>daily_budget,lifetime_budget:raw->>lifetime_budget")
      .eq("client_id", clientId)
      .in("id", chunkIds);
    if (error) throw new Error(error.message);
    return (data ?? []) as MetaAdSetRow[];
  });
}

async function fetchCampaignsByIds(clientId: string, ids: string[]) {
  const supabase = createSupabaseServiceRoleClient();
  return fetchInChunks(ids, async (chunkIds) => {
    const { data, error } = await supabase
      .from("meta_campaigns")
      .select("id,meta_campaign_id,name,daily_budget:raw->>daily_budget,lifetime_budget:raw->>lifetime_budget")
      .eq("client_id", clientId)
      .in("id", chunkIds);
    if (error) throw new Error(error.message);
    return (data ?? []) as CampaignRow[];
  });
}

async function fetchAccountCurrencies(clientId: string) {
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase
    .from("meta_ad_accounts")
    .select("id,currency")
    .eq("client_id", clientId);
  if (error) throw new Error(error.message);
  return new Map(((data ?? []) as Array<{ id: string; currency: string | null }>).map((row) => [row.id, row.currency]));
}

async function fetchAdsByAdSetIds(clientId: string, adsetIds: string[]) {
  const supabase = createSupabaseServiceRoleClient();
  return fetchInChunks(adsetIds, (ids) =>
    fetchAllPages<AdRow>(() =>
      supabase
        .from("meta_ads")
        .select("id,adset_id,creative_id,status,effective_status")
        .eq("client_id", clientId)
        .in("adset_id", ids)
        .order("id")
    )
  );
}

async function fetchCreativeLandingUrls(clientId: string, creativeIds: string[]) {
  const supabase = createSupabaseServiceRoleClient();
  return fetchInChunks(creativeIds, async (ids) => {
    const { data, error } = await supabase.from("creatives").select("id,landing_url").eq("client_id", clientId).in("id", ids);
    if (error) throw new Error(error.message);
    return (data ?? []) as CreativeRow[];
  });
}

function isAdActive(ad: Pick<AdRow, "status" | "effective_status">) {
  return (ad.effective_status ?? ad.status ?? "").trim().toUpperCase() === "ACTIVE";
}

function landingPagesOf(creatives: Array<Pick<CreativeRow, "landing_url"> | null | undefined>) {
  return unique(creatives.map((creative) => creative?.landing_url?.trim())).sort((left, right) => left.localeCompare(right));
}

/** Budget fields as `parseMetaDailyBudget` expects them, from slim selects or a full `raw` row. */
function budgetSource(row: Pick<MetaAdSetRow, "raw" | "daily_budget" | "lifetime_budget"> | null | undefined) {
  if (!row) return null;
  if (row.raw) return row.raw;
  return { daily_budget: row.daily_budget ?? null, lifetime_budget: row.lifetime_budget ?? null };
}

function dateRangeFrom(since: string | null, until: string | null): InsightDateRange | undefined {
  return since || until ? { since, until } : undefined;
}

type FoundBatchPerformanceResult = { batches: BatchPerformanceItem[]; error: string | null };

const listFoundBatchPerformanceCached = withServerCache(
  async (clientId: string, since: string | null, until: string | null) => {
    const result = await listFoundBatchPerformanceUncached(clientId, dateRangeFrom(since, until));
    return { result, cacheable: result.error === null };
  },
  ["batch-performance-list-v1"],
  // BATCH_CACHE_TAGS already contains the metrics tag, so insight syncs invalidate these entries.
  { revalidate: 60, tags: [...BATCH_CACHE_TAGS] }
);

export async function listFoundBatchPerformance(clientId: string, dateRange?: InsightDateRange): Promise<FoundBatchPerformanceResult> {
  return listFoundBatchPerformanceCached(clientId, dateRange?.since ?? null, dateRange?.until ?? null);
}

async function listFoundBatchPerformanceUncached(clientId: string, dateRange?: InsightDateRange): Promise<FoundBatchPerformanceResult> {
  try {
    const overview = await getBatchOverview(clientId);
    const candidates = expandBatchOverviewVersions(overview.items);
    const overviewError = overview.settings?.lastCheckError ?? null;

    if (candidates.length === 0) return { batches: [], error: overviewError };

    const adsetIds = unique(candidates.map((candidate) => candidate.adsetId));
    const [aggregates, adSets, ads, accountCurrencyById] = await Promise.all([
      fetchAdSetAggregates(clientId, adsetIds, dateRange),
      fetchAdSetsByIds(clientId, adsetIds),
      fetchAdsByAdSetIds(clientId, adsetIds),
      fetchAccountCurrencies(clientId)
    ]);

    const [campaigns, creatives] = await Promise.all([
      fetchCampaignsByIds(clientId, unique(adSets.map((row) => row.campaign_id))),
      fetchCreativeLandingUrls(clientId, unique(ads.map((row) => row.creative_id)))
    ]);

    const aggregateByAdSet = new Map(aggregates.map((row) => [row.adset_id, row]));
    const adSetById = new Map(adSets.map((row) => [row.id, row]));
    const campaignById = new Map(campaigns.map((row) => [row.id, row]));
    const creativeById = new Map(creatives.map((row) => [row.id, row]));
    const adsByAdSet = groupRows(ads, (row) => row.adset_id);

    const batches = candidates
      .map((candidate) => buildBatchItem(candidate, {
        aggregate: aggregateByAdSet.get(candidate.adsetId) ?? null,
        adSet: adSetById.get(candidate.adsetId) ?? null,
        campaignById,
        creativeById,
        accountCurrencyById,
        ads: adsByAdSet.get(candidate.adsetId) ?? []
      }))
      .sort(
        (left, right) =>
          right.metrics.spend - left.metrics.spend ||
          left.batchName.localeCompare(right.batchName, "de") ||
          (left.versionNumber ?? 0) - (right.versionNumber ?? 0)
      );

    return { batches, error: overviewError };
  } catch (error) {
    return { batches: [], error: error instanceof Error ? error.message : "Batch Performance konnte nicht geladen werden." };
  }
}

function buildBatchItem(
  candidate: ExpandedBatchAdSetCandidate,
  context: {
    aggregate: AdSetAggregateRow | null;
    adSet: MetaAdSetRow | null;
    campaignById: Map<string, CampaignRow>;
    creativeById: Map<string, CreativeRow>;
    accountCurrencyById: Map<string, string | null>;
    ads: AdRow[];
  }
): BatchPerformanceItem {
  const { aggregate, adSet, ads } = context;
  const campaign = adSet?.campaign_id ? context.campaignById.get(adSet.campaign_id) ?? null : null;
  const currency = adSet?.ad_account_id ? context.accountCurrencyById.get(adSet.ad_account_id) ?? null : null;
  const { dailyBudget, dailyBudgetSource } = parseMetaDailyBudget(budgetSource(adSet), budgetSource(campaign), currency);
  const metrics = metricsFromAggregate(aggregate);
  const creativeIds = unique(ads.map((ad) => ad.creative_id));

  return {
    ...candidate,
    metaAdsetId: candidate.metaAdsetId ?? adSet?.meta_adset_id ?? null,
    campaignId: adSet?.campaign_id ?? null,
    campaignName: candidate.campaignName ?? campaign?.name ?? campaign?.meta_campaign_id ?? null,
    adsetName: candidate.adsetName || adSet?.name || adSet?.meta_adset_id || candidate.adsetId,
    metaStatus: adSet?.status ?? candidate.metaStatus,
    effectiveStatus: adSet?.effective_status ?? candidate.effectiveStatus,
    dailyBudget,
    dailyBudgetSource,
    landingPages: landingPagesOf(creativeIds.map((id) => context.creativeById.get(id))),
    adCount: Math.max(ads.length, toNumber(aggregate?.insight_ad_count)),
    activeAdCount: ads.filter(isAdActive).length,
    creativeCount: Math.max(creativeIds.length, toNumber(aggregate?.insight_creative_count)),
    firstActiveDate: aggregate?.first_active_date ?? null,
    lastActiveDate: aggregate?.last_active_date ?? null,
    metrics,
    performanceScore: calculateCreativePerformanceScore(metrics)
  };
}

async function loadBatchContext(clientId: string, adSetId: string): Promise<BatchAdSetPerformanceDetail["batchContext"]> {
  try {
    const overview = await getBatchOverview(clientId);
    const candidates = expandBatchOverviewVersions(overview.items);
    const current = candidates.find((candidate) => candidate.adsetId === adSetId);
    if (!current) return null;

    return {
      batchId: current.batchId,
      batchName: current.batchName,
      path: current.path,
      sourceFolderLabel: current.sourceFolderLabel,
      driveHref: current.driveHref,
      status: current.status,
      versionNumber: current.versionNumber,
      versionLabel: current.versionLabel,
      versionCount: current.versionCount,
      adsManagerHref: current.adsManagerHref,
      siblingVersions: candidates
        .filter((candidate) => candidate.batchId === current.batchId && candidate.adsetId !== adSetId)
        .sort((left, right) => (left.versionNumber ?? 0) - (right.versionNumber ?? 0))
        .map((candidate) => ({
          adsetId: candidate.adsetId,
          adsetName: candidate.adsetName,
          versionNumber: candidate.versionNumber,
          versionLabel: candidate.versionLabel,
          status: candidate.status
        }))
    };
  } catch {
    // Missing batch settings / Drive snapshots must never break the ad set drilldown.
    return null;
  }
}

type BatchAdSetPerformanceResult = { detail: BatchAdSetPerformanceDetail | null; error: string | null };

const getBatchAdSetPerformanceCached = withServerCache(
  async (clientId: string, adSetId: string, since: string | null, until: string | null) => {
    const result = await getBatchAdSetPerformanceUncached(clientId, adSetId, dateRangeFrom(since, until));
    return { result, cacheable: result.error === null };
  },
  ["batch-adset-performance-v1"],
  // BATCH_CACHE_TAGS already contains the metrics tag, so insight syncs invalidate these entries.
  { revalidate: 60, tags: [...BATCH_CACHE_TAGS] }
);

export async function getBatchAdSetPerformance(
  clientId: string,
  adSetId: string,
  dateRange?: InsightDateRange
): Promise<BatchAdSetPerformanceResult> {
  return getBatchAdSetPerformanceCached(clientId, adSetId, dateRange?.since ?? null, dateRange?.until ?? null);
}

async function getBatchAdSetPerformanceUncached(
  clientId: string,
  adSetId: string,
  dateRange?: InsightDateRange
): Promise<BatchAdSetPerformanceResult> {
  try {
    const supabase = createSupabaseServiceRoleClient();
    const { data: adSetData, error: adSetError } = await supabase
      .from("meta_ad_sets")
      .select("id,campaign_id,meta_adset_id,name,optimization_goal,billing_event,status,effective_status,created_at,updated_at")
      .eq("client_id", clientId)
      .eq("id", adSetId)
      .maybeSingle();

    if (adSetError) return { detail: null, error: adSetError.message };
    if (!adSetData) return { detail: null, error: "Ad Set wurde nicht gefunden." };
    const adSetRow = adSetData as Required<MetaAdSetRow>;

    const [campaignResult, adRows, insights, batchContext] = await Promise.all([
      adSetRow.campaign_id
        ? supabase
            .from("meta_campaigns")
            .select("id,meta_campaign_id,name,status,effective_status")
            .eq("client_id", clientId)
            .eq("id", adSetRow.campaign_id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      fetchAllPages<Required<AdRow>>(() =>
        supabase
          .from("meta_ads")
          .select("id,adset_id,creative_id,meta_ad_id,name,status,effective_status,created_at,updated_at")
          .eq("client_id", clientId)
          .eq("adset_id", adSetId)
          .order("id")
      ),
      fetchAdAggregates(clientId, adSetId, dateRange),
      loadBatchContext(clientId, adSetId)
    ]);

    if (campaignResult.error) return { detail: null, error: campaignResult.error.message };

    const creativeIds = unique(adRows.map((row) => row.creative_id));
    const creativeRows = await fetchInChunks(creativeIds, async (ids) => {
      const { data, error } = await supabase
        .from("creatives")
        .select("id,meta_creative_id,creative_type,name,title,body,image_url,thumbnail_url,landing_url")
        .eq("client_id", clientId)
        .in("id", ids);
      if (error) throw new Error(error.message);
      return (data ?? []) as Required<CreativeRow>[];
    });

    const creativeById = new Map(creativeRows.map((row) => [row.id, row]));
    const insightByAd = new Map(insights.adRows.map((row) => [row.ad_id, row]));

    // Ad set totals include insight rows without ad_id; fall back to summing ad rows if needed.
    const adSetMetrics = insights.adSetRow
      ? metricsFromAggregate(insights.adSetRow)
      : insights.adRows.length > 0
        ? aggregateInsightRows(insights.adRows)
        : emptyMetrics;
    const adSetDates = insights.adSetRow ?? {
      first_active_date: insights.adRows.map((row) => row.first_active_date).filter((date): date is string => Boolean(date)).sort()[0] ?? null,
      last_active_date: insights.adRows.map((row) => row.last_active_date).filter((date): date is string => Boolean(date)).sort().at(-1) ?? null
    };

    const baseRows: Omit<BatchAdPerformanceRow, "spendShare" | "purchaseShare" | "isWinner">[] = adRows.map((row) => {
      const insight = insightByAd.get(row.id) ?? null;
      const creative = row.creative_id ? creativeById.get(row.creative_id) ?? null : null;
      const metrics = metricsFromAggregate(insight);
      return {
        ad: {
          id: row.id,
          creativeId: row.creative_id,
          metaAdId: row.meta_ad_id,
          name: row.name ?? row.meta_ad_id,
          status: row.status,
          effectiveStatus: row.effective_status,
          createdAt: row.created_at,
          updatedAt: row.updated_at
        },
        creative: creative
          ? {
              id: creative.id,
              metaCreativeId: creative.meta_creative_id,
              type: creative.creative_type,
              name: creative.name ?? creative.title ?? creative.meta_creative_id,
              title: creative.title,
              body: creative.body,
              imageUrl: creative.image_url,
              thumbnailUrl: creative.thumbnail_url,
              landingUrl: creative.landing_url
            }
          : null,
        firstActiveDate: insight?.first_active_date ?? null,
        lastActiveDate: insight?.last_active_date ?? null,
        metrics,
        performanceScore: calculateCreativePerformanceScore(metrics)
      };
    });

    const ads = computeAdSharesAndWinner(baseRows, adSetMetrics.spend, adSetMetrics.purchases).sort(
      (left, right) =>
        right.metrics.spend - left.metrics.spend ||
        Number(right.isWinner) - Number(left.isWinner) ||
        left.ad.name.localeCompare(right.ad.name, "de")
    );

    const campaignRow = campaignResult.data as Required<CampaignRow> | null;

    return {
      detail: {
        adSet: {
          id: adSetRow.id,
          campaignId: adSetRow.campaign_id,
          metaAdsetId: adSetRow.meta_adset_id,
          name: adSetRow.name ?? adSetRow.meta_adset_id,
          optimizationGoal: adSetRow.optimization_goal,
          billingEvent: adSetRow.billing_event,
          status: adSetRow.status,
          effectiveStatus: adSetRow.effective_status,
          createdAt: adSetRow.created_at,
          updatedAt: adSetRow.updated_at
        },
        campaign: campaignRow
          ? {
              id: campaignRow.id,
              metaCampaignId: campaignRow.meta_campaign_id,
              name: campaignRow.name ?? campaignRow.meta_campaign_id,
              status: campaignRow.status,
              effectiveStatus: campaignRow.effective_status
            }
          : null,
        batchContext,
        landingPages: landingPagesOf(creativeRows),
        firstActiveDate: adSetDates.first_active_date,
        lastActiveDate: adSetDates.last_active_date,
        metrics: adSetMetrics,
        performanceScore: calculateCreativePerformanceScore(adSetMetrics),
        ads
      },
      error: null
    };
  } catch (error) {
    return { detail: null, error: error instanceof Error ? error.message : "Ad Set Performance konnte nicht geladen werden." };
  }
}
