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

type AssetLabel = { id?: string; name?: string };
type Asset = { hash?: string; video_id?: string; thumbnail_url?: string; image_crops?: Record<string, number[][]>; adlabels?: AssetLabel[] };
type VideoRule = {
  video_label?: AssetLabel;
  priority?: number;
  is_default?: boolean;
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

// Meta rotates CDN hosts and signatures. Keep the entire asset path, including
// the unique file name, and never resolve or fetch URLs from the creative.
function thumbnailKey(url?: string) {
  if (!url || !URL.canParse(url)) return;
  const { protocol, hostname, pathname } = new URL(url);
  if (protocol === "https:" && hostname.endsWith(".fbcdn.net") && /\/[^/]+\.jpg$/i.test(pathname)) return pathname;
}

export function cropLabels(original: BatchUploadedMedia) {
  const names = ["batch_story", "batch_feed", "batch_square"];
  const sources = [original, original.videoCrops?.portrait, original.videoCrops?.square];
  return original.uploadBoundLabels ? names.map((name, i) => `${name}_${sources[i]?.videoId}`) : names;
}

export function verifyVideoCrops(creative: OriginalMediaReadback, original: BatchUploadedMedia, previewIds?: string[]) {
  const feed = creative.asset_feed_spec;
  const rules = feed?.asset_customization_rules ?? [];
  const uploads = [original, original.videoCrops?.portrait, original.videoCrops?.square];
  const expected = uploads.map((item) => item?.videoId);
  const thumbnails = uploads.map((item) => thumbnailKey(item?.thumbnailUrl));
  const labels = cropLabels(original);
  const videos = feed?.videos ?? [];
  const ids = videos.map((v) => String(v.video_id ?? ""));
  // Meta can issue three new IDs for the creative. New labels carry the
  // submitted upload ID. Older jobs also need independent thumbnail evidence.
  const allReissued = ids.every((id) => !expected.includes(id));
  const indices = videos.map((video, i) => {
    const index = expected.indexOf(ids[i]);
    if (!allReissued && !original.uploadBoundLabels) return index;
    if (video.adlabels?.length !== 1) return -1;
    const role = labels.indexOf(video.adlabels[0].name ?? "");
    if (role < 0 || (!allReissued && role !== index)) return -1;
    if (original.uploadBoundLabels || previewIds?.[role] === ids[i]) return role;
    return thumbnails.every(Boolean) && new Set(thumbnails).size === 3 &&
      thumbnailKey(video.thumbnail_url) === thumbnails[role] ? role : -1;
  });
  // Match by Meta's label IDs when present. Its readback can split a rule by platform.
  const bindings = rules.map((rule) => {
    const target = rule.video_label;
    const bound = videos.filter((v) => v.adlabels?.some((label) =>
      label.id && target?.id ? label.id === target.id : !!label.name && label.name === target?.name
    ));
    return {
      priority: rule.priority, fallback: rule.is_default, spec: rule.customization_spec,
      index: bound.length === 1 ? indices[videos.indexOf(bound[0])] : -1
    };
  });
  function assigned(index: number, platform: "facebook" | "instagram", position: string) {
    const matching = bindings.filter(({ spec }) =>
      (!spec?.publisher_platforms?.length || spec.publisher_platforms.includes(platform)) &&
      spec?.[`${platform}_positions`]?.includes(position));
    return matching.length > 0 && matching.every((binding) => binding.index === index);
  }
  const defaults = bindings.filter(({ spec }) => !spec?.publisher_platforms?.length &&
    !spec?.facebook_positions?.length && !spec?.instagram_positions?.length);
  if (new Set(expected).size !== 3 || expected.some((id) => !id) || videos.length !== 3 ||
      ids.some((id) => !/^\d+$/.test(id)) || new Set(ids).size !== 3 ||
      ![0, 1, 2].every((index) => indices.includes(index)) ||
      !assigned(0, "facebook", "story") || !assigned(0, "facebook", "facebook_reels") ||
      !assigned(0, "instagram", "story") || !assigned(0, "instagram", "reels") ||
      !assigned(1, "facebook", "feed") || !assigned(1, "instagram", "stream") ||
      defaults.length !== 1 || defaults[0].index !== 2) {
    // Keep diagnostics free of video IDs, thumbnail URLs, copy and account details.
    console.warn("batch-crop-bindings", JSON.stringify({
      videos: videos.map((v) => [expected.indexOf(v.video_id), typeof v.video_id,
        v.adlabels?.map((l) => labels.indexOf(l.name ?? "")), !!v.thumbnail_url,
        thumbnails.indexOf(thumbnailKey(v.thumbnail_url))]),
      rules: bindings.map(({ index, priority, fallback, spec }) =>
        [index, priority, fallback, spec?.publisher_platforms, spec?.facebook_positions, spec?.instagram_positions])
    }));
    throw new Error("Meta hat die Zuordnung der Videos für 9:16, 4:5 und 1:1 nicht bestätigt. Anzeige angehalten.");
  }
  return ids;
}

// Read the actual creative before creating its ad. A missing reply or an
// unconfirmed automatic fit must never silently enable a fallback creative.
export function verifyOriginalMedia(
  creative: OriginalMediaReadback, id: string, group: BatchAdGroup,
  uploaded: Record<string, BatchUploadedMedia>, crop?: Asset["image_crops"], previewIds?: string[]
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
  const expected = group.videoCrops ? verifyVideoCrops(creative, uploaded[ids[0]], previewIds) :
    ids.map((key) => image ? uploaded[key]?.imageHash : uploaded[key]?.videoId);
  const actual = new Set(assets.map((asset) => image ? asset.hash : String(asset.video_id ?? "")));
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
