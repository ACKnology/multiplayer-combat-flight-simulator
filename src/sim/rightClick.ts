/**
 * Decisão pura do botão direito na tela de voo (Chris, 02/01/2027).
 *
 * Antes o pointerdown/contextmenu viviam só no canvas WebGL: qualquer
 * overlay por cima (painel, gavetas, menu, janelas) capturava o clique
 * e o botão direito só alternava mouse-controle onde o clique atravessava
 * até o canvas — perto do HUD, que é pointer-events-none. Agora o
 * tratamento é global na tela de voo, com exceções explícitas:
 *
 * - campo editável (input/textarea/select/contentEditable) e link:
 *   menu do navegador continua (colar, abrir em nova guia);
 * - câmera livre dos destroços: botão direito continua sendo pan;
 * - SLEW ativo: não alterna mouse-controle (aeronave congelada,
 *   posicionando no mapa) e o menu de contexto segue suprimido;
 * - resto da tela de voo: alterna mouse-controle ⇄ cursor livre.
 */
export type RightClickAction = "toggle-mouse" | "wreck-pan" | "browser-menu" | "ignore";

export interface RightClickContext {
  /** PointerEvent.button (2 = direito) */
  button: number;
  /** alvo é campo editável ou está dentro de um */
  editable: boolean;
  /** alvo é link ou está dentro de um */
  link: boolean;
  /** câmera livre dos destroços ativa */
  wreckCam: boolean;
  /** modo SLEW ativo */
  slew: boolean;
}

export function decideRightClick(ctx: RightClickContext): RightClickAction {
  if (ctx.button !== 2) return "ignore";
  if (ctx.editable || ctx.link) return "browser-menu";
  if (ctx.wreckCam) return "wreck-pan";
  if (ctx.slew) return "ignore";
  return "toggle-mouse";
}

/** O menu de contexto do navegador só aparece onde ele faz sentido. */
export function allowContextMenu(ctx: Pick<RightClickContext, "editable" | "link">): boolean {
  return ctx.editable || ctx.link;
}

/** Classifica o alvo do evento sem depender de DOM real (testável). */
export function classifyPointerTarget(target: unknown): { editable: boolean; link: boolean } {
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (sel: string) => unknown;
  } | null;
  if (!el || typeof el !== "object") return { editable: false, link: false };
  const tag = (el.tagName ?? "").toUpperCase();
  let editable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!el.isContentEditable;
  let link = tag === "A";
  if (typeof el.closest === "function") {
    try {
      if (!editable) editable = !!el.closest("input, textarea, select, [contenteditable='true']");
      if (!link) link = !!el.closest("a[href]");
    } catch {
      /* alvo exótico (SVG sem closest em navegador velho): fica o tagName */
    }
  }
  return { editable, link };
}
