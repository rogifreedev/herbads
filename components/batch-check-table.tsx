"use client";

import Link from "next/link";
import { Fragment, memo, useDeferredValue, useMemo, useRef, useState } from "react";
import { CalendarClock, ChevronDown, ChevronRight, Copy, ExternalLink, Eye, Loader2, Search, UploadCloud, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { filterBatchCheckRows, indexBatchCheckRows, type BatchCheckEntry } from "@/lib/batch-check-list";
import type { BatchOverviewItem } from "@/lib/batches";
import type { BatchLaunchVersion } from "@/lib/batch-launch-types";
import { formatNumber } from "@/lib/format";

function formatBatchDate(value: string | null, formatter: Intl.DateTimeFormat) {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : formatter.format(date);
}

export function BatchCheckTable({ rows, clientId }: { rows: BatchOverviewItem[]; clientId: string }) {
  const t = useTranslations("batches");
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const input = useRef<HTMLInputElement>(null);
  const entries = useMemo(() => indexBatchCheckRows(rows), [rows]);
  const filtered = useMemo(() => filterBatchCheckRows(entries, deferredQuery), [entries, deferredQuery]);
  const pending = query !== deferredQuery;

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full min-w-0 sm:max-w-md">
          {pending ? (
            <Loader2
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-3 h-4 w-4 animate-spin text-muted-foreground"
            />
          ) : (
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground"
            />
          )}
          <Input
            ref={input}
            role="searchbox"
            aria-label={t("searchBatches")}
            aria-controls="batch-check-results"
            placeholder={t("searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
            }}
            className="pl-9 pr-10"
          />
          {query ? (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="absolute right-1 top-1 h-8 w-8"
              aria-label={t("clearSearch")}
              title={t("clearSearch")}
              onClick={() => {
                setQuery("");
                input.current?.focus();
              }}
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </Button>
          ) : null}
        </div>
        <p role="status" aria-live="polite" aria-atomic="true" className="shrink-0 text-sm text-muted-foreground">
          {t("filteredCount", { visible: formatNumber(filtered.length), total: formatNumber(entries.length) })}
        </p>
      </div>
      <div
        id="batch-check-results"
        aria-busy={pending}
        className="overflow-x-auto rounded-lg border border-herb-border"
      >
        <BatchResults entries={filtered} clientId={clientId} />
      </div>
    </div>
  );
}

