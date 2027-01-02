// Gavetinhas laterais dos painéis do HUD (pedido do Chris, 31/12/2026).
//
// Todo painel pode viver de três jeitos:
//   - flutuante: janela livre no meio da tela (comportamento clássico);
//   - encaixado (dock) na borda esquerda/direita, aberto: desliza para
//     dentro da tela, encostado na lateral;
//   - encaixado e recolhido: some para fora da tela e sobra só a
//     linguetinha (aba) para puxar de volta.
//
// O encaixe é magnético: arrastar o painel para perto de uma borda
// esquerda/direita e soltar encaixa como gavetinha ali. Arrastar uma
// gaveta aberta para longe da borda destaca (volta a flutuar) e soltar
// perto da outra borda vira gavetinha do outro lado.
//
// Este módulo é puro (sem React/DOM) para ser testável em node; o
// componente visual é src/components/DrawerPanel.tsx.

export type DrawerSide = "left" | "right";

export interface DrawerState {
  /** borda onde está encaixado, ou null = flutuante */
  dock: DrawerSide | null;
  /** gaveta encaixada está deslizada para dentro (true) ou recolhida (false) */
  drawerOpen: boolean;
  /** posição do canto superior esquerdo quando flutuante (ou y da gaveta) */
  x: number;
  y: number;
}

/** distância (px) da borda em que o ímã pega ao soltar o arrasto */
export const SNAP_THRESHOLD = 64;
/** largura da linguetinha que fica para fora com a gaveta recolhida */
export const TAB_WIDTH = 30;
/** arrastar uma gaveta aberta isto (px) para longe da borda destaca ela */
export const UNDOCK_DISTANCE = 56;

export function floatState(x: number, y: number): DrawerState {
  return { dock: null, drawerOpen: true, x, y };
}

/**
 * Ímã das bordas: se o painel (x..x+width) foi solto perto da borda
 * esquerda ou direita da tela, devolve o lado do encaixe; senão null.
 * Em tela estreita, onde os dois ímãs alcançam, vale a borda mais perto.
 */
export function snapSide(
  x: number,
  width: number,
  viewportWidth: number,
  threshold: number = SNAP_THRESHOLD,
): DrawerSide | null {
  const distLeft = x;
  const distRight = viewportWidth - (x + width);
  const nearLeft = distLeft <= threshold;
  const nearRight = distRight <= threshold;
  if (nearLeft && nearRight) return distLeft <= distRight ? "left" : "right";
  if (nearLeft) return "left";
  if (nearRight) return "right";
  return null;
}

/** mantém o painel flutuante alcançável dentro da tela */
export function clampFloatPos(
  x: number,
  y: number,
  width: number,
  viewportWidth: number,
  viewportHeight: number,
): { x: number; y: number } {
  return {
    x: Math.min(Math.max(2, x), Math.max(2, viewportWidth - width - 2)),
    y: Math.min(Math.max(2, y), Math.max(2, viewportHeight - 44)),
  };
}

/** posição de repouso da gaveta aberta encostada na borda */
export function dockPos(
  side: DrawerSide,
  y: number,
  width: number,
  viewportWidth: number,
  viewportHeight: number,
): { x: number; y: number } {
  return {
    x: side === "left" ? 0 : Math.max(0, viewportWidth - width),
    y: Math.min(Math.max(2, y), Math.max(2, viewportHeight - 44)),
  };
}

/**
 * Deslocamento horizontal (px) da animação de deslizar: gaveta recolhida
 * sai inteira para fora (a linguetinha é desenhada fora do painel, então
 * continua visível); aberta ou flutuante fica em 0.
 */
export function drawerOffsetPx(state: DrawerState, width: number): number {
  if (!state.dock || state.drawerOpen) return 0;
  return state.dock === "left" ? -width : width;
}

/** apertar a linguetinha: desliza para fora / para dentro */
export function toggleDrawer(state: DrawerState): DrawerState {
  if (!state.dock) return state;
  return { ...state, drawerOpen: !state.drawerOpen };
}

/** encaixa numa borda (aberta), guardando a altura atual */
export function dockTo(state: DrawerState, side: DrawerSide, y: number): DrawerState {
  return { dock: side, drawerOpen: true, x: state.x, y };
}

/** destaca da borda e volta a flutuar na posição dada */
export function undock(state: DrawerState, x: number, y: number): DrawerState {
  return { dock: null, drawerOpen: true, x, y };
}

/**
 * Fim do arrasto: perto de uma borda encaixa como gavetinha aberta ali;
 * longe das bordas fica flutuante onde foi solto (preso à tela).
 */
export function releaseDrag(
  state: DrawerState,
  x: number,
  y: number,
  width: number,
  viewportWidth: number,
  viewportHeight: number,
): DrawerState {
  const side = snapSide(x, width, viewportWidth);
  if (side) {
    const p = dockPos(side, y, width, viewportWidth, viewportHeight);
    return { dock: side, drawerOpen: true, x: p.x, y: p.y };
  }
  const p = clampFloatPos(x, y, width, viewportWidth, viewportHeight);
  return { dock: null, drawerOpen: true, x: p.x, y: p.y };
}

/**
 * Durante o arrasto de uma gaveta aberta: puxar para longe da borda além
 * da distância de destaque solta o ímã e ela passa a seguir o mouse.
 * dx é o deslocamento horizontal desde o início do arrasto.
 */
