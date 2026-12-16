import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  database: vi.fn(),
  meta: vi.fn(),
  media: vi.fn(),
  insert: vi.fn(),
  existing: vi.fn(),
  identities: vi.fn(),
  options: vi.fn(),
  leadForm: vi.fn(),
  rpc: vi.fn(),
  catalog: vi.fn(),
  list: vi.fn(),
  leadForms: vi.fn(),
  validateLeadForm: vi.fn()
}));
let storedCurrency: string | null;
let storedCampaignStatus: string;
let storedCampaignAvailable: boolean;
let storedDailyBudget: number;
let storedLifetimeBudget: number;
let liveDailyBudget: number;
let liveLifetimeBudget: number;
let storedTemplate: typeof template | null;
let variantSource: BatchLaunchJobRow | null;
let requestJob: BatchLaunchJobRow | null;
vi.mock("@/lib/meta/batch-identities", () => ({ getLiveBatchIdentities: mocks.identities }));
vi.mock("@/lib/meta/batch-catalogs", () => ({ validateLiveBatchProductExtension: mocks.catalog }));
vi.mock("@/lib/meta/batch-lead-forms", () => ({ getLiveBatchLeadForms: mocks.leadForms, validateLiveBatchLeadForm: mocks.validateLeadForm }));
vi.mock("@/lib/supabase/service-role", () => ({ createSupabaseServiceRoleClient: mocks.database }));
vi.mock("@/lib/batch-launch-drive", () => ({ listBatchMedia: mocks.media }));
vi.mock("@/lib/meta/batch-launch", async (original) => ({
  ...(await original<typeof import("@/lib/meta/batch-launch")>()),
  getLiveBatchLeadFormId: mocks.leadForm,
  getLiveBatchOptions: mocks.options,
  metaLaunchList: mocks.list,
  metaLaunchRequest: mocks.meta
}));
import { createBatchLaunch, getBatchLaunchLeadForms, getBatchVariantDraft, saveLaunchPreset, mapLaunchJob, type BatchLaunchJobRow } from "@/lib/batch-launch";
import { campaign, feed, story, launchInput, template } from "./batch-launch-fixtures";
import { BATCH_CAMPAIGN_FIELDS, BATCH_TEMPLATE_FIELDS, MetaLaunchError } from "@/lib/meta/batch-launch";

