import Link from "next/link";
import { ArrowLeft, ChevronRight, Settings } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { latestImport, loadReport } from "@/lib/google-ads/import";
import { GoogleImportError } from "@/lib/google-ads/api";
import { formatCustomerId } from "@/lib/google-ads/types";

type Props = {
  params: Promise<{ clientId: string }>;
  searchParams: Promise<{ campaign?: string }>;
};

export default async function GoogleCampaigns({ params, searchParams }: Props) {
  const [{ clientId }, { campaign }, t, locale] = await Promise.all([params, searchParams, getTranslations("googleAds"), getLocale()]);
  const path = `/clients/${clientId}/google-ads`;
  const id = typeof campaign === "string" && /^\d+$/.test(campaign) ? campaign : undefined;
  const last = await latestImport(clientId).catch((error) =>
    error instanceof GoogleImportError ? error.code : "database" as const);
  if (typeof last === "string") return <Alert variant="warning">{t(`errors.${last}`)}</Alert>;
  const rows = last ? await loadReport(clientId, last.id, id).catch(() => null) : [];
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: last?.currency ?? "EUR" });
  const totals = rows?.reduce((sum, row) => ({
    cost: sum.cost + Number(row.cost_micros), clicks: sum.clicks + row.clicks,
    impressions: sum.impressions + row.impressions, conversions: sum.conversions + row.conversions
  }), { cost: 0, clicks: 0, impressions: 0, conversions: 0 });
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm uppercase tracking-[0.22em] text-primary">Google Ads</p>
          <h2 className="mt-2 font-heading text-4xl">{id ? t("adTitle", { name: rows?.[0]?.campaign_name ?? id }) : t("campaigns")}</h2>
          {last && <p className="mt-2 text-sm text-muted-foreground">
            {last.account_name} · {formatCustomerId(last.customer_id)} · {last.start_date} – {last.end_date} · {last.time_zone}
          </p>}
        </div>
        <Button asChild variant={last ? "outline" : "default"}>
          <Link href={`${path}/settings`}><Settings className="mr-2 h-4 w-4" />{last ? t("settings") : t("setup")}</Link>
        </Button>
      </header>
      {id && <Button asChild variant="ghost"><Link href={`${path}/campaigns`}><ArrowLeft className="mr-2 h-4 w-4" />{t("campaigns")}</Link></Button>}
      {!rows ? <Alert variant="warning">{t("errors.database")}</Alert> :
        !rows.length || !totals ? <Card className="p-6 text-sm text-muted-foreground">{t(!last ? "noImport" : id ? "noAds" : "empty")}</Card> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {([
              ["cost", money.format(totals.cost / 1e6)], ["impressions", number.format(totals.impressions)],
              ["clicks", number.format(totals.clicks)], ["conversions", number.format(totals.conversions)]
            ] as const).map(([key, value]) => (
              <Card key={key} className="p-4">
                <p className="text-sm text-muted-foreground">{t(key)}</p>
                <p className="mt-1 break-words font-heading text-2xl tabular-nums">{value}</p>
              </Card>
            ))}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t(id ? "ad" : "campaign")}</TableHead>
                <TableHead>{t(id ? "group" : "channel")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                {(["cost", "impressions", "clicks", "conversions", "value"] as const).map((key) =>
                  <TableHead key={key} className="text-right">{t(key)}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={`${row.campaign_id}-${row.ad_group_id}-${row.ad_id}`} className="tabular-nums">
                  <TableCell className="min-w-52">
                    {id ? row.ad_name : <Link className="inline-flex items-center gap-1 font-semibold hover:text-primary" prefetch={false}
                      href={`${path}/campaigns?campaign=${row.campaign_id}`}>{row.campaign_name}<ChevronRight className="h-4 w-4 shrink-0 text-primary" /></Link>}
                    <p className="text-xs text-muted-foreground">{row.ad_id || row.campaign_id}</p>
                  </TableCell>
                  <TableCell>{id ? row.ad_group_name : row.channel.replaceAll("_", " ")}</TableCell>
                  <TableCell className="text-xs">{row.status}</TableCell>
                  <TableCell className="whitespace-nowrap text-right">{money.format(Number(row.cost_micros) / 1e6)}</TableCell>
                  <TableCell className="text-right">{number.format(row.impressions)}</TableCell>
                  <TableCell className="text-right">{number.format(row.clicks)}</TableCell>
                  <TableCell className="text-right">{number.format(row.conversions)}</TableCell>
                  <TableCell className="whitespace-nowrap text-right">{money.format(row.conversion_value)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="text-xs text-muted-foreground">{t(id ? "adsNote" : "campaignNote")}</p>
        </>
      )}
    </div>
  );
}
