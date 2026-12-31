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

/** Corte geométrico de UM mesh por um plano (malha de verdade, não só nó). */
export interface MeshCutDef {
  /** normal do plano no espaço LOCAL da geometria do mesh de origem */
  normal: [number, number, number];
  /** constante do plano: normal·p + constant = 0 (espaço local) */
  constant: number;
  /** nome do nó da segunda parte (a primeira usa `name`) */
  nameB: string;
}

export interface SeparationDef {
  id: string;
  /** nome do nó novo / parte A, dado pelo usuário (aparece na hierarquia) */
  name: string;
  /** mesh(es) de origem que passam a morar dentro do nó novo */
  sources: NodeRef[];
  /** onde o nó novo nasce; null = pai do primeiro mesh de origem */
  parent: NodeRef | null;
  /** presente = cortar a malha do único mesh de origem em duas partes nomeadas */
  cut?: MeshCutDef;
  /**
   * Nome do OUTRO objeto, o que FICA (restante/objeto isolado), quando o
   * usuário nomeia as duas partes ao separar. Ausente = mantém o nome do GLB.
   */
  restName?: string;
  /** nó restante que recebe `restName` (referência com o nome ORIGINAL do GLB) */
  restTarget?: NodeRef | null;
  /**
   * true = só renomear o nó de `sources[0]` para `name` (renomear qualquer
   * nó selecionado na janela de edição), sem separar/cortar nada. A
   * referência guarda o nome original, então recarregar reaplica o nome novo.
   */
  renameOnly?: boolean;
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

function sanitizeCut(raw: unknown): MeshCutDef | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const n = Array.isArray(o.normal) ? o.normal : [];
  const normal = [0, 1, 2].map((i) => (typeof n[i] === "number" && Number.isFinite(n[i]) ? n[i] : 0)) as [number, number, number];
  const len = Math.hypot(normal[0], normal[1], normal[2]);
  if (len < 1e-9 || typeof o.constant !== "number" || !Number.isFinite(o.constant)) return undefined;
  const nameB = typeof o.nameB === "string" ? o.nameB.trim().slice(0, MAX_NAME) : "";
  if (!nameB) return undefined;
  return { normal: [normal[0] / len, normal[1] / len, normal[2] / len], constant: o.constant / len, nameB };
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
    const restName = typeof o.restName === "string" ? o.restName.trim().slice(0, MAX_NAME) : "";
    out.push({
      id, name, sources, parent: sanitizeRef(o.parent), cut: sanitizeCut(o.cut),
      ...(restName ? { restName, restTarget: sanitizeRef(o.restTarget) } : {}),
      ...(o.renameOnly === true ? { renameOnly: true } : {}),
    });
  }
  return out;
}
