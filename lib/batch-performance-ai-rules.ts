import type { BatchPerformanceItem } from "@/lib/batch-performance-helpers";

export const MIN_RUNNING_DAYS_FOR_RECOMMENDATION = 7;

export type BatchAiAction = "scale_up" | "hold" | "scale_down" | "pause" | "too_early";
export type BatchAiConfidence = "high" | "medium" | "low";
export type BatchAiLocale = "de" | "it";

export type BatchAiRecommendation = {
  adsetId: string;
  action: BatchAiAction;
  budgetDeltaPct: number | null;
  confidence: BatchAiConfidence;
  headline: string;
  reason: string;
  signals: string[];
  runningDays: number | null;
  campaignRecommendation?: CampaignBudgetRecommendation | null;
};

export type CampaignPerformanceSummary = {
  campaignId: string;
  metaCampaignId: string | null;
  campaignName: string;
  dailyBudget: number | null;
  activeAdSetCount: number;
  runningDays: number;
  spend: number;
  purchases: number;
  purchaseValue: number;
  cac: number | null;
  roas: number | null;
  ctr: number | null;
  cpm: number | null;
  frequency: number | null;
};

export type CampaignBudgetAction = "scale_up" | "hold" | "scale_down" | "too_early";

export type CampaignBudgetRecommendation = {
  campaignId: string;
  action: CampaignBudgetAction;
  budgetDeltaPct: number | null;
  headline: string;
  reason: string;
  performance: CampaignPerformanceSummary;
};

export type BatchMetaActionInput =
  | { action: "update_adset_budget"; adsetId: string; dailyBudget: number; confirmLargeChange?: boolean }
  | { action: "update_campaign_budget"; campaignId: string; dailyBudget: number; confirmLargeChange?: boolean }
  | { action: "pause_adset"; adsetId: string };

export type BatchMetaActionResult = {
  action: BatchMetaActionInput["action"];
  targetId: string;
  metaId: string;
  dailyBudget?: number | null;
  previousDailyBudget?: number | null;
  currency?: string | null;
  status?: string | null;
  effectiveStatus?: string | null;
  updatedAt: string;
};

export type BatchAiAnalysisBenchmarks = {
  activeCount: number;
  totalSpend: number;
  totalPurchases: number;
  totalPurchaseValue: number;
  blendedRoas: number | null;
  blendedCac: number | null;
  avgCtr: number | null;
  avgCpm: number | null;
  avgFrequency: number | null;
  avgHookRate: number | null;
  avgHoldRate: number | null;
  avgOutboundCvr: number | null;
};

export type BatchAiAnalysisResult = {
  recommendations: Record<string, BatchAiRecommendation>;
  benchmarks: BatchAiAnalysisBenchmarks;
  model: string | null;
  analyzedCount: number;
  tooEarlyCount: number;
  generatedAt: string;
};

export type BatchAiErrorCode =
  | "unauthorized"
  | "accessDenied"
  | "invalidInput"
  | "notFound"
  | "unavailable"
  | "busy"
  | "timeout"
  | "providerError"
  | "invalidResult";

export class BatchAiError extends Error {
  readonly code: BatchAiErrorCode;
  readonly status: number;

  constructor(code: BatchAiErrorCode, status = 400) {
    super(code);
    this.name = "BatchAiError";
    this.code = code;
    this.status = status;
  }
}

const VALID_AI_ACTIONS = new Set<Exclude<BatchAiAction, "too_early">>(["scale_up", "hold", "scale_down", "pause"]);
const VALID_CONFIDENCES = new Set<BatchAiConfidence>(["high", "medium", "low"]);

function parseUtcDayMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const isoDay = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00Z` : trimmed;
  const ms = Date.parse(isoDay);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * Computes how many calendar days an ad set has been actively delivering (inclusive).
 * Uses the all-time earliest active insight day (independent of the selected 7/14/30d filter).
 * Returns 0 when an ad set has never recorded any active delivery day yet.
 */
export function computeAdSetRunningDays(input: {
  lifetimeFirstActiveDate?: string | null;
  referenceDate?: Date;
}): number {
  const firstMs = parseUtcDayMs(input.lifetimeFirstActiveDate);
  if (firstMs === null) return 0;

  const ref = input.referenceDate ?? new Date();
  const refMs = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  if (firstMs > refMs) return 0;

  return Math.floor((refMs - firstMs) / 86_400_000) + 1;
}

export function computeAccountBenchmarks(batches: BatchPerformanceItem[]): BatchAiAnalysisBenchmarks {
  const totals = batches.reduce(
    (sum, batch) => ({
      spend: sum.spend + batch.metrics.spend,
      impressions: sum.impressions + batch.metrics.impressions,
      reach: sum.reach + batch.metrics.reach,
      clicks: sum.clicks + batch.metrics.clicks,
      outboundClicks: sum.outboundClicks + batch.metrics.outboundClicks,
      purchases: sum.purchases + batch.metrics.purchases,
      purchaseValue: sum.purchaseValue + batch.metrics.purchaseValue,
      video3sViews: sum.video3sViews + batch.metrics.video3sViews,
      thruplays: sum.thruplays + batch.metrics.thruplays
    }),
    {
      spend: 0,
      impressions: 0,
      reach: 0,
      clicks: 0,
      outboundClicks: 0,
      purchases: 0,
      purchaseValue: 0,
      video3sViews: 0,
      thruplays: 0
    }
  );

  return {
    activeCount: batches.length,
    totalSpend: totals.spend,
    totalPurchases: totals.purchases,
    totalPurchaseValue: totals.purchaseValue,
    blendedRoas: totals.spend > 0 ? totals.purchaseValue / totals.spend : null,
    blendedCac: totals.purchases > 0 ? totals.spend / totals.purchases : null,
    avgCtr: totals.impressions > 0 ? (totals.clicks / totals.impressions) * 100 : null,
    avgCpm: totals.impressions > 0 ? (totals.spend / totals.impressions) * 1000 : null,
    avgFrequency: totals.reach > 0 ? totals.impressions / totals.reach : null,
    avgHookRate: totals.impressions > 0 ? (totals.video3sViews / totals.impressions) * 100 : null,
    avgHoldRate: totals.video3sViews > 0 ? (totals.thruplays / totals.video3sViews) * 100 : null,
    avgOutboundCvr: totals.outboundClicks > 0 ? (totals.purchases / totals.outboundClicks) * 100 : null
  };
}

export function buildTooEarlyRecommendation(
  adsetId: string,
  runningDays: number,
  locale: BatchAiLocale
): BatchAiRecommendation {
  const clampedDays = Math.max(0, Math.min(MIN_RUNNING_DAYS_FOR_RECOMMENDATION - 1, Math.floor(runningDays)));
  if (locale === "it") {
    return {
      adsetId,
      action: "too_early",
      budgetDeltaPct: null,
      confidence: "low",
      headline: `Troppo presto (${clampedDays}/${MIN_RUNNING_DAYS_FOR_RECOMMENDATION} g.)`,
      reason:
        clampedDays === 0
          ? "L'ad set non ha ancora registrato giorni di consegna attivi. Attendi almeno 7 giorni di dati prima di modificare il budget."
          : `L'ad set è attivo da ${clampedDays} giorni (minimo ${MIN_RUNNING_DAYS_FOR_RECOMMENDATION} giorni). Ancora troppo presto per una raccomandazione affidabile sul budget.`,
      signals: [`${clampedDays}/${MIN_RUNNING_DAYS_FOR_RECOMMENDATION} giorni`, "Fase di apprendimento"],
      runningDays: clampedDays
    };
  }

  return {
    adsetId,
    action: "too_early",
    budgetDeltaPct: null,
    confidence: "low",
    headline: `Lernphase (${clampedDays}/${MIN_RUNNING_DAYS_FOR_RECOMMENDATION} T.)`,
    reason:
      clampedDays === 0
        ? "Dieses Adset hat noch keine aktiven Auslieferungstage. Erst ab 7 Tagen Laufzeit wird eine Budget-Empfehlung ausgesprochen."
        : `Dieses Adset läuft erst seit ${clampedDays} von mindestens ${MIN_RUNNING_DAYS_FOR_RECOMMENDATION} Tagen. Noch zu wenig Daten für eine belastbare Budget-Empfehlung.`,
    signals: [`${clampedDays}/${MIN_RUNNING_DAYS_FOR_RECOMMENDATION} Tage`, "Noch zu früh"],
    runningDays: clampedDays
  };
}

function clampBudgetDelta(
  action: Exclude<BatchAiAction, "too_early">,
  rawDelta: unknown,
  dailyBudgetSource: "adset" | "campaign" | null
): number | null {
  if (action === "hold" || action === "pause") return null;
  if (dailyBudgetSource === "campaign") return null;

  const parsed = typeof rawDelta === "number" ? rawDelta : typeof rawDelta === "string" ? Number(rawDelta) : Number.NaN;
  if (action === "scale_up") {
    if (!Number.isFinite(parsed)) return 20;
    const positive = Math.abs(Math.round(parsed));
    return Math.min(30, Math.max(10, positive));
  }

  // scale_down
  if (!Number.isFinite(parsed)) return -20;
  const negative = -Math.abs(Math.round(parsed));
  return Math.max(-30, Math.min(-10, negative));
}

