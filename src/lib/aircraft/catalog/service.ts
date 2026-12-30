/**
 * Serviço do catálogo de aeronaves importadas (PRD 03) — somente servidor.
 * Orquestra validação de arquivos, checksum, armazenamento e versionamento.
 * Independente de framework: as rotas Next só traduzem HTTP ⇄ estas funções,
 * e os testes usam MemoryStorage + MemoryCatalogRepository.
 */
import { createHash } from "node:crypto";
import { readRange, type StorageDriver } from "@/lib/storage/types";
import { assetKey, contentTypeOf, isAssetFile } from "@/lib/storage/keys";
import { byId } from "@/sim/aircraft";
import { extOf, IMAGE_MIME, inspectGlb, sanitizeFilename, sniffImage } from "./files";
import { isAircraftAssetId, isCustomAircraftId, validateManifest, CATALOG_AIRCRAFT_IDS, MANIFEST_LIMITS, type AircraftAssetManifest, type ValidationIssue } from "./manifest";
import type { CatalogRepository, VersionRow } from "./repository";
import { canActivate, canValidate, pickRollbackTarget, planActivation, statusAfterValidation, type VersionLike } from "./versioning";

export class CatalogError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
    this.name = "CatalogError";
  }
}

export interface CatalogLimits {
  maxModelBytes: number;
  maxTextureBytes: number;
  maxThumbBytes: number;
  maxTextures: number;
}

const envNum = (k: string, def: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : def;
};

/** Limites configuráveis por variável de ambiente (PRD 03 §11). */
export function limitsFromEnv(): CatalogLimits {
  return {
    maxModelBytes: envNum("AIRCRAFT_MAX_MODEL_MB", 150) * 1024 * 1024,
    maxTextureBytes: envNum("AIRCRAFT_MAX_TEXTURE_MB", 16) * 1024 * 1024,
    maxThumbBytes: envNum("AIRCRAFT_MAX_THUMBNAIL_KB", 1024) * 1024,
    maxTextures: Math.min(MANIFEST_LIMITS.maxTextures, envNum("AIRCRAFT_MAX_TEXTURES", 32)),
  };
}

export interface CatalogDeps {
  storage: StorageDriver;
  repo: CatalogRepository;
  limits?: CatalogLimits;
  now?: () => number;
}

export const sha256Hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

export interface UploadInput {
  aircraftId: string;
  model: { name: string; bytes: Uint8Array };
  manifest: string;
  thumbnail?: { name: string; bytes: Uint8Array } | null;
  textures?: { name: string; bytes: Uint8Array }[];
}

export interface VersionSummary {
  version: number;
  status: VersionRow["status"];
  checksum: string;
  fileSize: number;
  createdAt: string;
  validatedAt: string | null;
  activatedAt: string | null;
  hasThumbnail: boolean;
  textures: string[];
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  name: string;
}

export function summarize(v: VersionRow): VersionSummary {
  const m = v.manifest as Partial<AircraftAssetManifest> | null;
  return {
    version: v.version,
    status: v.status,
    checksum: v.checksum,
    fileSize: v.fileSize,
    createdAt: v.createdAt.toISOString(),
    validatedAt: v.validatedAt ? v.validatedAt.toISOString() : null,
    activatedAt: v.activatedAt ? v.activatedAt.toISOString() : null,
    hasThumbnail: Boolean(v.thumbnailKey),
    textures: v.textures,
    errors: (v.validation as { errors?: ValidationIssue[] }).errors ?? [],
    warnings: (v.validation as { warnings?: ValidationIssue[] }).warnings ?? [],
    name: typeof m?.name === "string" ? m.name : "",
  };
}

const asLike = (v: VersionRow): VersionLike => ({ version: v.version, status: v.status, activatedAt: v.activatedAt ? v.activatedAt.getTime() : null });

function requireAircraft(id: string) {
  if (!isAircraftAssetId(id)) throw new CatalogError(404, `aeronave desconhecida — use uma das existentes (${CATALOG_AIRCRAFT_IDS.join(", ")}) ou uma nova (custom-<nome>)`);
  return id;
}

