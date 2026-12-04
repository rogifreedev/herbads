import { beforeEach, expect, it, vi } from "vitest";
import { launchInput, feed, metaAiDisclosureReadback } from "./batch-launch-fixtures";
const mocks = vi.hoisted(() => ({ job: vi.fn(), account: vi.fn(), request: vi.fn() }));
vi.mock("@/lib/batch-launch", () => ({ getBatchLaunchJob: mocks.job, launchAccount: mocks.account }));
vi.mock("@/lib/meta/batch-launch", () => ({ metaLaunchRequest: mocks.request }));
import { inspectBatchAiDisclosure } from "@/lib/meta/batch-ai-disclosure-verification";
beforeEach(() => {
  vi.resetAllMocks();
  mocks.job.mockResolvedValue({ ad_account_id: "account", status: "failed",
    payload: { input: { ...launchInput, aiDisclosure: true, activate: true }, files: [feed], metaAccountId: "act_111" },
    state: { media: { feed: { imageHash: "hash" } } } });
  mocks.account.mockResolvedValue({ meta_account_id: "act_111" });
  mocks.request.mockImplementation(async (_path, values) => values ? { success: true } : { data: [] });
});
it("only reads the scoped account unless validation was explicitly requested", async () => {
  await inspectBatchAiDisclosure("client", "job");
  expect(mocks.job).toHaveBeenCalledWith("client", "job");
  expect(mocks.account).toHaveBeenCalledWith("client", "account");
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(mocks.request.mock.calls[0][1]).toBeUndefined();
});
it("never creates or activates anything, including for activation-enabled jobs", async () => {
  await inspectBatchAiDisclosure("client", "job", true);
  expect(mocks.request).toHaveBeenCalledTimes(2);
  for (const [path, values] of mocks.request.mock.calls.slice(1)) {
    expect(path).toBe("act_111/adcreatives");
    expect(values.execution_options).toEqual(["validate_only"]);
    expect(values).not.toHaveProperty("status");
    expect(values).not.toHaveProperty("adset_id");
    expect(values.generative_asset_spec).toEqual(metaAiDisclosureReadback.generative_asset_spec);
  }
});
it("rejects account mismatches before Meta requests", async () => {
  mocks.account.mockResolvedValue({ meta_account_id: "act_222" });
  await expect(inspectBatchAiDisclosure("client", "job", true)).rejects.toThrow(/Werbekonto/);
  expect(mocks.request).not.toHaveBeenCalled();
});
