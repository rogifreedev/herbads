// Read-only smoke test. Run with node --conditions=react-server --require tsx/cjs scripts/verify-meta-api.ts
import { META_API_VERSION, metaGraphUrl } from "../lib/meta/version";
import { BATCH_CAMPAIGN_FIELDS, BATCH_TEMPLATE_FIELDS } from "../lib/meta/batch-launch";
import { AI_DISCLOSURE_CREATIVE_FIELDS } from "../lib/batch-ai-disclosure";
import { CATALOG_CREATIVE_FIELDS } from "../lib/batch-product-extension";

type Account = { id: string; account_status: number };

async function check<T = unknown>(label: string, path: string, fields: string, params: Record<string, string> = {}) {
  const url = metaGraphUrl(path);
  url.search = new URLSearchParams({ fields, limit: "1", ...params }).toString();
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${process.env.META_SYSTEM_USER_ACCESS_TOKEN}` },
    redirect: "error", signal: AbortSignal.timeout(30000)
  });
  const result = await response.json() as { data?: T[]; error?: { code?: number; error_subcode?: number } };
  const version = response.headers.get("facebook-api-version");
  // Do not log any response data, request URLs, account IDs or credentials.
  console.log("Meta check", label, response.status, version ?? "no version header",
    result.error?.code ?? "", result.error?.error_subcode ?? "");
  if (!response.ok || !Array.isArray(result.data) || version !== META_API_VERSION) throw new Error();
  return result.data;
}

async function verify() {
  if (!process.env.META_SYSTEM_USER_ACCESS_TOKEN?.trim()) throw new Error();
  const accounts = await check<Account>("accounts", "me/adaccounts", "id,account_status", { limit: "100" });
  const account = accounts.find(({ id, account_status }) => /^act_\d+$/.test(id) && account_status === 1);
  if (!account) throw new Error();
  const requests = [
    check("campaigns", `${account.id}/campaigns`, BATCH_CAMPAIGN_FIELDS),
    check("adsets", `${account.id}/adsets`, BATCH_TEMPLATE_FIELDS),
    check("ads", `${account.id}/ads`, "id,status,effective_status,creative{id}"),
    check("creatives", `${account.id}/adcreatives`,
      [...new Set(`${AI_DISCLOSURE_CREATIVE_FIELDS},${CATALOG_CREATIVE_FIELDS},object_story_spec,asset_feed_spec`.split(","))].join(",")),
    check("insights", `${account.id}/insights`, "date_start,ad_id,impressions,spend,actions,video_thruplay_watched_actions",
      { date_preset: "yesterday", level: "ad", time_increment: "1", use_account_attribution_setting: "true" })
  ];
  const checks = await Promise.allSettled(requests);
  if (checks.some((result) => result.status === "rejected")) throw new Error();
}

verify().catch(() => {
  console.error("Meta verification failed. Check access, response versions and field availability.");
  process.exitCode = 1;
});
