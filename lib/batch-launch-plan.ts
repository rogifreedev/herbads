import type {
  BatchAdGroup,
  BatchCampaign,
  BatchDestinationMode,
  BatchLaunchCopy,
  BatchLaunchPreset,
  BatchMediaFile,
  BatchProductExtension,
  BatchUploadedMedia
} from "@/lib/batch-launch-types";
import type { BatchTemplate } from "@/lib/batch-launch-types";
import {
  MAX_COPY_VARIANTS,
  copyVariants,
  extractLeadFormIdFromCreative,
  normalizeBatchCopy
} from "@/lib/batch-launch-copy";
import { productExtensionCreativeFields } from "@/lib/batch-product-extension";
import { aiDisclosureCreativeFields } from "@/lib/batch-ai-disclosure";
import { cropLabels, originalCreativeFields } from "@/lib/batch-original-media";
import { applyBatchPlacements, placementIssue } from "@/lib/batch-placements";

export { extractLeadFormIdFromCreative };

const META_ID = /^\d+$/;
const LEAD_FORM_PLACEHOLDER_LINK = "https://fb.me/";

export function isLeadCampaignObjective(objective: unknown): boolean {
  const normalized = String(objective ?? "").trim().toUpperCase();
  return normalized === "OUTCOME_LEADS" || normalized === "LEAD_GENERATION";
}

export function detectTemplateDestinationMode(template?: Record<string, unknown> | null): BatchDestinationMode {
  if (String(template?.destination_type ?? "").trim().toUpperCase() === "ON_AD") return "ON_AD";
  // Meta omits destination_type on many Instant Form adsets; LEAD_GENERATION only exists for on-ad lead forms.
  if (String(template?.optimization_goal ?? "").trim().toUpperCase() === "LEAD_GENERATION") return "ON_AD";
  return "WEBSITE";
}

export function findFallbackWebsiteConversion(
  templates: readonly BatchTemplate[]
): { pixelId: string; customEventType: string } | null {
  let fallback: string | null = null;
  for (const template of templates ?? []) {
    const promoted = template?.raw?.promoted_object as Record<string, unknown> | undefined;
    if (!promoted || typeof promoted !== "object") continue;
    const pixelId = String(promoted.pixel_id ?? "").trim();
    if (!META_ID.test(pixelId)) continue;
    if (String(promoted.custom_event_type ?? "").trim().toUpperCase() === "LEAD")
      return { pixelId, customEventType: "LEAD" };
    fallback ??= pixelId;
  }
  return fallback ? { pixelId: fallback, customEventType: "LEAD" } : null;
}

export function batchAdsetName(folderName: string) {
  return folderName.trim();
}

export function adsetGeography(targeting: unknown) {
  const geo = (targeting as { geo_locations?: Record<string, unknown> } | undefined)?.geo_locations;
  const codes: unknown[] = Array.isArray(geo?.countries) ? [...geo.countries] : [];
  const locations: string[] = [];
  // City/region/ZIP-only targeting has no countries array. Read the country on each included location.
  for (const values of Object.values(geo ?? {})) {
    if (!Array.isArray(values)) continue;
    for (const location of values) {
      if (!location || typeof location !== "object") continue;
      codes.push(location.country);
      const name = location.name ?? location.key;
      if (typeof name !== "string" || !name.trim()) continue;
      const unit = location.distance_unit === "kilometer" ? "km" : location.distance_unit === "mile" ? "mi" : "";
      const radius =
        typeof location.radius === "number" && location.radius > 0 && unit ? ` (${location.radius} ${unit})` : "";
      locations.push(`${name}${radius}`);
    }
  }
  return {
    countries: [
      ...new Set(
        codes
          .filter((code): code is string => typeof code === "string")
          .map((code) => code.trim().toUpperCase())
          .filter((code) => COUNTRY_CODES.includes(code))
      )
    ],
    locations: [...new Set(locations)]
  };
}

export function sameCountrySelection(original: string[], selected: string[]) {
  return (
    original.length > 0 &&
    new Set(original).size === new Set(selected).size &&
    original.every((country) => selected.includes(country))
  );
}

