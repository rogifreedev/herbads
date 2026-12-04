import { NextResponse } from "next/server";
import { inspectBatchAiDisclosure } from "@/lib/meta/batch-ai-disclosure-verification";
import { getThemeUserEmail } from "@/lib/user-theme";
import { isBatchUuid } from "@/lib/batch-variants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
const headers = { "Cache-Control": "private, no-store" };
type Context = { params: Promise<{ clientId: string; jobId: string }> };

export async function GET(request: Request, context: Context) {
  if (!await getThemeUserEmail())
    return NextResponse.json({ error: "Anmeldung erforderlich." }, { status: 401, headers });
  const { clientId, jobId } = await context.params;
  if (!isBatchUuid(clientId) || !isBatchUuid(jobId))
    return NextResponse.json({ error: "Ungueltiger Upload." }, { status: 400, headers });
  try {
    return NextResponse.json(await inspectBatchAiDisclosure(clientId, jobId,
      new URL(request.url).searchParams.get("validate") === "1"), { headers });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "KI-Kennzeichnung konnte nicht geprueft werden." },
      { status: 400, headers });
  }
}
