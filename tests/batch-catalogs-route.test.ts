import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ catalogs: vi.fn() }));
vi.mock("@/lib/batch-launch", () => ({ getBatchLaunchCatalogs: mocks.catalogs }));
import { GET } from "@/app/api/clients/[clientId]/batches/launch/catalogs/route";
const context = { params: Promise.resolve({ clientId: "client" }) };
beforeEach(() => { vi.clearAllMocks(); mocks.catalogs.mockResolvedValue({ catalogs: [] }); });
describe("catalog picker route", () => {
  it("passes client ownership, account and explicit refresh without public caching", async () => {
    const response = await GET(new Request("https://example.com/catalogs?accountId=account&refresh=1"), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.catalogs).toHaveBeenCalledWith("client", "account", undefined, true);
  });
  it("scopes product sets to the requested catalog", async () => {
    await GET(new Request("https://example.com/catalogs?accountId=account&catalogId=123"), context);
    expect(mocks.catalogs).toHaveBeenCalledWith("client", "account", "123", false);
  });
  it("surfaces access errors instead of showing an empty list", async () => {
    mocks.catalogs.mockRejectedValue(new Error("Access denied"));
    const response = await GET(new Request("https://example.com/catalogs?accountId=foreign"), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Access denied" });
  });
});
