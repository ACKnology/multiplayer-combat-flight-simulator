/**
 * Framework de vínculo elemento GLB ↔ métrica da simulação (02/01/2027).
 *
 * Generaliza as articulações: qualquer nó do modelo pode seguir qualquer
 * métrica do voo (manche, manete, pedais, instrumentos, controles de motor…),
 * com limites de atuação (curso da métrica → curso do elemento), ganho,
 * inversão, eixo e pivô — os mesmos campos da articulação. O vínculo mora
 * DENTRO da `ArticulationDef` (`binding`), então manifesto/catálogo/histórico
 * já carregam tudo sem formato paralelo: salvar no catálogo = vale em voo.
 *
 * Manche livre em 2 eixos (diagonal): o manche é UM elemento com DOIS
 * comandos (arfagem + rolagem). A solução é inclinação composta limitada
 * por um CONE de atuação: o vetor de comando (rolagem, arfagem) é limitado
 * ao círculo unitário (diagonal cheia não inclina mais que um eixo cheio),
 * a inclinação total é |vetor| × inclinação máxima, e a rotação é um ÚNICO
 * quaternion eixo-ângulo em torno do eixo horizontal perpendicular à
 * direção da inclinação, aplicado no grupo-pivô da BASE do manche. Sem
 * torção (eixo sempre horizontal = rotação mínima), sem descolar do pivô
 * (a base é o centro de rotação), diagonal contínua em qualquer direção.
 *
 * Métrica sem fonte na simulação (mistura, afogador, passo de hélice…):
 * fica preparada/documentada — o elemento segura a pose de repouso até a
 * simulação passar a fornecer o valor; nada quebra.
 */

export type SimMetricId =
  | "stickPitch" | "stickRoll" | "rudderPedals"
  | "throttleLever" | "n1" | "propRpm" | "mixture" | "carbHeat" | "choke" | "propPitch"
  | "flaps" | "gear" | "spoiler" | "brake" | "canopy" | "reverser"
  | "airspeedKt" | "altitudeFt" | "headingDeg" | "verticalSpeedFpm" | "gForce" | "fuelFrac" | "aoaDeg";

export interface SimMetricDef {
  id: SimMetricId;
  label: string;
  group: string;
  unit: string;
  /** faixa típica da métrica (curso de entrada padrão do vínculo) */
  min: number;
  max: number;
  /** bipolar: centro é repouso (manche/pedais) */
  bipolar?: boolean;
  /** a simulação já fornece o valor em voo; false = preparada, segura repouso */
  live: boolean;
  note?: string;
}

export const SIM_METRICS: SimMetricDef[] = [
  { id: "stickPitch", label: "Manche — arfagem", group: "Comandos", unit: "", min: -1, max: 1, bipolar: true, live: true },
  { id: "stickRoll", label: "Manche — rolagem", group: "Comandos", unit: "", min: -1, max: 1, bipolar: true, live: true },
  { id: "rudderPedals", label: "Pedais do leme", group: "Comandos", unit: "", min: -1, max: 1, bipolar: true, live: true },
  { id: "throttleLever", label: "Manete de potência", group: "Motor", unit: "", min: 0, max: 1, live: true },
  { id: "n1", label: "N1 / rotação do motor", group: "Motor", unit: "", min: 0, max: 1, live: true },
  { id: "propRpm", label: "RPM da hélice", group: "Motor", unit: "", min: 0, max: 1, live: true },
  { id: "mixture", label: "Mistura", group: "Motor", unit: "", min: 0, max: 1, live: false, note: "preparada — a simulação ainda não modela mistura; o elemento segura o repouso" },
  { id: "carbHeat", label: "Aquecimento do carburador", group: "Motor", unit: "", min: 0, max: 1, live: false, note: "preparada — sem fonte na simulação ainda" },
  { id: "choke", label: "Afogador", group: "Motor", unit: "", min: 0, max: 1, live: false, note: "preparada — sem fonte na simulação ainda" },
  { id: "propPitch", label: "Passo da hélice", group: "Motor", unit: "", min: 0, max: 1, live: false, note: "preparada — sem fonte na simulação ainda" },
  { id: "flaps", label: "Flaps", group: "Configuração", unit: "", min: 0, max: 1, live: true },
  { id: "gear", label: "Trem de pouso", group: "Configuração", unit: "", min: 0, max: 1, live: true },
  { id: "spoiler", label: "Spoiler / freio aerodinâmico", group: "Configuração", unit: "", min: 0, max: 1, live: true },
  { id: "brake", label: "Freio", group: "Configuração", unit: "", min: 0, max: 1, live: true },
  { id: "canopy", label: "Canopy", group: "Configuração", unit: "", min: 0, max: 1, live: true },
  { id: "reverser", label: "Reverso", group: "Configuração", unit: "", min: 0, max: 1, live: true },
  { id: "airspeedKt", label: "Velocidade indicada", group: "Instrumentos", unit: "kt", min: 0, max: 400, live: true },
  { id: "altitudeFt", label: "Altitude", group: "Instrumentos", unit: "ft", min: 0, max: 45000, live: true },
  { id: "headingDeg", label: "Proa", group: "Instrumentos", unit: "°", min: 0, max: 360, live: true },
  { id: "verticalSpeedFpm", label: "Razão de subida/descida", group: "Instrumentos", unit: "ft/min", min: -4000, max: 4000, bipolar: true, live: true },
  { id: "gForce", label: "Força G", group: "Instrumentos", unit: "g", min: -3, max: 9, bipolar: true, live: true },
  { id: "fuelFrac", label: "Combustível", group: "Instrumentos", unit: "", min: 0, max: 1, live: true },
  { id: "aoaDeg", label: "Ângulo de ataque", group: "Instrumentos", unit: "°", min: -10, max: 30, bipolar: true, live: true },
];