beforeEach(() => {
  vi.stubEnv("META_SYSTEM_USER_ACCESS_TOKEN", "test-token");
  storedCurrency = "EUR";
  storedCampaignStatus = "ACTIVE";
  storedCampaignAvailable = true;
  storedDailyBudget = 0;
  storedLifetimeBudget = 0;
  liveDailyBudget = 0;
  liveLifetimeBudget = 0;
  storedTemplate = structuredClone(template);
  variantSource = null;
  requestJob = null;
  vi.clearAllMocks();
  mocks.insert.mockReset();
  mocks.catalog.mockReset().mockResolvedValue(undefined);
  mocks.list.mockReset().mockResolvedValue([]);
  mocks.leadForms.mockReset().mockResolvedValue({ forms: [], templateFormId: null });
  mocks.validateLeadForm.mockReset().mockResolvedValue(undefined);
  mocks.existing.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-15T22:30:00Z"));
  mocks.media.mockResolvedValue({ files: [feed] });
  mocks.identities.mockResolvedValue({
    pages: [{ id: launchInput.copy.pageId, name: "Page" }],
    instagramAccounts: [{ id: launchInput.copy.instagramId, name: "Instagram" }]
  });
  mocks.options.mockResolvedValue({
    campaigns: [campaign],
    templates: [{ id: template.id, name: "Template", campaignId: campaign.id, raw: template }]
  });
  mocks.leadForm.mockResolvedValue("123456");
  mocks.meta.mockImplementation(async (path: string) => {
    if (path.startsWith("act_111?")) return { id: "act_111", account_id: "111", currency: "USD", name: "US" };
    if (path.startsWith(`${campaign.id}?`)) return { ...campaign, account_id: "111", daily_budget: String(liveDailyBudget), lifetime_budget: String(liveLifetimeBudget) };
    if (path.startsWith(`${template.id}?`)) return { ...template, status: "PAUSED", campaign_id: "other" };
    return { success: true };
  });
  mocks.database.mockReturnValue({
    rpc: mocks.rpc,
    from(table: string) {
      let inserted: Partial<BatchLaunchJobRow> = {};
      let selection = "";
      const query = {
        update(value: { currency: string }) {
          if (table === "meta_ad_accounts") storedCurrency = value.currency;
          return query;
        },
        select(value: string) {
          selection = value;
          return query;
        },
        eq() {
          return query;
        },
        in() {
          return query;
        },
        limit() {
          return query;
        },
        order() {
          return query;
        },
        then(resolve: (value: unknown) => unknown) {
          const data =
            table === "meta_campaigns"
              ? storedCampaignAvailable
                ? [{ meta_campaign_id: campaign.id, name: campaign.name, objective: campaign.objective, status: storedCampaignStatus,
                    raw: { ...campaign, daily_budget: storedDailyBudget, lifetime_budget: storedLifetimeBudget } }]
                : []
              : table === "meta_ad_sets"
                ? storedTemplate
                  ? [{ meta_adset_id: template.id, name: "Template", raw: storedTemplate }]
                  : []
                : mocks.existing();
          return Promise.resolve({ data, error: null }).then(resolve);
        },
        insert(value: Partial<BatchLaunchJobRow>) {
          inserted = value;
          mocks.insert(value);
          return query;
        },
        maybeSingle: async () => ({ data: table === "batch_launch_jobs" ? selection === "variant_number" ? { variant_number: 2 } : requestJob : { drive_folder_id: "folder", name: "01_Batch" }, error: null }),
        single: async () => ({
          data:
            table === "meta_ad_accounts"
              ? { id: "account", client_id: "client", meta_account_id: "act_111", currency: storedCurrency }
              : variantSource && !Object.keys(inserted).length ? variantSource : { ...inserted, id: "job", status: "pending", state: {}, updated_at: new Date().toISOString() },
          error: table === "batch_launch_jobs" ? (mocks.insert.mock.results.at(-1)?.value ?? null) : null
        })
      };
      return query;
    }
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("batch creation defaults", () => {
  it("snapshots original media by default and rejects conflicting or invalid flags", async () => {
    await expect(createBatchLaunch("client", { ...launchInput, originalMediaOnly: "false" as never })).rejects.toThrow(/Originalmedien/);
    await expect(createBatchLaunch("client", { ...launchInput, originalMediaOnly: true,
      productExtension: { catalogId: "123", productSetId: "456" } })).rejects.toThrow(/Katalog/);
    expect(mocks.insert).not.toHaveBeenCalled();
    await createBatchLaunch("client", launchInput);
    expect(mocks.insert.mock.calls[0][0].payload.input.originalMediaOnly).toBe(true);
  });
  it.each([true, false])("blocks oversized images before queueing even with original media set to %s", async (originalMediaOnly) => {
    mocks.media.mockResolvedValue({ files: [{ ...feed, size: 28_000_001 }] });
    await expect(createBatchLaunch("client", { ...launchInput, originalMediaOnly })).rejects.toThrow(/28 MB/);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("stores manual placements with the account preset and reuses them in the queued job", async () => {
    const settings = { ...launchInput.settings, placements: { mode: "manual" as const, positions: ["facebook.feed" as const] } };
    await saveLaunchPreset("client", "account", { ...settings, id: "", name: "Feed" });
    expect(mocks.insert.mock.calls[0][0].settings.placements).toEqual(settings.placements);
    await createBatchLaunch("client", { ...launchInput, settings });
    const queued = mocks.insert.mock.calls[1][0].payload;
    expect(queued.input.settings.placements).toEqual(settings.placements);
    expect(queued.adsetPayload.targeting).toMatchObject({ publisher_platforms: ["facebook"], facebook_positions: ["feed"] });
  });
  it.each([true, false])("persists the selected AI disclosure value (%s)", async (aiDisclosure) => {
    await createBatchLaunch("client", { ...launchInput, aiDisclosure });
    expect(mocks.insert.mock.calls[0][0].payload.input.aiDisclosure).toBe(aiDisclosure);
  });
  it("rejects a string disclosure before accessing accounts or media", async () => {
    await expect(createBatchLaunch("client", { ...launchInput, aiDisclosure: "false" as unknown as boolean }))
      .rejects.toThrow(/KI-Medienkennzeichnung/);
    expect(mocks.media).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("checks the catalog before queueing and persists the opt-in without changing adset optimization", async () => {
    const productExtension = { catalogId: "12345", productSetId: "67890" };
    await createBatchLaunch("client", { ...launchInput, productExtension });
    expect(mocks.catalog).toHaveBeenCalledWith("act_111", productExtension);
    const payload = mocks.insert.mock.calls[0][0].payload;
    expect(payload.input.productExtension).toEqual(productExtension);
    expect(payload.adsetPayload.promoted_object).toEqual(template.promoted_object);
    expect(payload.adsetPayload.status).toBe("PAUSED");
  });
  it("never queues an unavailable catalog selection", async () => {
    mocks.catalog.mockRejectedValue(new Error("Catalog access revoked"));
    await expect(createBatchLaunch("client", { ...launchInput, productExtension: { catalogId: "12345", productSetId: "67890" } })).rejects.toThrow(/revoked/);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("rejects malformed catalog IDs before Drive or database work", async () => {
    await expect(createBatchLaunch("client", { ...launchInput, productExtension: { catalogId: "no", productSetId: "67890" } })).rejects.toThrow(/Katalog/);
    expect(mocks.media).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("resolves null account currency before converting a USD budget to cents", async () => {
    storedCurrency = null;
    await createBatchLaunch("client", { ...launchInput, settings: { ...launchInput.settings, dailyBudget: "15.01" } });
    expect(storedCurrency).toBe("USD");
    expect(mocks.insert.mock.calls[0][0].payload.adsetPayload.daily_budget).toBe(1501);
    expect(mocks.meta).toHaveBeenCalledWith("act_111?fields=id,account_id,name,currency");
  });
  it("does not validate or queue a Meta launch if its currency cannot be resolved", async () => {
    storedCurrency = null;
    mocks.meta.mockRejectedValue(new Error("Unavailable"));
    await expect(createBatchLaunch("client", launchInput)).rejects.toThrow(/Kontowaehrung/);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.media).not.toHaveBeenCalled();
    expect(mocks.meta.mock.calls.every(([, body]) => body === undefined)).toBe(true);
  });
  it("uses the resolved currency for account preset budget validation as well", async () => {
    storedCurrency = null;
    await saveLaunchPreset("client", "account", { ...launchInput.settings, id: "", name: "USD preset", dailyBudget: "15.01" });
    expect(storedCurrency).toBe("USD");
    expect(mocks.insert.mock.calls[0][0].settings.dailyBudget).toBe("15.01");
    expect(mocks.meta.mock.calls.every(([, body]) => body === undefined)).toBe(true);
  });
  it("normalizes synchronized targeting and leaves live validation to the queue worker", async () => {
    const raw = {
      ...template,
      targeting: { ...template.targeting, age_min: 40, age_range: [18, 65], publisher_platforms: ["facebook"], facebook_positions: ["feed"] }
    };
    storedTemplate = raw;
    await createBatchLaunch("client", launchInput);
    const queued = mocks.insert.mock.calls[0][0].payload.adsetPayload;
    expect(mocks.insert.mock.calls[0][0].payload.input.settings.placements).toEqual({ mode: "advantage" });
    expect(queued.targeting).not.toHaveProperty("publisher_platforms");
    expect(queued.targeting).not.toHaveProperty("facebook_positions");
    expect(queued.targeting).not.toHaveProperty("age_range");
    expect(queued.targeting).toMatchObject({ age_min: 40, age_max: 65, targeting_automation: { advantage_audience: 0 } });
    expect(queued.status).toBe("PAUSED");
    expect(queued).not.toHaveProperty("execution_options");
    expect(raw.targeting.age_range).toEqual([18, 65]);
    expect(mocks.meta).toHaveBeenCalledExactlyOnceWith(`${campaign.id}?fields=${BATCH_CAMPAIGN_FIELDS}`);
  });
  it("refreshes the selected campaign budget without scanning the account or writing to Meta", async () => {
    const job = await createBatchLaunch("client", launchInput);
    expect(job.status).toBe("pending");
    expect(mocks.meta).toHaveBeenCalledExactlyOnceWith(`${campaign.id}?fields=${BATCH_CAMPAIGN_FIELDS}`);
    expect(mocks.options).not.toHaveBeenCalled();
    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        queue_enabled: true,
        state: { media: {}, ads: {}, step: "validation", validated: false }
      })
    );
  });
  it("loads only the selected objects when a campaign and reference adset are not synchronized yet", async () => {
    storedCampaignAvailable = false;
    storedTemplate = null;

    const job = await createBatchLaunch("client", launchInput);

    expect(job.status).toBe("pending");
    expect(mocks.meta).toHaveBeenCalledWith(`${campaign.id}?fields=${BATCH_CAMPAIGN_FIELDS}`);
    expect(mocks.meta).toHaveBeenCalledWith(`${template.id}?fields=${BATCH_TEMPLATE_FIELDS}`);
    expect(mocks.options).not.toHaveBeenCalled();
    expect(mocks.insert).toHaveBeenCalledOnce();
  });
  it("inherits the lead form when the reference adset uses Meta Instant Forms", async () => {
    storedTemplate = { ...template, destination_type: "ON_AD", optimization_goal: "LEAD_GENERATION", promoted_object: { page_id: "123" } } as unknown as typeof template;
    useLeadCampaign();

    await createBatchLaunch("client", launchInput);

    expect(mocks.leadForm).toHaveBeenCalledWith(template.id);
    expect(mocks.validateLeadForm).not.toHaveBeenCalled();
    expect(mocks.insert.mock.calls[0][0].payload).toMatchObject({
      input: { destinationMode: "ON_AD", leadFormId: "123456" },
      adsetPayload: { destination_type: "ON_AD" },
      creativeDestination: { type: "ON_AD", leadFormId: "123456" }
    });
  });
  it("hydrates a synced lead template without destination_type and keeps it on the Instant Form", async () => {
    const synced: Record<string, unknown> = { ...template, optimization_goal: "LEAD_GENERATION", promoted_object: { page_id: "123" } };
    delete synced.destination_type;
    storedTemplate = synced as typeof template;
    useLeadCampaign({ ...synced, status: "PAUSED" });

    await createBatchLaunch("client", launchInput);

    expect(mocks.meta).toHaveBeenCalledWith(`${template.id}?fields=${BATCH_TEMPLATE_FIELDS}`);
    expect(mocks.leadForm).toHaveBeenCalledWith(template.id);
    expect(mocks.insert.mock.calls[0][0].payload).toMatchObject({
      input: { destinationMode: "ON_AD", leadFormId: "123456" },
      adsetPayload: { destination_type: "ON_AD", optimization_goal: "LEAD_GENERATION" },
      creativeDestination: { type: "ON_AD", leadFormId: "123456" }
    });
  });
  it("converts a website template to an explicitly selected lead form without a landing URL", async () => {
    useLeadCampaign();

    await createBatchLaunch("client", {
      ...launchInput, destinationMode: "ON_AD", leadFormId: " 777 ", copy: { ...launchInput.copy, landingUrl: "" }
    });

    expect(mocks.leadForm).not.toHaveBeenCalled();
    expect(mocks.validateLeadForm).toHaveBeenCalledWith("act_111", "123", "777", { accountId: "account", templateId: template.id });
    const payload = mocks.insert.mock.calls[0][0].payload;
    expect(payload.adsetPayload).toMatchObject({
      destination_type: "ON_AD", optimization_goal: "LEAD_GENERATION", promoted_object: { page_id: "123" }, status: "PAUSED"
    });
    expect(payload.creativeDestination).toEqual({ type: "ON_AD", leadFormId: "777" });
    expect(payload.input).toMatchObject({ destinationMode: "ON_AD", leadFormId: "777" });
    expect(payload.input.copy.landingUrl).toBe("");
  });
  it("never queues an explicit lead form that Meta does not confirm", async () => {
    useLeadCampaign();
    mocks.validateLeadForm.mockRejectedValue(new Error("Formular gehoert nicht zur Seite"));
    await expect(createBatchLaunch("client", { ...launchInput, destinationMode: "ON_AD", leadFormId: "777" }))
      .rejects.toThrow(/gehoert nicht zur Seite/);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("rejects a lead form destination in a non-lead campaign", async () => {
    await expect(createBatchLaunch("client", { ...launchInput, destinationMode: "ON_AD", leadFormId: "777" }))
      .rejects.toThrow(/OUTCOME_LEADS/);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it.each([
    [{ destinationMode: "MESSENGER" }, /Anzeigenziel/],
    [{ leadFormId: "form-1" }, /Lead-Formular/]
  ])("rejects malformed destination input %o before Drive work", async (override, message) => {
    await expect(createBatchLaunch("client", { ...launchInput, ...(override as object) })).rejects.toThrow(message);
    expect(mocks.media).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it.each([
    ["an account pixel", [{ id: "888" }]],
    ["no pixel", []]
  ])("converts a lead template to a website destination with %s", async (_, pixels) => {
    storedTemplate = { ...template, destination_type: "ON_AD", optimization_goal: "LEAD_GENERATION", promoted_object: { page_id: "123" } } as unknown as typeof template;
    useLeadCampaign();
    mocks.list.mockResolvedValue(pixels);

    await createBatchLaunch("client", { ...launchInput, destinationMode: "WEBSITE", leadFormId: "777" });

    const payload = mocks.insert.mock.calls[0][0].payload;
    expect(mocks.leadForm).not.toHaveBeenCalled();
    expect(mocks.validateLeadForm).not.toHaveBeenCalled();
    expect(payload.creativeDestination).toEqual({ type: "WEBSITE" });
    expect(payload.input.destinationMode).toBe("WEBSITE");
    expect(payload.input.leadFormId).toBeUndefined();
    expect(payload.adsetPayload.destination_type).toBe("WEBSITE");
    if (pixels.length) {
      expect(mocks.list).toHaveBeenCalledWith("act_111/adspixels?fields=id&limit=10");
      expect(payload.adsetPayload).toMatchObject({
        optimization_goal: "OFFSITE_CONVERSIONS", promoted_object: { pixel_id: "888", custom_event_type: "LEAD" }
      });
    } else {
      expect(payload.adsetPayload.optimization_goal).toBe("LANDING_PAGE_VIEWS");
      expect(payload.adsetPayload.promoted_object?.page_id).toBeUndefined();
    }
  });
  it("preserves a legacy lead form destination in the retry draft", () => {
    const row = previous("cancelled");
    row.payload.creativeDestination = { type: "ON_AD", leadFormId: "555" };
    expect(mapLaunchJob(row).retryDraft).toMatchObject({ destinationMode: "ON_AD", leadFormId: "555" });
    row.payload.input = { ...launchInput, destinationMode: "WEBSITE" };
    row.payload.creativeDestination = { type: "WEBSITE" };
    expect(mapLaunchJob(row).retryDraft).toMatchObject({ destinationMode: "WEBSITE" });
    expect(mapLaunchJob(row).retryDraft).not.toHaveProperty("leadFormId");
  });
  function useLeadCampaign(liveTemplate?: Record<string, unknown>) {
    mocks.meta.mockImplementation(async (path: string) => {
      if (path.startsWith(`${campaign.id}?`)) return { ...campaign, objective: "OUTCOME_LEADS", account_id: "111", daily_budget: "0", lifetime_budget: "0" };
      if (path.startsWith(`${template.id}?`)) return liveTemplate ?? { ...template, status: "PAUSED" };
      return { success: true };
    });
  }
  const previous = (status: BatchLaunchJobRow["status"]): BatchLaunchJobRow => ({
    id: status,
    client_id: "client",
    ad_account_id: "account",
    drive_folder_id: "folder",
    meta_campaign_id: campaign.id,
    name: "Old batch",
    status,
    payload: { input: launchInput, files: [feed], metaAccountId: "act_111", campaign, adsetPayload: {} },
    state: { step: "ad", media: {}, ads: { first: { creativeId: "200" } }, adsetId: "100" },
    error: "Choose an Instagram identity",
    updated_at: "2026-09-22T12:00:00Z",
    lease_token: null,
    lease_until: null
  });
  it("returns a whitelisted editable draft without reusing any Meta state or activation", () => {
    const row = previous("cancelled");
    row.payload.input = { ...launchInput, activate: true, aiDisclosure: true };
    expect(mapLaunchJob(row).retryDraft).toEqual({
      campaignId: launchInput.campaignId,
      templateId: launchInput.templateId,
      settings: launchInput.settings,
      copy: expect.objectContaining(launchInput.copy),
      aiDisclosure: true
    });
    expect(mapLaunchJob({ ...row, lease_token: "still-running" }).retryDraft).toBeUndefined();
    expect(mapLaunchJob(previous("review")).retryDraft).toBeUndefined();
  });
  it("returns the blocking attempt, not cancelled history, after a duplicate insert", async () => {
    mocks.insert.mockReturnValue({ code: "23505" });
    mocks.existing.mockReturnValue([previous("cancelled"), previous("pending")]);
    expect((await createBatchLaunch("client", launchInput)).id).toBe("pending");
  });
  it("does not turn an ambiguous cancelled attempt into a fresh draft", async () => {
    mocks.insert.mockReturnValue({ code: "23505" });
    const blocked = previous("cancelled");
    blocked.state.inFlight = "ad:first";
    mocks.existing.mockReturnValue([blocked]);
    expect((await createBatchLaunch("client", launchInput)).retryDraft).toBeUndefined();
  });
  it.each(["pageId", "instagramId"] as const)("queues %s for serialized worker validation", async (field) => {
    await createBatchLaunch("client", { ...launchInput, copy: { ...launchInput.copy, [field]: "999999" } });
    expect(mocks.identities).not.toHaveBeenCalled();
    expect(mocks.insert).toHaveBeenCalledOnce();
    expect(mocks.meta).toHaveBeenCalledExactlyOnceWith(`${campaign.id}?fields=${BATCH_CAMPAIGN_FIELDS}`);
  });
  it("persists every variant with canonical scalar fallbacks for the resumable worker", async () => {
    const copy = {
      ...launchInput.copy,
      primaryTexts: ["", "Second body", "Third body"],
      headlines: ["New title", "Second title"],
      descriptions: ["", "Description"]
    };
    await createBatchLaunch("client", { ...launchInput, copy });
    expect(mocks.insert.mock.calls[0][0].payload.input.copy).toMatchObject({
      primaryText: "Second body",
      primaryTexts: ["Second body", "Third body"],
      headline: "New title",
      headlines: ["New title", "Second title"],
      description: "Description",
      descriptions: ["Description"]
    });
    expect(copy.primaryTexts).toEqual(["", "Second body", "Third body"]);
  });
  it("defaults a new lone video to centered crops before expanding the descriptions", async () => {
    const file = { ...story, kind: "video", mimeType: "video/mp4" };
    mocks.media.mockResolvedValue({ files: [file] });
    const job = await createBatchLaunch("client", {
      ...launchInput,
      copy: { ...launchInput.copy, descriptions: ["One", "Two"] },
      groups: [{ id: "clip", name: "Clip", feedFileId: null, storyFileId: story.id }]
    });
    const payload = mocks.insert.mock.calls[0][0].payload;
    expect(payload.sourceGroups[0].videoCrops).toEqual({ portrait: 50, square: 50 });
    expect(payload.input.groups[1].videoCrops).toEqual({ portrait: 50, square: 50 });
    expect(job.adCount).toBe(2);
    expect(job.fileCount).toBe(1);
  });
  it("blocks oversize crop sources before queueing but permits an explicit original", async () => {
    mocks.media.mockResolvedValue({ files: [{ ...story, kind: "video", mimeType: "video/mp4", size: 268435457 }] });
    const group = { id: "clip", name: "Clip", feedFileId: null, storyFileId: story.id };
    await expect(createBatchLaunch("client", { ...launchInput, groups: [group] })).rejects.toThrow("256 MB");
    expect(mocks.insert).not.toHaveBeenCalled();
    await createBatchLaunch("client", { ...launchInput, groups: [{ ...group, videoCrops: null }] });
    expect(mocks.insert.mock.calls[0][0].payload.input.groups[0].videoCrops).toBeNull();
  });
  it("plans five ads for a matched pair, keeps two unique uploads and ignores client description overrides", async () => {
    mocks.media.mockResolvedValue({ files: [feed, story] });
    const descriptions = Array.from({ length: 5 }, (_, i) => `Description ${i + 1}`);
    const job = await createBatchLaunch("client", {
      ...launchInput,
      copy: { ...launchInput.copy, descriptions },
      groups: [{ id: "pair", name: "Motif", feedFileId: feed.id, storyFileId: story.id, description: "Untrusted" }]
    });
    const payload = mocks.insert.mock.calls[0][0].payload;
    expect(payload.descriptionVariantsExpanded).toBe(true);
    expect(payload.input.groups.map((group: { description: string }) => group.description)).toEqual(descriptions);
    expect(payload.input.groups).toHaveLength(5);
    expect(payload.files).toEqual([feed, story]);
    expect(job.adCount).toBe(5);
    expect(job.fileCount).toBe(2);
  });
  it("still rejects manually reused media before expanding description variants", async () => {
    await expect(createBatchLaunch("client", {
      ...launchInput,
      copy: { ...launchInput.copy, descriptions: ["One", "Two"] },
      groups: [
        { id: "one", name: "One", feedFileId: feed.id, storyFileId: null },
        { id: "two", name: "Two", feedFileId: feed.id, storyFileId: null }
      ]
    })).rejects.toThrow(/mehrfach zugeordnet/);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it.each(["2026-09-15T22:30:00Z", "2026-12-31T23:30:00Z"])("uses only the authoritative folder name on %s", async (date) => {
    vi.setSystemTime(new Date(date));
    const job = await createBatchLaunch("client", { ...launchInput, name: "16.09.2026_01_Batch" });
    const name = "01_Batch";
    expect(job.name).toBe(name);
    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        name,
        payload: expect.objectContaining({
          input: expect.objectContaining({ name }),
          adsetPayload: expect.objectContaining({ name, status: "PAUSED", campaign_id: campaign.id })
        })
      })
    );
    expect(mocks.meta).toHaveBeenCalledExactlyOnceWith(`${campaign.id}?fields=${BATCH_CAMPAIGN_FIELDS}`);
    expect(launchInput.name).toBe("Batch 01");
  });
  it("preserves the original name of an existing job", () => {
    const row = { ...previous("running"), name: "16.09.2026_01_Batch" };
    expect(mapLaunchJob(row).name).toBe("16.09.2026_01_Batch");
  });
  it.each(["PAUSED", "ARCHIVED", "DELETED"])(
    "rejects a destination that is now %s before any write",
    async (status) => {
      storedCampaignStatus = status;
      mocks.meta.mockResolvedValue({ ...campaign, account_id: "111", status });
      await expect(createBatchLaunch("client", launchInput)).rejects.toThrow(/nicht mehr aktiv/);
      expect(mocks.insert).not.toHaveBeenCalled();
      expect(mocks.meta).toHaveBeenCalledExactlyOnceWith(`${campaign.id}?fields=${BATCH_CAMPAIGN_FIELDS}`);
    }
  );
  it("rechecks a stale PAUSED campaign against Meta before rejecting an active selection", async () => {
    storedCampaignStatus = "PAUSED";
    await createBatchLaunch("client", launchInput);
    expect(mocks.insert).toHaveBeenCalledOnce();
    expect(mocks.meta).toHaveBeenCalledExactlyOnceWith(`${campaign.id}?fields=${BATCH_CAMPAIGN_FIELDS}`);
    expect(mocks.insert.mock.calls[0][0].payload.campaign.status).toBe("ACTIVE");
  });
  it.each(["optimization_goal", "billing_event", "targeting"])("hydrates missing %s from the selected Meta adset", async (field) => {
    const partial: Record<string, unknown> = { ...template };
    delete partial[field];
    storedTemplate = partial as typeof template;
    await createBatchLaunch("client", launchInput);
    expect(mocks.meta).toHaveBeenCalledWith(`${template.id}?fields=${BATCH_TEMPLATE_FIELDS}`);
    expect(mocks.meta).toHaveBeenCalledTimes(2);
    expect(mocks.insert.mock.calls[0][0].payload.adsetPayload).toMatchObject({
      optimization_goal: template.optimization_goal, billing_event: template.billing_event,
      targeting: { age_min: 25, genders: [2] }
    });
    expect(partial).not.toHaveProperty(field);
  });
  it("repairs an Adyro-style status-only catalog entry and stale campaign together", async () => {
    storedCampaignStatus = "PAUSED";
    storedTemplate = { id: template.id, campaign_id: campaign.id } as typeof template;
    await createBatchLaunch("client", launchInput);
    expect(mocks.meta).toHaveBeenCalledTimes(2);
    expect(mocks.meta.mock.calls.every(([, body]) => body === undefined)).toBe(true);
    expect(mocks.options).not.toHaveBeenCalled();
    expect(mocks.insert.mock.calls[0][0].payload.adsetPayload).toMatchObject({
      optimization_goal: "OFFSITE_CONVERSIONS", billing_event: "IMPRESSIONS", status: "PAUSED"
    });
  });
  it("does not invent optimization or billing defaults if Meta also omits them", async () => {
    storedTemplate = { id: template.id } as typeof template;
    mocks.meta.mockImplementation(async (path: string) => path.startsWith(`${campaign.id}?`)
      ? { ...campaign, account_id: "111" } : { id: template.id, account_id: "111", targeting: template.targeting });
    await expect(createBatchLaunch("client", launchInput)).rejects.toThrow(/Optimierungsziel oder Abrechnungsart/);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it.each(["campaign", "template"])("validates the refreshed %s belongs to the selected account", async (object) => {
    if (object === "campaign") storedCampaignStatus = "PAUSED";
    else storedTemplate = null;
    mocks.meta.mockResolvedValue({ ...(object === "campaign" ? campaign : template), account_id: "999" });
    await expect(createBatchLaunch("client", launchInput)).rejects.toThrow(/gehoert nicht zum Werbekonto/);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("surfaces a failed refresh instead of presenting stale status as a confirmed inactive campaign", async () => {
    storedCampaignStatus = "PAUSED";
    const failure = new MetaLaunchError("Meta rate limit", false, { code: 17 });
    mocks.meta.mockRejectedValue(failure);
    await expect(createBatchLaunch("client", launchInput)).rejects.toBe(failure);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it.each(["daily", "lifetime"])("preserves normalized %s CBO budgets without remapping them to zero", async (kind) => {
    storedDailyBudget = kind === "daily" ? 10000 : 0;
    storedLifetimeBudget = kind === "lifetime" ? 100000 : 0;
    liveDailyBudget = storedDailyBudget;
    liveLifetimeBudget = storedLifetimeBudget;
    await createBatchLaunch("client", { ...launchInput, settings: { ...launchInput.settings, dailyBudget: "" },
      activate: true, activationBudget: { dailyBudget: storedDailyBudget, lifetimeBudget: storedLifetimeBudget } });
    const payload = mocks.insert.mock.calls[0][0].payload;
    expect(payload.campaign).toMatchObject({ dailyBudget: storedDailyBudget, lifetimeBudget: storedLifetimeBudget });
    expect(payload.adsetPayload).not.toHaveProperty("daily_budget");
    expect(payload.adsetPayload).not.toHaveProperty("bid_strategy");
    expect(payload.adsetPayload.status).toBe("PAUSED");
    expect(mocks.meta).toHaveBeenCalledExactlyOnceWith(`${campaign.id}?fields=${BATCH_CAMPAIGN_FIELDS}`);
  });
  it("uses the freshly loaded CBO budget when the stored campaign was stale", async () => {
    storedCampaignStatus = "PAUSED";
    mocks.meta.mockResolvedValue({ ...campaign, account_id: "111", daily_budget: "12500" });
    await createBatchLaunch("client", { ...launchInput, settings: { ...launchInput.settings, dailyBudget: "" },
      activate: true, activationBudget: { dailyBudget: 12500, lifetimeBudget: 0 } });
    const payload = mocks.insert.mock.calls[0][0].payload;
    expect(payload.campaign.dailyBudget).toBe(12500);
    expect(payload.adsetPayload).not.toHaveProperty("daily_budget");
  });
  it.each(["daily", "lifetime"])("does not treat an active campaign with missing stored budgets as ABO (%s)", async (kind) => {
    liveDailyBudget = kind === "daily" ? 3000 : 0;
    liveLifetimeBudget = kind === "lifetime" ? 90000 : 0;
    await createBatchLaunch("client", launchInput);
    const payload = mocks.insert.mock.calls[0][0].payload;
    expect(payload.campaign).toMatchObject({ dailyBudget: liveDailyBudget, lifetimeBudget: liveLifetimeBudget });
    for (const field of ["daily_budget", "lifetime_budget", "bid_strategy", "bid_amount"])
      expect(payload.adsetPayload).not.toHaveProperty(field);
  });
  it("does not fall back to an active but stale snapshot when the budget refresh fails", async () => {
    mocks.meta.mockRejectedValue(new MetaLaunchError("Budget lookup failed", false));
    await expect(createBatchLaunch("client", launchInput)).rejects.toThrow("Budget lookup failed");
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});

describe("intentional batch variants", () => {
  const sourceId = "00000000-0000-4000-8000-000000000001";
  const requestId = "00000000-0000-4000-8000-000000000002";
  const input = () => ({ ...launchInput, templateId: "100", sourceJobId: sourceId, requestId, variantLabel: "Neue Landingpage" });
  beforeEach(() => {
    variantSource = {
      id: sourceId, client_id: "client", ad_account_id: "account", drive_folder_id: "folder", meta_campaign_id: campaign.id,
      name: "01_Batch", status: "completed", updated_at: "2026-11-20T10:00:00Z", error: null, lease_token: null, lease_until: null,
      state: { step: "done", adsetId: "100", activated: true, media: { feed: { imageHash: "original" } }, ads: { first: { adId: "200" } } },
      payload: { input: { ...launchInput, activate: true }, files: [feed], metaAccountId: "act_111", campaign, adsetPayload: { ...template, daily_budget: "1500" } }
    };
    mocks.rpc.mockImplementation((_name, args) => ({ single: async () => ({ data: {
      ...variantSource, id: "variant", name: "01_Batch - V2 - Neue Landingpage", status: "pending", variant_number: 2,
      source_job_id: sourceId, request_id: requestId, variant_label: args.p_label, payload: args.p_payload,
      state: { media: {}, ads: {}, step: "validation", validated: false }
    }, error: null }) }));
  });
  it("copies saved fields without inheriting activation or remote upload state", async () => {
    variantSource!.payload.input.productExtension = { catalogId: "12345", productSetId: "67890" };
    variantSource!.payload.input.aiDisclosure = true;
    const draft = await getBatchVariantDraft("client", "folder", sourceId, requestId);
    expect(draft.productExtension).toEqual({ catalogId: "12345", productSetId: "67890" });
    expect(draft.aiDisclosure).toBe(true);
    expect(draft).toMatchObject({ sourceJobId: sourceId, requestId, nextVersion: 3, templateId: "100", settings: launchInput.settings, copy: launchInput.copy });
    expect(draft).not.toHaveProperty("activate");
    expect(draft).not.toHaveProperty("state");
    expect(draft.template.raw.daily_budget).toBe("1500");
  });
  it("keeps the lead form destination of the source in the variant draft", async () => {
    variantSource!.payload.creativeDestination = { type: "ON_AD", leadFormId: "555" };
    const draft = await getBatchVariantDraft("client", "folder", sourceId, requestId);
    expect(draft).toMatchObject({ destinationMode: "ON_AD", leadFormId: "555" });
    variantSource!.payload.input = { ...variantSource!.payload.input, destinationMode: "ON_AD", leadFormId: "666" };
    expect(await getBatchVariantDraft("client", "folder", sourceId, requestId)).toMatchObject({ destinationMode: "ON_AD", leadFormId: "666" });
  });
  it("creates a fresh paused Adset via the atomic version allocator and keeps edited copy", async () => {
    const snapshot = structuredClone(variantSource);
    const job = await createBatchLaunch("client", { ...input(), copy: { ...launchInput.copy, landingUrl: "https://example.com/new", descriptions: ["One", "Two"] } });
    expect(job).toMatchObject({ id: "variant", variantNumber: 2, sourceJobId: sourceId, activate: false, status: "pending" });
    const args = mocks.rpc.mock.calls[0][1];
    expect(args).toMatchObject({ p_client_id: "client", p_source_job_id: sourceId, p_request_id: requestId, p_base_name: "01_Batch" });
    expect(args.p_payload.adsetPayload.status).toBe("PAUSED");
    expect(args.p_payload.input.copy.landingUrl).toBe("https://example.com/new");
    expect(args.p_payload.sourceGroups).toEqual(launchInput.groups);
    expect(variantSource).toEqual(snapshot);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.meta).toHaveBeenCalledExactlyOnceWith(`${campaign.id}?fields=${BATCH_CAMPAIGN_FIELDS}`);
  });
  it("uses the current CBO budget for a new variant even if the local campaign budget was lost", async () => {
    liveDailyBudget = 3000;
    const snapshot = structuredClone(variantSource);
    await createBatchLaunch("client", input());
    const payload = mocks.rpc.mock.calls[0][1].p_payload;
    expect(payload.campaign.dailyBudget).toBe(3000);
    expect(payload.adsetPayload).not.toHaveProperty("daily_budget");
    expect(payload.adsetPayload).not.toHaveProperty("bid_strategy");
    expect(payload.adsetPayload.status).toBe("PAUSED");
    expect(variantSource).toEqual(snapshot);
  });
  it("returns an existing request before downloading or submitting anything again", async () => {
    requestJob = { ...variantSource!, id: "existing", source_job_id: sourceId, request_id: requestId, variant_number: 2 };
    expect((await createBatchLaunch("client", input())).id).toBe("existing");
    expect(mocks.media).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("hydrates a partial legacy variant template without changing its saved copy or source job", async () => {
    variantSource!.payload.adsetPayload = { targeting: template.targeting };
    const original = structuredClone(variantSource);
    mocks.meta.mockImplementation(async (path: string) => path.startsWith(`${campaign.id}?`)
      ? { ...campaign, account_id: "111" } : { ...template, id: "100", name: "Original Adset", status: "PAUSED" });
    await createBatchLaunch("client", input());
    expect(mocks.meta).toHaveBeenCalledWith(`100?fields=${BATCH_TEMPLATE_FIELDS}`);
    expect(mocks.meta).toHaveBeenCalledTimes(2);
    expect(mocks.rpc.mock.calls[0][1].p_payload.adsetPayload).toMatchObject({
      optimization_goal: template.optimization_goal, billing_event: template.billing_event, status: "PAUSED"
    });
    expect(mocks.rpc.mock.calls[0][1].p_payload.input.copy).toMatchObject(launchInput.copy);
    expect(variantSource).toEqual(original);
  });
  it("rejects reusing a request for another campaign", async () => {
    requestJob = { ...variantSource!, source_job_id: sourceId, meta_campaign_id: "999" };
    await expect(createBatchLaunch("client", input())).rejects.toThrow(/anderen Variante/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each(["running", "cancelled", "failed", "review"] as const)("rejects a %s source", async (status) => {
    variantSource!.status = status;
    await expect(createBatchLaunch("client", input())).rejects.toThrow(/abgeschlossene/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("rejects a different folder, account or still-leased source", async () => {
    await expect(createBatchLaunch("client", { ...input(), folderId: "other" })).rejects.toThrow(/dieses Batches/);
    await expect(createBatchLaunch("client", { ...input(), accountId: "other" })).rejects.toThrow(/Werbekontos/);
    variantSource!.lease_token = requestId;
    await expect(createBatchLaunch("client", input())).rejects.toThrow(/abgeschlossene/);
  });
});

describe("lead form discovery", () => {
  it("validates the page and template before loading forms for the owned account", async () => {
    const discovery = { forms: [{ id: "555", name: "Form", status: "ACTIVE", source: "page" as const }], templateFormId: "555" };
    mocks.leadForms.mockResolvedValue(discovery);
    expect(await getBatchLaunchLeadForms("client", "account", "123", template.id, true)).toEqual(discovery);
    expect(mocks.leadForms).toHaveBeenCalledWith("act_111", "123", { accountId: "account", templateId: template.id, fresh: true });
    await expect(getBatchLaunchLeadForms("client", "account", "")).rejects.toThrow(/Facebook-Seite/);
    await expect(getBatchLaunchLeadForms("client", "account", "123", "abc")).rejects.toThrow(/Vorlagen-Adset/);
    expect(mocks.leadForms).toHaveBeenCalledOnce();
  });
});