export function adsetLocales(targeting: unknown) {
  const values = (targeting as { locales?: unknown } | undefined)?.locales;
  if (!Array.isArray(values)) return [];
  return [
    ...new Set(
      values
        .filter((value) => typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value)))
        .map(Number)
        .filter((id) => Number.isSafeInteger(id) && id > 0)
    )
  ].map((id) => ({ id, name: String(id) }));
}

const currencyCodes = new Set(Intl.supportedValuesOf("currency"));

export function normalizeBatchCurrency(value: unknown): string | null {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return currencyCodes.has(code) ? code : null;
}

export function batchCurrencyDigits(value: unknown) {
  const currency = normalizeBatchCurrency(value);
  if (!currency)
    throw new Error("Die Kontowaehrung fehlt oder ist ungueltig. Bitte die Kontodaten erneut von Meta laden.");
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

export function settingsFromAdset(template: BatchTemplate | undefined, currency: string) {
  const targeting = template?.raw.targeting;
  const digits = batchCurrencyDigits(currency);
  const budget = Number(template?.raw.daily_budget ?? 0);
  return {
    dailyBudget: Number.isSafeInteger(budget) && budget > 0 ? (budget / 10 ** digits).toFixed(digits) : "",
    countries: adsetGeography(targeting).countries,
    locales: adsetLocales(targeting)
  };
}

export function validateLaunchActivation(
  activate: unknown,
  campaign: BatchCampaign,
  confirmedBudget?: Pick<BatchCampaign, "dailyBudget" | "lifetimeBudget">
) {
  if (activate !== undefined && typeof activate !== "boolean") throw new Error("Ungueltiger Aktivierungsstatus.");
  if (activate && campaign.status !== "ACTIVE")
    throw new Error(
      "Direkte Aktivierung erfordert eine bereits aktive Kampagne. Bestehende Kampagnen werden nicht aktiviert."
    );
  if (
    activate &&
    (!confirmedBudget ||
      confirmedBudget.dailyBudget !== campaign.dailyBudget ||
      confirmedBudget.lifetimeBudget !== campaign.lifetimeBudget)
  )
    throw new Error(
      "Das Kampagnenbudget hat sich geaendert oder wurde nicht bestaetigt. Bitte die Seite neu laden und die Aktivierung erneut bestaetigen."
    );
}

export const MAX_BATCH_FILES = 100;
export const COUNTRY_CODES =
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
    " "
  );

export function mediaPlacement(width: number | null, height: number | null): BatchMediaFile["placement"] {
  if (!width || !height) return "unknown";
  const ratio = width / height;
  if (Math.abs(ratio - 9 / 16) < 0.04) return "story";
  if (Math.abs(ratio - 1) < 0.05 || Math.abs(ratio - 4 / 5) < 0.05) return "feed";
  return "unknown";
}

// Meta's 100x100 key denotes an aspect ratio. Coordinates use the actual upload's pixel grid.
export function squareCropForFeed(
  file: BatchMediaFile | undefined,
  position = 50,
  size?: BatchUploadedMedia["imageSize"]
) {
  if (file?.kind !== "image") return;
  const { width, height } = size ?? file;
  if (!width || !height || height <= width || Math.abs(width - height * 0.8) > 1) return;
  const top = Math.round((height - width) * position / 100);
  return { "100x100": [[0, top], [width, top + width]] };
}

function mediaPathParts(file: BatchMediaFile) {
  // Drive names may contain literal slashes, e.g. v1_9/16. Only the prefix is a folder path.
  if (file.path === file.name) return [file.name];
  if (file.path.endsWith(`/${file.name}`))
    return [...file.path.slice(0, -file.name.length - 1).split("/"), file.name];
  return file.path.split("/");
}

