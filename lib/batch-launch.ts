import "server-only";
import { defaultPlacements, maxCropSourceBytes, planVideoCrops } from "@/lib/batch-placements";
import { exceedsOriginalImageLimit } from "@/lib/batch-media-limits";
import { BATCH_CACHE_TAGS, expireCacheTags } from "@/lib/cache-tags";
import { normalizeBatchCopy } from "@/lib/batch-launch-copy";
import { validateAiDisclosure } from "@/lib/batch-ai-disclosure";
import { canRestartBatch } from "@/lib/batch-launch-retry";
import { isBatchUuid, originalBatchGroups } from "@/lib/batch-variants";
import { getLiveBatchIdentities } from "@/lib/meta/batch-identities";
import { getLiveBatchCatalogDiscovery, getLiveBatchProductSets, validateLiveBatchProductExtension } from "@/lib/meta/batch-catalogs";
import { getLiveBatchLeadForms, validateLiveBatchLeadForm } from "@/lib/meta/batch-lead-forms";
import { supportsProductExtension, validateProductExtension } from "@/lib/batch-product-extension";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/service-role";
import { listBatchMedia } from "@/lib/batch-launch-drive";
import {
  batchAdsetName,
  buildAdSetPayload,
  detectTemplateDestinationMode,
  expandBatchDescriptionVariants,
  findFallbackWebsiteConversion,
  isLeadCampaignObjective,
  normalizeBatchCurrency,
  validateCopy,
  validateGroups,
  validatePreset,
  budgetMinorUnits,
  validateLaunchActivation
} from "@/lib/batch-launch-plan";
import {
  BATCH_CAMPAIGN_FIELDS,
  BATCH_TEMPLATE_FIELDS,
  getLiveBatchLeadFormId,
  getLiveBatchOptions,
  isMetaRateLimitError,
  mapBatchCampaign,
  metaLaunchList,
  metaLaunchRequest
} from "@/lib/meta/batch-launch";
import type {
  BatchCopySuggestion,
  BatchLaunchAccountContext,
  BatchLaunchMedia,
  BatchLaunchInput,
  BatchLaunchJob,
  BatchLaunchPreset,
  BatchLaunchState,
  BatchMediaFile,
  BatchCampaign,
  BatchAdGroup,
  BatchDestinationMode,
  BatchLeadFormDiscovery,
  BatchVariantDraft,
  BatchTemplate
} from "@/lib/batch-launch-types";

export type BatchLaunchPayload = {
  sourceGroups?: BatchAdGroup[];
  descriptionVariantsExpanded?: boolean;
  input: BatchLaunchInput;
  files: BatchMediaFile[];
  metaAccountId: string;
  campaign: BatchCampaign;
  adsetPayload: Record<string, unknown>;
  creativeDestination?: { type: "WEBSITE" } | { type: "ON_AD"; leadFormId: string };
};

export type BatchLaunchJobRow = {
  variant_number?: number;
  variant_label?: string | null;
  source_job_id?: string | null;
  request_id?: string | null;
  queue_enabled?: boolean;
  control_status?: "run" | "pause" | "cancel";
  id: string;
  client_id: string;
  ad_account_id: string;
  drive_folder_id: string;
  meta_campaign_id: string;
  name: string;
  status: BatchLaunchJob["status"];
  payload: BatchLaunchPayload;
  state: BatchLaunchState;
  error: string | null;
  updated_at: string;
  lease_token: string | null;
  lease_until: string | null;
  retry_after?: string | null;
  retry_count?: number;
};

function savedDestination(payload: BatchLaunchPayload): Pick<BatchLaunchInput, "destinationMode" | "leadFormId"> {
  const onAd = payload.creativeDestination?.type === "ON_AD" ? payload.creativeDestination : undefined;
  const destinationMode = payload.input.destinationMode ?? (onAd ? "ON_AD" : undefined);
  const leadFormId = payload.input.leadFormId ?? onAd?.leadFormId;
  return {
    ...(destinationMode ? { destinationMode } : {}),
    ...(destinationMode !== "WEBSITE" && leadFormId ? { leadFormId } : {})
  };
}

