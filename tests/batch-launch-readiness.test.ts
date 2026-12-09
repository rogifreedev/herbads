import { describe, expect, it } from "vitest";
import { batchLaunchBlockerTargets, getBatchLaunchBlockers } from "@/lib/batch-launch-readiness";

const ready = {
  metaConfigured: true,
  mediaReady: true,
  optionsLoading: false,
  copyLoading: false,
  hasActiveCampaign: true,
  hasTemplate: true,
  adCount: 3,
  unreviewedMatching: false,
  countries: ["IT"],
  copy: {
    primaryText: "Testo principale",
    headline: "Titolo",
    description: "",
    pageId: "1325488887310068",
    landingUrl: "https://example.com/product",
    callToAction: "SHOP_NOW",
    instagramId: "",
    urlTags: ""
  },
  campaignBudget: false,
  dailyBudget: "20.00",
  currency: "EUR"
};

describe("batch launch readiness", () => {
  it("only requires available catalog selections when explicitly enabled", () => {
    expect(getBatchLaunchBlockers({ ...ready, productExtensionReady: false })).toEqual([]);
    expect(getBatchLaunchBlockers({ ...ready, productExtensionEnabled: true, productExtensionSupported: true,
      productExtensionReady: false })).toEqual(["catalog"]);
    expect(getBatchLaunchBlockers({ ...ready, productExtensionEnabled: true, productExtensionSupported: false,
      productExtensionReady: true })).toEqual(["catalogObjective"]);
    expect(getBatchLaunchBlockers({ ...ready, productExtensionEnabled: true, productExtensionSupported: true,
      productExtensionReady: true })).toEqual([]);
  });
  it("allows queuing while live identities load or fail, but rejects known unavailable selections", () => {
    expect(getBatchLaunchBlockers({ ...ready, identitiesLoading: true })).toEqual([]);
    expect(getBatchLaunchBlockers({ ...ready, identitiesError: "No permission" })).toEqual([]);
    expect(getBatchLaunchBlockers({ ...ready, identities: { pages: [], instagramAccounts: [] } })).toContain("page");
    expect(
      getBatchLaunchBlockers({
        ...ready,
        copy: { ...ready.copy, instagramId: "999" },
        identities: { pages: [{ id: ready.copy.pageId, name: "Page" }], instagramAccounts: [] }
      })
    ).toEqual(["instagram"]);
  });
  it("allows a complete batch without requiring all five variants or a description", () => {
    expect(getBatchLaunchBlockers(ready)).toEqual([]);
  });

  it("explains the unconfirmed visual pair found in the reported batch", () => {
    expect(getBatchLaunchBlockers({ ...ready, unreviewedMatching: true })).toEqual(["matching"]);
    expect(batchLaunchBlockerTargets.matching).toBe("launch-matching-review");
  });

  it.each([
    [{ metaConfigured: false }, "meta"],
    [{ mediaReady: false }, "mediaLoading"],
    [{ mediaReady: false, mediaError: "Drive error" }, "mediaError"],
    [{ copyLoading: true }, "copyLoading"],
    [{ copyError: "Copy error" }, "copyError"],
    [{ hasActiveCampaign: false }, "campaign"],
    [{ hasTemplate: false }, "template"],
    [{ adCount: 0 }, "media"],
    [{ countries: [] }, "countries"],
    [{ dailyBudget: "" }, "budget"],
    [{ dailyBudget: "0" }, "budget"],
    [{ dailyBudget: "-10" }, "budget"],
    [{ dailyBudget: "0.001" }, "budget"]
  ] as const)("gives a visible reason for %j", (change, reason) => {
    expect(getBatchLaunchBlockers({ ...ready, ...change })).toContain(reason);
    expect(batchLaunchBlockerTargets[reason]).toBeTruthy();
  });

  it("allows saved Meta options to be queued while the live refresh is unavailable", () => {
    expect(getBatchLaunchBlockers({ ...ready, optionsLoading: true })).toEqual([]);
    expect(getBatchLaunchBlockers({ ...ready, optionsError: "Meta rate limit" })).toEqual([]);
  });

  it.each([
    ["primaryText", "  ", "primaryText"],
    ["headline", "", "headline"],
    ["pageId", "", "page"],
    ["pageId", "not-a-page-id", "page"],
    ["landingUrl", "", "landingUrl"],
    ["landingUrl", "example.com", "landingUrl"],
    ["landingUrl", "javascript:alert(1)", "landingUrl"],
    ["landingUrl", "https://user:password@example.com", "landingUrl"]
  ])("explains missing or invalid %s", (field, value, reason) => {
    expect(getBatchLaunchBlockers({ ...ready, copy: { ...ready.copy, [field]: value } })).toContain(reason);
  });

  it("uses text alternatives consistently with server normalization", () => {
    expect(
      getBatchLaunchBlockers({
        ...ready,
        copy: { ...ready.copy, primaryText: "", headline: "", primaryTexts: ["", "Test"], headlines: ["", "Title"] }
      })
    ).toEqual([]);
  });

  it("does not require an adset budget in a campaign-budget campaign", () => {
    expect(getBatchLaunchBlockers({ ...ready, campaignBudget: true, dailyBudget: "" })).toEqual([]);
  });
  it.each([null, "null", "", "ZZZ"])("blocks creation and activation for unresolved currency %j, including CBO", (currency) => {
    for (const campaignBudget of [false, true]) {
      expect(getBatchLaunchBlockers({ ...ready, currency, campaignBudget })).toEqual(["currency"]);
    }
    expect(batchLaunchBlockerTargets.currency).toBe("launch-account");
  });

  it("does not require a landing URL for Meta Instant Form (ON_AD) ads", () => {
    const leadForm = { ...ready, destinationMode: "ON_AD" as const, leadFormId: "1234567890" };
    expect(getBatchLaunchBlockers({ ...leadForm, copy: { ...ready.copy, landingUrl: "" } })).toEqual([]);
    expect(getBatchLaunchBlockers({ ...leadForm, copy: { ...ready.copy, landingUrl: "not a url" } })).toEqual([]);
  });

  it.each([
    [{ leadFormId: "" }],
    [{ leadFormId: undefined }],
    [{ leadFormId: "abc" }],
    [{ leadFormId: "12 34" }],
    [{ leadFormId: "1234567890", leadFormsLoading: true }]
  ])("requires a valid, loaded lead form for ON_AD ads (%j)", (change) => {
    expect(getBatchLaunchBlockers({ ...ready, destinationMode: "ON_AD", copy: { ...ready.copy, landingUrl: "" }, ...change }))
      .toEqual(["leadForm"]);
    expect(batchLaunchBlockerTargets.leadForm).toBe("launch-lead-form");
  });

  it("clears the lead form blocker once a numeric form ID is selected", () => {
    expect(getBatchLaunchBlockers({ ...ready, destinationMode: "ON_AD", leadFormId: "998877665544",
      leadFormsLoading: false, copy: { ...ready.copy, landingUrl: "" } })).toEqual([]);
  });

  it("requires a lead campaign when ON_AD is selected with an active non-lead campaign", () => {
    expect(
      getBatchLaunchBlockers({
        ...ready,
        destinationMode: "ON_AD",
        isLeadCampaign: false,
        leadFormId: "1234567890",
        copy: { ...ready.copy, landingUrl: "" }
      })
    ).toEqual(["leadCampaign"]);
    expect(batchLaunchBlockerTargets.leadCampaign).toBe("launch-campaign");
  });

  it("keeps requiring a landing URL for WEBSITE ads and ignores lead forms", () => {
    expect(getBatchLaunchBlockers({ ...ready, destinationMode: "WEBSITE", leadFormId: "" })).toEqual([]);
    expect(getBatchLaunchBlockers({ ...ready, destinationMode: "WEBSITE", leadFormsLoading: true,
      copy: { ...ready.copy, landingUrl: "" } })).toEqual(["landingUrl"]);
  });
});
