/**
 * Funções puras de UI do Inspector (testáveis sem DOM/THREE):
 *  - orientação do GLB (graus, convenção do manifesto: x=arfagem, y=guinada,
 *    z=rolagem; voo aplica em ordem YXZ — ver importedVisual);
 *  - largura do painel lateral (divisória arrastável).
 */

export interface Orientation {
  /** arfagem (pitch), graus */
  x: number;
  /** guinada (yaw), graus — slider 0–360 do Inspector */
  y: number;
  /** rolagem (roll), graus */
  z: number;
}

/** Orientação padrão de um GLB recém-importado (frente glTF +Z → nariz −Z). */
export const DEFAULT_ORIENTATION: Orientation = { x: 0, y: 180, z: 0 };

const round2 = (v: number) => Math.round(v * 100) / 100 + 0; // +0 mata o -0

/**
 * Normaliza um ângulo para [0, 360) — posição do slider de rotação.
 * Ex.: -90 → 270, 360 → 0, 540 → 180, não-finito → 0.
 * NÃO é aplicado ao valor persistido: um manifesto antigo com -90 continua
 * -90 até o usuário mexer no slider/caixa (manifestos antigos intactos).
 */
export function normalizeDeg360(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const r = v % 360;
  return round2(r < 0 ? r + 360 : r);
}

/**
 * Limita um ângulo ao intervalo que o schema do manifesto aceita (±360),
 * sem normalizar o sinal: -90 continua -90, 270 continua 270.
 * Não-finito → 0.
 */
export function clampOrientationDeg(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return round2(Math.max(-360, Math.min(360, v)));
}

/** Orientação completa saneada p/ persistir (catálogo/config/voo). */
export function clampOrientation(o: Partial<Orientation> | null | undefined): Orientation {
  return {
    x: clampOrientationDeg(o?.x ?? 0),
    y: clampOrientationDeg(o?.y ?? 0),
    z: clampOrientationDeg(o?.z ?? 0),
  };
}

/** Posição do slider 0–360 p/ um yaw persistido (360 fica no fim, não salta p/ 0). */
export function yawSliderValue(y: number): number {
  return y === 360 ? 360 : normalizeDeg360(y);
}

// ---------------- divisória display/painel ----------------

export const PANEL_MIN_W = 280;
export const PANEL_MAX_W = 920;
export const PANEL_DEFAULT_W = 440;
export const PANEL_WIDTH_KEY = "sbvs.inspector.panelWidth";

/**
 * Limita a largura do painel: mínimo legível, máximo absoluto e no máximo
 * 72% da janela (55% no mobile — o display 3D nunca some). Em telas
 * estreitas o teto pode ficar abaixo do mínimo — aí vale o teto.
 */
export function clampPanelWidth(w: number, viewportW: number): number {
  if (!Number.isFinite(w)) return PANEL_DEFAULT_W;
  const vw = Number.isFinite(viewportW) && viewportW > 0 ? viewportW : 1280;
  const max = Math.min(PANEL_MAX_W, Math.floor(vw * (vw < 768 ? 0.55 : 0.72)));
  const min = Math.min(PANEL_MIN_W, max);
  return Math.round(Math.max(min, Math.min(max, w)));
}
