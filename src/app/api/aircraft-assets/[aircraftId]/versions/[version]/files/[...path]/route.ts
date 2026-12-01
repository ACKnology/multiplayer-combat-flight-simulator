import { catalogDeps } from "@/lib/aircraft/catalog/http";
import { serveFileHttp } from "@/lib/aircraft/catalog/chunkedHttp";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/aircraft-assets/:id/versions/:v/files/<model.glb|manifest.json|thumbnail.webp|textures/x.png>
 * Conteúdo de uma versão é imutável → cache longo + ETag (sha256).
 * Arquivos grandes: `?part=n` (partes de 3,5 MiB) ou `Range: bytes=…` (206), porque
 * respostas de Function na Vercel são limitadas a 4,5 MB.
 * Cabeçalhos defensivos: nosniff e CSP restritiva (nada é executado).
 */
export async function GET(req: Request, ctx: { params: Promise<{ aircraftId: string; version: string; path: string[] }> }) {
  return serveFileHttp(req, await ctx.params, catalogDeps);
}
