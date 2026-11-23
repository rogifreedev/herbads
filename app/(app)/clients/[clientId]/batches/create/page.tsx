import { BatchLaunchForm } from "@/components/batch-launch-form";
import { randomUUID } from "node:crypto";
import { getBatchLaunchJob, getBatchLaunchByRequest, getBatchVariantDraft, mapLaunchJob } from "@/lib/batch-launch";
import { isBatchUuid } from "@/lib/batch-variants";
import { notFound, redirect } from "next/navigation";

export default async function CreateBatchPage({
  params,
  searchParams
}: {
  params: Promise<{ clientId: string }>;
  searchParams: Promise<{ folderId?: string; jobId?: string; sourceJobId?: string; requestId?: string }>;
}) {
  const [{ clientId }, { folderId, jobId, sourceJobId, requestId }] = await Promise.all([params, searchParams]);
  if (sourceJobId && !isBatchUuid(sourceJobId)) notFound();
  if (requestId && !isBatchUuid(requestId)) notFound();
  if (sourceJobId && !requestId) {
    const query = new URLSearchParams({ folderId: folderId ?? "", sourceJobId, requestId: randomUUID() });
    redirect(`/clients/${clientId}/batches/create?${query}`);
  }
  const row = jobId ? await getBatchLaunchJob(clientId, jobId)
    : requestId ? await getBatchLaunchByRequest(clientId, requestId) : null;
  if (row && row.drive_folder_id !== folderId) notFound();
  if (row && sourceJobId && row.source_job_id !== sourceJobId) notFound();
  const variantDraft = sourceJobId && requestId && !row
    ? await getBatchVariantDraft(clientId, folderId ?? "", sourceJobId, requestId) : undefined;
  return (
    <BatchLaunchForm
      key={`${clientId}:${folderId}:${jobId ?? ""}:${requestId ?? ""}`}
      clientId={clientId}
      folderId={folderId ?? ""}
      initialJob={row ? mapLaunchJob(row) : undefined}
      variantDraft={variantDraft}
    />
  );
}
