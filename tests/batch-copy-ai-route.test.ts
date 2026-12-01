import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ generate: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/batch-copy-ai", () => ({ generateBatchCopy: mocks.generate }));
vi.mock("@/lib/user-theme", () => ({ getThemeUserEmail: mocks.user }));
import { POST } from "@/app/api/clients/[clientId]/batches/launch/generate-copy/route";
import { CopyGenerationError } from "@/lib/batch-copy-generation";
const context = { params: Promise.resolve({ clientId: "client" }) };
const body = { accountId: "account", briefing: "A useful campaign brief", language: "de" };
function request(extraHeaders: Record<string, string> = {}, payload = JSON.stringify(body)) {
  return new Request("https://example.com/api/generate-copy", { method: "POST",
    headers: { origin: "https://example.com", "content-type": "application/json", ...extraHeaders }, body: payload });
}
beforeEach(() => { vi.clearAllMocks(); mocks.user.mockResolvedValue("person@example.com"); mocks.generate.mockResolvedValue({ primaryTexts: [], headlines: [] }); });
describe("AI copy route", () => {
  it("passes the authorized client and input without caching", async () => {
    const req = request();
    const response = await POST(req, context);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.generate).toHaveBeenCalledWith("client", body, req.signal);
  });
  it.each(["https://evil.example", "null", "", "bad-origin"])("blocks origin %s", async (origin) => {
    expect((await POST(request({ origin }), context)).status).toBe(403);
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("requires an authenticated allowed user", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await POST(request(), context)).status).toBe(401);
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("rejects malformed, oversized and non-JSON requests", async () => {
    expect((await POST(request({}, "bad JSON"), context)).status).toBe(400);
    expect((await POST(request({ "content-type": "text/plain" }), context)).status).toBe(415);
    expect((await POST(request({ "content-length": "30001" }), context)).status).toBe(413);
    expect((await POST(request({}, " ".repeat(30001)), context)).status).toBe(413);
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("returns only controlled errors", async () => {
    mocks.generate.mockRejectedValueOnce(new CopyGenerationError("timeout", 504));
    const response = await POST(request(), context);
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({ errorCode: "timeout" });
    mocks.generate.mockRejectedValueOnce(new Error("secret"));
    expect(await (await POST(request(), context)).json()).toEqual({ errorCode: "providerError" });
  });
  it("blocks concurrent calls and releases the user after completion", async () => {
    let release!: (value: object) => void;
    mocks.generate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const first = POST(request(), context);
    await vi.waitFor(() => expect(mocks.generate).toHaveBeenCalledTimes(1));
    expect((await POST(request(), context)).status).toBe(429);
    release({ primaryTexts: [], headlines: [] });
    expect((await first).status).toBe(200);
    expect((await POST(request(), context)).status).toBe(200);
  });
});
