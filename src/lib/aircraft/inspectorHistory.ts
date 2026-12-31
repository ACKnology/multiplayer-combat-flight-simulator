/**
 * Histórico completo de alterações do Inspector (GLB), por modelo.
 *
 * Fonte principal: banco de dados (tabela inspector_history, via
 * /api/aircraft-assets/[id]/history) — persiste entre dias, navegadores e
 * máquinas. Fallback local (localStorage) quando o banco/token admin não
 * está disponível, para nenhuma alteração se perder; entradas locais são
 * marcadas como "local" na interface.
 *
 * Cada entrada guarda um SNAPSHOT completo da configuração do Inspector
 * (articulações/poses, separações/cortes/renomeações, luzes, exaustões,
 * câmera do cockpit, materiais, escala, orientação, parâmetros) + data/hora
 * + descrição. Restaurar um ponto NUNCA apaga o histórico: cria uma nova
 * entrada "Restaurado …" com o snapshot daquele ponto.
 */

export interface InspectorHistoryEntry {
  /** id no banco (null = entrada só local) */
  id: number | null;
  aircraftId: string;
  /** chave do modelo (id da sessão do laboratório; imported:<nome> p/ arquivo local) */
  modelKey: string;
  kind: string;
  description: string;
  snapshot: Record<string, unknown>;
  createdAt: string; // ISO
  source: "db" | "local";
}

const LOCAL_KEY = (modelKey: string) => `sbvs-inspector-history:${modelKey}`;
const LOCAL_MAX = 200;
const mem = new Map<string, string>();

function localGet(k: string): string | null {
  try { return localStorage.getItem(k); } catch { return mem.get(k) ?? null; }
}
function localSet(k: string, v: string) {
  try { localStorage.setItem(k, v); } catch { mem.set(k, v); }
}

export function loadLocalHistory(modelKey: string): InspectorHistoryEntry[] {
  try {
    const raw = localGet(LOCAL_KEY(modelKey));
    const arr = raw ? (JSON.parse(raw) as InspectorHistoryEntry[]) : [];
    return Array.isArray(arr) ? arr.filter((e) => e && typeof e.description === "string" && e.snapshot) : [];
  } catch {
    return [];
  }
}

export function appendLocalHistory(entry: InspectorHistoryEntry): InspectorHistoryEntry[] {
  const list = [entry, ...loadLocalHistory(entry.modelKey)].slice(0, LOCAL_MAX);
  localSet(LOCAL_KEY(entry.modelKey), JSON.stringify(list));
  return list;
}

/** Igualdade de snapshot ignorando campos voláteis (updatedAt dentro do lab). */
export function snapshotKey(snapshot: Record<string, unknown>): string {
  const clone = JSON.parse(JSON.stringify(snapshot ?? {})) as Record<string, unknown>;
  const lab = clone.lab as Record<string, unknown> | undefined;
  if (lab) delete lab.updatedAt;
  return JSON.stringify(clone);
}

const SECTION_LABELS: [string, string][] = [
  ["lab", "articulações/poses"],
  ["lights", "luzes"],
  ["exhausts", "exaustões"],
  ["cockpit", "câmera do cockpit"],
  ["materials", "materiais"],
  ["scale", "escala"],
  ["orientation", "orientação"],
  ["customSpec", "parâmetros da aeronave"],
];

/**
 * Descrição automática da alteração comparando dois snapshots: separa o que
 * mudou dentro do lab (separações/cortes/renomeações × poses) das demais
 * seções (câmera, luzes…). Retorna null se nada mudou.
 */
