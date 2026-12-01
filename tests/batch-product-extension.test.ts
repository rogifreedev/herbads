import { describe, expect, it } from "vitest";
import { productExtensionCreativeFields, supportsProductExtension, validateProductExtension } from "@/lib/batch-product-extension";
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
      degrees_of_freedom_spec: { creative_features_spec: { product_extensions: { enroll_status: "OPT_IN" } } },
      asset_feed_spec: { ad_formats: [kind === "image" ? "SINGLE_IMAGE" : "SINGLE_VIDEO"], optimization_type: "PLACEMENT" }
    });
    expect(JSON.stringify(result)).not.toMatch(/CAROUSEL|child_attachments|template_data/);
  });
  it("preserves text variants on a single image", () => {
    const result = buildCreativePayload({ id: "one", name: "One", feedFileId: "feed", storyFileId: null }, [feed],
      { feed: { imageHash: "hash" } }, { ...copy, primaryTexts: ["A", "B"] }, { type: "WEBSITE" }, config);
    expect(result).toMatchObject({ object_story_spec: { link_data: { image_hash: "hash", link: copy.landingUrl } },
      asset_feed_spec: { bodies: [{ text: "A" }, { text: "B" }] },
      creative_sourcing_spec: { associated_product_set_id: "67890" } });
  });
});
