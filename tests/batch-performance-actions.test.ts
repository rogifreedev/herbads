import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), database: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/meta/batch-launch", () => {
  class MetaLaunchError extends Error {
    constructor(message: string, public uncertain = false, public details?: Record<string, unknown>) {
      super(message);
    }
  }
  return { MetaLaunchError, metaLaunchRequest: mocks.request };
});
vi.mock("@/lib/supabase/service-role", () => ({ createSupabaseServiceRoleClient: mocks.database }));
vi.mock("@/lib/cache-tags", () => ({
  META_DATA_CACHE_TAGS: ["metrics", "creatives"],
  BATCH_CACHE_TAGS: ["batches"],
  revalidateCacheTags: mocks.revalidate
}));

import { BatchActionError, executeBatchMetaAction, parseBatchMetaActionInput } from "@/lib/batch-performance-actions";
import { MetaLaunchError } from "@/lib/meta/batch-launch";

type Row = Record<string, unknown>;
type Update = { table: string; values: Row; filters: Array<[string, unknown]> };

const CLIENT = "client-1";
let rows: Record<string, Row[]>;
let updates: Update[];
let meta: Record<string, Row>;
let posts: Array<{ path: string; data: Row }>;

function fakeSupabase() {
  return {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let pendingUpdate: Row | null = null;
      const builder = {
        select: () => builder,
        update: (values: Row) => {
          pendingUpdate = values;
          return builder;
        },
        eq: (column: string, value: unknown) => {
          filters.push([column, value]);
          return builder;
        },
        maybeSingle: async () => {
          const match = (rows[table] ?? []).find((row) => filters.every(([column, value]) => row[column] === value));
          return { data: match ?? null, error: null };
        },
        then: (resolve: (value: { error: null }) => unknown) => {
          if (pendingUpdate) updates.push({ table, values: pendingUpdate, filters: [...filters] });
          return Promise.resolve({ error: null }).then(resolve);
        }
      };
      return builder;
    }
  };
}