export function mapLaunchJob(row: BatchLaunchJobRow): BatchLaunchJob {
  return {
    variantNumber: row.variant_number ?? 1,
    variantLabel: row.variant_label ?? null,
    sourceJobId: row.source_job_id ?? null,
    ...(canRestartBatch(row, Boolean(row.lease_token))
      ? {
          retryDraft: {
            aiDisclosure: row.payload.input.aiDisclosure,
            originalMediaOnly: row.payload.input.originalMediaOnly,
            productExtension: row.payload.input.productExtension,
            ...savedDestination(row.payload),
            campaignId: row.payload.input.campaignId,
            templateId: row.payload.input.templateId,
            settings: row.payload.input.settings,
            copy: normalizeBatchCopy(row.payload.input.copy),
            sourceJobId: row.source_job_id ?? undefined,
            variantLabel: row.variant_label ?? undefined
          }
        }
      : {}),
    queueEnabled: Boolean(row.queue_enabled),
    controlStatus: row.control_status ?? "run",
    activate: Boolean(row.payload.input.activate),
    id: row.id,
    accountId: row.ad_account_id,
    metaAccountId: row.payload.metaAccountId,
    folderId: row.drive_folder_id,
    campaignId: row.meta_campaign_id,
    name: row.name,
    status: row.status,
    state: row.state,
    error: row.error,
    adCount: row.payload.input.groups.length,
    fileCount: row.payload.files.length,
    updatedAt: row.updated_at,
    retryAfter: row.retry_after ?? null,
    retryCount: row.retry_count ?? 0
  };
}

type LaunchAccount = {
  id: string;
  client_id: string;
  meta_account_id: string;
  name: string | null;
  currency: string | null;
};

export async function launchAccount(clientId: string, accountId: string) {
  const { data, error } = await createSupabaseServiceRoleClient()
    .from("meta_ad_accounts")
    .select("id,client_id,meta_account_id,name,currency")
    .eq("client_id", clientId)
    .eq("id", accountId)
    .single();
  if (error || !data) throw new Error("Werbekonto gehoert nicht zu diesem Partner.");
  return data as LaunchAccount;
}

async function resolveLaunchCurrency(account: LaunchAccount) {
  const storedCurrency = normalizeBatchCurrency(account.currency);
  if (storedCurrency) return { ...account, currency: storedCurrency };
  let live: { id: string; account_id?: string; currency?: unknown; name?: string };
  try {
    live = await metaLaunchRequest(`${account.meta_account_id}?fields=id,account_id,name,currency`);
  } catch {
    throw new Error("Die Kontowaehrung konnte nicht von Meta geladen werden. Bitte erneut versuchen oder den Meta-Zugriff pruefen.");
  }
  const currency = normalizeBatchCurrency(live.currency);
  const metaId = account.meta_account_id.replace(/^act_/, "");
  if (String(live.id).replace(/^act_/, "") !== metaId || (live.account_id && String(live.account_id) !== metaId))
    throw new Error("Die Meta-Kontodaten gehoeren nicht zum ausgewaehlten Werbekonto.");
  if (!currency)
    throw new Error("Meta hat keine gueltige Kontowaehrung geliefert. Bitte das Werbekonto in Meta pruefen.");
  const name = account.name || (typeof live.name === "string" ? live.name : null);
  // Newly linked accounts have no metadata until their first sync. Never guess EUR (or USD) for budgeting.
  const { data, error } = await createSupabaseServiceRoleClient()
    .from("meta_ad_accounts")
    .update({ currency, name })
    .eq("id", account.id)
    .eq("client_id", account.client_id)
    .eq("meta_account_id", account.meta_account_id)
    .select("id")
    .single();
  if (error || !data) throw new Error("Die Kontowaehrung konnte nicht gespeichert werden. Bitte erneut versuchen.");
  return { ...account, currency, name };
}

async function launchFolder(clientId: string, folderId: string) {
  const { data, error } = await createSupabaseServiceRoleClient()
    .from("batch_folder_checks")
    .select("drive_folder_id,name")
    .eq("client_id", clientId)
    .eq("drive_folder_id", folderId)
    .limit(1)
    .maybeSingle();
  if (error || !data) throw new Error("Batch-Ordner nicht gefunden. Bitte zuerst den Batch-Check ausfuehren.");
  return { id: data.drive_folder_id as string, name: data.name as string };
}

export async function getLaunchPresets(clientId: string, accountId: string): Promise<BatchLaunchPreset[]> {
  await launchAccount(clientId, accountId);
  return readLaunchPresets(accountId);
}

async function readLaunchPresets(accountId: string): Promise<BatchLaunchPreset[]> {
  const { data, error } = await createSupabaseServiceRoleClient()
    .from("batch_launch_presets")
    .select("id,name,settings")
    .eq("ad_account_id", accountId)
    .order("name");
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({ id: row.id, name: row.name, ...row.settings }));
}

