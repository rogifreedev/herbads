import { Suspense } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { BulkCreativeAnalysisButton } from "@/components/bulk-creative-analysis-button";
import { CreativeDateRangePicker } from "@/components/creative-date-range-picker";
import { CreativeTypeBadge } from "@/components/creative-type-badge";
import { CreativeRankingTable } from "@/components/creative-ranking-table";
import { EmptyState } from "@/components/empty-state";
import { FunnelStageBadge } from "@/components/funnel-stage-badge";
import { MetaAdsTabs } from "@/components/meta-ads-tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { listClientCreativesPage } from "@/lib/creatives";
import { formatCurrency, formatDate, formatDecimal, formatNumber } from "@/lib/metrics";

type SearchParams = Record<string, string | string[] | undefined>;

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function numberParam(value: string | string[] | undefined) {
  const normalized = firstParam(value)?.trim().replace(",", ".");
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function integerParam(value: string | string[] | undefined, fallback = 1) {
  const parsed = Math.floor(numberParam(value) ?? fallback);
  return Math.max(1, parsed);
}

function isDateParam(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function dateParam(value: string | string[] | undefined) {
  const normalized = firstParam(value)?.trim();
  return normalized && isDateParam(normalized) ? normalized : null;
}

function formatDateInput(date: Date) {
  return date.toISOString().slice(0, 10);
}

function dateDaysAgo(days: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days + 1);
  return formatDateInput(date);
}

function resolveDateFilters(searchParams: SearchParams) {
  const isAllRange = firstParam(searchParams.range) === "all";
  const hasExplicitDateRange = Boolean(firstParam(searchParams.since) || firstParam(searchParams.until));
  const since = isAllRange ? null : dateParam(searchParams.since) ?? (hasExplicitDateRange ? null : dateDaysAgo(30));
  const until = isAllRange ? null : dateParam(searchParams.until) ?? (hasExplicitDateRange ? null : formatDateInput(new Date()));
  const dateError = Boolean(since && until && since > until);
  return { since, until, dateError, range: isAllRange ? "all" : null };
}

function dateSearchSuffix(filters: ReturnType<typeof resolveDateFilters>) {
  const params = new URLSearchParams();
  if (filters.range === "all") params.set("range", "all");
  if (filters.since) params.set("since", filters.since);
  if (filters.until) params.set("until", filters.until);
  const query = params.toString();
  return query ? `?${query}` : "";
}

export default async function ClientCreativesPage({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<SearchParams> }) {
  const [{ clientId }, resolvedSearchParams] = await Promise.all([params, searchParams]);
  const [t, tCommon] = await Promise.all([getTranslations("creatives"), getTranslations("common")]);
  const dateFilters = resolveDateFilters(resolvedSearchParams);
  const activeDateRange = dateFilters.dateError ? undefined : dateFilters;
  const rankingPage = integerParam(resolvedSearchParams.rankingPage);
  const pageSize = 12;
  const sort = firstParam(resolvedSearchParams.sort) ?? "spend";
  const serverFilters = {
    query: firstParam(resolvedSearchParams.q) ?? "",
    type: firstParam(resolvedSearchParams.type) ?? "all",
    status: firstParam(resolvedSearchParams.status) ?? "ALL",
    funnel: firstParam(resolvedSearchParams.funnel) ?? "ALL",
    sort: (["score", "spend", "roas", "ctr", "purchases", "cpa", "hookRate", "outboundCvr"].includes(sort) ? sort : "spend") as "score" | "spend" | "roas" | "ctr" | "purchases" | "cpa" | "hookRate" | "outboundCvr",
    minScore: firstParam(resolvedSearchParams.minScore) ?? "",
    minSpend: firstParam(resolvedSearchParams.minSpend) ?? "",
    minRoas: firstParam(resolvedSearchParams.minRoas) ?? "",
    minCtr: firstParam(resolvedSearchParams.minCtr) ?? ""
  };
  // Started once (not awaited) and shared by the streamed header button and content section.
  const creativesPagePromise = listClientCreativesPage(clientId, activeDateRange, {
    page: rankingPage,
    pageSize,
    query: serverFilters.query,
    type: serverFilters.type === "all" ? null : serverFilters.type,
    status: serverFilters.status === "ALL" ? null : serverFilters.status,
    funnel: serverFilters.funnel === "ALL" ? null : serverFilters.funnel,
    sort: serverFilters.sort,
    minScore: numberParam(resolvedSearchParams.minScore),
    minSpend: numberParam(resolvedSearchParams.minSpend),
    minRoas: numberParam(resolvedSearchParams.minRoas),
    minCtr: numberParam(resolvedSearchParams.minCtr)
  });
  const detailHrefSuffix = dateFilters.dateError ? "" : dateSearchSuffix(dateFilters);

  return (
    <div className="space-y-6">
      <div>
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <h2 className="font-heading text-4xl">{t("libraryTitle")}</h2>
            <p className="mt-2 text-sm text-white/60">{t("librarySubtitle")}</p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
            <CreativeDateRangePicker defaultDays={30} />
            <Suspense fallback={<Skeleton className="h-10 w-64 rounded-md" />}>
              <BulkAnalysisHeaderButton clientId={clientId} creativesPagePromise={creativesPagePromise} />
            </Suspense>
          </div>
        </div>
      </div>

      <MetaAdsTabs clientId={clientId} active="creatives" />

      {dateFilters.dateError ? <Alert variant="warning"><AlertDescription>{tCommon("dateRangeError")}</AlertDescription></Alert> : null}

      <Suspense fallback={<CreativesSkeleton />}>
        <CreativesContent
          clientId={clientId}
          creativesPagePromise={creativesPagePromise}
          detailHrefSuffix={detailHrefSuffix}
          rankingPage={rankingPage}
          pageSize={pageSize}
          serverFilters={serverFilters}
        />
      </Suspense>
    </div>
  );
}

type CreativesPageResult = Awaited<ReturnType<typeof listClientCreativesPage>>;
type CreativeServerFilters = {
  query: string;
  type: string;
  status: string;
  funnel: string;
  sort: "score" | "spend" | "roas" | "ctr" | "purchases" | "cpa" | "hookRate" | "outboundCvr";
  minScore: string;
  minSpend: string;
  minRoas: string;
  minCtr: string;
};

async function BulkAnalysisHeaderButton({ clientId, creativesPagePromise }: { clientId: string; creativesPagePromise: Promise<CreativesPageResult> }) {
  const { total } = await creativesPagePromise;
  return <BulkCreativeAnalysisButton clientId={clientId} totalCount={total} />;
}

async function CreativesContent({
  clientId,
  creativesPagePromise,
  detailHrefSuffix,
  rankingPage,
  pageSize,
  serverFilters
}: {
  clientId: string;
  creativesPagePromise: Promise<CreativesPageResult>;
  detailHrefSuffix: string;
  rankingPage: number;
  pageSize: number;
  serverFilters: CreativeServerFilters;
}) {
  const [t, { creatives, total, error }] = await Promise.all([getTranslations("creatives"), creativesPagePromise]);

  return (
    <>
      {error ? (
        <Alert variant="warning"><AlertDescription>{error}</AlertDescription></Alert>
      ) : null}

      <CreativeRankingTable
        clientId={clientId}
        creatives={creatives}
        title={t("rankingTitle")}
        detailHrefSuffix={detailHrefSuffix}
        currentPage={rankingPage}
        pageSize={pageSize}
        serverTotal={total}
        serverFilters={serverFilters}
      />
      <Card className="border-herb-border bg-herb-surface/90">
        <CardHeader>
          <CardTitle>{t("gridTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-3">
          {creatives.length === 0 ? (
            <EmptyState className="col-span-full" title={t("noneSyncedTitle")} description={t("noneSyncedDescription")} />
          ) : null}
          {creatives.map((creative) => (
            <Link key={creative.id} href={`/clients/${clientId}/creatives/${creative.id}${detailHrefSuffix}`} className="group rounded-2xl border border-herb-border bg-black/30 p-4 transition hover:border-primary/60">
              <div className="aspect-[4/5] overflow-hidden rounded-xl bg-[radial-gradient(circle_at_top,rgba(229,31,118,0.2),transparent_45%),#1f2937]">
                {creative.thumbnailUrl || creative.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={creative.thumbnailUrl ?? creative.imageUrl ?? ""} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover transition duration-300 group-hover:scale-105" />
                ) : (
                  <div className="flex h-full items-end p-4">
                    <p className="font-heading text-2xl">{creative.type}</p>
                  </div>
                )}
              </div>
              <div className="mt-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <CreativeTypeBadge type={creative.type} />
                    <FunnelStageBadge stage={creative.funnelStage} />
                    <Badge variant={creative.status === "ACTIVE" ? "success" : "secondary"}>{creative.status}</Badge>
                  </div>
                  <span className="text-xs text-white/45">{t("adCount", { count: creative.adCount })}</span>
                </div>
                <p className="line-clamp-2 font-medium text-white">{creative.name}</p>
                <div className="grid grid-cols-3 gap-2 text-xs text-white/60">
                  <span>{formatCurrency(creative.metrics.spend)}</span>
                  <span>{t("activeSince", { date: formatDate(creative.firstActiveDate) })}</span>
                  <span className="truncate">LP {displayUrl(creative.landingUrl)}</span>
                  <span>Score {creative.performanceScore.score}/100</span>
                  <span>Conv. {formatNumber(creative.metrics.purchases)}</span>
                  <span>Value {formatCurrency(creative.metrics.purchaseValue)}</span>
                  <span>CPA {formatNullableCurrency(creative.metrics.costPerPurchase)}</span>
                  <span>CPC {formatNullableCurrency(creative.metrics.cpc)}</span>
                  <span>CPM {formatNullableCurrency(creative.metrics.cpm)}</span>
                  <span>ROAS {formatDecimal(creative.metrics.roas)}</span>
                </div>
              </div>
            </Link>
          ))}
        </CardContent>
      </Card>
    </>
  );
}

function CreativesSkeleton() {
  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-herb-border bg-card p-6">
        <Skeleton className="h-6 w-48" />
        <div className="mt-6 space-y-3">
          {Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-10 w-full" />)}
        </div>
      </div>
      <div className="rounded-xl border border-herb-border bg-card p-6">
        <Skeleton className="h-6 w-40" />
        <div className="mt-6 grid gap-4 md:grid-cols-3">
          {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="aspect-[4/5] w-full rounded-2xl" />)}
        </div>
      </div>
    </div>
  );
}

function displayUrl(value: string | null) {
  if (!value) return "–";
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return value;
  }
}

function formatNullableCurrency(value: number | null) {
  return value === null ? "–" : formatCurrency(value, 2);
}
