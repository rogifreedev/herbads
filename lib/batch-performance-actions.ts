import "server-only";

import {
  isLargeBudgetJump,
  type BatchMetaActionInput,
  type BatchMetaActionResult
} from "@/lib/batch-performance-ai-rules";
import { batchCurrencyDigits, budgetMinorUnits, normalizeBatchCurrency } from "@/lib/batch-launch-plan";
import { BATCH_CACHE_TAGS, META_DATA_CACHE_TAGS, revalidateCacheTags } from "@/lib/cache-tags";
import { MetaLaunchError, metaLaunchRequest } from "@/lib/meta/batch-launch";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/service-role";

export type BatchActionErrorCode =
  | "unauthorized"
  | "accessDenied"
  | "invalidInput"
  | "notFound"
  | "unsupportedBudgetType"
  | "confirmLargeChangeRequired"
  | "metaUnavailable"
  | "metaError"
  | "busy";

export class BatchActionError extends Error {
  readonly code: BatchActionErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: BatchActionErrorCode, status: number, details?: Record<string, unknown>) {
    super(code);
    this.name = "BatchActionError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const ACTIONS = ["update_adset_budget", "update_campaign_budget", "pause_adset"] as const;
const MAX_DAILY_BUDGET = 1_000_000;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const META_ID_PATTERN = /^\d{1,30}$/;
const NUMERIC_STRING_PATTERN = /^\d{1,7}(?:[.,]\d{1,6})?$/;

type MetaObjectState = {
  id?: string;
  name?: string;
  daily_budget?: string | number | null;
  lifetime_budget?: string | number | null;
  status?: string | null;
  effective_status?: string | null;
};

type AdSetRow = {
  id: string;
  client_id: string;
  ad_account_id: string | null;
  meta_adset_id: string;
  name: string | null;
  raw: unknown;
  status: string | null;
  effective_status: string | null;
};

type CampaignRow = {
  id: string;
  client_id: string;
  ad_account_id: string | null;
  meta_campaign_id: string;
  name: string | null;
  raw: unknown;
  status: string | null;
  effective_status: string | null;
};

type AdAccountRow = { id: string; meta_account_id: string | null; currency: string | null };

type ServiceClient = ReturnType<typeof createSupabaseServiceRoleClient>;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
}

function parseId(value: unknown): string {
  if (typeof value !== "string") throw new BatchActionError("invalidInput", 400);
  const trimmed = value.trim();
  if (!ID_PATTERN.test(trimmed)) throw new BatchActionError("invalidInput", 400);
  return trimmed;
}

function parseDailyBudget(value: unknown): number {
  let amount: number;
  if (typeof value === "number") {
    amount = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!NUMERIC_STRING_PATTERN.test(trimmed)) throw new BatchActionError("invalidInput", 400);
    amount = Number(trimmed.replace(",", "."));
  } else {
    throw new BatchActionError("invalidInput", 400);
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_DAILY_BUDGET) {
    throw new BatchActionError("invalidInput", 400);
  }
  return amount;
}

export function parseBatchMetaActionInput(raw: unknown): BatchMetaActionInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BatchActionError("invalidInput", 400);
  const record = raw as Record<string, unknown>;
  const action = record.action;
  if (typeof action !== "string" || !(ACTIONS as readonly string[]).includes(action)) {
    throw new BatchActionError("invalidInput", 400);
  }
  if (record.confirmLargeChange !== undefined && typeof record.confirmLargeChange !== "boolean") {
    throw new BatchActionError("invalidInput", 400);
  }
  const confirmLargeChange = record.confirmLargeChange === true;

  if (action === "pause_adset") {
    return { action, adsetId: parseId(record.adsetId) };
  }
  if (action === "update_adset_budget") {
    return {
      action,
      adsetId: parseId(record.adsetId),
      dailyBudget: parseDailyBudget(record.dailyBudget),
      confirmLargeChange
    };
  }
  return {
    action: "update_campaign_budget",
    campaignId: parseId(record.campaignId),
    dailyBudget: parseDailyBudget(record.dailyBudget),
    confirmLargeChange
  };
}

