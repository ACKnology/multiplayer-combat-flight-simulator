/**
 * DEFEITOS INJETÁVEIS via MCP (Chris, 02/01/2027) — criar defeitos
 * durante o voo em tempo real, com intensidade ajustável, e
 * reparar/limpar um a um ou todos.
 *
 * Camada SEPARADA do dano por colisão/guerra/ambiente: limpar um
 * defeito injetado NÃO repara dano de tiro/colisão, e dano real não
 * apaga o defeito injetado — os fatores se multiplicam no engine.
 * Módulo puro (sem THREE), testável em node.
 */

export type FailureKind =
  | "engine"          // falha/perda de potência do motor
  | "engine_fire"     // fogo no motor
  | "gear_jammed"     // trem travado (não move do estado atual)
  | "flap_asymmetry"  // flap assimétrico (rolagem)
  | "fuel_leak"       // vazamento de combustível
  | "electrical"      // pane elétrica (painel/luzes/rádio degradados)
  | "hydraulic"       // pane hidráulica (comandos pesados, trem/flap lentos)
  | "radio"           // pane de rádio
  | "icing"           // gelo acumulado forçado
  | "pitot"           // pitot entupido (velocidade indicada errada)
  | "brake"           // freio fraco/falhando
  | "trim_runaway";   // compensador disparando

export const FAILURE_LABEL: Record<FailureKind, string> = {
  engine: "falha de motor",
  engine_fire: "fogo no motor",
  gear_jammed: "trem travado",
  flap_asymmetry: "flap assimétrico",
  fuel_leak: "vazamento de combustível",
  electrical: "pane elétrica",
  hydraulic: "pane hidráulica",
  radio: "pane de rádio",
  icing: "gelo acumulado",
  pitot: "pitot entupido",
  brake: "freio falhando",
  trim_runaway: "compensador disparado",
};

export const FAILURE_ALIASES: Record<string, FailureKind> = {
  engine: "engine", motor: "engine", engine_failure: "engine", falha_motor: "engine",
  engine_fire: "engine_fire", fire: "engine_fire", fogo: "engine_fire", fogo_motor: "engine_fire",
  gear_jammed: "gear_jammed", gear: "gear_jammed", trem: "gear_jammed", trem_travado: "gear_jammed",
  flap_asymmetry: "flap_asymmetry", flap: "flap_asymmetry", flap_assimetrico: "flap_asymmetry",
  fuel_leak: "fuel_leak", leak: "fuel_leak", vazamento: "fuel_leak",
  electrical: "electrical", eletrica: "electrical", pane_eletrica: "electrical",
  hydraulic: "hydraulic", hidraulica: "hydraulic", pane_hidraulica: "hydraulic",
  radio: "radio", pane_radio: "radio",
  icing: "icing", ice: "icing", gelo: "icing",
  pitot: "pitot",
  brake: "brake", freio: "brake",
  trim_runaway: "trim_runaway", trim: "trim_runaway", compensador: "trim_runaway",
};

export interface InjectedFailure {
  kind: FailureKind;
  /** 0..1 (1 = total) */
  intensity: number;
  sinceMs: number;
}

export type FailureState = Partial<Record<FailureKind, InjectedFailure>>;

export const failureIntensity = (st: FailureState, kind: FailureKind): number =>
  st[kind]?.intensity ?? 0;

export function parseFailureKind(raw: unknown): FailureKind | null {
  if (typeof raw !== "string") return null;
  return FAILURE_ALIASES[raw.toLowerCase()] ?? null;
}

/** Valida inject_failure: kind conhecido, intensidade 0..1 (padrão 1). */
export function parseInjectFailure(args: Record<string, unknown>):
  { kind: FailureKind; intensity: number } | { error: string } {
  const kind = parseFailureKind(args.kind ?? args.failure ?? args.type);
  if (!kind) {
    return { error: `kind inválido: ${String(args.kind ?? args.failure ?? args.type)} (válidos: ${Object.keys(FAILURE_LABEL).join(", ")})` };
  }
  const raw = args.intensity ?? args.intensidade ?? 1;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0 || raw > 1) {
    return { error: `intensity fora da faixa: ${String(raw)} (esperado 0<..<=1)` };
  }
  return { kind, intensity: raw };
}