function normalizeMediaParts(parts: string[]) {
  return parts
    .map((part) =>
      part
        .normalize("NFKC")
        .toLowerCase()
        .replace(
          /(?<![\p{L}\p{N}])(?:1[\s_/:x\u00d7-]+1|4[\s_/:x\u00d7-]+5|9[\s_/:x\u00d7-]+16|1080\s*[x\u00d7]\s*(?:1080|1350|1920))(?![\p{L}\p{N}])/gu,
          " "
        )
        .replace(/(?<![\p{L}\p{N}])(?:feed|stories|story|reels|square|portrait)(?![\p{L}\p{N}])/gu, " ")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
    )
    .filter(Boolean)
    .join("/");
}

export function batchMediaScope(file: BatchMediaFile) {
  return normalizeMediaParts(mediaPathParts(file).slice(0, -1));
}

export function batchMediaVersion(file: BatchMediaFile) {
  const name = mediaPathParts(file).at(-1)!.normalize("NFKC");
  return name.match(/(?<![\p{L}\p{N}])v\s*(\d+(?:\.\d+)*)(?![\p{L}\p{N}])/iu)?.[1] ?? null;
}

function motifKey(file: BatchMediaFile) {
  // Keep motif/version numbers and non-format folders; never infer pairs from export order.
  const parts = mediaPathParts(file);
  parts[parts.length - 1] = parts.at(-1)!.replace(/\.(?:jpe?g|png|mp4|mov)$/i, "");
  return normalizeMediaParts(parts);
}

export function groupBatchMedia(files: BatchMediaFile[]): BatchAdGroup[] {
  const buckets = new Map<string, BatchMediaFile[]>();
  for (const file of files) {
    const key = `${file.kind}:${motifKey(file)}`;
    buckets.set(key, [...(buckets.get(key) ?? []), file]);
  }
  return [...buckets.values()].flatMap((bucket) => {
    const feed = bucket.filter((file) => file.placement === "feed");
    const story = bucket.filter((file) => file.placement === "story");
    if (bucket.length === 2 && feed.length === 1 && story.length === 1) {
      return [
        { id: feed[0].id, name: feed[0].name.replace(/\.[^.]+$/, ""), feedFileId: feed[0].id, storyFileId: story[0].id }
      ];
    }
    return bucket.map((file) => ({
      id: file.id,
      name: file.name.replace(/\.[^.]+$/, ""),
      feedFileId: file.placement === "story" ? null : file.id,
      storyFileId: file.placement === "story" ? file.id : null
    }));
  });
}

export function validateGroups(groups: BatchAdGroup[], files: BatchMediaFile[]) {
  if (!Array.isArray(groups) || !groups.length || groups.length > MAX_BATCH_FILES)
    throw new Error("Mindestens eine Anzeige auswaehlen.");
  const known = new Map(files.map((file) => [file.id, file]));
  const used = new Set<string>();
  const ids = new Set<string>();
  for (const group of groups) {
    if (
      !group ||
      typeof group.id !== "string" ||
      !/^[\w-]{1,100}$/.test(group.id) ||
      ["__proto__", "constructor", "prototype"].includes(group.id) ||
      ids.has(group.id)
    )
      throw new Error("Ungueltige Anzeigen-Zuordnung.");
    ids.add(group.id);
    const position = group.squareCropPosition;
    if (position !== undefined && (!Number.isInteger(position) || position < 0 || position > 100))
      throw new Error("Ungueltige Position fuer den quadratischen Bildausschnitt.");
    if (typeof group.name !== "string" || !group.name.trim() || group.name.length > 200)
      throw new Error("Anzeigenname fehlt oder ist zu lang.");
    if (group.primaryText !== undefined && (typeof group.primaryText !== "string" || group.primaryText.length > 10000))
      throw new Error("Ungueltiger Primaertext der Anzeige.");
    const selected = [group.feedFileId, group.storyFileId].filter((id): id is string => Boolean(id));
    if (!selected.length) throw new Error("Jede Anzeige braucht mindestens eine Datei.");
    for (const id of selected) {
      if (!known.has(id) || used.has(id)) throw new Error("Datei ist nicht im Batch oder mehrfach zugeordnet.");
      used.add(id);
    }
    if (selected.length === 2) {
      if (known.get(selected[0])!.kind !== known.get(selected[1])!.kind)
        throw new Error("Bild und Video koennen nicht dieselbe Anzeige bilden.");
      if (known.get(group.storyFileId!)!.placement !== "story")
        throw new Error("Die Story-Variante muss im Format 9:16 vorliegen.");
      if (known.get(group.feedFileId!)!.placement !== "feed")
        throw new Error("Die Feed-Variante muss im Format 1:1 oder 4:5 vorliegen.");
    }
  }
  return files.filter((file) => used.has(file.id));
}

