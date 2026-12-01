/**
 * Utilitários HTTP das rotas /api/aircraft-assets (somente servidor):
 * dependências (driver + repositório). Controle de acesso e respostas de erro
 * ficam em httpCore.ts (sem dependência de banco) e são reexportados aqui.
 */
import { getStorage } from "@/lib/storage";
import { CatalogError, limitsFromEnv, type CatalogDeps } from "./service";

export { checkAdmin, errorResponse, parseVersion, NO_STORE } from "./httpCore";

export async function catalogDeps(): Promise<CatalogDeps> {
  if (!process.env.DATABASE_URL) throw new CatalogError(503, "DATABASE_URL ausente — catálogo indisponível (o simulador segue com os modelos procedurais)");
  const [storage, { db }, { DrizzleCatalogRepository }] = await Promise.all([getStorage(), import("@/db"), import("./drizzleRepository")]);
  return { storage, repo: new DrizzleCatalogRepository(db as never), limits: limitsFromEnv() };
}
