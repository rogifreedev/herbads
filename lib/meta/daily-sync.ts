export const DEFAULT_META_DAILY_LOOKBACK_DAYS = 8;

function formatDateInput(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function getMetaDailySyncRange(now: Date, configuredDays: number) {
  const days = Math.max(
    1,
    Math.floor(Number.isFinite(configuredDays) ? configuredDays : DEFAULT_META_DAILY_LOOKBACK_DAYS)
  );
  const untilDate = new Date(now);
  untilDate.setUTCDate(untilDate.getUTCDate() - 1);

  const sinceDate = new Date(untilDate);
  sinceDate.setUTCDate(sinceDate.getUTCDate() - days + 1);

  return { since: formatDateInput(sinceDate), until: formatDateInput(untilDate) };
}

export function normalizeMetaAccountStatus(status: number | null | undefined) {
  if (status === null || status === undefined || status === 1) return "active";

  const labels: Record<number, string> = {
    2: "disabled",
    3: "unsettled",
    7: "pending_risk_review",
    8: "pending_settlement",
    9: "in_grace_period",
    100: "pending_closure",
    101: "closed"
  };

  return labels[status] ?? `meta_status_${status}`;
}

export const DEFAULT_META_DAILY_FRESH_HOURS = 18;
const ACTIVE_RUNNING_JOB_WINDOW_MS = 30 * 60 * 1000;

const SYNCABLE_META_ACCOUNT_STATUSES = new Set([
  "active",
  "1",
  "in_grace_period",
  "9",
  "unsettled",
  "3",
  "pending_settlement",
  "8",
  "pending_risk_review",
  "7"
]);

/**
 * Whether an account in this Meta status should still be included in daily syncs.
 * Billing/review states are transient and must keep syncing so the stored status can
 * recover to "active"; only terminal/disabled or unknown states are excluded.
 */
export function isSyncableMetaAccountStatus(status: string | null | undefined): boolean {
  const normalized = (status ?? "").trim().toLowerCase();
  if (!normalized) return true;
  return SYNCABLE_META_ACCOUNT_STATUSES.has(normalized);
}

const META_PERMISSION_ERROR_PATTERN =
  /\(#(?:10|190|200|294)\)|does not have permission|permission for this action|not authorized/i;

export function isMetaPermissionError(errorMessage: string | null | undefined): boolean {
  if (!errorMessage) return false;
  return META_PERMISSION_ERROR_PATTERN.test(errorMessage);
}

export type DailySyncAccountCandidate = {
  clientId: string;
  clientStatus: string | null | undefined;
  accountStatus: string | null | undefined;
  lastSyncedAt: string | null | undefined;
};

export type DailySyncRecentJob = {
  clientId: string;
  status: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export type DailySyncSelection = {
  clientIds: string[];
  skippedFresh: string[];
  skippedIneligible: string[];
};

function parseTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isEligibleCandidate(candidate: DailySyncAccountCandidate) {
  return candidate.clientStatus === "active" && isSyncableMetaAccountStatus(candidate.accountStatus);
}

type ClientJobSummary = {
  latestCompletedAt: number | null;
  latestAttemptAt: number | null;
  latestFinishedJob: { status: string; errorMessage: string | null; at: number } | null;
  hasRecentPermissionFailure: boolean;
  hasActiveRunningJob: boolean;
};

function summarizeJobs(jobs: DailySyncRecentJob[], activeRunningCutoffMs: number): Map<string, ClientJobSummary> {
  const summaries = new Map<string, ClientJobSummary>();

  for (const job of jobs) {
    if (job.status === "running") {
      const startedAt = parseTimestamp(job.startedAt);
      if (startedAt !== null && startedAt > activeRunningCutoffMs) {
        const summary = summaries.get(job.clientId) ?? {
          latestCompletedAt: null,
          latestAttemptAt: null,
          latestFinishedJob: null,
          hasRecentPermissionFailure: false,
          hasActiveRunningJob: false
        };
        summary.hasActiveRunningJob = true;
        summaries.set(job.clientId, summary);
      }
      continue;
    }

    if (job.status !== "completed" && job.status !== "failed") continue;

    const summary = summaries.get(job.clientId) ?? {
      latestCompletedAt: null,
      latestAttemptAt: null,
      latestFinishedJob: null,
      hasRecentPermissionFailure: false,
      hasActiveRunningJob: false
    };

    const finishedAt = parseTimestamp(job.finishedAt ?? job.startedAt);
    const attemptAt = parseTimestamp(job.startedAt ?? job.finishedAt);

    if (job.status === "completed" && finishedAt !== null) {
      if (summary.latestCompletedAt === null || finishedAt > summary.latestCompletedAt) {
        summary.latestCompletedAt = finishedAt;
      }
    }

    if (attemptAt !== null && (summary.latestAttemptAt === null || attemptAt > summary.latestAttemptAt)) {
      summary.latestAttemptAt = attemptAt;
    }

    if (finishedAt !== null && (!summary.latestFinishedJob || finishedAt > summary.latestFinishedJob.at)) {
      summary.latestFinishedJob = { status: job.status, errorMessage: job.errorMessage, at: finishedAt };
    }

    summaries.set(job.clientId, summary);
  }

  for (const summary of summaries.values()) {
    summary.hasRecentPermissionFailure =
      summary.latestFinishedJob?.status === "failed" &&
      isMetaPermissionError(summary.latestFinishedJob.errorMessage);
  }

  return summaries;
}

/**
 * Picks which clients the Meta daily cron should process and in what order.
 * - Includes transient billing states (grace period, unsettled, ...) so accounts can recover.
 * - Skips clients that already completed this cron within the fresh window (idempotent reruns).
 * - Healthy clients first, transient failures next, permission failures last so they never
 *   starve healthy accounts inside the function timeout.
 */
export function selectAndOrderDailySyncClients(
  accounts: DailySyncAccountCandidate[],
  recentJobs: DailySyncRecentJob[],
  options?: { now?: Date; freshWindowHours?: number; force?: boolean }
): DailySyncSelection {
  const nowMs = (options?.now ?? new Date()).getTime();
  const freshWindowHours =
    options?.freshWindowHours !== undefined && Number.isFinite(options.freshWindowHours)
      ? options.freshWindowHours
      : DEFAULT_META_DAILY_FRESH_HOURS;
  const cutoffMs = nowMs - freshWindowHours * 3600 * 1000;

  const byClient = new Map<string, DailySyncAccountCandidate>();
  for (const account of accounts) {
    const existing = byClient.get(account.clientId);
    if (!existing) {
      byClient.set(account.clientId, account);
      continue;
    }
    const existingEligible = isEligibleCandidate(existing);
    const nextEligible = isEligibleCandidate(account);
    if (nextEligible !== existingEligible) {
      if (nextEligible) byClient.set(account.clientId, account);
      continue;
    }
    const existingSynced = parseTimestamp(existing.lastSyncedAt) ?? 0;
    const nextSynced = parseTimestamp(account.lastSyncedAt) ?? 0;
    if (nextSynced < existingSynced) byClient.set(account.clientId, account);
  }

  const summaries = summarizeJobs(recentJobs, nowMs - ACTIVE_RUNNING_JOB_WINDOW_MS);
  const skippedFresh: string[] = [];
  const skippedIneligible: string[] = [];
  const due: Array<{ clientId: string; tier: number; lastSyncedMs: number; lastAttemptMs: number }> = [];

  for (const candidate of byClient.values()) {
    if (!isEligibleCandidate(candidate)) {
      skippedIneligible.push(candidate.clientId);
      continue;
    }

    const summary = summaries.get(candidate.clientId);
    const latestCompletedAt = summary?.latestCompletedAt ?? null;
    if (!options?.force && (summary?.hasActiveRunningJob || (latestCompletedAt !== null && latestCompletedAt >= cutoffMs))) {
      skippedFresh.push(candidate.clientId);
      continue;
    }

    const failedRecently =
      summary?.latestFinishedJob?.status === "failed" &&
      summary.latestAttemptAt !== null &&
      summary.latestAttemptAt >= cutoffMs;

    const tier = summary?.hasRecentPermissionFailure ? 2 : failedRecently ? 1 : 0;

    due.push({
      clientId: candidate.clientId,
      tier,
      lastSyncedMs: parseTimestamp(candidate.lastSyncedAt) ?? 0,
      lastAttemptMs: summary?.latestAttemptAt ?? 0
    });
  }

  due.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tier > 0 && a.lastAttemptMs !== b.lastAttemptMs) return a.lastAttemptMs - b.lastAttemptMs;
    if (a.lastSyncedMs !== b.lastSyncedMs) return a.lastSyncedMs - b.lastSyncedMs;
    return a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0;
  });

  return { clientIds: due.map((entry) => entry.clientId), skippedFresh, skippedIneligible };
}