export function expandBatchDescriptionVariants(groups: BatchAdGroup[], copy: BatchLaunchCopy): BatchAdGroup[] {
  const descriptions = copyVariants(copy).descriptions;
  return groups.flatMap(({ id, name, primaryText, matchMethod, feedFileId, storyFileId, squareCropPosition, videoCrops }) => {
    const group = { id, name, primaryText, matchMethod, feedFileId, storyFileId, squareCropPosition, videoCrops };
    if ((!feedFileId && !videoCrops) || !storyFileId || descriptions.length < 2) return [group];
    // Meta rejects multiple descriptions bound to the same placement rule. Reuse the uploaded pair per variant.
    return descriptions.map((description, index) => {
      const suffix = ` - D${index + 1}`;
      return {
        ...group,
        id: index === 0 ? id : `${id}:description:${index + 1}`,
        name: `${name.slice(0, 200 - suffix.length).trimEnd()}${suffix}`,
        description
      };
    });
  });
}

export function budgetMinorUnits(value: string, currency: string) {
  const amount = Number(value);
  const digits = batchCurrencyDigits(currency);
  const minor = Math.round(amount * 10 ** digits);
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(minor) ||
    minor <= 0 ||
    Math.abs(minor / 10 ** digits - amount) > 1e-8
  ) {
    throw new Error("Ungueltiges Tagesbudget fuer die Kontowaehrung.");
  }
  return minor;
}

export function validatePreset(settings: Omit<BatchLaunchPreset, "id" | "name">) {
  if (
    !settings ||
    !Array.isArray(settings.countries) ||
    !settings.countries.length ||
    settings.countries.length > 100 ||
    settings.countries.some((code) => !COUNTRY_CODES.includes(code))
  )
    throw new Error("Mindestens ein gueltiges Land auswaehlen.");
  if (
    !Array.isArray(settings.locales) ||
    settings.locales.length > 50 ||
    settings.locales.some(
      (locale) =>
        !locale ||
        !Number.isSafeInteger(locale.id) ||
        locale.id <= 0 ||
        typeof locale.name !== "string" ||
        locale.name.length > 120
    )
  )
    throw new Error("Ungueltige Sprachauswahl.");
  if (typeof settings.dailyBudget !== "string" || settings.dailyBudget.length > 20)
    throw new Error("Ungueltiges Budget.");
  if (placementIssue(settings.placements)) throw new Error("Bitte die Meta-Platzierungen pruefen.");
}

