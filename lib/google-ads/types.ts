export const MAX_IMPORT_DAYS = 365;

export type GoogleAccount = {
  id: string;
  name: string;
  currency: string;
  timeZone: string;
};

export type GoogleImport = {
  id: string;
  customer_id: string;
  account_name: string;
  currency: string;
  time_zone: string;
  days: number;
  start_date: string;
  end_date: string;
  completed_at: string;
};

export type ReportRow = {
  campaign_id: string;
  campaign_name: string;
  channel: string;
  ad_group_id: string;
  ad_group_name: string;
  ad_id: string;
  ad_name: string;
  status: string;
  impressions: number;
  clicks: number;
  cost_micros: string;
  conversions: number;
  conversion_value: number;
};

export type GoogleErrorCode = "configuration" | "oauth" | "access" | "quota" | "google" | "account" | "invalid" | "client" | "database" | "busy" | "session";

export function formatCustomerId(id: string) {
  return id.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3");
}
