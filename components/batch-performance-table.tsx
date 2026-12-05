"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ColumnDef, VisibilityState } from "@tanstack/react-table";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Clock, ExternalLink, FolderOpen, Loader2, Minus, PauseCircle, Sparkles, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { DataTableColumnHeader } from "@/components/data-table-column-header";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatCurrency, formatDate, formatDecimal, formatNumber, formatPercent } from "@/lib/format";
import type {
  BatchAiAction,
  BatchAiAnalysisResult,
  BatchAiConfidence,
  BatchAiRecommendation
} from "@/lib/batch-performance-ai-rules";
import {
  buildBatchPerformanceDetailHref,
  formatLandingPageShort,
  isActiveBatchAdSet,
  type BatchPerformanceItem,
  type BatchPerformanceStatus,
  type BatchPerformanceTotals
} from "@/lib/batch-performance-helpers";
import type { InsightDateRange } from "@/lib/date-filters";
import type { Translator } from "@/lib/i18n-types";
import { cn } from "@/lib/utils";

type SortKey = "spend" | "dailyBudget" | "score" | "clicks" | "roas" | "cpa" | "ctr" | "purchases" | "hookRate" | "outboundCvr";
type StatusFilter = "ALL" | BatchPerformanceStatus;
type AiActionFilter = "ALL" | BatchAiAction;

const AI_ACTION_ORDER: BatchAiAction[] = ["scale_up", "hold", "scale_down", "pause", "too_early"];
const AI_ACTION_RANK: Record<BatchAiAction, number> = {
  scale_up: 5,
  hold: 4,
  scale_down: 3,
  pause: 2,
  too_early: 1
};

function aiRowClassName(action: BatchAiAction | undefined) {
  if (action === "scale_up") {
    return "bg-emerald-500/10 hover:bg-emerald-500/15 dark:bg-emerald-500/12 dark:hover:bg-emerald-500/20 [&_td:first-child]:border-l-4 [&_td:first-child]:border-l-emerald-500";
  }
  if (action === "hold") {
    return "bg-sky-500/[0.06] hover:bg-sky-500/10 dark:bg-sky-400/10 dark:hover:bg-sky-400/15 [&_td:first-child]:border-l-4 [&_td:first-child]:border-l-sky-500";
  }
  if (action === "scale_down") {
    return "bg-amber-500/10 hover:bg-amber-500/15 dark:bg-amber-500/12 dark:hover:bg-amber-500/20 [&_td:first-child]:border-l-4 [&_td:first-child]:border-l-amber-500";
  }
  if (action === "pause") {
    return "bg-rose-500/10 hover:bg-rose-500/15 dark:bg-rose-500/12 dark:hover:bg-rose-500/20 [&_td:first-child]:border-l-4 [&_td:first-child]:border-l-rose-500";
  }
  if (action === "too_early") {
    return "bg-muted/35 hover:bg-muted/50 [&_td:first-child]:border-l-4 [&_td:first-child]:border-l-muted-foreground/40";
  }
  return undefined;
}

function aiPillClassName(action: BatchAiAction) {
  if (action === "scale_up") return "border-emerald-500/40 bg-emerald-500/15 text-emerald-800 hover:bg-emerald-500/25 dark:text-emerald-200";
  if (action === "hold") return "border-sky-500/40 bg-sky-500/15 text-sky-800 hover:bg-sky-500/25 dark:text-sky-200";
  if (action === "scale_down") return "border-amber-500/40 bg-amber-500/15 text-amber-900 hover:bg-amber-500/25 dark:text-amber-200";
  if (action === "pause") return "border-rose-500/40 bg-rose-500/15 text-rose-800 hover:bg-rose-500/25 dark:text-rose-200";
  return "border-border bg-muted/60 text-muted-foreground hover:bg-muted";
}

function AiActionIcon({ action, className = "h-3.5 w-3.5 shrink-0" }: { action: BatchAiAction; className?: string }) {
  if (action === "scale_up") return <ArrowUpRight className={className} aria-hidden="true" />;
  if (action === "scale_down") return <ArrowDownRight className={className} aria-hidden="true" />;
  if (action === "pause") return <PauseCircle className={className} aria-hidden="true" />;
  if (action === "too_early") return <Clock className={className} aria-hidden="true" />;
  return <Minus className={className} aria-hidden="true" />;
}

function aiActionLabel(action: BatchAiAction, t: Translator) {
  if (action === "scale_up") return t("aiActionScaleUp");
  if (action === "hold") return t("aiActionHold");
  if (action === "scale_down") return t("aiActionScaleDown");
  if (action === "pause") return t("aiActionPause");
  return t("aiActionTooEarly");
}

function aiConfidenceLabel(confidence: BatchAiConfidence, t: Translator) {
  if (confidence === "high") return t("aiConfidenceHigh");
  if (confidence === "low") return t("aiConfidenceLow");
  return t("aiConfidenceMedium");
}

