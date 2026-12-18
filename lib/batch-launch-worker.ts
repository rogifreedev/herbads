import "server-only";
import { randomUUID } from "node:crypto";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/service-role";
import { getBatchLaunchJob, mapLaunchJob, type BatchLaunchJobRow } from "@/lib/batch-launch";
import { downloadBatchMedia } from "@/lib/batch-launch-drive";
import { isRetryableDriveDownloadError } from "@/lib/batch-drive-download";
import { prepareBatchImage } from "@/lib/batch-image-upload";
import { allowsFacebookFeed, isSingleVerticalVideo, videoCropFormats } from "@/lib/batch-placements";
import { withCroppedVideo } from "@/lib/batch-video-crop";
import { legacyPreviewIds } from "@/lib/batch-video-previews";
import type { BatchUploadedMedia } from "@/lib/batch-launch-types";
import { ORIGINAL_MEDIA_FIELDS, verifyOriginalMedia, verifyVideoCrops, type OriginalMediaReadback } from "@/lib/batch-original-media";
import {
  buildCreativePayload,
  expandBatchDescriptionVariants,
  extractLeadFormIdFromCreative,
  isLeadCampaignObjective,
  normalizeBatchPlacements,
  squareCropForFeed,
  validateLaunchActivation
} from "@/lib/batch-launch-plan";
import { AI_DISCLOSURE_CREATIVE_FIELDS, hasAiDisclosure, type MetaAiDisclosureCreative } from "@/lib/batch-ai-disclosure";
import { validateBatchIdentity } from "@/lib/batch-launch-identities";
import { getLiveBatchIdentities } from "@/lib/meta/batch-identities";
import { validateLiveBatchProductExtension } from "@/lib/meta/batch-catalogs";
import { CATALOG_CREATIVE_FIELDS, inspectProductExtensionCreative, supportsProductExtension, type MetaProductExtensionCreative } from "@/lib/batch-product-extension";
import {
  BATCH_CAMPAIGN_FIELDS,
  BATCH_TEMPLATE_FIELDS,
  isMetaRateLimitError,
  mapBatchCampaign,
  MetaLaunchError,
  metaLaunchRequest
} from "@/lib/meta/batch-launch";
import { BATCH_CACHE_TAGS, revalidateCacheTags } from "@/lib/cache-tags";

function prepareTargeting(adset: Record<string, unknown>, campaign: Record<string, unknown>) {
  const targeting = adset.targeting as Record<string, unknown> | undefined;
  if (!targeting) return;
  normalizeBatchPlacements(targeting);

  // v27 opts eligible Sales campaigns into device expansion when the flag is
  // missing. Keep existing manual restrictions and any explicit expansion choice.
  if (campaign.objective !== "OUTCOME_SALES" || adset.destination_type !== "WEBSITE") return;
  const categories = campaign.special_ad_categories;
  if (Array.isArray(categories) && categories.some((category) => category !== "NONE")) return;
  if (![targeting.user_os, targeting.user_device].some((list) => Array.isArray(list) && list.length)) return;
  const automation = targeting.targeting_automation as Record<string, unknown> | undefined;
  const settings = automation?.individual_setting as Record<string, unknown> | undefined;
  if (settings?.device == null) {
    targeting.targeting_automation = { ...automation, individual_setting: { ...settings, device: 0 } };
  }
}

function createdId(result: { id?: string }) {
  if (!result.id || !/^\d+$/.test(result.id))
    throw new MetaLaunchError("Meta hat keine eindeutige Objekt-ID zurueckgegeben.", true);
  return result.id;
}

