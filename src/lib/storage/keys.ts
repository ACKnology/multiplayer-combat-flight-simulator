/**
 * Layout lógico ESTÁVEL do armazenamento (PRD 03 §3):
 *
 *   aircraft/<aircraftId>/v<version>/model.glb
 *   aircraft/<aircraftId>/v<version>/manifest.json
 *   aircraft/<aircraftId>/v<version>/thumbnail.webp   (ou .png)
 *   aircraft/<aircraftId>/v<version>/textures/<nome-sanitizado>
 *
 * Todas as chaves passam por `assetKey`, que só aceita ids de aeronaves
 * existentes, versões inteiras e nomes de arquivo da lista branca — isolando
 * cada aeronave em sua "pasta" e impedindo path traversal.
 */
import { isAircraftAssetId } from "@/lib/aircraft/catalog/manifest";

export type AssetFile = "model.glb" | "manifest.json" | "thumbnail.webp" | "thumbnail.png" | `textures/${string}`;

const TEXTURE_NAME = /^[a-z0-9][a-z0-9_.-]{0,95}\.(png|jpg|jpeg|webp)$/;
const KEY_RE = /^aircraft\/(f16|a10|su35|fa18|c172|b737|custom-[a-z0-9][a-z0-9-]{1,40})\/v([1-9]\d{0,5})\/(model\.glb|manifest\.json|thumbnail\.(webp|png)|textures\/[a-z0-9][a-z0-9_.-]{0,95}\.(png|jpg|jpeg|webp))$/;

export function isAssetFile(f: string): f is AssetFile {
  if (f === "model.glb" || f === "manifest.json" || f === "thumbnail.webp" || f === "thumbnail.png") return true;
  if (!f.startsWith("textures/")) return false;
  const n = f.slice("textures/".length);
  return TEXTURE_NAME.test(n) && !n.includes("..");
}

export function assetPrefix(aircraftId: string, version?: number): string {
  if (!isAircraftAssetId(aircraftId)) throw new Error(`aeronave desconhecida: ${String(aircraftId).slice(0, 40)}`);
  if (version === undefined) return `aircraft/${aircraftId}/`;
  if (!Number.isInteger(version) || version < 1 || version > 999999) throw new Error("versão inválida");
  return `aircraft/${aircraftId}/v${version}/`;
}

export function assetKey(aircraftId: string, version: number, file: string): string {
  if (!isAssetFile(file)) throw new Error(`arquivo não permitido: ${String(file).slice(0, 60)}`);
  const k = assetPrefix(aircraftId, version) + file;
  if (!KEY_RE.test(k)) throw new Error("chave inválida");
  return k;
}

/** Valida uma chave já existente (defesa em profundidade nos drivers). */
export function isValidKey(key: string): boolean {
  return KEY_RE.test(key);
}

export function contentTypeOf(file: string): string {
  if (file.endsWith(".glb")) return "model/gltf-binary";
  if (file.endsWith(".json")) return "application/json; charset=utf-8";
  if (file.endsWith(".webp")) return "image/webp";
  if (file.endsWith(".png")) return "image/png";
  if (file.endsWith(".jpg") || file.endsWith(".jpeg")) return "image/jpeg";
  return "application/octet-stream";
}
