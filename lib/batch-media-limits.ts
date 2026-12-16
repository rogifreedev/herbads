export const MAX_SOURCE_IMAGE_BYTES = 200_000_000;
export const MAX_META_IMAGE_BYTES = 28_000_000;
export const MAX_IMAGE_PIXELS = 100_000_000;
export const MAX_IMAGE_EDGE = 4096;
export const MAX_VIDEO_BYTES = 4 * 1024 ** 3;
export const MAX_TRANSFER_BYTES = 32 * 1024 * 1024;

export function exceedsOriginalImageLimit(file: { kind: string; size: number; width: number | null; height: number | null }) {
  return file.kind === "image" && (file.size > MAX_META_IMAGE_BYTES ||
    (file.width ?? 0) * (file.height ?? 0) > MAX_IMAGE_PIXELS);
}
