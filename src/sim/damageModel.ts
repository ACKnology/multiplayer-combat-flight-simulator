/**
 * Sistema de DANO REALISTA — classificação de impacto, quebra de peças,
 * overspeed e perda aerodinâmica. Módulo puro (sem THREE) p/ testar em node.
 *
 * Antes, qualquer dano fatal virava a mesma bola de fogo, como se a
 * aeronave fosse uma bomba. Agora o resultado é condizente com o impacto:
 *
 * - leve: dano menor (trem, estrutura), continua voando/rolando;
 * - moderado: QUEBRA/DESPRENDIMENTO da peça do lado do impacto (asa,
 *   aileron/flap, profundor, leme) — a peça sai voando e cai independente,
 *   e a aeronave perde a sustentação/autoridade daquela superfície no
 *   modelo por pontos (pode continuar voando danificada);
 * - forte: DESPEDAÇA por completo (asa cai, cabine sai, trem voa p/ os
 *   lados) e fica INUTILIZÁVEL no solo — destroço com fogo/fumaça
 *   proporcionais ao combustível, sem bola de fogo;
 * - catastrófico: despedaça igual e SÓ explode se velocidade ×
 *   combustível forem condizentes (caça rápido cheio = explosãozona;
 *   Cessna lento com pouco combustível não vira espetáculo).
 * - ÁGUA nunca explode: splash enorme proporcional ao impacto; amerissagem
 *   suave boia um pouco e afunda devagar, sem fogo.
 * - OVERSPEED prolongado/muito forte: esforço estrutural acumula (com
 *   aviso/trepidação antes) e uma peça de comando (flap, aileron,
 *   profundor, leme) se desprende em voo.
 */

export type PartId =
  | "wingL" | "wingR"       // semiasa (inclui aileron daquele lado)
  | "flapL" | "flapR"
  | "elevator"              // profundor/estabilizador horizontal
  | "rudder"                // leme/deriva
  // peças estruturais do DESPEDAÇAMENTO (impacto duro no solo): não são
  // superfícies aerodinâmicas, mas saem voando como destroços independentes
  | "cockpit"               // cabine/canopy
  | "gearL" | "gearR"       // trem principal de cada lado (sai p/ o lado)
  | "gearNose"              // bequilha
  | "fuselage";             // seção da fuselagem (fragmento do núcleo)

export const PART_LABEL: Record<PartId, string> = {
  wingL: "asa esquerda", wingR: "asa direita",
  flapL: "flap esquerdo", flapR: "flap direito",
  elevator: "profundor", rudder: "leme",
  cockpit: "cabine", gearL: "trem esquerdo", gearR: "trem direito",
  gearNose: "bequilha", fuselage: "fuselagem",
};

/** desmontagem completa do impacto duro: asa cai, cabine sai, trem voa
 *  p/ os lados, cauda separa — nunca a aeronave inteira fincada no solo */
export const BREAKUP_PARTS: PartId[] = [
  "wingL", "wingR", "cockpit", "gearL", "gearR", "gearNose",
  "elevator", "rudder", "fuselage",
];

export type ImpactClass = "leve" | "moderado" | "forte" | "catastrofico";
export type ImpactSurface = "paved" | "dirt" | "water" | "aircraft" | "structure";
export type ContactKind =
  | "gear" | "belly" | "wingtipL" | "wingtipR" | "tail" | "nose" | "sideL" | "sideR" | "top" | "unknown";

export interface ImpactInput {
  /** velocidade contra a superfície (m/s): descida no toque, fechamento na colisão */
  normalSpeed: number;
  /** velocidade ao longo da superfície (m/s): corrida/arrasto no solo, tangencial na colisão */
  tangentialSpeed: number;
  surface: ImpactSurface;
  contact: ContactKind;
  /** já estava sem trem / de barriga (agrava) */
  belly?: boolean;
  /** combustível ATUAL a bordo (kg) — manda no tamanho/probabilidade da
   *  explosão e no fogo, em QUALQUER aeronave (caça cheio ≠ Cessna seco).
   *  Omitido = assume tanque típico de caça (~2,5 t). */
  fuelKg?: number;
  /** envergadura (m) p/ dimensionar a bola de fogo; omitido = 12 */
  span?: number;
}

export interface ImpactResult {
  cls: ImpactClass;
  /** 0..1 — intensidade p/ efeitos (splash, poeira, som, tremida) */
  severity: number;
  /** só no catastrófico em terra/estrutura — água NUNCA explode */
  explode: boolean;
  /** despedaçou/amassou: inutilizável (destroço), mesmo sem explodir */
  wrecked: boolean;
  /** peças que se desprendem neste impacto */
  parts: PartId[];
  /** dano estrutural como fração do hp máximo (0..1) */
  hpFrac: number;
  /** escala do splash (0 fora d'água) */
  splash: number;
  /** peças do despedaçamento completo (forte/catastrófico); vazio fora disso */
  breakup: PartId[];
  /** intensidade do incêndio do destroço 0..1 (0 = sem fogo; água sempre 0) */
  fire: number;
  /** tamanho da bola de fogo p/ FX (unidade do fx.explosion); 0 se não explode */
  blastSize: number;
  /** velocidade efetiva do impacto (m/s) — diagnóstico/testes */
  effSpeed: number;
}