export async function saveLaunchPreset(clientId: string, accountId: string, input: BatchLaunchPreset) {
  const account = await resolveLaunchCurrency(await launchAccount(clientId, accountId));
  validatePreset(input);
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 100)
    throw new Error("Vorlagenname fehlt oder ist zu lang.");
  if (input.dailyBudget) budgetMinorUnits(input.dailyBudget, account.currency);
  const db = createSupabaseServiceRoleClient();
  const row = {
    name: input.name.trim(),
    settings: {
      dailyBudget: input.dailyBudget, countries: [...new Set(input.countries)], locales: input.locales,
      placements: input.placements ?? defaultPlacements
    }
  };
  const query = input.id
    ? db.from("batch_launch_presets").update(row).eq("id", input.id).eq("ad_account_id", accountId)
    : db.from("batch_launch_presets").insert({ ...row, ad_account_id: accountId });
  const { error } = await query.select("id").single();
  if (error) throw new Error(error.message);
  return getLaunchPresets(clientId, accountId);
}

export async function deleteLaunchPreset(clientId: string, accountId: string, id: string) {
  await launchAccount(clientId, accountId);
  const { error } = await createSupabaseServiceRoleClient()
    .from("batch_launch_presets")
    .delete()
    .eq("ad_account_id", accountId)
    .eq("id", id);
  if (error) throw new Error(error.message);
  return getLaunchPresets(clientId, accountId);
}

export async function getTemplateFavorites(clientId: string, accountId: string): Promise<string[]> {
  await launchAccount(clientId, accountId);
  return readTemplateFavorites(accountId);
}

async function readTemplateFavorites(accountId: string): Promise<string[]> {
  const { data, error } = await createSupabaseServiceRoleClient()
    .from("batch_adset_favorites")
    .select("meta_adset_id")
    .eq("ad_account_id", accountId)
    .order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => row.meta_adset_id);
}

export async function setTemplateFavorite(clientId: string, accountId: string, templateId: string, favorite: boolean) {
  if (typeof templateId !== "string" || !/^\d{1,40}$/.test(templateId) || typeof favorite !== "boolean")
    throw new Error("Ungueltiger Adset-Favorit.");
  const account = await launchAccount(clientId, accountId);
  const db = createSupabaseServiceRoleClient();
  if (favorite) {
    if (process.env.META_SYSTEM_USER_ACCESS_TOKEN?.trim()) {
      const source = await metaLaunchRequest<{ account_id: string; status: string }>(
        `${templateId}?fields=account_id,status`
      );
      if (
        String(source.account_id) !== account.meta_account_id.replace(/^act_/, "") ||
        !["ACTIVE", "PAUSED"].includes(source.status)
      )
        throw new Error("Adset ist fuer dieses Werbekonto nicht verfuegbar.");
    } else {
      const { data, error } = await db
        .from("meta_ad_sets")
        .select("id")
        .eq("ad_account_id", accountId)
        .eq("meta_adset_id", templateId)
        .in("status", ["ACTIVE", "PAUSED"])
        .maybeSingle();
      if (error || !data) throw new Error("Adset ist fuer dieses Werbekonto nicht verfuegbar.");
    }
    const { error } = await db
      .from("batch_adset_favorites")
      .upsert(
        { ad_account_id: accountId, meta_adset_id: templateId },
        { onConflict: "ad_account_id,meta_adset_id", ignoreDuplicates: true }
      );
    if (error) throw new Error(error.message);
  } else {
    const { error } = await db
      .from("batch_adset_favorites")
      .delete()
      .eq("ad_account_id", accountId)
      .eq("meta_adset_id", templateId);
    if (error) throw new Error(error.message);
  }
  return getTemplateFavorites(clientId, accountId);
}

