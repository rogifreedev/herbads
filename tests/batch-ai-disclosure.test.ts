import { describe, expect, it } from "vitest";
import { aiDisclosureCreativeFields, hasAiDisclosure, validateAiDisclosure, type MetaAiDisclosureCreative } from "@/lib/batch-ai-disclosure";
import { buildCreativePayload, expandBatchDescriptionVariants } from "@/lib/batch-launch-plan";
import { copy, feed, story, launchInput, metaAiDisclosureReadback } from "./batch-launch-fixtures";

const disclosure = metaAiDisclosureReadback.generative_asset_spec;

describe("batch AI media disclosure", () => {
  it("sends the object schema accepted by Meta, never the rejected string shorthand", () => {
    const fields = aiDisclosureCreativeFields(true);
    expect(fields).toEqual(metaAiDisclosureReadback);
    expect(typeof fields.generative_asset_spec?.transparency_metadata.self_disclosure).toBe("object");
  });
  it.each([undefined, false])("leaves Meta's automatic labels untouched when not selected (%s)", (value) => {
    expect(aiDisclosureCreativeFields(value)).toEqual({});
    expect(buildCreativePayload(launchInput.groups[0], [feed], { feed: { imageHash: "hash" } }, copy,
      undefined, undefined, value)).not.toHaveProperty("generative_asset_spec");
  });

  it.each([null, "true", "false", 1, {}, []])("rejects malformed disclosure values: %j", (value) => {
    expect(() => validateAiDisclosure(value)).toThrow(/KI-Medienkennzeichnung/);
  });

  for (const kind of ["image", "video"] as const) {
    it.each([false, true])(`labels ${kind} creatives with or without a placement pair (%s)`, (paired) => {
      const group = { ...launchInput.groups[0], storyFileId: paired ? "story" : null };
      const result = buildCreativePayload(group, [{ ...feed, kind }, { ...story, kind }], {
        feed: { imageHash: "hash", videoId: "123", thumbnailUrl: "https://example.com/feed.jpg" },
        story: { imageHash: "other", videoId: "456", thumbnailUrl: "https://example.com/story.jpg" }
      }, copy, undefined, undefined, true);
      expect(result.generative_asset_spec).toEqual(disclosure);
      expect(result).not.toHaveProperty("authorization_category");
    });
  }

  it("keeps disclosure on every description variant, alongside Collection", () => {
    const groups = [{ ...launchInput.groups[0], storyFileId: "story" }];
    const multipleCopy = { ...copy, descriptions: ["One", "Two", "Three", "Four", "Five"] };
    const variants = expandBatchDescriptionVariants(groups, multipleCopy);
    expect(variants).toHaveLength(5);
    for (const group of variants) {
      const result = buildCreativePayload(group, [feed, story], {
        feed: { imageHash: "hash" }, story: { imageHash: "other" }
      }, multipleCopy, undefined, { catalogId: "123", productSetId: "456" }, true);
      expect(result.generative_asset_spec).toEqual(disclosure);
      expect(result.format_transformation_spec).toContainEqual({ format: "SA_COLLECTION", data_source: ["CATALOG"] });
    }
  });

  it("requires explicit opt-in in the saved creative", () => {
    expect(hasAiDisclosure({ generative_asset_spec: disclosure })).toBe(true);
    expect(hasAiDisclosure({})).toBe(false);
    expect(hasAiDisclosure({ generative_asset_spec: {} })).toBe(false);
    expect(hasAiDisclosure({ generative_asset_spec: { transparency_metadata: { self_disclosure: { enroll_status: "OPT_OUT" } } } })).toBe(false);
  });
  it.each([undefined, null, "OPT_IN", "OPT_OUT", true, [], {}, { enroll_status: "UNKNOWN" }])(
    "does not confirm malformed or non-opt-in Meta readback: %j", (self_disclosure) => {
      expect(hasAiDisclosure({ generative_asset_spec: { transparency_metadata: { self_disclosure } } } as MetaAiDisclosureCreative)).toBe(false);
    }
  );
});