/**
 * 1) Cria uma NOVA versão em rascunho. Nunca altera a versão ativa.
 * Rejeita de imediato (sem gravar) entradas claramente inválidas: extensão,
 * tamanho, assinatura GLB, tipos de imagem, manifesto ilegível.
 */
export async function createDraftVersion(input: UploadInput, deps: CatalogDeps): Promise<VersionSummary> {
  const limits = deps.limits ?? limitsFromEnv();
  const aircraftId = requireAircraft(input.aircraftId);

  // ---- modelo
  const modelName = sanitizeFilename(input.model.name);
  if (!modelName || extOf(modelName) !== ".glb") throw new CatalogError(400, "o modelo deve ser um arquivo .glb (GLTF multi-arquivo é convertido para GLB no navegador antes do envio)");
  if (input.model.bytes.byteLength === 0) throw new CatalogError(400, "arquivo de modelo vazio");
  if (input.model.bytes.byteLength > limits.maxModelBytes) throw new CatalogError(413, `modelo excede ${Math.round(limits.maxModelBytes / 1048576)} MB`);
  const head = inspectGlb(input.model.bytes);
  if (head.errors.some((e) => /assinatura|versão de contêiner|pequeno demais|comprimento declarado/.test(e))) throw new CatalogError(400, `GLB rejeitado: ${head.errors.join("; ")}`);

  // ---- manifesto (precisa ser JSON legível; schema completo na validação)
  if (typeof input.manifest !== "string" || input.manifest.length === 0) throw new CatalogError(400, "manifesto ausente");
  if (input.manifest.length > MANIFEST_LIMITS.maxBytes) throw new CatalogError(413, "manifesto acima de 512 KB");
  let manifestObj: Record<string, unknown>;
  try {
    const p = JSON.parse(input.manifest);
    if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("raiz");
    manifestObj = p as Record<string, unknown>;
  } catch {
    throw new CatalogError(400, "manifesto não é JSON válido");
  }

  // ---- miniatura
  let thumb: { file: "thumbnail.webp" | "thumbnail.png"; bytes: Uint8Array } | null = null;
  if (input.thumbnail && input.thumbnail.bytes.byteLength > 0) {
    if (input.thumbnail.bytes.byteLength > limits.maxThumbBytes) throw new CatalogError(413, `miniatura excede ${Math.round(limits.maxThumbBytes / 1024)} KB`);
    const kind = sniffImage(input.thumbnail.bytes);
    if (kind !== "webp" && kind !== "png") throw new CatalogError(400, "miniatura deve ser WebP ou PNG (verificado pelo conteúdo)");
    thumb = { file: kind === "webp" ? "thumbnail.webp" : "thumbnail.png", bytes: input.thumbnail.bytes };
  }

  // ---- texturas externas
  const textures: { name: string; bytes: Uint8Array; mime: string }[] = [];
  const seen = new Set<string>();
  for (const t of input.textures ?? []) {
    if (textures.length >= limits.maxTextures) throw new CatalogError(413, `máximo de ${limits.maxTextures} texturas`);
    const n = sanitizeFilename(t.name);
    if (!n || ![".png", ".jpg", ".jpeg", ".webp"].includes(extOf(n))) throw new CatalogError(400, `textura com extensão não permitida: ${String(t.name).slice(0, 60)}`);
    if (t.bytes.byteLength > limits.maxTextureBytes) throw new CatalogError(413, `textura ${n} excede ${Math.round(limits.maxTextureBytes / 1048576)} MB`);
    const kind = sniffImage(t.bytes);
    if (!kind) throw new CatalogError(400, `textura ${n} não é PNG/JPEG/WebP (verificado pelo conteúdo)`);
    if (seen.has(n)) throw new CatalogError(400, `textura duplicada após sanitização: ${n}`);
    seen.add(n);
    textures.push({ name: n, bytes: t.bytes, mime: IMAGE_MIME[kind] });
  }

  const checksum = sha256Hex(input.model.bytes);
  // aeronave nova: os parâmetros vêm no manifesto e são persistidos junto
  const parsed = validateManifest(manifestObj);
  if (isCustomAircraftId(aircraftId)) {
    if (!parsed.manifest?.customSpec) throw new CatalogError(400, "aeronave nova exige customSpec no manifesto (nome, modelo, tanque, armadura, manobrabilidade…)");
    await deps.repo.upsertCustomSpec(aircraftId, parsed.manifest.customSpec);
  }
  const displayName = isCustomAircraftId(aircraftId)
    ? parsed.manifest?.customSpec?.name ?? (typeof manifestObj.name === "string" ? manifestObj.name : aircraftId)
    : byId(aircraftId).name;
  const asset = await deps.repo.ensureAsset(aircraftId, displayName);

  // campos controlados pelo servidor (o cliente não escolhe caminhos/ids)
  const keysFor = (version: number) => ({
    model: assetKey(aircraftId, version, "model.glb"),
    manifest: assetKey(aircraftId, version, "manifest.json"),
    thumb: thumb ? assetKey(aircraftId, version, thumb.file) : null,
  });
  const row = await deps.repo.createVersion(asset.id, (version) => {
    const k = keysFor(version);
    return {
      status: "draft",
      storageKey: k.model,
      manifestKey: k.manifest,
      thumbnailKey: k.thumb,
      checksum,
      fileSize: input.model.bytes.byteLength,
      manifest: { ...manifestObj, id: aircraftId, version, model: "model.glb", format: "glb", thumbnail: thumb?.file ?? null, textures: textures.map((t) => t.name) },
      validation: {},
      textures: textures.map((t) => t.name),
    };
  });

  const written: string[] = [];
  try {
    await deps.storage.put(row.storageKey, input.model.bytes, contentTypeOf("model.glb"), checksum);
    written.push(row.storageKey);
    if (thumb && row.thumbnailKey) {
      await deps.storage.put(row.thumbnailKey, thumb.bytes, contentTypeOf(thumb.file), sha256Hex(thumb.bytes));
      written.push(row.thumbnailKey);
    }
    for (const t of textures) {
      const k = assetKey(aircraftId, row.version, `textures/${t.name}`);
      await deps.storage.put(k, t.bytes, t.mime, sha256Hex(t.bytes));
      written.push(k);
    }
    const mBytes = new TextEncoder().encode(JSON.stringify(row.manifest, null, 2));
    await deps.storage.put(row.manifestKey, mBytes, contentTypeOf("manifest.json"), sha256Hex(mBytes));
    written.push(row.manifestKey);
  } catch (e) {
    for (const k of written) await deps.storage.delete(k).catch(() => undefined);
    const msg = e instanceof Error ? e.message : String(e);
    await deps.repo.updateVersion(row.id, { status: "invalid", validation: { errors: [{ path: "storage", message: `falha ao gravar: ${msg}` }], warnings: [] } });
    throw new CatalogError(503, `armazenamento indisponível: ${msg}`);
  }
  return summarize(row);
}

