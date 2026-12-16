import { describe, expect, it } from "vitest";
import {
  batchAdsetName,
  budgetMinorUnits,
  batchCurrencyDigits,
  normalizeBatchCurrency,
  buildAdSetPayload,
  buildCreativePayload,
  groupBatchMedia,
  batchMediaScope,
  mediaPlacement,
  squareCropForFeed,
  validateCopy,
  validateGroups,
  settingsFromAdset,
  adsetGeography,
  adsetLocales,
  validateLaunchActivation,
  detectTemplateDestinationMode,
  extractLeadFormIdFromCreative,
  findFallbackWebsiteConversion,
  isLeadCampaignObjective
} from "@/lib/batch-launch-plan";
import type { BatchAdGroup, BatchLaunchCopy } from "@/lib/batch-launch-types";
import { campaign, copy, feed, media, settings, story, template } from "./batch-launch-fixtures";
import { copyFromCreative } from "@/lib/batch-launch-copy";

describe("batch adset names", () => {
  it("uses only the batch name and preserves its numbering", () => {
    expect(batchAdsetName(" 01_Batch ")).toBe("01_Batch");
    expect(batchAdsetName("102 - 3 Gr\u00fcnde VSL")).toBe("102 - 3 Gr\u00fcnde VSL");
  });
  it("does not rewrite dates or separators that are part of the folder name", () => {
    expect(batchAdsetName("09_Karlo Batch 8")).toBe("09_Karlo Batch 8");
    expect(batchAdsetName("103 - Aktion 01.10.2026")).toBe("103 - Aktion 01.10.2026");
  });
});

describe("batch media matching", () => {
  it.each([
    ["v1_1/1", "v1_9/16"],
    ["v1_1/1.png", "v1_9/16.jpg"],
    ["V1_1/1.JPG", "v1_9/16.PNG"],
    ["v1_4/5", "v1_9/16"],
    ["104_v2_1/1", "104_v2_9/16"],
    ["v1_1:1.png", "v1_9/16.png"],
    ["v1_1x1.png", "v1_9/16.png"]
  ])("pairs literal Drive ratio names: %s", (feedName, storyName) => {
    for (const parent of ["", "Motif A/", "DE/Batch 01/"]) {
      const a = { ...feed, name: feedName, path: parent + feedName, width: 1485, height: 1856 };
      const b = { ...story, name: storyName, path: parent + storyName, width: 1485, height: 2640 };
      const groups = groupBatchMedia([a, b]);
      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({ feedFileId: "feed", storyFileId: "story" });
      expect(batchMediaScope(a)).toBe(batchMediaScope(b));
      expect(validateGroups(groups, [a, b])).toHaveLength(2);
    }
  });
  it("pairs several versioned videos by version instead of listing/export order", () => {
    const files = [
      { ...story, id: "s2", name: "v2_9/16.mp4", path: "v2_9/16.mp4", kind: "video" as const },
      { ...feed, id: "f1", name: "v1_1/1.mp4", path: "v1_1/1.mp4", kind: "video" as const },
      { ...story, id: "s1", name: "v1_9/16.mp4", path: "v1_9/16.mp4", kind: "video" as const },
      { ...feed, id: "f2", name: "v2_1/1.mp4", path: "v2_1/1.mp4", kind: "video" as const }
    ];
    expect(groupBatchMedia(files)).toEqual([
      expect.objectContaining({ feedFileId: "f2", storyFileId: "s2" }),
      expect.objectContaining({ feedFileId: "f1", storyFileId: "s1" })
    ]);
  });
  it("preserves versions, motif names, real numeric folders and duplicate ambiguity", () => {
    const a = { ...feed, name: "v1_1/1", path: "v1_1/1" };
    const b = { ...story, name: "v1_9/16", path: "v1_9/16" };
    expect(groupBatchMedia([a, { ...b, name: "v2_9/16", path: "v2_9/16" }])).toHaveLength(2);
    expect(groupBatchMedia([a, { ...b, name: "Other_v1_9/16", path: "Other_v1_9/16" }])).toHaveLength(2);
    expect(groupBatchMedia([{ ...a, path: "DE/" + a.name }, { ...b, path: "IT/" + b.name }])).toHaveLength(2);
    expect(groupBatchMedia([{ ...a, path: "1/1/" + a.name }, { ...b, path: "9/16/" + b.name }])).toHaveLength(2);
    expect(groupBatchMedia([a, { ...a, id: "duplicate" }, b])).toHaveLength(3);
    expect(groupBatchMedia([a, { ...b, kind: "video" }])).toHaveLength(2);
    expect(groupBatchMedia([{ ...a, placement: "unknown" }, b])).toHaveLength(2);
    expect(groupBatchMedia([{ ...a, placement: "story" }, b])).toHaveLength(2);
  });
  it.each([
    ["Feed/Motif 1 (1x1).png", "Stories/Motif 1 [9x16].png"],
    ["1_1/Motif 1.jpg", "9_16/Motif 1.png"],
    ["1\u00d71/Motif 1.jpg", "9\u00d716/Motif 1.png"],
    ["Motif 1 - 1080x1080.png", "Motif 1 - 1080x1920.png"]
  ])("matches format labels and export punctuation: %s", (feedPath, storyPath) => {
    const groups = groupBatchMedia([
      { ...feed, path: feedPath },
      { ...story, path: storyPath }
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ feedFileId: "feed", storyFileId: "story" });
  });
  it("preserves export numbers and folder boundaries", () => {
    for (const number of ["11", "45", "916"]) {
      expect(
        groupBatchMedia([
          { ...feed, path: `${number}.png` },
          { ...story, path: "9.png" }
        ])
      ).toHaveLength(2);
    }
    expect(
      groupBatchMedia([
        { ...feed, path: "DE/Ad/1.png" },
        { ...story, path: "DE Ad/1.png" }
      ])
    ).toHaveLength(2);
  });
  it("pairs motif variants across format folders into exactly one ad", () => {
    expect(groupBatchMedia([feed, story])).toEqual([
      { id: "feed", name: "Motif_1_1x1", feedFileId: "feed", storyFileId: "story" }
    ]);
  });
  it("supports 4:5 feed assets", () => {
    expect(mediaPlacement(1080, 1350)).toBe("feed");
    expect(mediaPlacement(1080, 1920)).toBe("story");
    expect(mediaPlacement(null, null)).toBe("unknown");
    expect(mediaPlacement(1920, 1080)).toBe("unknown");
  });
  it("never pairs different motif numbers or ambiguous variants", () => {
    expect(groupBatchMedia([feed, { ...story, path: "Export_9x16/Motif_2_9x16.png" }])).toHaveLength(2);
    expect(groupBatchMedia([feed, { ...feed, id: "duplicate" }, story])).toHaveLength(3);
    expect(groupBatchMedia([feed, { ...story, kind: "video" }])).toHaveLength(2);
  });
  it("preserves non-format subfolders", () => {
    expect(
      groupBatchMedia([
        { ...feed, path: `Batch1/${feed.path}` },
        { ...story, path: `Batch2/${story.path}` }
      ])
    ).toHaveLength(2);
  });
  it("accepts manual pairs and excluded files, rejecting duplicate or foreign files", () => {
    const group = { id: "a", name: "Ad", feedFileId: "feed", storyFileId: "story" };
    expect(validateGroups([group], [feed, story, media("excluded")])).toHaveLength(2);
    expect(() => validateGroups([group, { ...group, id: "b" }], [feed, story])).toThrow(/mehrfach/);
    expect(() => validateGroups([{ ...group, feedFileId: "foreign" }], [feed, story])).toThrow(/nicht im Batch/);
    expect(() => validateGroups([group], [feed, { ...story, kind: "video" }])).toThrow(/Bild und Video/);
    expect(() => validateGroups([{ ...group, id: "__proto__" }], [feed, story])).toThrow();
  });
});

