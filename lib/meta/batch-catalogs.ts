import "server-only";
import { createHash } from "node:crypto";
import { getRequiredEnv } from "@/lib/env";
import { metaLaunchList, metaLaunchRequest } from "@/lib/meta/batch-launch";
import { validateProductExtension } from "@/lib/batch-product-extension";
import type { BatchCatalogOption, BatchProductExtension } from "@/lib/batch-launch-types";

type MetaCatalog = { id: string; name?: string; product_count?: number };
const cache = new Map<string, { expires: number; promise: Promise<BatchCatalogOption[]> }>();

function cached(key: string, fresh: boolean, load: () => Promise<BatchCatalogOption[]>) {
  const tokenHash = createHash("sha256").update(getRequiredEnv("META_SYSTEM_USER_ACCESS_TOKEN")).digest("hex");
  key = `${process.env.META_API_VERSION || "v25.0"}:${tokenHash}:${key}`;
  const previous = cache.get(key);
  if (!fresh && previous && previous.expires > Date.now()) return previous.promise;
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

export function getLiveBatchCatalogs(metaAccountId: string, fresh = false) {
  if (!/^act_\d+$/.test(metaAccountId)) throw new Error("Ungueltiges Werbekonto.");
  return cached(`catalogs:${metaAccountId}`, fresh, async () => {
    const account = await metaLaunchRequest<{ business?: { id: string } }>(`${metaAccountId}?fields=business`);
    const businessId = account.business?.id;
    if (!businessId || !/^\d+$/.test(businessId))
      throw new Error("Dem Werbekonto ist kein zugaengliches Meta-Unternehmen zugeordnet.");
    // Restrict discovery to the selected account's business, never all businesses of the system user.
    const [owned, shared] = await Promise.all([
      metaLaunchList<MetaCatalog>(`${businessId}/owned_product_catalogs?fields=id,name,product_count&limit=100`),
      metaLaunchList<MetaCatalog>(`${businessId}/client_product_catalogs?fields=id,name,product_count&limit=100`)
    ]);
    return options([...owned, ...shared]);
  });
}

export async function getLiveBatchProductSets(metaAccountId: string, catalogId: string, fresh = false) {
  if (!/^\d{1,40}$/.test(catalogId)) throw new Error("Ungueltiger Katalog.");
  const catalogs = await getLiveBatchCatalogs(metaAccountId, fresh);
  if (!catalogs.some((catalog) => catalog.id === catalogId))
    throw new Error("Der Katalog ist fuer das Unternehmen dieses Werbekontos nicht verfuegbar.");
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
