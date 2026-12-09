"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2, ExternalLink, FileText, Info, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { BatchCampaign, BatchDestinationMode, BatchLeadFormDiscovery } from "@/lib/batch-launch-types";

type FormsState = { key: string; data?: BatchLeadFormDiscovery; error?: string };

type BatchLeadFormFieldsProps = {
  endpoint: string;
  accountId: string;
  pageId: string;
  templateId: string;
  campaign?: BatchCampaign;
  activeLeadCampaigns: BatchCampaign[];
  isLeadCampaign: boolean;
  hasTemplate: boolean;
  templateMode: BatchDestinationMode;
  destinationMode: BatchDestinationMode;
  leadFormId: string;
  websiteConversion: { pixelId: string; customEventType: string } | null;
  disabled?: boolean;
  onSelectLeadCampaign: (campaignId: string) => void;
  onDestinationModeChange: (mode: BatchDestinationMode) => void;
  onLeadFormChange: (leadFormId: string) => void;
  onLoadingChange: (loading: boolean) => void;
};

const selectClass =
  "h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50";
const knownStatuses = ["ACTIVE", "ARCHIVED", "DELETED", "DRAFT"] as const;
const unselectableStatuses = ["ARCHIVED", "DELETED"];

export function BatchLeadFormFields({
  endpoint,
  accountId,
  pageId,
  templateId,
  campaign,
  activeLeadCampaigns,
  isLeadCampaign,
  hasTemplate,
  templateMode,
  destinationMode,
  leadFormId,
  websiteConversion,
  disabled = false,
  onSelectLeadCampaign,
  onDestinationModeChange,
  onLeadFormChange,
  onLoadingChange
}: BatchLeadFormFieldsProps) {
  const t = useTranslations("batchLaunch.leadForm");
  const [formsState, setFormsState] = useState<FormsState>();
  const [revision, setRevision] = useState(0);
  // The latest selection is read from async callbacks without refetching on every change.
  const leadFormRef = useRef(leadFormId);
  const active = destinationMode === "ON_AD" && Boolean(accountId && pageId);
  const requestKey = `${accountId}:${pageId}:${templateId}:${revision}`;
  const current = active && formsState?.key === requestKey ? formsState : undefined;
  const loading = active && !current;
  const forms = current?.data?.forms ?? [];
  const warnings = current?.data?.warnings ?? [];
  const templateFormId = current?.data?.templateFormId ?? null;
  const selectedForm = forms.find((form) => form.id === leadFormId);
  const validId = /^\d+$/.test(leadFormId);
  const showManual = Boolean(current) && (forms.length === 0 || warnings.includes("pageFormsUnavailable") || Boolean(current?.error));

  useEffect(() => {
    leadFormRef.current = leadFormId;
  }, [leadFormId]);

  useEffect(() => onLoadingChange(loading), [loading, onLoadingChange]);
  useEffect(() => () => onLoadingChange(false), [onLoadingChange]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const query = `accountId=${encodeURIComponent(accountId)}&pageId=${encodeURIComponent(pageId)}${
      templateId ? `&templateId=${encodeURIComponent(templateId)}` : ""
    }${revision ? "&refresh=1" : ""}`;
    fetch(`${endpoint}/launch/lead-forms?${query}`, { signal: controller.signal })
      .then(async (response) => {
        const data = (await response.json()) as BatchLeadFormDiscovery & { error?: string };
        if (!response.ok) throw new Error(data.error ?? t("loadError"));
        if (controller.signal.aborted) return;
        const discovery: BatchLeadFormDiscovery = {
          forms: Array.isArray(data.forms) ? data.forms : [],
          templateFormId: data.templateFormId ?? null,
          warnings: data.warnings ?? []
        };
        setFormsState({ key: requestKey, data: discovery });
        const selected = leadFormRef.current;
        // Never replace a choice that exists on this page, and keep manual IDs when listing is restricted.
        if (selected && (discovery.forms.some((form) => form.id === selected) || !discovery.forms.length ||
          discovery.warnings?.includes("pageFormsUnavailable"))) return;
        const selectable = discovery.forms.filter((form) => !unselectableStatuses.includes(form.status));
        const activeForms = discovery.forms.filter((form) => form.status === "ACTIVE");
        const next =
          discovery.templateFormId && (!selected || selectable.some((form) => form.id === discovery.templateFormId))
            ? discovery.templateFormId
            : activeForms.length === 1
              ? activeForms[0].id
              : "";
        if (next && next !== selected) onLeadFormChange(next);
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setFormsState({ key: requestKey, error: error instanceof Error ? error.message : t("loadError") });
      });
    return () => controller.abort();
  }, [active, endpoint, accountId, pageId, templateId, revision, requestKey, onLeadFormChange, t]);

  function statusLabel(status: string) {
    return (knownStatuses as readonly string[]).includes(status)
      ? t(`status.${status as (typeof knownStatuses)[number]}`)
      : status;
  }

  const modes = [
    { value: "ON_AD", title: t("onAd"), hint: t("onAdHint"), Icon: FileText },
    { value: "WEBSITE", title: t("website"), hint: t("websiteHint"), Icon: ExternalLink }
  ] as const;
  const conversionNote = hasTemplate
    ? templateMode === "WEBSITE" && destinationMode === "ON_AD"
      ? t("convertToOnAd")
      : templateMode === "ON_AD" && destinationMode === "WEBSITE"
        ? websiteConversion
          ? t("convertToWebsitePixel", { pixelId: websiteConversion.pixelId })
          : t("convertToWebsiteLpv")
        : null
    : null;

  return (
    <section id="launch-lead-form" tabIndex={-1} className="space-y-4 border-b border-border pb-6">
      <div className="space-y-1">
        <h3 className="font-heading text-xl">{t("title")}</h3>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
      </div>
      <div role="radiogroup" aria-label={t("modeLabel")} className="grid min-w-0 gap-3 sm:grid-cols-2">
        {modes.map(({ value, title, hint, Icon }) => {
          const checked = destinationMode === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={disabled}
              onClick={() => {
                if (!checked) onDestinationModeChange(value);
              }}
              className={`flex min-w-0 items-start gap-3 rounded-lg border p-4 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${
                checked ? "border-primary bg-primary/5" : "border-border bg-background hover:bg-muted/50"
              }`}
            >
              <span
                className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                  checked ? "border-primary" : "border-muted-foreground/50"
                }`}
                aria-hidden="true"
              >
                {checked ? <span className="h-2 w-2 rounded-full bg-primary" /> : null}
              </span>
              <span className="min-w-0 space-y-1">
                <span className="flex items-center gap-2 text-sm font-medium">
                  <Icon className={`h-4 w-4 shrink-0 ${checked ? "text-primary" : "text-muted-foreground"}`} />
                  {title}
                </span>
                <span className="block text-xs text-muted-foreground">{hint}</span>
              </span>
            </button>
          );
        })}
      </div>
      {conversionNote ? (
        <p role="note" className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{conversionNote}</span>
        </p>
      ) : null}
      {destinationMode === "ON_AD" && !isLeadCampaign ? (
        <Alert variant="warning">
          <AlertDescription className="space-y-2">
            <p>{campaign ? t("leadCampaignRequired", { campaign: campaign.name }) : t("leadCampaignMissing")}</p>
            {activeLeadCampaigns.length ? (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={t("switchToLeadCampaign")}
                  className={`${selectClass} max-w-md`}
                  value=""
                  disabled={disabled}
                  onChange={(event) => {
                    if (event.target.value) onSelectLeadCampaign(event.target.value);
                  }}
                >
                  <option value="">{t("switchToLeadCampaign")}</option>
                  {activeLeadCampaigns.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {destinationMode === "ON_AD" ? (
        !pageId ? (
          <Alert variant="warning">
            <AlertDescription>
              {t("pageRequired")}{" "}
              <a href="#launch-pageId" className="underline underline-offset-2">
                {t("pageLink")}
              </a>
            </AlertDescription>
          </Alert>
        ) : (
          <div className="space-y-3">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="launch-lead-form-select">{t("form")}</Label>
              <div className="flex min-w-0 items-center gap-2">
                <select
                  id="launch-lead-form-select"
                  className={selectClass}
                  value={selectedForm || !leadFormId ? leadFormId : `manual:${leadFormId}`}
                  disabled={disabled || !current?.data || forms.length === 0}
                  onChange={(event) => onLeadFormChange(event.target.value)}
                >
                  <option value="">{t("selectForm")}</option>
                  {leadFormId && !selectedForm ? (
                    <option value={`manual:${leadFormId}`} disabled>
                      {t("unavailable", { id: leadFormId })}
                    </option>
                  ) : null}
                  {forms.map((form) => (
                    <option
                      key={form.id}
                      value={form.id}
                      disabled={unselectableStatuses.includes(form.status) && form.id !== leadFormId}
                    >
                      {`${form.name} (${form.id}) · ${statusLabel(form.status)}${
                        form.id === templateFormId ? ` · ${t("templateBadge")}` : ""
                      }`}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="shrink-0"
                  title={t("refresh")}
                  aria-label={t("refresh")}
                  disabled={disabled || loading}
                  onClick={() => setRevision((value) => value + 1)}
                >
                  <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
                </Button>
              </div>
              {current?.data && forms.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("noForms")}</p>
              ) : null}
            </div>
            {loading ? (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("loading")}
              </p>
            ) : null}
            {current?.error ? (
              <Alert variant="warning">
                <AlertDescription>{current.error}</AlertDescription>
              </Alert>
            ) : null}
            {warnings.length ? (
              <Alert variant="warning">
                <AlertDescription className="space-y-1">
                  {warnings.map((warning) => (
                    <p key={warning}>{t(`warnings.${warning}`)}</p>
                  ))}
                </AlertDescription>
              </Alert>
            ) : null}
            {showManual ? (
              <div className="min-w-0 space-y-2">
                <Label htmlFor="launch-lead-form-manual">{t("manualId")}</Label>
                <Input
                  id="launch-lead-form-manual"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="1234567890123456"
                  value={leadFormId}
                  disabled={disabled}
                  aria-describedby="launch-lead-form-manual-hint"
                  onChange={(event) => onLeadFormChange(event.target.value.replace(/\D/g, ""))}
                />
                <p id="launch-lead-form-manual-hint" className="text-xs text-muted-foreground">
                  {t("manualIdHint")}
                </p>
              </div>
            ) : null}
            {validId && !loading ? (
              <p className="flex items-start gap-2 rounded-md border border-primary/30 bg-primary/5 p-3 text-sm">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <span className="min-w-0 break-words">
                  <span className="font-medium">{t("selectedSummary")}</span>
                  <span className="block text-xs text-muted-foreground">
                    {selectedForm ? `${selectedForm.name} (${selectedForm.id})` : t("selectedId", { id: leadFormId })}
                  </span>
                </span>
              </p>
            ) : null}
          </div>
        )
      ) : null}
    </section>
  );
}
