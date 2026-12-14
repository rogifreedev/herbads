import "server-only";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/service-role";
import { connectGoogleAds, GoogleImportError, reportDates, validateImport } from "./api";
import type { GoogleImport, ReportRow } from "./types";

export async function assertGoogleClient(clientId: string) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(clientId)) throw new GoogleImportError("client");
  const db = createSupabaseServiceRoleClient();
  const { data, error } = await db.from("clients").select("id").eq("id", clientId).maybeSingle();
  if (error) throw new GoogleImportError("database");
  if (!data) throw new GoogleImportError("client");
  return db;
}

export async function latestImport(clientId: string): Promise<GoogleImport | null> {
  const db = await assertGoogleClient(clientId);
  const { data, error } = await db.from("google_ads_imports")
    .select("id,customer_id,account_name,currency,time_zone,days,start_date,end_date,completed_at")
    .eq("client_id", clientId).not("completed_at", "is", null)
    .order("completed_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new GoogleImportError("database");
  return data;
}

export async function loadReport(clientId: string, importId: string, campaignId?: string) {
  const db = createSupabaseServiceRoleClient();
  const rows: ReportRow[] = [];
  const size = 500;
  while (true) {
    const { data, error } = await db.rpc("google_ads_report", {
      p_client_id: clientId, p_import_id: importId, p_campaign_id: campaignId ?? null
    }).range(rows.length, rows.length + size - 1);
    if (error) throw new GoogleImportError("database");
    rows.push(...data);
    if (data.length < size) return rows;
  }
}

export async function importGoogleAds(clientId: string, input: unknown) {
  const { customerId, days } = validateImport(input);
  const db = await assertGoogleClient(clientId);
  const google = await connectGoogleAds();
  // Never trust a customer ID, account metadata or time zone supplied by a browser.
  const account = (await google.accounts()).find((item) => item.id === customerId);
  if (!account) throw new GoogleImportError("account");
  const dates = reportDates(account.timeZone, days);

  // Recover abandoned staging rows after a platform timeout. The route runs for at most 5 min.
  const { error: cleanupError } = await db.from("google_ads_imports").delete()
    .eq("client_id", clientId).is("completed_at", null).lt("started_at", new Date(Date.now() - 600000).toISOString());
  if (cleanupError) throw new GoogleImportError("database");
  const { data: run, error } = await db.from("google_ads_imports").insert({
    client_id: clientId, customer_id: account.id, account_name: account.name, currency: account.currency,
    time_zone: account.timeZone, days, ...dates
  }).select("id").single();
  if (error || !run) throw new GoogleImportError(error?.code === "23505" ? "busy" : "database");

  try {
    const campaigns = new Set<string>();
    const ads = new Set<string>();
    for (const byAd of [false, true]) {
      for await (const page of google.daily(account, dates, byAd)) {
        for (let i = 0; i < page.length; i += 1000) {
          const chunk = page.slice(i, i + 1000).map((row) => {
            if (byAd) ads.add(`${row.ad_group_id}:${row.ad_id}`);
            else campaigns.add(row.campaign_id);
            return { ...row, import_id: run.id };
          });
          const { error } = await db.from("google_ads_daily").insert(chunk);
          if (error) throw new GoogleImportError("database");
        }
      }
    }
    const { error: finishError } = await db.rpc("finish_google_ads_import", { p_client_id: clientId, p_import_id: run.id });
    if (finishError) throw new GoogleImportError("database");
    return { campaigns: campaigns.size, ads: ads.size, ...dates };
  } catch (failure) {
    await db.from("google_ads_imports").delete().eq("id", run.id).is("completed_at", null);
    throw failure;
  }
}
