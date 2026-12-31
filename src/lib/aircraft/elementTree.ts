/**
 * Árvore de elementos do Inspector/Laboratório (ordem + agrupamento).
 *
 * Cada lista editável separada por tipo (articulações, luzes, exaustões)
 * guarda a ORDEM na própria ordem do array e o AGRUPAMENTO em `parentId`
 * (id do elemento-pai na mesma lista; ausente/null = raiz). Arrastar pelo
 * handlezinho para cima/baixo reordena entre irmãos; soltar SOBRE outro
 * elemento agrupa em forma de árvore (vira filho dele, com a subárvore
 * junto). Sem formato paralelo: array + parentId viajam na sessão, no
 * manifesto do catálogo, na config exportada e no snapshot do histórico.
 *
 * Módulo puro (sem React/Three): a UI só chama estas funções.
 */

export interface TreeItem {
  id: string;
  /** id do elemento-pai na mesma lista; ausente/null = raiz da árvore */
  parentId?: string | null;
}

export type DropZone = "before" | "inside" | "after";

export interface FlatTreeItem<T extends TreeItem> {
  item: T;
  /** posição no array original (p/ atualizações por índice) */
  index: number;
  depth: number;
  hasChildren: boolean;
  /** posição (0-based) entre os irmãos e total de irmãos */
  siblingIndex: number;
  siblingCount: number;
}

/**
 * Saneia parentId: pai inexistente, o próprio elemento ou ciclo viram raiz.
 * Devolve cópias só dos itens alterados (identidade preservada nos demais).
 */