function defaultHeadline(
  action: Exclude<BatchAiAction, "too_early">,
  delta: number | null,
  isCbo: boolean,
  locale: BatchAiLocale
): string {
  if (locale === "it") {
    if (action === "scale_up") return delta ? `Budget +${delta} %` : isCbo ? "Scala (CBO)" : "Aumenta budget";
    if (action === "scale_down") return delta ? `Budget ${delta} %` : isCbo ? "Riduci (CBO)" : "Riduci budget";
    if (action === "pause") return "Metti in pausa";
    return "Mantieni";
  }
  if (action === "scale_up") return delta ? `Budget +${delta} %` : isCbo ? "Skalieren (CBO)" : "Budget erhöhen";
  if (action === "scale_down") return delta ? `Budget ${delta} %` : isCbo ? "Reduzieren (CBO)" : "Budget senken";
  if (action === "pause") return "Pausieren";
  return "Halten";
}

function defaultReason(action: Exclude<BatchAiAction, "too_early">, locale: BatchAiLocale): string {
  if (locale === "it") {
    if (action === "scale_up") return "Performance solida rispetto alla media dell'account; spazio per aumentare il budget.";
    if (action === "scale_down") return "CAC elevato o segnali di calo rispetto all'account; ridurre il budget e monitorare.";
    if (action === "pause") return "Spesa significativa senza ritorno sostenibile; consigliabile mettere in pausa.";
    return "Performance nella media o segnali misti; mantenere il budget attuale e continuare a monitorare.";
  }
  if (action === "scale_up") return "Starke Performance im Vergleich zum Account-Schnitt; Budget kann kontrolliert erhöht werden.";
  if (action === "scale_down") return "CAC über dem Ziel-/Account-Niveau oder nachlassende Effizienz; Budget reduzieren und prüfen.";
  if (action === "pause") return "Hoher Spend bei schwacher Effizienz; Adset pausieren und Creative/Landingpage prüfen.";
  return "Solide bzw. gemischte Kennzahlen; Budget aktuell halten und weiter beobachten.";
}

function cleanShortText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

export type MatureAdSetTarget = {
  adsetId: string;
  dailyBudgetSource: "adset" | "campaign" | null;
  runningDays: number;
};

export function parseAndValidateAiRecommendations(
  rawPayload: unknown,
  targets: MatureAdSetTarget[],
  locale: BatchAiLocale
): Record<string, BatchAiRecommendation> {
  if (!rawPayload || typeof rawPayload !== "object") {
    throw new BatchAiError("invalidResult", 502);
  }

  const record = rawPayload as Record<string, unknown>;
  const list = Array.isArray(record.recommendations)
    ? record.recommendations
    : Array.isArray(record.adsets)
      ? record.adsets
      : null;

  if (!list) {
    throw new BatchAiError("invalidResult", 502);
  }

  const targetById = new Map(targets.map((target) => [target.adsetId, target]));
  const result: Record<string, BatchAiRecommendation> = {};

  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const adsetId = typeof item.adsetId === "string" ? item.adsetId.trim() : "";
    const target = targetById.get(adsetId);
    if (!target) continue;

    const rawAction = typeof item.action === "string" ? item.action.trim().toLowerCase() : "";
    const action: Exclude<BatchAiAction, "too_early"> = VALID_AI_ACTIONS.has(rawAction as Exclude<BatchAiAction, "too_early">)
      ? (rawAction as Exclude<BatchAiAction, "too_early">)
      : "hold";

    const rawConfidence = typeof item.confidence === "string" ? item.confidence.trim().toLowerCase() : "";
    const confidence: BatchAiConfidence = VALID_CONFIDENCES.has(rawConfidence as BatchAiConfidence)
      ? (rawConfidence as BatchAiConfidence)
      : "medium";

    const budgetDeltaPct = clampBudgetDelta(action, item.budgetDeltaPct, target.dailyBudgetSource);
    const isCbo = target.dailyBudgetSource === "campaign";
    const headline = cleanShortText(item.headline, 48) || defaultHeadline(action, budgetDeltaPct, isCbo, locale);
    const reason = cleanShortText(item.reason, 420) || defaultReason(action, locale);
    const signals = Array.isArray(item.signals)
      ? item.signals
          .map((signal) => cleanShortText(signal, 44))
          .filter(Boolean)
          .slice(0, 3)
      : [];

    result[adsetId] = {
      adsetId,
      action,
      budgetDeltaPct,
      confidence,
      headline,
      reason,
      signals,
      runningDays: target.runningDays
    };
  }

  if (targets.length > 0 && Object.keys(result).length === 0) {
    throw new BatchAiError("invalidResult", 502);
  }

  // Ensure every requested mature ad set gets an entry even if the model omitted one.
  for (const target of targets) {
    if (result[target.adsetId]) continue;
    result[target.adsetId] = {
      adsetId: target.adsetId,
      action: "hold",
      budgetDeltaPct: null,
      confidence: "low",
      headline: defaultHeadline("hold", null, target.dailyBudgetSource === "campaign", locale),
      reason: defaultReason("hold", locale),
      signals: [],
      runningDays: target.runningDays
    };
  }

  return result;
}

