"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { ExternalLink, ImageIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { CreativeTypeBadge } from "@/components/creative-type-badge";
import { DataTableColumnHeader } from "@/components/data-table-column-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { buildDateRangeQueryString, formatLandingPageShort, type BatchAdPerformanceRow } from "@/lib/batch-performance-helpers";
import type { InsightDateRange } from "@/lib/date-filters";
import { formatCurrency, formatDate, formatDecimal, formatNumber, formatPercent } from "@/lib/format";
import type { Translator } from "@/lib/i18n-types";

type SortKey = "spend" | "score" | "roas" | "cpa" | "ctr" | "purchases" | "hookRate" | "outboundCvr" | "impressions";

const SORT_LABELS: Record<SortKey, string> = {
  spend: "Spend",
  score: "Score",
  roas: "ROAS",
  cpa: "CPA",
  ctr: "CTR",
  purchases: "Purchases",
  hookRate: "Hook Rate",
  outboundCvr: "Outbound CVR",
  impressions: "Impressions"
};

const SORT_KEYS = Object.keys(SORT_LABELS) as SortKey[];

function adStatus(row: BatchAdPerformanceRow) {
  return (row.ad.effectiveStatus ?? row.ad.status ?? "UNKNOWN").toUpperCase();
}

function creativeFormat(row: BatchAdPerformanceRow) {
  return (row.creative?.type ?? "UNKNOWN").toUpperCase();
}

function statusVariant(status: string): "success" | "warning" | "destructive" | "outline" {
  if (status === "ACTIVE") return "success";
  if (status.includes("PAUSED") || status.includes("PENDING") || status.includes("LIMITED")) return "warning";
  if (status.includes("DISABLED") || status.includes("DELETED") || status.includes("ARCHIVED") || status.includes("REJECTED")) return "destructive";
  return "outline";
}

function nullableCurrency(value: number | null) {
  return value !== null ? formatCurrency(value, 2) : "–";
}

function sortValue(row: BatchAdPerformanceRow, sort: SortKey) {
  const { metrics } = row;
  if (sort === "score") return row.performanceScore.score;
  if (sort === "roas") return metrics.roas ?? -1;
  // Lower CPA is better: invert so the descending sort puts the cheapest first, ads without CPA last.
  if (sort === "cpa") return metrics.costPerPurchase === null ? Number.NEGATIVE_INFINITY : -metrics.costPerPurchase;
  if (sort === "ctr") return metrics.ctr ?? -1;
  if (sort === "purchases") return metrics.purchases;
  if (sort === "hookRate") return metrics.hookRate ?? -1;
  if (sort === "outboundCvr") return metrics.outboundCvr ?? -1;
  if (sort === "impressions") return metrics.impressions;
  return metrics.spend;
}

function FilterChip({ active, children, onClick }: { active: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <Button type="button" variant={active ? "default" : "outline"} size="sm" className={active ? "justify-start" : "justify-start border-herb-border"} onClick={onClick}>
      {children}
    </Button>
  );
}

