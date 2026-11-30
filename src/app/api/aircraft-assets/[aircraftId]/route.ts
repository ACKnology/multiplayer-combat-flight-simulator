import { catalogDeps, errorResponse, NO_STORE } from "@/lib/aircraft/catalog/http";
import { getAircraftCatalog } from "@/lib/aircraft/catalog/service";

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
