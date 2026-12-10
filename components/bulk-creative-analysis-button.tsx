"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, Sparkles } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type BulkCreativeAnalysisButtonProps = {
  clientId: string;
  /** Explicit creative IDs to analyze. When omitted, the server resolves all client creatives on demand. */
  creativeIds?: string[];
  /** Count shown/confirmed when `creativeIds` is omitted. */
  totalCount?: number;
};

type BulkStatus = {
  id: string;
  status: string;
  totalItems: number;
  completedItems: number;
  failedItems: number;
  processedItems: number;
  percent: number;
  pauseUntil: string | null;
  errorMessage: string | null;
  activeItem: { creativeId: string; index: number; status: string; attempts: number; errorMessage: string | null } | null;
};

function isActiveStatus(status?: string) {
  return status === "pending" || status === "running" || status === "paused";
}

export function BulkCreativeAnalysisButton({ clientId, creativeIds, totalCount }: BulkCreativeAnalysisButtonProps) {
  const effectiveCount = creativeIds ? creativeIds.length : (totalCount ?? 0);
  const t = useTranslations("creatives");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [status, setStatus] = useState<BulkStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const previousStatusRef = useRef<string | null>(null);
  const processingRef = useRef(false);

  const loadStatus = useCallback(async () => {
    const response = await fetch(`/api/clients/${clientId}/creatives/bulk-analysis`, { cache: "no-store" });
    if (!response.ok) return;

    const result = await response.json();
    setStatus(result.status ?? null);
  }, [clientId]);

  const kickWorker = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;
    try {
      await fetch(`/api/clients/${clientId}/creatives/bulk-analysis/process`, { method: "POST" });
    } finally {
      processingRef.current = false;
    }
  }, [clientId]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/clients/${clientId}/creatives/bulk-analysis`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((result) => {
        if (!cancelled && result) setStatus(result.status ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [clientId]);

  useEffect(() => {
    if (!isActiveStatus(status?.status)) return;

    const interval = window.setInterval(() => {
      loadStatus().catch(() => undefined);
      if (status?.status !== "paused") kickWorker().catch(() => undefined);
    }, 4000);

    return () => window.clearInterval(interval);
  }, [kickWorker, loadStatus, status?.status]);

  useEffect(() => {
    if (!status) return;

    const previousStatus = previousStatusRef.current;
    previousStatusRef.current = status.status;

    if (previousStatus && isActiveStatus(previousStatus) && !isActiveStatus(status.status)) {
      if (status.failedItems > 0) {
        toast.warning(t("bulkFinishedWithErrors", { count: status.failedItems }));
      } else {
        toast.success(t("bulkCompleted"));
      }
      startTransition(() => router.refresh());
    }
  }, [router, status, t]);

  async function analyzeAll() {
    if (effectiveCount === 0) return;

    setLoading(true);
    try {
      let targetIds = creativeIds;
      if (!targetIds) {
        const idsResponse = await fetch(`/api/clients/${clientId}/creatives/bulk-analysis?includeIds=1`, { cache: "no-store" });
        const idsResult = await idsResponse.json().catch(() => ({}));
        if (!idsResponse.ok || !Array.isArray(idsResult.creativeIds)) {
          throw new Error(idsResult.error ?? t("bulkStartError"));
        }
        targetIds = idsResult.creativeIds as string[];
        if (targetIds.length === 0) return;
      }

      const confirmed = window.confirm(t("bulkConfirm", { count: targetIds.length }));
      if (!confirmed) return;

      const response = await fetch(`/api/clients/${clientId}/creatives/bulk-analysis`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ creativeIds: targetIds })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? t("bulkStartError"));

      setStatus(result.status ?? null);
      toast.success(t("bulkStarted"));
      kickWorker().catch(() => undefined);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("bulkStartError"));
    } finally {
      setLoading(false);
    }
  }

  if (isActiveStatus(status?.status)) {
    const pausedUntil = status?.pauseUntil ? new Date(status.pauseUntil).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) : null;
    return (
      <div className="flex flex-col gap-2 rounded-xl border border-primary/30 bg-primary/10 p-3 text-sm text-white md:flex-row md:items-center md:justify-between">
        <div>
          <p className="font-medium">{t("bulkRunning")}</p>
          <p className="mt-1 text-xs text-white/60">
            {t("bulkProgress", { processed: status.processedItems, total: status.totalItems, percent: status.percent })}
            {status.failedItems > 0 ? `, ${t("errorCount", { count: status.failedItems })}` : ""}
            {pausedUntil ? `, ${t("bulkPausedUntil", { time: pausedUntil })}` : ""}
          </p>
        </div>
        <Button type="button" variant="outline" className="border-herb-border" disabled={loading || isPending} onClick={() => loadStatus().catch(() => undefined)}>
          <RefreshCw className="mr-2 h-4 w-4" />
          {tCommon("refresh")}
        </Button>
      </div>
    );
  }

  return (
    <Button type="button" variant="outline" className="border-herb-border" disabled={effectiveCount === 0 || loading} onClick={analyzeAll}>
      {loading ? <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
      {t("analyzeAllVisible", { count: effectiveCount })}
    </Button>
  );
}
