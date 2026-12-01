import { NextResponse } from "next/server";
import { inspectBatchCatalogCreative } from "@/lib/meta/batch-catalog-verification";
import { getThemeUserEmail } from "@/lib/user-theme";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
const headers = { "Cache-Control": "private, no-store" };
type Context = { params: Promise<{ clientId: string; jobId: string }> };

export async function GET(request: Request, context: Context) {
  if (!await getThemeUserEmail())
    return NextResponse.json({ error: "Anmeldung erforderlich." }, { status: 401, headers });
  const { clientId, jobId } = await context.params;
  const params = new URL(request.url).searchParams;
  const index = params.get("index") ?? "0";
  if (!/^\d{1,4}$/.test(index) || !/^[a-f\d-]{36}$/i.test(clientId) || !/^[a-f\d-]{36}$/i.test(jobId))
    return NextResponse.json({ error: "Ungueltige Upload-Position." }, { status: 400, headers });
  try {
    return NextResponse.json(await inspectBatchCatalogCreative(clientId, jobId, Number(index), params.get("validate") === "1"), { headers });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Katalogpruefung fehlgeschlagen." },
      { status: 400, headers });
  }
}
