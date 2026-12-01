/**
 * Utilitários HTTP das rotas /api/aircraft-assets (somente servidor):
 * dependências (driver + repositório), controle de acesso e respostas de erro.
 *
 * Controle de acesso das operações de ESCRITA (upload, validar, ativar, rollback):
 *  - AIRCRAFT_ADMIN_TOKEN definido → exige o mesmo valor no cabeçalho
 *    `x-aircraft-admin-token` (ou `Authorization: Bearer <token>`), comparação em tempo constante;
 *  - AIRCRAFT_ADMIN_TOKEN ausente → escrita liberada SOMENTE fora de produção
 *    (NODE_ENV !== "production"); em produção, 403.
 * Leituras (catálogo, arquivos) são públicas — os modelos são exibidos no hangar.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { getStorage } from "@/lib/storage";
import { StorageUnavailableError } from "@/lib/storage/types";
import { CatalogError, limitsFromEnv, type CatalogDeps } from "./service";

export async function catalogDeps(): Promise<CatalogDeps> {
  if (!process.env.DATABASE_URL) throw new CatalogError(503, "DATABASE_URL ausente — catálogo indisponível (o simulador segue com os modelos procedurais)");
  const [storage, { db }, { DrizzleCatalogRepository }] = await Promise.all([getStorage(), import("@/db"), import("./drizzleRepository")]);
  return { storage, repo: new DrizzleCatalogRepository(db as never), limits: limitsFromEnv() };
}

const digest = (s: string) => createHash("sha256").update(s).digest();

export function checkAdmin(req: Request): { ok: true } | { ok: false; status: number; error: string } {
  const expected = process.env.AIRCRAFT_ADMIN_TOKEN;
  if (!expected) {
    if (process.env.NODE_ENV === "production") {
      return { ok: false, status: 403, error: "escrita no catálogo desabilitada: defina AIRCRAFT_ADMIN_TOKEN no servidor" };
    }
    return { ok: true };
  }
  const auth = req.headers.get("authorization");
  const given = req.headers.get("x-aircraft-admin-token") ?? (auth?.startsWith("Bearer ") ? auth.slice(7) : null);
  if (!given) return { ok: false, status: 401, error: "token de administração ausente (cabeçalho x-aircraft-admin-token)" };
  if (!timingSafeEqual(digest(given), digest(expected))) return { ok: false, status: 403, error: "token de administração inválido" };
  return { ok: true };
}

export function errorResponse(e: unknown): Response {
  if (e instanceof CatalogError) return Response.json({ ok: false, error: e.message, details: e.details ?? null }, { status: e.status });
  const msg = e instanceof Error ? e.message : String(e);
  const cause = e instanceof Error && e.cause ? (e.cause instanceof Error ? e.cause.message : String(e.cause)) : "";
  const DB_DOWN = /ECONNREFUSED|ENOTFOUND|connect|timeout|terminat|relation .* does not exist|Failed query/i;
  const unavailable = e instanceof StorageUnavailableError || DB_DOWN.test(msg) || DB_DOWN.test(cause);
  console.error(`[aircraft-assets] ${msg}`);
  return Response.json(
    { ok: false, error: unavailable ? `catálogo indisponível: ${msg.slice(0, 200)}` : "erro interno do catálogo" },
    { status: unavailable ? 503 : 500 }
  );
}

export function parseVersion(v: string): number {
  if (!/^[1-9]\d{0,5}$/.test(v)) throw new CatalogError(400, "versão inválida");
  return Number(v);
}

export const NO_STORE = { "cache-control": "no-store" } as const;