const BatchResults = memo(function BatchResults({
  entries,
  clientId
}: {
  entries: BatchCheckEntry[];
  clientId: string;
}) {
  const t = useTranslations("batches");
  const tLaunch = useTranslations("batchLaunch");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const locale = useLocale();
  const dateTime = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        timeZone: "Europe/Berlin",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit"
      }),
    [locale]
  );
  const dateOnly = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }),
    [locale]
  );
  const scheduleDateTime = useMemo(() => new Intl.DateTimeFormat(locale, {
    timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", timeZoneName: "short"
  }), [locale]);
  const statusLabels = { live: t("statusLive"), scheduled: t("statusScheduled"), found: t("statusFoundInactive"), missing: t("statusMissing") };
  const variants = { live: "success", scheduled: "secondary", found: "warning", missing: "destructive" } as const;

  return (
    <Table className="min-w-[1180px]" aria-label="Batch Check">
      <TableHeader className="bg-white/[0.03]">
        <TableRow className="hover:bg-transparent">
          <TableHead className="w-16">{t("numberColumn")}</TableHead>
          <TableHead>Root</TableHead>
          <TableHead>{t("folderColumn")}</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Meta Match</TableHead>
          <TableHead>{t("driveModified")}</TableHead>
          <TableHead>{t("checkedColumn")}</TableHead>
          <TableHead>Drive</TableHead>
          <TableHead>Meta</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {entries.length === 0 ? (
          <TableRow>
            <TableCell colSpan={9} className="h-24 text-center text-muted-foreground">
              {t("emptySearch")}
            </TableCell>
          </TableRow>
        ) : (
          entries.map(({ row, number }) => {
            const matchLabel = row.match ? `Ad Set: ${row.match.name}` : "";
            const rowKey = `${row.sourceFolderId ?? "root"}-${row.id}`;
            const versions = row.versions ?? [];
            const source = versions.find((version) => version.uploadStatus === "completed" && version.metaAdsetId);
            const open = expanded.has(rowKey);
            return (
              <Fragment key={rowKey}>
              <TableRow className="align-top">
                <TableCell className="w-16 whitespace-nowrap tabular-nums text-muted-foreground">{number}</TableCell>
                <TableCell>
                  <Badge variant="outline">{row.sourceFolderLabel ?? t("driveFolderFallback")}</Badge>
                </TableCell>
                <TableCell>
                  <p className="line-clamp-2 min-w-[260px] font-medium text-white">{row.name}</p>
                  {row.path !== row.name ? <p className="mt-1 line-clamp-1 text-xs text-white/45">{row.path}</p> : null}
                  <p className="mt-1 font-mono text-xs text-white/40">{row.id}</p>
                  {versions.length ? (
                    <Button type="button" variant="ghost" size="sm" className="mt-2 h-8 px-1 text-primary"
                      aria-expanded={open} aria-controls={`versions-${rowKey}`}
                      onClick={() => setExpanded((current) => { const next = new Set(current); if (open) next.delete(rowKey); else next.add(rowKey); return next; })}>
                      {open ? <ChevronDown className="mr-1 h-4 w-4" /> : <ChevronRight className="mr-1 h-4 w-4" />}
                      {t("versionCount", { count: versions.length })}
                    </Button>
                  ) : null}
                </TableCell>
                <TableCell>
                  <Badge variant={variants[row.status]}>{statusLabels[row.status]}</Badge>
                  {row.status === "scheduled" && row.match?.startTime ? (
                    <p className="mt-2 flex min-w-40 items-start gap-1.5 text-xs text-muted-foreground">
                      <CalendarClock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                      <time dateTime={row.match.startTime}>{t("scheduledStart", { date: formatBatchDate(row.match.startTime, scheduleDateTime) })}</time>
                    </p>
                  ) : null}
                </TableCell>
                <TableCell>
                  {row.match ? (
                    row.match.href ? (
                      <Link
                        href={row.match.href}
                        className="line-clamp-2 max-w-[360px] font-medium text-primary hover:text-white"
                      >
                        {matchLabel}
                      </Link>
                    ) : (
                      <span className="line-clamp-2 max-w-[360px] text-white/75">{matchLabel}</span>
                    )
                  ) : (
                    <span className="text-white/45">-</span>
                  )}
                  {row.match ? (
                    <p className="mt-1 text-xs text-white/40">
                      {t("statusLine", { status: row.match.effectiveStatus ?? row.match.status ?? "-" })}
                    </p>
                  ) : null}
                </TableCell>
                <TableCell className="text-white/60">{formatBatchDate(row.modifiedTime, dateOnly)}</TableCell>
                <TableCell className="text-white/60">{formatBatchDate(row.checkedAt, dateTime)}</TableCell>
                <TableCell>
                  {row.webViewLink ? (
                    <Button asChild variant="outline" size="sm" className="border-herb-border">
                      <Link href={row.webViewLink} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="mr-2 h-4 w-4" />
                        {t("open")}
                      </Link>
                    </Button>
                  ) : (
                    <span className="text-white/45">-</span>
                  )}
                </TableCell>
                <TableCell>
                  {source ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href={`/clients/${clientId}/batches/create?${new URLSearchParams({ folderId: row.id, sourceJobId: source.id })}`}>
                        <Copy className="mr-2 h-4 w-4" />{tLaunch("createVariant")}
                      </Link>
                    </Button>
                  ) : row.status === "missing" && !versions.length ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href={`/clients/${clientId}/batches/create?folderId=${encodeURIComponent(row.id)}`}>
                        <UploadCloud className="mr-2 h-4 w-4" />
                        {tLaunch("create")}
                      </Link>
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
              {open ? <TableRow className="hover:bg-transparent"><TableCell colSpan={9} className="bg-muted/30 p-0">
                <div id={`versions-${rowKey}`} className="px-4 py-3">
                  <BatchVersions versions={versions} clientId={clientId} dateTime={scheduleDateTime} />
                </div>
              </TableCell></TableRow> : null}
              </Fragment>
            );
          })
        )}
      </TableBody>
    </Table>
  );
});

