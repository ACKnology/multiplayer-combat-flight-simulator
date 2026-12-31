/**
 * Cliente (navegador) do catálogo persistente — PRD 03.
 * Toda falha é capturada e devolvida como diagnóstico: o hangar e o simulador
 * nunca são bloqueados (fallback procedural).
 */
import type { AircraftAssetManifest, ValidationIssue } from "./manifest";
import type { CustomAircraftParams } from "@/sim/aircraft";
import { CHUNKED_UPLOAD_THRESHOLD, runPool, TransferError, withRetry } from "./transfer";
import { invalidateGlbCache, rememberActiveVersion, rememberCatalogChecksum } from "./glbCache";

export interface VersionSummaryDto {
  version: number;
  status: "draft" | "validated" | "active" | "invalid";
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
export interface CatalogEntryDto {
  aircraftId: string;
  name: string;
  customSpec?: CustomAircraftParams;
  activeVersion: number | null;
  latestVersion: number;
  updatedAt: string | null;
  active: (VersionSummaryDto & { manifest: AircraftAssetManifest | null }) | null;
  versions: VersionSummaryDto[];
}
export interface CatalogDto {
  ok: boolean;
  storage?: { driver: string; persistent: boolean; healthy: boolean };
  aircraft: CatalogEntryDto[];
  error?: string;
}

/** Referência a um modelo importado pronta para o factory (sem caminhos do cliente). */
export interface ImportedModelRef {
  aircraftId: string;
  version: number;
  modelUrl: string;
  thumbnailUrl: string | null;
  manifest: AircraftAssetManifest;
  checksum: string;
}

const API = "/api/aircraft-assets";

export const fileUrl = (aircraftId: string, version: number, file: string) => `${API}/${aircraftId}/versions/${version}/files/${file}`;

export function refFromEntry(e: CatalogEntryDto | null | undefined): ImportedModelRef | null {
  if (!e?.active?.manifest || e.activeVersion === null) return null;
  const v = e.activeVersion;
  // metadados leves p/ a chave do cache persistente do GLB (glbCache.ts)
  rememberActiveVersion(e.aircraftId, v);
  rememberCatalogChecksum(e.aircraftId, v, "model.glb", e.active.checksum);
  const m = e.active.manifest;
  return {
    aircraftId: e.aircraftId,
    version: v,
    modelUrl: fileUrl(e.aircraftId, v, "model.glb"),
    thumbnailUrl: m.thumbnail ? fileUrl(e.aircraftId, v, m.thumbnail) : null,
    manifest: m,
    checksum: e.active.checksum,
  };
}

async function fetchJson<T>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), init.timeoutMs ?? 15000);
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal });
    const d = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
  } finally {
    clearTimeout(t);
  }
}

let catalogPromise: Promise<CatalogDto> | null = null;

/** Catálogo (memoizado por sessão de página; `force` relê). Nunca lança. */
export function loadCatalog(force = false): Promise<CatalogDto> {
  if (!catalogPromise || force) {
    catalogPromise = fetchJson<CatalogDto>(API, { cache: "no-store", timeoutMs: 8000 })
      .then((c) => {
        for (const a of c.aircraft ?? []) {
          rememberActiveVersion(a.aircraftId, a.activeVersion);
          if (a.activeVersion !== null) rememberCatalogChecksum(a.aircraftId, a.activeVersion, "model.glb", a.active?.checksum);
        }
        return c;
      })
      .catch((e: unknown) => {
        const error = e instanceof Error ? (e.name === "AbortError" ? "tempo esgotado" : e.message) : String(e);
        console.warn(`[catalog] indisponível: ${error} — usando modelos procedurais`);
        catalogPromise = null;
        return { ok: false, aircraft: [], error };
      });
  }
  return catalogPromise;
}

// ------------------------------------------------------------------ escolha Procedural / Importado
const PREF_KEY = "sbvs-visual-source";
export type VisualSource = "procedural" | "imported";

