import { catalogDeps } from "@/lib/aircraft/catalog/http";
import { putChunkHttp } from "@/lib/aircraft/catalog/chunkedHttp";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** PUT — grava a parte `n` do arquivo `index` (application/octet-stream, ≤ chunkSize). Idempotente. */
export async function PUT(req: Request, ctx: { params: Promise<{ aircraftId: string; uploadId: string; index: string; n: string }> }) {
  return putChunkHttp(req, await ctx.params, catalogDeps);
}
