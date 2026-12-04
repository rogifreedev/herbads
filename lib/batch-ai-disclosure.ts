export const AI_DISCLOSURE_API_VERSION = "v27.0";
export const AI_DISCLOSURE_CREATIVE_FIELDS = "id,generative_asset_spec";

export type MetaAiDisclosureCreative = {
  generative_asset_spec?: { transparency_metadata?: { self_disclosure?: { enroll_status?: string } } };
};

export function validateAiDisclosure(value: unknown) {
  if (value !== undefined && typeof value !== "boolean")
    throw new Error("Die KI-Medienkennzeichnung muss aktiviert oder deaktiviert sein.");
}

export function aiDisclosureCreativeFields(enabled?: boolean) {
  validateAiDisclosure(enabled);
  // An unchecked box makes no claim about provenance and does not suppress Meta's own labels.
  return enabled ? { generative_asset_spec: { transparency_metadata: { self_disclosure: { enroll_status: "OPT_IN" } } } } : {};
}

export function hasAiDisclosure(creative: MetaAiDisclosureCreative) {
  return creative.generative_asset_spec?.transparency_metadata?.self_disclosure?.enroll_status === "OPT_IN";
}
