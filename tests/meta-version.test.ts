import { describe, expect, it } from "vitest";
import { META_API_VERSION, metaGraphUrl } from "@/lib/meta/version";

describe("Meta Graph API URL policy", () => {
  it("uses v27 for root queries, standard endpoints and video uploads", () => {
    expect(META_API_VERSION).toBe("v27.0");
    expect(metaGraphUrl("?ids=1,2").href).toBe("https://graph.facebook.com/v27.0/?ids=1,2");
    expect(metaGraphUrl("/act_1/ads").pathname).toBe("/v27.0/act_1/ads");
    expect(metaGraphUrl("act_1/advideos", true).href).toBe("https://graph-video.facebook.com/v27.0/act_1/advideos");
  });

  it("replaces a stale paging version once and retains encoded cursors", () => {
    const url = metaGraphUrl("https://graph.facebook.com/v20.0/act_123/ads?after=a%2Bb%3D");
    expect(url.href).toBe("https://graph.facebook.com/v27.0/act_123/ads?after=a%2Bb%3D");
    expect(metaGraphUrl(url.href).href).toBe(url.href);
    expect(metaGraphUrl("v25.0?ids=1").pathname).toBe("/v27.0/");
  });

  it.each(["https://example.org/v27.0/ads", "http://graph.facebook.com/", "//untrusted.example",
    "https://user:pass@graph.facebook.com/", "blob:https://graph.facebook.com/test"])(
    "rejects a paging link outside the Graph endpoint (%s)", (url) => {
      expect(() => metaGraphUrl(url)).toThrow(/Meta-Graph-URL/);
    }
  );
});