export function getVisualPrefs(): Record<string, VisualSource> {
  try {
    const v = JSON.parse(localStorage.getItem(PREF_KEY) ?? "{}");
    return v && typeof v === "object" ? (v as Record<string, VisualSource>) : {};
  } catch {
    return {};
  }
}
/** Escolha do usuário; sem escolha explícita, o importado ativo é usado quando existe. */
export function visualSourceFor(aircraftId: string, hasImported: boolean): VisualSource {
  const p = getVisualPrefs()[aircraftId];
  if (!hasImported) return "procedural";
  return p === "procedural" ? "procedural" : "imported";
}
/** Modo só-GLB do tráfego (NPC + ADS-B), Opções → "Tráfego só com GLB".
 *  Desligado (padrão): procedural aparece enquanto o GLB carrega e troca
 *  quando chega. Ligado: procedural é placeholder invisível — só GLB
 *  aparece (usar quando o catálogo estiver completo). Não remove o
 *  procedural: ele continua sendo o fallback de carga/falha. */
export function trafficGlbOnly(): boolean {
  try {
    const o = JSON.parse(localStorage.getItem("sbvs-options") ?? "{}");
    return o?.trafficGlbOnly === true;
  } catch { return false; }
}
export function setVisualSource(aircraftId: string, src: VisualSource) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({ ...getVisualPrefs(), [aircraftId]: src }));
  } catch {
    /* armazenamento indisponível: escolha vale só nesta sessão */
  }
}

// ------------------------------------------------------------------ escrita (admin)
const TOKEN_KEY = "sbvs-aircraft-admin-token";
export function getAdminToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}
export function setAdminToken(t: string) {
  try {
    if (t) sessionStorage.setItem(TOKEN_KEY, t);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignora */
  }
}
const adminHeaders = (): Record<string, string> => {
  const t = getAdminToken();
  return t ? { "x-aircraft-admin-token": t } : {};
};

export interface UploadFiles {
  model: Blob;
  modelName: string;
  manifest: AircraftAssetManifest;
  thumbnail?: Blob | null;
  textures?: { name: string; blob: Blob }[];
}
export interface UploadProgress {
  /** bytes já confirmados pelo servidor */
  sent: number;
  total: number;
  /** partes concluídas / total (upload em partes) */
  chunksDone: number;
  chunksTotal: number;
  phase: "hash" | "upload" | "complete";
}

/**
 * Cria uma nova versão em rascunho. Acima de ~3,5 MB usa o upload em partes
 * (corpos de requisição na Vercel são limitados a 4,5 MB); abaixo, o multipart único.
 */
/**
 * Salvar uma versão nova invalida qualquer byte guardado DAQUELA versão
 * (número reaproveitado após exclusão nunca serve GLB/textura velhos) e
 * registra o checksum p/ a chave do cache. A versão ativa anterior continua
 * em cache até a nova ser ativada.
 */
async function afterSaveVersion(aircraftId: string, v: VersionSummaryDto): Promise<VersionSummaryDto> {
  rememberCatalogChecksum(aircraftId, v.version, "model.glb", v.checksum);
  await invalidateGlbCache(aircraftId, { version: v.version });
  return v;
}

export async function uploadVersion(aircraftId: string, files: UploadFiles, opts: { onProgress?: (p: UploadProgress) => void; forceChunked?: boolean } = {}): Promise<VersionSummaryDto> {
  const manifestText = JSON.stringify(files.manifest);
  const total = files.model.size + (files.thumbnail?.size ?? 0) + (files.textures ?? []).reduce((a, t) => a + t.blob.size, 0) + manifestText.length;
  if (opts.forceChunked || total > CHUNKED_UPLOAD_THRESHOLD) return uploadVersionChunked(aircraftId, files, manifestText, opts.onProgress);
  const fd = new FormData();
  fd.set("model", files.model, files.modelName);
  fd.set("manifest", manifestText);
  if (files.thumbnail) fd.set("thumbnail", files.thumbnail, files.thumbnail.type === "image/png" ? "thumbnail.png" : "thumbnail.webp");
  for (const t of files.textures ?? []) fd.append("textures", t.blob, t.name);
  const d = await fetchJson<{ version: VersionSummaryDto }>(`${API}/${aircraftId}/versions`, { method: "POST", body: fd, headers: adminHeaders(), timeoutMs: 300000 });
  opts.onProgress?.({ sent: total, total, chunksDone: 1, chunksTotal: 1, phase: "complete" });
  return afterSaveVersion(aircraftId, d.version);
}

async function sha256Blob(b: Blob): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", await b.arrayBuffer());
  return Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Lança TransferError com a mensagem do servidor (status decide se `withRetry` repete). */
