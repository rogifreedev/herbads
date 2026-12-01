import type { BatchProductExtension } from "@/lib/batch-launch-types";

export const CATALOG_CREATIVE_FIELDS = "id,account_id,creative_sourcing_spec,degrees_of_freedom_spec,format_transformation_spec";

export function validateProductExtension(value: unknown): asserts value is BatchProductExtension | undefined {
  if (value === undefined) return;
  const config = value as BatchProductExtension | null;
  if (!config || typeof config !== "object" || Array.isArray(config) ||
      typeof config.catalogId !== "string" || !/^\d{1,40}$/.test(config.catalogId) ||
      typeof config.productSetId !== "string" || !/^\d{1,40}$/.test(config.productSetId))
    throw new Error("Bitte einen gueltigen Katalog und ein Produktset auswaehlen.");
}

export function supportsProductExtension(objective?: string, destination?: unknown) {
  return ["OUTCOME_SALES", "OUTCOME_TRAFFIC", "CONVERSIONS", "LINK_CLICKS"].includes(objective ?? "") &&
    [undefined, "WEBSITE", "UNDEFINED"].includes(destination as string | undefined);
}

export function productExtensionCreativeFields(value?: BatchProductExtension) {
  validateProductExtension(value);
  return {
    ...(value ? {
      creative_sourcing_spec: { associated_product_set_id: value.productSetId },
      // Manual-upload single media uses SA_COLLECTION; DA_COLLECTION is for catalog ads.
      // https://developers.facebook.com/documentation/ads-commerce/marketing-api/creative/format-automation
      format_transformation_spec: [
        { format: "SA_COLLECTION", data_source: ["CATALOG"] },
        { format: "CAROUSEL", data_source: ["NONE"] }
      ]
    } : {}),
    degrees_of_freedom_spec: {
      creative_features_spec: {
        product_extensions: { enroll_status: value ? "OPT_IN" : "OPT_OUT", action_metadata: { type: "MANUAL" } }
      }
    }
  };
}

export type MetaProductExtensionCreative = {
  id?: string;
  account_id?: string;
  creative_sourcing_spec?: { associated_product_set_id?: string };
  degrees_of_freedom_spec?: { creative_features_spec?: { product_extensions?: { enroll_status?: string } } };
  format_transformation_spec?: { format?: string; data_source?: string[] }[];
};

export function inspectProductExtensionCreative(creative: MetaProductExtensionCreative, expected: BatchProductExtension) {
  const formats = creative.format_transformation_spec ?? [];
  const sources = (format: string) => formats.filter((item) => item.format?.toUpperCase() === format)
    .flatMap((item) => item.data_source ?? []).map((source) => source.toUpperCase());
  const collectionSources = sources("SA_COLLECTION");
  const carouselSources = sources("CAROUSEL");
  const productSetId = creative.creative_sourcing_spec?.associated_product_set_id ?? null;
  const enrollment = creative.degrees_of_freedom_spec?.creative_features_spec?.product_extensions?.enroll_status ?? null;
  const collectionEnabled = collectionSources.includes("CATALOG") && !collectionSources.includes("NONE");
  const carouselDisabled = carouselSources.includes("NONE") && carouselSources.every((source) => source === "NONE");
  return {
    productSetId,
    enrollment,
    collectionEnabled,
    carouselDisabled,
    matches: productSetId === expected.productSetId && enrollment === "OPT_IN" && collectionEnabled && carouselDisabled
  };
}
