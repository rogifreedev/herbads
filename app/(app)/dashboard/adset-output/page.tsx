import { Suspense } from "react";
import { AdsetOutputDashboard } from "@/components/adset-output-dashboard";
import { Skeleton } from "@/components/ui/skeleton";
import { getAdsetOutput, OutputDateError } from "@/lib/adset-output";
import type { AdsetOutputReport } from "@/lib/adset-output-summary";

type SearchParams = Record<string, string | string[] | undefined>;

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function normalizeOutputParams(raw: SearchParams) {
  const params = new URLSearchParams();
  for (const key of ["since", "until", "range"] as const) {
    const value = firstParam(raw[key]);
    if (value !== undefined) params.set(key, value);
  }
  return params;
}

export default async function AdsetOutputPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const resolved = await searchParams;
  const params = normalizeOutputParams(resolved);
  const queryKey = params.toString();

  return (
    <Suspense fallback={<AdsetOutputSkeleton />}>
      <AdsetOutputLoader queryKey={queryKey} />
    </Suspense>
  );
}

async function AdsetOutputLoader({ queryKey }: { queryKey: string }) {
  let initialData: AdsetOutputReport | undefined;
  let initialError: string | undefined;
  try {
    initialData = await getAdsetOutput(new URLSearchParams(queryKey));
  } catch (error) {
    initialError = error instanceof OutputDateError ? "invalidDate" : "loadError";
  }
  return <AdsetOutputDashboard initialQueryKey={queryKey} initialData={initialData} initialError={initialError} />;
}

function AdsetOutputSkeleton() {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-6">
      <div className="flex flex-col gap-4 border-b border-border pb-5 xl:flex-row xl:items-center xl:justify-between">
        <div className="space-y-2">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-4 w-80" />
        </div>
        <Skeleton className="h-10 w-64" />
      </div>
      <div className="grid grid-cols-2 gap-5 border-b border-border pb-6 lg:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className="h-20 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-80 rounded-xl" />
    </div>
  );
}
