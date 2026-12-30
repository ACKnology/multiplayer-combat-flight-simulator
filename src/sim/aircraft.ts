export type PanelType = "mfd" | "steam" | "glass";
export type WeaponKind = "cannon" | "bomb" | "missileIR" | "missileRAD";

export interface AircraftSpec {
  id: string;
  name: string;
  short: string;
  role: string;
  nation: string;
  panel: PanelType;
  afterburner: boolean;
  fixedGear: boolean;
  // dimensões reais (m)
  length: number;
  span: number;
  gearHeight: number; // origem do modelo → solo com trem baixado
  cockpit: [number, number]; // [y, z] olho do piloto
  hp: number; // integridade estrutural
  // física (SI)
  mass: number; // massa de referência (kg)
  dryMass: number; // massa operacional sem combustível nem armamento (kg)
  fuelKg: number; // capacidade interna de combustível (kg)
  wingArea: number;
  thrust: number;
  abThrust: number;
  maxSpeed: number;
  stallSpeed: number;
  pitchRate: number;
  rollRate: number;
  yawRate: number;
  turnCoupling: number;
  gLimit: number;
  loadout: { cannon: number; bomb: number; missileIR: number; missileRAD: number };
  gunsight: boolean;
  cd0: number;
  aStall: number;
  stab: number;
  rollStab: number;
  tailStrike: number;
  propeller: boolean;
  supersonic: boolean;
  cm: { flare: number; chaff: number };
  topKmh: number;
  ceilingFt: number;
  stats: { speed: number; agility: number; firepower: number; armor: number };
  colors: { body: number; accent: number; canopy: number };
  desc: string;
  scale: number; // fator de tamanho p/ câmera (comprimento / 15 m)
}

interface Phys {
  dryMass: number;
  fuelKg: number;
  cd0: number; // arrasto parasita
  aStall: number; // ângulo de ataque de estol (rad)
  stab: number; // estabilidade estática (tendência a compensar o ângulo de ataque)
  rollStab: number; // estabilidade lateral (diedro)
  tailStrike: number; // ângulo máximo de atitude com o trem no solo (rad)
  propeller: boolean;
  supersonic: boolean;
  cm: { flare: number; chaff: number }; // contramedidas
}

const PHYS: Record<string, Phys> = {
  f16: { dryMass: 8600, fuelKg: 3200, cd0: 0.022, aStall: 0.42, stab: 0.9, rollStab: 0, tailStrike: 0.28, propeller: false, supersonic: true, cm: { flare: 60, chaff: 60 } },
  a10: { dryMass: 11320, fuelKg: 4900, cd0: 0.031, aStall: 0.37, stab: 1.0, rollStab: 0.05, tailStrike: 0.24, propeller: false, supersonic: false, cm: { flare: 120, chaff: 120 } },
  su35: { dryMass: 18400, fuelKg: 11500, cd0: 0.023, aStall: 0.46, stab: 0.9, rollStab: 0, tailStrike: 0.28, propeller: false, supersonic: true, cm: { flare: 96, chaff: 96 } },
  fa18: { dryMass: 14550, fuelKg: 6530, cd0: 0.024, aStall: 0.45, stab: 0.9, rollStab: 0, tailStrike: 0.28, propeller: false, supersonic: true, cm: { flare: 60, chaff: 60 } },
  c172: { dryMass: 900, fuelKg: 160, cd0: 0.032, aStall: 0.3, stab: 1.3, rollStab: 0.25, tailStrike: 0.24, propeller: true, supersonic: false, cm: { flare: 0, chaff: 0 } },
  b737: { dryMass: 55000, fuelKg: 16500, cd0: 0.023, aStall: 0.27, stab: 0.85, rollStab: 0.12, tailStrike: 0.15, propeller: false, supersonic: false, cm: { flare: 0, chaff: 0 } },
};

type Base = Omit<AircraftSpec, "scale" | keyof Phys>;
const mk = (a: Base): AircraftSpec => ({ ...a, ...PHYS[a.id], scale: a.length / 15 });

