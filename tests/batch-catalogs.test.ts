import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("META_SYSTEM_USER_ACCESS_TOKEN", "test-token");
  fetcher = vi.fn(async (url: URL) => {
    const path = url.pathname;
    if (path.endsWith("/act_111")) return Response.json({ business: { id: "10" } });
    if (path.endsWith("/act_222")) return Response.json({ business: { id: "20" } });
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
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(await getLiveBatchCatalogs("act_222")).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });
  it("rejects a catalog outside the account business before loading its sets", async () => {
    const { getLiveBatchProductSets } = await import("@/lib/meta/batch-catalogs");
    await expect(getLiveBatchProductSets("act_111", "999")).rejects.toThrow(/nicht verfuegbar/);
    expect(fetcher.mock.calls.some(([url]) => url.pathname.includes("/999/"))).toBe(false);
  });
  it("validates membership and rejects empty sets without any Meta writes", async () => {
    const { validateLiveBatchProductExtension } = await import("@/lib/meta/batch-catalogs");
    await expect(validateLiveBatchProductExtension("act_111", { catalogId: "100", productSetId: "101" })).resolves.toBeUndefined();
    await expect(validateLiveBatchProductExtension("act_111", { catalogId: "100", productSetId: "102" })).rejects.toThrow(/keine Produkte/);
    await expect(validateLiveBatchProductExtension("act_111", { catalogId: "100", productSetId: "999" })).rejects.toThrow(/gehoert nicht/);
    expect(fetcher.mock.calls.every(([, options]) => options.method === "GET")).toBe(true);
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
      ? Response.json({ business: { id: "10" } }) : Response.json({ data: [] }));
    await expect(validateLiveBatchProductExtension("act_111", { catalogId: "100", productSetId: "101" })).rejects.toThrow(/nicht verfuegbar/);
  });
});
