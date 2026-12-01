"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { BatchCatalogOption, BatchCatalogWarning, BatchProductExtension } from "@/lib/batch-launch-types";

type Options = { key: string; items?: BatchCatalogOption[]; error?: string; warnings?: BatchCatalogWarning[] };
const selectClass = "h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50";

export function BatchCatalogFields({ endpoint, accountId, value, supported, onChange, onReadyChange }: {
  endpoint: string;
  accountId: string;
  value?: BatchProductExtension;
  supported: boolean;
  onChange: (value: BatchProductExtension | undefined) => void;
  onReadyChange: (ready: boolean) => void;
}) {
  const t = useTranslations("batchLaunch.catalogProducts");
  const [catalogState, setCatalogState] = useState<Options>();
  const [setState, setSetState] = useState<Options>();
  const [revision, setRevision] = useState(0);
  const enabled = value !== undefined;
  const catalogKey = `${accountId}:${revision}`;
  const setKey = `${catalogKey}:${value?.catalogId ?? ""}`;
  const catalogs = catalogState?.key === catalogKey ? catalogState : undefined;
  const sets = setState?.key === setKey ? setState : undefined;
  const selectedCatalog = catalogs?.items?.find((item) => item.id === value?.catalogId);
  const selectedSet = sets?.items?.find((item) => item.id === value?.productSetId);
  const ready = !enabled || Boolean(supported && selectedCatalog && selectedSet && selectedSet.productCount !== 0);

  useEffect(() => onReadyChange(ready), [ready, enabled, value?.catalogId, value?.productSetId, onReadyChange]);

  useEffect(() => {
    if (!enabled || !accountId) return;
    const controller = new AbortController();
    fetch(`${endpoint}/launch/catalogs?accountId=${encodeURIComponent(accountId)}${revision ? "&refresh=1" : ""}`,
      { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? t("loadError"));
        if (!controller.signal.aborted) setCatalogState({ key: catalogKey, items: data.catalogs, warnings: data.warnings });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setCatalogState({ key: catalogKey, error: error instanceof Error ? error.message : t("loadError") });
      });
    return () => controller.abort();
  }, [enabled, accountId, endpoint, catalogKey, revision, t]);

  useEffect(() => {
    if (!enabled || !selectedCatalog) return;
    const controller = new AbortController();
    fetch(`${endpoint}/launch/catalogs?accountId=${encodeURIComponent(accountId)}&catalogId=${selectedCatalog.id}${revision ? "&refresh=1" : ""}`,
      { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? t("loadError"));
        if (!controller.signal.aborted) setSetState({ key: setKey, items: data.productSets });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setSetState({ key: setKey, error: error instanceof Error ? error.message : t("loadError") });
      });
    return () => controller.abort();
  }, [enabled, accountId, endpoint, selectedCatalog, setKey, revision, t]);

  const error = catalogs?.error || sets?.error;
  const loading = enabled && (!catalogs || (selectedCatalog && !sets));
  return (
    <section id="launch-catalog" tabIndex={-1} className="space-y-4 border-b border-border pb-6">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="launch-catalog-enabled" className="flex min-w-0 cursor-pointer items-center gap-3 text-base">
          <input id="launch-catalog-enabled" type="checkbox" checked={enabled}
            className="h-4 w-4 shrink-0 accent-primary"
            onChange={(event) => onChange(event.target.checked ? { catalogId: "", productSetId: "" } : undefined)} />
          {t("enabled")}
        </Label>
        {enabled ? <Button type="button" variant="outline" size="icon" title={t("refresh")} aria-label={t("refresh")}
          onClick={() => setRevision((current) => current + 1)} disabled={Boolean(loading)}>
          <RefreshCw className="h-4 w-4" />
        </Button> : null}
      </div>
      {enabled ? <>
        {!supported ? <Alert variant="warning"><AlertDescription>{t("unsupported")}</AlertDescription></Alert> : null}
        {loading ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />{t("loading")}
        </p> : null}
        {error ? <Alert variant="warning"><AlertDescription>{error}</AlertDescription></Alert> : null}
        {catalogs?.warnings?.length ? <Alert variant="warning"><AlertDescription>
          {catalogs.warnings.map((warning) => <p key={warning}>{t(warning)}</p>)}
        </AlertDescription></Alert> : null}
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <Label htmlFor="launch-catalog-id">{t("catalog")}</Label>
            <select id="launch-catalog-id" className={selectClass} value={value.catalogId} disabled={!catalogs?.items}
              onChange={(event) => onChange({ catalogId: event.target.value, productSetId: "" })}>
              <option value="">{t("selectCatalog")}</option>
              {value.catalogId && !selectedCatalog ? <option value={value.catalogId} disabled>{t("unavailable", { id: value.catalogId })}</option> : null}
              {catalogs?.items?.map((item) => <option key={item.id} value={item.id} disabled={item.productCount === 0}>{item.name}</option>)}
            </select>
            {catalogs?.items?.length === 0 ? <p className="text-sm text-muted-foreground">{t("noCatalogs")}</p> : null}
          </div>
          <div className="min-w-0 space-y-2">
            <Label htmlFor="launch-product-set-id">{t("productSet")}</Label>
            <select id="launch-product-set-id" className={selectClass} value={value.productSetId} disabled={!selectedCatalog || !sets?.items}
              onChange={(event) => onChange({ ...value, productSetId: event.target.value })}>
              <option value="">{t("selectSet")}</option>
              {value.productSetId && !selectedSet ? <option value={value.productSetId} disabled>{t("unavailable", { id: value.productSetId })}</option> : null}
              {sets?.items?.map((item) => <option key={item.id} value={item.id} disabled={item.productCount === 0}>
                {item.name}{item.productCount === null ? "" : ` (${item.productCount})`}
              </option>)}
            </select>
            {sets?.items?.length === 0 ? <p className="text-sm text-muted-foreground">{t("noSets")}</p> : null}
          </div>
        </div>
      </> : null}
    </section>
  );
}