export const AIRCRAFT: AircraftSpec[] = [
  mk({
    id: "f16", name: "F-16C Fighting Falcon", short: "F-16C", role: "Caça multirole", nation: "EUA",
    panel: "mfd", afterburner: true, fixedGear: false,
    length: 15.06, span: 9.96, gearHeight: 1.75, cockpit: [0.95, -3.4], hp: 110,
    mass: 9500, wingArea: 28, thrust: 76000, abThrust: 129000, maxSpeed: 600, stallSpeed: 62,
    pitchRate: 1.15, rollRate: 3.4, yawRate: 0.55, turnCoupling: 2.4, gLimit: 9,
    loadout: { cannon: 511, bomb: 6, missileIR: 4, missileRAD: 2 }, gunsight: true,
    topKmh: 2178, ceilingFt: 50000,
    stats: { speed: 92, agility: 95, firepower: 80, armor: 45 },
    colors: { body: 0x8d99a6, accent: 0x4a5663, canopy: 0xd9b64a },
    desc: "Fly-by-wire lendário, relação empuxo-peso brutal. O canivete suíço da USAF — dogfight e ataque ao solo com o mesmo sorriso.",
  }),
  mk({
    id: "a10", name: "A-10C Thunderbolt II", short: "A-10C", role: "Ataque ao solo (CAS)", nation: "EUA",
    panel: "mfd", afterburner: false, fixedGear: false,
    length: 16.26, span: 17.53, gearHeight: 1.85, cockpit: [1.15, -5.2], hp: 260,
    mass: 14000, wingArea: 47, thrust: 80000, abThrust: 80000, maxSpeed: 200, stallSpeed: 52,
    pitchRate: 0.75, rollRate: 1.9, yawRate: 0.6, turnCoupling: 2.0, gLimit: 6.5,
    loadout: { cannon: 1174, bomb: 8, missileIR: 2, missileRAD: 4 }, gunsight: true,
    topKmh: 706, ceilingFt: 45000,
    stats: { speed: 35, agility: 55, firepower: 100, armor: 95 },
    colors: { body: 0x5f6b5a, accent: 0x3c4439, canopy: 0x9fb8c8 },
    desc: "O Warthog. Banheira de titânio, GAU-8 Avenger de 30 mm que faz BRRRT e cauda dupla que volta para casa em pedaços. Lento, feio e imortal.",
  }),
  mk({
    id: "su35", name: "Su-35S Flanker-E", short: "SU-35S", role: "Superioridade aérea", nation: "Rússia",
    panel: "mfd", afterburner: true, fixedGear: false,
    length: 21.9, span: 15.3, gearHeight: 2.25, cockpit: [1.2, -6.0], hp: 150,
    mass: 19000, wingArea: 62, thrust: 172000, abThrust: 284000, maxSpeed: 690, stallSpeed: 58,
    pitchRate: 1.3, rollRate: 3.0, yawRate: 0.7, turnCoupling: 2.6, gLimit: 9,
    loadout: { cannon: 150, bomb: 6, missileIR: 6, missileRAD: 2 }, gunsight: true,
    topKmh: 2500, ceilingFt: 59000,
    stats: { speed: 100, agility: 98, firepower: 85, armor: 60 },
    colors: { body: 0x7d8fa6, accent: 0x3c5a84, canopy: 0xc7a94f },
    desc: "Empuxo vetorial 3D, manobra Pugachev e mísseis R-73. O ápice da família Flanker — dança no ar onde outros estolam.",
  }),
  mk({
    id: "fa18", name: "F/A-18E Super Hornet", short: "F/A-18E", role: "Caça embarcado", nation: "EUA",
    panel: "mfd", afterburner: true, fixedGear: false,
    length: 18.31, span: 13.62, gearHeight: 2.05, cockpit: [1.1, -5.0], hp: 140,
    mass: 14500, wingArea: 46, thrust: 124000, abThrust: 196000, maxSpeed: 530, stallSpeed: 56,
    pitchRate: 1.05, rollRate: 2.8, yawRate: 0.6, turnCoupling: 2.3, gLimit: 7.5,
    loadout: { cannon: 412, bomb: 6, missileIR: 4, missileRAD: 4 }, gunsight: true,
    topKmh: 1915, ceilingFt: 50000,
    stats: { speed: 82, agility: 86, firepower: 88, armor: 58 },
    colors: { body: 0x7a8794, accent: 0x343f4a, canopy: 0xcf9f3e },
    desc: "O Rhino da Marinha. Alto ângulo de ataque impressionante, carga bélica de porta-aviões e trem de pouso feito para pancada.",
  }),
  mk({
    id: "c172", name: "Cessna 172 Skyhawk", short: "C-172", role: "Aviação geral", nation: "EUA",
    panel: "steam", afterburner: false, fixedGear: true,
    length: 8.28, span: 11.0, gearHeight: 1.3, cockpit: [0.55, -0.6], hp: 55,
    mass: 1050, wingArea: 16, thrust: 2550, abThrust: 2550, maxSpeed: 72, stallSpeed: 25,
    pitchRate: 0.6, rollRate: 1.2, yawRate: 0.5, turnCoupling: 1.6, gLimit: 3.8,
    loadout: { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0 }, gunsight: false,
    topKmh: 226, ceilingFt: 13500,
    stats: { speed: 12, agility: 30, firepower: 0, armor: 10 },
    colors: { body: 0xeceae3, accent: 0xb03a2e, canopy: 0x5d7a8c },
    desc: "O avião mais produzido da história. Six-pack analógico, trem fixo, cheiro de avgas e o circuito de tráfego perfeito para aprender a falar com a torre.",
  }),
  mk({
    id: "b737", name: "Boeing 737-800", short: "B738", role: "Linha aérea", nation: "EUA",
    panel: "glass", afterburner: false, fixedGear: false,
    length: 39.5, span: 35.8, gearHeight: 2.95, cockpit: [1.0, -17.4], hp: 220,
    mass: 62000, wingArea: 125, thrust: 215000, abThrust: 215000, maxSpeed: 260, stallSpeed: 70,
    pitchRate: 0.35, rollRate: 0.7, yawRate: 0.25, turnCoupling: 1.3, gLimit: 2.5,
    loadout: { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0 }, gunsight: false,
    topKmh: 842, ceilingFt: 41000,
    stats: { speed: 55, agility: 15, firepower: 0, armor: 70 },
    colors: { body: 0xf1f3f5, accent: 0x1f5fa8, canopy: 0x1a2530 },
    desc: "Glass cockpit, 189 passageiros imaginários e responsabilidade enorme. Voe o circuito como os profissionais — e escute a torre.",
  }),
];