function currencyFractionDigits(currency: string | null | undefined): number {
  const code = (currency ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return 2;
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/**
 * Applies a percentage delta to a daily budget and rounds it to a Meta-friendly value
 * (whole units for budgets >= 10 or zero-decimal currencies, cents below 10).
 */
export function computeSuggestedDailyBudget(
  currentBudget: number | null,
  deltaPct: number | null,
  currency?: string | null
): number | null {
  if (currentBudget === null || !Number.isFinite(currentBudget) || currentBudget <= 0) return null;
  if (deltaPct === null || !Number.isFinite(deltaPct) || deltaPct === 0) return currentBudget;

  const raw = currentBudget * (1 + deltaPct / 100);
  const digits = currencyFractionDigits(currency);
  if (digits === 0) return Math.max(1, Math.round(raw));
  if (raw >= 10) return Math.max(1, Math.round(raw));
  return Math.max(1, Math.round(raw * 100) / 100);
}

/** True when a budget change needs explicit confirmation (non-finite, > 10,000 or more than doubling). */
export function isLargeBudgetJump(currentBudget: number | null, nextBudget: number): boolean {
  if (!Number.isFinite(nextBudget)) return true;
  if (nextBudget > 10_000) return true;
  return currentBudget !== null && currentBudget > 0 && nextBudget > currentBudget * 2;
}

export function buildTooEarlyCampaignRecommendation(
  performance: CampaignPerformanceSummary,
  locale: BatchAiLocale
): CampaignBudgetRecommendation {
  const clampedDays = Math.max(
    0,
    Math.min(MIN_RUNNING_DAYS_FOR_RECOMMENDATION - 1, Math.floor(Number.isFinite(performance.runningDays) ? performance.runningDays : 0))
  );
  const min = MIN_RUNNING_DAYS_FOR_RECOMMENDATION;

  if (locale === "it") {
    return {
      campaignId: performance.campaignId,
      action: "too_early",
      budgetDeltaPct: null,
      headline: `CBO troppo presto (${clampedDays}/${min} g.)`,
      reason:
        clampedDays === 0
          ? `La campagna CBO non ha ancora giorni di consegna attivi. Attendi almeno ${min} giorni di dati prima di modificare il budget della campagna.`
          : `La campagna CBO è attiva da ${clampedDays} giorni (minimo ${min}). Ancora troppo presto per una raccomandazione affidabile sul budget della campagna.`,
      performance: { ...performance, runningDays: clampedDays }
    };
  }

  return {
    campaignId: performance.campaignId,
    action: "too_early",
    budgetDeltaPct: null,
    headline: `CBO Lernphase (${clampedDays}/${min} T.)`,
    reason:
      clampedDays === 0
        ? `Diese CBO-Kampagne hat noch keine aktiven Auslieferungstage. Erst ab ${min} Tagen Laufzeit gibt es eine Kampagnen-Budget-Empfehlung.`
        : `Diese CBO-Kampagne läuft erst seit ${clampedDays} von mindestens ${min} Tagen. Noch zu wenig Daten für eine belastbare Kampagnen-Budget-Empfehlung.`,
    performance: { ...performance, runningDays: clampedDays }
  };
}

type MatureCampaignAction = Exclude<CampaignBudgetAction, "too_early">;
const VALID_CAMPAIGN_ACTIONS = new Set<MatureCampaignAction>(["scale_up", "hold", "scale_down"]);

function clampCampaignDelta(action: MatureCampaignAction, rawDelta: unknown): number | null {
  if (action === "hold") return null;
  const parsed = typeof rawDelta === "number" ? rawDelta : typeof rawDelta === "string" ? Number(rawDelta) : Number.NaN;
  if (action === "scale_up") {
    if (!Number.isFinite(parsed)) return 20;
    return Math.min(30, Math.max(10, Math.abs(Math.round(parsed))));
  }
  if (!Number.isFinite(parsed)) return -20;
  return Math.max(-30, Math.min(-10, -Math.abs(Math.round(parsed))));
}

function defaultCampaignHeadline(action: MatureCampaignAction, delta: number | null, locale: BatchAiLocale): string {
  if (locale === "it") {
    if (action === "scale_up") return `Budget CBO +${delta ?? 20} %`;
    if (action === "scale_down") return `Budget CBO ${delta ?? -20} %`;
    return "Mantieni budget CBO";
  }
  if (action === "scale_up") return `CBO-Budget +${delta ?? 20} %`;
  if (action === "scale_down") return `CBO-Budget ${delta ?? -20} %`;
  return "CBO-Budget halten";
}

function defaultCampaignReason(action: MatureCampaignAction, locale: BatchAiLocale): string {
  if (locale === "it") {
    if (action === "scale_up") return "La campagna CBO nel complesso performa meglio della media dell'account; spazio per aumentare il budget della campagna.";
    if (action === "scale_down") return "La campagna CBO nel complesso ha un CAC elevato o un ROAS debole rispetto all'account; ridurre il budget della campagna.";
    return "La campagna CBO mostra segnali complessivi nella media o misti; mantenere il budget della campagna e monitorare.";
  }
  if (action === "scale_up") return "Die gesamte CBO-Kampagne performt besser als der Account-Schnitt; das Kampagnenbudget kann kontrolliert erhöht werden.";
  if (action === "scale_down") return "Die gesamte CBO-Kampagne liegt beim CAC über bzw. beim ROAS unter dem Account-Niveau; Kampagnenbudget reduzieren.";
  return "Die gesamte CBO-Kampagne zeigt solide bzw. gemischte Kennzahlen; Kampagnenbudget halten und weiter beobachten.";
}

/**
 * Validates LLM campaign-level (CBO) budget recommendations. Campaigns below the minimum running days
 * always get a deterministic "too_early" entry; mature campaigns omitted by the model fall back to "hold".
 */
export function parseAndValidateCampaignRecommendations(
  rawPayload: unknown,
  campaigns: CampaignPerformanceSummary[],
  locale: BatchAiLocale
): Record<string, CampaignBudgetRecommendation> {
  const record = rawPayload && typeof rawPayload === "object" ? (rawPayload as Record<string, unknown>) : {};
  const list = Array.isArray(record.campaignRecommendations) ? record.campaignRecommendations : [];
  const campaignById = new Map(campaigns.map((campaign) => [campaign.campaignId, campaign]));
  const result: Record<string, CampaignBudgetRecommendation> = {};

  for (const campaign of campaigns) {
    if (campaign.runningDays < MIN_RUNNING_DAYS_FOR_RECOMMENDATION) {
      result[campaign.campaignId] = buildTooEarlyCampaignRecommendation(campaign, locale);
    }
  }

  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const campaignId = typeof item.campaignId === "string" ? item.campaignId.trim() : "";
    const campaign = campaignById.get(campaignId);
    if (!campaign || result[campaignId]) continue;

    const rawAction = typeof item.action === "string" ? item.action.trim().toLowerCase() : "";
    const action: MatureCampaignAction = VALID_CAMPAIGN_ACTIONS.has(rawAction as MatureCampaignAction)
      ? (rawAction as MatureCampaignAction)
      : "hold";
    const budgetDeltaPct = clampCampaignDelta(action, item.budgetDeltaPct);

    result[campaignId] = {
      campaignId,
      action,
      budgetDeltaPct,
      headline: cleanShortText(item.headline, 48) || defaultCampaignHeadline(action, budgetDeltaPct, locale),
      reason: cleanShortText(item.reason, 420) || defaultCampaignReason(action, locale),
      performance: campaign
    };
  }

  for (const campaign of campaigns) {
    if (result[campaign.campaignId]) continue;
    result[campaign.campaignId] = {
      campaignId: campaign.campaignId,
      action: "hold",
      budgetDeltaPct: null,
      headline: defaultCampaignHeadline("hold", null, locale),
      reason: defaultCampaignReason("hold", locale),
      performance: campaign
    };
  }

  return result;
}
