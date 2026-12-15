import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncMetaCommentsForClient } from "@/lib/meta-comments";
import { transcribeCreativeVideo } from "@/lib/video-transcripts";

vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({
  createSupabaseServiceRoleClient: () => ({
    from(table: string) {
      const data = table === "meta_ads"
        ? [{ id: "ad", creative_id: "creative", creatives: { raw: { effective_object_story_id: "123_456" } } }]
        : [];
      return {
        data,
        select() { return this; },
        eq() { return this; },
        not() { return this; },
        range() { return this; },
        order() { return this; },
        limit() { return this; },
        in() { return this; },
        upsert() { return this; },
        maybeSingle() {
          if (table === "creatives") return { data: { video_id: "789", raw: { object_story_spec: { page_id: "123" } } } };
          if (table === "meta_ad_accounts") return { data: { meta_account_id: "act_111" } };
          throw new Error(`Unexpected table ${table}`);
        }
      };
    }
  })
}));

const request = vi.fn<typeof fetch>();
const page = { data: [], paging: { next: "https://graph.facebook.com/v20.0/123_456/comments?after=A%2BB&access_token=stale" } };

beforeEach(() => {
  vi.stubGlobal("fetch", request);
  vi.stubEnv("META_API_VERSION", "v20.0");
  vi.stubEnv("META_SYSTEM_USER_ACCESS_TOKEN", "system+token");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  request.mockReset();
});

describe("Meta media requests", () => {
  it.each([false, true])("versions comment batches and pagination (fallback %s)", async (fallback) => {
    request.mockResolvedValueOnce(Response.json({ access_token: "page+token" }));
    if (fallback) {
      request.mockResolvedValueOnce(Response.json({}, { status: 400 })).mockResolvedValueOnce(Response.json(page));
    } else {
      request.mockResolvedValueOnce(Response.json([{ code: 200, body: JSON.stringify(page) }]));
    }
    request.mockResolvedValueOnce(Response.json({ data: [{ id: "1", message: "Test" }] }));
    await expect(syncMetaCommentsForClient("client")).resolves.toMatchObject({ fetched: 1, failedStories: 0 });

    const urls = request.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls[0].pathname).toBe("/v27.0/123");
    expect(request.mock.calls[0][1]?.headers).toMatchObject({ Authorization: "Bearer system+token" });
    expect(urls[1].href).toBe("https://graph.facebook.com/v27.0/");
    const body = request.mock.calls[1][1]?.body as URLSearchParams;
    expect(body.get("access_token")).toBe("page+token");
    const [item] = JSON.parse(body.get("batch")!);
    expect(item.relative_url).toMatch(/^v27\.0\/123_456\/comments\?/);
    expect(item.relative_url).not.toContain("access_token");
    expect(urls.slice(2)).toHaveLength(fallback ? 2 : 1);
    for (const [index, url] of urls.slice(2).entries()) {
      expect(url.pathname).toBe("/v27.0/123_456/comments");
      expect(url.searchParams.has("access_token")).toBe(false);
      expect(request.mock.calls[index + 2][1]?.headers).toMatchObject({ Authorization: "Bearer page+token" });
    }
    expect(urls.at(-1)?.searchParams.get("after")).toBe("A+B");
  });

  it("uses the same version for all video resolution attempts including the Page token retry", async () => {
    request.mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(Response.json({ access_token: "page+token" }))
      .mockResolvedValueOnce(Response.json({}));
    await expect(transcribeCreativeVideo("client", "creative")).rejects.toThrow("Video-Quelle");
    const urls = request.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.map((url) => url.pathname)).toEqual([
      "/v27.0/789", "/v27.0/act_111/advideos", "/v27.0/123", "/v27.0/789"
    ]);
    expect(urls.every((url) => !url.searchParams.has("access_token"))).toBe(true);
    expect(request.mock.calls.map(([, options]) => new Headers(options?.headers).get("Authorization"))).toEqual([
      "Bearer system+token", "Bearer system+token", "Bearer system+token", "Bearer page+token"
    ]);
    expect(JSON.parse(urls[1].searchParams.get("filtering")!)).toEqual([{ field: "id", operator: "IN", value: ["789"] }]);
  });
});
