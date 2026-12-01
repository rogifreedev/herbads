import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

let fetcher: ReturnType<typeof vi.fn<(url: URL, options?: RequestInit) => Promise<Response>>>;
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("META_SYSTEM_USER_ACCESS_TOKEN", "test-token");
  fetcher = vi.fn(async (url: URL) => {
    const path = url.pathname;
    if (path.endsWith("/act_111")) return Response.json({ id: "act_111", business: { id: "10" } });
    if (path.endsWith("/act_222")) return Response.json({ id: "act_222", business: { id: "20" } });
    if (path.endsWith("/10/owned_product_catalogs")) return Response.json({ data: [{ id: "100", name: "Owned", product_count: 5 }] });
    if (path.endsWith("/10/client_product_catalogs")) return Response.json({ data: [{ id: "200", name: "Shared", product_count: 8 }] });
    if (path.endsWith("/100/product_sets")) return Response.json({ data: [{ id: "101", name: "Selected", product_count: 5 }, { id: "102", name: "Empty", product_count: 0 }] });
    return Response.json({ data: [] });
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("account-scoped catalog discovery", () => {
  it("loads owned and shared catalogs of the selected account's business with a short cache", async () => {
    const { getLiveBatchCatalogs } = await import("@/lib/meta/batch-catalogs");
    expect(await getLiveBatchCatalogs("act_111")).toEqual([
      { id: "100", name: "Owned", productCount: 5 }, { id: "200", name: "Shared", productCount: 8 }
    ]);
    await getLiveBatchCatalogs("act_111");
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(await getLiveBatchCatalogs("act_222")).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(8);
  });
  it("rejects a catalog absent from all authorized sources before loading its sets", async () => {
    const { getLiveBatchProductSets } = await import("@/lib/meta/batch-catalogs");
    await expect(getLiveBatchProductSets("act_111", "999")).rejects.toThrow(/nicht verfuegbar/);
    expect(fetcher.mock.calls.some(([url]) => url.pathname.includes("/999/"))).toBe(false);
  });
  it("validates membership and rejects empty sets without any Meta writes", async () => {
    const { validateLiveBatchProductExtension } = await import("@/lib/meta/batch-catalogs");
    await expect(validateLiveBatchProductExtension("act_111", { catalogId: "100", productSetId: "101" })).resolves.toBeUndefined();
    await expect(validateLiveBatchProductExtension("act_111", { catalogId: "100", productSetId: "102" })).rejects.toThrow(/keine Produkte/);
    await expect(validateLiveBatchProductExtension("act_111", { catalogId: "100", productSetId: "999" })).rejects.toThrow(/gehoert nicht/);
    expect(fetcher.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
  });
  it("makes no calls for disabled catalog products", async () => {
    const { validateLiveBatchProductExtension } = await import("@/lib/meta/batch-catalogs");
    await validateLiveBatchProductExtension("act_111");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not cache permission failures", async () => {
    const { getLiveBatchCatalogs } = await import("@/lib/meta/batch-catalogs");
    fetcher.mockResolvedValueOnce(Response.json({ error: { message: "Missing permission" } }, { status: 403 }));
    await expect(getLiveBatchCatalogs("act_111")).rejects.toThrow(/Missing permission/);
    expect(await getLiveBatchCatalogs("act_111")).toHaveLength(2);
  });
  it("checks fresh permissions and product membership even after picker caching", async () => {
    const { getLiveBatchProductSets, validateLiveBatchProductExtension } = await import("@/lib/meta/batch-catalogs");
    await getLiveBatchProductSets("act_111", "100");
    fetcher.mockImplementation(async (url: URL) => url.pathname.endsWith("/act_111")
      ? Response.json({ id: "act_111", business: { id: "10" } }) : Response.json({ data: [] }));
    await expect(validateLiveBatchProductExtension("act_111", { catalogId: "100", productSetId: "101" })).rejects.toThrow(/nicht verfuegbar/);
  });
  it("includes a directly assigned Shopify catalog outside the account owner's business and validates its sets", async () => {
    const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url: URL) => {
      if (url.pathname.endsWith("/me/assigned_product_catalogs")) return Response.json({ data: [
        { id: "300", name: "Shopify Product Catalog (i60npq-xu.myshopify.com)", product_count: 70 }
      ] });
      if (url.pathname.endsWith("/300/product_sets")) return Response.json({ data: [{ id: "301", name: "All Products", product_count: 70 }] });
      return original(url);
    });
    const { getLiveBatchCatalogDiscovery, validateLiveBatchProductExtension } = await import("@/lib/meta/batch-catalogs");
    const result = await getLiveBatchCatalogDiscovery("act_111");
    expect(result.catalogs).toContainEqual({ id: "300", name: "Shopify Product Catalog (i60npq-xu.myshopify.com)", productCount: 70 });
    expect(result.warnings).toBeUndefined();
    await expect(validateLiveBatchProductExtension("act_111", { catalogId: "300", productSetId: "301" })).resolves.toBeUndefined();
  });
  it("deduplicates assignments and follows pagination", async () => {
    const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url: URL) => {
      if (!url.pathname.endsWith("/me/assigned_product_catalogs")) return original(url);
      return url.searchParams.has("after")
        ? Response.json({ data: [{ id: "300", name: "Page two", product_count: 3 }] })
        : Response.json({ data: [{ id: "100", name: "Owned", product_count: 5 }], paging: { next: "next", cursors: { after: "cursor" } } });
    });
    const { getLiveBatchCatalogs } = await import("@/lib/meta/batch-catalogs");
    const result = await getLiveBatchCatalogs("act_111");
    expect(result.map((item) => item.id).sort()).toEqual(["100", "200", "300"]);
  });
  it("keeps directly assigned catalogs selectable when business lists are forbidden", async () => {
    fetcher.mockImplementation(async (url: URL) => {
      if (url.pathname.endsWith("/act_111")) return Response.json({ id: "act_111", business: { id: "10" } });
      if (url.pathname.endsWith("/me/assigned_product_catalogs")) return Response.json({ data: [{ id: "300", name: "Shared Shopify" }] });
      return Response.json({ error: { message: "Business access denied" } }, { status: 403 });
    });
    const { getLiveBatchCatalogDiscovery } = await import("@/lib/meta/batch-catalogs");
    expect(await getLiveBatchCatalogDiscovery("act_111")).toEqual({ catalogs: [{ id: "300", name: "Shared Shopify", productCount: null }],
      warnings: ["ownedCatalogsUnavailable", "sharedCatalogsUnavailable"] });
  });
  it("warns about missing direct assignments without discarding business-owned catalogs", async () => {
    const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url: URL) => url.pathname.endsWith("/me/assigned_product_catalogs")
      ? Response.json({ error: { message: "Assignment access denied" } }, { status: 403 }) : original(url));
    const { getLiveBatchCatalogDiscovery } = await import("@/lib/meta/batch-catalogs");
    expect(await getLiveBatchCatalogDiscovery("act_111")).toMatchObject({ warnings: ["assignedCatalogsUnavailable"],
      catalogs: [{ id: "100" }, { id: "200" }] });
  });
  it("does not present a partial empty response as confirmation that no catalogs exist", async () => {
    fetcher.mockImplementation(async (url: URL) => {
      if (url.pathname.endsWith("/act_111")) return Response.json({ id: "act_111", business: { id: "10" } });
      if (url.pathname.endsWith("/me/assigned_product_catalogs")) return Response.json({ error: { message: "Assignment access denied" } }, { status: 403 });
      return Response.json({ data: [] });
    });
    const { getLiveBatchCatalogDiscovery } = await import("@/lib/meta/batch-catalogs");
    await expect(getLiveBatchCatalogDiscovery("act_111")).rejects.toThrow(/Assignment access denied/);
  });
  it("supports direct assignments for accounts without an owner business", async () => {
    fetcher.mockImplementation(async (url: URL) => url.pathname.endsWith("/act_111")
      ? Response.json({ id: "act_111" }) : Response.json({ data: [{ id: "300", name: "Assigned" }] }));
    const { getLiveBatchCatalogs } = await import("@/lib/meta/batch-catalogs");
    expect(await getLiveBatchCatalogs("act_111")).toEqual([{ id: "300", name: "Assigned", productCount: null }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("requires a readable matching account before discovering any assignments", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ id: "act_222", business: { id: "10" } }));
    const { getLiveBatchCatalogs } = await import("@/lib/meta/batch-catalogs");
    await expect(getLiveBatchCatalogs("act_111")).rejects.toThrow(/Werbekonto/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("retains Meta rate-limit details when catalog discovery cannot return usable results", async () => {
    fetcher.mockImplementation(async (url: URL) => url.pathname.endsWith("/act_111")
      ? Response.json({ id: "act_111" }) : Response.json({ error: { code: 17, message: "Rate limit" } }, { status: 429 }));
    const { getLiveBatchCatalogs } = await import("@/lib/meta/batch-catalogs");
    const { MetaLaunchError, isMetaRateLimitError } = await import("@/lib/meta/batch-launch");
    const failure = await getLiveBatchCatalogs("act_111").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MetaLaunchError);
    expect(isMetaRateLimitError(failure)).toBe(true);
  });
});
