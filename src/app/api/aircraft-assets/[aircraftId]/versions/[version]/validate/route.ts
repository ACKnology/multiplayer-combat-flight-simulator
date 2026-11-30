import { catalogDeps, checkAdmin, errorResponse, NO_STORE, parseVersion } from "@/lib/aircraft/catalog/http";
import { validateVersion } from "@/lib/aircraft/catalog/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST — valida arquivo + manifesto a partir do armazenamento (draft → validated | invalid). */
export async function POST(req: Request, ctx: { params: Promise<{ aircraftId: string; version: string }> }) {
  const auth = checkAdmin(req);
  if (!auth.ok) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
  try {
    const { aircraftId, version } = await ctx.params;
    const result = await validateVersion(aircraftId, parseVersion(version), await catalogDeps());
    return Response.json({ ok: true, result }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
