import { catalogDeps, checkAdmin, errorResponse, NO_STORE, parseVersion } from "@/lib/aircraft/catalog/http";
import { deleteVersionCatalog, getVersionManifest } from "@/lib/aircraft/catalog/service";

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

/**
 * DELETE — exclui UMA versão (admin). Versão ativa com outras disponíveis é
 * bloqueada (409): ative outra antes. Única versão: exclui e a aeronave fica
 * sem GLB (parâmetros custom-* preservados).
 */
export async function DELETE(req: Request, ctx: { params: Promise<{ aircraftId: string; version: string }> }) {
  try {
    const auth = checkAdmin(req);
    if (!auth.ok) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
    const { aircraftId, version } = await ctx.params;
    return Response.json({ ok: true, result: await deleteVersionCatalog(aircraftId, parseVersion(version), await catalogDeps()) }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
