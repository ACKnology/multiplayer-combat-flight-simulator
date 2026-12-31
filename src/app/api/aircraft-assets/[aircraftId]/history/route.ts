import { desc, eq, or } from "drizzle-orm";
import { checkAdmin, errorResponse, NO_STORE } from "@/lib/aircraft/catalog/http";
import { CatalogError } from "@/lib/aircraft/catalog/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Histórico de alterações do Inspector (log no banco por modelo).
 * GET  ?modelKey=…&limit=200 — entradas mais recentes primeiro (leitura
 *      pública, como o catálogo; snapshot é configuração, sem segredos).
 * POST { modelKey, kind, description, snapshot } — grava uma alteração
 *      (escrita admin, mesmo token do catálogo). Nunca apaga nem reescreve:
 *      restaurar um ponto é um POST novo com o snapshot daquele ponto.
 */
async function deps() {
  if (!process.env.DATABASE_URL) throw new CatalogError(503, "DATABASE_URL ausente — histórico do Inspector indisponível");
  const [{ db }, { inspectorHistory }] = await Promise.all([import("@/db"), import("@/db/schema")]);
  return { db, inspectorHistory };
}

export async function GET(req: Request, ctx: { params: Promise<{ aircraftId: string }> }) {
  try {
    const { aircraftId } = await ctx.params;
    const url = new URL(req.url);
    const modelKey = (url.searchParams.get("modelKey") ?? "").slice(0, 200);
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit")) || 200));
    const { db, inspectorHistory } = await deps();
    const rows = await db
      .select()
      .from(inspectorHistory)
      .where(modelKey
        ? or(eq(inspectorHistory.aircraftId, aircraftId), eq(inspectorHistory.modelKey, modelKey))
        : eq(inspectorHistory.aircraftId, aircraftId))
      .orderBy(desc(inspectorHistory.id))
      .limit(limit);
    return Response.json({
      ok: true,
      entries: rows.map((r) => ({
        id: r.id, aircraftId: r.aircraftId, modelKey: r.modelKey, kind: r.kind,
        description: r.description, snapshot: r.snapshot,
        createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
        source: "db" as const,
      })),
    }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ aircraftId: string }> }) {
  const auth = checkAdmin(req);
  if (!auth.ok) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
  try {
    const { aircraftId } = await ctx.params;
    const body = (await req.json().catch(() => null)) as {
      modelKey?: unknown; kind?: unknown; description?: unknown; snapshot?: unknown;
    } | null;
    const modelKey = typeof body?.modelKey === "string" ? body.modelKey.slice(0, 200) : "";
    const kind = typeof body?.kind === "string" ? body.kind.slice(0, 40) : "alteracao";
    const description = typeof body?.description === "string" ? body.description.slice(0, 300) : "";
    const snapshot = body?.snapshot;
    if (!modelKey || !description || !snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      throw new CatalogError(400, "histórico exige modelKey, description e snapshot (objeto)");
    }
    if (JSON.stringify(snapshot).length > 512_000) throw new CatalogError(413, "snapshot do histórico grande demais (>512 KB)");
    const { db, inspectorHistory } = await deps();
    const [row] = await db
      .insert(inspectorHistory)
      .values({ aircraftId, modelKey, kind, description, snapshot })
      .returning();
    return Response.json({
      ok: true,
      entry: {
        id: row.id, aircraftId: row.aircraftId, modelKey: row.modelKey, kind: row.kind,
        description: row.description, snapshot: row.snapshot,
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
        source: "db" as const,
      },
    }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
