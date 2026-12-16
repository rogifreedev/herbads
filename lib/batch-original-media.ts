import type { BatchAdGroup, BatchMediaFile, BatchUploadedMedia } from "@/lib/batch-launch-types";
import { productExtensionCreativeFields } from "@/lib/batch-product-extension";

export const ORIGINAL_MEDIA_FIELDS = [
  "id", "object_story_spec", "asset_feed_spec", "degrees_of_freedom_spec",
  "format_transformation_spec", "media_sourcing_spec", "creative_sourcing_spec"
].join(",");

// v27 uses individual controls. Do not send the deprecated standard_enhancements bundle.
const imageFeatures = [
  "adapt_to_placement", "image_touchups", "image_uncrop", "image_animation", "image_background_gen",
  "image_brightness_and_contrast", "image_templates", "image_text_translation"
];
const videoFeatures = ["video_auto_crop", "video_uncrop", "video_filtering", "translate_voiceover"];
const sharedFeatures = ["creative_stickers", "reveal_details_over_time"];

export function originalCreativeFields(kind: BatchMediaFile["kind"], pair: boolean) {
  const features = [...sharedFeatures, ...(kind === "image" ? imageFeatures : videoFeatures)];
  if (pair) features.push("pac_relaxation");
  return {
    degrees_of_freedom_spec: {
      creative_features_spec: {
        ...productExtensionCreativeFields().degrees_of_freedom_spec.creative_features_spec,
        ...Object.fromEntries(features.map((key) => [key, { enroll_status: "OPT_OUT" }]))
      }
    },
    format_transformation_spec: ["SA_COLLECTION", "CAROUSEL", "VIDEO_SLIDESHOW"].map(
      (format) => ({ format, data_source: ["NONE"] })
    )
  };
}

type Asset = { hash?: string; video_id?: string; image_crops?: Record<string, number[][]>; adlabels?: { name?: string }[] };
type VideoRule = {
  video_label?: { name?: string };
  customization_spec?: { publisher_platforms?: string[]; facebook_positions?: string[]; instagram_positions?: string[] };
};
export type OriginalMediaReadback = {
  id?: string;
  degrees_of_freedom_spec?: { creative_features_spec?: Record<string, { enroll_status?: string }> };
  format_transformation_spec?: { data_source?: string[] }[];
  creative_sourcing_spec?: { associated_product_set_id?: string };
  media_sourcing_spec?: { related_media?: { images?: unknown[]; videos?: unknown[] } };
  object_story_spec?: {
    link_data?: { image_hash?: string; image_crops?: Asset["image_crops"]; child_attachments?: unknown[] };
    video_data?: { video_id?: string };
  };
  asset_feed_spec?: { images?: Asset[]; videos?: Asset[]; audios?: unknown[]; asset_customization_rules?: VideoRule[] };
};

export function verifyVideoCrops(creative: OriginalMediaReadback, original: BatchUploadedMedia) {
  const feed = creative.asset_feed_spec;
  const rules = feed?.asset_customization_rules ?? [];
  function matches(id: string | undefined, facebook: string[], instagram: string[]) {
    const labels = feed?.videos?.find((asset) => asset.video_id === id)?.adlabels;
    return id && rules.some((rule) => {
      if (!labels?.some((label) => label.name && label.name === rule.video_label?.name)) return false;
      const spec = rule.customization_spec;
      if (!facebook.length) return !spec?.publisher_platforms?.length && !spec?.facebook_positions?.length &&
        !spec?.instagram_positions?.length;
      return facebook.every((p) => spec?.facebook_positions?.includes(p)) &&
        instagram.every((p) => spec?.instagram_positions?.includes(p));
    });
  }
  if (!matches(original.videoId, ["story", "facebook_reels"], ["story", "reels"]) ||
      !matches(original.videoCrops?.portrait?.videoId, ["feed"], ["stream"]) ||
      !matches(original.videoCrops?.square?.videoId, [], []))
    throw new Error("Meta hat die Zuordnung der Videos für 9:16, 4:5 und 1:1 nicht bestätigt. Anzeige angehalten.");
}

// Read the actual creative before creating its ad. A missing reply or an
// unconfirmed automatic fit must never silently enable a fallback creative.
export function verifyOriginalMedia(
  creative: OriginalMediaReadback, id: string, group: BatchAdGroup,
  uploaded: Record<string, BatchUploadedMedia>, crop?: Asset["image_crops"]
) {
  const features = creative.degrees_of_freedom_spec?.creative_features_spec;
  const ids = [group.feedFileId, group.storyFileId].filter((key): key is string => !!key);
  const image = Boolean(uploaded[ids[0]]?.imageHash);
  const fit = image ? "adapt_to_placement" : "video_auto_crop";
  if (creative.id !== id || features?.[fit]?.enroll_status !== "OPT_OUT")
    throw new Error("Meta hat die deaktivierte automatische Formatanpassung nicht bestätigt. Anzeige angehalten.");
  for (const key of [...imageFeatures, ...videoFeatures, ...sharedFeatures, "pac_relaxation", "product_extensions",
    "media_type_automation", "add_text_overlay", "standard_enhancements"]) {
    if (features[key]?.enroll_status === "OPT_IN")
      throw new Error(`Meta hat eine Medienoptimierung aktiviert (${key}). Anzeige angehalten.`);
  }
  const related = creative.media_sourcing_spec?.related_media;
  const link = creative.object_story_spec?.link_data;
  if (related?.images?.length || related?.videos?.length || link?.child_attachments?.length ||
      creative.asset_feed_spec?.audios?.length ||
      creative.creative_sourcing_spec?.associated_product_set_id ||
      creative.format_transformation_spec?.some((entry) => entry.data_source?.some((source) => source.toUpperCase() !== "NONE")))
    throw new Error("Meta hat zusätzliche Medien oder Formate hinterlegt. Anzeige angehalten.");

  const images = [...(creative.asset_feed_spec?.images ?? [])];
  const videos = [...(creative.asset_feed_spec?.videos ?? [])];
  if (link?.image_hash) images.push({ hash: link.image_hash, image_crops: link.image_crops });
  const video = creative.object_story_spec?.video_data;
  if (video?.video_id) videos.push(video);
  const assets = image ? images : videos;
  const expected = ids.map((key) => image ? uploaded[key]?.imageHash : uploaded[key]?.videoId);
  if (group.videoCrops) {
    const original = uploaded[ids[0]];
    verifyVideoCrops(creative, original);
    expected.push(original.videoCrops?.portrait?.videoId, original.videoCrops?.square?.videoId);
  }
  const actual = new Set(assets.map((asset) => image ? asset.hash : asset.video_id));
  if ((image ? videos : images).length || actual.size !== new Set(expected).size ||
      expected.some((key) => !key || !actual.has(key)))
    throw new Error("Die von Meta bestätigten Medien stimmen nicht mit der Drive-Auswahl überein. Anzeige angehalten.");
  if (crop && !images.some((asset) => asset.image_crops?.["100x100"]))
    throw new Error("Meta hat den gewählten 1:1-Zuschnitt nicht bestätigt. Anzeige angehalten.");
  for (const asset of images) {
    for (const [ratio, coords] of Object.entries(asset.image_crops ?? {})) {
      if (!group.feedFileId || asset.hash !== uploaded[group.feedFileId].imageHash ||
          !crop?.[ratio] || JSON.stringify(coords) !== JSON.stringify(crop[ratio]))
        throw new Error("Meta hat einen abweichenden Bildausschnitt hinterlegt. Anzeige angehalten.");
    }
  }
}
