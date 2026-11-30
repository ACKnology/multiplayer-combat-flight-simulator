/**
 * Cliente (navegador) do catálogo persistente — PRD 03.
 * Toda falha é capturada e devolvida como diagnóstico: o hangar e o simulador
 * nunca são bloqueados (fallback procedural).
 */
import type { AircraftAssetManifest, CatalogAircraftId, ValidationIssue } from "./manifest";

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
  aircraftId: CatalogAircraftId;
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
  const m = e.active.manifest;
  return {
    aircraftId: e.aircraftId as CatalogAircraftId,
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
    catalogPromise = fetchJson<CatalogDto>(API, { cache: "no-store", timeoutMs: 8000 }).catch((e: unknown) => {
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

export async function uploadVersion(
  aircraftId: CatalogAircraftId,
  files: { model: Blob; modelName: string; manifest: AircraftAssetManifest; thumbnail?: Blob | null; textures?: { name: string; blob: Blob }[] }
): Promise<VersionSummaryDto> {
  const fd = new FormData();
  fd.set("model", files.model, files.modelName);
  fd.set("manifest", JSON.stringify(files.manifest));
  if (files.thumbnail) fd.set("thumbnail", files.thumbnail, files.thumbnail.type === "image/png" ? "thumbnail.png" : "thumbnail.webp");
  for (const t of files.textures ?? []) fd.append("textures", t.blob, t.name);
  const d = await fetchJson<{ version: VersionSummaryDto }>(`${API}/${aircraftId}/versions`, { method: "POST", body: fd, headers: adminHeaders(), timeoutMs: 300000 });
  return d.version;
}
export async function validateVersionRemote(aircraftId: string, version: number): Promise<VersionSummaryDto> {
  return (await fetchJson<{ result: VersionSummaryDto }>(`${API}/${aircraftId}/versions/${version}/validate`, { method: "POST", headers: adminHeaders(), timeoutMs: 120000 })).result;
}
export async function activateVersionRemote(aircraftId: string, version: number): Promise<CatalogEntryDto> {
  return (await fetchJson<{ result: CatalogEntryDto }>(`${API}/${aircraftId}/versions/${version}/activate`, { method: "POST", headers: adminHeaders() })).result;
}
export async function rollbackRemote(aircraftId: string): Promise<CatalogEntryDto> {
  return (await fetchJson<{ result: CatalogEntryDto }>(`${API}/${aircraftId}/rollback`, { method: "POST", headers: adminHeaders() })).result;
}
export async function getEntry(aircraftId: string): Promise<CatalogEntryDto> {
  return (await fetchJson<{ entry: CatalogEntryDto }>(`${API}/${aircraftId}`, { cache: "no-store" })).entry;
}
/** Referência a QUALQUER versão (inclusive não ativa) — "TESTAR VERSÃO". */
export async function versionRef(aircraftId: CatalogAircraftId, version: number): Promise<ImportedModelRef> {
  const d = await fetchJson<{ summary: VersionSummaryDto; manifest: AircraftAssetManifest }>(`${API}/${aircraftId}/versions/${version}`, { cache: "no-store" });
  return {
    aircraftId, version, modelUrl: fileUrl(aircraftId, version, "model.glb"),
    thumbnailUrl: d.manifest?.thumbnail ? fileUrl(aircraftId, version, d.manifest.thumbnail) : null,
    manifest: d.manifest, checksum: d.summary.checksum,
  };
}
