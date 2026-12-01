import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), inspect: vi.fn() }));
vi.mock("@/lib/user-theme", () => ({ getThemeUserEmail: mocks.user }));
vi.mock("@/lib/meta/batch-catalog-verification", () => ({ inspectBatchCatalogCreative: mocks.inspect }));
import { GET } from "@/app/api/clients/[clientId]/batches/launch/[jobId]/catalog-check/route";
const clientId = "d3530272-c736-4bf3-902d-f4977b7591e1";
const jobId = "0e3db714-3f84-4f6d-9e46-2584108fee44";
const context = { params: Promise.resolve({ clientId, jobId }) };
beforeEach(() => { vi.resetAllMocks(); mocks.user.mockResolvedValue("user@herb-media.com"); mocks.inspect.mockResolvedValue({ published: { matches: false } }); });
it("requires a verified allowed user", async () => {
  mocks.user.mockResolvedValue(null);
  expect((await GET(new Request("https://example.com/check"), context)).status).toBe(401);
  expect(mocks.inspect).not.toHaveBeenCalled();
});
it.each(["-1", "1.5", "NaN", "10000"])("rejects invalid index %s", async (index) => {
  expect((await GET(new Request(`https://example.com/check?index=${index}`), context)).status).toBe(400);
  expect(mocks.inspect).not.toHaveBeenCalled();
});
it("keeps results private and defaults to reads only", async () => {
  const response = await GET(new Request("https://example.com/check"), context);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.inspect).toHaveBeenCalledWith(clientId, jobId, 0, false);
});
it("supports explicit nonmutating validation", async () => {
  await GET(new Request("https://example.com/check?index=2&validate=1"), context);
  expect(mocks.inspect).toHaveBeenCalledWith(clientId, jobId, 2, true);
});
