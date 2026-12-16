import { describe, expect, it } from "vitest";
import { buildCreativePayload, squareCropForFeed } from "@/lib/batch-launch-plan";
import { verifyOriginalMedia, type OriginalMediaReadback } from "@/lib/batch-original-media";
import { copy, feed, story, launchInput } from "./batch-launch-fixtures";

const group = { ...launchInput.groups[0], storyFileId: "story" };
const portrait = { ...feed, height: 1350 };
const uploaded = { feed: { imageHash: "portrait" }, story: { imageHash: "vertical" } };
const crop = squareCropForFeed(portrait);
const original: OriginalMediaReadback = {
  id: "200",
  degrees_of_freedom_spec: { creative_features_spec: { adapt_to_placement: { enroll_status: "OPT_OUT" } } },
  asset_feed_spec: { images: [{ hash: "vertical" }, { hash: "portrait", image_crops: crop }] }
};

describe("original Drive media", () => {
  it("preserves the approved crop, disclosure and both placement images while opting out", () => {
    const payload = buildCreativePayload(group, [portrait, story], uploaded, copy, undefined, undefined, true);
    for (const key of ["adapt_to_placement", "image_touchups", "image_uncrop", "image_animation", "image_templates",
      "image_brightness_and_contrast", "image_background_gen", "image_text_translation", "pac_relaxation", "product_extensions"]) {
      expect(payload).toHaveProperty(`degrees_of_freedom_spec.creative_features_spec.${key}.enroll_status`, "OPT_OUT");
    }
    expect(payload).toHaveProperty("generative_asset_spec.transparency_metadata.self_disclosure.enroll_status", "OPT_IN");
    expect(payload).toHaveProperty("asset_feed_spec.images.0.image_crops", crop);
    expect(payload).not.toHaveProperty("asset_feed_spec.images.1.image_crops");
    expect(payload).not.toHaveProperty("media_sourcing_spec");
    expect(payload.format_transformation_spec?.map((rule) => rule.data_source)).toEqual([["NONE"], ["NONE"], ["NONE"]]);
    expect(() => verifyOriginalMedia(original, "200", group, uploaded, crop)).not.toThrow();
  });
  it("checks single-video IDs independently from their thumbnail images", () => {
    const video = { feed: { videoId: "123", thumbnailUrl: "https://example.com/preview" } };
    const payload = buildCreativePayload(launchInput.groups[0], [{ ...feed, kind: "video" }], video, copy);
    expect(payload).toHaveProperty("degrees_of_freedom_spec.creative_features_spec.video_auto_crop.enroll_status", "OPT_OUT");
    expect(payload).not.toHaveProperty("degrees_of_freedom_spec.creative_features_spec.image_uncrop");
    const result = { id: "200", object_story_spec: { video_data: { video_id: "123" } },
      degrees_of_freedom_spec: { creative_features_spec: { video_auto_crop: { enroll_status: "OPT_OUT" } } } };
    expect(() => verifyOriginalMedia(result, "200", launchInput.groups[0], video)).not.toThrow();
    expect(() => verifyOriginalMedia(result, "200", launchInput.groups[0], { feed: { videoId: "456" } })).toThrow();
  });
  it.each<Partial<OriginalMediaReadback>>([
    { id: "201" },
    { degrees_of_freedom_spec: undefined },
    { degrees_of_freedom_spec: { creative_features_spec: {
      adapt_to_placement: { enroll_status: "OPT_OUT" }, image_animation: { enroll_status: "OPT_IN" }
    } } },
    { media_sourcing_spec: { related_media: { videos: [{ video_id: "other" }] } } },
    { creative_sourcing_spec: { associated_product_set_id: "456" } },
    { format_transformation_spec: [{ data_source: ["SITE_LINKS"] }] },
    { asset_feed_spec: { images: [{ hash: "portrait" }, { hash: "other" }] } },
    { asset_feed_spec: { images: [{ hash: "portrait" }] } },
    { asset_feed_spec: { images: [{ hash: "portrait" }, { hash: "vertical" }] } },
    { asset_feed_spec: { ...original.asset_feed_spec, audios: [{ type: "random" }] } },
    { asset_feed_spec: { images: [{ hash: "portrait" }, { hash: "vertical", image_crops: crop }] } },
    { asset_feed_spec: { images: [{ hash: "portrait", image_crops: squareCropForFeed(portrait, 100) }, { hash: "vertical" }] } }
  ])("holds the ad on missing proof, extra sources or unauthorized crops %j", (change) => {
    expect(() => verifyOriginalMedia({ ...original, ...change }, "200", group, uploaded, crop)).toThrow(/angehalten/);
  });
});