function FilterDropdown({ label, activeLabel, children }: { label: string; activeLabel?: string; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="border-herb-border">
          {label}
          {activeLabel ? `: ${activeLabel}` : ""}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[60vh] w-56 overflow-y-auto border-herb-border bg-popover p-2 text-popover-foreground">
        <div className="grid gap-2">{children}</div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Metric({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={className ?? "whitespace-nowrap text-foreground"}>{children}</span>;
}

function CreativePlaceholder() {
  return (
    <div className="flex h-16 w-12 shrink-0 items-center justify-center rounded-lg border border-herb-border bg-muted text-muted-foreground">
      <ImageIcon className="h-5 w-5" />
    </div>
  );
}

function AdCreativeCell({ row, clientId, dateRange, t, tCreatives }: { row: BatchAdPerformanceRow; clientId: string; dateRange?: InsightDateRange; t: Translator; tCreatives: Translator }) {
  const { ad, creative } = row;
  const previewSrc = creative ? creative.thumbnailUrl ?? creative.imageUrl : null;

  return (
    <div className="flex min-w-[340px] items-start gap-3">
      {previewSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={previewSrc} alt="" loading="lazy" decoding="async" className="h-16 w-12 shrink-0 rounded-lg border border-herb-border object-cover" />
      ) : (
        <CreativePlaceholder />
      )}
      <div className="min-w-0 space-y-1">
        <p className="line-clamp-2 font-medium text-foreground">{ad.name}</p>
        <p className="font-mono text-xs text-muted-foreground">{ad.metaAdId}</p>
        {creative ? (
          <Link href={`/clients/${clientId}/creatives/${creative.id}${buildDateRangeQueryString(dateRange)}`} className="line-clamp-1 max-w-[280px] text-xs text-primary hover:underline">
            {creative.name}
          </Link>
        ) : (
          <p className="text-xs text-muted-foreground">{tCreatives("noCreativeLinked")}</p>
        )}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {creative ? <CreativeTypeBadge type={creative.type} /> : null}
          {row.isWinner ? <Badge variant="success">{t("winnerBadge")}</Badge> : null}
        </div>
      </div>
    </div>
  );
}

function buildColumns(clientId: string, dateRange: InsightDateRange | undefined, t: Translator, tCreatives: Translator): ColumnDef<BatchAdPerformanceRow>[] {
  const metricColumn = (
    id: string,
    title: string,
    accessor: (row: BatchAdPerformanceRow) => number,
    render: (row: BatchAdPerformanceRow) => ReactNode
  ): ColumnDef<BatchAdPerformanceRow> => ({
    id,
    accessorFn: accessor,
    header: ({ column }) => <DataTableColumnHeader column={column} title={title} />,
    cell: ({ row }) => render(row.original),
    meta: { label: title }
  });

  return [
    {
      id: "ad",
      accessorFn: (row) => row.ad.name,
      header: ({ column }) => <DataTableColumnHeader column={column} title="Ad & Creative" />,
      cell: ({ row }) => <AdCreativeCell row={row.original} clientId={clientId} dateRange={dateRange} t={t} tCreatives={tCreatives} />,
      enableHiding: false,
      meta: { label: "Ad & Creative" }
    },
    {
      id: "status",
      accessorFn: (row) => adStatus(row),
      header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
      cell: ({ row }) => {
        const status = adStatus(row.original);
        return <Badge variant={statusVariant(status)}>{status}</Badge>;
      },
      meta: { label: "Status" }
    },
    {
      id: "landingpage",
      accessorFn: (row) => row.creative?.landingUrl ?? "",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("landingpageColumn")} />,
      cell: ({ row }) => {
        const url = row.original.creative?.landingUrl;
        if (!url) return <span className="text-muted-foreground">–</span>;
        return (
          <a href={url} target="_blank" rel="noopener noreferrer" title={url} className="inline-flex max-w-[220px] items-center gap-1.5 text-primary hover:underline">
            <span className="truncate">{formatLandingPageShort(url)}</span>
            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
          </a>
        );
      },
      meta: { label: t("landingpageColumn") }
    },
    metricColumn("score", "Score", (row) => row.performanceScore.score, (row) => (
      <div className="whitespace-nowrap">
        <span className="font-heading text-xl text-primary">{row.performanceScore.score}</span>
        <span className="ml-1 text-xs text-muted-foreground">/100</span>
        <p className="mt-1 text-xs text-muted-foreground">Conf. {row.performanceScore.confidence}%</p>
      </div>
    )),
    metricColumn("spend", "Spend", (row) => row.metrics.spend, (row) => (
      <div className="whitespace-nowrap">
        <p className="text-foreground">{formatCurrency(row.metrics.spend, 2)}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t("spendShareColumn")}: {formatPercent(row.spendShare)}</p>
      </div>
    )),
    metricColumn("purchaseValue", "Revenue", (row) => row.metrics.purchaseValue, (row) => <Metric>{formatCurrency(row.metrics.purchaseValue, 2)}</Metric>),
    metricColumn("purchases", "Purchases", (row) => row.metrics.purchases, (row) => (
      <div className="whitespace-nowrap">
        <p className="text-foreground">{formatNumber(row.metrics.purchases)}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t("purchaseShareColumn")}: {formatPercent(row.purchaseShare)}</p>
      </div>
    )),
    metricColumn("roas", "ROAS", (row) => row.metrics.roas ?? -1, (row) => <Metric>{formatDecimal(row.metrics.roas)}</Metric>),
    metricColumn("cpa", "CPA", (row) => row.metrics.costPerPurchase ?? Number.POSITIVE_INFINITY, (row) => <Metric>{nullableCurrency(row.metrics.costPerPurchase)}</Metric>),
    metricColumn("ctr", "CTR", (row) => row.metrics.ctr ?? -1, (row) => <Metric className="whitespace-nowrap text-primary">{formatPercent(row.metrics.ctr)}</Metric>),
    metricColumn("cpc", "CPC", (row) => row.metrics.cpc ?? Number.POSITIVE_INFINITY, (row) => <Metric>{nullableCurrency(row.metrics.cpc)}</Metric>),
    metricColumn("cpm", "CPM", (row) => row.metrics.cpm ?? Number.POSITIVE_INFINITY, (row) => <Metric>{nullableCurrency(row.metrics.cpm)}</Metric>),
    metricColumn("impressions", "Impressions", (row) => row.metrics.impressions, (row) => <Metric>{formatNumber(row.metrics.impressions)}</Metric>),
    metricColumn("reach", "Reach", (row) => row.metrics.reach, (row) => <Metric>{formatNumber(row.metrics.reach)}</Metric>),
    metricColumn("frequency", "Frequency", (row) => row.metrics.frequency ?? -1, (row) => <Metric>{formatDecimal(row.metrics.frequency)}</Metric>),
    metricColumn("outboundClicks", "Outbound Clicks", (row) => row.metrics.outboundClicks, (row) => <Metric>{formatNumber(row.metrics.outboundClicks)}</Metric>),
    metricColumn("hookRate", "Hook Rate", (row) => row.metrics.hookRate ?? -1, (row) => <Metric>{formatPercent(row.metrics.hookRate)}</Metric>),
    metricColumn("holdRate", "Hold Rate", (row) => row.metrics.holdRate ?? -1, (row) => <Metric>{formatPercent(row.metrics.holdRate)}</Metric>),
    metricColumn("outboundCvr", "Outbound CVR", (row) => row.metrics.outboundCvr ?? -1, (row) => <Metric className="whitespace-nowrap text-primary">{formatPercent(row.metrics.outboundCvr)}</Metric>),
    {
      id: "firstActiveDate",
      accessorFn: (row) => row.firstActiveDate ?? "",
      header: ({ column }) => <DataTableColumnHeader column={column} title={tCreatives("firstActive")} />,
      cell: ({ row }) => <Metric className="whitespace-nowrap text-muted-foreground">{formatDate(row.original.firstActiveDate)}</Metric>,
      meta: { label: tCreatives("firstActive") }
    }
  ];
}

