/**
 * Decisão pura do arrasto de câmera em qualquer lugar da tela de voo
 * (Chris, 02/01/2027) — mesmo desenho do botão direito global.
 *
 * Antes o arrasto de órbita (objeto observado/chase/orbit, destroços)
 * só nascia no canvas WebGL: painel, gavetas, menu e janelas por cima
 * capturavam o clique e só dava para arrastar onde o clique atravessava
 * até o canvas (centro/HUD pointer-events-none). Agora o pointerdown é
 * global na tela de voo, com exceções explícitas para não quebrar nada:
 *
 * - elemento interativo (botão, link, campo, slider, radio, alça de
 *   arrastar janela/controle, diálogo): o clique é dele, sem órbita;
 * - canvas (mapa, radar e o próprio canvas 3D, que tem handler próprio
 *   de órbita/seleção/pan): sem órbita global, sem duplicar gesto;
 * - área rolável com toque: a rolagem da lista/gaveta continua;
 * - SLEW ativo e mouse-controle: sem arrasto de câmera;
 * - resto da tela de voo (fundo de painel, gaveta, menu, janela):
 *   arrastar orbita a câmera do objeto observado.
 */
export type CameraDragAction = "orbit" | "wreck-orbit" | "wreck-pan" | "ignore";

export interface CameraDragContext {
  /** PointerEvent.button (0 = esquerdo, 1 = meio) */
  button: number;
  shiftKey: boolean;
  /** mouse | touch | pen */
  pointerType: string;
  /** alvo é/está dentro de elemento interativo */
  interactive: boolean;
  /** alvo é canvas (mapa/radar/3D têm gesto próprio) */
  canvas: boolean;
  /** alvo está dentro de área rolável */
  scrollable: boolean;
  /** mouse-controle ativo (esquerdo = fogo no canvas) */
  mouseMode: boolean;
  /** câmera livre dos destroços ativa */
  wreckCam: boolean;
  /** seguindo objeto ou vista externa chase/orbit */
  followOrExternal: boolean;
  /** modo SLEW ativo */
  slew: boolean;
}

export function decideCameraDrag(ctx: CameraDragContext): CameraDragAction {
  if (ctx.button !== 0 && ctx.button !== 1) return "ignore";
  if (ctx.interactive || ctx.canvas) return "ignore";
  if (ctx.scrollable && ctx.pointerType === "touch") return "ignore";
  if (ctx.slew) return "ignore";
  if (ctx.wreckCam) {
    return ctx.button === 1 || ctx.shiftKey ? "wreck-pan" : "wreck-orbit";
  }
  if (ctx.mouseMode) return "ignore";
  if (ctx.button === 0 && ctx.followOrExternal) return "orbit";
  return "ignore";
}

const INTERACTIVE_SEL =
  "button, a[href], input, textarea, select, [contenteditable='true'], " +
  "[role='button'], [role='slider'], [role='radio'], [role='application'], " +
  "[role='dialog'], .cursor-grab, [data-no-camera-drag]";
const SCROLLABLE_SEL =
  "[class*='overflow-y-auto'], [class*='overflow-auto'], [class*='overflow-y-scroll']";

/** Classifica o alvo do evento sem depender de DOM real (testável). */
export function classifyCameraDragTarget(target: unknown): {
  interactive: boolean;
  canvas: boolean;
  scrollable: boolean;
} {
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (sel: string) => unknown;
  } | null;
  if (!el || typeof el !== "object") return { interactive: false, canvas: false, scrollable: false };
  const tag = (el.tagName ?? "").toUpperCase();
  let interactive =
    ["BUTTON", "A", "INPUT", "TEXTAREA", "SELECT"].includes(tag) || !!el.isContentEditable;
  let scrollable = false;
  if (typeof el.closest === "function") {
    try {
      if (!interactive) interactive = !!el.closest(INTERACTIVE_SEL);
      scrollable = !!el.closest(SCROLLABLE_SEL);
    } catch {
      /* alvo exótico: fica o tagName */
    }
  }
  return { interactive, canvas: tag === "CANVAS", scrollable };
}
