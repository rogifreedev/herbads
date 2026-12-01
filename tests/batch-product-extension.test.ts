import { describe, expect, it } from "vitest";
import { inspectProductExtensionCreative, productExtensionCreativeFields, supportsProductExtension, validateProductExtension } from "@/lib/batch-product-extension";
import { buildCreativePayload } from "@/lib/batch-launch-plan";
import { copy, feed, story } from "./batch-launch-fixtures";

const config = { catalogId: "12345", productSetId: "67890" };
describe("optional catalog products below single media", () => {
  it("explicitly opts out without a product set by default", () => {
    expect(productExtensionCreativeFields()).toEqual({ degrees_of_freedom_spec: {
      creative_features_spec: { product_extensions: { enroll_status: "OPT_OUT", action_metadata: { type: "MANUAL" } } }
    } });
  });
  it.each([null, false, {}, { catalogId: "123", productSetId: "" }, { catalogId: 123, productSetId: "12" },
    { catalogId: "123?fields=access_token", productSetId: "12" }])("rejects malformed configuration %j", (value) => {
    expect(() => validateProductExtension(value)).toThrow(/Katalog/);
  });
  it.each(["OUTCOME_SALES", "OUTCOME_TRAFFIC", "CONVERSIONS", "LINK_CLICKS"])("allows website objective %s", (objective) => {
    expect(supportsProductExtension(objective, "WEBSITE")).toBe(true);
  });
  it("rejects lead campaigns and Instant Forms", () => {
    expect(supportsProductExtension("OUTCOME_LEADS", "WEBSITE")).toBe(false);
    expect(supportsProductExtension("OUTCOME_SALES", "ON_AD")).toBe(false);
    expect(() => buildCreativePayload({ id: "one", name: "One", feedFileId: "feed", storyFileId: null },
      [feed], { feed: { imageHash: "hash" } }, copy, { type: "ON_AD", leadFormId: "123" }, config)).toThrow(/Website/);
  });
  it.each(["image", "video"] as const)("keeps a single %s and its placement matching, never builds a carousel", (kind) => {
    const result = buildCreativePayload({ id: "pair", name: "Pair", feedFileId: "feed", storyFileId: "story" },
      [{ ...feed, kind }, { ...story, kind }],
      { feed: { imageHash: "feed-hash", videoId: "11" }, story: { imageHash: "story-hash", videoId: "12" } },
      copy, { type: "WEBSITE" }, config);
    expect(result).toMatchObject({
      creative_sourcing_spec: { associated_product_set_id: "67890" },
      format_transformation_spec: [
        { format: "SA_COLLECTION", data_source: ["CATALOG"] },
        { format: "CAROUSEL", data_source: ["NONE"] }
      ],
      degrees_of_freedom_spec: { creative_features_spec: { product_extensions: { enroll_status: "OPT_IN" } } },
      asset_feed_spec: { ad_formats: [kind === "image" ? "SINGLE_IMAGE" : "SINGLE_VIDEO"], optimization_type: "PLACEMENT" }
    });
    expect(JSON.stringify(result)).not.toMatch(/child_attachments|template_data/);
  });
  it("preserves text variants on a single image", () => {
    const result = buildCreativePayload({ id: "one", name: "One", feedFileId: "feed", storyFileId: null }, [feed],
      { feed: { imageHash: "hash" } }, { ...copy, primaryTexts: ["A", "B"] }, { type: "WEBSITE" }, config);
    expect(result).toMatchObject({ object_story_spec: { link_data: { image_hash: "hash", link: copy.landingUrl } },
      asset_feed_spec: { bodies: [{ text: "A" }, { text: "B" }] },
      creative_sourcing_spec: { associated_product_set_id: "67890" } });
  });
  it("confirms catalog sourcing, collection format and carousel opt-out separately", () => {
    expect(inspectProductExtensionCreative(productExtensionCreativeFields(config), config)).toMatchObject({
      matches: true, collectionEnabled: true, carouselDisabled: true
    });
    const sourcingOnly = { ...productExtensionCreativeFields(config), format_transformation_spec: undefined };
    expect(inspectProductExtensionCreative(sourcingOnly, config)).toMatchObject({
      matches: false, productSetId: config.productSetId, enrollment: "OPT_IN", collectionEnabled: false
    });
  });
  it.each([
    [{ format: "SA_COLLECTION", data_source: ["CATALOG"] }],
    [{ format: "SA_COLLECTION", data_source: ["NONE"] }, { format: "CAROUSEL", data_source: ["NONE"] }],
    [{ format: "SA_COLLECTION", data_source: ["CATALOG"] }, { format: "CAROUSEL", data_source: ["CATALOG"] }],
    [{ format: "SA_COLLECTION", data_source: ["CATALOG", "NONE"] }, { format: "CAROUSEL", data_source: ["NONE"] }]
  ])("rejects missing or contradictory format selection %j", (...formats) => {
    expect(inspectProductExtensionCreative({ ...productExtensionCreativeFields(config), format_transformation_spec: formats }, config).matches).toBe(false);
  });
  it("normalizes lowercase format readback and rejects a different product set or opt-out", () => {
    const creative = { ...productExtensionCreativeFields(config), format_transformation_spec: [
      { format: "sa_collection", data_source: ["catalog"] }, { format: "carousel", data_source: ["none"] }
    ] };
    expect(inspectProductExtensionCreative(creative, config).matches).toBe(true);
    expect(inspectProductExtensionCreative(creative, { ...config, productSetId: "999" }).matches).toBe(false);
    expect(inspectProductExtensionCreative({ ...creative, degrees_of_freedom_spec: undefined }, config).matches).toBe(false);
  });
  it("rejects catalog-ad collection readback for manual-upload single media", () => {
    const creative = { ...productExtensionCreativeFields(config), format_transformation_spec: [
      { format: "da_collection", data_source: ["catalog"] }, { format: "carousel", data_source: ["none"] }
    ] };
    expect(inspectProductExtensionCreative(creative, config)).toMatchObject({
      productSetId: config.productSetId, enrollment: "OPT_IN", carouselDisabled: true,
      collectionEnabled: false, matches: false
    });
  });
});
