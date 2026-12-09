import "server-only";
import { createHash } from "node:crypto";
import { getRequiredEnv } from "@/lib/env";
import { extractLeadFormIdFromCreative } from "@/lib/batch-launch-plan";
import {
  MetaLaunchError,
  getLiveBatchLeadFormIdOrNull,
  metaLaunchList,
  metaLaunchRequest
} from "@/lib/meta/batch-launch";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/service-role";
import type { BatchLeadFormDiscovery, BatchLeadFormOption, BatchLeadFormWarning } from "@/lib/batch-launch-types";

type LeadFormOptions = { accountId?: string; templateId?: string; fresh?: boolean };
type MetaLeadForm = { id?: string; name?: string; status?: string; locale?: string };

const META_ID = /^\d+$/;
const FORM_FIELDS = "id,name,status,locale";
const MAX_PAGE_FORMS = 500;
const MAX_ENRICHED_FORMS = 50;
const ENRICH_CONCURRENCY = 10;
const TTL = 5 * 60_000;
const cache = new Map<string, { expires: number; promise: Promise<BatchLeadFormDiscovery> }>();

function apiVersion() {
  const version = process.env.META_API_VERSION?.trim() || "v25.0";
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("Ungueltige Meta API Version.");
  return version;
}

export function getLiveBatchLeadForms(
  metaAccountId: string,
  pageId: string,
  options: LeadFormOptions = {}
): Promise<BatchLeadFormDiscovery> {
  if (!/^act_\d+$/.test(metaAccountId)) return Promise.reject(new Error("Ungueltiges Meta-Werbekonto."));
  const page = typeof pageId === "string" ? pageId.trim() : "";
  if (!page) return Promise.resolve({ forms: [], templateFormId: null });
  if (!META_ID.test(page)) return Promise.reject(new Error("Ungueltige Facebook-Seite."));
  const templateId = options.templateId && META_ID.test(options.templateId) ? options.templateId : "";
  const accountId = typeof options.accountId === "string" ? options.accountId : "";
  const tokenHash = createHash("sha256").update(getRequiredEnv("META_SYSTEM_USER_ACCESS_TOKEN")).digest("hex");
  const key = `${process.env.META_API_VERSION || "v25.0"}:${metaAccountId}:${page}:${templateId}:${accountId}:${tokenHash}`;
  const cached = cache.get(key);
  if (!options.fresh && cached && cached.expires > Date.now()) return cached.promise;
  const entry = { expires: Date.now() + TTL, promise: loadLeadForms(page, templateId, accountId) };
  if (cache.size >= 20 && !cache.has(key)) cache.delete(cache.keys().next().value!);
  cache.set(key, entry);
  void entry.promise.then(
    (result) => {
      // Partial discovery must be retried instead of pinning an incomplete form picker.
      if (result.warnings?.length && cache.get(key) === entry) cache.delete(key);
      entry.expires = Date.now() + TTL;
    },
    () => {
      if (cache.get(key) === entry) cache.delete(key);
    }
  );
  return entry.promise;
}

