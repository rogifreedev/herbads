import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ account: vi.fn() }));
vi.mock("@/lib/batch-launch", () => ({ launchAccount: mocks.account }));
import { generateBatchCopy } from "@/lib/batch-copy-ai";
import { parseBatchCopyBrief, parseGeneratedBatchCopy } from "@/lib/batch-copy-generation";

const brief = { accountId: "account-a", briefing: "Geschenkpakete mit Apfelsaft aus Suedtirol.", language: "it",
  batchName: "Bundle", campaignName: "Sales", callToAction: "SHOP_NOW" };
const copy = { primaryTexts: Array.from({ length: 5 }, (_, i) => `Testo principale ${i + 1}`),
  headlines: Array.from({ length: 5 }, (_, i) => `Titolo ${i + 1}`) };
const fetchMock = vi.fn();
function response(content: unknown = copy, finishReason = "stop") {
  return new Response(JSON.stringify({ choices: [{ finish_reason: finishReason, message: { content: JSON.stringify(content) } }] }));
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("OPENROUTER_API_KEY", "test-secret");
  vi.stubEnv("OPENROUTER_TEXT_MODEL", "test-model");
  mocks.account.mockResolvedValue({ name: "Partner" });
  fetchMock.mockResolvedValue(response());
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("batch copy validation", () => {
  it("trims input and returns only supported fields", () => {
    expect(parseBatchCopyBrief({ ...brief, briefing: ` ${brief.briefing} `, secret: "ignored" })).toEqual(brief);
  });
  it.each([null, {}, { ...brief, accountId: "" }, { ...brief, briefing: "short" },
    { ...brief, briefing: "x".repeat(5001) }, { ...brief, language: "xx" },
    { ...brief, campaignName: "x".repeat(301) }, { ...brief, callToAction: {} }])("rejects invalid input %j", (input) => {
    expect(() => parseBatchCopyBrief(input)).toThrow("invalidInput");
  });
  it("requires five distinct nonempty texts per category and strips unrelated output", () => {
    expect(parseGeneratedBatchCopy({ ...copy, description: "ignored" })).toEqual(copy);
    expect(() => parseGeneratedBatchCopy({ ...copy, headlines: ["Only one"] })).toThrow("invalidResult");
    expect(() => parseGeneratedBatchCopy({ ...copy, primaryTexts: ["a", "A ", "b", "c", "d"] })).toThrow("invalidResult");
    expect(() => parseGeneratedBatchCopy({ ...copy, primaryTexts: [null, ...copy.primaryTexts.slice(1)] })).toThrow("invalidResult");
    expect(() => parseGeneratedBatchCopy({ ...copy, headlines: ["x".repeat(81), ...copy.headlines.slice(1)] })).toThrow("invalidResult");
  });
});

describe("OpenRouter batch copy", () => {
  it("authorizes the account before sending a bounded server-only request in the selected language", async () => {
    expect(await generateBatchCopy("client", brief)).toEqual(copy);
    expect(mocks.account).toHaveBeenCalledWith("client", "account-a");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer test-secret");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.cache).toBe("no-store");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("test-model");
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.max_tokens).toBe(5000);
    expect(JSON.parse(body.messages[1].content)).toMatchObject({ language: "Italiano", briefing: brief.briefing, account: "Partner" });
    expect(body.messages[0].content).toContain("Erfinde keine Preise");
    expect(body.messages[0].content).not.toContain("test-secret");
  });
  it("does not contact the provider for invalid input, a foreign account, or missing configuration", async () => {
    await expect(generateBatchCopy("client", {})).rejects.toMatchObject({ code: "invalidInput" });
    expect(mocks.account).not.toHaveBeenCalled();
    mocks.account.mockRejectedValueOnce(new Error("DB details"));
    await expect(generateBatchCopy("client", brief)).rejects.toMatchObject({ code: "accessDenied", status: 403 });
    vi.stubEnv("OPENROUTER_API_KEY", "");
    await expect(generateBatchCopy("client", brief)).rejects.toMatchObject({ code: "unavailable" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("does not leak provider error bodies or automatically retry paid requests", async () => {
    fetchMock.mockResolvedValue(new Response("sensitive-provider-data", { status: 401 }));
    await expect(generateBatchCopy("client", brief)).rejects.toMatchObject({ message: "providerError", status: 502 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("handles provider rate limits, timeouts and streamed errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response("busy", { status: 429 }));
    await expect(generateBatchCopy("client", brief)).rejects.toMatchObject({ code: "busy", status: 429 });
    fetchMock.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
    await expect(generateBatchCopy("client", brief)).rejects.toMatchObject({ code: "timeout", status: 504 });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "secret" } })));
    await expect(generateBatchCopy("client", brief)).rejects.toMatchObject({ code: "providerError" });
  });
  it("rejects truncated or malformed model output", async () => {
    fetchMock.mockResolvedValueOnce(response(copy, "length"));
    await expect(generateBatchCopy("client", brief)).rejects.toMatchObject({ code: "invalidResult" });
    fetchMock.mockResolvedValueOnce(response({ primaryTexts: copy.primaryTexts }));
    await expect(generateBatchCopy("client", brief)).rejects.toMatchObject({ code: "invalidResult" });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "not json" } }] })));
    await expect(generateBatchCopy("client", brief)).rejects.toMatchObject({ code: "invalidResult" });
  });
});
