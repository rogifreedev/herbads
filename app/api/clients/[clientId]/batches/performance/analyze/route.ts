import { NextResponse } from "next/server";
import { analyzeBatchPerformanceWithAi } from "@/lib/batch-performance-ai";
import { BatchAiError, type BatchAiLocale } from "@/lib/batch-performance-ai-rules";
import { resolveInsightDateFilters, type DateFilterSearchParams } from "@/lib/date-filters";
import { getThemeUserEmail } from "@/lib/user-theme";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const pending = new Set<string>();
const headers = { "Cache-Control": "private, no-store" };

function parseBody(raw: unknown): { searchParams: DateFilterSearchParams; locale: BatchAiLocale } {
  if (!raw || typeof raw !== "object") throw new BatchAiError("invalidInput", 400);
  const record = raw as Record<string, unknown>;
  const searchParams: DateFilterSearchParams = {};
  if (typeof record.since === "string" && record.since.trim()) searchParams.since = record.since.trim();
  if (typeof record.until === "string" && record.until.trim()) searchParams.until = record.until.trim();
  if (record.range === "all") searchParams.range = "all";
  const locale: BatchAiLocale = record.locale === "it" ? "it" : "de";
  return { searchParams, locale };
}

export async function POST(request: Request, context: { params: Promise<{ clientId: string }> }) {
  let user: string | null = null;
  let acquired = false;
  try {
    const origin = request.headers.get("origin");
    if (!origin || origin !== new URL(request.url).origin) {
      throw new BatchAiError("accessDenied", 403);
    }
    user = await getThemeUserEmail();
    if (!user) throw new BatchAiError("unauthorized", 401);
    if (!request.headers.get("content-type")?.startsWith("application/json")) {
      throw new BatchAiError("invalidInput", 415);
    }
    const rawText = await request.text();
    if (rawText.length > 10_000) throw new BatchAiError("invalidInput", 413);
    let body: unknown;
    try {
      body = JSON.parse(rawText);
    } catch {
      throw new BatchAiError("invalidInput", 400);
    }

    const { searchParams, locale } = parseBody(body);
    const dateFilters = resolveInsightDateFilters(searchParams, 30);
    if (dateFilters.dateError) throw new BatchAiError("invalidInput", 400);

    if (pending.has(user)) throw new BatchAiError("busy", 429);
    pending.add(user);
    acquired = true;

    const { clientId } = await context.params;
    const result = await analyzeBatchPerformanceWithAi(clientId, {
      dateRange: dateFilters,
      locale,
      signal: request.signal
    });
    return NextResponse.json(result, { headers });
  } catch (error) {
    const failure = error instanceof BatchAiError ? error : new BatchAiError("providerError", 502);
    return NextResponse.json({ errorCode: failure.code }, { status: failure.status, headers });
  } finally {
    if (acquired && user) pending.delete(user);
  }
}