export function sanitizeTree<T extends TreeItem>(items: T[]): T[] {
  const ids = new Set(items.map((x) => x.id));
  const parentOf = new Map<string, string | null>();
  for (const x of items) {
    const p = typeof x.parentId === "string" && x.parentId !== x.id && ids.has(x.parentId)
      ? x.parentId : null;
    parentOf.set(x.id, p);
  }
  // quebra ciclos: quem participa de um ciclo vira raiz
  for (const x of items) {
    const seen = new Set<string>([x.id]);
    let cur = parentOf.get(x.id) ?? null;
    while (cur) {
      if (seen.has(cur)) { parentOf.set(x.id, null); break; }
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
  }
  return items.map((x) => {
    const p = parentOf.get(x.id) ?? null;
    return (x.parentId ?? null) === p ? x : { ...x, parentId: p };
  });
}

function childrenMap<T extends TreeItem>(items: T[]): Map<string | null, T[]> {
  const map = new Map<string | null, T[]>();
  for (const x of items) {
    const p = x.parentId ?? null;
    const arr = map.get(p) ?? [];
    arr.push(x);
    map.set(p, arr);
  }
  return map;
}

/** Lista achatada em ordem de árvore (pai, depois filhos, recursivo). */
export function flattenTree<T extends TreeItem>(items: T[]): FlatTreeItem<T>[] {
  const clean = sanitizeTree(items);
  const indexOf = new Map(clean.map((x, i) => [x.id, i]));
  const kids = childrenMap(clean);
  const out: FlatTreeItem<T>[] = [];
  const walk = (parent: string | null, depth: number) => {
    const siblings = kids.get(parent) ?? [];
    siblings.forEach((item, siblingIndex) => {
      const children = kids.get(item.id) ?? [];
      out.push({
        item, index: indexOf.get(item.id) ?? 0, depth,
        hasChildren: children.length > 0,
        siblingIndex, siblingCount: siblings.length,
      });
      walk(item.id, depth + 1);
    });
  };
  walk(null, 0);
  return out;
}

/** Array normalizado: ordem de árvore (DFS), parentId saneado. */
export function normalizeTreeOrder<T extends TreeItem>(items: T[]): T[] {
  return flattenTree(items).map((f) => f.item);
}

/** Ids da subárvore (o próprio + descendentes), em ordem de árvore. */
export function subtreeIds<T extends TreeItem>(items: T[], id: string): string[] {
  const kids = childrenMap(sanitizeTree(items));
  const out: string[] = [];
  const walk = (cur: string) => {
    out.push(cur);
    for (const c of kids.get(cur) ?? []) walk(c.id);
  };
  if (items.some((x) => x.id === id)) walk(id);
  return out;
}

/** Raiz da árvore a que o elemento pertence (ele mesmo se for raiz). */
export function treeRootId<T extends TreeItem>(items: T[], id: string): string {
  const byId = new Map(sanitizeTree(items).map((x) => [x.id, x]));
  let cur = byId.get(id);
  const seen = new Set<string>();
  while (cur?.parentId && byId.has(cur.parentId) && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = byId.get(cur.parentId);
  }
  return cur?.id ?? id;
}

/**
 * Move um elemento (com a subárvore inteira) para antes/depois de outro
 * (vira irmão dele) ou para DENTRO de outro (agrupa: vira filho dele).
 * Soltar sobre si mesmo ou sobre um descendente não muda nada.
 */
export function moveTreeItem<T extends TreeItem>(
  items: T[], dragId: string, targetId: string, zone: DropZone,
): T[] {
  const flat = normalizeTreeOrder(items);
  if (dragId === targetId) return flat;
  const drag = flat.find((x) => x.id === dragId);
  const target = flat.find((x) => x.id === targetId);
  if (!drag || !target) return flat;
  const blockIds = new Set(subtreeIds(flat, dragId));
  if (blockIds.has(targetId)) return flat; // não agrupar dentro do próprio filho
  const block = flat.filter((x) => blockIds.has(x.id));
  const rest = flat.filter((x) => !blockIds.has(x.id));
  const newParent = zone === "inside" ? targetId : (target.parentId ?? null);
  const moved = block.map((x) => (x.id === dragId ? { ...x, parentId: newParent } : x));
  const targetIdx = rest.findIndex((x) => x.id === targetId);
  const targetBlockEnd = targetIdx + subtreeIds(rest, targetId).length;
  const at = zone === "before" ? targetIdx : targetBlockEnd;
  return normalizeTreeOrder([...rest.slice(0, at), ...moved, ...rest.slice(at)]);
}

/** Reordena entre irmãos (teclado/setas): troca o bloco com o irmão vizinho. */
export function moveTreeItemBy<T extends TreeItem>(items: T[], id: string, dir: -1 | 1): T[] {
  const flat = flattenTree(items);
  const me = flat.find((f) => f.item.id === id);
  if (!me) return normalizeTreeOrder(items);
  const siblings = flat.filter((f) => (f.item.parentId ?? null) === (me.item.parentId ?? null) && f.depth === me.depth);
  const pos = siblings.findIndex((f) => f.item.id === id);
  const other = siblings[pos + dir];
  if (!other) return normalizeTreeOrder(items);
  return moveTreeItem(items, id, other.item.id, dir < 0 ? "before" : "after");
}

/**
 * Tira o elemento do grupo: vira irmão do pai (logo depois da subárvore
 * dele), levando a própria subárvore junto. Raiz não muda.
 */
export function ungroupTreeItem<T extends TreeItem>(items: T[], id: string): T[] {
  const flat = normalizeTreeOrder(items);
  const me = flat.find((x) => x.id === id);
  if (!me?.parentId) return flat;
  return moveTreeItem(flat, id, me.parentId, "after");
}

/**
 * Remove um elemento promovendo os filhos ao pai dele (nada some junto).
 */
export function removeTreeItem<T extends TreeItem>(items: T[], id: string): T[] {
  const flat = normalizeTreeOrder(items);
  const me = flat.find((x) => x.id === id);
  if (!me) return flat;
  return normalizeTreeOrder(
    flat.filter((x) => x.id !== id)
      .map((x) => (x.parentId === id ? { ...x, parentId: me.parentId ?? null } : x)),
  );
}

/**
 * Distribui o curso inteiro (0–100%) entre os elementos da árvore, em
 * ordem: cada um atua na sua fatia sequencial (ex.: 4 elementos →
 * 0–25%, 25–50%, 50–75%, 75–100%). É a base do keyframe do movimento
 * agrupado: 100% do curso é a soma dos elementos da árvore.
 */
export function distributeCourseRanges(ids: string[]): Map<string, { rangeStart: number; rangeEnd: number }> {
  const out = new Map<string, { rangeStart: number; rangeEnd: number }>();
  const n = ids.length;
  ids.forEach((id, i) => {
    out.set(id, {
      rangeStart: n <= 1 ? 0 : i / n,
      rangeEnd: n <= 1 ? 1 : (i + 1) / n,
    });
  });
  return out;
}

/**
 * Ids únicos na lista (config antiga pode repetir "luz0" depois de apagar e
 * adicionar): duplicados ganham sufixo -2, -3…; parentId continua apontando
 * para a primeira ocorrência. Sem duplicados, devolve a lista como está.
 */
export function ensureUniqueTreeIds<T extends TreeItem>(items: T[]): T[] {
  const seen = new Set<string>();
  let changed = false;
  const out = items.map((x) => {
    if (!seen.has(x.id)) { seen.add(x.id); return x; }
    changed = true;
    let n = 2;
    while (seen.has(`${x.id}-${n}`)) n++;
    const id = `${x.id}-${n}`;
    seen.add(id);
    return { ...x, id };
  });
  return changed ? out : items;
}