async function copySuggestions(accountId: string): Promise<BatchCopySuggestion[]> {
  const db = createSupabaseServiceRoleClient();
  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const { data: stats, error } = await db.rpc("get_batch_launch_copy_stats", {
    p_ad_account_id: accountId,
    p_since: since
  });
  if (error) throw new Error(error.message);
  if (!stats?.length) return [];
  const { data: creatives, error: creativeError } = await db
    .from("creatives")
    .select("id,body,title,landing_url,call_to_action_type,raw")
    .eq("ad_account_id", accountId)
    .in(
      "id",
      stats.map((row: { creative_id: string }) => row.creative_id)
    );
  if (creativeError) throw new Error(creativeError.message);
  const suggestions = new Map<string, BatchCopySuggestion>();
  for (const stat of stats) {
    const creative = creatives?.find((row) => row.id === stat.creative_id);
    if (!creative) continue;
    const raw = creative.raw ?? {};
    const story = raw.object_story_spec ?? {};
    const texts = new Set<string>(
      (raw.asset_feed_spec?.bodies ?? []).map((body: { text: string }) => body.text).filter(Boolean)
    );
    if (creative.body) texts.add(creative.body);
    for (const text of texts) {
      const key = text.trim();
      if (!key) continue;
      const previous = suggestions.get(key);
      suggestions.set(key, {
        id: previous?.id ?? `${creative.id}-${suggestions.size}`,
        primaryText: key,
        headline: creative.title ?? "",
        description:
          story.link_data?.description ??
          story.video_data?.link_description ??
          raw.asset_feed_spec?.descriptions?.[0]?.text ??
          "",
        landingUrl: creative.landing_url ?? "",
        callToAction: creative.call_to_action_type ?? "SHOP_NOW",
        pageId: story.page_id ?? raw.effective_object_story_id?.split("_")[0] ?? "",
        instagramId: story.instagram_user_id ?? story.instagram_actor_id ?? "",
        urlTags: raw.url_tags ?? "",
        spend: (previous?.spend ?? 0) + Number(stat.spend),
        purchases: (previous?.purchases ?? 0) + Number(stat.purchases),
        revenue: (previous?.revenue ?? 0) + Number(stat.revenue),
        adCount: (previous?.adCount ?? 0) + Number(stat.ad_count)
      });
    }
  }
  return [...suggestions.values()].sort((a, b) => b.purchases - a.purchases || b.spend - a.spend).slice(0, 10);
}

export async function getBatchLaunchContext(
  clientId: string,
  folderId: string,
  requestedAccountId?: string
): Promise<BatchLaunchAccountContext> {
  const db = createSupabaseServiceRoleClient();
  const [folder, accountResult] = await Promise.all([
    launchFolder(clientId, folderId),
    db.from("meta_ad_accounts").select("id,meta_account_id,name,currency").eq("client_id", clientId).order("name")
  ]);
  if (accountResult.error) throw new Error(accountResult.error.message);
  const accounts = (accountResult.data ?? []).map((row) => ({
    id: row.id,
    metaAccountId: row.meta_account_id,
    name: row.name ?? row.meta_account_id,
    currency: normalizeBatchCurrency(row.currency)
  }));
  const account = accounts.find((item) => item.id === (requestedAccountId || accounts[0]?.id));
  if (!account) throw new Error("Kein passendes Werbekonto gefunden.");
  if (!account.currency) {
    const resolved = await resolveLaunchCurrency({
      ...accountResult.data!.find((row) => row.id === account.id), client_id: clientId
    } as LaunchAccount);
    account.currency = resolved.currency;
    account.name = resolved.name || account.metaAccountId;
  }
  // Known account metadata stays on the fast path; Drive and live campaign options load independently.
  const [presets, suggestions, jobs, favoriteTemplateIds, options] = await Promise.all([
    readLaunchPresets(account.id),
    copySuggestions(account.id),
    db
      .from("batch_launch_jobs")
      .select("*")
      .eq("client_id", clientId)
      .eq("ad_account_id", account.id)
      .eq("drive_folder_id", folderId)
      .order("created_at", { ascending: false })
      .limit(20),
    readTemplateFavorites(account.id),
    storedBatchOptions(account.id)
  ]);
  if (jobs.error) throw new Error(jobs.error.message);
  const metaConfigured = Boolean(process.env.META_SYSTEM_USER_ACCESS_TOKEN?.trim());
  return {
    folder,
    accounts,
    accountId: account.id,
    ...options,
    favoriteTemplateIds,
    presets,
    suggestions,
    recentJobs: (jobs.data as BatchLaunchJobRow[]).map(mapLaunchJob),
    metaConfigured
  };
}

