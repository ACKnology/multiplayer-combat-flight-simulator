/**
 * Upload em partes (resumível) do catálogo — PRD 03, somente servidor.
 *
 * Motivo: na Vercel, o corpo de uma requisição para Function é limitado a 4,5 MB
 * (HTTP 413 acima disso). O cliente então:
 *   1) POST  /:aircraftId/uploads                     → init (lista de arquivos: nome, tamanho, sha256, tipo)
 *   2) PUT   /:aircraftId/uploads/:id/files/:i/chunks/:n → bytes crus (≤ chunkSize)
 *   3) POST  /:aircraftId/uploads/:id/complete         → manifesto JSON; o servidor monta cada
 *      arquivo, confere tamanho + sha256 e chama `createDraftVersion` SEM alterações
 *      (mesma semântica de rascunho do upload multipart).
 *
 * O estado fica no MESMO `StorageDriver` (persistente entre invocações serverless),
 * sob um prefixo gerado pelo servidor: `uploads/<uploadId>/meta.json` e
 * `uploads/<uploadId>/f<i>/c<n>`. O cliente nunca envia caminhos. O `uploadId` carrega
 * o instante de criação (12 hex de ms + 24 hex aleatórios): uploads abandonados são
 * apagados após `UPLOAD_TTL_MS` (limpeza oportunista a cada init).
 */
import { randomBytes } from "node:crypto";
import type { StorageDriver } from "@/lib/storage/types";
import { extOf, sanitizeFilename } from "./files";
import { TRANSFER_PART_SIZE } from "./transfer";
import { isCatalogAircraftId, CATALOG_AIRCRAFT_IDS, MANIFEST_LIMITS } from "./manifest";
import { CatalogError, createDraftVersion, limitsFromEnv, sha256Hex, type CatalogDeps, type VersionSummary } from "./service";

/** Tamanho de cada parte: 3,5 MiB (< 4,5 MB da Vercel, com folga para cabeçalhos). */
export const UPLOAD_CHUNK_SIZE = TRANSFER_PART_SIZE;
/** Uploads não concluídos expiram após 24 h. */
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
export const UPLOAD_PREFIX = "uploads/";
const UPLOAD_ID_RE = /^[0-9a-f]{36}$/;
const SHA_RE = /^[0-9a-f]{64}$/;

export type UploadFileKind = "model" | "thumbnail" | "texture";

export interface UploadFileSpec {
  kind: UploadFileKind;
  name: string;
  size: number;
  sha256: string;
}

interface StagedFile extends UploadFileSpec {
  index: number;
  chunks: number;
}

interface UploadMeta {
  schema: "sbvs.chunked-upload";
  uploadId: string;
  aircraftId: string;
  createdAt: number;
  chunkSize: number;
  files: StagedFile[];
}

export interface InitUploadResult {
  uploadId: string;
  chunkSize: number;
  expiresAt: string;
  files: { index: number; kind: UploadFileKind; name: string; size: number; chunks: number }[];
}

const now = (deps: CatalogDeps) => deps.now?.() ?? Date.now();
const metaKey = (id: string) => `${UPLOAD_PREFIX}${id}/meta.json`;
const chunkKey = (id: string, index: number, n: number) => `${UPLOAD_PREFIX}${id}/f${index}/c${n}`;
const createdAtOf = (id: string) => parseInt(id.slice(0, 12), 16);

function newUploadId(t: number): string {
  return Math.max(0, Math.floor(t)).toString(16).padStart(12, "0").slice(-12) + randomBytes(12).toString("hex");
}

const storageDown = (e: unknown): never => {
  if (e instanceof CatalogError) throw e;
  throw new CatalogError(503, `armazenamento indisponível: ${e instanceof Error ? e.message : String(e)}`);
};

/** Apaga uploads com mais de `UPLOAD_TTL_MS` (no máximo `maxDeletes` objetos por chamada). */
export async function cleanupExpiredUploads(deps: CatalogDeps, maxDeletes = 500): Promise<number> {
  const keys = await deps.storage.list(UPLOAD_PREFIX);
  const cutoff = now(deps) - UPLOAD_TTL_MS;
  let n = 0;
  for (const k of keys) {
    if (n >= maxDeletes) break;
    const id = k.slice(UPLOAD_PREFIX.length).split("/")[0];
    const t = UPLOAD_ID_RE.test(id) ? createdAtOf(id) : 0; // lixo fora do formato também é removido
    if (t < cutoff) {
      await deps.storage.delete(k);
      n++;
    }
  }
  return n;
}

async function deleteUpload(storage: StorageDriver, id: string) {
  for (const k of await storage.list(`${UPLOAD_PREFIX}${id}/`)) await storage.delete(k).catch(() => undefined);
}