function sanitizeMetaMessage(message: string) {
  return message
    .replace(/access_token=[^&\s]+/gi, "access_token=[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
    .replace(/EAA[A-Za-z0-9]{20,}/g, "[redacted]")
    .slice(0, 500);
}

async function meta<T>(path: string, data?: Record<string, unknown>): Promise<T> {
  try {
    return await metaLaunchRequest<T>(path, data);
  } catch (error) {
    if (error instanceof BatchActionError) throw error;
    const message = error instanceof Error ? error.message : "Meta request failed";
    const details: Record<string, unknown> = { metaMessage: sanitizeMetaMessage(message) };
    if (error instanceof MetaLaunchError) {
      const code = Number(error.details?.code);
      if (Number.isFinite(code)) details.metaCode = code;
      if (error.uncertain) details.uncertain = true;
    }
    throw new BatchActionError("metaError", 502, details);
  }
}

/** Readback after a successful write: a failed readback must not hide a write that already happened. */
async function readBack(path: string): Promise<MetaObjectState> {
  try {
    return await metaLaunchRequest<MetaObjectState>(path);
  } catch {
    return {};
  }
}

function assertMetaId(value: string | null | undefined): string {
  const id = String(value ?? "").trim();
  if (!META_ID_PATTERN.test(id)) throw new BatchActionError("metaError", 400, { reason: "invalidMetaId" });
  return id;
}

async function loadAdSet(supabase: ServiceClient, clientId: string, adsetId: string): Promise<AdSetRow> {
  const { data, error } = await supabase
    .from("meta_ad_sets")
    .select("id, client_id, ad_account_id, meta_adset_id, name, raw, status, effective_status")
    .eq("client_id", clientId)
    .eq("id", adsetId)
    .maybeSingle();
  if (error) throw new BatchActionError("notFound", 404);
  if (!data) throw new BatchActionError("notFound", 404);
  return data as AdSetRow;
}

async function loadCampaign(supabase: ServiceClient, clientId: string, campaignId: string): Promise<CampaignRow> {
  const { data, error } = await supabase
    .from("meta_campaigns")
    .select("id, client_id, ad_account_id, meta_campaign_id, name, raw, status, effective_status")
    .eq("client_id", clientId)
    .eq("id", campaignId)
    .maybeSingle();
  if (error) throw new BatchActionError("notFound", 404);
  if (!data) throw new BatchActionError("notFound", 404);
  return data as CampaignRow;
}

async function resolveCurrency(
  supabase: ServiceClient,
  clientId: string,
  adAccountId: string | null
): Promise<{ currency: string; digits: number }> {
  if (!adAccountId) throw new BatchActionError("metaError", 400, { reason: "missingAdAccount" });
  const { data, error } = await supabase
    .from("meta_ad_accounts")
    .select("id, meta_account_id, currency")
    .eq("client_id", clientId)
    .eq("id", adAccountId)
    .maybeSingle();
  if (error || !data) throw new BatchActionError("metaError", 400, { reason: "missingAdAccount" });
  const account = data as AdAccountRow;

  let currency = normalizeBatchCurrency(account.currency);
  if (!currency) {
    const rawAccountId = String(account.meta_account_id ?? "").trim().replace(/^act_/, "");
    if (!META_ID_PATTERN.test(rawAccountId)) {
      throw new BatchActionError("metaError", 400, { reason: "missingCurrency" });
    }
    const live = await meta<{ currency?: string }>(`act_${rawAccountId}?fields=currency`);
    currency = normalizeBatchCurrency(live.currency);
    if (!currency) throw new BatchActionError("metaError", 400, { reason: "missingCurrency" });
  }
  return { currency, digits: batchCurrencyDigits(currency) };
}

function toMinorUnits(amount: number, currency: string): number {
  try {
    return budgetMinorUnits(String(amount), currency);
  } catch {
    throw new BatchActionError("invalidInput", 400, { reason: "invalidBudgetForCurrency" });
  }
}

function liveDailyBudgetMinor(live: MetaObjectState): number {
  const minor = Number(live.daily_budget ?? 0);
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new BatchActionError("unsupportedBudgetType", 400);
  return minor;
}

function confirmedMinorUnits(after: MetaObjectState, fallback: number): number {
  const minor = Number(after.daily_budget ?? fallback);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : fallback;
}

function assertBudgetChangeAllowed(previousDailyBudget: number, input: { dailyBudget: number; confirmLargeChange?: boolean }) {
  if (isLargeBudgetJump(previousDailyBudget, input.dailyBudget) && !input.confirmLargeChange) {
    throw new BatchActionError("confirmLargeChangeRequired", 409, {
      previousDailyBudget,
      requestedDailyBudget: input.dailyBudget
    });
  }
}

async function persist(
  supabase: ServiceClient,
  table: "meta_ad_sets" | "meta_campaigns",
  clientId: string,
  id: string,
  values: Record<string, unknown>
) {
  const { error } = await supabase.from(table).update(values).eq("client_id", clientId).eq("id", id);
  // Meta is the source of truth and the write already succeeded; the next sync repairs a failed local mirror.
  if (error) console.error(`[batch-performance-actions] local ${table} update failed`, { id });
}

function revalidate() {
  revalidateCacheTags(...META_DATA_CACHE_TAGS, ...BATCH_CACHE_TAGS);
}

async function updateAdSetBudget(
  supabase: ServiceClient,
  clientId: string,
  input: Extract<BatchMetaActionInput, { action: "update_adset_budget" }>
): Promise<BatchMetaActionResult> {
  const adSet = await loadAdSet(supabase, clientId, input.adsetId);
  const metaId = assertMetaId(adSet.meta_adset_id);
  const { currency, digits } = await resolveCurrency(supabase, clientId, adSet.ad_account_id);

  const live = await meta<MetaObjectState>(`${metaId}?fields=id,name,daily_budget,lifetime_budget,status,effective_status`);
  const previousMinor = liveDailyBudgetMinor(live);
  const previousDailyBudget = previousMinor / 10 ** digits;
  assertBudgetChangeAllowed(previousDailyBudget, input);

  const minorUnits = toMinorUnits(input.dailyBudget, currency);
  await meta(metaId, { daily_budget: minorUnits });
  const after = await readBack(`${metaId}?fields=id,daily_budget,status,effective_status`);

  const confirmedMinor = confirmedMinorUnits(after, minorUnits);
  const status = after.status ?? live.status ?? adSet.status;
  const effectiveStatus = after.effective_status ?? live.effective_status ?? adSet.effective_status;
  const nowIso = new Date().toISOString();
  await persist(supabase, "meta_ad_sets", clientId, adSet.id, {
    raw: { ...asRecord(adSet.raw), daily_budget: String(confirmedMinor), status, effective_status: effectiveStatus },
    status,
    effective_status: effectiveStatus,
    updated_at: nowIso
  });
  revalidate();

  return {
    action: input.action,
    targetId: adSet.id,
    metaId,
    dailyBudget: confirmedMinor / 10 ** digits,
    previousDailyBudget,
    currency,
    status,
    effectiveStatus,
    updatedAt: nowIso
  };
}

async function updateCampaignBudget(
  supabase: ServiceClient,
  clientId: string,
  input: Extract<BatchMetaActionInput, { action: "update_campaign_budget" }>
): Promise<BatchMetaActionResult> {
  const campaign = await loadCampaign(supabase, clientId, input.campaignId);
  const metaId = assertMetaId(campaign.meta_campaign_id);
  const { currency, digits } = await resolveCurrency(supabase, clientId, campaign.ad_account_id);

  const live = await meta<MetaObjectState>(`${metaId}?fields=id,name,daily_budget,lifetime_budget,status,effective_status`);
  const previousMinor = liveDailyBudgetMinor(live);
  const previousDailyBudget = previousMinor / 10 ** digits;
  assertBudgetChangeAllowed(previousDailyBudget, input);

  const minorUnits = toMinorUnits(input.dailyBudget, currency);
  await meta(metaId, { daily_budget: minorUnits });
  const after = await readBack(`${metaId}?fields=id,daily_budget,status,effective_status`);

  const confirmedMinor = confirmedMinorUnits(after, minorUnits);
  const status = after.status ?? live.status ?? campaign.status;
  const effectiveStatus = after.effective_status ?? live.effective_status ?? campaign.effective_status;
  const nowIso = new Date().toISOString();
  await persist(supabase, "meta_campaigns", clientId, campaign.id, {
    raw: { ...asRecord(campaign.raw), daily_budget: String(confirmedMinor), status, effective_status: effectiveStatus },
    status,
    effective_status: effectiveStatus,
    updated_at: nowIso
  });
  revalidate();

  return {
    action: input.action,
    targetId: campaign.id,
    metaId,
    dailyBudget: confirmedMinor / 10 ** digits,
    previousDailyBudget,
    currency,
    status,
    effectiveStatus,
    updatedAt: nowIso
  };
}

async function pauseAdSet(
  supabase: ServiceClient,
  clientId: string,
  input: Extract<BatchMetaActionInput, { action: "pause_adset" }>
): Promise<BatchMetaActionResult> {
  const adSet = await loadAdSet(supabase, clientId, input.adsetId);
  const metaId = assertMetaId(adSet.meta_adset_id);

  await meta(metaId, { status: "PAUSED" });
  const after = await readBack(`${metaId}?fields=id,status,effective_status`);

  const status = after.status ?? "PAUSED";
  const effectiveStatus = after.effective_status ?? "PAUSED";
  const nowIso = new Date().toISOString();
  await persist(supabase, "meta_ad_sets", clientId, adSet.id, {
    raw: { ...asRecord(adSet.raw), status, effective_status: effectiveStatus },
    status,
    effective_status: effectiveStatus,
    updated_at: nowIso
  });
  revalidate();

  return {
    action: input.action,
    targetId: adSet.id,
    metaId,
    status,
    effectiveStatus,
    updatedAt: nowIso
  };
}

export async function executeBatchMetaAction(clientId: string, rawInput: unknown): Promise<BatchMetaActionResult> {
  const input = parseBatchMetaActionInput(rawInput);
  if (typeof clientId !== "string" || !clientId.trim()) throw new BatchActionError("invalidInput", 400);
  if (!process.env.META_SYSTEM_USER_ACCESS_TOKEN?.trim()) throw new BatchActionError("metaUnavailable", 503);

  const supabase = createSupabaseServiceRoleClient();
  switch (input.action) {
    case "update_adset_budget":
      return updateAdSetBudget(supabase, clientId, input);
    case "update_campaign_budget":
      return updateCampaignBudget(supabase, clientId, input);
    case "pause_adset":
      return pauseAdSet(supabase, clientId, input);
  }
}