async function storedBatchOptions(accountId: string) {
  const db = createSupabaseServiceRoleClient();
  const [cs, ts] = await Promise.all([
    db
      .from("meta_campaigns")
      .select("meta_campaign_id,name,objective,status,raw")
      .eq("ad_account_id", accountId)
      .in("status", ["ACTIVE", "PAUSED"])
      .limit(1000),
    db
      .from("meta_ad_sets")
      .select("meta_adset_id,name,raw")
      .eq("ad_account_id", accountId)
      .in("status", ["ACTIVE", "PAUSED"])
      .limit(1000)
  ]);
  if (cs.error || ts.error) throw new Error(cs.error?.message ?? ts.error?.message);
  const campaigns = (cs.data ?? []).map((row) =>
    mapBatchCampaign({
      ...row.raw,
      id: row.meta_campaign_id,
      name: row.name,
      objective: row.objective,
      status: row.status
    })
  );
  const templates = (ts.data ?? []).map((row) => ({
    id: row.meta_adset_id,
    name: row.name,
    campaignId: row.raw?.campaign_id ?? "",
    raw: row.raw ?? {}
  }));
  return { campaigns, templates };
}

export async function getBatchLaunchMedia(clientId: string, folderId: string): Promise<BatchLaunchMedia> {
  await launchFolder(clientId, folderId);
  const media = await listBatchMedia(folderId, clientId);
  const { matchBatchMedia } = await import("@/lib/batch-media-matching");
  return { ...media, ...(await matchBatchMedia(media.files)) };
}

export async function getBatchLaunchOptions(clientId: string, accountId: string, live = true, fresh = false) {
  // Validate ownership on every request, including cache hits.
  const account = await launchAccount(clientId, accountId);
  if (!live || !process.env.META_SYSTEM_USER_ACCESS_TOKEN?.trim()) return storedBatchOptions(accountId);
  try {
    return await getLiveBatchOptions(account.meta_account_id, fresh);
  } catch (error) {
    if (!isMetaRateLimitError(error)) throw error;
    return storedBatchOptions(accountId);
  }
}

export async function getBatchLaunchIdentities(clientId: string, accountId: string, fresh = false) {
  const account = await launchAccount(clientId, accountId);
  return getLiveBatchIdentities(account.meta_account_id, fresh);
}

export async function getBatchLaunchCatalogs(clientId: string, accountId: string, catalogId?: string, fresh = false) {
  const account = await launchAccount(clientId, accountId);
  return catalogId
    ? { productSets: await getLiveBatchProductSets(account.meta_account_id, catalogId, fresh) }
    : getLiveBatchCatalogDiscovery(account.meta_account_id, fresh);
}

export async function getBatchLaunchLeadForms(
  clientId: string,
  accountId: string,
  pageId: string,
  templateId?: string,
  fresh = false
): Promise<BatchLeadFormDiscovery> {
  const account = await launchAccount(clientId, accountId);
  if (!pageId || !/^\d+$/.test(pageId)) throw new Error("Bitte zuerst eine Facebook-Seite auswaehlen.");
  if (templateId && !/^\d+$/.test(templateId)) throw new Error("Ungueltiges Vorlagen-Adset.");
  return getLiveBatchLeadForms(account.meta_account_id, pageId, { accountId: account.id, templateId, fresh });
}

async function resolveWebsiteConversion(metaAccountId: string, templates: readonly BatchTemplate[]) {
  const fallback = findFallbackWebsiteConversion(templates);
  if (fallback || !process.env.META_SYSTEM_USER_ACCESS_TOKEN?.trim()) return fallback;
  try {
    // Best effort only: without a pixel the adset falls back to landing page views.
    const pixels = await metaLaunchList<{ id?: string }>(`${metaAccountId}/adspixels?fields=id&limit=10`);
    const pixel = pixels.find((item) => typeof item?.id === "string" && /^\d+$/.test(item.id));
    return pixel?.id ? { pixelId: pixel.id, customEventType: "LEAD" } : null;
  } catch {
    return null;
  }
}

