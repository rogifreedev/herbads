import { describe, expect, it } from "vitest";
import {
  DEFAULT_META_DAILY_LOOKBACK_DAYS,
  DEFAULT_META_DAILY_FRESH_HOURS,
  getMetaDailySyncRange,
  isMetaPermissionError,
  isSyncableMetaAccountStatus,
  normalizeMetaAccountStatus,
  selectAndOrderDailySyncClients,
  type DailySyncAccountCandidate,
  type DailySyncRecentJob
} from "@/lib/meta/daily-sync";

describe("getMetaDailySyncRange", () => {
  it("reloads yesterday and the seven preceding days by default", () => {
    expect(getMetaDailySyncRange(new Date("2026-07-10T03:00:00Z"), DEFAULT_META_DAILY_LOOKBACK_DAYS)).toEqual({
      since: "2026-07-02",
      until: "2026-07-09"
    });
  });

  it("falls back to the default for invalid configuration", () => {
    expect(getMetaDailySyncRange(new Date("2026-01-02T03:00:00Z"), Number.NaN)).toEqual({
      since: "2025-12-25",
      until: "2026-01-01"
    });
  });
});

describe("normalizeMetaAccountStatus", () => {
  it("keeps Meta status 1 eligible for daily sync", () => {
    expect(normalizeMetaAccountStatus(1)).toBe("active");
  });

  it("keeps non-active Meta states readable", () => {
    expect(normalizeMetaAccountStatus(2)).toBe("disabled");
    expect(normalizeMetaAccountStatus(101)).toBe("closed");
  });
});

describe("isSyncableMetaAccountStatus", () => {
  it.each([
    "active",
    "1",
    "in_grace_period",
    "9",
    "unsettled",
    "3",
    "pending_settlement",
    "8",
    "pending_risk_review",
    "7",
    " Active ",
    "",
    null,
    undefined
  ])("keeps %s syncable", (status) => {
    expect(isSyncableMetaAccountStatus(status)).toBe(true);
  });

  it.each(["disabled", "2", "closed", "101", "pending_closure", "100", "unknown", "meta_status_42"])(
    "excludes %s",
    (status) => {
      expect(isSyncableMetaAccountStatus(status)).toBe(false);
    }
  );

  it("accepts every transient label produced by normalizeMetaAccountStatus", () => {
    for (const code of [1, 3, 7, 8, 9]) {
      expect(isSyncableMetaAccountStatus(normalizeMetaAccountStatus(code))).toBe(true);
    }
    for (const code of [2, 100, 101]) {
      expect(isSyncableMetaAccountStatus(normalizeMetaAccountStatus(code))).toBe(false);
    }
  });
});

describe("isMetaPermissionError", () => {
  it.each([
    "(#10) Application does not have permission for this action",
    "Meta API error: (#200) Requires ads_read permission",
    "(#190) Invalid OAuth access token",
    "(#294) Managing advertisements requires ads_management",
    "User does not have permission",
    "Not authorized to access this ad account"
  ])("matches %s", (message) => {
    expect(isMetaPermissionError(message)).toBe(true);
  });

  it.each([
    "(#17) User request limit reached",
    "(#100) Invalid parameter",
    "(#1000) unrelated",
    "fetch failed",
    "Request timed out",
    "",
    null,
    undefined
  ])("does not match %s", (message) => {
    expect(isMetaPermissionError(message)).toBe(false);
  });
});