async function loadVersion(aircraftId: string, version: number, deps: CatalogDeps) {
  requireAircraft(aircraftId);
  if (!Number.isInteger(version) || version < 1) throw new CatalogError(400, "versão inválida");
  const asset = await deps.repo.getAsset(aircraftId);
  if (!asset) throw new CatalogError(404, "nenhum modelo importado para esta aeronave");
  const row = await deps.repo.getVersion(asset.id, version);
  if (!row) throw new CatalogError(404, `versão ${version} inexistente`);
  return { asset, row };
}

/**
 * 2+3) Valida arquivo e manifesto A PARTIR DO ARMAZENAMENTO: integridade (sha256),
 * estrutura GLB, schema do manifesto, referências de nós/clipes/texturas.
 */
export async function validateVersion(aircraftId: string, version: number, deps: CatalogDeps): Promise<VersionSummary> {
  const { row } = await loadVersion(aircraftId, version, deps);
  const chk = canValidate(asLike(row));
  if (!chk.ok) throw new CatalogError(409, chk.reason!);
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  let normalized: AircraftAssetManifest | null = null;

  const model = await deps.storage.get(row.storageKey).catch((e: unknown) => {
    throw new CatalogError(503, `armazenamento indisponível: ${e instanceof Error ? e.message : String(e)}`);
  });
  if (!model) errors.push({ path: "model.glb", message: "arquivo não encontrado no armazenamento" });
  else {
    const sum = sha256Hex(model.data);
    if (sum !== row.checksum) errors.push({ path: "model.glb", message: `checksum divergente (esperado ${row.checksum.slice(0, 12)}…, obtido ${sum.slice(0, 12)}…)` });
    const glb = inspectGlb(model.data);
    glb.errors.forEach((m) => errors.push({ path: "model.glb", message: m }));
    glb.warnings.forEach((m) => warnings.push({ path: "model.glb", message: m }));
    for (const uri of glb.externalImageUris) {
      const name = uri.startsWith("textures/") ? uri.slice("textures/".length) : null;
      if (!name || !row.textures.includes(name)) errors.push({ path: "model.glb", message: `textura externa "${uri.slice(0, 80)}" não enviada (use textures/<nome>)` });
    }
    const mf = await deps.storage.get(row.manifestKey);
    if (!mf) errors.push({ path: "manifest.json", message: "manifesto não encontrado no armazenamento" });
    else {
      const res = validateManifest(new TextDecoder().decode(mf.data), {
        nodeNames: new Set(glb.nodeNames),
        clipNames: new Set(glb.clipNames),
        textures: new Set(row.textures),
      });
      res.errors.forEach((e) => errors.push({ path: `manifest.${e.path}`, message: e.message }));
      res.warnings.forEach((w) => warnings.push({ path: `manifest.${w.path}`, message: w.message }));
      normalized = res.manifest;
      if (normalized && normalized.id !== aircraftId) errors.push({ path: "manifest.id", message: "id do manifesto não corresponde à aeronave" });
    }
  }
  if (row.thumbnailKey && !(await deps.storage.head(row.thumbnailKey))) warnings.push({ path: "thumbnail", message: "miniatura ausente no armazenamento" });

  const ok = errors.length === 0;
  const status = statusAfterValidation(ok);
  await deps.repo.updateVersion(row.id, { status, validation: { errors, warnings }, validatedAt: new Date(deps.now?.() ?? Date.now()), ...(normalized ? { manifest: normalized } : {}) });
  return summarize({ ...row, status, validation: { errors, warnings }, validatedAt: new Date(), manifest: normalized ?? row.manifest });
}