/**
 * Tamanho da bola de fogo pela energia do impacto × combustível a bordo.
 * Caça rápido e cheio = explosãozona; Cessna lento com pouco combustível
 * não vira espetáculo mesmo se algo ignitar. `effSpeed` em m/s.
 */
export function explosionSize(span: number, fuelKg: number, effSpeed: number): number {
  const fuelTerm = Math.max(0.25, Math.min(1.8, Math.sqrt(Math.max(0, fuelKg) / 3200)));
  const speedTerm = 0.7 + Math.min(110, Math.max(0, effSpeed)) / 90;
  return Math.max(14, Math.min(130, span * 3.2 * fuelTerm * speedTerm));
}

/** limiar de velocidade efetiva p/ explodir: mais combustível, limiar menor */
export function explosionThreshold(fuelKg: number, contact: ContactKind): number {
  const base = Math.max(38, Math.min(78, 72 - 13 * Math.log10(Math.max(10, fuelKg) / 100)));
  // frontal rompe tanque/linha de combustível; rolando no trem, não
  const adj = contact === "nose" ? -6 : contact === "sideL" || contact === "sideR" ? -2
    : contact === "belly" ? 4 : contact === "gear" ? 10
    : contact === "wingtipL" || contact === "wingtipR" ? 2 : 0;
  return base + adj;
}