function rateLimitRetryAfter(attempts: number) {
  const minutes = Math.min(60, 5 * 2 ** Math.max(0, attempts));
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

export async function processBatchLaunch(clientId: string, jobId: string, queueToken: string) {
  const db = createSupabaseServiceRoleClient();
  const token = randomUUID();
  const current = await getBatchLaunchJob(clientId, jobId);
  if (["completed", "review", "paused", "cancelled", "failed"].includes(current.status)) return mapLaunchJob(current);
  const { data: claimed, error: claimError } = await db
    .rpc("claim_batch_upload_step", {
      p_client_id: clientId,
      p_job_id: jobId,
      p_queue_token: queueToken,
      p_token: token
    })
    .maybeSingle();
  if (claimError) throw new Error(claimError.message);
  if (!claimed) return mapLaunchJob(await getBatchLaunchJob(clientId, jobId));
  const job = claimed as BatchLaunchJobRow;
  const { state, payload } = job;
  const { input, files, metaAccountId } = payload;

  async function persist(release = false) {
    const { error, data } = await db.rpc("persist_batch_upload_step", {
      p_client_id: clientId,
      p_job_id: job.id,
      p_token: token,
      p_state: state,
      p_status: job.status,
      p_error: job.error,
      p_release: release
    });
    if (error || !data) throw new Error("Upload-Fortschritt konnte nicht gespeichert werden.");
  }

  async function createObject(operation: string, path: string, values: Record<string, unknown> | FormData) {
    state.inFlight = operation;
    await persist();
    const result = values instanceof FormData
      ? await metaLaunchRequest<{ id: string }>(path, values, true)
      : await metaLaunchRequest<{ id: string }>(path, values);
    return createdId(result);
  }

  async function extendCropLeases() {
    // Both initial leases last 180s. Only extend leases that we still own.
    // On success the usual persist/release calls clear them immediately.
    const lease_until = new Date(Date.now() + 320_000).toISOString();
    const queue = await db.from("batch_upload_runtime").update({ lease_until })
      .eq("singleton", true).eq("lease_token", queueToken).select("singleton").single();
    if (queue.error || !queue.data) throw new Error("Die Upload-Warteschlange konnte nicht reserviert werden.");
    const step = await db.from("batch_launch_jobs").update({ lease_until })
      .eq("client_id", clientId).eq("id", jobId).eq("lease_token", token).select("id").single();
    if (step.error || !step.data) throw new Error("Der Upload konnte nicht für den Videozuschnitt reserviert werden.");
  }

  async function pollVideo(media: BatchUploadedMedia, name: string) {
    state.step = "processing";
    const result = await metaLaunchRequest<{
      status?: { video_status?: string };
      picture?: string;
      thumbnails?: { data: { uri: string; is_preferred?: boolean }[] };
    }>(`${media.videoId}?fields=status,picture,thumbnails{uri,is_preferred}`);
    if (result.status?.video_status === "error")
      throw new Error(`Meta konnte das Video ${name} nicht verarbeiten.`);
    if (result.status?.video_status === "ready") {
      media.thumbnailUrl = result.thumbnails?.data.find((thumb) => thumb.is_preferred)?.uri ??
        result.thumbnails?.data[0]?.uri ?? result.picture;
      media.ready = Boolean(media.thumbnailUrl);
      if (media.ready) state.step = "upload";
    }
    if (!media.ready && media.finishedAt && Date.now() - Date.parse(media.finishedAt) > 30 * 60000)
      throw new Error(`Video ${name} ist bei Meta noch nicht bereit. Bitte spaeter fortsetzen.`);
  }

  async function ensureCreatedAdsetPaused(adsetId: string, checkVideoFeed: boolean) {
    // Reuse the pre-write status check for resumed crops. A separate ads list
    // request before encoding was rate limited and could go stale during upload.
    const fields = checkVideoFeed ? "status,targeting" : "status";
    const extra = state.checkEmptyBeforeFirstAd ? ",account_id,ads.limit(1).summary(total_count){id}" : "";
    const parent = await metaLaunchRequest<{
      status?: string; targeting?: Record<string, unknown>; account_id?: string;
      ads?: { data?: { id: string }[]; summary?: { total_count?: number } };
    }>(`${adsetId}?fields=${fields}${extra}`);
    if (state.checkEmptyBeforeFirstAd && (parent.status !== "PAUSED" ||
        String(parent.account_id) !== metaAccountId.replace(/^act_/, "") ||
        !Array.isArray(parent.ads?.data) || parent.ads.data.length || (parent.ads.summary?.total_count ?? 0) !== 0))
      throw new Error("Vor der ersten Anzeige muss das fortgesetzte Adset im gewählten Konto pausiert und leer sein. Bitte in Meta prüfen.");
    if (parent.status === "PAUSED") {
      if (checkVideoFeed && (!parent.targeting || !allowsFacebookFeed(parent.targeting)))
        throw new Error("Meta bestätigt den Facebook-Feed für das einzelne 9:16-Video nicht. Das Adset bleibt pausiert. Bitte die Platzierungen prüfen.");
      return true;
    }
    if (parent.status === "ACTIVE") {
      const paused = await metaLaunchRequest<{ success?: boolean }>(adsetId, { status: "PAUSED" });
      if (!paused.success) throw new Error("Meta hat das Pausieren des neuen Adsets nicht bestaetigt.");
      state.step = "pausing";
      return false;
    }
    throw new Error(
      `Das neue Adset ist nicht als pausiert bestaetigt (Meta-Status: ${parent.status ?? "unbekannt"}). Anzeigenerstellung angehalten; bitte den Status in Meta pruefen.`
    );
  }

  try {
    if (!state.inFlight && !payload.descriptionVariantsExpanded) {
      const groups = expandBatchDescriptionVariants(input.groups, input.copy);
      if (groups.length !== input.groups.length) {
        if (
          state.activationStarted ||
          state.activated ||
          state.savedAdIds?.length ||
          Object.values(state.ads).some((ad) => ad.creativeId || ad.adId)
        )
          throw new Error(
            "Beschreibungsvarianten koennen nicht automatisch umgestellt werden, weil bereits Meta-Objekte erstellt wurden. Bitte den Upload zuerst pruefen."
          );
        const expanded = {
          ...payload,
          input: { ...input, groups },
          descriptionVariantsExpanded: true
        };
        // Upgrade only under the claimed job lease, before the first creative write; existing media stay untouched.
        const { data, error } = await db
          .from("batch_launch_jobs")
          .update({ payload: expanded })
          .eq("client_id", clientId)
          .eq("id", job.id)
          .eq("lease_token", token)
          .select("id")
          .single();
        if (error || !data) throw new Error("Anzeigenvarianten konnten nicht gespeichert werden.");
        input.groups = groups;
        payload.descriptionVariantsExpanded = true;
      }
    }
    // A previous worker may have died after Meta created an object but before its ID was saved.
    if (state.inFlight) {
      job.status = "review";
      job.error =
        "Ein Erstellungsschritt wurde unterbrochen. Bitte das Adset und die bereits erstellten Anzeigen in Meta pruefen; es werden keine Duplikate automatisch angelegt.";
    } else if (!state.validated) {
      state.step = "validation";
      const [rawCampaign, template, identities] = await Promise.all([
        metaLaunchRequest<Record<string, unknown>>(`${input.campaignId}?fields=${BATCH_CAMPAIGN_FIELDS}`),
        metaLaunchRequest<Record<string, unknown>>(`${input.templateId}?fields=${BATCH_TEMPLATE_FIELDS}`),
        getLiveBatchIdentities(metaAccountId)
      ]);
      const metaId = metaAccountId.replace(/^act_/, "");
      if (String(rawCampaign.account_id) !== metaId || String(template.account_id) !== metaId)
        throw new Error("Kampagne oder Vorlage gehoert nicht zum Werbekonto.");
      if (rawCampaign.status !== "ACTIVE")
        throw new Error("Die Kampagne ist nicht mehr aktiv. Bitte eine aktive Kampagne auswaehlen.");
      validateBatchIdentity(input.copy, identities);
      if (payload.creativeDestination?.type === "ON_AD" || payload.adsetPayload.destination_type === "ON_AD") {
        if (!isLeadCampaignObjective(rawCampaign.objective))
          throw new Error("Meta Lead-Formulare werden nur in Lead-Kampagnen (OUTCOME_LEADS) unterstuetzt.");
        if (payload.creativeDestination?.type !== "ON_AD" || !/^\d+$/.test(String(payload.creativeDestination.leadFormId ?? "")))
          throw new Error("Fuer dieses Lead-Formular-Adset fehlt eine gueltige Meta Lead-Formular-ID.");
        const promoted = payload.adsetPayload.promoted_object as Record<string, unknown> | undefined;
        if (payload.adsetPayload.destination_type !== "ON_AD" || payload.adsetPayload.optimization_goal !== "LEAD_GENERATION" ||
            String(promoted?.page_id ?? "") !== input.copy.pageId)
          throw new Error("Das Lead-Formular-Adset ist unvollstaendig (Ziel ON_AD, Optimierung LEAD_GENERATION und Facebook-Seite muessen uebereinstimmen). Bitte den Upload neu erstellen.");
      }
      if (input.productExtension && !supportsProductExtension(String(rawCampaign.objective), payload.adsetPayload.destination_type))
        throw new Error("Katalogartikel benoetigen eine Sales- oder Traffic-Kampagne mit Website-Ziel.");
      await validateLiveBatchProductExtension(metaAccountId, input.productExtension);
      const campaign = mapBatchCampaign(rawCampaign);
      validateLaunchActivation(input.activate, campaign, input.activationBudget);
      const adsetPayload = structuredClone(payload.adsetPayload);
      prepareTargeting(adsetPayload, rawCampaign);
      if (campaign.dailyBudget || campaign.lifetimeBudget) {
        for (const field of ["daily_budget", "lifetime_budget", "bid_strategy", "bid_amount"]) delete adsetPayload[field];
      } else if (!(Number(adsetPayload.daily_budget) > 0 || Number(adsetPayload.lifetime_budget) > 0)) {
        throw new Error("Die Kampagne hat kein Kampagnenbudget mehr. Bitte die Einstellungen neu laden und ein Adset-Budget bestaetigen.");
      }
      if (JSON.stringify(adsetPayload) !== JSON.stringify(payload.adsetPayload) ||
          JSON.stringify(campaign) !== JSON.stringify(payload.campaign)) {
        // Creation must use exactly the budget and targeting submitted for validation.
        const prepared = { ...payload, campaign, adsetPayload };
        const { data, error } = await db.from("batch_launch_jobs").update({ payload: prepared })
          .eq("client_id", clientId).eq("id", job.id).eq("lease_token", token).select("id").single();
        if (error || !data) throw new Error("Die aktuellen Kampagnen-Budgeteinstellungen konnten nicht gespeichert werden.");
        payload.campaign = campaign;
        payload.adsetPayload = adsetPayload;
      }
      await metaLaunchRequest(`${metaAccountId}/adsets`, {
        ...payload.adsetPayload,
        execution_options: ["validate_only"]
      });
      state.validated = true;
      state.step = "adset";
    } else if (!state.adsetId) {
      state.step = "adset";
      state.adsetId = await createObject("adset", `${metaAccountId}/adsets`, payload.adsetPayload);
      delete state.inFlight;
    } else {
      const nextFile = files.find((file) => {
        const media = state.media[file.id];
        return file.kind === "image" ? !media?.imageHash : !media?.ready;
      });
      if (nextFile) {
        state.step = "upload";
        const media = (state.media[nextFile.id] ??= {});
        if (nextFile.kind === "image") {
          const image = await prepareBatchImage(nextFile, clientId, input.originalMediaOnly === undefined);
          const result = await metaLaunchRequest<{ images?: Record<string, {
            hash?: string; width?: number; height?: number; original_width?: number; original_height?: number
          }> }>(
            `${metaAccountId}/adimages`,
            { bytes: image.bytes.toString("base64"), name: image.name }
          );
          const asset = Object.values(result.images ?? {})[0];
          if (!asset?.hash) throw new Error("Meta hat keinen Bild-Hash geliefert.");
          if (input.originalMediaOnly && (
            [asset.width, asset.original_width].some((n) => n != null && Number(n) !== image.size.width) ||
            [asset.height, asset.original_height].some((n) => n != null && Number(n) !== image.size.height)
          )) throw new Error(`Meta meldet eine abweichende Bildgröße für ${nextFile.name}. Upload angehalten.`);
          media.imageHash = asset.hash;
          media.imageSize = image.size;
        } else if (!media.videoId) {
          const result = await metaLaunchRequest<{
            video_id: string;
            upload_session_id: string;
            start_offset: string;
            end_offset: string;
          }>(`${metaAccountId}/advideos`, { upload_phase: "start", file_size: nextFile.size }, true);
          if (!result.video_id || !result.upload_session_id)
            throw new Error("Meta konnte den Video-Upload nicht starten.");
          media.videoId = result.video_id;
          media.uploadSessionId = result.upload_session_id;
          media.startOffset = Number(result.start_offset);
          media.endOffset = Number(result.end_offset);
        } else if (media.startOffset !== media.endOffset) {
          const bytes = await downloadBatchMedia(nextFile, media.startOffset!, media.endOffset!, clientId);
          const form = new FormData();
          form.set("upload_phase", "transfer");
          form.set("upload_session_id", media.uploadSessionId!);
          form.set("start_offset", String(media.startOffset));
          form.set("video_file_chunk", new Blob([new Uint8Array(bytes)], { type: nextFile.mimeType }), nextFile.name);
          try {
            const result = await metaLaunchRequest<{ start_offset: string; end_offset: string }>(
              `${metaAccountId}/advideos`,
              form,
              true
            );
            media.startOffset = Number(result.start_offset);
            media.endOffset = Number(result.end_offset);
          } catch (error) {
            const offsets =
              error instanceof MetaLaunchError && error.details?.error_subcode === 1363037
                ? (error.details.error_data as { start_offset?: string; end_offset?: string } | undefined)
                : undefined;
            if (!offsets?.start_offset || !offsets.end_offset) throw error;
            media.startOffset = Number(offsets.start_offset);
            media.endOffset = Number(offsets.end_offset);
          }
        } else if (!media.finished) {
          const result = await metaLaunchRequest<{ success: boolean }>(
            `${metaAccountId}/advideos`,
            { upload_phase: "finish", upload_session_id: media.uploadSessionId, title: nextFile.name },
            true
          );
          if (!result.success) throw new Error("Meta konnte den Video-Upload nicht abschliessen.");
          media.finished = true;
          media.finishedAt = new Date().toISOString();
        } else {
          await pollVideo(media, nextFile.name);
        }
      } else {
        const group = input.groups.find((item) => !state.ads[item.id]?.adId ||
          ((input.originalMediaOnly || item.videoCrops) && !state.ads[item.id]?.originalMediaVerified) ||
          (input.productExtension && state.ads[item.id]?.catalogVerifiedFormat !== "SA_COLLECTION") ||
          (input.aiDisclosure && !state.ads[item.id]?.aiDisclosureVerified) ||
          (payload.creativeDestination?.type === "ON_AD" && !state.ads[item.id]?.leadFormVerified));
        if (group) {
          const ad = (state.ads[group.id] ??= {});
          // Store each derived ID on the Drive source so retries and description variants share it.
          const source = group.videoCrops && files.find((file) => file.id === group.storyFileId);
          const crops = source && (state.media[source.id].videoCrops ??= {});
          const format = crops && (videoCropFormats.find((key) => !crops[key]?.videoId) ??
            videoCropFormats.find((key) => !crops[key]?.ready));
          if (source && crops && format && group.videoCrops) {
            const existing = crops[format];
            if (existing?.videoId) {
              await pollVideo(existing, source.name);
            } else {
              if (existing && !Object.values(state.ads).some((item) => item.adId))
                state.checkEmptyBeforeFirstAd = true;
              state.step = "upload";
              await extendCropLeases();
              const crop = (crops[format] ??= {});
              crop.videoId = await withCroppedVideo(source, format, group.videoCrops[format], clientId, (blob, name) => {
                const form = new FormData();
                form.set("source", blob, name);
                form.set("title", name);
                return createObject(`video:${source.id}:${format}`, `${metaAccountId}/advideos`, form);
              });
              crop.finishedAt = new Date().toISOString();
            }
          } else if (!ad.creativeId) {
            state.step = "creative";
            if (source) state.media[source.id].uploadBoundLabels = true;
            ad.creativeId = await createObject(
              `creative:${group.id}`,
              `${metaAccountId}/adcreatives`,
              buildCreativePayload(group, files, state.media, input.copy, payload.creativeDestination, input.productExtension, input.aiDisclosure, input.originalMediaOnly === true)
            );
          } else {
            state.step = "ad";
            let checked: (OriginalMediaReadback & MetaAiDisclosureCreative) | undefined;
            if ((input.originalMediaOnly || group.videoCrops) && !ad.originalMediaVerified) {
              const fields = ORIGINAL_MEDIA_FIELDS + (input.aiDisclosure ? ",generative_asset_spec" : "");
              checked = await metaLaunchRequest<OriginalMediaReadback & MetaAiDisclosureCreative>(
                `${ad.creativeId}?fields=${fields}`
              );
              const feed = files.find((file) => file.id === group.feedFileId);
              const crop = feed && squareCropForFeed(feed, group.squareCropPosition, state.media[feed.id].imageSize);
              if (checked.id !== ad.creativeId) throw new Error("Meta hat das erstellte Creative nicht bestätigt.");
              const previews = source ? await legacyPreviewIds(checked, state.media[source.id]) : undefined;
              if (input.originalMediaOnly) verifyOriginalMedia(checked, ad.creativeId, group, state.media, crop, previews);
              else if (source) verifyVideoCrops(checked, state.media[source.id], previews);
              ad.originalMediaVerified = true;
            }
            if (input.aiDisclosure && !ad.aiDisclosureVerified) {
              const creative = checked ?? await metaLaunchRequest<MetaAiDisclosureCreative>(
                `${ad.creativeId}?fields=${AI_DISCLOSURE_CREATIVE_FIELDS}`
              );
              if (!hasAiDisclosure(creative))
                throw new Error("Meta hat die KI-Medienkennzeichnung nicht bestaetigt. Anzeigenerstellung angehalten; bitte die Kennzeichnung in Meta pruefen.");
              ad.aiDisclosureVerified = true;
            }
            if (input.productExtension && ad.catalogVerifiedFormat !== "SA_COLLECTION") {
              const creative = await metaLaunchRequest<MetaProductExtensionCreative>(
                `${ad.creativeId}?fields=${CATALOG_CREATIVE_FIELDS}`
              );
              if (!inspectProductExtensionCreative(creative, input.productExtension).matches)
                throw new Error("Meta hat die Collection mit dem gewaehlten Produktset ohne Carousel nicht bestaetigt. Anzeigenerstellung angehalten; bitte die Katalog- und Formateinstellungen pruefen.");
              ad.catalogVerified = true;
              ad.catalogVerifiedFormat = "SA_COLLECTION";
            }
            if (payload.creativeDestination?.type === "ON_AD" && !ad.leadFormVerified) {
              // Never create an ad unless Meta confirms the creative opens the selected Instant Form.
              const creative = checked ?? await metaLaunchRequest<Record<string, unknown>>(
                `${ad.creativeId}?fields=id,object_story_spec,asset_feed_spec`
              );
              if (extractLeadFormIdFromCreative(creative) !== payload.creativeDestination.leadFormId)
                throw new Error("Meta hat das ausgewaehlte Lead-Formular fuer das Creative nicht bestaetigt. Anzeigenerstellung angehalten; bitte das Formular und Creative in Meta pruefen.");
              ad.leadFormVerified = true;
            }
            const checkVideoFeed = input.settings.placements?.mode === "advantage" &&
              isSingleVerticalVideo(group, files.find((file) => file.id === group.storyFileId));
            if (!ad.adId && await ensureCreatedAdsetPaused(state.adsetId!, checkVideoFeed)) {
              ad.adId = await createObject(`ad:${group.id}`, `${metaAccountId}/ads`, {
                name: group.name,
                adset_id: state.adsetId,
                creative: { creative_id: ad.creativeId },
                status: "ACTIVE"
              });
              ad.activated = true;
              delete state.checkEmptyBeforeFirstAd;
            }
          }
          delete state.inFlight;
        } else if (input.activate && !state.activated) {
          state.step = "activate";
          const nextAd = input.groups.map((item) => state.ads[item.id]).find((ad) => !ad.activated);
          if (nextAd) {
            // Resume older jobs whose ads were originally created paused.
            const result = await metaLaunchRequest<{ success: boolean }>(nextAd.adId!, { status: "ACTIVE" });
            if (!result.success) throw new Error("Meta hat die Anzeigen-Aktivierung nicht bestaetigt.");
            nextAd.activated = true;
          } else {
            const campaign = await metaLaunchRequest<{
              status: string;
              daily_budget?: string;
              lifetime_budget?: string;
            }>(`${input.campaignId}?fields=status,daily_budget,lifetime_budget`);
            if (campaign.status !== "ACTIVE")
              throw new Error(
                "Die Zielkampagne ist nicht aktiv. Aktivierung angehalten; die Kampagne wird nicht automatisch aktiviert. Bitte den Status in Meta pruefen."
              );
            if (
              Number(campaign.daily_budget ?? 0) !== payload.campaign.dailyBudget ||
              Number(campaign.lifetime_budget ?? 0) !== payload.campaign.lifetimeBudget
            )
              throw new Error(
                "Das Kampagnenbudget wurde waehrend des Uploads geaendert. Aktivierung angehalten; bitte das Budget in Meta pruefen."
              );
            // Persist before the spend-enabling write; status updates on this known ID are safe to retry.
            state.activationStarted = true;
            await persist();
            const result = await metaLaunchRequest<{ success: boolean }>(state.adsetId, { status: "ACTIVE" });
            if (!result.success)
              throw new Error("Meta hat die Adset-Aktivierung nicht bestaetigt. Bitte den Status in Meta pruefen.");
            state.activated = true;
          }
        } else {
          state.step = "saving";
          if (await storeCreatedBatch(job)) {
            state.step = "done";
            job.status = "completed";
            revalidateCacheTags(...BATCH_CACHE_TAGS);
          }
        }
      }
    }
  } catch (error) {
    const metaRateLimit = isMetaRateLimitError(error);
    const driveRateLimit = isRetryableDriveDownloadError(error);
    if (metaRateLimit || driveRateLimit) {
      delete state.inFlight;
      const retryAfter = rateLimitRetryAfter(job.retry_count ?? 0);
      const provider = metaRateLimit ? "Meta" : "Google Drive";
      const message = `${provider} begrenzt derzeit die Anfragen. Automatischer neuer Versuch ab ${new Intl.DateTimeFormat("de-DE", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "Europe/Berlin"
      }).format(new Date(retryAfter))}.`;
      const deferred = await db.rpc("defer_batch_upload_step", {
        p_client_id: clientId,
        p_job_id: job.id,
        p_token: token,
        p_state: state,
        p_error: message,
        p_retry_after: retryAfter
      });
      if (deferred.error || !deferred.data) throw new Error("Upload konnte nicht erneut eingeplant werden.");
      return mapLaunchJob(await getBatchLaunchJob(clientId, jobId));
    }
    const ambiguous = Boolean(state.inFlight) && (!(error instanceof MetaLaunchError) || error.uncertain);
    job.status = ambiguous ? "review" : "failed";
    job.error = error instanceof Error ? error.message : "Batch-Erstellung fehlgeschlagen.";
    if (!ambiguous) delete state.inFlight;
  }
  await persist(true);
  return mapLaunchJob(await getBatchLaunchJob(clientId, jobId));
}

async function storeCreatedBatch(job: BatchLaunchJobRow) {
  const db = createSupabaseServiceRoleClient();
  const { payload, state, client_id: clientId, ad_account_id: accountId } = job;
  const { input, campaign } = payload;
  const status = state.activated ? "ACTIVE" : "PAUSED";
  const campaignResult = await db
    .from("meta_campaigns")
    .upsert(
      {
        client_id: clientId,
        ad_account_id: accountId,
        meta_campaign_id: campaign.id,
        name: campaign.name,
        objective: campaign.objective,
        status: campaign.status
      },
      { onConflict: "ad_account_id,meta_campaign_id" }
    )
    .select("id")
    .single();
  if (campaignResult.error) throw new Error(campaignResult.error.message);
  const campaignId = campaignResult.data.id;
  const adsetResult = await db
    .from("meta_ad_sets")
    .upsert(
      {
        client_id: clientId,
        ad_account_id: accountId,
        campaign_id: campaignId,
        meta_adset_id: state.adsetId,
        name: input.name,
        status,
        effective_status: status,
        optimization_goal: payload.adsetPayload.optimization_goal,
        billing_event: payload.adsetPayload.billing_event,
        raw: { ...payload.adsetPayload, id: state.adsetId, status }
      },
      { onConflict: "ad_account_id,meta_adset_id" }
    )
    .select("id")
    .single();
  if (adsetResult.error) throw new Error(adsetResult.error.message);
  // Bound the final database writes as well; replays are idempotent upserts.
  state.savedAdIds ??= [];
  for (const group of input.groups.filter((item) => !state.savedAdIds!.includes(item.id)).slice(0, 5)) {
    const external = state.ads[group.id];
    const file = payload.files.find((item) => item.id === (group.feedFileId ?? group.storyFileId))!;
    const media = state.media[file.id];
    const creativeResult = await db
      .from("creatives")
      .upsert(
        {
          client_id: clientId,
          ad_account_id: accountId,
          meta_creative_id: external.creativeId,
          name: group.name,
          creative_type: file.kind,
          title: input.copy.headline,
          body: group.primaryText?.trim() || input.copy.primaryText,
          call_to_action_type: input.copy.callToAction,
          landing_url: input.copy.landingUrl,
          thumbnail_url: media.thumbnailUrl ?? file.thumbnailUrl,
          video_id: media.videoId ?? null,
          raw: buildCreativePayload(group, payload.files, state.media, input.copy, payload.creativeDestination, input.productExtension, input.aiDisclosure, input.originalMediaOnly === true)
        },
        { onConflict: "ad_account_id,meta_creative_id" }
      )
      .select("id")
      .single();
    if (creativeResult.error) throw new Error(creativeResult.error.message);
    const { error } = await db.from("meta_ads").upsert(
      {
        client_id: clientId,
        ad_account_id: accountId,
        campaign_id: campaignId,
        adset_id: adsetResult.data.id,
        creative_id: creativeResult.data.id,
        meta_ad_id: external.adId,
        meta_creative_id: external.creativeId,
        name: group.name,
        status: external.activated ? "ACTIVE" : "PAUSED",
        effective_status: external.activated ? (state.activated ? "ACTIVE" : "ADSET_PAUSED") : "PAUSED"
      },
      { onConflict: "ad_account_id,meta_ad_id" }
    );
    if (error) throw new Error(error.message);
    state.savedAdIds.push(group.id);
  }
  if (state.savedAdIds.length < input.groups.length) return false;
  const { error } = await db
    .from("batch_folder_checks")
    .update({
      status: state.activated ? "live" : "found",
      match_type: "adset",
      match_id: adsetResult.data.id,
      match_name: input.name,
      match_status: status,
      match_effective_status: status,
      match_href: `/clients/${clientId}/adsets/${adsetResult.data.id}`,
      checked_at: new Date().toISOString()
    })
    .eq("client_id", clientId)
    .eq("drive_folder_id", input.folderId);
  if (error) throw new Error(error.message);
  return true;
}