function AiRecommendationCell({
  recommendation,
  batch,
  t
}: {
  recommendation: BatchAiRecommendation | undefined;
  batch: BatchPerformanceItem;
  t: Translator;
}) {
  if (!recommendation) return <span className="text-muted-foreground">{EMPTY}</span>;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex max-w-[168px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-left text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            aiPillClassName(recommendation.action)
          )}
        >
          <AiActionIcon action={recommendation.action} />
          <span className="truncate">{recommendation.headline}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] space-y-2.5 border-herb-border bg-popover p-3.5 text-popover-foreground">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <AiActionIcon action={recommendation.action} className="h-4 w-4 shrink-0" />
            <span>{recommendation.headline}</span>
          </div>
          <Badge variant="outline" className="shrink-0 text-[10px]">
            {t("aiConfidenceLabel", { level: aiConfidenceLabel(recommendation.confidence, t) })}
          </Badge>
        </div>
        <p className="text-xs leading-relaxed text-foreground/90">{recommendation.reason}</p>
        {recommendation.signals.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {recommendation.signals.map((signal) => (
              <Badge key={signal} variant="secondary" className="px-2 py-0.5 text-[10px] font-medium">
                {signal}
              </Badge>
            ))}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-2 text-[11px] text-muted-foreground">
          {recommendation.runningDays !== null ? (
            <span>{t("aiRunningDays", { days: formatNumber(recommendation.runningDays) })}</span>
          ) : null}
          {batch.dailyBudgetSource === "campaign" ? <span>{t("aiCboNote")}</span> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const EMPTY = "–";
const NO_FOLDER = "__none__";
const STATUSES: BatchPerformanceStatus[] = ["live", "scheduled", "found"];
const SORT_LABELS: Record<SortKey, string> = {
  spend: "Spend",
  dailyBudget: "Daily Budget",
  score: "Score",
  clicks: "Klicks",
  roas: "ROAS",
  cpa: "CAC",
  ctr: "CTR",
  purchases: "Purchases",
  hookRate: "Hook Rate",
  outboundCvr: "Outbound CVR"
};
const SORT_KEYS = Object.keys(SORT_LABELS) as SortKey[];

const DEFAULT_COLUMN_VISIBILITY: VisibilityState = {
  ads: false,
  firstActiveDate: false,
  cpc: false,
  reach: false,
  impressions: false,
  outboundClicks: false,
  hookRate: false,
  holdRate: false,
  outboundCvr: false
};

function numericInput(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function formatNullableCurrency(value: number | null) {
  return value === null ? EMPTY : formatCurrency(value, 2);
}

function batchStatusLabel(status: BatchPerformanceStatus, t: Translator) {
  if (status === "live") return t("statusLive");
  if (status === "scheduled") return t("statusScheduled");
  return t("statusFound");
}

function statusVariant(status: BatchPerformanceStatus) {
  if (status === "live") return "success" as const;
  if (status === "scheduled") return "secondary" as const;
  return "warning" as const;
}

function sortValue(batch: BatchPerformanceItem, sort: SortKey) {
  if (sort === "dailyBudget") return batch.dailyBudget ?? -1;
  if (sort === "score") return batch.performanceScore.score;
  if (sort === "clicks") return batch.metrics.clicks;
  if (sort === "roas") return batch.metrics.roas ?? -1;
  if (sort === "ctr") return batch.metrics.ctr ?? -1;
  if (sort === "purchases") return batch.metrics.purchases;
  // Lower CPA is better: rank ascending, batches without CPA last.
  if (sort === "cpa") return batch.metrics.costPerPurchase === null ? Number.NEGATIVE_INFINITY : -batch.metrics.costPerPurchase;
  if (sort === "hookRate") return batch.metrics.hookRate ?? -1;
  if (sort === "outboundCvr") return batch.metrics.outboundCvr ?? -1;
  return batch.metrics.spend;
}

function hasVersion(batch: BatchPerformanceItem) {
  return batch.versionNumber !== null || batch.versionCount > 1;
}

function FilterChip({ active, children, onClick }: { active: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant={active ? "default" : "outline"}
      size="sm"
      className={cn("justify-start", active ? "" : "border-herb-border bg-card text-foreground")}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function FilterDropdown({ label, activeLabel, children, widthClassName = "w-60" }: { label: string; activeLabel?: string; children: ReactNode; widthClassName?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={cn("border-herb-border", activeLabel ? "text-foreground" : "text-muted-foreground")}>
          {label}{activeLabel ? `: ${activeLabel}` : ""}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={cn("max-h-[60vh] overflow-y-auto border-herb-border bg-popover p-2 text-popover-foreground", widthClassName)}>
        <div className="grid gap-2">{children}</div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function VersionBadge({ batch, t }: { batch: BatchPerformanceItem; t: Translator }) {
  if (!hasVersion(batch)) return null;
  const label = batch.versionNumber !== null ? t("versionBadge", { number: batch.versionNumber }) : "Meta";
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <Badge variant={batch.versionNumber !== null ? "default" : "outline"} className="shrink-0 px-2 py-0 text-[11px] font-semibold">
        {label}
      </Badge>
      {batch.versionLabel ? <span className="truncate text-xs text-muted-foreground" title={batch.versionLabel}>{batch.versionLabel}</span> : null}
      {batch.versionCount > 1 ? <span className="shrink-0 text-[11px] text-muted-foreground">/ {formatNumber(batch.versionCount)}</span> : null}
    </span>
  );
}

function LandingPageCell({ batch, t }: { batch: BatchPerformanceItem; t: Translator }) {
  const [primary, ...rest] = batch.landingPages;
  if (!primary) return <span className="text-muted-foreground">{EMPTY}</span>;
  return (
    <div className="min-w-[130px] max-w-[180px]">
      <a
        href={primary}
        target="_blank"
        rel="noreferrer"
        title={primary}
        className="inline-flex max-w-full items-center gap-1 text-xs font-medium text-primary hover:underline"
      >
        <span className="truncate">{formatLandingPageShort(primary)}</span>
        <ExternalLink className="h-3 w-3 shrink-0" />
      </a>
      {rest.length > 0 ? (
        <Badge variant="outline" className="mt-0.5 border-herb-border px-1.5 py-0 text-[10px] text-muted-foreground" title={rest.join("\n")}>
          {t("moreLandingPages", { count: rest.length })}
        </Badge>
      ) : null}
    </div>
  );
}

function buildColumns(
  t: Translator,
  tCreatives: Translator,
  clientId: string,
  dateRange?: InsightDateRange,
  aiRecommendations?: Record<string, BatchAiRecommendation> | null
): ColumnDef<BatchPerformanceItem>[] {
  const detailHref = (batch: BatchPerformanceItem) => buildBatchPerformanceDetailHref(clientId, batch.adsetId, dateRange);
  const numberCell = (value: string, className = "text-foreground") => <span className={cn("whitespace-nowrap tabular-nums", className)}>{value}</span>;
  const aiColumns: ColumnDef<BatchPerformanceItem>[] = aiRecommendations
    ? [
        {
          id: "aiRecommendation",
          accessorFn: (batch) => {
            const rec = aiRecommendations[batch.adsetId];
            return rec ? AI_ACTION_RANK[rec.action] : 0;
          },
          header: ({ column }) => <DataTableColumnHeader column={column} title={t("aiColumn")} />,
          cell: ({ row }) => (
            <AiRecommendationCell
              recommendation={aiRecommendations[row.original.adsetId]}
              batch={row.original}
              t={t}
            />
          ),
          meta: { label: t("aiColumn") }
        }
      ]
    : [];

  return [
    {
      accessorKey: "batchName",
      enableHiding: false,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Batch" />,
      cell: ({ row }) => {
        const batch = row.original;
        const displayTitle = batch.batchName || batch.adsetName;
        const tooltip = [
          displayTitle,
          batch.adsetName && batch.adsetName !== displayTitle ? `Ad Set: ${batch.adsetName}` : null,
          batch.campaignName ? `${t("campaignColumn")}: ${batch.campaignName}` : null
        ]
          .filter(Boolean)
          .join("\n");
        return (
          <div className="min-w-[210px] max-w-[270px]" title={tooltip}>
            <Link href={detailHref(batch)} className="block truncate font-medium text-foreground hover:text-primary hover:underline">
              {displayTitle}
            </Link>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Badge variant={statusVariant(batch.status)} className="px-1.5 py-0 text-[10px]">
                {batchStatusLabel(batch.status, t)}
              </Badge>
              <VersionBadge batch={batch} t={t} />
            </div>
            {batch.campaignName ? (
              <p className="mt-1 truncate text-xs text-muted-foreground">{batch.campaignName}</p>
            ) : null}
          </div>
        );
      },
      meta: { label: "Batch" }
    },
    ...aiColumns,
    {
      id: "score",
      accessorFn: (batch) => batch.performanceScore.score,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Score" />,
      cell: ({ row }) => (
        <div className="whitespace-nowrap">
          <span className="font-heading text-lg tabular-nums text-primary">{row.original.performanceScore.score}</span>
          <span className="ml-0.5 text-[11px] text-muted-foreground">/100</span>
          <p className="text-[11px] text-muted-foreground">Conf. {row.original.performanceScore.confidence}%</p>
        </div>
      ),
      meta: { label: "Score" }
    },
    {
      id: "clicks",
      accessorFn: (batch) => batch.metrics.clicks,
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("clicksColumn")} />,
      cell: ({ row }) => numberCell(formatNumber(row.original.metrics.clicks)),
      meta: { label: t("clicksColumn") }
    },
    {
      id: "ctr",
      accessorFn: (batch) => batch.metrics.ctr ?? -1,
      header: ({ column }) => <DataTableColumnHeader column={column} title="CTR" />,
      cell: ({ row }) => numberCell(formatPercent(row.original.metrics.ctr)),
      meta: { label: "CTR" }
    },
    {
      id: "cpm",
      accessorFn: (batch) => batch.metrics.cpm ?? Number.POSITIVE_INFINITY,
      header: ({ column }) => <DataTableColumnHeader column={column} title="CPM" />,
      cell: ({ row }) => numberCell(formatNullableCurrency(row.original.metrics.cpm)),
      meta: { label: "CPM" }
    },
    {
      id: "spend",
      accessorFn: (batch) => batch.metrics.spend,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Spend" />,
      cell: ({ row }) => numberCell(formatCurrency(row.original.metrics.spend), "font-medium text-foreground"),
      meta: { label: "Spend" }
    },
    {
      id: "purchases",
      accessorFn: (batch) => batch.metrics.purchases,
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("performanceSummaryPurchases")} />,
      cell: ({ row }) => numberCell(formatNumber(row.original.metrics.purchases)),
      meta: { label: t("performanceSummaryPurchases") }
    },
    {
      id: "cpa",
      accessorFn: (batch) => batch.metrics.costPerPurchase ?? Number.POSITIVE_INFINITY,
      header: ({ column }) => <DataTableColumnHeader column={column} title="CAC" />,
      cell: ({ row }) => numberCell(formatNullableCurrency(row.original.metrics.costPerPurchase)),
      meta: { label: "CAC" }
    },
    {
      id: "roas",
      accessorFn: (batch) => batch.metrics.roas ?? -1,
      header: ({ column }) => <DataTableColumnHeader column={column} title="ROAS" />,
      cell: ({ row }) => numberCell(row.original.metrics.roas === null ? EMPTY : formatDecimal(row.original.metrics.roas), "font-medium text-primary"),
      meta: { label: "ROAS" }
    },
    {
      id: "purchaseValue",
      accessorFn: (batch) => batch.metrics.purchaseValue,
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("performanceSummaryRevenue")} />,
      cell: ({ row }) => numberCell(formatCurrency(row.original.metrics.purchaseValue)),
      meta: { label: t("performanceSummaryRevenue") }
    },
    {
      id: "frequency",
      accessorFn: (batch) => batch.metrics.frequency ?? -1,
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("frequencyColumn")} />,
      cell: ({ row }) => numberCell(row.original.metrics.frequency === null ? EMPTY : formatDecimal(row.original.metrics.frequency)),
      meta: { label: t("frequencyColumn") }
    },
    {
      id: "dailyBudget",
      accessorFn: (batch) => batch.dailyBudget ?? -1,
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("dailyBudgetColumn")} />,
      cell: ({ row }) => {
        const { dailyBudget, dailyBudgetSource } = row.original;
        if (dailyBudget === null) return <span className="text-muted-foreground">{EMPTY}</span>;
        return (
          <div className="whitespace-nowrap">
            <span className="tabular-nums text-foreground">
              {formatCurrency(dailyBudget, Number.isInteger(dailyBudget) ? 0 : 2)}
            </span>
            {dailyBudgetSource === "campaign" ? (
              <span className="ml-1 rounded bg-secondary px-1 py-0.5 text-[10px] font-medium text-muted-foreground">CBO</span>
            ) : null}
          </div>
        );
      },
      meta: { label: t("dailyBudgetColumn") }
    },
    {
      id: "landingpage",
      accessorFn: (batch) => batch.landingPages[0] ?? "",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("landingpageColumn")} />,
      cell: ({ row }) => <LandingPageCell batch={row.original} t={t} />,
      meta: { label: t("landingpageColumn") }
    },
    {
      id: "ads",
      accessorFn: (batch) => batch.adCount,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Ads" />,
      cell: ({ row }) => (
        <div className="min-w-[88px] whitespace-nowrap">
          {numberCell(formatNumber(row.original.adCount), "font-medium text-foreground")}
          <p className="text-xs text-muted-foreground">
            {t("activeAdsCount", { active: formatNumber(row.original.activeAdCount), total: formatNumber(row.original.adCount) })}
          </p>
        </div>
      ),
      meta: { label: "Ads" }
    },
    {
      accessorKey: "firstActiveDate",
      header: ({ column }) => <DataTableColumnHeader column={column} title={tCreatives("firstActive")} />,
      cell: ({ row }) => numberCell(row.original.firstActiveDate ? formatDate(row.original.firstActiveDate) : EMPTY),
      meta: { label: tCreatives("firstActive") }
    },
    {
      id: "cpc",
      accessorFn: (batch) => batch.metrics.cpc ?? Number.POSITIVE_INFINITY,
      header: ({ column }) => <DataTableColumnHeader column={column} title="CPC" />,
      cell: ({ row }) => numberCell(formatNullableCurrency(row.original.metrics.cpc)),
      meta: { label: "CPC" }
    },
    {
      id: "reach",
      accessorFn: (batch) => batch.metrics.reach,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Reach" />,
      cell: ({ row }) => numberCell(formatNumber(row.original.metrics.reach)),
      meta: { label: "Reach" }
    },
    {
      id: "impressions",
      accessorFn: (batch) => batch.metrics.impressions,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Impr." />,
      cell: ({ row }) => numberCell(formatNumber(row.original.metrics.impressions)),
      meta: { label: "Impr." }
    },
    {
      id: "outboundClicks",
      accessorFn: (batch) => batch.metrics.outboundClicks,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Outbound Clicks" />,
      cell: ({ row }) => numberCell(formatNumber(row.original.metrics.outboundClicks)),
      meta: { label: "Outbound Clicks" }
    },
    {
      id: "hookRate",
      accessorFn: (batch) => batch.metrics.hookRate ?? -1,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Hook" />,
      cell: ({ row }) => numberCell(formatPercent(row.original.metrics.hookRate)),
      meta: { label: "Hook" }
    },
    {
      id: "holdRate",
      accessorFn: (batch) => batch.metrics.holdRate ?? -1,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Hold" />,
      cell: ({ row }) => numberCell(formatPercent(row.original.metrics.holdRate)),
      meta: { label: "Hold" }
    },
    {
      id: "outboundCvr",
      accessorFn: (batch) => batch.metrics.outboundCvr ?? -1,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Outbound CVR" />,
      cell: ({ row }) => numberCell(formatPercent(row.original.metrics.outboundCvr), "text-primary"),
      meta: { label: "Outbound CVR" }
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      enableHiding: false,
      cell: ({ row }) => {
        const batch = row.original;
        return (
          <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
            {batch.driveHref ? (
              <Button asChild size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-foreground">
                <a href={batch.driveHref} target="_blank" rel="noreferrer" title={`Drive – ${t("folderLink")}`} aria-label={`Drive – ${t("folderLink")}`}>
                  <FolderOpen className="h-3.5 w-3.5" />
                </a>
              </Button>
            ) : null}
            {batch.adsManagerHref ? (
              <Button asChild size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-foreground">
                <a href={batch.adsManagerHref} target="_blank" rel="noreferrer" title={t("openInAdsManager")} aria-label={t("openInAdsManager")}>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </Button>
            ) : null}
            <Button asChild size="sm" variant="default" className="h-8 gap-1 px-2.5 text-xs">
              <Link href={detailHref(batch)}>
                Ads
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </div>
        );
      },
      meta: { label: t("viewAds") }
    }
  ];
}