/** incêndio do destroço: cresce com velocidade e combustível, sem exigir explosão */
export function fireIntensity(fuelKg: number, effSpeed: number): number {
  const fuelTerm = Math.max(0, Math.min(1, Math.log10(Math.max(10, fuelKg) / 10) / 2.5));
  return clamp01(0.12 + effSpeed / 110 + fuelTerm * 0.45);
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** peça(s) associada(s) ao ponto de contato, da mais provável p/ a menos */
export function partsForContact(contact: ContactKind): PartId[] {
  switch (contact) {
    case "wingtipL": case "sideL": return ["wingL", "flapL", "gearL"];
    case "wingtipR": case "sideR": return ["wingR", "flapR", "gearR"];
    case "tail": return ["elevator", "rudder"];
    case "belly": return ["gearL", "gearR", "flapL", "flapR"];
    case "gear": return ["gearL", "gearR", "gearNose"];
    case "nose": return ["cockpit", "gearNose", "fuselage"];
    case "top": return ["cockpit", "rudder", "elevator"];
    case "unknown": return ["cockpit", "wingL", "wingR"];
  }
}

/**
 * Classifica o impacto pela energia: velocidade normal manda; a
 * tangencial entra com peso menor (arrastar rápido também despedaça).
 * Limiares em m/s de velocidade efetiva — calibrados p/ caça típico:
 * toque normal ~1–3, toque duro ~5, colapso de trem ~7–9, asa no solo
 * rolando ~25+ tangencial, mergulho no terreno 60+ normal.
 */
export function classifyImpact(inp: ImpactInput): ImpactResult {
  const n = Math.abs(inp.normalSpeed);
  const t = Math.abs(inp.tangentialSpeed);
  const water = inp.surface === "water";
  // água amortece o normal mas "agarra" o tangencial (desaceleração brutal)
  // tangencial pesa pouco no trem (corrida normal não é impacto), muito
  // na barriga/ponta de asa (arrastar despedaça) e na água (agarra)
  const tWeight = water ? 0.55
    : inp.contact === "gear" ? 0.05
    : inp.belly || inp.contact === "wingtipL" || inp.contact === "wingtipR" ? 0.3 : 0.22;
  const eff = Math.hypot(water ? n * 0.9 : n, t * tWeight);
  const severity = clamp01(eff / 70);

  if (water) {
    // NUNCA explode na água. Suave: flash/splash, segue deslizando pela
    // inércia com arrasto da água e afunda devagar (sem fogo). Dependendo
    // da velocidade, a água agarra e DESFAZ a aeronave: forte/catastrófico
    // despedaça no splash (peças saem voando e caem na água).
    const cls: ImpactClass = eff < 9 ? "leve" : eff < 16 ? "moderado" : eff < 30 ? "forte" : "catastrofico";
    const breakup = cls === "forte" || cls === "catastrofico" ? [...BREAKUP_PARTS] : [];
    const parts = cls === "moderado" ? partsForContact(inp.contact).slice(0, 1) : breakup;
    return {
      cls, severity, explode: false, wrecked: true, parts,
      hpFrac: cls === "leve" ? 0.35 : cls === "moderado" ? 0.65 : 1,
      splash: clamp01(0.25 + eff / 40),
      breakup, fire: 0, blastSize: 0, effSpeed: eff,
    };
  }

  // Aeronave é FORTE, não é bomba: explodir exige impacto realmente
  // catastrófico (mergulho no terreno, colisão frontal em voo). Bater em
  // buraco/cratera rolando, arrastar asa/barriga ou pouso duro quebra
  // trem/peça e amassa — sem bola de fogo.
  const cls: ImpactClass = eff < 6.5 ? "leve" : eff < 16 ? "moderado" : eff < 45 ? "forte" : "catastrofico";
  const fuelKg = inp.fuelKg ?? 2500;
  const cand = partsForContact(inp.contact);
  // forte/catastrófico DESPEDAÇA por completo (asa, cabine, trem, cauda),
  // exploda ou não — nunca a aeronave inteira fincada como avião de papel
  const breakup = cls === "forte" || cls === "catastrofico" ? [...BREAKUP_PARTS] : [];
  const parts = cls === "moderado" ? cand.slice(0, 1) : breakup;
  // Explosão só no impacto frontal/forte CONDIZENTE com o combustível:
  // caça rápido cheio explode enorme; Cessna lento com pouco combustível
  // amassa/despedaça e pode pegar fogo, sem bola espetacular.
  const explode = cls === "catastrofico" && eff >= explosionThreshold(fuelKg, inp.contact);
  return {
    cls, severity,
    explode,
    wrecked: cls === "forte" || cls === "catastrofico",
    parts,
    hpFrac: cls === "leve" ? clamp01(0.04 + eff * 0.02)
      : cls === "moderado" ? clamp01(0.3 + eff * 0.025)
      : cls === "forte" ? clamp01(0.75 + eff * 0.01) : 1,
    splash: 0,
    breakup,
    fire: cls === "forte" || cls === "catastrofico" ? fireIntensity(fuelKg, eff)
      : cls === "moderado" ? fireIntensity(fuelKg, eff) * 0.35 : 0,
    blastSize: explode ? explosionSize(inp.span ?? 12, fuelKg, eff) : 0,
    effSpeed: eff,
  };
}

// ---------------------------------------------------------- overspeed

/** ordem em que o esforço aerodinâmico arranca peças (mais frágeis primeiro) */
export const OVERSPEED_PART_ORDER: PartId[] = ["flapR", "flapL", "rudder", "elevator", "wingR", "wingL"];

export interface OverspeedState {
  /** esforço acumulado 0..1 (1 = peça se solta) */
  stress: number;
  /** trepidação/aviso 0..1 p/ HUD/som (começa antes de quebrar) */
  warning: number;
}

/**
 * Acumula esforço estrutural por overspeed. ratio = V / Vmax estrutural.
 * Abaixo de 1,0 o esforço alivia; acima, acumula ~ (ratio−1)² — um pouco
 * acima por muito tempo também quebra ("prolongado"), muito acima quebra
 * rápido. Devolve a peça que se soltou neste passo, se alguma.
 */
export function stepOverspeed(
  st: OverspeedState, ratio: number, dt: number, lost: ReadonlySet<PartId>,
): PartId | null {
  if (ratio > 1) {
    st.stress = Math.min(1.2, st.stress + dt * (0.06 + 2.6 * (ratio - 1) ** 2 + 0.35 * (ratio - 1)));
  } else {
    st.stress = Math.max(0, st.stress - dt * 0.05);
  }
  st.warning = clamp01(Math.max(ratio > 0.97 ? (ratio - 0.97) / 0.1 : 0, st.stress * 1.15));
  if (st.stress >= 1) {
    st.stress = 0.35; // alivia depois de arrancar uma peça; continuar forçando arranca outra
    return OVERSPEED_PART_ORDER.find((p) => !lost.has(p)) ?? null;
  }
  return null;
}

// ------------------------------------------------- perda aerodinâmica

export interface AeroDamage {
  /** multiplicador de sustentação de cada semiasa (1 = íntegra) */
  liftL: number; liftR: number;
  /** autoridade do profundor / leme (1 = íntegra) */
  elevEff: number; rudEff: number;
  /** eficácia do flap de cada lado */
  flapL: number; flapR: number;
  /** CD parasita adicional (estrutura aberta/rasgada) */
  dragAdd: number;
}

/** Traduz peças perdidas p/ o modelo por pontos: asa perdida = sustentação
 *  assimétrica (rolagem p/ o lado quebrado); profundor = sem autoridade de
 *  arfagem; leme = sem guinada; flap = menos sustentação daquele lado. */
export function aeroDamage(lost: ReadonlySet<PartId>): AeroDamage {
  const d: AeroDamage = { liftL: 1, liftR: 1, elevEff: 1, rudEff: 1, flapL: 1, flapR: 1, dragAdd: 0 };
  if (lost.has("wingL")) { d.liftL = 0.22; d.flapL = 0; d.dragAdd += 0.02; }
  if (lost.has("wingR")) { d.liftR = 0.22; d.flapR = 0; d.dragAdd += 0.02; }
  if (lost.has("flapL")) { d.flapL = 0; d.liftL *= 0.93; d.dragAdd += 0.004; }
  if (lost.has("flapR")) { d.flapR = 0; d.liftR *= 0.93; d.dragAdd += 0.004; }
  if (lost.has("elevator")) { d.elevEff = 0.12; d.dragAdd += 0.006; }
  if (lost.has("rudder")) { d.rudEff = 0.15; d.dragAdd += 0.005; }
  return d;
}
