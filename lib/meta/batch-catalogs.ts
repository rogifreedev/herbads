import "server-only";
import { createHash } from "node:crypto";
import { getRequiredEnv } from "@/lib/env";
import { META_API_VERSION } from "@/lib/meta/version";
import { metaLaunchList, metaLaunchRequest } from "@/lib/meta/batch-launch";
import { validateProductExtension } from "@/lib/batch-product-extension";
import type { BatchCatalogDiscovery, BatchCatalogOption, BatchCatalogWarning, BatchProductExtension } from "@/lib/batch-launch-types";

type MetaCatalog = { id: string; name?: string; product_count?: number };
const cache = new Map<string, { expires: number; promise: Promise<unknown> }>();

function cached<T>(key: string, fresh: boolean, load: () => Promise<T>) {
  const tokenHash = createHash("sha256").update(getRequiredEnv("META_SYSTEM_USER_ACCESS_TOKEN")).digest("hex");
  key = `${META_API_VERSION}:${tokenHash}:${key}`;
  const previous = cache.get(key);
  if (!fresh && previous && previous.expires > Date.now()) return previous.promise as Promise<T>;
  const entry = { expires: Date.now() + 5 * 60_000, promise: load() };
  if (cache.size >= 40) cache.delete(cache.keys().next().value!);
  cache.set(key, entry);
  void entry.promise.catch(() => { if (cache.get(key) === entry) cache.delete(key); });
  return entry.promise;
}

function options(items: MetaCatalog[]): BatchCatalogOption[] {
  return [...new Map(items.map((item) => [item.id, {
    id: item.id, name: item.name || item.id,
    productCount: typeof item.product_count === "number" ? item.product_count : null
  }])).values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function getLiveBatchCatalogDiscovery(metaAccountId: string, fresh = false): Promise<BatchCatalogDiscovery> {
  if (!/^act_\d+$/.test(metaAccountId)) throw new Error("Ungueltiges Werbekonto.");
  return cached(`catalogs:${metaAccountId}`, fresh, async () => {
    const account = await metaLaunchRequest<{ id: string; business?: { id: string } }>(`${metaAccountId}?fields=id,business`);
    if (account.id !== metaAccountId) throw new Error("Die Meta-Katalogabfrage gehoert nicht zum ausgewaehlten Werbekonto.");
    const businessId = account.business?.id;
    // Partner/Shopify catalogs can be assigned to our system user without belonging
    // to the ad account's owner business. Meta's assignment is the access boundary.
    const sources: { path: string; warning: BatchCatalogWarning }[] = [
      { path: "me/assigned_product_catalogs", warning: "assignedCatalogsUnavailable" }
    ];
    if (businessId && /^\d+$/.test(businessId)) sources.push(
      { path: `${businessId}/owned_product_catalogs`, warning: "ownedCatalogsUnavailable" },
      { path: `${businessId}/client_product_catalogs`, warning: "sharedCatalogsUnavailable" }
    );
    const results = await Promise.allSettled(sources.map(({ path }) =>
      metaLaunchList<MetaCatalog>(`${path}?fields=id,name,product_count&limit=100`)));
    const catalogs = options(results.flatMap((result) => result.status === "fulfilled" ? result.value : []));
    const warnings = results.flatMap((result, index) => result.status === "rejected" ? [sources[index].warning] : []);
    if (!catalogs.length && warnings.length) {
      const failure = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
      // Preserve Meta error codes so the background queue can still classify retries.
      throw failure.reason instanceof Error ? failure.reason : new Error("Katalogauswahl konnte nicht vollstaendig geladen werden.");
    }
    return { catalogs, ...(warnings.length ? { warnings } : {}) };
  });
}

export async function getLiveBatchCatalogs(metaAccountId: string, fresh = false) {
  return (await getLiveBatchCatalogDiscovery(metaAccountId, fresh)).catalogs;
}

export async function getLiveBatchProductSets(metaAccountId: string, catalogId: string, fresh = false) {
  if (!/^\d{1,40}$/.test(catalogId)) throw new Error("Ungueltiger Katalog.");
  const catalogs = await getLiveBatchCatalogs(metaAccountId, fresh);
  if (!catalogs.some((catalog) => catalog.id === catalogId))
    throw new Error("Der Katalog ist ueber die verbundene Meta-Identitaet nicht verfuegbar.");
  return cached(`sets:${metaAccountId}:${catalogId}`, fresh, async () => options(
    await metaLaunchList<MetaCatalog>(`${catalogId}/product_sets?fields=id,name,product_count&limit=100`)
  ));
}

export async function validateLiveBatchProductExtension(metaAccountId: string, value?: BatchProductExtension) {
  validateProductExtension(value);
  if (!value) return;
  const sets = await getLiveBatchProductSets(metaAccountId, value.catalogId, true);
  const selected = sets.find((set) => set.id === value.productSetId);
  if (!selected) throw new Error("Das Produktset gehoert nicht zum ausgewaehlten Katalog oder ist nicht mehr verfuegbar.");
  if (selected.productCount === 0) throw new Error("Das ausgewaehlte Produktset enthaelt keine Produkte.");
}
