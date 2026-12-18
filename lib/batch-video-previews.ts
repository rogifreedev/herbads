import "server-only";
import sharp from "sharp";
import type { BatchUploadedMedia } from "@/lib/batch-launch-types";
import { cropLabels, type OriginalMediaReadback } from "@/lib/batch-original-media";

// Only needed for already-created creatives with generic labels. Meta may
// rehost the same preview under a new URL when it copies the underlying video.
async function preview(raw?: string) {
  if (!raw) throw new Error("missing");
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !url.hostname.endsWith(".fbcdn.net")) throw new Error("host");
  const response = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!response.ok || !response.body) throw new Error("unavailable");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 4_000_000) throw new Error("size");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const image = sharp(Buffer.concat(chunks), { limitInputPixels: 16_000_000 });
  const { width, height } = await image.metadata();
  const pixels = await image.resize(48, 48, { fit: "fill" }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  return { ratio: width / height, pixels };
}

export async function legacyPreviewIds(creative: OriginalMediaReadback, original: BatchUploadedMedia) {
  const assets = creative.asset_feed_spec?.videos ?? [];
  const uploads = [original, original.videoCrops?.portrait, original.videoCrops?.square];
  if (original.uploadBoundLabels || assets.length !== 3 ||
      assets.some((v) => uploads.some((item) => item?.videoId === String(v.video_id)))) return;
  const roles = cropLabels(original);
  const matched = roles.map((name) => assets.find((v) => v.adlabels?.length === 1 && v.adlabels[0].name === name));
  if (matched.some((v) => !v?.video_id)) return;
  const checks = await Promise.all(matched.map(async (asset, i) => {
    try {
      const [input, output] = await Promise.all([preview(uploads[i]?.thumbnailUrl), preview(asset?.thumbnail_url)]);
      const ratio = [9 / 16, 4 / 5, 1][i];
      if (Math.abs(input.ratio - ratio) > 0.045 || Math.abs(output.ratio - input.ratio) > 0.015) return "ratio";
      const error = input.pixels.reduce((sum, v, j) => sum + Math.abs(v - output.pixels[j]), 0);
      return error <= input.pixels.length * 3 ? "verified" : "content";
    } catch (error) {
      return error instanceof Error && ["host", "missing", "size", "unavailable"].includes(error.message)
        ? error.message : "preview";
    }
  }));
  if (checks.every((result) => result === "verified")) return matched.map((v) => String(v?.video_id));
  console.warn("batch-crop-preview", checks.join(","));
}