/** 1) Valida a lista de arquivos (nomes, tamanhos, limites) e abre a área de staging. */
export async function initChunkedUpload(aircraftId: string, body: unknown, deps: CatalogDeps): Promise<InitUploadResult> {
  if (!isCatalogAircraftId(aircraftId)) throw new CatalogError(404, `aeronave desconhecida — use uma das existentes: ${CATALOG_AIRCRAFT_IDS.join(", ")}`);
  const limits = deps.limits ?? limitsFromEnv();
  const raw = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(raw) || raw.length === 0) throw new CatalogError(400, "informe 'files': [{ kind, name, size, sha256 }]");
  if (raw.length > limits.maxTextures + 2) throw new CatalogError(413, "arquivos demais neste upload");

  const files: StagedFile[] = [];
  const texNames = new Set<string>();
  let models = 0;
  let thumbs = 0;
  raw.forEach((f: unknown, index) => {
    const o = (f ?? {}) as Partial<Record<keyof UploadFileSpec, unknown>>;
    const kind = o.kind;
    if (kind !== "model" && kind !== "thumbnail" && kind !== "texture") throw new CatalogError(400, `arquivo ${index}: 'kind' deve ser model, thumbnail ou texture`);
    const size = o.size;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) throw new CatalogError(400, `arquivo ${index}: tamanho inválido`);
    const sha = typeof o.sha256 === "string" ? o.sha256.toLowerCase() : "";
    if (!SHA_RE.test(sha)) throw new CatalogError(400, `arquivo ${index}: sha256 deve ter 64 dígitos hexadecimais`);
    const name = typeof o.name === "string" ? sanitizeFilename(o.name) : null;
    if (!name) throw new CatalogError(400, `arquivo ${index}: nome inválido`);
    const ext = extOf(name);
    if (kind === "model") {
      if (++models > 1) throw new CatalogError(400, "apenas um modelo por upload");
      if (ext !== ".glb") throw new CatalogError(400, "o modelo deve ser um arquivo .glb (GLTF multi-arquivo é convertido para GLB no navegador antes do envio)");
      if (size > limits.maxModelBytes) throw new CatalogError(413, `modelo excede ${Math.round(limits.maxModelBytes / 1048576)} MB`);
    } else if (kind === "thumbnail") {
      if (++thumbs > 1) throw new CatalogError(400, "apenas uma miniatura por upload");
      if (ext !== ".webp" && ext !== ".png") throw new CatalogError(400, "miniatura deve ser WebP ou PNG");
      if (size > limits.maxThumbBytes) throw new CatalogError(413, `miniatura excede ${Math.round(limits.maxThumbBytes / 1024)} KB`);
    } else {
      if (texNames.size >= limits.maxTextures) throw new CatalogError(413, `máximo de ${limits.maxTextures} texturas`);
      if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) throw new CatalogError(400, `textura com extensão não permitida: ${String(o.name).slice(0, 60)}`);
      if (size > limits.maxTextureBytes) throw new CatalogError(413, `textura ${name} excede ${Math.round(limits.maxTextureBytes / 1048576)} MB`);
      if (texNames.has(name)) throw new CatalogError(400, `textura duplicada após sanitização: ${name}`);
      texNames.add(name);
    }
    files.push({ index, kind, name, size, sha256: sha, chunks: Math.ceil(size / UPLOAD_CHUNK_SIZE) });
  });
  if (models !== 1) throw new CatalogError(400, "o upload precisa de exatamente um modelo (.glb)");

  const t = now(deps);
  await cleanupExpiredUploads(deps).catch(() => 0); // oportunista: nunca bloqueia o init
  const uploadId = newUploadId(t);
  const meta: UploadMeta = { schema: "sbvs.chunked-upload", uploadId, aircraftId, createdAt: t, chunkSize: UPLOAD_CHUNK_SIZE, files };
  const bytes = new TextEncoder().encode(JSON.stringify(meta));
  await deps.storage.put(metaKey(uploadId), bytes, "application/json; charset=utf-8", sha256Hex(bytes)).catch(storageDown);
  return {
    uploadId,
    chunkSize: UPLOAD_CHUNK_SIZE,
    expiresAt: new Date(t + UPLOAD_TTL_MS).toISOString(),
    files: files.map(({ index, kind, name, size, chunks }) => ({ index, kind, name, size, chunks })),
  };
}

async function loadMeta(aircraftId: string, uploadId: string, deps: CatalogDeps): Promise<UploadMeta> {
  if (!isCatalogAircraftId(aircraftId)) throw new CatalogError(404, "aeronave desconhecida");
  if (!UPLOAD_ID_RE.test(uploadId)) throw new CatalogError(404, "upload inexistente");
  if (createdAtOf(uploadId) < now(deps) - UPLOAD_TTL_MS) {
    await deleteUpload(deps.storage, uploadId).catch(() => undefined);
    throw new CatalogError(410, "upload expirado — recomece o envio");
  }
  const obj = await deps.storage.get(metaKey(uploadId)).catch(storageDown);
  if (!obj) throw new CatalogError(404, "upload inexistente ou já concluído");
  let meta: UploadMeta;
  try {
    meta = JSON.parse(new TextDecoder().decode(obj.data)) as UploadMeta;
  } catch {
    throw new CatalogError(500, "estado do upload corrompido");
  }
  if (meta.schema !== "sbvs.chunked-upload" || meta.uploadId !== uploadId) throw new CatalogError(500, "estado do upload corrompido");
  if (meta.aircraftId !== aircraftId) throw new CatalogError(404, "upload pertence a outra aeronave");
  return meta;
}