export function injectFailure(st: FailureState, kind: FailureKind, intensity: number, nowMs: number): InjectedFailure {
  const f: InjectedFailure = { kind, intensity: Math.max(0.01, Math.min(1, intensity)), sinceMs: st[kind]?.sinceMs ?? nowMs };
  st[kind] = f;
  return f;
}

/** Limpa um defeito (kind) ou todos. Devolve os removidos. */
export function clearFailures(st: FailureState, kind?: FailureKind): FailureKind[] {
  if (kind) {
    if (!st[kind]) return [];
    delete st[kind];
    return [kind];
  }
  const removed = Object.keys(st) as FailureKind[];
  for (const k of removed) delete st[k];
  return removed;
}

export function describeFailures(st: FailureState, nowMs: number) {
  return (Object.values(st) as InjectedFailure[])
    .sort((a, b) => a.sinceMs - b.sinceMs)
    .map((f) => ({
      kind: f.kind, label: FAILURE_LABEL[f.kind],
      intensity: f.intensity, activeForSec: Math.max(0, Math.round((nowMs - f.sinceMs) / 1000)),
    }));
}

/** Fatores derivados p/ o engine (todos 1 = sem defeito). */
export interface FailureFactors {
  /** multiplicador de empuxo (falha de motor + fogo) */
  thrust: number;
  /** multiplicador de autoridade de comando (hidráulica/elétrica) */
  control: number;
  /** multiplicador de ritmo do trem/flap (hidráulica) */
  actuatorRate: number;
  /** trem não move */
  gearJammed: boolean;
  /** diferença de flap E−D imposta (−1..1; sinal = lado que desce mais) */
  flapAsym: number;
  /** vazamento extra (fração do tanque/s) */
  fuelLeakFracPerSec: number;
  /** fogo no motor 0..1 (visual/som/dano lento) */
  engineFire: number;
  /** gelo forçado 0..1 (piso do gelo ambiental) */
  icingFloor: number;
  /** rádio fora do ar */
  radioOut: boolean;
  /** elétrica 0..1 (1 = pane total: painel/luzes fora) */
  electrical: number;
  /** erro do pitot 0..1 (IAS indicada cai/oscila) */
  pitot: number;
  /** freio restante 0..1 */
  brake: number;
  /** trim disparando −1..1 (taxa imposta) */
  trimRunaway: number;
}

export function failureFactors(st: FailureState): FailureFactors {
  const eng = failureIntensity(st, "engine");
  const fire = failureIntensity(st, "engine_fire");
  const hyd = failureIntensity(st, "hydraulic");
  const elec = failureIntensity(st, "electrical");
  return {
    thrust: Math.max(0, (1 - eng) * (1 - 0.55 * fire)),
    control: Math.max(0.18, (1 - 0.72 * hyd) * (1 - 0.25 * elec)),
    actuatorRate: Math.max(0.06, 1 - 0.92 * hyd),
    gearJammed: failureIntensity(st, "gear_jammed") > 0,
    flapAsym: failureIntensity(st, "flap_asymmetry"),
    fuelLeakFracPerSec: failureIntensity(st, "fuel_leak") * 0.004,
    engineFire: fire,
    icingFloor: failureIntensity(st, "icing"),
    radioOut: failureIntensity(st, "radio") > 0.3 || elec > 0.75,
    electrical: elec,
    pitot: failureIntensity(st, "pitot"),
    brake: Math.max(0, 1 - failureIntensity(st, "brake")),
    trimRunaway: failureIntensity(st, "trim_runaway"),
  };
}
