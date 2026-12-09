import { NextResponse } from "next/server";
import { getBatchLaunchLeadForms } from "@/lib/batch-launch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: Request, context: { params: Promise<{ clientId: string }> }) {
  try {
    const { clientId } = await context.params;
    const params = new URL(request.url).searchParams;
    const result = await getBatchLaunchLeadForms(clientId, params.get("accountId") ?? "", params.get("pageId") ?? "",
      params.get("templateId") || undefined, params.get("refresh") === "1");
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Lead-Formulare konnten nicht geladen werden." },
      { status: 400 });
  }
}
