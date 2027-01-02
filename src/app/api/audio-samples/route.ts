import { and, desc, eq } from "drizzle-orm";
import { checkAdmin, errorResponse, NO_STORE } from "@/lib/aircraft/catalog/http";
import { CatalogError } from "@/lib/aircraft/catalog/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Histórico de sons do Laboratório de Áudio no banco (por aeronave/
 * canal), espírito Inspector: salvar cria versão ativa nova; reativar
 * copia a antiga p/ uma versão nova (histórico intacto); apagar remove
 * só aquela versão. Leitura pública (som do próprio Chris, sem
 * segredo); escrita com o mesmo token admin do catálogo.
 * GET  ?aircraftId=…            lista versões (sem o WAV)
 * GET  ?aircraftId=…&active=1   ativas com WAV base64 (p/ voo)
 * POST {aircraftId,channel,name,meta,wavBase64}  nova versão ativa
 * POST {action:"restore",id}    reativa criando nova versão
 * DELETE ?id=…                  apaga uma versão
 */
const MAX_WAV_BYTES = 8 * 1024 * 1024;

async function deps() {
  if (!process.env.DATABASE_URL) throw new CatalogError(503, "DATABASE_URL ausente — histórico de áudio indisponível");
  const [{ db }, { audioSampleVersions }] = await Promise.all([import("@/db"), import("@/db/schema")]);
  return { db, audioSampleVersions };
}

const pub = (r: {
  id: number; aircraftId: string; channel: string; name: string; meta: unknown;
  bytes: number; active: boolean; restoredFrom: number | null; createdAt: Date | string;
}) => ({
  id: r.id, aircraftId: r.aircraftId, channel: r.channel, name: r.name,
  meta: r.meta, bytes: r.bytes, active: r.active, restoredFrom: r.restoredFrom,
  createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
});

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const aircraftId = (url.searchParams.get("aircraftId") ?? "").slice(0, 120);
    if (!aircraftId) throw new CatalogError(400, "aircraftId obrigatório");
    const { db, audioSampleVersions: t } = await deps();
    if (url.searchParams.get("active") === "1") {
      const rows = await db.select().from(t)
        .where(and(eq(t.aircraftId, aircraftId), eq(t.active, true)))
        .orderBy(desc(t.id)).limit(32);
      return Response.json({
        ok: true,
        entries: rows.map((r) => ({ ...pub(r), wavBase64: Buffer.from(r.wav).toString("base64") })),
      }, { headers: NO_STORE });
    }
    const rows = await db.select({
      id: t.id, aircraftId: t.aircraftId, channel: t.channel, name: t.name,
      meta: t.meta, bytes: t.bytes, active: t.active,
      restoredFrom: t.restoredFrom, createdAt: t.createdAt,
    }).from(t).where(eq(t.aircraftId, aircraftId)).orderBy(desc(t.id)).limit(300);
    return Response.json({ ok: true, entries: rows.map(pub) }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  const auth = checkAdmin(req);
  if (!auth.ok) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const { db, audioSampleVersions: t } = await deps();
    if (body?.action === "restore") {
      const id = Number(body.id);
      if (!Number.isInteger(id)) throw new CatalogError(400, "id da versão obrigatório");
      const [old] = await db.select().from(t).where(eq(t.id, id)).limit(1);
      if (!old) throw new CatalogError(404, "versão não encontrada");
      await db.update(t).set({ active: false })
        .where(and(eq(t.aircraftId, old.aircraftId), eq(t.channel, old.channel)));
      const [row] = await db.insert(t).values({
        aircraftId: old.aircraftId, channel: old.channel, name: old.name,
        meta: old.meta, wav: old.wav, bytes: old.bytes, active: true, restoredFrom: old.id,
      }).returning();
      return Response.json({ ok: true, entry: pub(row) }, { headers: NO_STORE });
    }
    const aircraftId = typeof body?.aircraftId === "string" ? body.aircraftId.slice(0, 120) : "";
    const channel = typeof body?.channel === "string" ? body.channel.slice(0, 80) : "";
    const name = typeof body?.name === "string" ? body.name.slice(0, 200) : "";
    const meta = body?.meta && typeof body.meta === "object" ? body.meta : {};
    const wavBase64 = typeof body?.wavBase64 === "string" ? body.wavBase64 : "";
    if (!aircraftId || !channel || !wavBase64) {
      throw new CatalogError(400, "salvar som exige aircraftId, channel e wavBase64");
    }
    const wav = Buffer.from(wavBase64, "base64");
    if (wav.length === 0 || wav.length > MAX_WAV_BYTES) {
      throw new CatalogError(413, `WAV do loop fora do tamanho aceito (máx ${MAX_WAV_BYTES / 1048576} MB)`);
    }
    await db.update(t).set({ active: false })
      .where(and(eq(t.aircraftId, aircraftId), eq(t.channel, channel)));
    const [row] = await db.insert(t).values({
      aircraftId, channel, name, meta, wav, bytes: wav.length, active: true,
    }).returning();
    return Response.json({ ok: true, entry: pub(row) }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(req: Request) {
  const auth = checkAdmin(req);
  if (!auth.ok) return Response.json({ ok: false, error: auth.error }, { status: auth.status });
  try {
    const id = Number(new URL(req.url).searchParams.get("id"));
    if (!Number.isInteger(id)) throw new CatalogError(400, "id da versão obrigatório");
    const { db, audioSampleVersions: t } = await deps();
    await db.delete(t).where(eq(t.id, id));
    return Response.json({ ok: true }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
