import { getTranslations } from "next-intl/server";
import { GoogleAdsSettings } from "@/components/google-ads-settings";
import { Alert } from "@/components/ui/alert";
import { latestImport } from "@/lib/google-ads/import";
import { googleConfig, GoogleImportError } from "@/lib/google-ads/api";

export default async function GoogleSettings({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const t = await getTranslations("googleAds");
  const last = await latestImport(clientId).catch((error) =>
    error instanceof GoogleImportError ? error.code : "database" as const);
  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm uppercase tracking-[0.22em] text-primary">Google Ads</p>
        <h2 className="mt-2 font-heading text-4xl">{t("settings")}</h2>
      </header>
      {typeof last === "string" ? <Alert variant="warning">{t(`errors.${last}`)}</Alert> :
        <GoogleAdsSettings key={clientId} clientId={clientId} last={last} configured={Boolean(googleConfig())} />}
    </div>
  );
}