/**
 * Aeronaves NOVAS criadas pelo usuário no Inspector (sem correspondente
 * procedural): os parâmetros vivem no banco (tabela custom_aircraft) e são
 * registrados aqui em runtime quando o catálogo é lido, para hangar, voo e
 * tráfego resolverem a spec pelo mesmo `byId`.
 */
export interface CustomAircraftParams {
  name: string;
  short: string;
  role?: string;
  nation?: string;
  panel?: PanelType;
  afterburner?: boolean;
  fixedGear?: boolean;
  length?: number;
  span?: number;
  gearHeight?: number;
  cockpit?: [number, number];
  /** integridade estrutural / armadura da fuselagem */
  hp?: number;
  mass?: number;
  dryMass?: number;
  /** capacidade do tanque (kg de combustível) */
  fuelKg?: number;
  wingArea?: number;
  thrust?: number;
  abThrust?: number;
  maxSpeed?: number;
  stallSpeed?: number;
  pitchRate?: number;
  rollRate?: number;
  yawRate?: number;
  turnCoupling?: number;
  gLimit?: number;
  loadout?: { cannon: number; bomb: number; missileIR: number; missileRAD: number };
  gunsight?: boolean;
  cd0?: number;
  aStall?: number;
  stab?: number;
  rollStab?: number;
  tailStrike?: number;
  propeller?: boolean;
  supersonic?: boolean;
  cm?: { flare: number; chaff: number };
  topKmh?: number;
  ceilingFt?: number;
  stats?: { speed: number; agility: number; firepower: number; armor: number };
  colors?: { body: number; accent: number; canopy: number };
  desc?: string;
}

