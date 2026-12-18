import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import ffmpeg from "ffmpeg-static";
import sharp from "sharp";
import { legacyPreviewIds } from "@/lib/batch-video-previews";
import { describe, expect, it, vi } from "vitest";
import { videoCropRect, withCroppedVideo } from "@/lib/batch-video-crop";
import { planVideoCrops } from "@/lib/batch-placements";
import { buildCreativePayload, expandBatchDescriptionVariants, groupBatchMedia } from "@/lib/batch-launch-plan";
import { verifyOriginalMedia, type OriginalMediaReadback } from "@/lib/batch-original-media";
import { copy, feed, story } from "./batch-launch-fixtures";

const download = vi.hoisted(() => vi.fn());
vi.mock("@/lib/batch-launch-drive", () => ({ downloadCropSource: download }));
const video = { ...story, kind: "video" as const, mimeType: "video/mp4", name: "Clip.mp4" };
const [single] = groupBatchMedia([video]);
const [group] = planVideoCrops([single], [video]);
const asset = (videoId: string) => ({ videoId, thumbnailUrl: `https://example.com/${videoId}.jpg`, ready: true });
const uploaded = { story: { ...asset("1"), videoCrops: { portrait: asset("2"), square: asset("3") } } };

describe("single vertical batch videos", () => {
  it("plans two independent crops per motif, respecting opt-outs, images and supplied pairs", () => {
    expect(group.videoCrops).toEqual({ portrait: 50, square: 50 });
    expect(planVideoCrops([{ ...single, videoCrops: null }], [video])[0].videoCrops).toBeNull();
    expect(planVideoCrops([group], [story])[0].videoCrops).toBeUndefined();
    expect(planVideoCrops([{ ...group, feedFileId: "feed" }], [video, { ...feed, kind: "video" }])[0].videoCrops).toBeUndefined();
    expect(() => planVideoCrops([{ ...single, videoCrops: { portrait: 101, square: 30 } }], [video])).toThrow();
    const ads = expandBatchDescriptionVariants([group], { ...copy, descriptions: ["A", "B"] });
    expect(ads.map((ad) => ad.videoCrops)).toEqual([group.videoCrops, group.videoCrops]);
    expect(videoCropRect(video, "portrait", 50)).toEqual({ w: 1080, h: 1350, x: 0, y: 285 });
    expect(videoCropRect(video, "square", 50)).toEqual({ w: 1080, h: 1080, x: 0, y: 420 });
  });

  it("requires three distinct IDs in their intended placements, with automatic cropping off", () => {
    const creative = { id: "200", ...buildCreativePayload(group, [video], uploaded, copy) } as OriginalMediaReadback;
    expect(creative.degrees_of_freedom_spec?.creative_features_spec?.video_auto_crop?.enroll_status).toBe("OPT_OUT");
    expect(creative.degrees_of_freedom_spec?.creative_features_spec?.pac_relaxation?.enroll_status).toBe("OPT_OUT");
    const spec = creative.asset_feed_spec!;
    expect(spec.videos?.map((v) => [v.video_id, v.adlabels?.[0].name])).toEqual([
      ["1", "batch_story"], ["2", "batch_feed"], ["3", "batch_square"]
    ]);
    expect(() => verifyOriginalMedia(creative, "200", group, uploaded)).not.toThrow();
    spec.videos![1].video_id = "3";
    spec.videos![2].video_id = "2";
    expect(() => verifyOriginalMedia(creative, "200", group, uploaded)).toThrow(/Zuordnung/);
    expect(() => buildCreativePayload(group, [video], { story: asset("1") }, copy)).toThrow(/Videozuschnitte/);
  });

  it("requires three unique matching Meta thumbnails and labels when all IDs are reissued", () => {
    const saved = structuredClone(uploaded);
    [saved.story, saved.story.videoCrops.portrait, saved.story.videoCrops.square].forEach((item, i) => {
      item.thumbnailUrl = `https://scontent-1.xx.fbcdn.net/v/t15/clip_${i}.jpg?old`;
    });
    const creative = { id: "200", ...buildCreativePayload(group, [video], saved, copy) } as OriginalMediaReadback;
    const videos = creative.asset_feed_spec!.videos!;
    videos.forEach((v, i) => {
      v.video_id = String(101 + i);
      v.thumbnail_url = `https://scontent-2.xx.fbcdn.net/v/t15/clip_${i}.jpg?new`;
    });
    expect(() => verifyOriginalMedia(creative, "200", group, saved)).not.toThrow();
    videos[0].video_id = "1";
    expect(() => verifyOriginalMedia(creative, "200", group, saved)).toThrow(/Zuordnung/);
    videos[0].video_id = "101";
    videos[0].thumbnail_url = videos[2].thumbnail_url;
    expect(() => verifyOriginalMedia(creative, "200", group, saved)).toThrow(/Zuordnung/);
    videos[0].thumbnail_url = "https://fakefbcdn.net/v/t15/clip_0.jpg";
    expect(() => verifyOriginalMedia(creative, "200", group, saved)).toThrow(/Zuordnung/);
  });
  it("binds labels to the actual uploaded IDs independently of Meta copy IDs or array order", () => {
    const saved = { story: { ...uploaded.story, uploadBoundLabels: true } };
    const creative = { id: "200", ...buildCreativePayload(group, [video], saved, copy) } as OriginalMediaReadback;
    const videos = creative.asset_feed_spec!.videos!;
    expect(videos.map((v) => v.adlabels![0].name)).toEqual(["batch_story_1", "batch_feed_2", "batch_square_3"]);
    videos.reverse().forEach((v, i) => { v.video_id = String(201 + i); });
    expect(() => verifyOriginalMedia(creative, "200", group, saved)).not.toThrow();
    videos[1].adlabels![0].name = "batch_feed_999";
    expect(() => verifyOriginalMedia(creative, "200", group, saved)).toThrow(/Zuordnung/);
  });
  it("checks legacy preview pixels and ratios without following unknown thumbnail hosts", async () => {
    const saved = structuredClone(uploaded);
    const inputs = [saved.story, saved.story.videoCrops.portrait, saved.story.videoCrops.square];
    inputs.forEach((v, i) => { v.thumbnailUrl = `https://a.fbcdn.net/${i}.jpg`; });
    const creative = { id: "200", ...buildCreativePayload(group, [video], saved, copy) } as OriginalMediaReadback;
    const videos = creative.asset_feed_spec!.videos!;
    videos.forEach((v, i) => {
      v.video_id = String(201 + i);
      v.thumbnail_url = `https://b.fbcdn.net/copy/${i}.jpg`;
    });
    const get = vi.fn(async (url: URL) => {
      const width = [90, 128, 160][Number(url.pathname.slice(-5, -4))];
      const bytes = await sharp({ create: { width, height: 160, channels: 3, background: "blue" } }).jpeg().toBuffer();
      return new Response(new Uint8Array(bytes));
    });
    vi.stubGlobal("fetch", get);
    try {
      const ids = await legacyPreviewIds(creative, saved.story);
      expect(ids).toEqual(["201", "202", "203"]);
      expect(() => verifyOriginalMedia(creative, "200", group, saved, undefined, ids)).not.toThrow();
      videos[1].thumbnail_url = videos[0].thumbnail_url;
      expect(await legacyPreviewIds(creative, saved.story)).toBeUndefined();
      videos[0].thumbnail_url = "https://fakefbcdn.net/0.jpg";
      expect(await legacyPreviewIds(creative, saved.story)).toBeUndefined();
      expect(get.mock.calls.some(([url]) => url.hostname === "fakefbcdn.net")).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });
  it("verifies split platform rules by ID and rejects a conflicting feed rule", () => {
    const creative = { id: "200", ...buildCreativePayload(group, [video], uploaded, copy) } as OriginalMediaReadback;
    const spec = creative.asset_feed_spec!;
    const rules = spec.asset_customization_rules!;
    spec.videos!.forEach((v, index) => {
      v.adlabels = [{ id: String(index + 1) }];
      rules[index].video_label = { id: String(index + 1) };
    });
    rules[1].customization_spec = { publisher_platforms: ["facebook"], facebook_positions: ["feed"] };
    rules.push({ video_label: { id: "2" }, customization_spec: { publisher_platforms: ["instagram"], instagram_positions: ["stream"] } });
    expect(() => verifyOriginalMedia(creative, "200", group, uploaded)).not.toThrow();
    rules.push({ video_label: { id: "1" }, customization_spec: { facebook_positions: ["feed"] } });
    expect(() => verifyOriginalMedia(creative, "200", group, uploaded)).toThrow(/Zuordnung/);
  });

  it.each(["portrait", "square"] as const)("encodes a real %s MP4 with the correct pixels and optional audio", async (format) => {
    const portrait = format === "portrait";
    const input = execFileSync(ffmpeg!, [
      "-v", "error", "-f", "lavfi", "-i", "color=black:s=1080x1920:r=5,drawbox=y=0:h=960:color=white:t=fill",
      ...(portrait ? ["-f", "lavfi", "-i", "sine=frequency=440"] : []),
      "-t", "0.6", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"
    ]);
    download.mockImplementationOnce((_: unknown, path: string) => writeFile(path, input));
    await withCroppedVideo(video, format, portrait ? 0 : 100, "client", async (blob, name) => {
      expect(name).toBe(portrait ? "Clip_4x5.mp4" : "Clip_1x1.mp4");
      const form = new FormData();
      form.set("source", blob, name);
      const parsed = await new Response(form).formData();
      const bytes = Buffer.from(await (parsed.get("source") as File).arrayBuffer());
      const pixels = execFileSync(ffmpeg!, [
        "-v", "error", "-i", "pipe:0", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"
      ], { input: bytes, maxBuffer: 2_000_000 });
      expect(pixels.length).toBe(1080 * (portrait ? 1350 : 1080));
      const edge = (portrait ? 960 : 120) * 1080;
      expect(pixels[edge - 1080]).toBeGreaterThan(240);
      expect(pixels[edge + 1080]).toBeLessThan(15);
      if (portrait) expect(execFileSync(ffmpeg!, ["-v", "error", "-i", "pipe:0", "-map", "0:a", "-f", "s16le", "pipe:1"],
        { input: bytes }).length).toBeGreaterThan(40000);
    });
  }, 20_000);
});
