import { describe, expect, it, vi } from "vitest";
import { batchVariantName, originalBatchGroups, restoreBatchVariantGroups } from "@/lib/batch-variants";
import { expandBatchDescriptionVariants } from "@/lib/batch-launch-plan";
import { feed, story, launchInput } from "./batch-launch-fixtures";
import type { BatchLaunchVersion } from "@/lib/batch-launch-types";
import type { BatchOverviewItem } from "@/lib/batches";
import { filterBatchCheckRows, indexBatchCheckRows } from "@/lib/batch-check-list";
vi.mock("@/lib/supabase/service-role", () => ({ createSupabaseServiceRoleClient: vi.fn() }));
import { attachBatchVersions } from "@/lib/batch-versions";

describe("batch variant media", () => {
  const groups = [{ id: "pair", name: "Motif", feedFileId: feed.id, storyFileId: story.id, primaryText: "Specific body", matchMethod: "visual" as const }];
  it("collapses five description ads back into one editable pair and expands exactly once", () => {
    const copy = { ...launchInput.copy, descriptions: ["One", "Two", "Three", "Four", "Five"] };
    const expanded = expandBatchDescriptionVariants([{ ...groups[0], squareCropPosition: 27 }], copy);
    expect(expanded).toHaveLength(5);
    expect(expanded.every((group) => group.squareCropPosition === 27)).toBe(true);
    const original = originalBatchGroups(expanded, true);
    expect(original[0].squareCropPosition).toBe(27);
    expect(original).toHaveLength(1);
    expect(original[0]).toMatchObject({ name: "Motif", primaryText: "Specific body", feedFileId: feed.id, storyFileId: story.id });
    expect(original[0]).not.toHaveProperty("description");
    expect(expandBatchDescriptionVariants(original, copy)).toHaveLength(5);
  });
  it("restores pair IDs, never silently matches changed media, and drops removed pairs", () => {
    expect(restoreBatchVariantGroups(groups, [feed, story])).toEqual(groups);
    expect(restoreBatchVariantGroups(groups, [feed])).toEqual([{ ...groups[0], storyFileId: null }]);
    expect(restoreBatchVariantGroups(groups, [])).toEqual([]);
  });
  it("preserves user names and bounds version names", () => {
    expect(originalBatchGroups([{ ...groups[0], name: "Motif - D1" }], false)[0].name).toBe("Motif - D1");
    expect(batchVariantName("183 - Bundle Offer", 2, "Neue Landingpage")).toBe("183 - Bundle Offer - V2 - Neue Landingpage");
    expect(batchVariantName("a".repeat(250), 123, "x".repeat(80))).toHaveLength(200);
  });
});

describe("batch version list", () => {
  const item: BatchOverviewItem = { id: "folder", name: "183 - Bundle Offer", path: "183 - Bundle Offer", depth: 1,
    sourceFolderId: "root", sourceFolderLabel: "Adyro", webViewLink: null, modifiedTime: null, checkedAt: null, status: "missing", match: null };
  const version = (id: string, status: "live" | "found", createdAt: string): BatchLaunchVersion => ({
    id, folderId: "folder", accountId: "account", accountName: "Adyro EU", metaAccountId: "act_111", campaignId: "789",
    campaignName: "Sales", name: id, variantNumber: 2, variantLabel: "Neue Landingpage", sourceJobId: "source", uploadStatus: "completed",
    createdAt, error: null, metaAdsetId: "123", adsetId: id, configuredStatus: status === "live" ? "ACTIVE" : "PAUSED",
    effectiveStatus: status === "live" ? "ACTIVE" : "PAUSED", metaStatus: status, startTime: null,
    step: "done", fileCount: 2, filesDone: 2, adCount: 5, adsDone: 5
  });
  it("retains an older live version when the newest version is paused", () => {
    const versions = [version("new", "found", "2026-11-23"), version("old", "live", "2026-11-20")];
    const [result] = attachBatchVersions([item], versions);
    expect(result.status).toBe("live");
    expect(result.match?.id).toBe("old");
    expect(result.versions).toHaveLength(2);
    expect(item.status).toBe("missing");
  });
  it("groups by folder identity and does not replace a live external match", () => {
    const original = { ...item, status: "live" as const, match: { id: "external", name: "External", type: "adset" as const, status: "ACTIVE", effectiveStatus: "ACTIVE", href: null } };
    const [result, unrelated] = attachBatchVersions([original, { ...item, id: "other" }], [version("new", "found", "2026-11-23")]);
    expect(result.match?.id).toBe("external");
    expect(unrelated.versions).toEqual([]);
  });
  it("finds versions by label, account and campaign without renumbering the batch", () => {
    const rows = attachBatchVersions([item], [version("new", "found", "2026-11-23")]);
    const index = indexBatchCheckRows(rows);
    expect(filterBatchCheckRows(index, "Landingpage Adyro Sales")[0].number).toBe(1);
  });
});
