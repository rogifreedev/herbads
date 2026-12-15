import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectGoogleAds, googleConfig, reportDates, validateImport } from "@/lib/google-ads/api";
import { importGoogleAds } from "@/lib/google-ads/import";
import { formatCustomerId } from "@/lib/google-ads/types";
import { getPageTitle, replaceClientInPath } from "@/lib/routes";
import { navItems } from "@/lib/navigation";

const service = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/service-role", () => ({ createSupabaseServiceRoleClient: service }));

const request = vi.fn<typeof fetch>();
const customerId = "1234567890";
const clientId = "76957363-88f4-4b54-bbc4-4f97f5137d6a";
const account = { id: customerId, descriptiveName: "Example", status: "ENABLED", manager: false, currencyCode: "EUR", timeZone: "Europe/Berlin" };
const campaign = { id: "9123456789012345678", name: "Brand", advertisingChannelType: "SEARCH", status: "ENABLED" };
const row = { campaign, segments: { date: "2026-03-29" }, metrics: { costMicros: "2100000", clicks: "2", conversions: 0.75 } };
const json = (body: object, status = 200) => Response.json(body, { status });
const login = () => request.mockResolvedValueOnce(json({ access_token: "access" }));
const list = () => request.mockResolvedValueOnce(json({ results: [{ customerClient: account }] }));

function database() {
  const ops = {
    from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(), lt: vi.fn().mockReturnThis(), delete: vi.fn().mockReturnThis(),
    insert: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { id: clientId } }),
    single: vi.fn().mockResolvedValue({ data: { id: "staged" } }), rpc: vi.fn().mockResolvedValue({ error: null })
  };
  service.mockReturnValue(ops);
  return ops;
}