export function BatchAdPerformanceTable({ clientId, ads, dateRange, pageSize = 25 }: { clientId: string; ads: BatchAdPerformanceRow[]; dateRange?: InsightDateRange; pageSize?: number }) {
  const t = useTranslations("batches");
  const tCommon = useTranslations("common");
  const tCreatives = useTranslations("creatives");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("ALL");
  const [format, setFormat] = useState("ALL");
  const [onlyWithSpend, setOnlyWithSpend] = useState(false);
  const [sort, setSort] = useState<SortKey>("spend");

  const statusCounts = useMemo(() => countBy(ads, adStatus), [ads]);
  const formatCounts = useMemo(() => countBy(ads, creativeFormat), [ads]);
  const queryTokens = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);

  const filteredRows = useMemo(
    () =>
      ads
        .filter((row) => status === "ALL" || adStatus(row) === status)
        .filter((row) => format === "ALL" || creativeFormat(row) === format)
        .filter((row) => !onlyWithSpend || row.metrics.spend > 0)
        .filter((row) => {
          if (!queryTokens.length) return true;
          const haystack = [row.ad.name, row.ad.metaAdId, row.creative?.name, row.creative?.title, row.creative?.landingUrl]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          return queryTokens.every((token) => haystack.includes(token));
        })
        .sort((left, right) => sortValue(right, sort) - sortValue(left, sort) || left.ad.name.localeCompare(right.ad.name, locale)),
    [ads, format, locale, onlyWithSpend, queryTokens, sort, status]
  );

  const columns = useMemo(() => buildColumns(clientId, dateRange, t, tCreatives), [clientId, dateRange, t, tCreatives]);
  const hasFilters = Boolean(query) || status !== "ALL" || format !== "ALL" || onlyWithSpend || sort !== "spend";

  function resetFilters() {
    setQuery("");
    setStatus("ALL");
    setFormat("ALL");
    setOnlyWithSpend(false);
    setSort("spend");
  }

  return (
    <DataTable
      columns={columns}
      data={filteredRows}
      pageSize={pageSize}
      minWidthClassName="min-w-[2400px]"
      emptyLabel={t("emptyFilteredAds")}
      toolbarLeft={<Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("searchAdsPlaceholder")} className="h-9 sm:w-80" />}
      toolbarActions={
        <>
          <span className="text-xs text-muted-foreground">{tCommon("countOfTotal", { filtered: formatNumber(filteredRows.length), total: formatNumber(ads.length) })}</span>
          <FilterDropdown label={tCommon("status")} activeLabel={status === "ALL" ? tCommon("all") : status}>
            <FilterChip active={status === "ALL"} onClick={() => setStatus("ALL")}>
              {tCommon("allWithCount", { count: formatNumber(ads.length) })}
            </FilterChip>
            {Object.entries(statusCounts).map(([value, count]) => (
              <FilterChip key={value} active={status === value} onClick={() => setStatus(value)}>
                {value} ({formatNumber(count)})
              </FilterChip>
            ))}
          </FilterDropdown>
          <FilterDropdown label={t("formatFilter")} activeLabel={format === "ALL" ? t("allFormats") : format}>
            <FilterChip active={format === "ALL"} onClick={() => setFormat("ALL")}>
              {t("allFormats")} ({formatNumber(ads.length)})
            </FilterChip>
            {Object.entries(formatCounts).map(([value, count]) => (
              <FilterChip key={value} active={format === value} onClick={() => setFormat(value)}>
                {value} ({formatNumber(count)})
              </FilterChip>
            ))}
          </FilterDropdown>
          <Button type="button" variant={onlyWithSpend ? "default" : "outline"} size="sm" className={onlyWithSpend ? "" : "border-herb-border"} aria-pressed={onlyWithSpend} onClick={() => setOnlyWithSpend((value) => !value)}>
            {t("onlyAdsWithSpend")}
          </Button>
          <FilterDropdown label={tCommon("sortBy")} activeLabel={SORT_LABELS[sort]}>
            {SORT_KEYS.map((key) => (
              <FilterChip key={key} active={sort === key} onClick={() => setSort(key)}>
                {SORT_LABELS[key]}
              </FilterChip>
            ))}
          </FilterDropdown>
          {hasFilters ? (
            <Button type="button" variant="outline" size="sm" className="border-herb-border" onClick={resetFilters}>
              Reset
            </Button>
          ) : null}
        </>
      }
    />
  );
}

function countBy(rows: BatchAdPerformanceRow[], key: (row: BatchAdPerformanceRow) => string) {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const value = key(row);
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort((left, right) => right[1] - left[1]));
}