export function validateCopy(copy: BatchLaunchCopy, destinationMode: BatchDestinationMode = "WEBSITE") {
  const keys: (keyof BatchLaunchCopy)[] = [
    "primaryText",
    "headline",
    "description",
    "landingUrl",
    "callToAction",
    "pageId",
    "instagramId",
    "urlTags"
  ];
  if (!copy || keys.some((key) => typeof copy[key] !== "string")) throw new Error("Ungueltige Anzeigentexte.");
  for (const [key, maxLength] of [
    ["primaryTexts", 10000],
    ["headlines", 255],
    ["descriptions", 1000]
  ] as const) {
    const values = copy[key];
    if (
      values !== undefined &&
      (!Array.isArray(values) ||
        values.length > MAX_COPY_VARIANTS ||
        values.some((value) => typeof value !== "string" || value.length > maxLength))
    )
      throw new Error("Maximal fuenf gueltige Varianten pro Textfeld erlaubt.");
  }
  copy = normalizeBatchCopy(copy);
  if (!copy.primaryText?.trim() || copy.primaryText.length > 10000)
    throw new Error("Primaerer Text fehlt oder ist zu lang.");
  if (!copy.headline?.trim() || copy.headline.length > 255 || copy.description.length > 1000)
    throw new Error("Headline fehlt oder ist zu lang.");
  if (!/^\d+$/.test(copy.pageId) || (copy.instagramId && !/^\d+$/.test(copy.instagramId)))
    throw new Error("Facebook-Seite oder Instagram-ID ist ungueltig.");
  // Instant Forms keep users on Meta; a landing URL is optional there but must still be safe if given.
  if (destinationMode !== "ON_AD" || copy.landingUrl.trim()) {
    let url: URL;
    try {
      url = new URL(copy.landingUrl.trim());
    } catch {
      throw new Error("Ungueltige Ziel-URL.");
    }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
      throw new Error("Ungueltige Ziel-URL.");
  }
  if (!/^[A-Z_]{3,60}$/.test(copy.callToAction) || copy.urlTags.length > 2000)
    throw new Error("Ungueltiger Call-to-Action oder URL-Parameter.");
}

// Old templates may still specify retired placements. Dropping the last position
// without dropping its platform would accidentally opt in to every position on it.
export function normalizeBatchPlacements(targeting: Record<string, unknown>) {
  for (const [platform, retired] of [["instagram", "explore"], ["messenger", "story"]] as const) {
    const key = `${platform}_positions`;
    const positions = targeting[key];
    if (!Array.isArray(positions) || !positions.includes(retired)) continue;
    const remaining = positions.filter((position) => position !== retired);
    if (remaining.length) {
      targeting[key] = remaining;
      continue;
    }
    const publishers = targeting.publisher_platforms;
    const platforms = Array.isArray(publishers) ? publishers.filter((item) => item !== platform) : [];
    if (!platforms.length) {
      throw new Error("Die Vorlage enthält keine eindeutige gültige Platzierung mehr. Bitte die Platzierungen im Referenz-Adset prüfen.");
    }
    delete targeting[key];
    targeting.publisher_platforms = platforms;
  }
}