const CUSTOM_SPECS = new Map<string, AircraftSpec>();

/** Monta a spec completa de uma aeronave nova a partir dos parâmetros salvos (padrões de caça leve). */
export function specFromCustom(id: string, c: CustomAircraftParams): AircraftSpec {
  const length = c.length ?? 15;
  const span = c.span ?? 10;
  const thrust = c.thrust ?? 80000;
  const abThrust = Math.max(c.abThrust ?? thrust, thrust);
  const maxSpeed = c.maxSpeed ?? 500;
  // Guardrails p/ spec custom razoável voar como o avião que ela declara:
  // pós-combustão/supersônico inferidos quando os números dizem isso (antes
  // o padrão era subsônico sem AB e o arrasto de onda travava um F-15 a
  // ~260 m/s), área alar coerente com as dimensões e cd0 sem exagero.
  const afterburner = c.afterburner ?? abThrust > thrust * 1.15;
  const supersonic = c.supersonic ?? (maxSpeed > 340 || afterburner);
  // COERÊNCIA massa × área alar × estol: custom pesado herdando área/
  // massa de referência de caça leve (ex.: F-15 de 22 t com os 28 m² e
  // 9,5 t do F-16) voava com carga alar absurda e o profundor "travava"
  // em ~2G — não era articulação do Inspector, era sustentação que não
  // existia. A área efetiva sobe até a que o estol DECLARADO exige p/ a
  // massa real (CL~1,9), com teto de 2,5× a declarada; quem declara
  // estol alto (carga alar alta de propósito) mantém a área dele.
  const dryMass = c.dryMass ?? 8000;
  const fuelKg = c.fuelKg ?? 3000;
  const stallSpeed = c.stallSpeed ?? 55;
  const loadout = c.loadout ?? { cannon: 300, bomb: 4, missileIR: 4, missileRAD: 2 };
  const weaponsKg = loadout.bomb * 230 + loadout.missileIR * 88 + loadout.missileRAD * 155 + loadout.cannon * 0.28;
  const totalKg = dryMass + fuelKg + weaponsKg;
  const areaForStall = (2 * totalKg * 9.81) / (1.225 * stallSpeed ** 2 * 1.9);
  const declaredArea = Math.max(c.wingArea ?? 30, length * span * 0.11);
  const wingArea = Math.max(declaredArea, Math.min(areaForStall, declaredArea * 2.5));
  // massa de referência (calibra o CLmax) coerente com a massa real
  const mass = Math.max(c.mass ?? 10000, dryMass + fuelKg * 0.5);
  return {
    id,
    name: c.name || id,
    short: c.short || c.name || id,
    role: c.role ?? "Personalizada",
    nation: c.nation ?? "—",
    panel: c.panel ?? "mfd",
    afterburner,
    fixedGear: c.fixedGear ?? false,
    length,
    span,
    gearHeight: c.gearHeight ?? 1.8,
    cockpit: c.cockpit ?? [1, -length / 4],
    hp: c.hp ?? 120,
    mass,
    dryMass,
    fuelKg,
    wingArea,
    thrust,
    abThrust,
    maxSpeed,
    stallSpeed,
    pitchRate: c.pitchRate ?? (afterburner || supersonic ? 1.1 : 1.0),
    rollRate: c.rollRate ?? 3.0,
    yawRate: c.yawRate ?? 0.55,
    turnCoupling: c.turnCoupling ?? 2.2,
    gLimit: c.gLimit ?? (afterburner || supersonic ? 9 : 8),
    loadout,
    gunsight: c.gunsight ?? true,
    cd0: Math.min(c.cd0 ?? 0.024, 0.034),
    aStall: c.aStall ?? 0.42,
    stab: c.stab ?? 0.9,
    rollStab: c.rollStab ?? 0,
    tailStrike: c.tailStrike ?? 0.26,
    propeller: c.propeller ?? false,
    supersonic,
    cm: c.cm ?? { flare: 60, chaff: 60 },
    topKmh: c.topKmh ?? Math.round((c.maxSpeed ?? 500) * 3.6),
    // teto coerente com o desempenho declarado: caça com pós-combustão,
    // supersônico e empuxo/peso alto não nasce com teto de 45-50 mil ft
    // herdado de outra ficha (F-15C: 65.000 ft); teto salvo alto é mantido
    ceilingFt: Math.max(
      c.ceilingFt ?? 45000,
      afterburner && supersonic && maxSpeed >= 480 && abThrust / (totalKg * 9.81) > 0.75 ? 60000 : 0,
    ),
    stats: c.stats ?? { speed: 70, agility: 70, firepower: 60, armor: 50 },
    colors: c.colors ?? { body: 0x8d99a6, accent: 0x4a5663, canopy: 0xd9b64a },
    desc: c.desc ?? "Aeronave personalizada criada no Inspector.",
    scale: length / 15,
  };
}