async function sendJson<T>(url: string, init: RequestInit, timeoutMs: number): Promise<T> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal }).catch((e: unknown) => {
      throw new TransferError(0, e instanceof Error ? (e.name === "AbortError" ? "tempo esgotado" : e.message) : String(e));
    });
    const d = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new TransferError(r.status, d.error || `HTTP ${r.status}`);
    return d;
  } finally {
    clearTimeout(t);
  }
}

/** Upload em partes: init → PUT de cada parte (concorrência 2, até 3 tentativas) → complete. */
export async function uploadVersionChunked(aircraftId: string, files: UploadFiles, manifestText: string, onProgress?: (p: UploadProgress) => void): Promise<VersionSummaryDto> {
  const blobs: { kind: "model" | "thumbnail" | "texture"; name: string; blob: Blob }[] = [{ kind: "model", name: files.modelName, blob: files.model }];
  if (files.thumbnail) blobs.push({ kind: "thumbnail", name: files.thumbnail.type === "image/png" ? "thumbnail.png" : "thumbnail.webp", blob: files.thumbnail });
  for (const t of files.textures ?? []) blobs.push({ kind: "texture", name: t.name, blob: t.blob });
  const total = blobs.reduce((a, b) => a + b.blob.size, 0);
  onProgress?.({ sent: 0, total, chunksDone: 0, chunksTotal: 0, phase: "hash" });
  const specs: { kind: string; name: string; size: number; sha256: string }[] = [];
  for (const b of blobs) specs.push({ kind: b.kind, name: b.name, size: b.blob.size, sha256: await sha256Blob(b.blob) });

  const json = { ...adminHeaders(), "content-type": "application/json" };
  const init = await withRetry(() =>
    sendJson<{ uploadId: string; chunkSize: number; files: { index: number; size: number; chunks: number }[] }>(`${API}/${aircraftId}/uploads`, { method: "POST", headers: json, body: JSON.stringify({ files: specs }) }, 30000)
  );
  const cs = init.chunkSize;
  const jobs = init.files.flatMap((f) => Array.from({ length: f.chunks }, (_, n) => ({ index: f.index, n, start: n * cs, end: Math.min(f.size, (n + 1) * cs) })));
  let sent = 0;
  let done = 0;
  onProgress?.({ sent, total, chunksDone: 0, chunksTotal: jobs.length, phase: "upload" });
  await runPool(jobs, 2, async (j) => {
    const part = blobs[j.index].blob.slice(j.start, j.end);
    await withRetry(() =>
      sendJson(`${API}/${aircraftId}/uploads/${init.uploadId}/files/${j.index}/chunks/${j.n}`, { method: "PUT", headers: { ...adminHeaders(), "content-type": "application/octet-stream" }, body: part }, 120000)
    );
    sent += j.end - j.start;
    done++;
    onProgress?.({ sent, total, chunksDone: done, chunksTotal: jobs.length, phase: "upload" });
  });
  onProgress?.({ sent, total, chunksDone: done, chunksTotal: jobs.length, phase: "complete" });
  // complete não é repetido em 5xx: pode já ter criado a versão (evita duplicar)
  const d = await sendJson<{ version: VersionSummaryDto }>(`${API}/${aircraftId}/uploads/${init.uploadId}/complete`, { method: "POST", headers: json, body: JSON.stringify({ manifest: manifestText }) }, 300000);
  return afterSaveVersion(aircraftId, d.version);
}
export async function validateVersionRemote(aircraftId: string, version: number): Promise<VersionSummaryDto> {
  return (await fetchJson<{ result: VersionSummaryDto }>(`${API}/${aircraftId}/versions/${version}/validate`, { method: "POST", headers: adminHeaders(), timeoutMs: 120000 })).result;
}
/** Ativar/rollback: a ativa muda → cache das outras versões da aeronave sai. */
async function afterActivate(entry: CatalogEntryDto): Promise<CatalogEntryDto> {
  rememberActiveVersion(entry.aircraftId, entry.activeVersion);
  if (entry.activeVersion !== null) {
    rememberCatalogChecksum(entry.aircraftId, entry.activeVersion, "model.glb", entry.active?.checksum);
    await invalidateGlbCache(entry.aircraftId, { keepVersion: entry.activeVersion });
  } else {
    await invalidateGlbCache(entry.aircraftId);
  }
  return entry;
}
export async function activateVersionRemote(aircraftId: string, version: number): Promise<CatalogEntryDto> {
  return afterActivate((await fetchJson<{ result: CatalogEntryDto }>(`${API}/${aircraftId}/versions/${version}/activate`, { method: "POST", headers: adminHeaders() })).result);
}
export async function rollbackRemote(aircraftId: string): Promise<CatalogEntryDto> {
  return afterActivate((await fetchJson<{ result: CatalogEntryDto }>(`${API}/${aircraftId}/rollback`, { method: "POST", headers: adminHeaders() })).result);
}
export async function getEntry(aircraftId: string): Promise<CatalogEntryDto> {
  return (await fetchJson<{ entry: CatalogEntryDto }>(`${API}/${aircraftId}`, { cache: "no-store" })).entry;
}
/** Referência a QUALQUER versão (inclusive não ativa) — "TESTAR VERSÃO". */
export async function versionRef(aircraftId: string, version: number): Promise<ImportedModelRef> {
  const d = await fetchJson<{ summary: VersionSummaryDto; manifest: AircraftAssetManifest }>(`${API}/${aircraftId}/versions/${version}`, { cache: "no-store" });
  rememberCatalogChecksum(aircraftId, version, "model.glb", d.summary.checksum);
  return {
    aircraftId, version, modelUrl: fileUrl(aircraftId, version, "model.glb"),
    thumbnailUrl: d.manifest?.thumbnail ? fileUrl(aircraftId, version, d.manifest.thumbnail) : null,
    manifest: d.manifest, checksum: d.summary.checksum,
  };
}