beforeEach(() => {
  vi.stubGlobal("fetch", request);
  vi.stubEnv("GOOGLE_ADS_LOGIN_CUSTOMER_ID", "999-111-2222");
  vi.stubEnv("GOOGLE_ADS_DEVELOPER_TOKEN", "developer");
  vi.stubEnv("GOOGLE_ADS_CLIENT_ID", "oauth-client");
  vi.stubEnv("GOOGLE_ADS_CLIENT_SECRET", "secret");
  vi.stubEnv("GOOGLE_ADS_REFRESH_TOKEN", "refresh");
  vi.stubEnv("GOOGLE_ADS_API_VERSION", "v26");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("Google Ads", () => {
  it("places the account-specific pages immediately after Meta", () => {
    const google = navItems[navItems.findIndex((item) => item.title === "metaAds") + 1];
    expect(google.title).toBe("googleAds");
    expect(google.children?.map((item) => getPageTitle(item.href))).toEqual(["nav.googleCampaigns", "nav.googleSettings"]);
    expect(replaceClientInPath("/clients/old/google-ads/settings", "new")).toBe("/clients/new/google-ads/settings");
    expect(formatCustomerId(customerId)).toBe("123-456-7890");
  });

  it("excludes today using the account date on either side of midnight and DST", () => {
    const time = new Date("2026-03-29T22:30:00Z");
    expect(reportDates("Europe/Berlin", 2, time)).toEqual({ start_date: "2026-03-28", end_date: "2026-03-29" });
    expect(reportDates("America/New_York", 1, time)).toEqual({ start_date: "2026-03-28", end_date: "2026-03-28" });
  });

  it.each([0, -1, 366, 1.1, null, "30"])("rejects invalid days %s", (days) => {
    expect(() => validateImport({ customerId, days })).toThrow("invalid");
  });

  it("rejects invalid customer IDs and missing server configuration", async () => {
    expect(() => validateImport({ customerId: "../other", days: 30 })).toThrow("invalid");
    vi.stubEnv("GOOGLE_ADS_DEVELOPER_TOKEN", "");
    expect(googleConfig()).toBeNull();
    await expect(connectGoogleAds()).rejects.toThrow("configuration");
    expect(request).not.toHaveBeenCalled();
  });

  it("uses the MCC and handles pagination, duplicates, disabled and manager accounts", async () => {
    login();
    request.mockResolvedValueOnce(json({ results: [
      { customerClient: { ...account, id: "0123456789", manager: true } },
      { customerClient: { ...account, id: "9876543210", status: "CANCELED" } },
      { customerClient: account }
    ], nextPageToken: "page2" }));
    list();
    const google = await connectGoogleAds();
    expect(await google.accounts()).toEqual([{ id: customerId, name: "Example", currency: "EUR", timeZone: "Europe/Berlin" }]);
    expect(request.mock.calls[1][0]).toContain("customers/9991112222/googleAds:search");
    expect(request.mock.calls[1][1]?.headers).toMatchObject({ "login-customer-id": "9991112222", "developer-token": "developer", Authorization: "Bearer access" });
    expect(JSON.parse(String(request.mock.calls[2][1]?.body)).pageToken).toBe("page2");
    expect(String(request.mock.calls[1][1]?.body)).not.toContain("secret");
  });

  it("uses just four credentials and resolves the right MCC for both reports", async () => {
    const db = database();
    vi.stubEnv("GOOGLE_ADS_LOGIN_CUSTOMER_ID", undefined);
    vi.stubEnv("GOOGLE_ADS_API_VERSION", undefined);
    login();
    request.mockResolvedValueOnce(json({ resourceNames: [
      "customers/9991112222", "customers/1111111111", "customers/1111111111", "customers/invalid"
    ] }));
    request.mockResolvedValueOnce(json({ results: [{ customerClient: { ...account, id: "8888888888" } }] }));
    list();
    request.mockResolvedValueOnce(json({})).mockResolvedValueOnce(json({}));
    await importGoogleAds(clientId, { customerId, days: 7, manager: "1111111111" });
    const calls = request.mock.calls;
    expect(calls[1][0]).toBe("https://googleads.googleapis.com/v26/customers:listAccessibleCustomers");
    expect(calls[1][1]?.method).toBe("GET");
    expect(calls[1][1]?.headers).not.toHaveProperty("login-customer-id");
    expect(calls).toHaveLength(6);
    for (const [url, options] of calls.slice(4)) {
      expect(url).toContain(`/customers/${customerId}/googleAds:search`);
      expect(options?.headers).toHaveProperty("login-customer-id", "9991112222");
    }
    expect(db.rpc).toHaveBeenCalledOnce();
  });

  it("deduplicates accounts across managers and tolerates one inaccessible root", async () => {
    vi.stubEnv("GOOGLE_ADS_LOGIN_CUSTOMER_ID", "");
    login();
    request.mockResolvedValueOnce(json({ resourceNames: ["customers/1111111111", "customers/2222222222", "customers/3333333333"] }));
    request.mockResolvedValueOnce(json({}, 403));
    list();
    list();
    const google = await connectGoogleAds();
    expect(await google.accounts()).toEqual([{ id: customerId, name: "Example", currency: "EUR", timeZone: "Europe/Berlin" }]);
  });

  it("does not expand access when an explicit MCC is misconfigured or denied", async () => {
    vi.stubEnv("GOOGLE_ADS_LOGIN_CUSTOMER_ID", "bad-id");
    expect(googleConfig()).toBeNull();
    vi.stubEnv("GOOGLE_ADS_LOGIN_CUSTOMER_ID", "9991112222");
    login();
    request.mockResolvedValueOnce(json({}, 403));
    const google = await connectGoogleAds();
    await expect(google.accounts()).rejects.toThrow("access");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("never imports an account without a verified MCC association", async () => {
    const db = database();
    vi.stubEnv("GOOGLE_ADS_LOGIN_CUSTOMER_ID", undefined);
    login();
    request.mockResolvedValueOnce(json({}));
    await expect(importGoogleAds(clientId, { customerId, days: 1 })).rejects.toThrow("account");
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("rejects a forged or revoked account before importing", async () => {
    const db = database();
    login();
    list();
    await expect(importGoogleAds(clientId, { customerId: "0000000001", days: 1 })).rejects.toThrow("account");
    expect(request).toHaveBeenCalledTimes(2);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("stages both reports with exact IDs and fractional conversions, then publishes once", async () => {
    const db = database();
    login();
    list();
    request.mockResolvedValueOnce(json({ results: [row] })).mockResolvedValueOnce(json({ results: [
      { ...row, adGroup: { id: "101", name: "Search" }, adGroupAd: { status: "PAUSED", ad: { id: "201", type: "RESPONSIVE_SEARCH_AD" } } }
    ] }));
    await expect(importGoogleAds(clientId, { customerId, days: 30 })).resolves.toMatchObject({ campaigns: 1, ads: 1 });
    expect(db.insert.mock.calls[1][0][0]).toMatchObject({ campaign_id: campaign.id, cost_micros: "2100000", conversions: 0.75, ad_id: "" });
    expect(db.insert.mock.calls[2][0][0]).toMatchObject({ ad_id: "201", ad_group_id: "101", status: "PAUSED" });
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith("finish_google_ads_import", { p_client_id: clientId, p_import_id: "staged" });
  });

  it("cleans up an interrupted import without publishing it or returning provider diagnostics", async () => {
    const db = database();
    login();
    list();
    request.mockResolvedValueOnce(json({ results: [row] })).mockResolvedValueOnce(json({ error: "sensitive details" }, 429));
    await expect(importGoogleAds(clientId, { customerId, days: 7 })).rejects.toThrow(/^quota$/);
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.eq).toHaveBeenCalledWith("id", "staged");
    expect(db.is).toHaveBeenLastCalledWith("completed_at", null);
  });
});
