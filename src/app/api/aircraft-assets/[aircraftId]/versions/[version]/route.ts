import { catalogDeps, errorResponse, NO_STORE, parseVersion } from "@/lib/aircraft/catalog/http";
import { getVersionManifest } from "@/lib/aircraft/catalog/service";

export const dynamic = "force-dynamic";

/** GET — resumo + manifesto de uma versão específica (usado por "TESTAR VERSÃO"). */
export async function GET(_req: Request, ctx: { params: Promise<{ aircraftId: string; version: string }> }) {
  try {
    const { aircraftId, version } = await ctx.params;
    const r = await getVersionManifest(aircraftId, parseVersion(version), await catalogDeps());
    return Response.json({ ok: true, ...r }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