const expectedChunkLen = (f: StagedFile, n: number, cs: number) => Math.min(cs, f.size - n * cs);

/** 2) Grava uma parte. Idempotente (reenvio sobrescreve). Tamanho tem de ser EXATAMENTE o esperado. */
export async function putUploadChunk(aircraftId: string, uploadId: string, index: number, n: number, bytes: Uint8Array, deps: CatalogDeps) {
  const meta = await loadMeta(aircraftId, uploadId, deps);
  const f = meta.files[index];
  if (!Number.isSafeInteger(index) || !f) throw new CatalogError(404, "arquivo inexistente neste upload");
  if (!Number.isSafeInteger(n) || n < 0 || n >= f.chunks) throw new CatalogError(404, "parte inexistente para este arquivo");
  if (bytes.byteLength > meta.chunkSize) throw new CatalogError(413, `parte acima de ${meta.chunkSize} bytes`);
  const want = expectedChunkLen(f, n, meta.chunkSize);
  if (bytes.byteLength !== want) throw new CatalogError(400, `parte ${n} do arquivo ${index} com ${bytes.byteLength} bytes (esperado ${want})`);
  await deps.storage.put(chunkKey(uploadId, index, n), bytes, "application/octet-stream", null).catch(storageDown);
  return { index, chunk: n, size: bytes.byteLength };
}

/**
 * 3) Monta os arquivos a partir das partes, confere tamanho e sha256 e cria a
 * versão em rascunho pelo caminho existente (`createDraftVersion`).
 * Partes faltando (409) ou checksum divergente (400): o staging é mantido para o
 * cliente reenviar. Após chamar `createDraftVersion` (sucesso ou recusa), o
 * staging é apagado.
 */
export async function completeChunkedUpload(aircraftId: string, uploadId: string, body: unknown, deps: CatalogDeps): Promise<VersionSummary> {
  const meta = await loadMeta(aircraftId, uploadId, deps);
  const b = (body ?? {}) as { manifest?: unknown };
  const manifest = typeof b.manifest === "string" ? b.manifest : b.manifest && typeof b.manifest === "object" ? JSON.stringify(b.manifest) : "";
  if (!manifest) throw new CatalogError(400, "manifesto ausente");
  if (manifest.length > MANIFEST_LIMITS.maxBytes) throw new CatalogError(413, "manifesto acima de 512 KB");

  const present = new Set(await deps.storage.list(`${UPLOAD_PREFIX}${uploadId}/`).catch(storageDown));
  const missing = meta.files
    .map((f) => ({ index: f.index, chunks: Array.from({ length: f.chunks }, (_, n) => n).filter((n) => !present.has(chunkKey(uploadId, f.index, n))) }))
    .filter((m) => m.chunks.length > 0);
  if (missing.length) throw new CatalogError(409, `upload incompleto: ${missing.reduce((a, m) => a + m.chunks.length, 0)} parte(s) faltando`, { missing });

  const assembled: { f: StagedFile; bytes: Uint8Array }[] = [];
  for (const f of meta.files) {
    const parts: Buffer[] = [];
    for (let n = 0; n < f.chunks; n++) {
      const o = await deps.storage.get(chunkKey(uploadId, f.index, n)).catch(storageDown);
      if (!o) throw new CatalogError(409, `parte ${n} do arquivo ${f.index} desapareceu — reenvie`, { missing: [{ index: f.index, chunks: [n] }] });
      parts.push(Buffer.from(o.data.buffer, o.data.byteOffset, o.data.byteLength));
    }
    const buf = Buffer.concat(parts, f.size);
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    if (bytes.byteLength !== f.size) throw new CatalogError(400, `arquivo ${f.name}: tamanho montado ${bytes.byteLength} ≠ declarado ${f.size}`);
    const sum = sha256Hex(bytes);
    if (sum !== f.sha256) throw new CatalogError(400, `arquivo ${f.name}: sha256 divergente após montagem (esperado ${f.sha256.slice(0, 12)}…, obtido ${sum.slice(0, 12)}…)`);
    assembled.push({ f, bytes });
  }

  // "reivindica" o upload antes de criar a versão (reduz corrida de dois completes)
  await deps.storage.delete(metaKey(uploadId)).catch(storageDown);
  try {
    const model = assembled.find((a) => a.f.kind === "model")!;
    const thumb = assembled.find((a) => a.f.kind === "thumbnail");
    return await createDraftVersion(
      {
        aircraftId,
        model: { name: model.f.name, bytes: model.bytes },
        manifest,
        thumbnail: thumb ? { name: thumb.f.name, bytes: thumb.bytes } : null,
        textures: assembled.filter((a) => a.f.kind === "texture").map((a) => ({ name: a.f.name, bytes: a.bytes })),
      },
      deps
    );
  } finally {
    await deleteUpload(deps.storage, uploadId).catch(() => undefined);
  }
}
