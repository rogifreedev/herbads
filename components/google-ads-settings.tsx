"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Download, LoaderCircle, RefreshCw } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatCustomerId, MAX_IMPORT_DAYS, type GoogleAccount, type GoogleErrorCode, type GoogleImport } from "@/lib/google-ads/types";

type Props = { clientId: string; last: GoogleImport | null; configured: boolean };

function responseError(status: number, code: unknown): GoogleErrorCode {
  if (status === 401 || (status === 403 && code !== "account")) return "session";
  switch (code) {
    case "configuration": case "oauth": case "access": case "quota": case "account":
    case "invalid": case "client": case "database": case "busy":
      return code;
    default:
      return "google";
  }
}

export function GoogleAdsSettings({ clientId, last, configured }: Props) {
  const t = useTranslations("googleAds");
  const locale = useLocale();
  const router = useRouter();
  const api = `/api/clients/${clientId}/google-ads`;
  const [accounts, setAccounts] = useState<GoogleAccount[]>([]);
  const [selected, setSelected] = useState(last?.customer_id ?? "");
  const [days, setDays] = useState(String(last?.days ?? 30));
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(configured);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<GoogleErrorCode | null>(null);
  const [result, setResult] = useState<{ campaigns: number; ads: number } | null>(null);
  const account = accounts.find((item) => item.id === selected);

  useEffect(() => {
    if (!configured) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(api, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) setError(responseError(response.status, data.error));
        else setAccounts(data.accounts);
      } catch {
        if (!controller.signal.aborted) setError("google");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [api, configured, refresh]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!account || running || loading) return;
    setRunning(true);
    setResult(null);
    setError(null);
    try {
      const response = await fetch(api, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerId: account.id, days: Number(days) })
      });
      const data = await response.json();
      if (!response.ok) setError(responseError(response.status, data.error));
      else {
        setResult({ campaigns: data.campaigns, ads: data.ads });
        router.refresh();
      }
    } catch {
      setError("google");
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader>
          <CardTitle>{t("importTitle")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-5">
            {!configured && <Alert variant="warning">{t("errors.configuration")}</Alert>}
            <div className="space-y-2">
              <label className="text-sm font-semibold" htmlFor="google-customer">{t("account")}</label>
              <div className="flex items-center gap-2">
                <select id="google-customer" required value={account?.id ?? ""} disabled={loading || running || !accounts.length}
                  className="h-10 min-w-0 flex-1 truncate rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
                  onChange={(event) => { setSelected(event.target.value); setResult(null); setError(null); }}>
                  <option value="">{loading ? t("loading") : t("choose")}</option>
                  {accounts.map((item) => <option key={item.id} value={item.id}>{item.name} · {formatCustomerId(item.id)}</option>)}
                </select>
                <Button type="button" variant="outline" size="icon" aria-label={t("reload")} title={t("reload")}
                  disabled={!configured || running || loading}
                  onClick={() => { setLoading(true); setAccounts([]); setError(null); setRefresh(refresh + 1); }}>
                  <RefreshCw className={loading ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
                </Button>
              </div>
              {account && <p className="text-xs text-muted-foreground">{account.currency} · {account.timeZone}</p>}
              {configured && !loading && !error && !accounts.length && <Alert variant="warning">{t("noAccounts")}</Alert>}
              {!loading && !error && selected && !account && accounts.length > 0 && <Alert variant="warning">{t("errors.account")}</Alert>}
              {last && account && last.customer_id !== account.id && <Alert variant="warning">{t("change", { name: last.account_name })}</Alert>}
            </div>
            <div className="space-y-2">
              <label htmlFor="google-days" className="text-sm font-semibold">{t("days")}</label>
              <Input type="number" id="google-days" required min={1} max={MAX_IMPORT_DAYS} step={1} value={days}
                className="max-w-32" disabled={running} onChange={(event) => { setDays(event.target.value); setResult(null); }} />
              <p className="text-xs text-muted-foreground">{t("window", { max: MAX_IMPORT_DAYS })}</p>
            </div>
            <Button type="submit" className="gap-2" disabled={!account || loading || running}>
              {running ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {running ? t("running") : t("import")}
            </Button>
            {error && <Alert variant="destructive">{t(`errors.${error}`)}</Alert>}
            {result && <Alert variant="success">{t("success", result)}</Alert>}
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>{t("last")}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {last ? (
            <div className="space-y-1 text-sm">
              <p className="font-semibold">{last.account_name} · {formatCustomerId(last.customer_id)}</p>
              <p>{last.start_date} – {last.end_date} · {last.time_zone}</p>
              <p className="text-muted-foreground">{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: last.time_zone }).format(new Date(last.completed_at))}</p>
            </div>
          ) : <p className="text-sm text-muted-foreground">{t("noImport")}</p>}
          {(last || result) && <Button asChild variant="outline">
            <Link href={`/clients/${clientId}/google-ads/campaigns`} prefetch={false}>{t("show")}<ArrowRight className="ml-2 h-4 w-4" /></Link>
          </Button>}
        </CardContent>
      </Card>
    </section>
  );
}
