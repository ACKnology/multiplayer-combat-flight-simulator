import { catalogDeps } from "@/lib/aircraft/catalog/http";
import { completeUploadHttp } from "@/lib/aircraft/catalog/chunkedHttp";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/** montagem + sha256 + gravação final podem levar alguns segundos em modelos grandes */
export const maxDuration = 60;

/** POST — { manifest } → monta os arquivos, confere sha256 e cria a versão em rascunho (201). */
export async function POST(req: Request, ctx: { params: Promise<{ aircraftId: string; uploadId: string }> }) {
  return completeUploadHttp(req, await ctx.params, catalogDeps);
}
