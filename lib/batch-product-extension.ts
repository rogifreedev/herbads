import type { BatchProductExtension } from "@/lib/batch-launch-types";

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
    ...(value ? { creative_sourcing_spec: { associated_product_set_id: value.productSetId } } : {}),
    degrees_of_freedom_spec: {
      creative_features_spec: {
        product_extensions: { enroll_status: value ? "OPT_IN" : "OPT_OUT", action_metadata: { type: "MANUAL" } }
      }
    }
  };
}
