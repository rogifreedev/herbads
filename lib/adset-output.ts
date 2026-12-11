import "server-only";
import { unstable_cache } from "next/cache";
import { CACHE_TAGS } from "@/lib/cache-tags";
import { resolveInsightDateFilters } from "@/lib/date-filters";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/service-role";
import { summarizeAdsetOutput, type AdsetOutputBatch, type AdsetOutputReport } from "@/lib/adset-output-summary";

export class OutputDateError extends Error {}

export function outputDateRange(params: URLSearchParams) {
  if (params.get("range") !== "all") {
    for (const key of ["since", "until"]) {
      const value = params.get(key);
      if (value === null) continue;
      const date = new Date(`${value}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
        throw new OutputDateError("Invalid date");
    }
  }
  const range = resolveInsightDateFilters(Object.fromEntries(params), 30);
  if (range.dateError) throw new OutputDateError("Invalid date range");
  return range;
}

async function fetchAdsetOutputUncached(since: string | null, until: string | null): Promise<AdsetOutputReport> {
  const db = createSupabaseServiceRoleClient();
  const batches: AdsetOutputBatch[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await db.rpc("get_adset_output", { p_since: since, p_until: until })
      .order("first_delivery_date", { ascending: false }).order("job_id").range(offset, offset + pageSize - 1);
    if (error) throw new Error("Adset output query failed", { cause: error });
    batches.push(...(data ?? []) as AdsetOutputBatch[]);
    if (!data || data.length < pageSize) break;
  }
  return summarizeAdsetOutput(batches);
}

const fetchAdsetOutputCached = unstable_cache(
  fetchAdsetOutputUncached,
  ["adset-output-report-v1"],
  { revalidate: 120, tags: [CACHE_TAGS.batches, CACHE_TAGS.metrics] }
);

export async function getAdsetOutput(params: URLSearchParams, options: { fresh?: boolean } = {}): Promise<AdsetOutputReport> {
  const range = outputDateRange(params);
  if (options.fresh || process.env.VITEST) {
    return fetchAdsetOutputUncached(range.since, range.until);
  }
  try {
    return await fetchAdsetOutputCached(range.since, range.until);
  } catch (error) {
    if (error instanceof Error && /incrementalCache missing/i.test(error.message)) {
      return fetchAdsetOutputUncached(range.since, range.until);
    }
    throw error;
  }
}
