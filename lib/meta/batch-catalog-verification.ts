import "server-only";
import { getBatchLaunchJob, launchAccount } from "@/lib/batch-launch";
import { buildCreativePayload } from "@/lib/batch-launch-plan";
import { AI_DISCLOSURE_API_VERSION } from "@/lib/batch-ai-disclosure";
import { CATALOG_CREATIVE_FIELDS, inspectProductExtensionCreative, type MetaProductExtensionCreative } from "@/lib/batch-product-extension";
import { metaLaunchRequest } from "@/lib/meta/batch-launch";

export async function inspectBatchCatalogCreative(clientId: string, jobId: string, index = 0, validate = false) {
  const job = await getBatchLaunchJob(clientId, jobId);
  const account = await launchAccount(clientId, job.ad_account_id);
  const { input, files, creativeDestination } = job.payload;
  const group = input.groups[index];
  const expected = input.productExtension;
  if (!Number.isSafeInteger(index) || index < 0 || !group || !expected)
    throw new Error("Keine Kataloganzeige fuer diese Upload-Position vorhanden.");
  const accountId = account.meta_account_id.replace(/^act_/, "");
  if (accountId !== job.payload.metaAccountId.replace(/^act_/, ""))
    throw new Error("Werbekonto stimmt nicht mit dem Upload ueberein.");
  const saved = job.state.ads[group.id];
  if (!saved?.adId || !/^\d+$/.test(saved.adId)) throw new Error("Die Anzeige wurde noch nicht erstellt.");
  // Read the published ad's current creative, not the upload snapshot or an Ads Manager draft.
  const ad = await metaLaunchRequest<{ id: string; account_id: string; adset_id: string;
    creative?: MetaProductExtensionCreative }>(
    `${saved.adId}?fields=id,account_id,adset_id,creative{${CATALOG_CREATIVE_FIELDS}}`
  );
  if (ad.account_id !== accountId || ad.adset_id !== job.state.adsetId || !ad.creative?.id)
    throw new Error("Die Meta-Anzeige gehoert nicht zum erwarteten Werbekonto und Adset.");
  let validation: { success: boolean; error?: string } | undefined;
  if (validate) {
    try {
      const values = {
        ...buildCreativePayload(group, files, job.state.media, input.copy, creativeDestination, expected, input.aiDisclosure),
        // Never allow this diagnostic to create or edit an object.
        execution_options: ["validate_only"]
      };
      const result = input.aiDisclosure
        ? await metaLaunchRequest<{ success?: boolean }>(`act_${accountId}/adcreatives`, values, false, AI_DISCLOSURE_API_VERSION)
        : await metaLaunchRequest<{ success?: boolean }>(`act_${accountId}/adcreatives`, values);
      validation = { success: result.success === true };
    } catch (error) {
      validation = { success: false, error: error instanceof Error ? error.message : "Meta-Validierung fehlgeschlagen." };
    }
  }
  return {
    jobId, name: group.name, index, adCount: input.groups.length, adId: ad.id, adsetId: ad.adset_id,
    creativeId: ad.creative.id, expected,
    published: inspectProductExtensionCreative(ad.creative, expected),
    formats: ad.creative.format_transformation_spec ?? [],
    ...(validation ? { validation } : {})
  };
}
