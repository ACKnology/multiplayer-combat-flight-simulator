import { catalogDeps, errorResponse, NO_STORE } from "@/lib/aircraft/catalog/http";
import { listCatalog } from "@/lib/aircraft/catalog/service";

export const dynamic = "force-dynamic";

/** GET /api/aircraft-assets — catálogo das 6 aeronaves com versão ativa e histórico. */
export async function GET() {
  try {
    const deps = await catalogDeps();
    const [aircraft, health] = await Promise.all([listCatalog(deps), deps.storage.health()]);
    return Response.json({ ok: true, storage: { driver: deps.storage.name, persistent: deps.storage.persistent, healthy: health.ok }, aircraft }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