/** 5) Ativa somente versões validadas; a anterior continua disponível. */
export async function activateVersion(aircraftId: string, version: number, deps: CatalogDeps) {
  const { asset, row } = await loadVersion(aircraftId, version, deps);
  const chk = canActivate(asLike(row));
  if (!chk.ok) throw new CatalogError(409, chk.reason!);
  const head = await deps.storage.head(row.storageKey).catch(() => null);
  if (!head) throw new CatalogError(409, "arquivo do modelo indisponível no armazenamento — ativação recusada");
  const versions = await deps.repo.listVersions(asset.id);
  const changes = planActivation(versions.map(asLike), version, deps.now?.() ?? Date.now());
  await deps.repo.applyActivation(asset.id, changes, row);
  return getAircraftCatalog(aircraftId, deps);
}

/** 6) Retorna à versão anteriormente ativa. */
export async function rollbackVersion(aircraftId: string, deps: CatalogDeps) {
  requireAircraft(aircraftId);
  const asset = await deps.repo.getAsset(aircraftId);
  if (!asset) throw new CatalogError(404, "nenhum modelo importado para esta aeronave");
  const versions = await deps.repo.listVersions(asset.id);
  const target = pickRollbackTarget(versions.map(asLike));
  if (!target) throw new CatalogError(409, "não há versão anterior validada para retornar");
  return activateVersion(aircraftId, target.version, deps);
}