async function expectActionError(promise: Promise<unknown>, code: string, status: number) {
  const error = await promise.then(
    () => null,
    (failure: unknown) => failure
  );
  expect(error).toBeInstanceOf(BatchActionError);
  expect(error).toMatchObject({ code, status });
  return error as BatchActionError;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("META_SYSTEM_USER_ACCESS_TOKEN", "test-token");
  updates = [];
  posts = [];
  rows = {
    meta_ad_sets: [
      {
        id: "adset-1",
        client_id: CLIENT,
        ad_account_id: "account-1",
        meta_adset_id: "1201",
        name: "Batch 12 - ABO",
        raw: { name: "Batch 12 - ABO", daily_budget: "3000" },
        status: "ACTIVE",
        effective_status: "ACTIVE"
      },
      {
        id: "adset-cbo",
        client_id: CLIENT,
        ad_account_id: "account-1",
        meta_adset_id: "1202",
        name: "Batch 13 - CBO",
        raw: {},
        status: "ACTIVE",
        effective_status: "ACTIVE"
      },
      {
        id: "adset-other",
        client_id: "client-2",
        ad_account_id: "account-2",
        meta_adset_id: "9999",
        name: "Foreign",
        raw: {},
        status: "ACTIVE",
        effective_status: "ACTIVE"
      }
    ],
    meta_campaigns: [
      {
        id: "campaign-1",
        client_id: CLIENT,
        ad_account_id: "account-1",
        meta_campaign_id: "5501",
        name: "CBO Campaign",
        raw: { objective: "OUTCOME_SALES", daily_budget: "10000" },
        status: "ACTIVE",
        effective_status: "ACTIVE"
      }
    ],
    meta_ad_accounts: [
      { id: "account-1", client_id: CLIENT, meta_account_id: "act_777", currency: "EUR" },
      { id: "account-2", client_id: "client-2", meta_account_id: "act_888", currency: "EUR" }
    ]
  };
  meta = {
    "1201": { id: "1201", name: "Batch 12 - ABO", daily_budget: "3000", status: "ACTIVE", effective_status: "ACTIVE" },
    "1202": { id: "1202", name: "Batch 13 - CBO", daily_budget: "0", status: "ACTIVE", effective_status: "ACTIVE" },
    "5501": { id: "5501", name: "CBO Campaign", daily_budget: "10000", status: "ACTIVE", effective_status: "ACTIVE" },
    act_777: { id: "act_777", currency: "EUR" }
  };
  mocks.database.mockImplementation(fakeSupabase);
  mocks.request.mockImplementation(async (path: string, data?: Row) => {
    const id = path.split("?")[0];
    if (data) {
      posts.push({ path, data });
      const target = meta[id];
      if (!target) throw new MetaLaunchError("Unsupported post request");
      if (data.daily_budget !== undefined) target.daily_budget = String(data.daily_budget);
      if (data.status === "PAUSED") {
        target.status = "PAUSED";
        target.effective_status = "PAUSED";
      }
      return { success: true };
    }
    if (!meta[id]) throw new MetaLaunchError("Object does not exist");
    return { ...meta[id] };
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("parseBatchMetaActionInput", () => {
  it("accepts every supported action", () => {
    expect(parseBatchMetaActionInput({ action: "update_adset_budget", adsetId: " adset-1 ", dailyBudget: 36 })).toEqual({
      action: "update_adset_budget",
      adsetId: "adset-1",
      dailyBudget: 36,
      confirmLargeChange: false
    });
    expect(
      parseBatchMetaActionInput({ action: "update_campaign_budget", campaignId: "campaign-1", dailyBudget: 120, confirmLargeChange: true })
    ).toEqual({ action: "update_campaign_budget", campaignId: "campaign-1", dailyBudget: 120, confirmLargeChange: true });
    expect(parseBatchMetaActionInput({ action: "pause_adset", adsetId: "adset-1" })).toEqual({ action: "pause_adset", adsetId: "adset-1" });
  });

  it("converts numeric strings including decimal commas", () => {
    expect(parseBatchMetaActionInput({ action: "update_adset_budget", adsetId: "a", dailyBudget: "36" })).toMatchObject({ dailyBudget: 36 });
    expect(parseBatchMetaActionInput({ action: "update_adset_budget", adsetId: "a", dailyBudget: "36,50" })).toMatchObject({ dailyBudget: 36.5 });
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY, 1_000_001, "abc", "1.2.3", "", null, undefined, true])(
    "rejects invalid budget %s",
    (dailyBudget) => {
      expect(() => parseBatchMetaActionInput({ action: "update_adset_budget", adsetId: "a", dailyBudget })).toThrow(BatchActionError);
    }
  );

  it.each([
    null,
    "pause_adset",
    [],
    { action: "delete_adset", adsetId: "a" },
    { adsetId: "a" },
    { action: "pause_adset" },
    { action: "pause_adset", adsetId: "   " },
    { action: "pause_adset", adsetId: 123 },
    { action: "pause_adset", adsetId: "a".repeat(101) },
    { action: "pause_adset", adsetId: "../act_1" },
    { action: "update_campaign_budget", adsetId: "a", dailyBudget: 10 },
    { action: "update_adset_budget", adsetId: "a", dailyBudget: 10, confirmLargeChange: "yes" }
  ])("rejects malformed input %#", (raw) => {
    try {
      parseBatchMetaActionInput(raw);
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ code: "invalidInput", status: 400 });
    }
  });
});

describe("executeBatchMetaAction", () => {
  it("fails cleanly without a Meta token", async () => {
    vi.stubEnv("META_SYSTEM_USER_ACCESS_TOKEN", "  ");
    await expectActionError(executeBatchMetaAction(CLIENT, { action: "pause_adset", adsetId: "adset-1" }), "metaUnavailable", 503);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("updates an ABO ad set budget with live read, minor-unit write, readback and local update", async () => {
    const result = await executeBatchMetaAction(CLIENT, { action: "update_adset_budget", adsetId: "adset-1", dailyBudget: 36 });

    expect(mocks.request.mock.calls.map(([path, data]) => [path, data])).toEqual([
      ["1201?fields=id,name,daily_budget,lifetime_budget,status,effective_status", undefined],
      ["1201", { daily_budget: 3600 }],
      ["1201?fields=id,daily_budget,status,effective_status", undefined]
    ]);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      table: "meta_ad_sets",
      values: {
        raw: { name: "Batch 12 - ABO", daily_budget: "3600", status: "ACTIVE", effective_status: "ACTIVE" },
        status: "ACTIVE",
        effective_status: "ACTIVE"
      },
      filters: [
        ["client_id", CLIENT],
        ["id", "adset-1"]
      ]
    });
    expect(typeof updates[0].values.updated_at).toBe("string");
    expect(result).toMatchObject({
      action: "update_adset_budget",
      targetId: "adset-1",
      metaId: "1201",
      dailyBudget: 36,
      previousDailyBudget: 30,
      currency: "EUR",
      status: "ACTIVE",
      effectiveStatus: "ACTIVE"
    });
    expect(mocks.revalidate).toHaveBeenCalledWith("metrics", "creatives", "batches");
  });

  it("requires confirmation for a large budget jump and succeeds once confirmed", async () => {
    const error = await expectActionError(
      executeBatchMetaAction(CLIENT, { action: "update_adset_budget", adsetId: "adset-1", dailyBudget: 100 }),
      "confirmLargeChangeRequired",
      409
    );
    expect(error.details).toEqual({ previousDailyBudget: 30, requestedDailyBudget: 100 });
    expect(posts).toHaveLength(0);
    expect(updates).toHaveLength(0);

    const result = await executeBatchMetaAction(CLIENT, {
      action: "update_adset_budget",
      adsetId: "adset-1",
      dailyBudget: 100,
      confirmLargeChange: true
    });
    expect(posts).toEqual([{ path: "1201", data: { daily_budget: 10000 } }]);
    expect(result).toMatchObject({ dailyBudget: 100, previousDailyBudget: 30 });
  });

  it("rejects ad sets without their own daily budget (CBO or lifetime)", async () => {
    await expectActionError(
      executeBatchMetaAction(CLIENT, { action: "update_adset_budget", adsetId: "adset-cbo", dailyBudget: 40 }),
      "unsupportedBudgetType",
      400
    );
    meta["1202"] = { id: "1202", lifetime_budget: "50000", status: "ACTIVE" };
    await expectActionError(
      executeBatchMetaAction(CLIENT, { action: "update_adset_budget", adsetId: "adset-cbo", dailyBudget: 40 }),
      "unsupportedBudgetType",
      400
    );
    expect(posts).toHaveLength(0);
    expect(updates).toHaveLength(0);
  });

  it("uses the confirmed Meta readback value rather than the requested value", async () => {
    mocks.request.mockImplementation(async (path: string, data?: Row) => {
      if (data) return { success: true };
      if (path.includes("lifetime_budget")) return { id: "1201", daily_budget: "3000", status: "ACTIVE", effective_status: "ACTIVE" };
      return { id: "1201", daily_budget: "3550", status: "ACTIVE", effective_status: "ACTIVE" };
    });
    const result = await executeBatchMetaAction(CLIENT, { action: "update_adset_budget", adsetId: "adset-1", dailyBudget: 36 });
    expect(result.dailyBudget).toBe(35.5);
    expect((updates[0].values.raw as Row).daily_budget).toBe("3550");
  });

  it("fetches the account currency from Meta when missing locally", async () => {
    rows.meta_ad_accounts[0].currency = null;
    await executeBatchMetaAction(CLIENT, { action: "update_adset_budget", adsetId: "adset-1", dailyBudget: 36 });
    expect(mocks.request.mock.calls[0][0]).toBe("act_777?fields=currency");
    expect(posts).toEqual([{ path: "1201", data: { daily_budget: 3600 } }]);
  });

  it("fails without guessing when no currency is available", async () => {
    rows.meta_ad_accounts[0].currency = null;
    meta.act_777 = { id: "act_777" };
    await expectActionError(
      executeBatchMetaAction(CLIENT, { action: "update_adset_budget", adsetId: "adset-1", dailyBudget: 36 }),
      "metaError",
      400
    );
    expect(posts).toHaveLength(0);
  });

  it("updates a CBO campaign budget and mirrors it into meta_campaigns", async () => {
    const result = await executeBatchMetaAction(CLIENT, { action: "update_campaign_budget", campaignId: "campaign-1", dailyBudget: 150 });

    expect(mocks.request.mock.calls.map(([path, data]) => [path, data])).toEqual([
      ["5501?fields=id,name,daily_budget,lifetime_budget,status,effective_status", undefined],
      ["5501", { daily_budget: 15000 }],
      ["5501?fields=id,daily_budget,status,effective_status", undefined]
    ]);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      table: "meta_campaigns",
      values: {
        raw: { objective: "OUTCOME_SALES", daily_budget: "15000", status: "ACTIVE", effective_status: "ACTIVE" },
        status: "ACTIVE",
        effective_status: "ACTIVE"
      },
      filters: [
        ["client_id", CLIENT],
        ["id", "campaign-1"]
      ]
    });
    expect(result).toMatchObject({
      action: "update_campaign_budget",
      targetId: "campaign-1",
      metaId: "5501",
      dailyBudget: 150,
      previousDailyBudget: 100,
      currency: "EUR"
    });
    expect(mocks.revalidate).toHaveBeenCalled();
  });

  it("rejects campaigns without a daily campaign budget", async () => {
    meta["5501"] = { id: "5501", daily_budget: null, lifetime_budget: "90000", status: "ACTIVE" };
    await expectActionError(
      executeBatchMetaAction(CLIENT, { action: "update_campaign_budget", campaignId: "campaign-1", dailyBudget: 150 }),
      "unsupportedBudgetType",
      400
    );
  });

  it("pauses an ad set with readback and local update", async () => {
    const result = await executeBatchMetaAction(CLIENT, { action: "pause_adset", adsetId: "adset-1" });

    expect(mocks.request.mock.calls.map(([path, data]) => [path, data])).toEqual([
      ["1201", { status: "PAUSED" }],
      ["1201?fields=id,status,effective_status", undefined]
    ]);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      table: "meta_ad_sets",
      values: {
        raw: { name: "Batch 12 - ABO", daily_budget: "3000", status: "PAUSED", effective_status: "PAUSED" },
        status: "PAUSED",
        effective_status: "PAUSED"
      },
      filters: [
        ["client_id", CLIENT],
        ["id", "adset-1"]
      ]
    });
    expect(result).toMatchObject({ action: "pause_adset", targetId: "adset-1", metaId: "1201", status: "PAUSED", effectiveStatus: "PAUSED" });
    expect(mocks.revalidate).toHaveBeenCalled();
  });

  it.each([
    { action: "pause_adset", adsetId: "missing" },
    { action: "pause_adset", adsetId: "adset-other" },
    { action: "update_adset_budget", adsetId: "adset-other", dailyBudget: 10 },
    { action: "update_campaign_budget", campaignId: "missing", dailyBudget: 10 }
  ])("returns notFound for targets outside the client (%#)", async (input) => {
    await expectActionError(executeBatchMetaAction(CLIENT, input), "notFound", 404);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it("wraps Meta errors without leaking tokens", async () => {
    mocks.request.mockImplementation(async (_path: string, data?: Row) => {
      if (data) throw new MetaLaunchError("Invalid OAuth access_token=EAAsecretsecretsecretsecret123 provided", false, { code: 190 });
      return { ...meta["1201"] };
    });
    const error = await expectActionError(executeBatchMetaAction(CLIENT, { action: "pause_adset", adsetId: "adset-1" }), "metaError", 502);
    expect(JSON.stringify(error.details)).not.toContain("EAAsecret");
    expect(error.details).toMatchObject({ metaCode: 190 });
    expect(updates).toHaveLength(0);
  });
});