export function describeSnapshotDiff(
  prev: Record<string, unknown> | null,
  next: Record<string, unknown>,
): string | null {
  if (!prev) return "Estado inicial do modelo";
  if (snapshotKey(prev) === snapshotKey(next)) return null;
  const parts: string[] = [];
  const prevLab = (prev.lab ?? {}) as Record<string, unknown>;
  const nextLab = (next.lab ?? {}) as Record<string, unknown>;
  const sepChanged = JSON.stringify(prevLab.separations ?? []) !== JSON.stringify(nextLab.separations ?? []);
  const artChanged = JSON.stringify(prevLab.articulations ?? []) !== JSON.stringify(nextLab.articulations ?? []);
  // ordem/agrupamento em árvore (handlezinho): ids na ordem + pai de cada um
  const treeKey = (list: unknown) => Array.isArray(list)
    ? list.map((x) => `${(x as { id?: string }).id ?? "?"}<${(x as { parentId?: string | null }).parentId ?? ""}`).join("|")
    : "";
  const treeChanged = (key: string, prevList: unknown, nextList: unknown) =>
    treeKey(prevList) !== treeKey(nextList) ? key : null;
  const treeParts = [
    treeChanged("articulações", prevLab.articulations, nextLab.articulations),
    treeChanged("luzes", prev.lights, next.lights),
    treeChanged("exaustões", prev.exhausts, next.exhausts),
  ].filter(Boolean) as string[];
  if (treeParts.length) parts.push(`Ordem/agrupamento em árvore: ${treeParts.join(", ")}`);
  if (sepChanged) {
    const before = new Set(((prevLab.separations ?? []) as { name?: string }[]).map((d) => d.name));
    const after = ((nextLab.separations ?? []) as { name?: string }[]).map((d) => d.name).filter(Boolean) as string[];
    const added = after.filter((n) => !before.has(n));
    parts.push(added.length ? `Separação/corte/renomeação: ${added.join(", ")}` : "Separações/cortes/renomeações alterados");
  }
  if (artChanged && !treeParts.includes("articulações")) parts.push("Poses/articulações ajustadas");
  else if (artChanged && treeParts.includes("articulações")) {
    // agrupar também redistribui canal/faixas: registra o efeito no curso
    const stripTree = (list: unknown) => JSON.stringify((Array.isArray(list) ? list : []).map((x) => {
      const { parentId: _p, ...rest } = x as Record<string, unknown>;
      return rest;
    }).sort((a, b) => String(a.id).localeCompare(String(b.id))));
    if (stripTree(prevLab.articulations) !== stripTree(nextLab.articulations)) {
      parts.push("curso 0–100% redistribuído pela árvore");
    }
  }
  if (!sepChanged && !artChanged && JSON.stringify(prevLab) !== JSON.stringify(nextLab)) parts.push("Laboratório ajustado");
  for (const [key, label] of SECTION_LABELS) {
    if (key === "lab") continue;
    if (JSON.stringify(prev[key] ?? null) !== JSON.stringify(next[key] ?? null)) {
      // luzes/exaustões só reordenadas/agrupadas já foram descritas acima
      const onlyTree = (key === "lights" && treeParts.includes("luzes"))
        || (key === "exhausts" && treeParts.includes("exaustões"));
      if (!onlyTree) parts.push(`${label[0].toUpperCase()}${label.slice(1)} ajustado(a)`);
    }
  }
  return parts.length ? parts.join(" · ") : "Configuração alterada";
}

export interface HistoryDayGroup {
  /** chave yyyy-mm-dd no fuso local */
  day: string;
  label: string;
  entries: InspectorHistoryEntry[];
}

/** Agrupa por dia (mais recente primeiro), preservando a ordem das entradas. */
export function groupHistoryByDay(entries: InspectorHistoryEntry[]): HistoryDayGroup[] {
  const groups: HistoryDayGroup[] = [];
  const byDay = new Map<string, HistoryDayGroup>();
  for (const e of entries) {
    const d = new Date(e.createdAt);
    const day = Number.isNaN(d.getTime())
      ? "sem-data"
      : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    let g = byDay.get(day);
    if (!g) {
      g = {
        day,
        label: day === "sem-data" ? "Sem data" : d.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long", year: "numeric" }),
        entries: [],
      };
      byDay.set(day, g);
      groups.push(g);
    }
    g.entries.push(e);
  }
  return groups;
}