function BatchVersions({ versions, clientId, dateTime }: { versions: BatchLaunchVersion[]; clientId: string; dateTime: Intl.DateTimeFormat }) {
  const t = useTranslations("batches");
  const launch = useTranslations("batchLaunch");
  const uploads = useTranslations("batchUploads");
  const statusLabels = { live: t("statusLive"), scheduled: t("statusScheduled"), found: t("statusFoundInactive") };
  return <Table aria-label={t("versions")} className="min-w-[800px]">
    <TableHeader><TableRow>
      <TableHead>{t("versions")}</TableHead><TableHead>{launch("account")} / {launch("campaign")}</TableHead>
      <TableHead>{uploads("status")}</TableHead><TableHead>{uploads("progress")}</TableHead><TableHead className="text-right">{uploads("actions")}</TableHead>
    </TableRow></TableHeader>
    <TableBody>{versions.map((version) => {
      const params = new URLSearchParams({ folderId: version.folderId, jobId: version.id });
      const state = version.uploadStatus === "completed" ? version.metaStatus : null;
      const progress = version.fileCount + version.adCount;
      const progressText = launch("progress", { ads: version.adsDone, total: version.adCount, files: version.filesDone, fileTotal: version.fileCount });
      return <TableRow key={version.id} className="align-top">
        <TableCell className="max-w-sm"><div className="flex items-start gap-2"><Badge variant="outline">V{version.variantNumber}</Badge>
          <Link className="break-words font-medium text-foreground hover:text-primary" href={`/clients/${clientId}/batches/create?${params}`}>{version.name}</Link></div>
          <time className="mt-1 block text-xs text-muted-foreground" dateTime={version.createdAt}>{formatBatchDate(version.createdAt, dateTime)}</time>
        </TableCell>
        <TableCell className="max-w-xs break-words"><p>{version.accountName}</p><p className="mt-1 text-xs text-muted-foreground">{version.campaignName}</p></TableCell>
        <TableCell className="max-w-sm"><Badge variant={state === "live" ? "success" : ["failed", "review", "cancelled"].includes(version.uploadStatus) ? "warning" : "secondary"}>
          {state ? statusLabels[state] : version.uploadStatus === "completed" ? uploads("completed") : launch(`status.${version.uploadStatus}`)}
        </Badge>
          {state === "scheduled" && version.startTime ? <p className="mt-1 text-xs text-muted-foreground">{t("scheduledStart", { date: formatBatchDate(version.startTime, dateTime) })}</p> : null}
          {version.error ? <p className="mt-2 break-words text-xs text-amber-700 dark:text-amber-200">{version.error}</p> : null}
        </TableCell>
        <TableCell className="min-w-52"><p className="text-xs text-muted-foreground">{progressText}</p>
          <Progress className="mt-2 h-1.5" max={progress} value={version.filesDone + version.adsDone}
            active={version.uploadStatus === "running"} label={uploads("progress")} valueText={progressText} />
        </TableCell>
        <TableCell><div className="flex justify-end gap-1">
          <Button asChild variant="ghost" size="icon"><Link href={`/clients/${clientId}/batches/create?${params}`} title={uploads("details")} aria-label={uploads("details")}><Eye className="h-4 w-4" /></Link></Button>
          {version.metaAdsetId ? <Button asChild variant="ghost" size="icon"><Link target="_blank" rel="noopener noreferrer" href={`https://adsmanager.facebook.com/adsmanager/manage/adsets?${new URLSearchParams({ act: version.metaAccountId.replace(/^act_/, ""), selected_adset_ids: version.metaAdsetId })}`} title={launch("openMeta")} aria-label={launch("openMeta")}><ExternalLink className="h-4 w-4" /></Link></Button> : null}
          {version.uploadStatus === "completed" && version.metaAdsetId ? <Button asChild variant="ghost" size="icon"><Link href={`/clients/${clientId}/batches/create?${new URLSearchParams({ folderId: version.folderId, sourceJobId: version.id })}`} title={launch("createVariant")} aria-label={launch("createVariant")}><Copy className="h-4 w-4" /></Link></Button> : null}
        </div></TableCell>
      </TableRow>;
    })}</TableBody>
  </Table>;
}
