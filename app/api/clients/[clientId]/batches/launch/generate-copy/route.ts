import { NextResponse } from "next/server";
import { generateBatchCopy } from "@/lib/batch-copy-ai";
import { CopyGenerationError } from "@/lib/batch-copy-generation";
import { getThemeUserEmail } from "@/lib/user-theme";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
const pending = new Set<string>();
const headers = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, context: { params: Promise<{ clientId: string }> }) {
  let user: string | null = null;
  let acquired = false;
  try {
    const origin = request.headers.get("origin");
    if (!origin || origin !== new URL(request.url).origin)
      throw new CopyGenerationError("accessDenied", 403);
    user = await getThemeUserEmail();
    if (!user) throw new CopyGenerationError("unauthorized", 401);
    if (!request.headers.get("content-type")?.startsWith("application/json"))
      throw new CopyGenerationError("invalidInput", 415);
    if (Number(request.headers.get("content-length")) > 30_000)
      throw new CopyGenerationError("invalidInput", 413);
    const raw = await request.text();
    if (raw.length > 30_000) throw new CopyGenerationError("invalidInput", 413);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { throw new CopyGenerationError("invalidInput"); }
    // Avoid duplicate paid calls by the same user on this server instance.
    if (pending.has(user)) throw new CopyGenerationError("busy", 429);
    pending.add(user);
    acquired = true;
    const { clientId } = await context.params;
    return NextResponse.json(await generateBatchCopy(clientId, body, request.signal), { headers });
  } catch (error) {
    const failure = error instanceof CopyGenerationError ? error : new CopyGenerationError("providerError", 502);
    return NextResponse.json({ errorCode: failure.code }, { status: failure.status, headers });
  } finally {
    if (acquired && user) pending.delete(user);
  }
}
