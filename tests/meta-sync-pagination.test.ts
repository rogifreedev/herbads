import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/service-role", () => ({ createSupabaseServiceRoleClient: vi.fn() }));
vi.mock("@/lib/cache-tags", () => ({ META_DATA_CACHE_TAGS: [], revalidateCacheTags: vi.fn() }));
vi.mock("@/lib/meta/daily-sync", () => ({ normalizeMetaAccountStatus: vi.fn() }));

import { buildMissingMetaAdUpsertRows, fetchAllRows, findMissingInsightAdIds } from "@/lib/meta/sync";

type Row = { id: string };

function rows(count: number, offset = 0): Row[] {
  return Array.from({ length: count }, (_, index) => ({ id: `row-${offset + index}` }));
}

function pagedQuery(pages: Array<{ data: Row[] | null; error: { message: string } | null }>) {
  const calls: Array<{ order: string; from: number; to: number }> = [];
  let pageIndex = 0;
  const buildQuery = vi.fn(() => ({
    order(column: string) {
      return {
        range(from: number, to: number) {
          calls.push({ order: column, from, to });
          const page = pages[pageIndex] ?? { data: [], error: null };
          pageIndex += 1;
          return Promise.resolve(page);
        }
      };
    }
  }));
  return { buildQuery, calls };
}

describe("fetchAllRows", () => {
  it("fetches all pages beyond the 1,000-row PostgREST cap", async () => {
    const { buildQuery, calls } = pagedQuery([
      { data: rows(1000), error: null },
      { data: rows(536, 1000), error: null }
    ]);

    const result = await fetchAllRows<Row>(buildQuery);

    expect(result).toHaveLength(1536);
    expect(result[1535]).toEqual({ id: "row-1535" });
    expect(buildQuery).toHaveBeenCalledTimes(2);
    expect(calls).toEqual([
      { order: "id", from: 0, to: 999 },
      { order: "id", from: 1000, to: 1999 }
    ]);
  });

  it("stops after a single partial page", async () => {
    const { buildQuery, calls } = pagedQuery([{ data: rows(17), error: null }]);

    const result = await fetchAllRows<Row>(buildQuery);

    expect(result).toHaveLength(17);
    expect(calls).toHaveLength(1);
  });

  it("handles an exact multiple of the page size", async () => {
    const { buildQuery, calls } = pagedQuery([
      { data: rows(1000), error: null },
      { data: [], error: null }
    ]);

    const result = await fetchAllRows<Row>(buildQuery);

    expect(result).toHaveLength(1000);
    expect(calls).toHaveLength(2);
  });

  it("treats null data as an empty page", async () => {
    const { buildQuery } = pagedQuery([{ data: null, error: null }]);
    await expect(fetchAllRows<Row>(buildQuery)).resolves.toEqual([]);
  });

  it("throws on a Supabase error", async () => {
    const { buildQuery } = pagedQuery([
      { data: rows(1000), error: null },
      { data: null, error: { message: "permission denied" } }
    ]);

    await expect(fetchAllRows<Row>(buildQuery)).rejects.toThrow("permission denied");
  });
});

describe("findMissingInsightAdIds", () => {
  it("returns unique ad IDs that are not stored, ignoring empty values", () => {
    const adIdMap = new Map<string, unknown>([["stored-1", {}], ["stored-2", {}]]);
    const insights = [
      { ad_id: "stored-1" },
      { ad_id: "missing-1" },
      { ad_id: "missing-1" },
      { ad_id: "" },
      { ad_id: undefined },
      {},
      { ad_id: "stored-2" },
      { ad_id: "missing-2" }
    ];

    expect(findMissingInsightAdIds(insights, adIdMap)).toEqual(["missing-1", "missing-2"]);
  });

  it("returns an empty list when every insight ad is stored", () => {
    expect(findMissingInsightAdIds([{ ad_id: "a" }], new Map([["a", {}]]))).toEqual([]);
  });
});

describe("buildMissingMetaAdUpsertRows", () => {
  const campaignIdMap = new Map([["meta-campaign-1", "campaign-uuid-1"]]);
  const adSetIdMap = new Map([["meta-adset-1", "adset-uuid-1"]]);
  const creativeIdMap = new Map([["meta-creative-1", "creative-uuid-1"]]);

  it("maps fetched Meta ads and creates DELETED stubs for ads Meta no longer returns", () => {
    const result = buildMissingMetaAdUpsertRows({
      clientId: "client-1",
      adAccountId: "account-1",
      missingAdIds: ["ad-fetched", "ad-deleted", "ad-unknown-parents"],
      fetchedAds: [
        {
          id: "ad-fetched",
          name: "Archived Ad",
          campaign_id: "meta-campaign-1",
          adset_id: "meta-adset-1",
          creative: { id: "meta-creative-1" },
          status: "ARCHIVED",
          effective_status: "ARCHIVED"
        }
      ],
      insights: [
        { ad_id: "ad-deleted", ad_name: "Deleted Ad", campaign_id: "meta-campaign-1", adset_id: "meta-adset-1" },
        { ad_id: "ad-deleted", ad_name: "Deleted Ad (dup)", campaign_id: "other", adset_id: "other" },
        { ad_id: "ad-unknown-parents", campaign_id: "meta-campaign-x", adset_id: "meta-adset-x" }
      ],
      campaignIdMap,
      adSetIdMap,
      creativeIdMap
    });

    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({
      client_id: "client-1",
      ad_account_id: "account-1",
      meta_ad_id: "ad-fetched",
      campaign_id: "campaign-uuid-1",
      adset_id: "adset-uuid-1",
      creative_id: "creative-uuid-1",
      meta_creative_id: "meta-creative-1",
      name: "Archived Ad",
      status: "ARCHIVED",
      effective_status: "ARCHIVED"
    });
    expect(result[1]).toEqual({
      client_id: "client-1",
      ad_account_id: "account-1",
      campaign_id: "campaign-uuid-1",
      adset_id: "adset-uuid-1",
      creative_id: null,
      meta_ad_id: "ad-deleted",
      meta_creative_id: null,
      name: "Deleted Ad",
      status: "DELETED",
      effective_status: "DELETED",
      raw: {
        id: "ad-deleted",
        name: "Deleted Ad",
        campaign_id: "meta-campaign-1",
        adset_id: "meta-adset-1",
        recovered_from_insights: true
      }
    });
    expect(result[2]).toMatchObject({
      meta_ad_id: "ad-unknown-parents",
      campaign_id: null,
      adset_id: null,
      name: null,
      status: "DELETED"
    });
  });

  it("ignores fetched ads that were not requested and nulls unknown creative IDs", () => {
    const result = buildMissingMetaAdUpsertRows({
      clientId: "client-1",
      adAccountId: "account-1",
      missingAdIds: ["ad-1"],
      fetchedAds: [
        { id: "ad-1", creative: { id: "meta-creative-unknown" } },
        { id: "ad-not-requested" }
      ],
      insights: [],
      campaignIdMap,
      adSetIdMap,
      creativeIdMap
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      meta_ad_id: "ad-1",
      campaign_id: null,
      adset_id: null,
      creative_id: null,
      meta_creative_id: "meta-creative-unknown"
    });
  });
});
