"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  COPY_GENERATION_ERRORS, COPY_LANGUAGES, GENERATED_HEADLINE_LIMIT, GENERATED_TEXT_LIMIT, MAX_COPY_BRIEFING,
  CopyGenerationError, parseGeneratedBatchCopy, type CopyGenerationErrorCode, type CopyLanguage, type GeneratedBatchCopy
} from "@/lib/batch-copy-generation";

export function BatchCopyGenerator({ endpoint, accountId, batchName, campaignName, callToAction, disabled, onApply }: {
  endpoint: string;
  accountId: string;
  batchName: string;
  campaignName: string;
  callToAction: string;
  disabled?: boolean;
  onApply: (copy: GeneratedBatchCopy) => void;
}) {
  const t = useTranslations("batchLaunch.aiCopy");
  const fields = useTranslations("batchLaunch");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [briefing, setBriefing] = useState("");
  const [language, setLanguage] = useState<CopyLanguage>(locale === "it" ? "it" : "de");
  const [result, setResult] = useState<GeneratedBatchCopy | null>(null);
  const [error, setError] = useState<CopyGenerationErrorCode | null>(null);
  const [loading, setLoading] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => { controller.current?.abort(); }, []);

  function changeOpen(next: boolean) {
    if (!next) {
      controller.current?.abort();
      controller.current = null;
      setLoading(false);
    }
    setOpen(next);
  }

  async function generate() {
    if (controller.current || briefing.trim().length < 10) return;
    const request = new AbortController();
    controller.current = request;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`${endpoint}/launch/generate-copy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId, batchName, campaignName, callToAction, briefing, language }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(105_000)])
      });
      const payload = await response.json();
      if (!response.ok) throw new CopyGenerationError(
        COPY_GENERATION_ERRORS.includes(payload.errorCode) ? payload.errorCode : "providerError"
      );
      const generated = parseGeneratedBatchCopy(payload);
      if (controller.current === request) setResult(generated);
    } catch (failure) {
      if (controller.current !== request || request.signal.aborted) return;
      setError(failure instanceof CopyGenerationError ? failure.code :
        failure instanceof Error && failure.name === "TimeoutError" ? "timeout" : "providerError");
    } finally {
      if (controller.current === request) {
        controller.current = null;
        setLoading(false);
      }
    }
  }

  let validResult: GeneratedBatchCopy | null = null;
  try { validResult = parseGeneratedBatchCopy(result); } catch { /* Incomplete edits cannot be applied. */ }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DialogTrigger asChild>
              <Button type="button" size="icon" variant="outline" disabled={disabled || !accountId} aria-label={t("open")}>
                <Sparkles className="h-4 w-4" aria-hidden="true" />
              </Button>
            </DialogTrigger>
          </TooltipTrigger>
          <TooltipContent>{t("open")}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DialogContent id="batch-copy-generator" aria-describedby={undefined}
        className="flex max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-4xl flex-col gap-4 overflow-hidden rounded-lg p-4 text-foreground sm:rounded-lg sm:p-6">
        <DialogHeader className="shrink-0 pr-7 text-left">
          <DialogTitle className="text-xl tracking-normal">{t("title")}</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 min-w-0 space-y-5 overflow-y-auto pr-1">
          <div className="space-y-2">
            <Label htmlFor="ai-copy-briefing">{t("briefing")}</Label>
            <Textarea id="ai-copy-briefing" rows={4} maxLength={MAX_COPY_BRIEFING} minLength={10}
              placeholder={t("placeholder")} value={briefing} disabled={loading}
              onChange={(event) => { setBriefing(event.target.value); setResult(null); setError(null); }} />
          </div>
          <div className="space-y-2 sm:max-w-xs">
            <Label htmlFor="ai-copy-language">{t("language")}</Label>
            <select id="ai-copy-language" value={language} disabled={loading}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50"
              onChange={(event) => { setLanguage(event.target.value as CopyLanguage); setResult(null); setError(null); }}>
              {COPY_LANGUAGES.map((code) => <option key={code} value={code}>{t(`languages.${code}`)}</option>)}
            </select>
          </div>
          {error ? <Alert variant="warning"><AlertDescription>{t(`errors.${error}`)}</AlertDescription></Alert> : null}
          {loading ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />{t("loading")}
          </p> : null}
          {result ? <div className="space-y-4" aria-label={t("preview")}>
            <h4 className="text-sm font-semibold">{t("preview")}</h4>
            {result.primaryTexts.map((_, index) => <div key={index} className="grid min-w-0 gap-4 border-t border-border pt-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              {(["primaryTexts", "headlines"] as const).map((field) => <div key={field} className="min-w-0 space-y-2">
                <Label htmlFor={`ai-copy-${field}-${index}`}>{fields(field === "primaryTexts" ? "primaryText" : "headline")} {index + 1}</Label>
                <Textarea id={`ai-copy-${field}-${index}`} value={result[field][index]} disabled={loading}
                  rows={field === "primaryTexts" ? 5 : 3}
                  maxLength={field === "primaryTexts" ? GENERATED_TEXT_LIMIT : GENERATED_HEADLINE_LIMIT}
                  onChange={(event) => setResult((current) => current && ({ ...current,
                    [field]: current[field].map((text, i) => i === index ? event.target.value : text)
                  }))} />
              </div>)}
            </div>)}
          </div> : null}
        </div>
        <DialogFooter className="shrink-0 gap-2 border-t border-border pt-4 sm:flex-wrap sm:space-x-0">
          <Button type="button" variant="outline" onClick={() => changeOpen(false)}>{t("cancel")}</Button>
          <Button type="button" variant={result ? "outline" : "default"} disabled={loading || briefing.trim().length < 10}
            className={result ? undefined : "bg-primary-hover hover:bg-primary-hover"}
            onClick={generate}>
            {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="mr-2 h-4 w-4" aria-hidden="true" />}
            {result ? t("regenerate") : t("generate")}
          </Button>
          {result ? <Button type="button" className="bg-primary-hover hover:bg-primary-hover" disabled={loading || !validResult} onClick={() => {
            if (!validResult) return;
            onApply(validResult);
            changeOpen(false);
          }}><Check className="mr-2 h-4 w-4" aria-hidden="true" />{t("apply")}</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
