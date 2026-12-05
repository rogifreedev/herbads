import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft, ExternalLink, FolderOpen } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { BatchAdPerformanceTable } from "@/components/batch-ad-performance-table";
import { CreativeDateRangePicker } from "@/components/creative-date-range-picker";
import { EmptyState } from "@/components/empty-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { buildBatchPerformanceDetailHref, formatLandingPageShort, type BatchAdSetPerformanceDetail, type BatchPerformanceStatus } from "@/lib/batch-performance-helpers";
import type { InsightDateRange } from "@/lib/date-filters";
import { formatCurrency, formatDate, formatDecimal, formatNumber, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

type BatchAdSetPerformanceViewProps = {
  clientId: string;
  detail: BatchAdSetPerformanceDetail | null;
  error: string | null;
  dateRange?: InsightDateRange;
  dateError?: boolean;
  backHref: string;
  backLabel: string;
};

function metaStatusVariant(status: string | null, effectiveStatus: string | null): "success" | "warning" | "destructive" | "outline" {
  const normalized = (effectiveStatus ?? status ?? "").toUpperCase();
  if (normalized === "ACTIVE") return "success";
  if (normalized.includes("PAUSED") || normalized.includes("PENDING") || normalized.includes("LIMITED")) return "warning";
  if (normalized.includes("DISABLED") || normalized.includes("DELETED") || normalized.includes("ARCHIVED") || normalized.includes("REJECTED")) return "destructive";
  return "outline";
}

function isLive(status: string | null, effectiveStatus: string | null) {
  return status === "ACTIVE" || effectiveStatus === "ACTIVE";
}

function versionText(versionNumber: number | null, versionLabel: string | null) {
  const parts = [versionNumber !== null ? `v${versionNumber}` : null, versionLabel].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export async function BatchAdSetPerformanceView({ clientId, detail, error, dateRange, dateError, backHref, backLabel }: BatchAdSetPerformanceViewProps) {
  const t = await getTranslations("batches");
  const tCreatives = await getTranslations("creatives");
  const tCommon = await getTranslations("common");

  const backButton = (
    <Button asChild variant="outline" size="sm" className="border-herb-border">
      <Link href={backHref}>
        <ArrowLeft className="mr-2 h-4 w-4" />
        {backLabel}
      </Link>
    </Button>
  );

  if (!detail) {
    return (
      <div className="space-y-4">
        {backButton}
        <Alert variant="warning">
          <AlertDescription>{error ?? tCreatives("adSetNotFound")}</AlertDescription>
        </Alert>
      </div>
    );
  }

  const { adSet, campaign, batchContext, metrics, performanceScore } = detail;
  const statusLabels: Record<BatchPerformanceStatus, string> = {
    live: t("statusLive"),
    scheduled: t("statusScheduled"),
    found: t("statusFound")
  };
  const currentVersion = batchContext ? versionText(batchContext.versionNumber, batchContext.versionLabel) : null;
  const headline = batchContext?.batchName ?? adSet.name;
  const showAdSetSubline = Boolean(batchContext && batchContext.batchName !== adSet.name);
  const activeAds = detail.ads.filter((row) => isLive(row.ad.status, row.ad.effectiveStatus)).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {backButton}
          <CreativeDateRangePicker defaultDays={30} />
        </div>

        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="min-w-0">
            <div className="mb-3 flex flex-wrap gap-2">
              <Badge variant={metaStatusVariant(adSet.status, adSet.effectiveStatus)}>{adSet.effectiveStatus ?? adSet.status ?? "UNKNOWN"}</Badge>
              {batchContext ? <Badge variant={batchContext.status === "live" ? "success" : batchContext.status === "scheduled" ? "secondary" : "warning"}>{statusLabels[batchContext.status]}</Badge> : null}
              {currentVersion ? <Badge variant="secondary">{currentVersion}</Badge> : null}
              {adSet.optimizationGoal ? <Badge variant="outline">{adSet.optimizationGoal}</Badge> : null}
              {adSet.billingEvent ? <Badge variant="outline">{adSet.billingEvent}</Badge> : null}
            </div>
            <h2 className="max-w-5xl font-heading text-4xl leading-tight text-foreground">{headline}</h2>
            {showAdSetSubline ? <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{adSet.name}</p> : null}
            <p className="mt-1 font-mono text-xs text-muted-foreground">{adSet.metaAdsetId}</p>
            {batchContext?.sourceFolderLabel ? <p className="mt-1 text-xs text-muted-foreground">{batchContext.sourceFolderLabel}</p> : null}
          </div>

          {batchContext?.driveHref || batchContext?.adsManagerHref ? (
            <div className="flex flex-wrap gap-2 xl:justify-end">
              {batchContext.driveHref ? (
                <Button asChild variant="outline" size="sm" className="border-herb-border">
                  <a href={batchContext.driveHref} target="_blank" rel="noopener noreferrer">
                    <FolderOpen className="mr-2 h-4 w-4" />
                    {t("folderLink")}
                  </a>
                </Button>
              ) : null}
              {batchContext.adsManagerHref ? (
                <Button asChild variant="outline" size="sm" className="border-herb-border">
                  <a href={batchContext.adsManagerHref} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="mr-2 h-4 w-4" />
                    {t("openInAdsManager")}
                  </a>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {error ? (
        <Alert variant="warning">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {dateError ? (
        <Alert variant="warning">
          <AlertDescription>{tCommon("dateRangeError")}</AlertDescription>
        </Alert>
      ) : null}

      {batchContext && batchContext.siblingVersions.length > 0 ? (
        <nav aria-label={t("siblingVersions")} className="flex flex-wrap items-center gap-2 rounded-xl border border-herb-border bg-card px-4 py-3">
          <span className="mr-1 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{t("siblingVersions")}</span>
          <span aria-current="page" className="inline-flex items-center gap-2 rounded-full bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground" title={adSet.name}>
            {currentVersion ?? adSet.name}
          </span>
          {batchContext.siblingVersions.map((sibling) => (
            <Link
              key={sibling.adsetId}
              href={buildBatchPerformanceDetailHref(clientId, sibling.adsetId, dateRange)}
              title={sibling.adsetName}
              className="inline-flex items-center gap-2 rounded-full border border-herb-border px-3 py-1 text-xs font-medium text-foreground transition-colors hover:border-primary hover:text-primary"
            >
              <span className="max-w-[220px] truncate">{versionText(sibling.versionNumber, sibling.versionLabel) ?? sibling.adsetName}</span>
              <span className={cn("h-1.5 w-1.5 rounded-full", sibling.status === "live" ? "bg-emerald-500" : sibling.status === "scheduled" ? "bg-amber-500" : "bg-muted-foreground")} aria-label={statusLabels[sibling.status]} />
            </Link>
          ))}
        </nav>
      ) : null}

      <section className="grid gap-3 lg:grid-cols-3">
        <ContextBox label={t("campaignColumn")}>
          <p className="line-clamp-2 font-medium text-foreground">{campaign?.name ?? tCreatives("noCampaignLinked")}</p>
          {campaign?.metaCampaignId ? <p className="mt-1 font-mono text-xs text-muted-foreground">{campaign.metaCampaignId}</p> : null}
        </ContextBox>
        <ContextBox label={t("landingpageColumn")}>
          {detail.landingPages.length > 0 ? (
            <ul className="space-y-1">
              {detail.landingPages.map((url) => (
                <li key={url}>
                  <a href={url} target="_blank" rel="noopener noreferrer" title={url} className="inline-flex max-w-full items-center gap-1.5 text-sm text-primary hover:underline">
                    <span className="truncate">{formatLandingPageShort(url)}</span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">–</p>
          )}
        </ContextBox>
        <ContextBox label="Ads & Sync">
          <p className="font-medium text-foreground">{t("activeAdsCount", { active: formatNumber(activeAds), total: formatNumber(detail.ads.length) })}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {tCreatives("lastSynced")}: {formatDate(adSet.updatedAt)}
          </p>
        </ContextBox>
      </section>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <KpiCard label="Score" value={`${performanceScore.score}/100`} hint={`Conf. ${performanceScore.confidence}%`} highlight />
        <KpiCard label="Spend" value={formatCurrency(metrics.spend, 2)} />
        <KpiCard label={t("performanceSummaryRevenue")} value={formatCurrency(metrics.purchaseValue, 2)} />
        <KpiCard label={t("performanceSummaryPurchases")} value={formatNumber(metrics.purchases)} />
        <KpiCard label="ROAS" value={formatDecimal(metrics.roas)} />
        <KpiCard label="CPA" value={metrics.costPerPurchase !== null ? formatCurrency(metrics.costPerPurchase, 2) : "–"} />
        <KpiCard label="CTR" value={formatPercent(metrics.ctr)} />
        <KpiCard label="Hook Rate" value={formatPercent(metrics.hookRate)} />
        <KpiCard label="Hold Rate" value={formatPercent(metrics.holdRate)} />
        <KpiCard label="Outbound CVR" value={formatPercent(metrics.outboundCvr)} />
      </section>

      <Card className="border-herb-border bg-card">
        <CardHeader>
          <CardTitle>{t("adLevelTitle")}</CardTitle>
          <CardDescription>{t("adLevelDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          {detail.ads.length === 0 ? (
            <EmptyState title={tCreatives("noAdsFound")} description={tCreatives("noAdsFoundDescription")} />
          ) : (
            <BatchAdPerformanceTable clientId={clientId} ads={detail.ads} dateRange={dateRange} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function ContextBox({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-herb-border bg-card p-4">
      <p className="mb-2 text-xs uppercase tracking-[0.18em] text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}

function KpiCard({ label, value, hint, highlight }: { label: string; value: string; hint?: string; highlight?: boolean }) {
  return (
    <div className="rounded-xl border border-herb-border bg-card p-4">
      <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">{label}</p>
      <p className={cn("mt-2 font-heading text-2xl", highlight ? "text-primary" : "text-foreground")}>{value}</p>
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
