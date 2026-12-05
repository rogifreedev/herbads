import { after, NextResponse } from "next/server";
import { getOptionalEnv } from "@/lib/env";
import {
  DEFAULT_META_DAILY_LOOKBACK_DAYS,
  getMetaDailySyncRange,
  selectAndOrderDailySyncClients,
  type DailySyncAccountCandidate,
  type DailySyncRecentJob
} from "@/lib/meta/daily-sync";
import { syncMetaBreakdownsForClient } from "@/lib/meta/sync";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/service-role";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const JOB_TYPE = "cron_meta_daily_breakdown_sync";
const MAX_CONTINUATION_DEPTH = 5;

type ClientStatusRelation = { status?: string | null } | Array<{ status?: string | null }> | null | undefined;

type MetaAdAccountRow = {
  client_id: string;
  status: string | null;
  last_synced_at: string | null;
  clients?: ClientStatusRelation;
};

type SyncJobRow = {
  client_id: string | null;
  status: string | null;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
};

function clientStatus(clients: ClientStatusRelation) {
  return Array.isArray(clients) ? clients[0]?.status : clients?.status;
}

function assertCronAuth(request: Request) {
  const secret = getOptionalEnv("CRON_SECRET");
  if (!secret) throw new Error("CRON_SECRET fehlt.");

  const authorization = request.headers.get("authorization");
  const headerSecret = request.headers.get("x-cron-secret");
  if (authorization !== `Bearer ${secret}` && headerSecret !== secret) {
    throw new Error("Nicht autorisiert.");
  }
  return secret;
}

function dailySyncRange() {
  const configuredDays = Number(
    getOptionalEnv("META_DEMOGRAPHIC_LOOKBACK_DAYS", String(DEFAULT_META_DAILY_LOOKBACK_DAYS))
  );
  return getMetaDailySyncRange(new Date(), configuredDays);
}

function isRateLimitError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /rate limit|request limit|too many calls|calls to this api|temporarily blocked/i.test(message);
}

function parseRunOptions(request: Request) {
  const searchParams = new URL(request.url).searchParams;
  const forceParam = searchParams.get("force");
  const requestedClientId = searchParams.get("clientId")?.trim() || null;
  const explicitForce = forceParam === "1" || forceParam === "true";
  const explicitNoForce = forceParam === "0" || forceParam === "false";
  const force = explicitForce || (Boolean(requestedClientId) && !explicitNoForce);
  const parsedDepth = Number.parseInt(searchParams.get("depth") ?? "0", 10);
  const depth = Number.isFinite(parsedDepth) ? Math.max(0, parsedDepth) : 0;
  return { force, explicitForce, requestedClientId, depth };
}

