/**
 * Definição persistida da separação de elemento/mesh (Inspector).
 * Módulo PURO (sem THREE): o manifesto do catálogo é isomórfico
 * (servidor + navegador) e valida/saneia estas definições sem arrastar
 * o motor 3D. As operações sobre a cena vivem em `separation.ts`.
 */

/** Referência estável a um nó do GLB entre cargas (nome + ancestrais + ocorrência). */
export interface NodeRef {
  name: string;
  /** nomes dos ancestrais, da raiz do GLB até o pai (sem nós sintéticos `__*`) */
  ancestors: string[];
  /** índice entre os nós com mesmo nome e mesma cadeia de ancestrais (0-based) */
  occurrence: number;
}

export interface SeparationDef {
  id: string;
  /** nome do nó novo, dado pelo usuário (aparece na hierarquia) */
  name: string;
  /** mesh(es) de origem que passam a morar dentro do nó novo */
  sources: NodeRef[];
  /** onde o nó novo nasce; null = pai do primeiro mesh de origem */
  parent: NodeRef | null;
}

export const MAX_SEPARATIONS = 128;
const MAX_SOURCES = 64;
const MAX_NAME = 120;

let uid = 0;
export const nextSeparationId = () => `sep-${++uid}-${Math.random().toString(36).slice(2, 8)}`;

/** Nome livre para o nó novo: acrescenta " 2", " 3"… se já existir no modelo. */
export function uniqueSeparationName(desired: string, taken: Iterable<string>): string {
  const base = (desired || "Elemento separado").trim().slice(0, MAX_NAME) || "Elemento separado";
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const cand = `${base} ${n}`;
    if (!set.has(cand)) return cand;
  }
  return `${base} ${Date.now()}`;
}

// ---------------- saneamento tolerante (config/manifesto antigos ou editados) ----------------

function sanitizeRef(raw: unknown): NodeRef | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.name !== "string" || !o.name.trim()) return null;
  const ancestors = Array.isArray(o.ancestors)
    ? o.ancestors.filter((a): a is string => typeof a === "string" && a.length > 0).slice(0, 32)
    : [];
  const occurrence = typeof o.occurrence === "number" && Number.isFinite(o.occurrence)
    ? Math.max(0, Math.min(10000, Math.floor(o.occurrence))) : 0;
  return { name: o.name.slice(0, MAX_NAME), ancestors, occurrence };
}

/** Registros antigos (sem `separations`) e entradas inválidas viram lista vazia/parcial. */
export function sanitizeSeparations(raw: unknown): SeparationDef[] {
  if (!Array.isArray(raw)) return [];
  const out: SeparationDef[] = [];
  const ids = new Set<string>();
  for (const item of raw.slice(0, MAX_SEPARATIONS)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name.trim().slice(0, MAX_NAME) : "";
    const sources = Array.isArray(o.sources)
      ? o.sources.map(sanitizeRef).filter((s): s is NodeRef => s !== null).slice(0, MAX_SOURCES)
      : [];
    if (!name || !sources.length) continue;
    let id = typeof o.id === "string" && o.id ? o.id.slice(0, 80) : nextSeparationId();
    if (ids.has(id)) id = nextSeparationId();
    ids.add(id);
    out.push({ id, name, sources, parent: sanitizeRef(o.parent) });
  }
  return out;
}
