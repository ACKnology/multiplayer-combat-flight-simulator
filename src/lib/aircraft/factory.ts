"use client";
/**
 * AircraftFactory (PRD 03 §7) — ponto ÚNICO de criação da representação visual
 * de uma aeronave física, independente do tipo de modelo:
 *
 *   AircraftFactory
 *     ├─ ProceduralAircraft  (src/sim/models.ts — sempre disponível)
 *     └─ GLBAircraft         (catálogo persistente — importedVisual.ts)
 *
 * Devolve sempre a interface existente `AircraftVisualInstance` + `engineModel`
 * (a API `AircraftModel` que o FlightEngine já consome). Qualquer falha do GLB
 * (rede, armazenamento, decode, manifesto) → fallback procedural, erro
 * registrado e diagnóstico disponível. Nunca lança.
 */
import type { AircraftModel } from "@/sim/models";
import { byId } from "@/sim/aircraft";
import { buildProceduralVisual, type AircraftVisualInstance } from "./visual";
import { buildImportedVisual, type ImportedVisual } from "./importedVisual";
import type { ImportedModelRef } from "./catalog/client";

export interface VisualDiagnostics {
  aircraftId: string;
  requested: "procedural" | "imported";
  used: "procedural" | "imported";
  version: number | null;
  error: string | null;
  ms: number;
  at: number;
  info?: ImportedVisual["info"];
}

export interface FactoryVisual extends AircraftVisualInstance {
  /** API consumida pelo FlightEngine (procedural nativa ou adaptador do GLB) */
  engineModel: AircraftModel;
  imported: ImportedVisual | null;
  diagnostics: VisualDiagnostics;
}

export interface VisualRequest {
  specId: string;
  registration?: string;
  /** modelo importado ativo/selecionado; null/undefined = procedural */
  imported?: ImportedModelRef | null;
  maxTextureSize?: number;
  onProgress?: (p: number) => void;
}

const history: VisualDiagnostics[] = [];
/** Últimos diagnósticos de carregamento (exibidos no hangar/inspector). */
export function getVisualDiagnostics(): VisualDiagnostics[] {
  return [...history];
}
function record(d: VisualDiagnostics) {
  history.unshift(d);
  history.length = Math.min(history.length, 20);
}

/** Limite de textura: dispositivos móveis/toque ou qualidade baixa → 1024 px. */
export function defaultMaxTextureSize(quality?: "low" | "medium" | "high"): number {
  if (typeof window === "undefined") return 0;
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  if (coarse || mobileUa || quality === "low") return 1024;
  return quality === "medium" ? 2048 : 0;
}

function procedural(specId: string, reg: string | undefined, diag: VisualDiagnostics): FactoryVisual {
  const v = buildProceduralVisual(specId, reg ?? "");
  return { ...v, engineModel: v.procedural!, imported: null, diagnostics: diag };
}

export async function createAircraftVisual(req: VisualRequest): Promise<FactoryVisual> {
  const t0 = performance.now();
  const spec = byId(req.specId);
  const base = { aircraftId: spec.id, at: Date.now() };
  if (!req.imported) {
    const d: VisualDiagnostics = { ...base, requested: "procedural", used: "procedural", version: null, error: null, ms: 0 };
    return procedural(spec.id, req.registration, d);
  }
  const ref = req.imported;
  try {
    if (ref.aircraftId !== spec.id || ref.manifest?.id !== spec.id) throw new Error(`modelo pertence a "${ref.manifest?.id ?? ref.aircraftId}", não a "${spec.id}"`);
    const iv = await buildImportedVisual({ spec, modelUrl: ref.modelUrl, manifest: ref.manifest, maxTextureSize: req.maxTextureSize ?? defaultMaxTextureSize(), onProgress: req.onProgress });
    const d: VisualDiagnostics = { ...base, requested: "imported", used: "imported", version: ref.version, error: null, ms: Math.round(performance.now() - t0), info: iv.info };
    record(d);
    return {
      group: iv.model.group,
      origin: "glb",
      config: null,
      spec,
      controller: null,
      procedural: null,
      update: (dt, s) => iv.update(dt, s),
      dispose: () => iv.dispose(),
      engineModel: iv.model,
      imported: iv,
      diagnostics: d,
    };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(`[aircraft] modelo importado ${spec.id} v${ref.version} falhou: ${error}. Usando o modelo procedural.`);
    const d: VisualDiagnostics = { ...base, requested: "imported", used: "procedural", version: ref.version, error, ms: Math.round(performance.now() - t0) };
    record(d);
    return procedural(spec.id, req.registration, d);
  }
}