export function registerCustomSpecs(list: { id: string; params: CustomAircraftParams }[]): AircraftSpec[] {
  CUSTOM_SPECS.clear();
  for (const c of list) CUSTOM_SPECS.set(c.id, specFromCustom(c.id, c.params));
  return [...CUSTOM_SPECS.values()];
}
export const customSpecs = (): AircraftSpec[] => [...CUSTOM_SPECS.values()];
export const isCustomId = (id: string) => id.startsWith("custom-");

export const byId = (id: string) => CUSTOM_SPECS.get(id) ?? AIRCRAFT.find((a) => a.id === id) ?? AIRCRAFT[0];

/** Peso instantâneo em kg = massa operacional + combustível + armamento carregado */
export function computeMassKg(
  spec: AircraftSpec,
  fuelFrac: number,
  ammo: { cannon: number; bomb: number; missileIR: number; missileRAD: number }
): { totalKg: number; fuelKg: number; weaponsKg: number } {
  const fuelKg = spec.fuelKg * Math.max(0, Math.min(1, fuelFrac));
  const weaponsKg =
    ammo.bomb * 230 +
    ammo.missileIR * 88 +
    ammo.missileRAD * 155 +
    ammo.cannon * 0.28;
  return { totalKg: spec.dryMass + fuelKg + weaponsKg, fuelKg, weaponsKg };
}

/**
 * Consumo de combustível (kg/s).
 * Arcade: ritmo de gameplay de sempre (fração do tanque/s) — caça esvazia
 * em ~15–19 min de cruzeiro, ~5 min em pós-combustão.
 * Realista (arcade desligado): fluxo pelo empuxo real via TSFC típico —
 * jato seco ~0,85 kg/(kgf·h), pós-combustão ~2,1, hélice ~0,45 — mais um
 * piso de marcha lenta proporcional ao tamanho do tanque. Ex.: F-16
 * (3.200 kg) cruzeiro ~15 kN ≈ 0,36 kg/s ≈ 2,5 h; militar seco cheio
 * ≈ 29 min; pós-combustão cheia ≈ 7 min (como no real).
 */
export function fuelFlowKgPerSec(
  spec: Pick<AircraftSpec, "fuelKg" | "propeller">,
  o: { thrustN: number; afterburner: boolean; throttle: number; rpmFrac: number; arcade: boolean }
): number {
  const rpm = Math.max(0, Math.min(1, o.rpmFrac));
  if (rpm <= 0) return 0;
  if (o.arcade) {
    return spec.fuelKg * (0.00035 + o.throttle * 0.0009 + (o.afterburner ? 0.0022 : 0)) * rpm;
  }
  const tsfc = spec.propeller ? 0.45 : o.afterburner ? 2.1 : 0.85; // kg/(kgf·h)
  const byThrust = (Math.max(0, o.thrustN) / 9.81) * (tsfc / 3600);
  const idleFloor = spec.fuelKg * 0.000025 * rpm; // F-16 ≈ 0,08 kg/s parado
  return Math.max(byThrust, idleFloor);
}

export const WEAPON_LABEL: Record<WeaponKind, string> = {
  cannon: "CANHÃO",
  bomb: "BOMBA MK-82",
  missileIR: "MÍSSIL IR (CALOR)",
  missileRAD: "MÍSSIL GUIADO RÁDIO",
};