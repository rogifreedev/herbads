import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { BatchesSectionNav } from "@/components/batches-section-nav";
import { BatchPerformanceSummary, BatchPerformanceTable } from "@/components/batch-performance-table";
import { CreativeDateRangePicker } from "@/components/creative-date-range-picker";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { listFoundBatchPerformance } from "@/lib/batch-performance";
import { summarizeBatchPerformanceTotals } from "@/lib/batch-performance-helpers";
import { resolveInsightDateFilters, type InsightDateRange } from "@/lib/date-filters";

type SearchParams = Record<string, string | string[] | undefined>;

export const dynamic = "force-dynamic";

export default async function BatchPerformancePage({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<SearchParams> }) {
  const [{ clientId }, resolvedSearchParams] = await Promise.all([params, searchParams]);
  const [t, tCommon] = await Promise.all([getTranslations("batches"), getTranslations("common")]);
  const dateFilters = resolveInsightDateFilters(resolvedSearchParams, 30);
  const activeDateRange = dateFilters.dateError ? undefined : dateFilters;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h2 className="font-heading text-4xl text-foreground">{t("performanceTitle")}</h2>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">{t("performanceSubtitle")}</p>
        </div>
        <CreativeDateRangePicker defaultDays={30} />
      </div>

      <BatchesSectionNav clientId={clientId} active="performance" />

      {dateFilters.dateError ? <Alert variant="warning"><AlertDescription>{tCommon("dateRangeError")}</AlertDescription></Alert> : null}

      <Suspense fallback={<BatchPerformanceSkeleton />}>
        <BatchPerformanceContent clientId={clientId} dateRange={activeDateRange} />
      </Suspense>
    </div>
  );
}

async function BatchPerformanceContent({ clientId, dateRange }: { clientId: string; dateRange?: InsightDateRange }) {
  const { batches, error } = await listFoundBatchPerformance(clientId, dateRange);
  const totals = summarizeBatchPerformanceTotals(batches);

  return (
    <>
      {error ? <Alert variant="warning"><AlertDescription>{error}</AlertDescription></Alert> : null}

      <BatchPerformanceSummary totals={totals} />

      <BatchPerformanceTable clientId={clientId} batches={batches} dateRange={dateRange} />
    </>
  );
}

function BatchPerformanceSkeleton() {
  return (
    <div className="space-y-6">
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-24 rounded-xl" />)}
      </section>
      <Card className="border-herb-border bg-card">
        <CardHeader className="space-y-2">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </CardHeader>
        <CardContent className="space-y-3">
          {Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="h-10 w-full" />)}
        </CardContent>
      </Card>
    </div>
  );
}