describe("selectAndOrderDailySyncClients", () => {
  const now = new Date("2026-12-05T03:00:00Z");
  const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3600 * 1000).toISOString();

  const account = (
    clientId: string,
    overrides: Partial<DailySyncAccountCandidate> = {}
  ): DailySyncAccountCandidate => ({
    clientId,
    clientStatus: "active",
    accountStatus: "active",
    lastSyncedAt: hoursAgo(24),
    ...overrides
  });

  const job = (
    clientId: string,
    status: string,
    hours: number,
    errorMessage: string | null = null
  ): DailySyncRecentJob => ({
    clientId,
    status,
    errorMessage,
    startedAt: hoursAgo(hours),
    finishedAt: hoursAgo(hours - 0.05)
  });

  it("defaults the fresh window to 18 hours", () => {
    expect(DEFAULT_META_DAILY_FRESH_HOURS).toBe(18);
  });

  it("includes grace-period and unsettled accounts and skips terminal or inactive ones", () => {
    const result = selectAndOrderDailySyncClients(
      [
        account("active"),
        account("grace", { accountStatus: "in_grace_period" }),
        account("unsettled", { accountStatus: "unsettled" }),
        account("disabled", { accountStatus: "disabled" }),
        account("closed", { accountStatus: "closed" }),
        account("paused-client", { clientStatus: "paused" })
      ],
      [],
      { now }
    );

    expect([...result.clientIds].sort()).toEqual(["active", "grace", "unsettled"]);
    expect([...result.skippedIneligible].sort()).toEqual(["closed", "disabled", "paused-client"]);
    expect(result.skippedFresh).toEqual([]);
  });

  it("deduplicates clients, preferring an eligible account row", () => {
    const result = selectAndOrderDailySyncClients(
      [
        account("multi", { accountStatus: "closed" }),
        account("multi", { accountStatus: "in_grace_period", lastSyncedAt: hoursAgo(5) }),
        account("multi", { accountStatus: "active", lastSyncedAt: hoursAgo(50) }),
        account("other", { lastSyncedAt: hoursAgo(30) })
      ],
      [],
      { now }
    );

    expect(result.clientIds).toEqual(["multi", "other"]);
    expect(result.skippedIneligible).toEqual([]);
  });

  it("skips clients that completed inside the fresh window even if last_synced_at is older", () => {
    const result = selectAndOrderDailySyncClients(
      [account("fresh", { lastSyncedAt: hoursAgo(72) }), account("due")],
      [job("fresh", "completed", 2), job("due", "completed", 20)],
      { now }
    );

    expect(result.skippedFresh).toEqual(["fresh"]);
    expect(result.clientIds).toEqual(["due"]);
  });

  it("does not skip a client only because last_synced_at is recent", () => {
    const result = selectAndOrderDailySyncClients(
      [account("recently-touched", { lastSyncedAt: hoursAgo(1) })],
      [job("recently-touched", "failed", 1, "fetch failed"), job("recently-touched", "running", 0.5)],
      { now }
    );

    expect(result.clientIds).toEqual(["recently-touched"]);
    expect(result.skippedFresh).toEqual([]);
  });

  it("includes fresh clients when forced", () => {
    const result = selectAndOrderDailySyncClients(
      [account("fresh")],
      [job("fresh", "completed", 1)],
      { now, force: true }
    );

    expect(result.clientIds).toEqual(["fresh"]);
    expect(result.skippedFresh).toEqual([]);
  });

  it("respects a custom fresh window", () => {
    const result = selectAndOrderDailySyncClients(
      [account("a")],
      [job("a", "completed", 5)],
      { now, freshWindowHours: 4 }
    );

    expect(result.clientIds).toEqual(["a"]);
  });

  it("puts permission failures behind transient failures behind healthy clients", () => {
    const result = selectAndOrderDailySyncClients(
      [
        account("permission", { lastSyncedAt: null }),
        account("transient", { lastSyncedAt: hoursAgo(200) }),
        account("healthy", { lastSyncedAt: hoursAgo(25) }),
        account("old-permission", { lastSyncedAt: null })
      ],
      [
        job("permission", "failed", 1, "(#10) Application does not have permission for this action"),
        job("old-permission", "failed", 40, "(#200) Requires ads_read permission"),
        job("transient", "failed", 2, "(#17) User request limit reached"),
        job("healthy", "completed", 24)
      ],
      { now }
    );

    expect(result.clientIds).toEqual(["healthy", "transient", "old-permission", "permission"]);
  });

  it("treats a client that recovered after a permission failure as healthy", () => {
    const result = selectAndOrderDailySyncClients(
      [account("recovered", { lastSyncedAt: hoursAgo(30) }), account("other", { lastSyncedAt: hoursAgo(26) })],
      [
        job("recovered", "failed", 48, "(#10) Application does not have permission for this action"),
        job("recovered", "completed", 20)
      ],
      { now }
    );

    expect(result.clientIds).toEqual(["recovered", "other"]);
  });

  it("orders healthy clients by oldest last_synced_at with never-synced first", () => {
    const result = selectAndOrderDailySyncClients(
      [
        account("c", { lastSyncedAt: hoursAgo(20) }),
        account("b", { lastSyncedAt: hoursAgo(40) }),
        account("never", { lastSyncedAt: null }),
        account("a", { lastSyncedAt: hoursAgo(40) })
      ],
      [],
      { now }
    );

    expect(result.clientIds).toEqual(["never", "a", "b", "c"]);
  });

  it("orders failed tiers by oldest attempt first", () => {
    const result = selectAndOrderDailySyncClients(
      [account("recent-fail"), account("older-fail")],
      [job("recent-fail", "failed", 1, "fetch failed"), job("older-fail", "failed", 6, "fetch failed")],
      { now }
    );

    expect(result.clientIds).toEqual(["older-fail", "recent-fail"]);
  });

  it("skips clients with an active running job (<30m) but retries stale running jobs (>30m)", () => {
    const result = selectAndOrderDailySyncClients(
      [account("active-run"), account("stale-run")],
      [
        { clientId: "active-run", status: "running", errorMessage: null, startedAt: hoursAgo(0.1), finishedAt: null },
        { clientId: "stale-run", status: "running", errorMessage: null, startedAt: hoursAgo(1), finishedAt: null }
      ],
      { now }
    );

    expect(result.clientIds).toEqual(["stale-run"]);
    expect(result.skippedFresh).toEqual(["active-run"]);
  });
});