export function buildAdSetPayload(
  name: string,
  campaign: BatchCampaign,
  template: Record<string, unknown>,
  settings: Omit<BatchLaunchPreset, "id" | "name">,
  currency: string,
  options?: {
    destinationMode?: BatchDestinationMode;
    pageId?: string;
    websiteConversion?: { pixelId: string; customEventType: string } | null;
  }
) {
  batchCurrencyDigits(currency);
  validatePreset(settings);
  if (typeof name !== "string" || !name.trim() || name.length > 200)
    throw new Error("Adset-Name fehlt oder ist zu lang.");
  if (
    !["OUTCOME_SALES", "OUTCOME_TRAFFIC", "OUTCOME_LEADS", "LEAD_GENERATION", "CONVERSIONS", "LINK_CLICKS"].includes(
      campaign.objective
    )
  )
    throw new Error("Diese Kampagne unterstuetzt keine Website-Batch-Anzeigen.");
  const promoted = template.promoted_object as Record<string, unknown> | undefined;
  if (promoted?.product_set_id || promoted?.product_catalog_id || promoted?.application_id)
    throw new Error("Katalog- und App-Adsets werden nicht als Batch-Vorlage unterstuetzt.");
  const destinationType = String(template.destination_type ?? "WEBSITE").trim().toUpperCase() || "WEBSITE";
  if (!["WEBSITE", "UNDEFINED", "ON_AD"].includes(destinationType))
    throw new Error(`Das Ziel ${destinationType} wird nicht als Batch-Vorlage unterstuetzt.`);
  const templateMode = detectTemplateDestinationMode(template);
  const effectiveMode: BatchDestinationMode = options?.destinationMode ?? templateMode;
  if (effectiveMode !== "ON_AD" && effectiveMode !== "WEBSITE") throw new Error("Ungueltiges Anzeigenziel.");
  if (template.is_dynamic_creative) throw new Error("Bitte ein Adset ohne Dynamic Creative als Vorlage auswaehlen.");
  if (!template.optimization_goal || !template.billing_event)
    throw new Error("Optimierungsziel oder Abrechnungsart fehlt in der Vorlage.");
  const targeting = structuredClone(template.targeting ?? {}) as Record<string, unknown>;
  applyBatchPlacements(targeting, settings.placements);
  normalizeBatchPlacements(targeting);
  const automation = targeting.targeting_automation as { advantage_audience?: unknown } | undefined;
  if ((automation?.advantage_audience === 0 || automation?.advantage_audience === "0") && "age_range" in targeting) {
    // Meta can return age_range for manual audiences but rejects it on creation. Keep their hard age limits.
    if (targeting.age_min == null || targeting.age_max == null) {
      const range = targeting.age_range;
      if (
        !Array.isArray(range) ||
        range.length !== 2 ||
        !range.every((age) => Number.isInteger(age) && age >= 13 && age <= 65) ||
        range[0] > range[1]
      )
        throw new Error("Die Altersgrenzen der Referenz-Zielgruppe sind unvollstaendig. Bitte das Referenz-Adset pruefen.");
      targeting.age_min ??= range[0];
      targeting.age_max ??= range[1];
    }
    delete targeting.age_range;
  }
  const originalCountries = adsetGeography(targeting).countries;
  const sameCountries = sameCountrySelection(originalCountries, settings.countries);
  if (!sameCountries) {
    targeting.geo_locations = { countries: [...new Set(settings.countries)] };
    delete targeting.excluded_geo_locations;
  }
  if (settings.locales.length) targeting.locales = [...new Set(settings.locales.map((locale) => locale.id))];
  else delete targeting.locales;
  const result: Record<string, unknown> = {
    name: name.trim(),
    campaign_id: campaign.id,
    status: "PAUSED",
    targeting
  };
  const copyKeys = (keys: string[]) => {
    for (const key of keys) if (template[key] !== undefined && template[key] !== null) result[key] = template[key];
  };
  if (effectiveMode === "ON_AD") {
    if (!isLeadCampaignObjective(campaign.objective))
      throw new Error("Meta Lead-Formulare werden nur in Lead-Kampagnen (OUTCOME_LEADS) unterstuetzt.");
    const pageId =
      typeof options?.pageId === "string" && META_ID.test(options.pageId)
        ? options.pageId
        : promoted && META_ID.test(String(promoted.page_id ?? ""))
          ? String(promoted.page_id)
          : null;
    if (!pageId) throw new Error("Fuer Meta Lead-Formulare wird eine gueltige Facebook-Seite benoetigt.");
    result.optimization_goal = "LEAD_GENERATION";
    result.billing_event =
      templateMode === "ON_AD" && typeof template.billing_event === "string" && template.billing_event
        ? template.billing_event
        : "IMPRESSIONS";
    result.destination_type = "ON_AD";
    // Only the page is valid here: Meta rejects pixel/catalog fields on Instant Form adsets.
    result.promoted_object = { page_id: pageId };
    // Website attribution windows (e.g. view-through on pixel events) do not apply to on-ad leads.
    copyKeys(templateMode === "ON_AD" ? ["attribution_spec", "dsa_beneficiary", "dsa_payor"] : ["dsa_beneficiary", "dsa_payor"]);
  } else if (templateMode === "ON_AD") {
    // Lead Form template -> website landing page. Never carry the lead page or lead attribution over.
    const conversion = options?.websiteConversion;
    result.destination_type = "WEBSITE";
    result.billing_event = "IMPRESSIONS";
    if (conversion?.pixelId && META_ID.test(conversion.pixelId)) {
      result.optimization_goal = "OFFSITE_CONVERSIONS";
      result.promoted_object = { pixel_id: conversion.pixelId, custom_event_type: conversion.customEventType || "LEAD" };
    } else {
      result.optimization_goal = "LANDING_PAGE_VIEWS";
    }
    copyKeys(["dsa_beneficiary", "dsa_payor"]);
  } else {
    result.optimization_goal = template.optimization_goal;
    result.billing_event = template.billing_event;
    result.destination_type = "WEBSITE";
    copyKeys(["promoted_object", "attribution_spec", "dsa_beneficiary", "dsa_payor"]);
  }
  if (!campaign.dailyBudget && !campaign.lifetimeBudget) {
    result.daily_budget = budgetMinorUnits(settings.dailyBudget, currency);
    result.bid_strategy = template.bid_strategy ?? "LOWEST_COST_WITHOUT_CAP";
    if (result.bid_strategy !== "LOWEST_COST_WITHOUT_CAP") {
      if (!template.bid_amount) throw new Error("Gebotslimit fehlt in der Vorlage.");
      result.bid_amount = template.bid_amount;
    }
  }
  return result;
}