describe("paused adset payloads", () => {
  const referenceSettings = { ...settings, placements: { mode: "reference" as const } };
  it.each(["OUTCOME_SALES", "OUTCOME_TRAFFIC", "OUTCOME_LEADS"])(
    "defaults to Advantage+ for %s without changing audience or brand safety", (objective) => {
      const targeting = {
        ...template.targeting, device_platforms: ["mobile"], publisher_platforms: ["facebook", "instagram"],
        facebook_positions: ["feed", "story", "facebook_reels"], instagram_positions: ["stream", "story", "reels"],
        messenger_positions: ["story"], audience_network_positions: ["classic"], threads_positions: ["threads_stream"],
        whatsapp_positions: ["status"], effective_audience_network_positions: ["classic"],
        effective_device_platforms: ["mobile"], effective_publisher_platforms: ["facebook"],
        work_positions: [{ id: "77", name: "Designer" }],
        user_os: ["iOS"], excluded_publisher_list_ids: ["457"], excluded_publisher_categories: ["dating"],
        brand_safety_content_filter_levels: ["AN_STANDARD"], targeting_automation: { advantage_audience: 1 }
      };
      const source = structuredClone(targeting);
      const payload = buildAdSetPayload("Batch", { ...campaign, objective }, { ...template, targeting }, settings, "EUR");
      expect(Object.keys(payload.targeting as object).filter((key) => /_(positions|platforms)$/.test(key))).toEqual(["work_positions"]);
      expect(payload.targeting).toMatchObject({
        user_os: ["iOS"], excluded_publisher_list_ids: ["457"], excluded_publisher_categories: ["dating"],
        brand_safety_content_filter_levels: ["AN_STANDARD"], targeting_automation: { advantage_audience: 1 },
        work_positions: [{ id: "77", name: "Designer" }]
      });
      expect(targeting).toEqual(source);
    }
  );
  it("uses only the explicitly selected manual positions for instant forms", () => {
    const targeting = { ...template.targeting, messenger_positions: ["story"], device_platforms: ["mobile"] };
    const result = buildAdSetPayload("Batch", { ...campaign, objective: "OUTCOME_LEADS" }, { ...template, targeting },
      { ...settings, placements: { mode: "manual", positions: [
        "facebook.feed", "facebook.search", "instagram.stream", "threads.threads_stream", "audience_network.classic"
      ] } }, "EUR", { destinationMode: "ON_AD", pageId: "123" });
    expect(result.targeting).toMatchObject({
      publisher_platforms: ["facebook", "instagram", "threads", "audience_network"],
      facebook_positions: ["feed", "search"], instagram_positions: ["stream"],
      threads_positions: ["threads_stream"], audience_network_positions: ["classic"]
    });
    expect(result.targeting).not.toHaveProperty("messenger_positions");
    expect(result.targeting).not.toHaveProperty("device_platforms");
  });
  it.each([
    null, { mode: "other" }, { mode: "manual" }, { mode: "manual", positions: [] },
    { mode: "manual", positions: ["facebook.feed", "instagram.explore"] },
    { mode: "manual", positions: ["facebook.feed", "threads.threads_stream"] },
    { mode: "manual", positions: ["facebook.marketplace"] }
  ])("rejects malformed or unavailable placement choices %j", (placements) => {
    expect(() => buildAdSetPayload("Batch", campaign, template, { ...settings, placements: placements as never },
      "EUR")).toThrow(/Platzierungen/);
  });
  it("removes retired positions without enabling new placements or mutating the reference", () => {
    const targeting = { ...template.targeting, publisher_platforms: ["instagram", "messenger", "facebook"],
      instagram_positions: ["stream", "explore", "explore_home"], messenger_positions: ["story"] };
    const payload = buildAdSetPayload("Batch", campaign, { ...template, targeting }, referenceSettings, "EUR");
    expect(payload.targeting).toMatchObject({
      publisher_platforms: ["instagram", "facebook"], instagram_positions: ["stream", "explore_home"]
    });
    expect(payload.targeting).not.toHaveProperty("messenger_positions");
    expect(targeting.messenger_positions).toEqual(["story"]);
    expect(targeting.instagram_positions).toContain("explore");
  });

  it("blocks an obsolete placement-only template instead of falling back to automatic delivery", () => {
    const targeting = { ...template.targeting, publisher_platforms: ["instagram"], instagram_positions: ["explore"] };
    expect(() => buildAdSetPayload("Batch", campaign, { ...template, targeting }, referenceSettings, "EUR")).toThrow(/Platzierung/);
  });

  it.each([0, "0"])("omits Meta's read-back age_range with Advantage+ disabled (%s)", (flag) => {
    const raw = {
      ...template,
      targeting: {
        ...template.targeting,
        age_min: 40,
        age_max: 60,
        age_range: [18, 65],
        targeting_automation: { advantage_audience: flag, individual_setting: { age: 1, gender: 0 } },
        excluded_custom_audiences: [{ id: "321" }],
        targeting_relaxation_types: { lookalike: 0, custom_audience: 0 }
      }
    };
    const original = structuredClone(raw);
    const payload = buildAdSetPayload("183 - Bundle Offer", campaign, raw, settings, "EUR");
    expect(payload.targeting).not.toHaveProperty("age_range");
    expect(payload.targeting).toMatchObject({
      age_min: 40,
      age_max: 60,
      genders: [2],
      targeting_automation: raw.targeting.targeting_automation,
      excluded_custom_audiences: [{ id: "321" }],
      targeting_relaxation_types: { lookalike: 0, custom_audience: 0 }
    });
    expect(payload.status).toBe("PAUSED");
    expect(raw).toEqual(original);
  });
  it.each([1, "1"])("preserves the age suggestion and automation settings with Advantage+ enabled (%s)", (flag) => {
    const raw = {
      ...template,
      targeting: {
        ...template.targeting,
        age_range: [40, 60],
        targeting_automation: { advantage_audience: flag, individual_setting: { age: 1, gender: 1 } }
      }
    };
    const payload = buildAdSetPayload("Batch", campaign, raw, settings, "EUR");
    expect(payload.targeting).toMatchObject({
      age_min: 25,
      age_max: 65,
      age_range: [40, 60],
      targeting_automation: raw.targeting.targeting_automation
    });
  });
  it("recovers only missing manual age limits from a valid range without overwriting explicit limits", () => {
    const raw = {
      ...template,
      targeting: { ...template.targeting, age_min: 40, age_max: undefined, age_range: [18, 60] }
    };
    const payload = buildAdSetPayload("Batch", campaign, raw, settings, "EUR");
    expect(payload.targeting).toMatchObject({ age_min: 40, age_max: 60, targeting_automation: { advantage_audience: 0 } });
    expect(payload.targeting).not.toHaveProperty("age_range");
    expect(raw.targeting.age_max).toBeUndefined();
  });
  it.each([null, [], [40], [60, 40], ["40", "60"], [18, 70]].map((range) => [range]))(
    "does not silently drop incomplete manual age restrictions: %j", (ageRange) => {
      const raw = {
        ...template,
        targeting: { ...template.targeting, age_min: undefined, age_max: undefined, age_range: ageRange }
      };
      expect(() => buildAdSetPayload("Batch", campaign, raw, settings, "EUR")).toThrow(/Altersgrenzen/);
    }
  );
  it("does not infer or enable automation when the source has no explicit flag", () => {
    const raw = {
      ...template,
      targeting: { ...template.targeting, age_range: [25, 65], targeting_automation: undefined }
    };
    const payload = buildAdSetPayload("Batch", campaign, raw, settings, "EUR");
    expect(payload.targeting).toMatchObject({ age_min: 25, age_max: 65, age_range: [25, 65] });
    expect(payload.targeting).not.toHaveProperty("targeting_automation.advantage_audience");
  });
  it("inherits conversion configuration but replaces geographic/language settings", () => {
    const payload = buildAdSetPayload("Batch", campaign, template, settings, "EUR");
    expect(payload).toMatchObject({
      status: "PAUSED",
      campaign_id: campaign.id,
      daily_budget: 6050,
      promoted_object: template.promoted_object,
      targeting: { age_min: 25, genders: [2], geo_locations: { countries: ["DE", "AT"] }, locales: [5] }
    });
    expect(payload.targeting).not.toHaveProperty("excluded_geo_locations");
    expect(template.targeting.geo_locations.countries).toEqual(["IT"]);
  });
  it.each([
    { dailyBudget: 10000, lifetimeBudget: 0 },
    { dailyBudget: 0, lifetimeBudget: 100000 }
  ])("leaves campaign budgets unchanged and omits adset budgets and bidding: %j", (budget) => {
    const destination = { ...campaign, ...budget };
    const original = structuredClone(destination);
    const source = { ...template, daily_budget: "6500", bid_strategy: "COST_CAP", bid_amount: "100" };
    for (const dailyBudget of ["", "60.50"]) {
      const payload = buildAdSetPayload("Batch", destination, source, { ...settings, dailyBudget }, "EUR");
      expect(payload).not.toHaveProperty("daily_budget");
      expect(payload).not.toHaveProperty("lifetime_budget");
      expect(payload).not.toHaveProperty("bid_strategy");
      expect(payload).not.toHaveProperty("bid_amount");
      expect(payload.status).toBe("PAUSED");
      expect(payload.campaign_id).toBe(destination.id);
      expect(destination).toEqual(original);
    }
  });
  it("clears inherited language restrictions when all languages are selected", () => {
    expect(
      buildAdSetPayload("Batch", campaign, template, { ...settings, locales: [] }, "EUR").targeting
    ).not.toHaveProperty("locales");
  });
  it("uses the selected destination campaign without modifying the source template", () => {
    expect(buildAdSetPayload("Batch", { ...campaign, id: "456" }, template, settings, "EUR")).toHaveProperty(
      "campaign_id",
      "456"
    );
    expect(template.campaign_id).toBe(campaign.id);
  });
  it("preserves geographic details and exclusions when using the template countries", () => {
    const result = buildAdSetPayload("Batch", campaign, template, { ...settings, countries: ["IT"] }, "EUR");
    expect(result.targeting).toMatchObject({
      geo_locations: template.targeting.geo_locations,
      excluded_geo_locations: template.targeting.excluded_geo_locations
    });
  });
  it("copies the template budget, countries and language IDs", () => {
    const source = { id: "987", name: "Source", campaignId: "789", raw: { ...template, daily_budget: "6050" } };
    expect(settingsFromAdset(source, "EUR")).toEqual({
      dailyBudget: "60.50",
      countries: ["IT"],
      locales: [{ id: 4, name: "4" }]
    });
    expect(settingsFromAdset({ ...source, raw: { daily_budget: "500" } }, "JPY").dailyBudget).toBe("500");
    expect(settingsFromAdset(undefined, "EUR").dailyBudget).toBe("");
  });
  it("inherits all explicit language IDs, including string IDs, without country-based guesses", () => {
    const raw = { ...template, targeting: { geo_locations: { countries: ["IT"] }, locales: ["5", 4, 5, "9999"] } };
    const inherited = settingsFromAdset({ id: "987", name: "Source", campaignId: "789", raw }, "EUR");
    expect(inherited.locales).toEqual([
      { id: 5, name: "5" },
      { id: 4, name: "4" },
      { id: 9999, name: "9999" }
    ]);
    expect(
      buildAdSetPayload("Batch", campaign, raw, { ...inherited, dailyBudget: "15" }, "EUR").targeting
    ).toHaveProperty("locales", [5, 4, 9999]);
  });
  it.each([undefined, {}, { locales: [] }, { geo_locations: { countries: ["IT"] } }])(
    "keeps all languages when the source has no language restriction: %j",
    (targeting) => {
      expect(adsetLocales(targeting)).toEqual([]);
    }
  );
  it("rejects malformed language IDs instead of coercing booleans or empty strings", () => {
    expect(adsetLocales({ locales: [true, false, null, "", 0, -1, "5oops", 1.5, Infinity, "5", 5] })).toEqual([
      { id: 5, name: "5" }
    ]);
    expect(adsetLocales({ locales: "5" })).toEqual([]);
  });
  it("inherits Italy from the Lana city target without expanding its 30 km radius", () => {
    const geo = {
      cities: [{ key: "1182606", name: "Lana", country: "IT", radius: 30, distance_unit: "kilometer" }],
      location_types: ["frequently_in", "home", "recent"]
    };
    const raw = { ...template, daily_budget: "1500", targeting: { ...template.targeting, geo_locations: geo } };
    const inherited = settingsFromAdset({ id: "987", name: "City source", campaignId: "789", raw }, "EUR");
    expect(inherited.countries).toEqual(["IT"]);
    expect(inherited.dailyBudget).toBe("15.00");
    const payload = buildAdSetPayload("Batch", campaign, raw, inherited, "EUR");
    expect(payload.targeting).toMatchObject({
      geo_locations: geo,
      excluded_geo_locations: raw.targeting.excluded_geo_locations
    });
    expect(payload.targeting).not.toHaveProperty("geo_locations.countries");
    expect(raw.targeting.geo_locations).toEqual(geo);
    expect(adsetGeography(raw.targeting).locations).toEqual(["Lana (30 km)"]);
  });
  it.each([
    ["regions", { key: "127", name: "Tyrol", country: "AT" }, "AT"],
    ["zips", { key: "DE:10115", country: "DE" }, "DE"]
  ])("inherits and preserves %s targeting", (field, location, country) => {
    const raw = { ...template, targeting: { geo_locations: { [field]: [location] } } };
    const inherited = settingsFromAdset({ id: "987", name: "Local source", campaignId: "789", raw }, "EUR");
    expect(inherited.countries).toEqual([country]);
    expect(buildAdSetPayload("Batch", campaign, raw, { ...inherited, dailyBudget: "15" }, "EUR").targeting).toEqual(
      raw.targeting
    );
  });
  it("combines explicit countries and location countries without adding excluded countries", () => {
    expect(
      adsetGeography({
        geo_locations: {
          countries: ["IT", "DE"],
          cities: [
            { country: "it", name: "Lana" },
            { country: "AT", name: "Innsbruck" }
          ],
          regions: [{ country: "AT" }],
          country_groups: ["worldwide"]
        },
        excluded_geo_locations: { cities: [{ country: "FR", name: "Paris" }] }
      }).countries
    ).toEqual(["IT", "DE", "AT"]);
  });
  it("only replaces local targeting when the country selection changes", () => {
    const raw = {
      ...template,
      targeting: { ...template.targeting, geo_locations: { regions: [{ key: "127", country: "AT" }] } }
    };
    const payload = buildAdSetPayload("Batch", campaign, raw, { ...settings, countries: ["DE"] }, "EUR");
    expect(payload.targeting).toHaveProperty("geo_locations", { countries: ["DE"] });
    expect(payload.targeting).not.toHaveProperty("excluded_geo_locations");
  });
  it("does not guess country codes from location names or unknown coordinates", () => {
    expect(
      adsetGeography({
        geo_locations: {
          cities: [null, { name: "Lana" }, { country: "invalid" }],
          custom_locations: [{ latitude: 46.6, longitude: 11.1 }]
        }
      }).countries
    ).toEqual([]);
    expect(adsetGeography(undefined)).toEqual({ countries: [], locations: [] });
  });
  it("requires explicit activation and an active campaign with confirmed budget", () => {
    const budget = { dailyBudget: 0, lifetimeBudget: 0 };
    expect(() => validateLaunchActivation(undefined, { ...campaign, status: "PAUSED" })).not.toThrow();
    expect(() => validateLaunchActivation("true", campaign, budget)).toThrow();
    expect(() => validateLaunchActivation(true, { ...campaign, status: "PAUSED" }, budget)).toThrow(
      /bereits aktive Kampagne/
    );
    expect(() => validateLaunchActivation(true, campaign)).toThrow(/nicht bestaetigt/);
    expect(() => validateLaunchActivation(true, { ...campaign, dailyBudget: 10000 }, budget)).toThrow(/geaendert/);
    expect(() => validateLaunchActivation(true, campaign, budget)).not.toThrow();
  });
  it("rejects catalog templates and incomplete bidding", () => {
    expect(() =>
      buildAdSetPayload("Batch", campaign, { ...template, promoted_object: { product_set_id: "9" } }, settings, "EUR")
    ).toThrow(/Katalog/);
    expect(() =>
      buildAdSetPayload("Batch", campaign, { ...template, bid_strategy: "COST_CAP" }, settings, "EUR")
    ).toThrow(/Gebotslimit/);
    expect(() => buildAdSetPayload("Batch", campaign, template, { ...settings, countries: [] }, "EUR")).toThrow();
  });
  it("preserves Meta Instant Form adsets while rejecting unrelated destinations", () => {
    expect(
      buildAdSetPayload(
        "Batch",
        { ...campaign, objective: "OUTCOME_LEADS" },
        { ...template, destination_type: "ON_AD", promoted_object: { page_id: "123" } },
        settings,
        "EUR"
      )
    ).toHaveProperty("destination_type", "ON_AD");
    expect(() =>
      buildAdSetPayload("Batch", campaign, { ...template, destination_type: "MESSENGER" }, settings, "EUR")
    ).toThrow(/MESSENGER/);
  });
  it("validates monetary precision for each currency", () => {
    expect(budgetMinorUnits("60.50", "EUR")).toBe(6050);
    expect(budgetMinorUnits("15.01", "USD")).toBe(1501);
    expect(budgetMinorUnits("15.01", " usd ")).toBe(1501);
    expect(budgetMinorUnits("100", "JPY")).toBe(100);
    expect(settingsFromAdset({ id: "adset", name: "US", campaignId: "123", raw: { daily_budget: "1501" } }, "USD").dailyBudget).toBe("15.01");
    for (const value of ["0", "-1", "NaN", "Infinity", "1.001"]) expect(() => budgetMinorUnits(value, "EUR")).toThrow();
  });
  it.each([null, undefined, "", "null", "undefined", "US", "ZZZ", 123])("rejects invalid currency %j with an actionable error", (currency) => {
    expect(normalizeBatchCurrency(currency)).toBeNull();
    expect(() => batchCurrencyDigits(currency)).toThrow(/Kontowaehrung/);
    expect(() => budgetMinorUnits("15", currency as string)).toThrow(/Kontowaehrung/);
    expect(() => buildAdSetPayload("Batch", { ...campaign, dailyBudget: 10000 }, template, settings, currency as string)).toThrow(/Kontowaehrung/);
  });
});

