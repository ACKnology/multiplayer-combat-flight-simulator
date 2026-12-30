import { catalogDeps, checkAdmin, errorResponse, NO_STORE } from "@/lib/aircraft/catalog/http";
import { deleteAircraftCatalog, getAircraftCatalog } from "@/lib/aircraft/catalog/service";

export const dynamic = "force-dynamic";

/** GET /api/aircraft-assets/:aircraftId — versão ativa (com manifesto) e histórico. */
export async function GET(_req: Request, ctx: { params: Promise<{ aircraftId: string }> }) {
  try {
    const { aircraftId } = await ctx.params;
    return Response.json({ ok: true, entry: await getAircraftCatalog(aircraftId, await catalogDeps()) }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}

/**
 * DELETE /api/aircraft-assets/:aircraftId — exclui a aeronave do catálogo
 * (arquivos, versões e, se for aeronave nova custom-*, os parâmetros).
 * Nas existentes remove só o GLB do banco; o procedural permanece.
 */
export async function DELETE(req: Request, ctx: { params: Promise<{ aircraftId: string }> }) {
  try {
    const auth = checkAdmin(req);
    if (!auth.ok) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
    const { aircraftId } = await ctx.params;
    return Response.json({ ok: true, result: await deleteAircraftCatalog(aircraftId, await catalogDeps()) }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
