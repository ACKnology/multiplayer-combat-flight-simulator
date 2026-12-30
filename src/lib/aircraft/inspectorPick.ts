/**
 * Clique-para-selecionar no display 3D do Inspector (pedido do Chris):
 * clicou num objeto no cenário, abre direto as opções dele no painel —
 * luz abre o quadrinho daquela luz, olho abre a câmera do cockpit, ponto
 * de exaustão abre a exaustão, peça da aeronave abre a articulação
 * correspondente (ou seleciona o nó na hierarquia).
 *
 * Aqui ficam só as decisões puras (sem Three.js): gesto de clique vs.
 * arrasto de orbit, resolução da etiqueta do marcador clicado, busca da
 * articulação subindo pelos ancestrais da peça e âncora do painel.
 */

export type InspectorPickKind = "light" | "exhaust" | "cockpit" | "articulation" | "node";

export interface InspectorPick {
  kind: InspectorPickKind;
  /** índice na lista (luzes/exaustões) */
  index?: number;
  /** id da articulação (lab) */
  id?: string;
  /** uuid do nó do modelo (peça/articulação) */
  nodeUuid?: string;
  nodeName?: string;
}

/** Etiqueta gravada em userData dos marcadores do display (luz/exaustão/olho). */
export interface PickTag {
  kind: "light" | "exhaust" | "cockpit";
  index?: number;
}

/**
 * Clique de seleção vs. arrasto de orbit/zoom: só seleciona se o ponteiro
 * quase não andou entre apertar e soltar (arrastar orbita, sem selecionar).
 */
export function isClickGesture(
  downX: number, downY: number, downT: number,
  upX: number, upY: number, upT: number,
  maxDistPx = 6, maxMs = 800,
): boolean {
  if (![downX, downY, downT, upX, upY, upT].every(Number.isFinite)) return false;
  const dx = upX - downX;
  const dy = upY - downY;
  return dx * dx + dy * dy <= maxDistPx * maxDistPx && upT - downT >= 0 && upT - downT <= maxMs;
}

/** Primeira etiqueta válida subindo a cadeia de ancestrais do objeto clicado. */
export function resolvePickTag(chain: readonly unknown[]): PickTag | null {
  for (const raw of chain) {
    if (!raw || typeof raw !== "object") continue;
    const t = raw as { kind?: unknown; index?: unknown };
    if (t.kind === "cockpit") return { kind: "cockpit" };
    if ((t.kind === "light" || t.kind === "exhaust") && typeof t.index === "number" && Number.isInteger(t.index) && t.index >= 0) {
      return { kind: t.kind, index: t.index };
    }
  }
  return null;
}

export interface ArticulationRef {
  id: string;
  object: string;
  objectName: string;
}

/**
 * Articulação da peça clicada: sobe pelos ancestrais (a malha clicada costuma
 * ser filha do nó articulado) e devolve a PRIMEIRA articulação encontrada —
 * a mais próxima da peça, não uma do pai distante. Casa por uuid do nó e,
 * sem uuid (configuração lida de arquivo/catálogo), pelo nome do nó.
 */
export function findArticulationForChain(
  defs: readonly ArticulationRef[],
  chain: readonly { uuid: string; name: string }[],
): ArticulationRef | null {
  for (const node of chain) {
    const byUuid = node.uuid ? defs.find((d) => d.object && d.object === node.uuid) : undefined;
    if (byUuid) return byUuid;
    const byName = node.name ? defs.find((d) => d.objectName && d.objectName === node.name) : undefined;
    if (byName) return byName;
  }
  return null;
}

/** Âncora DOM do quadrinho no painel (rolar até ele e destacar). */
export function pickAnchorId(pick: InspectorPick): string {
  switch (pick.kind) {
    case "light": return `insp-light-${pick.index ?? 0}`;
    case "exhaust": return `insp-exhaust-${pick.index ?? 0}`;
    case "cockpit": return "insp-cockpit-camera";
    case "articulation": return `insp-art-${pick.id ?? ""}`;
    case "node": return `insp-node-${pick.nodeUuid ?? ""}`;
  }
}
