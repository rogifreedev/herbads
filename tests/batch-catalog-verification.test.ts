import { beforeEach, describe, expect, it, vi } from "vitest";
import { launchInput, feed } from "./batch-launch-fixtures";
import { productExtensionCreativeFields } from "@/lib/batch-product-extension";

const mocks = vi.hoisted(() => ({ job: vi.fn(), account: vi.fn(), request: vi.fn() }));
vi.mock("@/lib/batch-launch", () => ({ getBatchLaunchJob: mocks.job, launchAccount: mocks.account }));
vi.mock("@/lib/meta/batch-launch", () => ({ metaLaunchRequest: mocks.request }));
import { inspectBatchCatalogCreative } from "@/lib/meta/batch-catalog-verification";
const config = { catalogId: "12345", productSetId: "67890" };
const job = () => ({
  ad_account_id: "account", payload: { input: { ...launchInput, productExtension: config }, files: [feed], metaAccountId: "act_111" },
  state: { adsetId: "100", ads: { "ad-1": { adId: "300", creativeId: "200" } }, media: { feed: { imageHash: "hash" } } }
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.job.mockResolvedValue(job());
  mocks.account.mockResolvedValue({ meta_account_id: "act_111" });
  mocks.request.mockResolvedValue({ id: "300", account_id: "111", adset_id: "100",
    creative: { id: "201", ...productExtensionCreativeFields(config) } });
});

describe("read-only catalog inspection", () => {
  it("reads the current published creative instead of the saved upload or a draft", async () => {
    const result = await inspectBatchCatalogCreative("client", "job");
    expect(mocks.job).toHaveBeenCalledWith("client", "job");
    expect(mocks.account).toHaveBeenCalledWith("client", "account");
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request.mock.calls[0][0]).toMatch(/^300\?fields=/);
    expect(mocks.request.mock.calls[0][1]).toBeUndefined();
    expect(result).toMatchObject({ creativeId: "201", published: { matches: true } });
    expect(result).not.toHaveProperty("copy");
  });
  it("only sends validate_only even when the saved job requested live activation", async () => {
    const row = job(); row.payload.input.activate = true;
    mocks.job.mockResolvedValue(row);
    mocks.request.mockResolvedValueOnce({ id: "300", account_id: "111", adset_id: "100", creative: { id: "201" } })
      .mockResolvedValueOnce({ success: true });
    const result = await inspectBatchCatalogCreative("client", "job", 0, true);
    expect(result.validation).toEqual({ success: true });
    expect(mocks.request.mock.calls[1]).toEqual(["act_111/adcreatives", expect.objectContaining({
      execution_options: ["validate_only"], format_transformation_spec: [
        { format: "SA_COLLECTION", data_source: ["CATALOG"] }, { format: "CAROUSEL", data_source: ["NONE"] }
      ]
    })]);
    expect(mocks.request.mock.calls.some(([, body]) => body?.status)).toBe(false);
  });
  it("does not report a published catalog-ad collection as the requested manual-upload collection", async () => {
    mocks.request.mockResolvedValue({ id: "300", account_id: "111", adset_id: "100", creative: {
      id: "201", ...productExtensionCreativeFields(config), format_transformation_spec: [
        { format: "da_collection", data_source: ["catalog"] }, { format: "carousel", data_source: ["none"] }
      ]
    } });
    const result = await inspectBatchCatalogCreative("client", "job");
    expect(result.published).toMatchObject({ collectionEnabled: false, matches: false });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request.mock.calls[0][1]).toBeUndefined();
  });
  it("includes saved AI disclosure in validate-only requests without publishing", async () => {
    const row = job(); row.payload.input.aiDisclosure = true;
    mocks.job.mockResolvedValue(row);
    mocks.request.mockResolvedValueOnce({ id: "300", account_id: "111", adset_id: "100", creative: { id: "201" } })
      .mockResolvedValueOnce({ success: true });
    expect((await inspectBatchCatalogCreative("client", "job", 0, true)).validation?.success).toBe(true);
    expect(mocks.request.mock.calls[1]).toEqual(["act_111/adcreatives", expect.objectContaining({
      generative_asset_spec: { transparency_metadata: { self_disclosure: { enroll_status: "OPT_IN" } } },
      execution_options: ["validate_only"]
    }), false, "v27.0"]);
  });
  it.each([-1, 0.5, 1, NaN])("rejects invalid group index %s before contacting Meta", async (index) => {
    await expect(inspectBatchCatalogCreative("client", "job", index)).rejects.toThrow();
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it("rejects an account mismatch", async () => {
    mocks.account.mockResolvedValue({ meta_account_id: "act_999" });
    await expect(inspectBatchCatalogCreative("client", "job")).rejects.toThrow(/Werbekonto/);
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it.each([{ account_id: "999" }, { adset_id: "999" }, { creative: undefined }])("rejects a foreign or incomplete Meta result %j", async (change) => {
    mocks.request.mockResolvedValue({ id: "300", account_id: "111", adset_id: "100", creative: { id: "201" }, ...change });
    await expect(inspectBatchCatalogCreative("client", "job", 0, true)).rejects.toThrow(/Meta-Anzeige/);
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });
});
