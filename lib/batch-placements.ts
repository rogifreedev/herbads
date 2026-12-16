import type { BatchAdGroup, BatchMediaFile } from "@/lib/batch-launch-types";

// Only offer positions supported by the batch website / lead flow. Meta validates
// further restrictions for the particular objective, account and creative.
export const batchPositions = {
  facebook: ["feed", "story", "facebook_reels", "marketplace", "search", "profile_feed", "notification", "right_hand_column"],
  instagram: ["stream", "story", "reels", "explore_home", "ig_search", "profile_feed", "profile_reels"],
  threads: ["threads_stream"],
  audience_network: ["classic"]
} as const;

type Platform = keyof typeof batchPositions;
export type BatchPosition = {
  [P in Platform]: `${P}.${(typeof batchPositions)[P][number]}`
}[Platform];
export type BatchPlacements =
  | { mode: "advantage" }
  | { mode: "reference" }
  | { mode: "manual"; positions: BatchPosition[] };

export const defaultPlacements = { mode: "advantage" } as const;

// The story slot identifies the source aspect ratio, not a targeting restriction.
export function isSingleVerticalVideo(group: BatchAdGroup, file?: BatchMediaFile) {
  return !group.feedFileId && !!group.storyFileId && file?.id === group.storyFileId &&
    file.kind === "video" && file.placement === "story";
}

export const videoCropFormats = ["portrait", "square"] as const;
export const maxCropSourceBytes = 256 * 1024 * 1024;

// Resolve defaults only when planning a new upload. Queued jobs keep their saved plan.
export function planVideoCrops(groups: BatchAdGroup[], files: BatchMediaFile[]): BatchAdGroup[] {
  const byId = new Map(files.map((file) => [file.id, file]));
  return groups.map((group) => {
    const file = byId.get(group.storyFileId ?? "");
    if (!isSingleVerticalVideo(group, file)) return { ...group, videoCrops: undefined };
    if (group.videoCrops === null) return group;
    const crops = group.videoCrops ?? { portrait: 50, square: 50 };
    if (videoCropFormats.some((key) => !Number.isInteger(crops[key]) || crops[key] < 0 || crops[key] > 100))
      throw new Error("Ungültige Position für den Videozuschnitt.");
    return { ...group, videoCrops: { portrait: crops.portrait, square: crops.square } };
  });
}

export function allowsFacebookFeed(targeting: unknown) {
  const fields = targeting as Record<string, unknown> | undefined;
  const includes = (key: string, value: string) => {
    const list = fields?.[key];
    return !Array.isArray(list) || !list.length || list.includes(value);
  };
  return includes("publisher_platforms", "facebook") && includes("facebook_positions", "feed");
}

export const manualDefaults: BatchPosition[] = [
  "facebook.feed", "facebook.story", "facebook.facebook_reels", "instagram.stream", "instagram.story", "instagram.reels"
];
const allowed = new Set(Object.entries(batchPositions).flatMap(([platform, positions]) =>
  positions.map((position) => `${platform}.${position}`)
));

export function placementIssue(value: BatchPlacements = defaultPlacements) {
  if (value?.mode === "advantage" || value?.mode === "reference") return;
  if (value?.mode !== "manual" || !Array.isArray(value.positions) || value.positions.length > allowed.size ||
      value.positions.some((id) => !allowed.has(id)) || new Set(value.positions).size !== value.positions.length)
    return "invalidPlacements";
  const ids = value.positions;
  if (!ids.some((id) => id.startsWith("facebook."))) return "facebookRequired";
  if (ids.includes("threads.threads_stream") && !ids.includes("instagram.stream")) return "threadsRequiresFeed";
  if (!ids.includes("facebook.feed") && (
    ids.some((id) => ["facebook.marketplace", "facebook.search", "facebook.profile_feed", "facebook.notification"].includes(id)) ||
    (ids.includes("facebook.story") && !ids.includes("instagram.story"))
  )) return "facebookFeedRequired";
}

// Operate only on a clone of the reference. Keep brand safety, publisher block
// lists, OS/model restrictions and Advantage+ Audience independent of placements.
export function applyBatchPlacements(targeting: Record<string, unknown>, value: BatchPlacements = defaultPlacements) {
  // Only strip placement fields. A suffix match would also remove work_positions (job titles).
  const fields = [
    "publisher_platforms", "device_platforms", "facebook_positions", "instagram_positions",
    "audience_network_positions", "threads_positions", "messenger_positions", "whatsapp_positions"
  ];
  for (const key of fields) {
    delete targeting[`effective_${key}`];
    if (value.mode !== "reference") delete targeting[key];
  }
  // Omitting the platform/position lists lets Meta include all eligible placements.
  if (value.mode !== "manual") return;
  const publishers: string[] = [];
  for (const [platform, positions] of Object.entries(batchPositions)) {
    const selected = positions.filter((position) => value.positions.includes(`${platform}.${position}` as BatchPosition));
    if (!selected.length) continue;
    publishers.push(platform);
    targeting[`${platform}_positions`] = selected;
  }
  targeting.publisher_platforms = publishers;
}
