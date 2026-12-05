import { NextResponse } from "next/server";
import { BatchActionError, executeBatchMetaAction } from "@/lib/batch-performance-actions";
import { getThemeUserEmail } from "@/lib/user-theme";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const pending = new Set<string>();
const headers = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, context: { params: Promise<{ clientId: string }> }) {
  let user: string | null = null;
  let acquired = false;
  try {
    const origin = request.headers.get("origin");
    if (!origin || origin !== new URL(request.url).origin) {
      throw new BatchActionError("accessDenied", 403);
    }
    user = await getThemeUserEmail();
    if (!user) throw new BatchActionError("unauthorized", 401);
    if (!request.headers.get("content-type")?.startsWith("application/json")) {
      throw new BatchActionError("invalidInput", 415);
    }
    const rawText = await request.text();
    if (rawText.length > 10_000) throw new BatchActionError("invalidInput", 413);
    let body: unknown;
    try {
      body = JSON.parse(rawText);
    } catch {
      throw new BatchActionError("invalidInput", 400);
    }

    if (pending.has(user)) throw new BatchActionError("busy", 429);
    pending.add(user);
    acquired = true;

    const { clientId } = await context.params;
    const result = await executeBatchMetaAction(clientId, body);
    return NextResponse.json(result, { headers });
  } catch (error) {
    const failure = error instanceof BatchActionError ? error : new BatchActionError("metaError", 502);
    return NextResponse.json(
      { errorCode: failure.code, details: failure.details },
      { status: failure.status, headers }
    );
  } finally {
    if (acquired && user) pending.delete(user);
  }
}