export const metricDef = (id: string): SimMetricDef | undefined =>
  SIM_METRICS.find((m) => m.id === id);

/**
 * Vínculo salvo na articulação. `kind: "metric"` = um comando; `kind:
 * "stick2d"` = manche livre (arfagem+rolagem num elemento só, cone).
 * Os limites de ATUAÇÃO do elemento continuam nos campos da articulação
 * (neutral/min/max/gain/reverse/axis/pivot/translate/slew); aqui ficam o
 * curso de ENTRADA da métrica e, no manche, a inclinação máxima do cone.
 */
export interface MetricBindingSpec {
  kind: "metric" | "stick2d";
  metric: SimMetricId;
  /** curso da métrica mapeado no curso do elemento (padrão: faixa da métrica) */
  inputMin?: number;
  inputMax?: number;
  /** manche: inclinação máxima do cone, graus (padrão 22) */
  maxTiltDeg?: number;
  /** manche: inverte arfagem/rolagem conforme a orientação do modelo */
  invertPitch?: boolean;
  invertRoll?: boolean;
}

export const STICK_DEFAULT_TILT = 22;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Vínculo saneado (manifesto/config): inválido = undefined (articulação comum). */
export function sanitizeBinding(raw: unknown): MetricBindingSpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const kind = o.kind === "stick2d" ? "stick2d" : o.kind === "metric" ? "metric" : null;
  if (!kind) return undefined;
  const metric = kind === "stick2d" ? "stickPitch" : o.metric;
  if (typeof metric !== "string" || !metricDef(metric)) return undefined;
  const out: MetricBindingSpec = { kind, metric: metric as SimMetricId };
  if (finite(o.inputMin)) out.inputMin = clamp(o.inputMin, -1e6, 1e6);
  if (finite(o.inputMax)) out.inputMax = clamp(o.inputMax, -1e6, 1e6);
  if (out.inputMin !== undefined && out.inputMax !== undefined && out.inputMax <= out.inputMin) {
    delete out.inputMin;
    delete out.inputMax;
  }
  if (finite(o.maxTiltDeg)) out.maxTiltDeg = clamp(o.maxTiltDeg, 1, 60);
  if (typeof o.invertPitch === "boolean") out.invertPitch = o.invertPitch;
  if (typeof o.invertRoll === "boolean") out.invertRoll = o.invertRoll;
  return out;
}

/**
 * Valor da métrica → comando normalizado do elemento: bipolar = -1..1 com
 * centro no meio do curso; unipolar = 0..1. Fora do curso satura no limite
 * (limite de atuação de entrada), nunca extrapola.
 */
export function normalizeMetric(binding: MetricBindingSpec, value: number): number {
  const def = metricDef(binding.metric);
  const lo = binding.inputMin ?? def?.min ?? 0;
  const hi = binding.inputMax ?? def?.max ?? 1;
  if (!(hi > lo) || !Number.isFinite(value)) return def?.bipolar ? 0 : 0;
  const t = clamp((value - lo) / (hi - lo), 0, 1);
  return def?.bipolar ? t * 2 - 1 : t;
}

export interface StickTilt {
  /** inclinação total dentro do cone, graus */
  tiltDeg: number;
  /** eixo de rotação horizontal (espaço do pai/pivô, nariz = -Z, cima = +Y) */
  axis: [number, number, number];
  /** comando limitado ao círculo unitário */
  pitch: number;
  roll: number;
}

/**
 * Manche livre 2 eixos: pitch +1 = puxar (topo para o piloto, +Z),
 * roll +1 = direita (topo para +X). Vetor limitado ao círculo unitário —
 * diagonal cheia inclina o mesmo que um eixo cheio (cone de atuação).
 * Eixo = cima × direção da inclinação (horizontal, rotação mínima, sem
 * torção); aplicado no pivô da base, o manche nunca descola do pivô.
 */
export function stickTilt(pitchIn: number, rollIn: number, maxTiltDeg = STICK_DEFAULT_TILT): StickTilt {
  let pitch = finite(pitchIn) ? pitchIn : 0;
  let roll = finite(rollIn) ? rollIn : 0;
  const mag = Math.hypot(pitch, roll);
  if (mag > 1) {
    pitch /= mag;
    roll /= mag;
  }
  const m = Math.min(1, Math.hypot(pitch, roll));
  const tiltDeg = m * clamp(finite(maxTiltDeg) ? maxTiltDeg : STICK_DEFAULT_TILT, 1, 60);
  if (m < 1e-6) return { tiltDeg: 0, axis: [1, 0, 0], pitch: 0, roll: 0 };
  // direção da inclinação no plano XZ: (roll, 0, pitch) normalizada
  const dx = roll / m;
  const dz = pitch / m;
  // eixo = (0,1,0) × (dx,0,dz) = (dz, 0, -dx)
  return { tiltDeg, axis: [dz, 0, -dx], pitch, roll };
}
