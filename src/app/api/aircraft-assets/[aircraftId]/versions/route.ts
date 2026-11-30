import { catalogDeps, checkAdmin, errorResponse, NO_STORE } from "@/lib/aircraft/catalog/http";
import { CatalogError, createDraftVersion, getAircraftCatalog } from "@/lib/aircraft/catalog/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET — histórico de versões. */
export async function GET(_req: Request, ctx: { params: Promise<{ aircraftId: string }> }) {
  try {
    const { aircraftId } = await ctx.params;
    const entry = await getAircraftCatalog(aircraftId, await catalogDeps());
    return Response.json({ ok: true, versions: entry.versions, activeVersion: entry.activeVersion }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}

const bytesOf = async (f: File) => new Uint8Array(await f.arrayBuffer());

/**
 * POST (multipart/form-data) — cria uma NOVA versão em rascunho.
 * Campos: model (.glb, obrigatório), manifest (JSON, obrigatório),
 * thumbnail (webp/png, opcional), textures (0..N imagens, opcional).
 * Nenhum caminho de armazenamento é aceito do cliente.
 */
export async function POST(req: Request, ctx: { params: Promise<{ aircraftId: string }> }) {
  const auth = checkAdmin(req);
  if (!auth.ok) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
  try {
    const { aircraftId } = await ctx.params;
    if (!(req.headers.get("content-type") ?? "").includes("multipart/form-data")) throw new CatalogError(415, "use multipart/form-data");
    const deps = await catalogDeps();
    const len = Number(req.headers.get("content-length") ?? 0);
    const cap = deps.limits!.maxModelBytes + deps.limits!.maxTextureBytes * deps.limits!.maxTextures + deps.limits!.maxThumbBytes + 1024 * 1024;
    if (len > cap) throw new CatalogError(413, "requisição acima do limite configurado");
    const form = await req.formData();
    const model = form.get("model");
    const manifest = form.get("manifest");
    const thumbnail = form.get("thumbnail");
    if (!(model instanceof File)) throw new CatalogError(400, "campo 'model' (arquivo .glb) ausente");
    const manifestText = manifest instanceof File ? await manifest.text() : typeof manifest === "string" ? manifest : "";
    const textures = await Promise.all(
      form.getAll("textures").filter((t): t is File => t instanceof File).map(async (t) => ({ name: t.name, bytes: await bytesOf(t) }))
    );
    const version = await createDraftVersion(
      {
        aircraftId,
        model: { name: model.name, bytes: await bytesOf(model) },
        manifest: manifestText,
        thumbnail: thumbnail instanceof File ? { name: thumbnail.name, bytes: await bytesOf(thumbnail) } : null,
        textures,
      },
      deps
    );
    return Response.json({ ok: true, version }, { status: 201, headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
