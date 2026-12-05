import { getTranslations } from "next-intl/server";
import { BatchesSectionNav } from "@/components/batches-section-nav";
import { BatchPerformanceSummary, BatchPerformanceTable } from "@/components/batch-performance-table";
import { CreativeDateRangePicker } from "@/components/creative-date-range-picker";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { listFoundBatchPerformance } from "@/lib/batch-performance";
import { summarizeBatchPerformanceTotals } from "@/lib/batch-performance-helpers";
import { resolveInsightDateFilters } from "@/lib/date-filters";

type SearchParams = Record<string, string | string[] | undefined>;

export const dynamic = "force-dynamic";

export default async function BatchPerformancePage({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<SearchParams> }) {
  const [{ clientId }, resolvedSearchParams] = await Promise.all([params, searchParams]);
  const t = await getTranslations("batches");
  const tCommon = await getTranslations("common");
  const dateFilters = resolveInsightDateFilters(resolvedSearchParams, 30);
  const activeDateRange = dateFilters.dateError ? undefined : dateFilters;
  const { batches, error } = await listFoundBatchPerformance(clientId, activeDateRange);
  const totals = summarizeBatchPerformanceTotals(batches);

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

      {error ? <Alert variant="warning"><AlertDescription>{error}</AlertDescription></Alert> : null}
      {dateFilters.dateError ? <Alert variant="warning"><AlertDescription>{tCommon("dateRangeError")}</AlertDescription></Alert> : null}

      <BatchPerformanceSummary totals={totals} />

      <BatchPerformanceTable clientId={clientId} batches={batches} dateRange={activeDateRange} />
    </div>
  );
}