type BatchPerformanceTableProps = {
  clientId: string;
  batches: BatchPerformanceItem[];
  dateRange?: InsightDateRange;
  pageSize?: number;
};

export function BatchPerformanceTable({ clientId, batches, dateRange, pageSize = 15 }: BatchPerformanceTableProps) {
  const t = useTranslations("batches");
  const tCommon = useTranslations("common");
  const tCreatives = useTranslations("creatives");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [onlyActive, setOnlyActive] = useState(true);
  const [campaign, setCampaign] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [onlyWithSpend, setOnlyWithSpend] = useState(false);
  const [sort, setSort] = useState<SortKey>("spend");
  const [minSpend, setMinSpend] = useState("");
  const [minRoas, setMinRoas] = useState("");
  const [minCtr, setMinCtr] = useState("");
  const analysisScopeKey = `${clientId}:${dateRange?.range ?? ""}:${dateRange?.since ?? ""}:${dateRange?.until ?? ""}`;
  const [aiState, setAiState] = useState<{
    scopeKey: string;
    result: BatchAiAnalysisResult | null;
    actionFilter: AiActionFilter;
    loading: boolean;
    error: string | null;
  }>({ scopeKey: analysisScopeKey, result: null, actionFilter: "ALL", loading: false, error: null });
  const aiAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      aiAbortRef.current?.abort();
      aiAbortRef.current = null;
    };
  }, [analysisScopeKey]);

  const activeAiState = aiState.scopeKey === analysisScopeKey ? aiState : null;
  const aiResult = activeAiState?.result ?? null;
  const aiActionFilter: AiActionFilter = activeAiState?.actionFilter ?? "ALL";
  const aiLoading = activeAiState?.loading ?? false;
  const aiError = activeAiState?.error ?? null;
  const aiRecommendations = aiResult?.recommendations ?? null;

  function setAiActionFilter(next: AiActionFilter | ((current: AiActionFilter) => AiActionFilter)) {
    setAiState((prev) => {
      const current = prev.scopeKey === analysisScopeKey ? prev.actionFilter : "ALL";
      const resolved = typeof next === "function" ? next(current) : next;
      return prev.scopeKey === analysisScopeKey
        ? { ...prev, actionFilter: resolved }
        : { scopeKey: analysisScopeKey, result: null, actionFilter: resolved, loading: false, error: null };
    });
  }

  function clearAiResult() {
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    setAiState({ scopeKey: analysisScopeKey, result: null, actionFilter: "ALL", loading: false, error: null });
  }

  const aiCounts = useMemo(() => {
    const counts: Record<BatchAiAction, number> = { scale_up: 0, hold: 0, scale_down: 0, pause: 0, too_early: 0 };
    if (!aiRecommendations) return counts;
    for (const rec of Object.values(aiRecommendations)) {
      counts[rec.action] += 1;
    }
    return counts;
  }, [aiRecommendations]);

  async function runAiAnalysis() {
    if (aiLoading) return;
    const scope = analysisScopeKey;
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    setAiState((prev) => ({
      scopeKey: scope,
      result: prev.scopeKey === scope ? prev.result : null,
      actionFilter: "ALL",
      loading: true,
      error: null
    }));
    try {
      const response = await fetch(`/api/clients/${encodeURIComponent(clientId)}/batches/performance/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          since: dateRange?.since ?? undefined,
          until: dateRange?.until ?? undefined,
          range: dateRange?.range ?? undefined,
          locale: locale === "it" ? "it" : "de"
        })
      });
      const payload = (await response.json().catch(() => null)) as (BatchAiAnalysisResult & { errorCode?: string }) | null;
      if (aiAbortRef.current !== controller) return;
      if (!response.ok || !payload || !payload.recommendations) {
        const code = payload?.errorCode;
        const message =
          code === "busy"
            ? t("aiErrorBusy")
            : code === "unavailable"
              ? t("aiErrorUnavailable")
              : code === "timeout"
                ? t("aiErrorTimeout")
                : t("aiErrorGeneric");
        setAiState((prev) => ({
          scopeKey: scope,
          result: prev.scopeKey === scope ? prev.result : null,
          actionFilter: "ALL",
          loading: false,
          error: message
        }));
        return;
      }
      setAiState({ scopeKey: scope, result: payload, actionFilter: "ALL", loading: false, error: null });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      if (aiAbortRef.current !== controller) return;
      setAiState((prev) => ({
        scopeKey: scope,
        result: prev.scopeKey === scope ? prev.result : null,
        actionFilter: "ALL",
        loading: false,
        error: t("aiErrorGeneric")
      }));
    } finally {
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
    }
  }

  const queryTokens = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const minSpendValue = numericInput(minSpend);
  const minRoasValue = numericInput(minRoas);
  const minCtrValue = numericInput(minCtr);

  const statusCounts = useMemo(() => batches.reduce<Record<BatchPerformanceStatus, number>>((counts, batch) => {
    counts[batch.status] += 1;
    return counts;
  }, { live: 0, scheduled: 0, found: 0 }), [batches]);

  const activeCount = useMemo(() => batches.filter(isActiveBatchAdSet).length, [batches]);

  const campaignOptions = useMemo(() => {
    const map = new Map<string, number>();
    for (const batch of batches) {
      if (batch.campaignName) map.set(batch.campaignName, (map.get(batch.campaignName) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], locale));
  }, [batches, locale]);

  const folderOptions = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    for (const batch of batches) {
      const key = batch.sourceFolderId ?? NO_FOLDER;
      const entry = map.get(key) ?? { label: batch.sourceFolderLabel ?? t("driveFolderFallback"), count: 0 };
      entry.count += 1;
      map.set(key, entry);
    }
    return [...map.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label, locale));
  }, [batches, locale, t]);

  const filteredRows = useMemo(() => batches
    .filter((batch) => status === "ALL" || batch.status === status)
    .filter((batch) => !onlyActive || isActiveBatchAdSet(batch))
    .filter((batch) => aiActionFilter === "ALL" || aiRecommendations?.[batch.adsetId]?.action === aiActionFilter)
    .filter((batch) => campaign === null || batch.campaignName === campaign)
    .filter((batch) => folder === null || (batch.sourceFolderId ?? NO_FOLDER) === folder)
    .filter((batch) => !onlyWithSpend || batch.metrics.spend > 0)
    .filter((batch) => minSpendValue === null || batch.metrics.spend >= minSpendValue)
    .filter((batch) => minRoasValue === null || (batch.metrics.roas ?? -1) >= minRoasValue)
    .filter((batch) => minCtrValue === null || (batch.metrics.ctr ?? -1) >= minCtrValue)
    .filter((batch) => {
      if (!queryTokens.length) return true;
      const haystack = [batch.batchName, batch.adsetName, batch.campaignName, batch.path, batch.sourceFolderLabel, batch.versionLabel, ...batch.landingPages]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return queryTokens.every((token) => haystack.includes(token));
    })
    .sort((left, right) => sortValue(right, sort) - sortValue(left, sort) || left.batchName.localeCompare(right.batchName, locale) || (left.versionNumber ?? 0) - (right.versionNumber ?? 0)),
  [aiActionFilter, aiRecommendations, batches, campaign, folder, locale, minCtrValue, minRoasValue, minSpendValue, onlyActive, onlyWithSpend, queryTokens, sort, status]);

  const columns = useMemo(
    () => buildColumns(t, tCreatives, clientId, dateRange, aiRecommendations),
    [aiRecommendations, clientId, dateRange, t, tCreatives]
  );
  const getRowClassName = useCallback(
    (batch: BatchPerformanceItem) => (aiRecommendations ? aiRowClassName(aiRecommendations[batch.adsetId]?.action) : undefined),
    [aiRecommendations]
  );
  const hasAdvancedFilters = Boolean(minSpend || minRoas || minCtr);
  const hasFilters = Boolean(query) || status !== "ALL" || !onlyActive || aiActionFilter !== "ALL" || campaign !== null || folder !== null || onlyWithSpend || sort !== "spend" || hasAdvancedFilters;
  const statusLabel = status === "ALL" ? tCommon("all") : batchStatusLabel(status, t);
  const folderLabel = folder === null ? undefined : folderOptions.find(([id]) => id === folder)?.[1].label;

  function selectStatus(nextStatus: StatusFilter) {
    setStatus(nextStatus);
    if (nextStatus === "found") setOnlyActive(false);
  }

  function toggleOnlyActive() {
    setOnlyActive((current) => {
      const next = !current;
      if (next && status === "found") setStatus("ALL");
      return next;
    });
  }

  function resetFilters() {
    setQuery("");
    setStatus("ALL");
    setOnlyActive(true);
    setAiActionFilter("ALL");
    setCampaign(null);
    setFolder(null);
    setOnlyWithSpend(false);
    setSort("spend");
    setMinSpend("");
    setMinRoas("");
    setMinCtr("");
  }

  return (
    <Card className="border-herb-border bg-card text-card-foreground">
      <CardHeader className="pb-3">
        <CardTitle className="text-foreground">Batch Ranking</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {aiError ? (
          <Alert variant="warning">
            <AlertDescription>{aiError}</AlertDescription>
          </Alert>
        ) : null}
        {aiResult ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-herb-border bg-secondary/40 px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                {t("aiSummaryTitle")}
              </span>
              <Button
                type="button"
                size="sm"
                variant={aiActionFilter === "ALL" ? "default" : "outline"}
                className="h-7 px-2.5 text-xs"
                onClick={() => setAiActionFilter("ALL")}
              >
                {tCommon("allWithCount", { count: formatNumber(aiResult.analyzedCount + aiResult.tooEarlyCount) })}
              </Button>
              {AI_ACTION_ORDER.filter((action) => aiCounts[action] > 0).map((action) => (
                <button
                  key={action}
                  type="button"
                  onClick={() => setAiActionFilter((current) => (current === action ? "ALL" : action))}
                  className={cn(
                    "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors",
                    aiPillClassName(action),
                    aiActionFilter === action && "ring-2 ring-ring ring-offset-1 ring-offset-background"
                  )}
                >
                  <AiActionIcon action={action} className="h-3 w-3 shrink-0" />
                  <span>{aiActionLabel(action, t)}</span>
                  <span className="opacity-75">({formatNumber(aiCounts[action])})</span>
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {aiResult.model ? <span className="hidden font-mono text-[11px] sm:inline">{aiResult.model}</span> : null}
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                title={t("aiClear")}
                aria-label={t("aiClear")}
                onClick={clearAiResult}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        ) : null}
        <DataTable
          columns={columns}
          data={filteredRows}
          pageSize={pageSize}
          initialColumnVisibility={DEFAULT_COLUMN_VISIBILITY}
          getRowClassName={getRowClassName}
          minWidthClassName="min-w-[1060px]"
          emptyLabel={batches.length === 0 ? t("emptyNoBatches") : t("emptyFiltered")}
          toolbarLeft={
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("searchPlaceholder")}
              aria-label={t("searchPlaceholder")}
              className="h-9 sm:w-80"
            />
          }
          toolbarActions={
            <>
              <span className="text-xs text-muted-foreground">
                {tCommon("countOfTotal", { filtered: formatNumber(filteredRows.length), total: formatNumber(batches.length) })}
              </span>
              <Button
                type="button"
                size="sm"
                variant={aiResult ? "outline" : "default"}
                disabled={aiLoading || activeCount === 0}
                onClick={runAiAnalysis}
                title={activeCount === 0 ? t("aiNoActiveAdsets") : t("aiAnalyzeTooltip")}
                className={cn("gap-1.5", aiResult ? "border-primary/50 text-primary hover:bg-primary/10" : "")}
              >
                {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
                {aiLoading ? t("aiAnalyzing") : t("aiAnalyze")}
              </Button>
              <FilterDropdown label={tCommon("status")} activeLabel={statusLabel}>
                <FilterChip active={status === "ALL"} onClick={() => selectStatus("ALL")}>{tCommon("allWithCount", { count: formatNumber(batches.length) })}</FilterChip>
                {STATUSES.map((value) => (
                  <FilterChip key={value} active={status === value} onClick={() => selectStatus(value)}>
                    {batchStatusLabel(value, t)} ({formatNumber(statusCounts[value])})
                  </FilterChip>
                ))}
              </FilterDropdown>
              <Button
                type="button"
                size="sm"
                variant={onlyActive ? "default" : "outline"}
                aria-pressed={onlyActive}
                className={onlyActive ? "" : "border-herb-border text-muted-foreground"}
                onClick={toggleOnlyActive}
              >
                {t("onlyActive")} ({formatNumber(activeCount)})
              </Button>
              {campaignOptions.length > 1 ? (
                <FilterDropdown label={t("campaignFilter")} activeLabel={campaign ?? undefined} widthClassName="w-80">
                  <FilterChip active={campaign === null} onClick={() => setCampaign(null)}>{t("allCampaigns")}</FilterChip>
                  {campaignOptions.map(([name, count]) => (
                    <FilterChip key={name} active={campaign === name} onClick={() => setCampaign(name)}>
                      <span className="truncate">{name}</span>
                      <span className="ml-auto pl-2 text-xs opacity-70">{formatNumber(count)}</span>
                    </FilterChip>
                  ))}
                </FilterDropdown>
              ) : null}
              {folderOptions.length > 1 ? (
                <FilterDropdown label={t("folderFilter")} activeLabel={folderLabel} widthClassName="w-72">
                  <FilterChip active={folder === null} onClick={() => setFolder(null)}>{t("allFolders")}</FilterChip>
                  {folderOptions.map(([id, entry]) => (
                    <FilterChip key={id} active={folder === id} onClick={() => setFolder(id)}>
                      <span className="truncate">{entry.label}</span>
                      <span className="ml-auto pl-2 text-xs opacity-70">{formatNumber(entry.count)}</span>
                    </FilterChip>
                  ))}
                </FilterDropdown>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant={onlyWithSpend ? "default" : "outline"}
                aria-pressed={onlyWithSpend}
                className={onlyWithSpend ? "" : "border-herb-border text-muted-foreground"}
                onClick={() => setOnlyWithSpend((value) => !value)}
              >
                {t("onlyWithSpend")}
              </Button>
              <FilterDropdown label={tCommon("sortBy")} activeLabel={SORT_LABELS[sort]} widthClassName="w-52">
                {SORT_KEYS.map((key) => (
                  <FilterChip key={key} active={sort === key} onClick={() => setSort(key)}>{SORT_LABELS[key]}</FilterChip>
                ))}
              </FilterDropdown>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm" className={cn("border-herb-border", hasAdvancedFilters ? "text-foreground" : "text-muted-foreground")}>
                    {hasAdvancedFilters ? tCreatives("valuesActive") : tCreatives("values")}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-[min(92vw,360px)] border-herb-border bg-popover p-4 text-popover-foreground">
                  <DropdownMenuLabel className="p-0">{tCreatives("minimumValues")}</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <div className="grid gap-2">
                    <label className="grid gap-1 text-xs text-muted-foreground">Min. Spend<Input value={minSpend} onChange={(event) => setMinSpend(event.target.value)} inputMode="decimal" placeholder="100" className="h-9" /></label>
                    <label className="grid gap-1 text-xs text-muted-foreground">Min. ROAS<Input value={minRoas} onChange={(event) => setMinRoas(event.target.value)} inputMode="decimal" placeholder="1.5" className="h-9" /></label>
                    <label className="grid gap-1 text-xs text-muted-foreground">Min. CTR<Input value={minCtr} onChange={(event) => setMinCtr(event.target.value)} inputMode="decimal" placeholder="1.0" className="h-9" /></label>
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>
              {hasFilters ? <Button type="button" variant="outline" size="sm" className="border-herb-border" onClick={resetFilters}>Reset</Button> : null}
            </>
          }
        />
      </CardContent>
    </Card>
  );
}

function SummaryCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-herb-border bg-card p-4 text-card-foreground">
      <p className="text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">{label}</p>
      <p className="mt-2 font-heading text-3xl tabular-nums text-foreground">{value}</p>
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function BatchPerformanceSummary({ totals }: { totals: BatchPerformanceTotals }) {
  const t = useTranslations("batches");
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <SummaryCard
        label={t("performanceSummaryBatches")}
        value={formatNumber(totals.batchCount)}
        hint={`${t("performanceSummaryUnique", { count: formatNumber(totals.uniqueBatchCount) })} · ${formatNumber(totals.adCount)} Ads`}
      />
      <SummaryCard label="Spend" value={formatCurrency(totals.spend)} />
      <SummaryCard
        label={t("performanceSummaryRevenue")}
        value={formatCurrency(totals.purchaseValue)}
        hint={`${formatNumber(totals.purchases)} ${t("performanceSummaryPurchases")}`}
      />
      <SummaryCard label="ROAS" value={totals.roas === null ? EMPTY : formatDecimal(totals.roas)} />
      <SummaryCard label={t("performanceSummaryCpa")} value={totals.cpa !== null ? formatCurrency(totals.cpa, 2) : EMPTY} />
      <SummaryCard label={t("performanceSummaryCtr")} value={formatPercent(totals.ctr)} />
      <SummaryCard label={t("performanceSummaryHook")} value={formatPercent(totals.hookRate)} />
      <SummaryCard label="Outbound CVR" value={formatPercent(totals.outboundCvr)} />
    </div>
  );
}