describe("Meta creative payloads", () => {
  const group: BatchAdGroup = { id: "ad-1", name: "Ad", feedFileId: "feed", storyFileId: "story" };
  const portrait = { ...feed, height: 1350 };
  it("uses each standalone vertical video across the entire ad set even with a stories-only source", () => {
    const files = ["a", "b", "c"].map((id) => ({
      ...story, id, name: id + "_9x16.mp4", path: id + "_9x16.mp4", mimeType: "video/mp4", kind: "video" as const
    }));
    const groups = groupBatchMedia(files);
    expect(groups).toHaveLength(3);
    expect(validateGroups(groups, files)).toHaveLength(3);
    const targeting = { ...template.targeting, publisher_platforms: ["facebook", "instagram"],
      facebook_positions: ["story", "facebook_reels"], instagram_positions: ["story", "reels"] };
    const adset = buildAdSetPayload("Batch", campaign, { ...template, targeting }, settings, "EUR");
    for (const key of ["publisher_platforms", "facebook_positions", "instagram_positions"])
      expect(adset.targeting).not.toHaveProperty(key);
    for (const [i, single] of groups.entries()) {
      expect(single.feedFileId).toBeNull();
      const file = files[i];
      const videoId = String(400 + i);
      const payload = buildCreativePayload(single, files, { [file.id]: { videoId, thumbnailUrl: "https://example.com/v.jpg" } },
        { ...copy, primaryTexts: ["First", "Second"] });
      expect(payload).toHaveProperty("object_story_spec.video_data.video_id", videoId);
      expect(payload).not.toHaveProperty("asset_feed_spec.asset_customization_rules");
      expect(payload).not.toHaveProperty("asset_feed_spec.videos");
      expect(payload).toHaveProperty("degrees_of_freedom_spec.creative_features_spec.video_auto_crop.enroll_status", "OPT_OUT");
    }
  });
  it("adds a centered square crop to a single 4:5 image without replacing the original", () => {
    const payload = buildCreativePayload(
      { ...group, storyFileId: null }, [portrait], { feed: { imageHash: "portrait" } }, copy
    );
    expect(payload.object_story_spec.link_data).toMatchObject({
      image_hash: "portrait", image_crops: { "100x100": [[0, 135], [1080, 1215]] }
    });
  });
  it("uses the resized pixel grid and never crops the story of a placement pair", () => {
    const payload = buildCreativePayload(
      { ...group, squareCropPosition: 75 }, [portrait, story],
      { feed: { imageHash: "h1", imageSize: { width: 2048, height: 2560 } }, story: { imageHash: "h2" } },
      copy
    );
    expect(payload).toHaveProperty("asset_feed_spec.images", [
      { hash: "h1", adlabels: [{ name: "batch_feed" }], image_crops: { "100x100": [[0, 384], [2048, 2432]] } },
      { hash: "h2", adlabels: [{ name: "batch_story" }] }
    ]);
  });
  it("keeps the square inside the image and skips videos and non-portrait ratios", () => {
    expect(squareCropForFeed(portrait, 0)).toEqual({ "100x100": [[0, 0], [1080, 1080]] });
    expect(squareCropForFeed(portrait, 100)).toEqual({ "100x100": [[0, 270], [1080, 1350]] });
    expect(squareCropForFeed({ ...portrait, width: 1485, height: 1856 })).toEqual({
      "100x100": [[0, 186], [1485, 1671]]
    });
    for (const file of [feed, story, { ...portrait, kind: "video" as const }, { ...portrait, width: null }])
      expect(squareCropForFeed(file)).toBeUndefined();
  });
  it.each([-1, 101, 0.1, NaN])("rejects invalid crop position %s", (squareCropPosition) => {
    expect(() => validateGroups([{ ...group, squareCropPosition }], [portrait, story])).toThrow(/Bildausschnitt/);
  });
  it("uses placement assets in one image creative, never a carousel", () => {
    const payload = buildCreativePayload(
      group,
      [feed, story],
      { feed: { imageHash: "h1" }, story: { imageHash: "h2" } },
      copy
    );
    expect(payload).toMatchObject({
      object_story_spec: { page_id: "123", instagram_user_id: "456" },
      asset_feed_spec: {
        ad_formats: ["SINGLE_IMAGE"],
        optimization_type: "PLACEMENT",
        images: [
          { hash: "h1", adlabels: [{ name: "batch_feed" }] },
          { hash: "h2", adlabels: [{ name: "batch_story" }] }
        ]
      }
    });
    expect(payload).not.toHaveProperty("object_story_spec.link_data");
    expect(payload).toHaveProperty("asset_feed_spec.asset_customization_rules.0.customization_spec", {
      publisher_platforms: ["facebook", "instagram"],
      facebook_positions: ["story", "facebook_reels"],
      instagram_positions: ["story", "reels"]
    });
  });
  it("sets video thumbnails and video placement labels", () => {
    const payload = buildCreativePayload(
      group,
      [
        { ...feed, kind: "video" },
        { ...story, kind: "video" }
      ],
      {
        feed: { videoId: "11", thumbnailUrl: "https://example.com/1.jpg" },
        story: { videoId: "22", thumbnailUrl: "https://example.com/2.jpg" }
      },
      copy
    );
    expect(payload).toHaveProperty("asset_feed_spec.ad_formats", ["SINGLE_VIDEO"]);
    expect(payload).toHaveProperty("asset_feed_spec.asset_customization_rules.0.video_label.name", "batch_story");
  });
  it("allows an individual text on each ad and falls back to the batch text", () => {
    const single = { ...group, storyFileId: null, primaryText: "Individual text" };
    expect(buildCreativePayload(single, [feed], { feed: { imageHash: "hash" } }, copy)).toHaveProperty(
      "object_story_spec.link_data.message",
      "Individual text"
    );
    expect(
      buildCreativePayload({ ...single, primaryText: " " }, [feed], { feed: { imageHash: "hash" } }, copy)
    ).toHaveProperty("object_story_spec.link_data.message", copy.primaryText);
  });
  it("links Instant Form creatives to the inherited lead form", () => {
    const payload = buildCreativePayload(
      { ...group, storyFileId: null },
      [feed],
      { feed: { imageHash: "hash" } },
      copy,
      { type: "ON_AD", leadFormId: "123456" }
    );
    expect(payload).toHaveProperty("object_story_spec.link_data.link", "https://fb.me/");
    expect(payload).toHaveProperty(
      "object_story_spec.link_data.call_to_action.value.lead_gen_form_id",
      "123456"
    );
    expect(payload).not.toHaveProperty("object_story_spec.link_data.call_to_action.value.link");
  });
  it("links placement-paired Instant Form creatives through the asset feed", () => {
    const payload = buildCreativePayload(
      group,
      [feed, story],
      { feed: { imageHash: "h1" }, story: { imageHash: "h2" } },
      copy,
      { type: "ON_AD", leadFormId: "123456" }
    );
    expect(payload).not.toHaveProperty("object_story_spec.link_data");
    expect(payload).not.toHaveProperty("asset_feed_spec.call_to_action_types");
    expect(payload).toHaveProperty("asset_feed_spec.link_urls.0.website_url", "https://fb.me/");
    expect(payload).toHaveProperty("asset_feed_spec.call_to_actions.0", {
      type: copy.callToAction,
      value: { link: "https://fb.me/", lead_gen_form_id: "123456" }
    });
  });
  it("accepts text suggestions with metrics and rejects malformed required fields", () => {
    expect(() => validateCopy({ ...copy, spend: 200, purchases: 5 } as BatchLaunchCopy)).not.toThrow();
    expect(() => validateCopy({ ...copy, description: undefined } as unknown as BatchLaunchCopy)).toThrow(
      /Anzeigentexte/
    );
    expect(() => validateCopy({ ...copy, landingUrl: "javascript:alert(1)" })).toThrow(/Ziel-URL/);
  });
});