export function shouldUndock(side: DrawerSide, dx: number): boolean {
  return side === "left" ? dx > UNDOCK_DISTANCE : dx < -UNDOCK_DISTANCE;
}

/**
 * Alça (handle) da linguetinha: arrastar a aba para cima/baixo move a
 * gaveta ao longo da lateral, para organizar ordem/posição das gavetas
 * sem precisar abrir nem destacar. y preso à tela (aba sempre alcançável).
 */
export function moveTabY(state: DrawerState, y: number, viewportHeight: number): DrawerState {
  if (!state.dock) return state;
  // mesmo teto do clampDrawerToViewport (lingueta inteira na tela:
  // top-3 + min-h-[52px] = 64px) — tetos diferentes faziam o clamp
  // puxar a gaveta de volta durante o arrasto da lingueta
  return { ...state, y: Math.min(Math.max(2, y), Math.max(2, viewportHeight - 64)) };
}

/**
 * Gesto na linguetinha (Chris, 02/01/2027: handle da janela ADS-B
 * "preso na lateral, não abre nem movimenta"). Causas no gesto antigo:
 * qualquer movimento > 4px entre apertar e soltar contava como arrasto
 * e SUPRIMIA o clique que abre/fecha — clique de verdade (mão, touchpad,
 * toque) quase sempre anda mais que isso, então a gaveta não abria; e
 * puxar a lingueta para dentro (gesto natural de abrir gaveta) não fazia
 * nada, porque o arrasto só aceitava vertical. Agora:
 *  - clique com tremida de até TAB_CLICK_SLOP px alterna abrir/fechar;
 *  - puxar para dentro da tela abre; empurrar para fora fecha;
 *  - arrasto predominantemente vertical move a gaveta na lateral.
 * Decisão pura a partir do deslocamento total do gesto.
 */
export const TAB_CLICK_SLOP = 10;
export const TAB_PULL_DISTANCE = 24;

export type TabGesture = "toggle" | "open" | "close" | "move" | "none";

export function tabGesture(
  side: DrawerSide,
  drawerOpen: boolean,
  dx: number,
  dy: number,
): TabGesture {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return "none";
  if (Math.hypot(dx, dy) <= TAB_CLICK_SLOP) return "toggle";
  // para dentro da tela: esquerda puxa p/ direita, direita p/ esquerda
  const inward = side === "left" ? dx : -dx;
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (inward >= TAB_PULL_DISTANCE) return drawerOpen ? "none" : "open";
    if (inward <= -TAB_PULL_DISTANCE) return drawerOpen ? "close" : "none";
    return "none";
  }
  return "move";
}

/**
 * Responsivo (Chris, 31/12/2026): posição salva numa tela larga não pode
 * ficar fora de uma tela estreita (celular/rotação/resize). Traz a gaveta
 * para dentro: flutuante presa à largura efetiva do painel; encaixada,
 * a altura é presa para a linguetinha continuar alcançável.
 */
export function clampDrawerToViewport(
  state: DrawerState,
  width: number,
  viewportWidth: number,
  viewportHeight: number,
): DrawerState {
  const effW = Math.min(width, Math.max(160, viewportWidth - 8));
  const y = Math.min(Math.max(2, state.y), Math.max(2, viewportHeight - 64));
  if (state.dock) return { ...state, y };
  const x = Math.min(Math.max(2, state.x), Math.max(2, viewportWidth - effW - 2));
  return { ...state, x, y };
}

/** saneamento do estado persistido (localStorage pode vir de versão antiga) */
export function sanitizeDrawer(raw: unknown, fallback: DrawerState): DrawerState {
  if (!raw || typeof raw !== "object") return fallback;
  const r = raw as Record<string, unknown>;
  const x = typeof r.x === "number" && Number.isFinite(r.x) ? r.x : fallback.x;
  const y = typeof r.y === "number" && Number.isFinite(r.y) ? r.y : fallback.y;
  const dock = r.dock === "left" || r.dock === "right" ? r.dock : null;
  const drawerOpen = typeof r.drawerOpen === "boolean" ? r.drawerOpen : true;
  return { dock, drawerOpen, x, y };
}

/**
 * Tecla/botão do item (R radar, M mapa, J rádio, Y ATC, U ADS-B,
 * OPÇÕES...) — pedido do Chris, 31/12/2026: a gaveta fechada era
 * tratada como "janela aberta", então a tecla FECHAVA a janela e a
 * linguetinha sumia. O certo é alternar pelo estado VISÍVEL:
 *  - janela desligada: liga já aberta (gaveta aberta e desenrolada);
 *  - gaveta encaixada e recolhida (só a lingueta) ou janela rolada
 *    (faixa): a tecla ABRE a gaveta/desenrola — nunca some;
 *  - gaveta encaixada e aberta: a tecla fecha de volta para a gaveta
 *    (linguetinha fica, estado anterior), sem desligar a janela;
 *  - flutuante e visível: a tecla desliga a janela (como antes).
 */
export type DrawerKeyAction =
  | "open-window"
  | "open-drawer"
  | "close-drawer"
  | "close-window";

export function drawerKeyAction(
  state: DrawerState,
  windowOpen: boolean,
  rolled: boolean,
): DrawerKeyAction {
  if (!windowOpen) return "open-window";
  if (state.dock && !state.drawerOpen) return "open-drawer";
  if (rolled) return "open-drawer";
  if (state.dock) return "close-drawer";
  return "close-window";
}
