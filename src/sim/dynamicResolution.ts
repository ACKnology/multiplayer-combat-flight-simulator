// Escala dinâmica de resolução (Chris, 02/01/2027): opção nas Opções,
// nasce LIGADA. Só o canvas 3D escala — HUD, painéis, janelas e textos
// DOM ficam na resolução nativa, sempre nítidos.
//
// TETO = pixelRatio do preset de qualidade escolhido (high 2, medium
// 1,5, low 1, sempre limitado pelo devicePixelRatio da tela): a escala
// dinâmica nunca passa do preset. PISO (limite mínimo de qualidade) =
// 50% do teto, nunca abaixo de 0,5 de pixelRatio absoluto: high desce
// até 1,0, medium até 0,75, low até 0,5. Abaixo disso a imagem degrada
// demais e o ganho de FPS não compensa.
//
// Controlador com histerese p/ não oscilar: mede o tempo de quadro
// (intervalo entre rAF) com EMA, avalia a cada ~0,5 s — desce um nível
// se a média estourou o orçamento de 60 fps com folga, sobe um nível
// só depois de ~2 s seguidos com folga de sobra, e espera um cooldown
// após cada troca (realocar render target gera um engasgo que não pode
// ser lido como "ainda está lento"). Níveis discretos: trocar de
// resolução realoca buffers, então nada de ajuste contínuo por quadro.

/** Frações do teto do preset, da maior p/ a menor (piso = última). */
export const DYN_RES_LEVELS = [1, 0.9, 0.8, 0.7, 0.6, 0.5] as const;

/** Piso absoluto de pixelRatio: nunca renderiza abaixo disto. */
export const DYN_RES_MIN_PIXEL_RATIO = 0.5;

/** Orçamento de quadro (ms) p/ 60 fps. */
const FRAME_BUDGET_MS = 1000 / 60;
/** Desce se a EMA passar disto (~52 fps): estourou com folga. */
const SLOW_MS = FRAME_BUDGET_MS * 1.15;
/** Muito lento (~35 fps): desce dois níveis de uma vez. */
const VERY_SLOW_MS = FRAME_BUDGET_MS * 1.7;
/** Sobe só com a EMA abaixo disto (~74 fps de folga): histerese. */
const FAST_MS = FRAME_BUDGET_MS * 0.8;
/** Intervalo mínimo entre avaliações. */
const EVAL_MS = 500;
/** Folga sustentada exigida p/ subir um nível. */
const RISE_HOLD_MS = 2000;
/** Após trocar, ignora amostras por este tempo (engasgo da realocação). */
const COOLDOWN_MS = 1000;
/** Aquecimento: os primeiros segundos (carga de tiles/modelos) não contam. */
const WARMUP_MS = 2000;

/** Teto de pixelRatio do preset de qualidade (limitado pela tela). */
export function qualityPixelRatioCap(quality: string, devicePixelRatio: number): number {
  const preset = quality === "high" ? 2 : quality === "medium" ? 1.5 : 1;
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(dpr, preset);
}

/** PixelRatio efetivo p/ uma fração do teto, respeitando o piso. */
export function dynResPixelRatio(cap: number, fraction: number): number {
  const floor = Math.max(DYN_RES_MIN_PIXEL_RATIO, cap * DYN_RES_LEVELS[DYN_RES_LEVELS.length - 1]);
  return Math.min(cap, Math.max(floor, cap * fraction));
}

export class DynamicResolution {
  private level = 0; // índice em DYN_RES_LEVELS
  private emaMs = 0;
  private startedAt = -1;
  private lastEvalAt = 0;
  private cooldownUntil = 0;
  private fastSince = -1;

  /** Fração atual do teto do preset (1 = resolução cheia do preset). */
  get fraction(): number {
    return DYN_RES_LEVELS[this.level];
  }

  /** Volta p/ a resolução cheia e zera as medições (desligar/religar). */
  reset(): void {
    this.level = 0;
    this.emaMs = 0;
    this.startedAt = -1;
    this.lastEvalAt = 0;
    this.cooldownUntil = 0;
    this.fastSince = -1;
  }

  /**
   * Alimenta um quadro (dtMs = intervalo desde o rAF anterior).
   * Retorna true quando o nível mudou e o render precisa reescalar.
   */
  update(dtMs: number, nowMs: number): boolean {
    if (this.startedAt < 0) {
      this.startedAt = nowMs;
      this.lastEvalAt = nowMs;
    }
    // quadro absurdo (aba oculta, carga, breakpoint) não é medida de GPU
    if (!(dtMs > 0) || dtMs > 100) return false;
    if (nowMs - this.startedAt < WARMUP_MS) return false;
    if (nowMs < this.cooldownUntil) return false;

    this.emaMs = this.emaMs > 0 ? this.emaMs + (dtMs - this.emaMs) * 0.08 : dtMs;
    if (nowMs - this.lastEvalAt < EVAL_MS) return false;
    this.lastEvalAt = nowMs;

    if (this.emaMs > SLOW_MS && this.level < DYN_RES_LEVELS.length - 1) {
      const step = this.emaMs > VERY_SLOW_MS ? 2 : 1;
      this.level = Math.min(DYN_RES_LEVELS.length - 1, this.level + step);
      this.cooldownUntil = nowMs + COOLDOWN_MS;
      this.fastSince = -1;
      this.emaMs = 0; // remede do zero na resolução nova
      return true;
    }
    if (this.emaMs < FAST_MS && this.level > 0) {
      if (this.fastSince < 0) this.fastSince = nowMs;
      if (nowMs - this.fastSince >= RISE_HOLD_MS) {
        this.level -= 1;
        this.cooldownUntil = nowMs + COOLDOWN_MS;
        this.fastSince = -1;
        this.emaMs = 0;
        return true;
      }
    } else {
      this.fastSince = -1;
    }
    return false;
  }
}
