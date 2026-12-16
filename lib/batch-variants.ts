import type { BatchAdGroup, BatchMediaFile } from "@/lib/batch-launch-types";

export function originalBatchGroups(groups: BatchAdGroup[], expanded: boolean): BatchAdGroup[] {
  const seen = new Set<string>();
  return groups.flatMap((group) => {
    const key = JSON.stringify([group.feedFileId, group.storyFileId]);
    if (expanded && seen.has(key)) return [];
    seen.add(key);
    return [{
      id: group.id,
      name: expanded && group.description ? group.name.replace(/ - D\d+$/, "") : group.name,
      primaryText: group.primaryText,
      matchMethod: group.matchMethod,
      squareCropPosition: group.squareCropPosition,
      videoCrops: group.videoCrops,
      feedFileId: group.feedFileId,
      storyFileId: group.storyFileId
    }];
  });
}

export function restoreBatchVariantGroups(groups: BatchAdGroup[], files: BatchMediaFile[]) {
  const available = new Set(files.map((file) => file.id));
  return groups.map((group) => ({
    ...group,
    feedFileId: group.feedFileId && available.has(group.feedFileId) ? group.feedFileId : null,
    storyFileId: group.storyFileId && available.has(group.storyFileId) ? group.storyFileId : null
  })).filter((group) => group.feedFileId || group.storyFileId);
}

export function batchVariantName(base: string, version: number, label = "") {
  const suffix = ` - V${version}${label.trim() ? ` - ${label.trim()}` : ""}`;
  return `${base.slice(0, 200 - suffix.length).trimEnd()}${suffix}`;
}

export const isBatchUuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
