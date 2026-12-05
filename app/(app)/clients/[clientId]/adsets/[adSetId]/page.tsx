import { getTranslations } from "next-intl/server";
import { BatchAdSetPerformanceView } from "@/components/batch-adset-performance-view";
import { getBatchAdSetPerformance } from "@/lib/batch-performance";
import { resolveInsightDateFilters, type DateFilterSearchParams } from "@/lib/date-filters";

export const dynamic = "force-dynamic";

export default async function AdSetDetailPage({ params, searchParams }: { params: Promise<{ clientId: string; adSetId: string }>; searchParams: Promise<DateFilterSearchParams> }) {
  const [{ clientId, adSetId }, resolvedSearchParams] = await Promise.all([params, searchParams]);
  const tCreatives = await getTranslations("creatives");
  const dateFilters = resolveInsightDateFilters(resolvedSearchParams, 30);
  const activeDateRange = dateFilters.dateError ? undefined : dateFilters;
  const { detail, error } = await getBatchAdSetPerformance(clientId, adSetId, activeDateRange);

  return (
    <BatchAdSetPerformanceView
      clientId={clientId}
      detail={detail}
      error={error}
      dateRange={activeDateRange}
      dateError={dateFilters.dateError}
      backHref={`/clients/${clientId}/batches`}
      backLabel={tCreatives("backToBatches")}
    />
  );
}
