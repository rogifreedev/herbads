import "server-only";
import { getBatchLaunchJob, launchAccount } from "@/lib/batch-launch";
import { buildCreativePayload } from "@/lib/batch-launch-plan";
import { AI_DISCLOSURE_API_VERSION } from "@/lib/batch-ai-disclosure";
import { metaLaunchRequest } from "@/lib/meta/batch-launch";

export async function inspectBatchAiDisclosure(clientId: string, jobId: string, validate = false) {
  const job = await getBatchLaunchJob(clientId, jobId);
  const account = await launchAccount(clientId, job.ad_account_id);
  const { input, files, creativeDestination } = job.payload;
  const accountId = account.meta_account_id.replace(/^act_/, "");
  if (!/^\d+$/.test(accountId) || accountId !== job.payload.metaAccountId.replace(/^act_/, ""))
    throw new Error("Werbekonto stimmt nicht mit dem Upload ueberein.");
  if (!input.aiDisclosure) throw new Error("Dieser Upload hat keine KI-Medienkennzeichnung angefordert.");
  const result = await metaLaunchRequest<{ data: Array<{ id: string; generative_asset_spec?: unknown }> }>(
    `act_${accountId}/adcreatives?fields=id,generative_asset_spec&limit=50`, undefined, false, AI_DISCLOSURE_API_VERSION
  );
  const validations = [];
  if (validate) {
    const group = input.groups[0];
    if (!group || ![group.feedFileId, group.storyFileId].filter(Boolean).every(id => {
      const media = job.state.media[id!];
      return media?.imageHash || (media?.videoId && media.ready);
    })) throw new Error("Die Medien sind noch nicht vollstaendig bei Meta vorhanden.");
    const base = buildCreativePayload(group, files, job.state.media, input.copy, creativeDestination, input.productExtension, false);
    // Contract probes only. Meta must never persist these deliberately invalid test values.
    for (const [name, selfDisclosure] of [
      ["legacy-string", "OPT_IN"],
      ["invalid-enrollment", { enroll_status: "INVALID_CONTRACT_PROBE" }],
      ["enrollment-opt-in", { enroll_status: "OPT_IN" }]
    ] as const) {
      try {
        const response = await metaLaunchRequest<{ success?: boolean }>(`act_${accountId}/adcreatives`, {
          ...base, generative_asset_spec: { transparency_metadata: { self_disclosure: selfDisclosure } },
          execution_options: ["validate_only"]
        }, false, AI_DISCLOSURE_API_VERSION);
        validations.push({ name, success: response.success === true });
      } catch (error) {
        validations.push({ name, success: false, error: error instanceof Error ? error.message : "Meta-Validierung fehlgeschlagen." });
      }
    }
  }
  return { jobId, status: job.status, activationRequested: input.activate === true,
    inspectedCreatives: result.data.length,
    disclosures: result.data.filter(item => item.generative_asset_spec), validations };
}
