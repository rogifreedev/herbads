import "server-only";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/service-role";
import { getBatchMetaState } from "@/lib/batch-status";
import type { BatchOverviewItem } from "@/lib/batches";
import type { BatchLaunchVersion } from "@/lib/batch-launch-types";

type VersionRow = {
  id: string; folder_id: string; account_id: string; account_name: string; meta_account_id: string;
  campaign_id: string; campaign_name: string; name: string; variant_number: number; variant_label: string | null;
  source_job_id: string | null; upload_status: BatchLaunchVersion["uploadStatus"]; created_at: string; error: string | null;
  meta_adset_id: string | null; adset_id: string | null; meta_status: string | null; effective_status: string | null;
  start_time: string | null; end_time: string | null; step: string; file_count: number; files_done: number; ad_count: number; ads_done: number;
};

export async function readBatchVersions(clientId: string): Promise<BatchLaunchVersion[]> {
  const db = createSupabaseServiceRoleClient();
  const rows: VersionRow[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.rpc("get_batch_launch_versions", { p_client_id: clientId })
      .order("created_at", { ascending: false }).order("id").range(offset, offset + 499);
    if (error) throw new Error("Batch-Versionen konnten nicht geladen werden.");
    rows.push(...(data ?? []) as VersionRow[]);
    if ((data?.length ?? 0) < 500) break;
  }
  return rows.map((row) => ({
    id: row.id, folderId: row.folder_id, accountId: row.account_id, accountName: row.account_name,
    metaAccountId: row.meta_account_id, campaignId: row.campaign_id, campaignName: row.campaign_name,
    name: row.name, variantNumber: row.variant_number, variantLabel: row.variant_label, sourceJobId: row.source_job_id,
    uploadStatus: row.upload_status, createdAt: row.created_at, error: row.error,
    metaAdsetId: row.meta_adset_id, adsetId: row.adset_id, startTime: row.start_time,
    configuredStatus: row.meta_status, effectiveStatus: row.effective_status,
    metaStatus: row.adset_id && (row.meta_status || row.effective_status)
      ? getBatchMetaState(row.meta_status, row.effective_status, row.start_time, row.end_time) : null,
    step: row.step, fileCount: row.file_count, filesDone: row.files_done, adCount: row.ad_count, adsDone: row.ads_done
  }));
}

export function attachBatchVersions(items: BatchOverviewItem[], versions: BatchLaunchVersion[]) {
  const byFolder = new Map<string, BatchLaunchVersion[]>();
  for (const version of versions) {
    const group = byFolder.get(version.folderId) ?? [];
    group.push(version);
    byFolder.set(version.folderId, group);
  }
  const priority = { missing: 0, found: 1, scheduled: 2, live: 3 };
  return items.map((item): BatchOverviewItem => {
    const launches = byFolder.get(item.id) ?? [];
    const best = launches.filter((version) => version.uploadStatus === "completed" && version.metaStatus && version.adsetId)
      .sort((a, b) => priority[b.metaStatus!] - priority[a.metaStatus!] || b.createdAt.localeCompare(a.createdAt))[0];
    // One paused version must never hide another live version of the same Drive batch.
    if (!best?.metaStatus || priority[best.metaStatus] < priority[item.status]) return { ...item, versions: launches };
    return {
      ...item, versions: launches, status: best.metaStatus,
      match: {
        id: best.adsetId!, type: "adset", name: best.name, status: best.configuredStatus,
        effectiveStatus: best.effectiveStatus, startTime: best.startTime,
        href: `https://adsmanager.facebook.com/adsmanager/manage/adsets?${new URLSearchParams({ act: best.metaAccountId.replace(/^act_/, ""), selected_adset_ids: best.metaAdsetId! })}`
      }
    };
  });
}