describe("Meta Lead Form destinations", () => {
  const leads = { ...campaign, objective: "OUTCOME_LEADS" };
  const leadTemplate = {
    ...template,
    optimization_goal: "LEAD_GENERATION",
    billing_event: "IMPRESSIONS",
    destination_type: "ON_AD",
    promoted_object: { page_id: "123" },
    attribution_spec: [{ event_type: "CLICK_THROUGH", window_days: 1 }]
  };
  const websiteTemplate = { ...template, attribution_spec: [{ event_type: "VIEW_THROUGH", window_days: 1 }] };

  it("recognizes lead objectives", () => {
    expect(isLeadCampaignObjective(" outcome_leads ")).toBe(true);
    expect(isLeadCampaignObjective("OUTCOME_SALES")).toBe(false);
    expect(isLeadCampaignObjective(null)).toBe(false);
  });

  it("detects the template destination mode", () => {
    expect(detectTemplateDestinationMode({ destination_type: "on_ad" })).toBe("ON_AD");
    expect(detectTemplateDestinationMode({ optimization_goal: "LEAD_GENERATION" })).toBe("ON_AD");
    expect(detectTemplateDestinationMode({ destination_type: "WEBSITE", optimization_goal: "OFFSITE_CONVERSIONS" })).toBe("WEBSITE");
    expect(detectTemplateDestinationMode({ optimization_goal: "OFFSITE_CONVERSIONS" })).toBe("WEBSITE");
    expect(detectTemplateDestinationMode(null)).toBe("WEBSITE");
  });

  it("finds a fallback website pixel, preferring LEAD events", () => {
    const t = (id: string, promoted?: Record<string, unknown>) => ({ id, name: id, campaignId: "1", raw: { promoted_object: promoted } });
    expect(
      findFallbackWebsiteConversion([
        t("a", { page_id: "1" }),
        t("b", { pixel_id: "222", custom_event_type: "PURCHASE" }),
        t("c", { pixel_id: "333", custom_event_type: "lead" })
      ])
    ).toEqual({ pixelId: "333", customEventType: "LEAD" });
    expect(findFallbackWebsiteConversion([t("b", { pixel_id: "222", custom_event_type: "PURCHASE" })])).toEqual({
      pixelId: "222",
      customEventType: "LEAD"
    });
    expect(findFallbackWebsiteConversion([t("a", { page_id: "1" }), t("x", { pixel_id: "abc" }), t("y")])).toBeNull();
  });

  it("extracts lead form IDs from nested creatives safely", () => {
    expect(extractLeadFormIdFromCreative(null)).toBeNull();
    expect(extractLeadFormIdFromCreative("123")).toBeNull();
    expect(extractLeadFormIdFromCreative({ asset_feed_spec: { call_to_actions: [{ value: { lead_gen_form_id: "555" } }] } })).toBe("555");
    expect(extractLeadFormIdFromCreative({ object_story_spec: { link_data: { call_to_action: { value: { lead_gen_form_id: "bad" } } } } })).toBeNull();
  });

  it("imports CTA and lead form from Instant Form placement creatives without the fb.me placeholder", () => {
    const result = copyFromCreative({
      object_story_spec: { page_id: "123" },
      asset_feed_spec: {
        bodies: [{ text: "Body" }],
        titles: [{ text: "Title" }],
        link_urls: [{ website_url: "https://fb.me/" }],
        call_to_actions: [{ type: "SIGN_UP", value: { link: "https://fb.me/", lead_gen_form_id: "777" } }]
      }
    });
    expect(result.leadFormId).toBe("777");
    expect(result.copy).toMatchObject({ callToAction: "SIGN_UP", landingUrl: "", pageId: "123" });
    expect(copyFromCreative({ object_story_spec: { link_data: { link: "https://example.com" } } })).not.toHaveProperty("leadFormId");
  });

  it("allows an empty landing URL only for Instant Forms", () => {
    expect(() => validateCopy({ ...copy, landingUrl: "" }, "ON_AD")).not.toThrow();
    expect(() => validateCopy({ ...copy, landingUrl: "  " }, "ON_AD")).not.toThrow();
    expect(() => validateCopy({ ...copy, landingUrl: "javascript:alert(1)" }, "ON_AD")).toThrow(/Ziel-URL/);
    expect(() => validateCopy({ ...copy, landingUrl: "https://user:pw@example.com" }, "ON_AD")).toThrow(/Ziel-URL/);
    expect(() => validateCopy({ ...copy, landingUrl: "" })).toThrow(/Ziel-URL/);
    expect(() => validateCopy({ ...copy, landingUrl: "" }, "WEBSITE")).toThrow(/Ziel-URL/);
  });

  it("treats LEAD_GENERATION templates without destination_type as Instant Forms", () => {
    const { destination_type: _omit, ...withoutDestination } = leadTemplate;
    const payload = buildAdSetPayload("Batch", leads, withoutDestination, settings, "EUR");
    expect(payload).toMatchObject({
      destination_type: "ON_AD",
      optimization_goal: "LEAD_GENERATION",
      billing_event: "IMPRESSIONS",
      promoted_object: { page_id: "123" },
      attribution_spec: leadTemplate.attribution_spec
    });
  });

  it("converts a website template to an Instant Form adset and strips website conversion fields", () => {
    const payload = buildAdSetPayload("Batch", leads, websiteTemplate, settings, "EUR", {
      destinationMode: "ON_AD",
      pageId: "999"
    });
    expect(payload).toMatchObject({
      destination_type: "ON_AD",
      optimization_goal: "LEAD_GENERATION",
      billing_event: "IMPRESSIONS",
      promoted_object: { page_id: "999" }
    });
    expect(payload.promoted_object).toEqual({ page_id: "999" });
    expect(payload).not.toHaveProperty("attribution_spec");
  });

  it("requires a valid page and a lead campaign for Instant Forms", () => {
    expect(() => buildAdSetPayload("Batch", leads, websiteTemplate, settings, "EUR", { destinationMode: "ON_AD" })).toThrow(
      /Facebook-Seite/
    );
    expect(() =>
      buildAdSetPayload("Batch", leads, websiteTemplate, settings, "EUR", { destinationMode: "ON_AD", pageId: "abc" })
    ).toThrow(/Facebook-Seite/);
    expect(() =>
      buildAdSetPayload("Batch", campaign, websiteTemplate, settings, "EUR", { destinationMode: "ON_AD", pageId: "999" })
    ).toThrow(/OUTCOME_LEADS/);
    expect(() => buildAdSetPayload("Batch", campaign, leadTemplate, settings, "EUR")).toThrow(/OUTCOME_LEADS/);
  });

  it("converts an Instant Form template to a website pixel adset", () => {
    const payload = buildAdSetPayload("Batch", leads, leadTemplate, settings, "EUR", {
      destinationMode: "WEBSITE",
      websiteConversion: { pixelId: "222", customEventType: "LEAD" }
    });
    expect(payload).toMatchObject({
      destination_type: "WEBSITE",
      optimization_goal: "OFFSITE_CONVERSIONS",
      billing_event: "IMPRESSIONS",
      promoted_object: { pixel_id: "222", custom_event_type: "LEAD" }
    });
    expect(payload).not.toHaveProperty("attribution_spec");
  });

  it("falls back to landing page views without a page promoted object when no pixel exists", () => {
    for (const websiteConversion of [null, undefined, { pixelId: "bad", customEventType: "LEAD" }]) {
      const payload = buildAdSetPayload("Batch", leads, leadTemplate, settings, "EUR", {
        destinationMode: "WEBSITE",
        websiteConversion
      });
      expect(payload).toMatchObject({ destination_type: "WEBSITE", optimization_goal: "LANDING_PAGE_VIEWS", billing_event: "IMPRESSIONS" });
      expect(payload).not.toHaveProperty("promoted_object");
      expect(payload).not.toHaveProperty("attribution_spec");
    }
  });

  it("keeps website templates unchanged without options", () => {
    const payload = buildAdSetPayload("Batch", campaign, websiteTemplate, settings, "EUR");
    expect(payload).toMatchObject({
      destination_type: "WEBSITE",
      optimization_goal: "OFFSITE_CONVERSIONS",
      promoted_object: websiteTemplate.promoted_object,
      attribution_spec: websiteTemplate.attribution_spec
    });
  });

  const single: BatchAdGroup = { id: "ad-1", name: "Ad", feedFileId: "feed", storyFileId: null };
  const destination = { type: "ON_AD" as const, leadFormId: "123456" };

  it("builds single image Instant Form creatives without a landing URL", () => {
    const payload = buildCreativePayload(single, [feed], { feed: { imageHash: "hash" } }, { ...copy, landingUrl: "" }, destination);
    expect(payload).toHaveProperty("object_story_spec.link_data.link", "https://fb.me/");
    expect(payload).toHaveProperty("object_story_spec.link_data.call_to_action", {
      type: copy.callToAction,
      value: { lead_gen_form_id: "123456" }
    });
  });

  it("builds single video Instant Form creatives with link and form in the CTA", () => {
    const payload = buildCreativePayload(
      single,
      [{ ...feed, kind: "video" }],
      { feed: { videoId: "11", thumbnailUrl: "https://example.com/1.jpg" } },
      { ...copy, landingUrl: "" },
      destination
    );
    expect(payload).toHaveProperty("object_story_spec.video_data.call_to_action", {
      type: copy.callToAction,
      value: { link: "https://fb.me/", lead_gen_form_id: "123456" }
    });
  });

  it("builds placement-paired Instant Form creatives with an empty landing URL", () => {
    const payload = buildCreativePayload(
      { ...single, storyFileId: "story" },
      [feed, story],
      { feed: { imageHash: "h1" }, story: { imageHash: "h2" } },
      { ...copy, landingUrl: "" },
      destination
    );
    expect(payload).toHaveProperty("asset_feed_spec.link_urls", [{ website_url: "https://fb.me/" }]);
    expect(payload).toHaveProperty("asset_feed_spec.call_to_actions", [
      { type: copy.callToAction, value: { link: "https://fb.me/", lead_gen_form_id: "123456" } }
    ]);
  });

  it("rejects invalid lead forms and empty website URLs", () => {
    for (const leadFormId of ["", "abc", "12a"])
      expect(() =>
        buildCreativePayload(single, [feed], { feed: { imageHash: "hash" } }, copy, { type: "ON_AD", leadFormId })
      ).toThrow(/Lead-Formular/);
    expect(() => buildCreativePayload(single, [feed], { feed: { imageHash: "hash" } }, { ...copy, landingUrl: "" })).toThrow(
      /Ziel-URL/
    );
  });
});
