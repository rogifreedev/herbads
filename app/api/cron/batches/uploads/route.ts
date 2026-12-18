import { after, NextResponse } from "next/server";
import { authorizeBatchUploadWorker, processBatchUploadQueue } from "@/lib/batch-upload-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
  const secret = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!(await authorizeBatchUploadWorker(secret)))
    return NextResponse.json({ error: "Nicht autorisiert." }, { status: 401 });
  // pg_net disconnects after 120s. The queue records progress and errors in
  // Supabase and holds its own lease for the lifetime of the background task.
  after(async () => {
    await processBatchUploadQueue();
  });
  return NextResponse.json({ accepted: true }, { status: 202, headers: { "Cache-Control": "no-store" } });
}