export interface AircraftCatalogEntry {
  aircraftId: string;
  name: string;
  /** parâmetros de voo quando é aeronave nova (custom-*) */
  customSpec?: import("@/sim/aircraft").CustomAircraftParams;
  activeVersion: number | null;
  latestVersion: number;
  updatedAt: string | null;
  active: (VersionSummary & { manifest: AircraftAssetManifest | null }) | null;
  versions: VersionSummary[];
}

export async function getAircraftCatalog(aircraftId: string, deps: CatalogDeps): Promise<AircraftCatalogEntry> {
  requireAircraft(aircraftId);
  const asset = await deps.repo.getAsset(aircraftId);
  const custom = isCustomAircraftId(aircraftId) ? (await deps.repo.listCustomSpecs()).find((c) => c.id === aircraftId) : undefined;
  const name = custom?.name ?? asset?.name ?? byId(aircraftId).name;
  if (!asset) return { aircraftId, name, activeVersion: null, latestVersion: 0, updatedAt: null, active: null, versions: [], ...(custom ? { customSpec: custom.params } : {}) };
  const versions = await deps.repo.listVersions(asset.id);
  const act = versions.find((v) => v.status === "active" && v.version === asset.activeVersion) ?? null;
  return {
    aircraftId,
    name,
    ...(custom ? { customSpec: custom.params } : {}),
    activeVersion: act ? act.version : null,
    latestVersion: asset.version,
    updatedAt: asset.updatedAt.toISOString(),
    active: act ? { ...summarize(act), manifest: act.manifest as AircraftAssetManifest } : null,
    versions: versions.map(summarize).reverse(),
  };
}

export async function listCatalog(deps: CatalogDeps): Promise<AircraftCatalogEntry[]> {
  const custom = await deps.repo.listCustomSpecs().catch(() => []);
  const ids = [...CATALOG_AIRCRAFT_IDS, ...custom.map((c) => c.id)];
  return Promise.all(ids.map((id) => getAircraftCatalog(id, deps)));
}

/**
 * Exclui a aeronave do catálogo: apaga os arquivos de todas as versões, o
 * registro e (se for aeronave nova) os parâmetros. Nas aeronaves existentes
 * remove só o modelo GLB do banco — o procedural continua no simulador.
 */
export async function deleteAircraftCatalog(aircraftId: string, deps: CatalogDeps): Promise<{ aircraftId: string; deleted: boolean; custom: boolean }> {
  requireAircraft(aircraftId);
  const asset = await deps.repo.getAsset(aircraftId);
  const custom = isCustomAircraftId(aircraftId);
  if (asset) {
    const versions = await deps.repo.listVersions(asset.id);
    const keys = new Set<string>();
    for (const v of versions) {
      keys.add(v.storageKey);
      keys.add(v.manifestKey);
      if (v.thumbnailKey) keys.add(v.thumbnailKey);
      for (const t of v.textures) keys.add(assetKey(aircraftId, v.version, `textures/${t}`));
    }
    for (const k of keys) await deps.storage.delete(k).catch(() => undefined);
    await deps.repo.deleteAsset(aircraftId);
  }
  if (custom) await deps.repo.deleteCustomSpec(aircraftId);
  return { aircraftId, deleted: Boolean(asset) || custom, custom };
}

/**
 * Exclui UMA versão do catálogo: apaga só os arquivos dela (GLB, manifesto,
 * miniatura e texturas) e a linha da versão. Outras versões e os parâmetros
 * custom-* ficam intactos.
 * Segurança: versão ATIVA com outras versões disponíveis é BLOQUEADA — ative
 * outra antes, para o hangar nunca ficar sem modelo em silêncio. Se for a
 * única versão (ativa ou não), exclui e a aeronave fica sem GLB: nas
 * existentes o procedural continua; nas custom-* ela sai do hangar até
 * salvar/ativar de novo, mas os parâmetros NÃO são apagados.
 */
