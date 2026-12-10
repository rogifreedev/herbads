import { NextResponse } from "next/server";
import { getLatestCreativeAnalysisJobStatus, startCreativeAnalysisJob } from "@/lib/creative-analysis-jobs";
import { listClientCreativeIds } from "@/lib/creatives";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ clientId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  try {
    const { clientId } = await context.params;
    const includeIds = new URL(request.url).searchParams.get("includeIds") === "1";
    const [status, creativeIds] = await Promise.all([
      getLatestCreativeAnalysisJobStatus(clientId),
      includeIds ? listClientCreativeIds(clientId) : Promise.resolve(undefined)
    ]);
    return NextResponse.json(includeIds ? { status, creativeIds } : { status });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "AI Bulk-Analyse Status konnte nicht geladen werden." },
      { status: 400 }
    );
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const { clientId } = await context.params;
    const body = await request.json().catch(() => ({}));
    let creativeIds: string[] = Array.isArray(body.creativeIds) ? body.creativeIds.filter((value: unknown): value is string => typeof value === "string") : [];
    // Resolve the full ID list on demand instead of eagerly on every Creative Library render.
    if (body.analyzeAll === true && creativeIds.length === 0) {
      creativeIds = await listClientCreativeIds(clientId);
    }
    const status = await startCreativeAnalysisJob(clientId, creativeIds);
    return NextResponse.json({ status });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "AI Bulk-Analyse konnte nicht gestartet werden." },
      { status: 400 }
    );
  }
}
