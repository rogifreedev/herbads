import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listMetaAdAccounts } from "@/lib/meta/ad-accounts";
import { getMetaAccountInsightsForClient, syncMetaForClient } from "@/lib/meta/sync";

vi.mock("@/lib/cache-tags", () => ({ META_DATA_CACHE_TAGS: [], revalidateCacheTags: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({
  createSupabaseServiceRoleClient: () => ({
    from: () => ({
      select() { return this; },
      eq() { return this; },
      limit() { return this; },
      insert() { return this; },
      update() { return this; },
      order() { return this; },
      range: () => ({ data: [] }),
      upsert: () => ({ error: null }),
      single: () => ({ data: { id: "local", meta_account_id: "act_111", currency: "EUR" } })
    }),
    rpc: () => ({ error: null })
  })
}));

const request = vi.fn<typeof fetch>();
const range = { since: "2026-12-01", until: "2026-12-02" };

beforeEach(() => {
  vi.stubGlobal("fetch", request);
  vi.stubEnv("META_API_VERSION", "v20.0");
  vi.stubEnv("META_SYSTEM_USER_ACCESS_TOKEN", "system-token");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  request.mockReset();
});

function graphRequests() {
  return request.mock.calls.map(([input, init]) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://graph.facebook.com");
    expect(url.pathname.startsWith("/v27.0/")).toBe(true);
    expect(url.searchParams.has("access_token")).toBe(false);
    expect(init?.headers).toMatchObject({ Authorization: "Bearer system-token" });
    return url;
  });
}

describe("Meta sync and account discovery", () => {
  it("uses v27 for account discovery including older paging links and preserves encoded cursors", async () => {
    request.mockResolvedValueOnce(Response.json({
      data: [{ id: "act_111" }],
      paging: { next: "https://graph.facebook.com/v20.0/me/adaccounts?after=A%2BB%3D&access_token=old" }
    })).mockResolvedValueOnce(Response.json({ data: [{ id: "act_222" }] }));
    const { accounts } = await listMetaAdAccounts();
    expect(accounts.map((item) => item.id)).toEqual(["act_111", "act_222"]);
    const urls = graphRequests();
    expect(urls.map((url) => url.pathname)).toEqual(["/v27.0/me/adaccounts", "/v27.0/me/adaccounts"]);
    expect(urls[1].searchParams.get("after")).toBe("A+B=");
  });

  it("keeps daily account insight settings and follows Graph pagination on v27", async () => {
    request.mockResolvedValueOnce(Response.json({
      data: [{ date_start: range.since, spend: "1.20" }],
      paging: { next: "https://graph.facebook.com/v25.0/act_111/insights?after=abc&access_token=old" }
    })).mockResolvedValueOnce(Response.json({ data: [{ date_start: range.until, spend: "4" }] }));
    const { rows } = await getMetaAccountInsightsForClient("client", range);
    expect(rows.map((item) => item.spend)).toEqual([1.2, 4]);
    const [first, next] = graphRequests();
    expect(first.pathname).toBe("/v27.0/act_111/insights");
    expect(first.searchParams.get("level")).toBe("account");
    expect(first.searchParams.get("use_account_attribution_setting")).toBe("true");
    expect(first.searchParams.get("time_increment")).toBe("1");
    expect(JSON.parse(first.searchParams.get("time_range")!)).toEqual(range);
    expect(next.pathname).toBe(first.pathname);
    expect(next.searchParams.get("after")).toBe("abc");
  });

  it("pins campaign, ad set, ad, media, multi-ID and demographic requests in a full sync", async () => {
    request.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/ads")) return Response.json({ data: [{ id: "222", creative: { id: "333" } }] });
      if (url.searchParams.get("ids") === "333") return Response.json({ "333": { id: "333", video_id: "444", image_hash: "image" } });
      if (url.searchParams.get("ids") === "444") return Response.json({ "444": { id: "444" } });
      return Response.json({ data: [] });
    });
    const summary = await syncMetaForClient("client", { ...range, replaceExisting: false });
    expect(summary).toMatchObject({ ads: 1, creatives: 1, breakdownErrorCount: 0 });
    const urls = graphRequests();
    expect(urls.map((url) => url.pathname)).toEqual(expect.arrayContaining([
      "/v27.0/act_111", "/v27.0/act_111/campaigns", "/v27.0/act_111/adsets", "/v27.0/act_111/ads", "/v27.0/act_111/adimages"
    ]));
    expect(urls.filter((url) => url.pathname === "/v27.0/").map((url) => url.searchParams.get("ids"))).toEqual(["333", "444"]);
    expect(urls.map((url) => url.searchParams.get("breakdowns")).filter(Boolean)).toEqual(["country", "age", "gender"]);
  });
});