export function buildCreativePayload(
  group: BatchAdGroup,
  files: BatchMediaFile[],
  uploaded: Record<string, BatchUploadedMedia>,
  copy: BatchLaunchCopy,
  destination: { type: "WEBSITE" } | { type: "ON_AD"; leadFormId: string } = { type: "WEBSITE" },
  productExtension?: BatchProductExtension,
  aiDisclosure?: boolean,
  originalMediaOnly = !productExtension
) {
  if (originalMediaOnly && productExtension) throw new Error("Für Originalmedien bitte den Katalog deaktivieren.");
  if (productExtension && destination.type !== "WEBSITE")
    throw new Error("Katalogartikel sind nur fuer Website-Anzeigen verfuegbar.");
  if (destination.type === "ON_AD" && !META_ID.test(String(destination.leadFormId ?? "")))
    throw new Error("Bitte ein gueltiges Meta Lead-Formular auswaehlen.");
  validateCopy(copy, destination.type);
  copy = normalizeBatchCopy(copy);
  if (group.primaryText?.trim())
    copy = { ...copy, primaryText: group.primaryText.trim(), primaryTexts: [group.primaryText.trim()] };
  if (group.description !== undefined)
    copy = { ...copy, description: group.description, descriptions: [group.description] };
  validateCopy(copy, destination.type);
  const variants = copyVariants(copy);
  const textAssets = {
    bodies: variants.primaryTexts.map((text) => ({ text })),
    titles: variants.headlines.map((text) => ({ text })),
    descriptions: (variants.descriptions.length ? variants.descriptions : [""]).map((text) => ({ text }))
  };
  const selected = [group.feedFileId, group.storyFileId].filter((id): id is string => Boolean(id));
  const file = files.find((item) => item.id === selected[0])!;
  const squareCrop = group.feedFileId
    ? squareCropForFeed(file, group.squareCropPosition, uploaded[group.feedFileId].imageSize)
    : undefined;
  const story: Record<string, unknown> = { page_id: copy.pageId };
  if (copy.instagramId) story.instagram_user_id = copy.instagramId;
  const base = { name: group.name, object_story_spec: story, url_tags: copy.urlTags,
    ...(originalMediaOnly ? originalCreativeFields(file.kind, selected.length === 2 || !!group.videoCrops) : productExtensionCreativeFields(productExtension)),
    ...aiDisclosureCreativeFields(aiDisclosure) };
  const link = destination.type === "ON_AD" ? LEAD_FORM_PLACEHOLDER_LINK : copy.landingUrl;
  const cta = {
    type: copy.callToAction,
    value: destination.type === "ON_AD" ? { lead_gen_form_id: destination.leadFormId } : { link }
  };
  // Meta's working video Lead Form creatives carry the placeholder link inside the CTA value.
  const videoCta =
    destination.type === "ON_AD"
      ? { type: copy.callToAction, value: { link, lead_gen_form_id: destination.leadFormId } }
      : cta;
  if (selected.length === 1 && !group.videoCrops) {
    const media = uploaded[selected[0]];
    if (file.kind === "image")
      story.link_data = {
        image_hash: media.imageHash,
        ...(squareCrop && { image_crops: squareCrop }),
        link,
        message: copy.primaryText,
        name: copy.headline,
        description: copy.description,
        call_to_action: cta
      };
    else
      story.video_data = {
        video_id: media.videoId,
        image_url: media.thumbnailUrl,
        message: copy.primaryText,
        title: copy.headline,
        link_description: copy.description,
        call_to_action: videoCta
      };
    return Object.values(variants).some((items) => items.length > 1)
      ? { ...base, asset_feed_spec: { ...textAssets, optimization_type: "DEGREES_OF_FREEDOM" } }
      : base;
  }
  if (variants.descriptions.length > 1)
    throw new Error("Formatpaare mit mehreren Beschreibungen muessen als Anzeigenvarianten erstellt werden.");
  const label = file.kind === "image" ? "image_label" : "video_label";
  const [storyLabel, feedLabel, squareLabel] = group.videoCrops ? cropLabels(uploaded[file.id]) : ["batch_story", "batch_feed"];
  const assets = selected.map((id) => ({
    adlabels: [{ name: id === group.storyFileId ? storyLabel : feedLabel }],
    ...(file.kind === "image"
      ? { hash: uploaded[id].imageHash, ...(id === group.feedFileId && squareCrop && { image_crops: squareCrop }) }
      : { video_id: uploaded[id].videoId, thumbnail_url: uploaded[id].thumbnailUrl })
  }));
  if (group.videoCrops) {
    const original = uploaded[file.id];
    const crops = original.videoCrops;
    const ids = new Set([original.videoId]);
    for (const key of ["portrait", "square"] as const) {
      const crop = crops?.[key];
      if (!crop?.ready || !crop.thumbnailUrl || !crop.videoId || ids.has(crop.videoId))
        throw new Error("Die Videozuschnitte sind noch nicht vollständig.");
      ids.add(crop.videoId);
      assets.push({ adlabels: [{ name: key === "portrait" ? feedLabel : squareLabel }],
        video_id: crop.videoId, thumbnail_url: crop.thumbnailUrl });
    }
  }
  const textLabels = {
    body_label: { name: "batch_bodies" },
    title_label: { name: "batch_titles" },
    description_label: { name: "batch_descriptions" }
  };
  return {
    ...base,
    asset_feed_spec: {
      [file.kind === "image" ? "images" : "videos"]: assets,
      ad_formats: [file.kind === "image" ? "SINGLE_IMAGE" : "SINGLE_VIDEO"],
      optimization_type: "PLACEMENT",
      bodies: textAssets.bodies.map((asset) => ({ ...asset, adlabels: [{ name: "batch_bodies" }] })),
      titles: textAssets.titles.map((asset) => ({ ...asset, adlabels: [{ name: "batch_titles" }] })),
      descriptions: textAssets.descriptions.map((asset) => ({ ...asset, adlabels: [{ name: "batch_descriptions" }] })),
      link_urls: [{ website_url: link }],
      ...(destination.type === "ON_AD"
        ? { call_to_actions: [{ type: copy.callToAction, value: { link, lead_gen_form_id: destination.leadFormId } }] }
        : { call_to_action_types: [copy.callToAction] }),
      asset_customization_rules: [
        {
          priority: 1,
          ...textLabels,
          [label]: { name: storyLabel },
          customization_spec: {
            publisher_platforms: ["facebook", "instagram"],
            facebook_positions: ["story", "facebook_reels"],
            instagram_positions: ["story", "reels"]
          }
        },
        ...(group.videoCrops ? [{
          priority: 2,
          video_label: { name: feedLabel },
          ...textLabels,
          customization_spec: {
            publisher_platforms: ["facebook", "instagram"],
            facebook_positions: ["feed"],
            instagram_positions: ["stream"]
          }
        }] : []),
        {
          priority: group.videoCrops ? 3 : 2,
          [label]: { name: group.videoCrops ? squareLabel : feedLabel },
          ...textLabels,
          customization_spec: { age_min: 13, age_max: 65 }
        }
      ]
    }
  };
}
