import "server-only";

import { MAX_IMPORT_DAYS, type GoogleAccount, type GoogleErrorCode, type ReportRow } from "./types";

export class GoogleImportError extends Error {
  constructor(public readonly code: GoogleErrorCode) {
    super(code);
  }
}

export function googleConfig() {
  const pinnedManager = process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.trim();
  const manager = pinnedManager?.replace(/[-\s]/g, "");
  const developer = process.env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim();
  const client_id = process.env.GOOGLE_ADS_CLIENT_ID?.trim();
  const client_secret = process.env.GOOGLE_ADS_CLIENT_SECRET?.trim();
  const refresh_token = process.env.GOOGLE_ADS_REFRESH_TOKEN?.trim();
  const version = process.env.GOOGLE_ADS_API_VERSION?.trim() || "v26";
  if ((pinnedManager && !/^\d{10}$/.test(manager ?? "")) || !developer || !client_id || !client_secret || !refresh_token || !/^v\d+$/.test(version)) {
    return null;
  }
  return { manager, developer, version, oauth: { client_id, client_secret, refresh_token } };
}

export function validateImport(input: unknown) {
  const { customerId, days } = (input ?? {}) as Record<string, unknown>;
  if (typeof customerId !== "string" || !/^\d{10}$/.test(customerId) ||
      typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > MAX_IMPORT_DAYS) {
    throw new GoogleImportError("invalid");
  }
  return { customerId, days };
}

export function reportDates(timeZone: string, days: number, now = new Date()) {
  // Subtract calendar days from the local date, including across DST changes.
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short" }).format(now);
  const ago = (n: number) => new Date(Date.parse(today + "T00:00:00Z") - n * 86400000).toISOString().slice(0, 10);
  return { start_date: ago(days), end_date: ago(1) };
}

async function googleRequest<T>(url: string, options: RequestInit, oauth = false): Promise<T> {
  try {
    const response = await fetch(url, {
      ...options, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(45000)
    });
    if (!response.ok) {
      if (response.status === 429) throw new GoogleImportError("quota");
      if (oauth || response.status === 401) throw new GoogleImportError("oauth");
      if (response.status === 403) throw new GoogleImportError("access");
      throw new GoogleImportError("google");
    }
    return await response.json();
  } catch (error) {
    // Never propagate provider payloads, headers or OAuth diagnostics to the browser.
    if (error instanceof GoogleImportError) throw error;
    throw new GoogleImportError("google");
  }
}

type CustomerResult = {
  customerClient: { id: string; descriptiveName?: string; currencyCode: string; timeZone: string; manager: boolean; status: string };
};

type MetricResult = {
  campaign: { id: string; name: string; status: string; advertisingChannelType: string };
  adGroup?: { id: string; name: string };
  adGroupAd?: { status: string; ad: { id: string; name?: string; type: string } };
  segments: { date: string };
  metrics: { impressions?: string; clicks?: string; costMicros?: string; conversions?: number; conversionsValue?: number };
};