export async function createBatchLaunch(clientId: string, input: BatchLaunchInput) {
  if (!input || !/^\d+$/.test(input.campaignId) || !/^\d+$/.test(input.templateId))
    throw new Error("Kampagne oder Vorlagen-Adset fehlt.");
  if (input.destinationMode !== undefined && input.destinationMode !== "WEBSITE" && input.destinationMode !== "ON_AD")
    throw new Error("Ungueltiges Anzeigenziel.");
  if (input.leadFormId !== undefined && input.leadFormId !== null && input.leadFormId !== "" &&
      (typeof input.leadFormId !== "string" || !/^\d+$/.test(input.leadFormId.trim())))
    throw new Error("Ungueltiges Meta Lead-Formular.");
  validateProductExtension(input.productExtension);
  validateAiDisclosure(input.aiDisclosure);
  if (input.originalMediaOnly !== undefined && typeof input.originalMediaOnly !== "boolean")
    throw new Error("Ungültige Auswahl für Originalmedien.");
  if (input.originalMediaOnly && input.productExtension)
    throw new Error("Katalogartikel sind mit reinen Drive-Medien nicht kombinierbar.");
  // Keep explicit catalog requests from older clients working. Snapshot the policy for retries.
  input = { ...input, originalMediaOnly: input.originalMediaOnly ?? !input.productExtension };
  let variantSource: BatchLaunchJobRow | undefined;
  if (input.sourceJobId || input.requestId) {
    if (!isBatchUuid(input.sourceJobId) || !isBatchUuid(input.requestId))
      throw new Error("Ungueltige Versionsvorlage oder Erstellungsschluessel.");
    const existing = await getBatchLaunchByRequest(clientId, input.requestId);
    if (existing) {
      if (existing.ad_account_id !== input.accountId || existing.drive_folder_id !== input.folderId ||
          existing.meta_campaign_id !== input.campaignId || existing.source_job_id !== input.sourceJobId)
        throw new Error("Dieser Erstellungsschluessel gehoert zu einer anderen Variante.");
      return mapLaunchJob(existing);
    }
    const source = await getBatchLaunchJob(clientId, input.sourceJobId);
    assertVariantSource(source, input.folderId, input.accountId);
    variantSource = source;
  }
  if (input.variantLabel !== undefined && (typeof input.variantLabel !== "string" || input.variantLabel.length > 80))
    throw new Error("Der Versionszusatz darf hoechstens 80 Zeichen enthalten.");
  const account = await resolveLaunchCurrency(await launchAccount(clientId, input.accountId));
  const folder = await launchFolder(clientId, input.folderId);
  input = { ...input, name: batchAdsetName(folder.name) };
  const metaId = account.meta_account_id.replace(/^act_/, "");
  const stored = await storedBatchOptions(account.id);
  let campaign = stored.campaigns.find((item) => item.id === input.campaignId);
  let selectedTemplate = variantSource?.state.adsetId === input.templateId
    ? variantTemplate(variantSource) : stored.templates.find((item) => item.id === input.templateId);
  if (process.env.META_SYSTEM_USER_ACCESS_TOKEN?.trim()) {
    // Missing/stale snapshot budgets must never be treated as confirmation of an ABO campaign.
    // Refresh only the selected campaign; complete template settings can still use the snapshot.
    const [liveCampaign, liveTemplate] = await Promise.all([
      metaLaunchRequest<Record<string, unknown>>(`${input.campaignId}?fields=${BATCH_CAMPAIGN_FIELDS}`),
      !completeBatchTemplate(selectedTemplate?.raw)
        ? metaLaunchRequest<Record<string, unknown>>(`${input.templateId}?fields=${BATCH_TEMPLATE_FIELDS}`) : null
    ]);
    if (liveCampaign) {
      if (String(liveCampaign.id) !== input.campaignId || String(liveCampaign.account_id) !== metaId)
        throw new Error("Kampagne gehoert nicht zum Werbekonto.");
      campaign = mapBatchCampaign(liveCampaign);
    }
    if (liveTemplate) {
      if (String(liveTemplate.id) !== input.templateId || String(liveTemplate.account_id) !== metaId)
        throw new Error("Vorlage gehoert nicht zum Werbekonto.");
      selectedTemplate = {
        id: input.templateId, name: String(liveTemplate.name ?? selectedTemplate?.name ?? input.templateId),
        campaignId: String(liveTemplate.campaign_id ?? ""), raw: liveTemplate
      };
    }
  }
  if (!campaign || !selectedTemplate)
    throw new Error("Die gespeicherte Kampagne oder das Referenz-Adset ist nicht mehr verfuegbar.");
  const template: Record<string, unknown> = {
    ...selectedTemplate.raw,
    id: selectedTemplate.id,
    name: selectedTemplate.name,
    account_id: metaId
  };
  if (campaign.status !== "ACTIVE")
    throw new Error("Die Kampagne ist nicht mehr aktiv. Bitte eine aktive Kampagne auswaehlen.");
  const templateDestinationMode = detectTemplateDestinationMode(template);
  const destinationMode: BatchDestinationMode = input.destinationMode ?? templateDestinationMode;
  // Lead-form launches have no website URL, so copy is validated against the resolved destination.
  validateCopy(input.copy, destinationMode);
  input = { ...input, copy: normalizeBatchCopy(input.copy) };
  if (destinationMode === "ON_AD" && !isLeadCampaignObjective(campaign.objective))
    throw new Error("Meta Lead-Formulare werden nur in Lead-Kampagnen (OUTCOME_LEADS) unterstuetzt.");
  const websiteConversion = destinationMode === "WEBSITE" && templateDestinationMode === "ON_AD"
    ? await resolveWebsiteConversion(account.meta_account_id, stored.templates) : null;
  const media = await listBatchMedia(input.folderId, clientId);
  const files = validateGroups(input.groups, media.files);
  const oversized = files.find(exceedsOriginalImageLimit);
  if (oversized)
    throw new Error(`Bitte das Bild mit maximal 28 MB und 100 Megapixeln exportieren. HerbAds skaliert nicht. Datei: ${oversized.path}`);
  const sourceGroups = planVideoCrops(input.groups, files);
  if (sourceGroups.some((group) => group.videoCrops && files.some((f) =>
    f.id === group.storyFileId && f.size > maxCropSourceBytes)))
    throw new Error("Für den Videozuschnitt sind maximal 256 MB möglich. Bitte ein Feed-Video zuordnen oder das Original wählen.");
  input = { ...input, groups: expandBatchDescriptionVariants(sourceGroups, input.copy) };
  validateLaunchActivation(input.activate, campaign, input.activationBudget);
  const adsetPayload = buildAdSetPayload(input.name, campaign, template, input.settings, account.currency,
    { destinationMode, pageId: input.copy.pageId, websiteConversion });
  input = { ...input, settings: { ...input.settings, placements: input.settings.placements ?? defaultPlacements } };
  if (input.productExtension && !supportsProductExtension(campaign.objective, adsetPayload.destination_type))
    throw new Error("Katalogartikel benoetigen eine Sales- oder Traffic-Kampagne mit Website-Ziel.");
  await validateLiveBatchProductExtension(account.meta_account_id, input.productExtension);
  let creativeDestination: NonNullable<BatchLaunchPayload["creativeDestination"]>;
  if (adsetPayload.destination_type === "ON_AD") {
    const explicitFormId = input.leadFormId?.trim() || undefined;
    const leadFormId = explicitFormId ??
      (variantSource?.state.adsetId === input.templateId && variantSource.payload.creativeDestination?.type === "ON_AD"
        ? variantSource.payload.creativeDestination.leadFormId : await getLiveBatchLeadFormId(selectedTemplate.id));
    if (typeof leadFormId !== "string" || !/^\d+$/.test(leadFormId)) throw new Error("Ungueltiges Meta Lead-Formular.");
    if (explicitFormId && process.env.META_SYSTEM_USER_ACCESS_TOKEN?.trim())
      await validateLiveBatchLeadForm(account.meta_account_id, input.copy.pageId, leadFormId,
        { accountId: account.id, templateId: selectedTemplate.id });
    input = { ...input, destinationMode: "ON_AD", leadFormId };
    creativeDestination = { type: "ON_AD", leadFormId };
  } else {
    input = { ...input, destinationMode: "WEBSITE", leadFormId: undefined };
    creativeDestination = { type: "WEBSITE" };
  }
  const payload: BatchLaunchPayload = {
    sourceGroups,
    input,
    files,
    metaAccountId: account.meta_account_id,
    campaign,
    adsetPayload,
    creativeDestination,
    descriptionVariantsExpanded: true
  };
  const db = createSupabaseServiceRoleClient();
  if (input.sourceJobId) {
    const { data, error } = await db.rpc("create_batch_launch_variant", {
      p_client_id: clientId, p_account_id: account.id, p_folder_id: input.folderId,
      p_campaign_id: input.campaignId, p_source_job_id: input.sourceJobId, p_request_id: input.requestId,
      p_base_name: input.name, p_label: input.variantLabel?.trim() || null, p_payload: payload
    }).single();
    if (error) throw new Error(error.message);
    if (!process.env.VITEST) expireCacheTags(...BATCH_CACHE_TAGS);
    return mapLaunchJob(data as BatchLaunchJobRow);
  }
  const { data, error } = await db
    .from("batch_launch_jobs")
    .insert({
      client_id: clientId,
      ad_account_id: account.id,
      drive_folder_id: input.folderId,
      meta_campaign_id: input.campaignId,
      queue_enabled: true,
      name: input.name,
      payload,
      state: { media: {}, ads: {}, step: "validation", validated: false }
    })
    .select("*")
    .single();
  if (error?.code === "23505") {
    const existing = await db
      .from("batch_launch_jobs")
      .select("*")
      .eq("client_id", clientId)
      .eq("ad_account_id", account.id)
      .eq("drive_folder_id", input.folderId)
      .eq("meta_campaign_id", input.campaignId)
      .eq("variant_number", 1)
      .order("created_at", { ascending: false })
      .limit(1000);
    if (existing.error) throw new Error(existing.error.message);
    const blocking = (existing.data as BatchLaunchJobRow[]).find(
      (row) => !canRestartBatch(row, Boolean(row.lease_token))
    );
    if (!blocking) throw new Error("Der Upload-Status hat sich geaendert. Bitte erneut versuchen.");
    return mapLaunchJob(blocking);
  }
  if (error) throw new Error(error.message);
  if (!process.env.VITEST) expireCacheTags(...BATCH_CACHE_TAGS);
  return mapLaunchJob(data as BatchLaunchJobRow);
}

