import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { connectGoogleAds, GoogleImportError } from "@/lib/google-ads/api";
import { assertGoogleClient, importGoogleAds } from "@/lib/google-ads/import";

export const maxDuration = 300;

type Context = { params: Promise<{ clientId: string }> };

function failure(error: unknown) {
  const code = error instanceof GoogleImportError ? error.code : "database";
  const status = { invalid: 400, client: 404, account: 403, busy: 409, configuration: 503,
    oauth: 502, access: 502, quota: 429, google: 502, database: 500, session: 401 }[code];
  return NextResponse.json({ error: code }, { status });
}

export async function GET(_request: Request, { params }: Context) {
  try {
    const { clientId } = await params;
    await assertGoogleClient(clientId);
    const google = await connectGoogleAds();
    return NextResponse.json({ accounts: await google.accounts() }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw new GoogleImportError("invalid");
    const { clientId } = await params;
    const result = await importGoogleAds(clientId, await request.json().catch(() => null));
    revalidatePath(`/clients/${clientId}/google-ads/campaigns`);
    revalidatePath(`/clients/${clientId}/google-ads/settings`);
    return NextResponse.json(result);
  } catch (error) {
    return failure(error);
  }
}