// Page tokens are only sent as a header and never appear in errors, logs or return values.
async function listWithPageToken(pageId: string, pageToken: string) {
  const version = apiVersion();
  const forms: MetaLeadForm[] = [];
  let after: string | undefined;
  do {
    const url = new URL(`https://graph.facebook.com/${version}/${pageId}/leadgen_forms`);
    url.searchParams.set("fields", FORM_FIELDS);
    url.searchParams.set("limit", "100");
    if (after) url.searchParams.set("after", after);
    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${pageToken}` },
        cache: "no-store",
        signal: AbortSignal.timeout(35000)
      });
    } catch {
      throw new MetaLaunchError("Meta Lead-Formulare konnten nicht geladen werden.");
    }
    const payload = (await response.json().catch(() => null)) as {
      data?: MetaLeadForm[];
      paging?: { next?: string; cursors?: { after?: string } };
      error?: { message?: string; code?: number };
    } | null;
    if (!payload || !response.ok || payload.error || !Array.isArray(payload.data))
      throw new MetaLaunchError(
        `Meta Lead-Formulare konnten nicht geladen werden (${response.status}).`,
        false,
        payload?.error?.code !== undefined ? { code: payload.error.code } : undefined
      );
    forms.push(...payload.data);
    after = payload.paging?.next ? payload.paging.cursors?.after : undefined;
  } while (after && forms.length < MAX_PAGE_FORMS);
  return forms.slice(0, MAX_PAGE_FORMS);
}

async function loadPageForms(pageId: string): Promise<MetaLeadForm[] | null> {
  try {
    const { access_token: pageToken } = await metaLaunchRequest<{ access_token?: string }>(
      `${pageId}?fields=access_token`
    );
    if (typeof pageToken === "string" && pageToken) return await listWithPageToken(pageId, pageToken);
  } catch {
    // Fall through to the system user token; it may hold leads_retrieval on the page directly.
  }
  try {
    return (await metaLaunchList<MetaLeadForm>(`${pageId}/leadgen_forms?fields=${FORM_FIELDS}&limit=100`)).slice(
      0,
      MAX_PAGE_FORMS
    );
  } catch {
    return null;
  }
}

async function loadAccountFormIds(accountId: string, pageId: string) {
  if (!accountId) return [];
  try {
    const { data, error } = await createSupabaseServiceRoleClient()
      .from("creatives")
      .select("raw")
      .eq("ad_account_id", accountId)
      .limit(500);
    if (error || !Array.isArray(data)) return [];
    const ids = new Set<string>();
    for (const row of data as { raw?: unknown }[]) {
      const raw = row?.raw as { object_story_spec?: { page_id?: unknown } } | null | undefined;
      const creativePage = raw?.object_story_spec?.page_id;
      // Forms belong to a page; skip creatives that explicitly ran on a different page.
      if (creativePage !== undefined && creativePage !== null && String(creativePage) !== pageId) continue;
      const id = extractLeadFormIdFromCreative(raw);
      if (id) ids.add(id);
    }
    return [...ids];
  } catch {
    return [];
  }
}

async function enrichForms(ids: string[]) {
  const found = new Map<string, MetaLeadForm>();
  const queue = ids.slice(0, MAX_ENRICHED_FORMS);
  for (let index = 0; index < queue.length; index += ENRICH_CONCURRENCY) {
    const chunk = queue.slice(index, index + ENRICH_CONCURRENCY);
    const results = await Promise.allSettled(
      chunk.map((id) => metaLaunchRequest<MetaLeadForm>(`${id}?fields=${FORM_FIELDS}`))
    );
    results.forEach((result, position) => {
      if (result.status === "fulfilled" && String(result.value?.id ?? chunk[position]) === chunk[position])
        found.set(chunk[position], result.value);
    });
  }
  return found;
}

function option(form: MetaLeadForm, id: string, source: BatchLeadFormOption["source"]): BatchLeadFormOption {
  const name = typeof form.name === "string" && form.name.trim() ? form.name.trim() : `Meta Formular ${id}`;
  const status = typeof form.status === "string" && form.status.trim() ? form.status.trim().toUpperCase() : "UNKNOWN";
  return { id, name, status, locale: typeof form.locale === "string" && form.locale ? form.locale : null, source };
}

async function loadLeadForms(pageId: string, templateId: string, accountId: string): Promise<BatchLeadFormDiscovery> {
  const warnings: BatchLeadFormWarning[] = [];
  const [pageForms, template, accountIds] = await Promise.all([
    loadPageForms(pageId),
    templateId
      ? getLiveBatchLeadFormIdOrNull(templateId).then(
          (id) => ({ ok: true as const, id }),
          () => ({ ok: false as const, id: null })
        )
      : Promise.resolve({ ok: true as const, id: null }),
    loadAccountFormIds(accountId, pageId)
  ]);
  if (!pageForms) warnings.push("pageFormsUnavailable");
  if (!template.ok) warnings.push("templateFormsUnavailable");

  const forms = new Map<string, BatchLeadFormOption>();
  for (const form of pageForms ?? []) {
    const id = String(form?.id ?? "");
    if (META_ID.test(id) && !forms.has(id)) forms.set(id, option(form, id, "page"));
  }
  const fallback: { id: string; source: "template" | "account" }[] = [];
  if (template.id && !forms.has(template.id)) fallback.push({ id: template.id, source: "template" });
  for (const id of accountIds)
    if (!forms.has(id) && !fallback.some((item) => item.id === id)) fallback.push({ id, source: "account" });
  const enriched = await enrichForms(fallback.map((item) => item.id));
  for (const { id, source } of fallback) forms.set(id, option(enriched.get(id) ?? {}, id, source));

  const sorted = [...forms.values()].sort(
    (a, b) =>
      Number(b.status === "ACTIVE") - Number(a.status === "ACTIVE") ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id)
  );
  return { forms: sorted, templateFormId: template.id ?? null, ...(warnings.length ? { warnings } : {}) };
}

const INACTIVE = ["ARCHIVED", "DELETED"];

export async function validateLiveBatchLeadForm(
  metaAccountId: string,
  pageId: string,
  leadFormId: string,
  options: { accountId?: string; templateId?: string } = {}
): Promise<void> {
  if (typeof leadFormId !== "string" || !META_ID.test(leadFormId))
    throw new Error("Bitte ein gueltiges Meta Lead-Formular auswaehlen.");
  if (typeof pageId !== "string" || !META_ID.test(pageId))
    throw new Error("Fuer Meta Lead-Formulare wird eine gueltige Facebook-Seite benoetigt.");
  // Launch-time checks always use fresh Meta data; the picker cache may be minutes old.
  const discovery = await getLiveBatchLeadForms(metaAccountId, pageId, { ...options, fresh: true });
  const form = discovery.forms.find((item) => item.id === leadFormId);
  if (form && INACTIVE.includes(form.status))
    throw new Error("Das ausgewaehlte Meta Lead-Formular ist archiviert oder nicht mehr aktiv.");
  if (form?.source === "page") return;
  if (!discovery.warnings?.includes("pageFormsUnavailable"))
    // The complete page list was loaded and does not contain this form.
    throw new Error("Das ausgewaehlte Meta Lead-Formular gehoert nicht zur gewaehlten Facebook-Seite.");
  if (form && form.status !== "UNKNOWN") return;
  let direct: MetaLeadForm | null = null;
  try {
    direct = await metaLaunchRequest<MetaLeadForm>(`${leadFormId}?fields=id,name,status`);
  } catch {
    direct = null;
  }
  if (direct && String(direct.id ?? leadFormId) === leadFormId) {
    if (INACTIVE.includes(String(direct.status ?? "").toUpperCase()))
      throw new Error("Das ausgewaehlte Meta Lead-Formular ist archiviert oder nicht mehr aktiv.");
    return;
  }
  // Without page or form read access, only trust forms already running on this account's creatives.
  if (form) return;
  throw new Error("Das ausgewaehlte Meta Lead-Formular wurde fuer diese Facebook-Seite nicht gefunden.");
}
