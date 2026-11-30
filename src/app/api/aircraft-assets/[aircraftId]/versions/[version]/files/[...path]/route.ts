import { catalogDeps, errorResponse, parseVersion } from "@/lib/aircraft/catalog/http";
import { readVersionFile } from "@/lib/aircraft/catalog/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/aircraft-assets/:id/versions/:v/files/<model.glb|manifest.json|thumbnail.webp|textures/x.png>
 * Conteúdo de uma versão é imutável → cache longo + ETag (sha256).
 * Cabeçalhos defensivos: nosniff e CSP restritiva (nada é executado).
 */
export async function GET(req: Request, ctx: { params: Promise<{ aircraftId: string; version: string; path: string[] }> }) {
  try {
    const { aircraftId, version, path } = await ctx.params;
    const file = (path ?? []).join("/");
    const f = await readVersionFile(aircraftId, parseVersion(version), file, await catalogDeps());
    const etag = `"${f.etag}"`;
    const headers: Record<string, string> = {
      "content-type": f.contentType,
      etag,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": `inline; filename="${file.split("/").pop()}"`,
      "x-asset-status": f.status,
    };
    if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(new Uint8Array(f.data) as unknown as BodyInit, { headers: { ...headers, "content-length": String(f.data.byteLength) } });
  } catch (e) {
    return errorResponse(e);
  }
}