export async function getBatchLaunchJob(clientId: string, jobId: string) {
  const { data, error } = await createSupabaseServiceRoleClient()
    .from("batch_launch_jobs")
    .select("*")
    .eq("client_id", clientId)
    .eq("id", jobId)
    .single();
  if (error) throw new Error(error.message);
  return data as BatchLaunchJobRow;
}

function completeBatchTemplate(raw?: Record<string, unknown>) {
  return Boolean(raw && typeof raw.optimization_goal === "string" && raw.optimization_goal.trim() &&
    typeof raw.billing_event === "string" && raw.billing_event.trim() &&
    raw.targeting && typeof raw.targeting === "object" && !Array.isArray(raw.targeting) && Object.keys(raw.targeting).length &&
    // Synced adsets often lack destination_type; without it a lead-form template would silently become WEBSITE.
    typeof raw.destination_type === "string" && raw.destination_type.trim());
}

function assertVariantSource(row: BatchLaunchJobRow, folderId: string, accountId = row.ad_account_id) {
  if (row.drive_folder_id !== folderId || row.ad_account_id !== accountId || row.status !== "completed" ||
      row.lease_token || !row.state.adsetId)
    throw new Error("Nur abgeschlossene Uploads dieses Batches und Werbekontos koennen als Vorlage dienen.");
}

