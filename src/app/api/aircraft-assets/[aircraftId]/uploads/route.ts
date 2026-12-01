import { catalogDeps } from "@/lib/aircraft/catalog/http";
import { initUploadHttp } from "@/lib/aircraft/catalog/chunkedHttp";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST — inicia um upload em partes (corpos da Vercel ≤ 4,5 MB).
 * Corpo: { files: [{ kind: "model"|"thumbnail"|"texture", name, size, sha256 }] }
 * Resposta 201: { uploadId, chunkSize, expiresAt, files: [{ index, kind, name, size, chunks }] }
 */
export async function POST(req: Request, ctx: { params: Promise<{ aircraftId: string }> }) {
  const { aircraftId } = await ctx.params;
  return initUploadHttp(req, aircraftId, catalogDeps);
}