export async function deleteVersionCatalog(aircraftId: string, version: number, deps: CatalogDeps): Promise<{ aircraftId: string; version: number; deleted: true; wasActive: boolean; remainingVersions: number }> {
  const { asset, row } = await loadVersion(aircraftId, version, deps);
  const versions = await deps.repo.listVersions(asset.id);
  const wasActive = asset.activeVersion === version || row.status === "active";
  if (wasActive && versions.length > 1) {
    throw new CatalogError(409, `a versão ${version} está ATIVA — ative outra versão antes de excluí-la, para a aeronave não ficar sem modelo no hangar`);
  }
  const keys = new Set<string>([row.storageKey, row.manifestKey]);
  if (row.thumbnailKey) keys.add(row.thumbnailKey);
  for (const t of row.textures) keys.add(assetKey(aircraftId, version, `textures/${t}`));
  for (const k of keys) await deps.storage.delete(k).catch(() => undefined);
  await deps.repo.deleteVersion(asset.id, version);
  return { aircraftId, version, deleted: true, wasActive, remainingVersions: versions.length - 1 };
}

/** Manifesto de uma versão específica (para "TESTAR VERSÃO"). */
export async function getVersionManifest(aircraftId: string, version: number, deps: CatalogDeps) {
  const { row } = await loadVersion(aircraftId, version, deps);
  return { summary: summarize(row), manifest: row.manifest as AircraftAssetManifest };
}

/**
 * Lê um arquivo de uma versão. O caminho é validado contra a lista branca e contra
 * os arquivos registrados NAQUELA versão (isolamento entre aeronaves/versões).
 */
async function resolveVersionFile(aircraftId: string, version: number, file: string, deps: CatalogDeps) {
  if (!isAssetFile(file)) throw new CatalogError(404, "arquivo não permitido");
  const { row } = await loadVersion(aircraftId, version, deps);
  const allowed = new Set<string>([row.storageKey, row.manifestKey, ...(row.thumbnailKey ? [row.thumbnailKey] : []), ...row.textures.map((t) => assetKey(aircraftId, version, `textures/${t}`))]);
  const key = assetKey(aircraftId, version, file);
  if (!allowed.has(key)) throw new CatalogError(404, "arquivo não pertence a esta versão");
  return { row, key };
}

const storageDown = (e: unknown): never => {
  throw new CatalogError(503, `armazenamento indisponível: ${e instanceof Error ? e.message : String(e)}`);
};

export async function readVersionFile(aircraftId: string, version: number, file: string, deps: CatalogDeps) {
  const { row, key } = await resolveVersionFile(aircraftId, version, file, deps);
  const obj = await deps.storage.get(key).catch(storageDown);
  if (!obj) throw new CatalogError(404, "arquivo ausente no armazenamento");
  const etag = file === "model.glb" ? row.checksum : obj.sha256 ?? sha256Hex(obj.data);
  return { data: obj.data, contentType: contentTypeOf(file), etag, status: row.status };
}

/**
 * Lê os bytes [start, end) de um arquivo de uma versão (mesmas regras de
 * isolamento de `readVersionFile`). Devolve também o tamanho total — base do
 * download em partes (respostas de Function na Vercel são limitadas a 4,5 MB).
 * `start` além do fim → CatalogError 416.
 */
export async function readVersionFileRange(aircraftId: string, version: number, file: string, start: number, end: number, deps: CatalogDeps) {
  const { row, key } = await resolveVersionFile(aircraftId, version, file, deps);
  const r = await readRange(deps.storage, key, start, end).catch(storageDown);
  if (!r) throw new CatalogError(404, "arquivo ausente no armazenamento");
  if (start >= r.size && !(start === 0 && r.size === 0)) throw new CatalogError(416, "intervalo fora do arquivo", { size: r.size });
  const etag = file === "model.glb" ? row.checksum : r.sha256 ?? `${row.checksum.slice(0, 16)}-${r.size}`;
  return { data: r.data, start, end: start + r.data.byteLength, size: r.size, contentType: contentTypeOf(file), etag, status: row.status };
}