export async function connectGoogleAds() {
  const config = googleConfig();
  if (!config) throw new GoogleImportError("configuration");
  const { manager, developer, version, oauth } = config;
  const token = await googleRequest<{ access_token?: string }>("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ ...oauth, grant_type: "refresh_token" })
  }, true);
  if (!token.access_token) throw new GoogleImportError("oauth");

  const base = `https://googleads.googleapis.com/${version}/customers`;
  const headers = { Authorization: `Bearer ${token.access_token}`, "developer-token": developer };
  // Keep the access path server-side, scoped to this OAuth session and import.
  const loginByCustomer = new Map<string, string>();

  async function* search<T>(customerId: string, query: string, loginId: string) {
    let pageToken: string | undefined;
    do {
      const page: { results?: T[]; nextPageToken?: string } = await googleRequest(
        `${base}/${customerId}/googleAds:search`,
        {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/json",
            "login-customer-id": loginId
          },
          body: JSON.stringify({ query, pageToken })
        }
      );
      yield page.results ?? [];
      pageToken = page.nextPageToken;
    } while (pageToken);
  }

  async function accessibleRoots() {
    if (manager) return [manager];
    const response = await googleRequest<{ resourceNames?: string[] }>(
      `${base}:listAccessibleCustomers`, { method: "GET", headers }
    );
    const ids = (response.resourceNames ?? []).flatMap((name) => {
      const match = /^customers\/(\d{10})$/.exec(name);
      return match ? [match[1]] : [];
    });
    return [...new Set(ids)].sort();
  }

  async function managedAccounts(root: string) {
    const accounts: GoogleAccount[] = [];
    const query = `SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code,
      customer_client.time_zone, customer_client.manager, customer_client.status
      FROM customer_client WHERE customer_client.level > 0 AND customer_client.manager = FALSE AND customer_client.status = 'ENABLED'`;
    for await (const page of search<CustomerResult>(root, query, root)) {
      for (const { customerClient: c } of page) {
        if (c.manager || c.status !== "ENABLED" || c.id === root || !/^\d{10}$/.test(c.id)) continue;
        accounts.push({ id: c.id, name: c.descriptiveName || c.id, currency: c.currencyCode, timeZone: c.timeZone });
      }
    }
    return accounts;
  }

  async function accounts(): Promise<GoogleAccount[]> {
    loginByCustomer.clear();
    const results = new Map<string, GoogleAccount>();
    const roots = await accessibleRoots();
    let denied = false;
    // A user may have access to multiple MCCs, including nested or overlapping ones.
    for (let i = 0; i < roots.length; i += 4) {
      const batch = await Promise.all(roots.slice(i, i + 4).map(async (root) => {
        try {
          return { root, accounts: await managedAccounts(root) };
        } catch (error) {
          if (!(error instanceof GoogleImportError) || error.code !== "access") throw error;
          denied = true;
          return { root, accounts: [] };
        }
      }));
      for (const group of batch) {
        for (const account of group.accounts) {
          if (results.has(account.id)) continue;
          results.set(account.id, account);
          loginByCustomer.set(account.id, group.root);
        }
      }
    }
    if (denied && !results.size) throw new GoogleImportError("access");
    return [...results.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async function* daily(account: GoogleAccount, dates: ReturnType<typeof reportDates>, ads: boolean) {
    // Campaign totals are authoritative even for formats without ad_group_ad rows (e.g. Performance Max).
    const adFields = ads ? "ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.status," : "";
    const query = `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
      ${adFields} segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros,
      metrics.conversions, metrics.conversions_value FROM ${ads ? "ad_group_ad" : "campaign"}
      WHERE segments.date BETWEEN '${dates.start_date}' AND '${dates.end_date}'`;
    const loginId = loginByCustomer.get(account.id);
    if (!loginId) throw new GoogleImportError("account");
    for await (const page of search<MetricResult>(account.id, query, loginId)) {
      yield page.map(({ campaign, adGroup, adGroupAd, metrics, segments }): ReportRow & { day: string } => {
        if (!campaign?.id || !segments?.date || !metrics || (ads && (!adGroup?.id || !adGroupAd?.ad.id))) {
          throw new GoogleImportError("google");
        }
        return {
          day: segments.date, campaign_id: campaign.id, campaign_name: campaign.name,
          channel: campaign.advertisingChannelType, ad_group_id: adGroup?.id ?? "", ad_group_name: adGroup?.name ?? "",
          ad_id: adGroupAd?.ad.id ?? "", ad_name: adGroupAd?.ad.name || adGroupAd?.ad.type || "",
          status: adGroupAd?.status ?? campaign.status, impressions: Number(metrics.impressions ?? 0),
          clicks: Number(metrics.clicks ?? 0), cost_micros: metrics.costMicros ?? "0",
          conversions: metrics.conversions ?? 0, conversion_value: metrics.conversionsValue ?? 0
        };
      });
    }
  }

  return { accounts, daily };
}
