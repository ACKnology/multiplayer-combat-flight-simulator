import { catalogDeps, checkAdmin, errorResponse, NO_STORE } from "@/lib/aircraft/catalog/http";
import { rollbackVersion } from "@/lib/aircraft/catalog/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST — retorna à versão anteriormente ativa (validada). */
export async function POST(req: Request, ctx: { params: Promise<{ aircraftId: string }> }) {
  const auth = checkAdmin(req);
  if (!auth.ok) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
  try {
    const { aircraftId } = await ctx.params;
    return Response.json({ ok: true, result: await rollbackVersion(aircraftId, await catalogDeps()) }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