export async function POST(request: Request) {
  try {
    const secret = assertCronAuth(request);
    const { force, requestedClientId, depth } = parseRunOptions(request);
    const budgetMs = Math.max(
      30_000,
      Math.min(240_000, Number(getOptionalEnv("META_DEMOGRAPHIC_SYNC_BUDGET_MS", "200000")) || 200_000)
    );
    const deadlineMs = Date.now() + budgetMs;

    const supabase = createSupabaseServiceRoleClient();

    const staleCutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    await supabase
      .from("sync_jobs")
      .update({
        status: "failed",
        error_message: "Sync-Job wurde nach einem Server-Timeout automatisch beendet.",
        finished_at: new Date().toISOString()
      })
      .eq("job_type", JOB_TYPE)
      .eq("status", "running")
      .lt("started_at", staleCutoff);

    const recentJobsSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const [accountsResult, jobsResult] = await Promise.all([
      supabase.from("meta_ad_accounts").select("client_id,status,last_synced_at,clients(status)"),
      supabase
        .from("sync_jobs")
        .select("client_id,status,error_message,started_at,finished_at")
        .eq("job_type", JOB_TYPE)
        .gte("started_at", recentJobsSince)
        .order("started_at", { ascending: false })
        .limit(1000)
    ]);

    if (accountsResult.error) throw new Error(accountsResult.error.message);
    if (jobsResult.error) throw new Error(jobsResult.error.message);

    const accountCandidates: DailySyncAccountCandidate[] = (
      (accountsResult.data ?? []) as unknown as MetaAdAccountRow[]
    ).map((account) => ({
      clientId: account.client_id,
      clientStatus: clientStatus(account.clients),
      accountStatus: account.status,
      lastSyncedAt: account.last_synced_at
    }));
    const recentJobs: DailySyncRecentJob[] = ((jobsResult.data ?? []) as SyncJobRow[])
      .filter((job): job is SyncJobRow & { client_id: string } => Boolean(job.client_id))
      .map((job) => ({
        clientId: job.client_id,
        status: job.status,
        errorMessage: job.error_message,
        startedAt: job.started_at,
        finishedAt: job.finished_at
      }));

    const selection = selectAndOrderDailySyncClients(accountCandidates, recentJobs, { force });
    const clientIds = requestedClientId
      ? selection.clientIds.filter((clientId) => clientId === requestedClientId)
      : selection.clientIds;

    const range = dailySyncRange();
    const results: Array<{
      clientId: string;
      status: string;
      breakdownInsights?: number;
      error?: string;
    }> = [];
    const configuredConcurrency = Number(getOptionalEnv("META_DEMOGRAPHIC_SYNC_CONCURRENCY", "3"));
    const concurrency = Math.min(
      clientIds.length,
      Math.max(1, Math.floor(Number.isFinite(configuredConcurrency) ? configuredConcurrency : 3))
    );
    let nextIndex = 0;
    let rateLimited = false;

    async function worker() {
      while (!rateLimited && Date.now() < deadlineMs) {
        if (nextIndex >= clientIds.length) return;
        const clientId = clientIds[nextIndex];
        nextIndex += 1;

        try {
          const summary = await syncMetaBreakdownsForClient(clientId, {
            ...range,
            jobType: JOB_TYPE
          });
          const status = summary.breakdownErrorCount > 0 ? "failed" : "completed";
          results.push({
            clientId,
            status,
            breakdownInsights: Number(summary.breakdownInsights ?? 0),
            error: status === "failed"
              ? summary.breakdownErrors.map((item) => `${item.breakdown}: ${item.error}`).join("; ")
              : undefined
          });
        } catch (syncError) {
          const message = syncError instanceof Error ? syncError.message : "Meta Demografie Sync fehlgeschlagen.";
          const status = isRateLimitError(syncError) ? "paused_rate_limit" : "failed";
          results.push({ clientId, status, error: message });
          if (status === "paused_rate_limit") rateLimited = true;
        }
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    const remainingClientIds = clientIds.slice(nextIndex);
    for (const clientId of remainingClientIds) {
      results.push({ clientId, status: rateLimited ? "skipped_rate_limit" : "deferred_budget" });
    }

    let continuationScheduled = false;
    if (
      remainingClientIds.length > 0 &&
      !rateLimited &&
      !requestedClientId &&
      depth < MAX_CONTINUATION_DEPTH
    ) {
      const continuationUrl = new URL(request.url);
      continuationUrl.search = "";
      continuationUrl.searchParams.set("depth", String(depth + 1));
      continuationScheduled = true;

      after(async () => {
        try {
          await fetch(continuationUrl.toString(), {
            method: "POST",
            headers: { "x-cron-secret": secret },
            signal: AbortSignal.timeout(10_000)
          });
        } catch (dispatchError) {
          console.error(
            "[meta-daily-breakdowns] Fortsetzung konnte nicht gestartet werden:",
            dispatchError instanceof Error ? dispatchError.message : dispatchError
          );
        }
      });
    }

    return NextResponse.json({
      range,
      depth,
      clients: clientIds.length,
      skippedFresh: selection.skippedFresh.length,
      skippedIneligible: selection.skippedIneligible.length,
      remaining: remainingClientIds.length,
      continuationScheduled,
      results
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Meta Demografie Sync konnte nicht ausgefuehrt werden.";
    return NextResponse.json({ error: message }, { status: message === "Nicht autorisiert." ? 401 : 400 });
  }
}

export async function GET(request: Request) {
  return POST(request);
}
