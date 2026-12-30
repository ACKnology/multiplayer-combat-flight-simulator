/**
 * Calibração por POSES (interface simplificada do Inspector).
 *
 * O usuário não digita neutro/mín/máx/ganho/invertido: ele gira a peça até
 * cada pose extrema e marca "aqui é BAIXADO", "aqui é RECOLHIDO" (etc.).
 * Este módulo converte os dois ângulos marcados — sempre RELATIVOS à pose
 * em que o modelo foi autorado no GLB (repouso = 0°) — nos campos que o
 * `ArticulationEngine` já consome, sem mudar o motor.
 *
 * Fórmula do motor (articulation.ts):
 *   ângulo(cmd) = clamp(neutro + (reverse ? -cmd : cmd) * ganho,
 *                       mín + neutro, máx + neutro)
 *
 * Canais 0..1 (gear, flaps, spoiler…): cmd=0 é a pose inicial, cmd=1 a final.
 *   neutro = ângulo(0); ganho = |ângulo(1) - ângulo(0)|;
 *   reverse = ângulo(1) < ângulo(0); mín/máx = extremos relativos ao neutro.
 *   Ex.: trem que NASCE baixado — recolhido=+90°, baixado=0° →
 *   neutro 90, mín -90, máx 0, ganho 90, invertido. (O preset antigo
 *   neutro 0/mín 0/máx 90 pressupõe modelo que nasce recolhido e inverte
 *   este caso.)
 *
 * Canais bipolares -1..1 (aileron, elevator, rudder):
 *   neutro = média dos extremos (permite assimetria, ex.: -25°/+15° →
 *   neutro -5°), ganho = metade do curso, reverse conforme o sentido.
 */
import type { ArticulationDef, LabChannel } from "./articulation";

/** canais bipolares (-1..1); os demais são curso 0..1 (mesma regra do motor) */
export const BIPOLAR_CHANNELS: LabChannel[] = ["aileron", "elevator", "rudder"];

export const isBipolar = (channel: LabChannel): boolean =>
  BIPOLAR_CHANNELS.includes(channel);

/** comando correspondente à pose inicial / final de cada tipo de canal */
export const cmdStart = (channel: LabChannel): number => (isBipolar(channel) ? -1 : 0);
export const cmdEnd = (_channel: LabChannel): number => 1;

/**
 * Nomes semânticos das poses extremas por canal: [pose do comando inicial,
 * pose do comando final]. É o vocabulário que o usuário vê no modo simples;
 * nenhum número da fórmula aparece.
 */
export const POSE_LABELS: Record<LabChannel, [string, string]> = {
  gear: ["RECOLHIDO", "BAIXADO"],
  flaps: ["RECOLHIDO", "BAIXADO"],
  aileron: ["ESQUERDA", "DIREITA"],
  elevator: ["BAIXO", "CIMA"],
  rudder: ["ESQUERDA", "DIREITA"],
  spoiler: ["FECHADO", "ABERTO"],
  brake: ["FECHADO", "ABERTO"],
  canopy: ["FECHADA", "ABERTA"],
  doors: ["FECHADA", "ABERTA"],
  reverser: ["FECHADO", "ABERTO"],
  throttle: ["MÍNIMA", "MÁXIMA"],
  afterburner: ["DESLIGADA", "LIGADA"],
  propeller: ["INÍCIO", "FIM"],
  custom: ["INÍCIO", "FIM"],
};

export interface PoseCalibration {
  neutral: number;
  min: number;
  max: number;
  gain: number;
  reverse: boolean;
}

/**
 * Converte os ângulos marcados nas duas poses extremas (graus, relativos à
 * pose autorada do modelo) nos campos neutro/mín/máx/ganho/reverse.
 * A def resultante reproduz EXATAMENTE os dois ângulos nos comandos
 * extremos e interpola linearmente entre eles (comportamento do motor).
 */
export function calibrationFromPoses(
  channel: LabChannel,
  startDeg: number,
  endDeg: number,
): PoseCalibration {
  if (!Number.isFinite(startDeg) || !Number.isFinite(endDeg)) {
    throw new Error("calibrationFromPoses: ângulos das poses devem ser finitos");
  }
  if (isBipolar(channel)) {
    const neutral = (startDeg + endDeg) / 2;
    const slope = (endDeg - startDeg) / 2; // graus por unidade de comando
    const gain = Math.abs(slope);
    return { neutral, min: -gain, max: gain, gain, reverse: slope < 0 };
  }
  const delta = endDeg - startDeg;
  return {
    neutral: startDeg,
    min: Math.min(0, delta),
    max: Math.max(0, delta),
    gain: Math.abs(delta),
    reverse: delta < 0,
  };
}

/**
 * Ângulo que o motor produz para um comando, replicando a fórmula de
 * `ArticulationEngine.update` (sem faixa de keyframes nem slew).
 * Serve para prévia, para inicializar as marcas a partir da config atual
 * e para os testes conferirem a ida e volta poses → def → poses.
 */
export function angleForCmd(
  def: Pick<ArticulationDef, "neutral" | "min" | "max" | "gain" | "reverse">,
  cmd: number,
): number {
  const raw = (def.reverse ? -cmd : cmd) * def.gain + def.neutral;
  const lo = Math.min(def.min, def.max) + def.neutral;
  const hi = Math.max(def.min, def.max) + def.neutral;
  return Math.min(hi, Math.max(lo, raw));
}

/** Ângulos das poses extremas que a config atual produz: [inicial, final]. */
export function posesFromDef(
  def: Pick<ArticulationDef, "channel" | "neutral" | "min" | "max" | "gain" | "reverse">,
): [number, number] {
  return [angleForCmd(def, cmdStart(def.channel)), angleForCmd(def, cmdEnd(def.channel))];
}
