import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), inspect: vi.fn() }));
vi.mock("@/lib/user-theme", () => ({ getThemeUserEmail: mocks.user }));
vi.mock("@/lib/meta/batch-ai-disclosure-verification", () => ({ inspectBatchAiDisclosure: mocks.inspect }));
import { GET } from "@/app/api/clients/[clientId]/batches/launch/[jobId]/ai-disclosure-check/route";
const clientId = "00ddad47-0c9b-4db2-a6a6-d1eb0603c002";
const jobId = "6f355d3c-3fa1-4498-bff1-8313a8999a02";
const context = { params: Promise.resolve({ clientId, jobId }) };
beforeEach(() => { vi.resetAllMocks(); mocks.user.mockResolvedValue("user@herb-media.com"); mocks.inspect.mockResolvedValue({}); });
it("requires a verified allowed user", async () => {
  mocks.user.mockResolvedValue(null);
  expect((await GET(new Request("https://example.com/check"), context)).status).toBe(401);
  expect(mocks.inspect).not.toHaveBeenCalled();
});
it("keeps results private and defaults to reads", async () => {
  const response = await GET(new Request("https://example.com/check"), context);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.inspect).toHaveBeenCalledWith(clientId, jobId, false);
});
it("only enables validation with the explicit flag", async () => {
  await GET(new Request("https://example.com/check?validate=1"), context);
  expect(mocks.inspect).toHaveBeenCalledWith(clientId, jobId, true);
});
it("rejects invalid IDs before inspection", async () => {
  expect((await GET(new Request("https://example.com/check"), { params: Promise.resolve({ clientId, jobId: "bad" }) })).status).toBe(400);
  expect(mocks.inspect).not.toHaveBeenCalled();
});