function variantTemplate(source: BatchLaunchJobRow): BatchTemplate {
  return {
    id: source.state.adsetId!, name: source.name, campaignId: source.meta_campaign_id,
    raw: { ...source.payload.adsetPayload, id: source.state.adsetId,
      account_id: source.payload.metaAccountId.replace(/^act_/, ""), campaign_id: source.meta_campaign_id }
  };
}

export async function getBatchLaunchByRequest(clientId: string, requestId: string) {
  if (!isBatchUuid(requestId)) throw new Error("Ungueltiger Erstellungsschluessel.");
  const { data, error } = await createSupabaseServiceRoleClient().from("batch_launch_jobs")
    .select("*").eq("client_id", clientId).eq("request_id", requestId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as BatchLaunchJobRow | null;
}

export async function getBatchVariantDraft(clientId: string, folderId: string, sourceJobId: string, requestId: string): Promise<BatchVariantDraft> {
  if (!isBatchUuid(sourceJobId) || !isBatchUuid(requestId)) throw new Error("Ungueltige Versionsvorlage.");
  const source = await getBatchLaunchJob(clientId, sourceJobId);
  assertVariantSource(source, folderId);
  await launchFolder(clientId, folderId);
  const { data, error } = await createSupabaseServiceRoleClient().from("batch_launch_jobs")
    .select("variant_number").eq("client_id", clientId).eq("ad_account_id", source.ad_account_id)
    .eq("drive_folder_id", folderId).order("variant_number", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return {
    sourceJobId, sourceName: source.name, requestId, nextVersion: (data?.variant_number ?? 1) + 1,
    accountId: source.ad_account_id, folderId,
    campaignId: source.payload.input.campaignId, templateId: source.state.adsetId!, template: variantTemplate(source),
    settings: source.payload.input.settings, copy: normalizeBatchCopy(source.payload.input.copy),
    productExtension: source.payload.input.productExtension,
    aiDisclosure: source.payload.input.aiDisclosure,
    originalMediaOnly: source.payload.input.originalMediaOnly,
    ...savedDestination(source.payload),
    groups: source.payload.sourceGroups ?? originalBatchGroups(source.payload.input.groups, Boolean(source.payload.descriptionVariantsExpanded)),
    files: source.payload.files
  };
}
