// Crescimento do gelo visual a partir do gelo físico (puro, testável).

export interface IceVisualParams {
  visible: boolean;
  /** espessura relativa dos grumos 0..1 */
  thickness: number;
  /** opacidade do material 0..1 */
  opacity: number;
  /** 0 = clear ice translúcido/brilhante, 1 = rime branco/fosco */
  rime01: number;
  /** fração da envergadura coberta a partir da raiz 0..1 */
  coverage: number;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Parâmetros visuais a partir do gelo físico acumulado (0..1). */
export function iceVisualParams(ice01: number): IceVisualParams {
  const ice = clamp01(ice01);
  return {
    visible: ice > 0.008,
    // cresce rápido no começo (película) e engrossa devagar depois
    thickness: Math.pow(ice, 0.62),
    opacity: 0.18 + 0.74 * Math.pow(ice, 0.7),
    rime01: clamp01((ice - 0.12) / 0.55),
    coverage: clamp01(0.25 + 0.85 * ice),
  };
}

/** Um grumo aparece quando o gelo passa do limiar dele (espalhamento). */
export function blobScale(ice01: number, threshold: number): number {
  const ice = clamp01(ice01);
  if (ice <= threshold) return 0;
  const local = clamp01((ice - threshold) / Math.max(0.08, 1 - threshold));
  return Math.pow(local, 0.55);
}