/** Exclui UMA versão do catálogo (admin). Ativa com outras disponíveis: bloqueada no servidor. */
export async function deleteVersionRemote(aircraftId: string, version: number): Promise<{ aircraftId: string; version: number; deleted: true; wasActive: boolean; remainingVersions: number }> {
  const r = (await fetchJson<{ result: { aircraftId: string; version: number; deleted: true; wasActive: boolean; remainingVersions: number } }>(`${API}/${aircraftId}/versions/${version}`, { method: "DELETE", headers: adminHeaders(), timeoutMs: 120000 })).result;
  await invalidateGlbCache(aircraftId, { version });
  return r;
}

/** Exclui a aeronave do catálogo/banco (admin). Nas existentes remove só o GLB. */
export async function deleteAircraftRemote(aircraftId: string): Promise<{ aircraftId: string; deleted: boolean; custom: boolean }> {
  const r = (await fetchJson<{ result: { aircraftId: string; deleted: boolean; custom: boolean } }>(`${API}/${aircraftId}`, { method: "DELETE", headers: adminHeaders(), timeoutMs: 120000 })).result;
  await invalidateGlbCache(aircraftId);
  return r;
}

// ------------------------------------------------------------------ histórico do Inspector (banco)
export interface InspectorHistoryEntryDto {
  id: number | null;
  aircraftId: string;
  modelKey: string;
  kind: string;
  description: string;
  snapshot: Record<string, unknown>;
  createdAt: string;
  source: "db" | "local";
}

/** Lê o log de alterações do modelo no banco (mais recentes primeiro). */
export async function listInspectorHistory(aircraftId: string, modelKey: string, limit = 200): Promise<InspectorHistoryEntryDto[]> {
  const q = new URLSearchParams({ modelKey, limit: String(limit) });
  const d = await fetchJson<{ entries: InspectorHistoryEntryDto[] }>(
    `${API}/${encodeURIComponent(aircraftId)}/history?${q}`, { cache: "no-store", timeoutMs: 15000 });
  return d.entries ?? [];
}

/** Grava uma alteração no log do banco (admin). Lança em falha — o chamador guarda fallback local. */
export async function appendInspectorHistory(
  aircraftId: string,
  entry: { modelKey: string; kind: string; description: string; snapshot: Record<string, unknown> },
): Promise<InspectorHistoryEntryDto> {
  const d = await fetchJson<{ entry: InspectorHistoryEntryDto }>(
    `${API}/${encodeURIComponent(aircraftId)}/history`,
    { method: "POST", headers: { "content-type": "application/json", ...adminHeaders() }, body: JSON.stringify(entry), timeoutMs: 20000 });
  return d.entry;
}
