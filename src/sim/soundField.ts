// Campo sonoro — Frente 5 (som das outras aeronaves + impacto + híbrido).
//
// Módulo PURO (sem THREE/Web Audio): toda a conta que decide QUEM soa,
// QUANTO soa e COM QUE TIMBRE mora aqui e é testável isolado
// (__tests__/soundField.test.ts). sound.ts só materializa nós Web Audio
// a partir destes números; engine.ts só coleta estado das aeronaves.
//
// Princípio (o mesmo das outras frentes): simular a causa. O volume de
// um 737 passando na torre não é uma constante por tipo: nasce do
// empuxo/regime, da distância (1/r com distância de referência pelo
// tamanho da fonte), da diretividade frente/trás (escape atrás, fan na
// frente), do Doppler pela velocidade radial e da absorção atmosférica
// por frequência/umidade/temperatura (o agudo morre primeiro — avião
// longe é grave, não é o mesmo som baixinho).
//
// Anti-pipoco (bug relatado em 31/12/2026, associado ao ADS-B): a
// seleção de emissores tem histerese (quem já soa ganha bônus p/ não
// ficar entrando/saindo do pool a cada quadro) e o boom sônico exige
// aproximação sustentada + cooldown longo por contato e global —
// jitter de track/velocidade do feed não vira metralhadora de pá-pá.

export interface Vec3Like { x: number; y: number; z: number }

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smooth01 = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Velocidade do som no ar (m/s) pela temperatura: c = 331,3·√(1+T/273,15). */
export function speedOfSoundMs(tempC: number): number {
  return 331.3 * Math.sqrt(Math.max(0.6, 1 + tempC / 273.15));
}

// Absorção atmosférica (dB/km) por banda, ~20 °C / 70% UR (ordem de
// grandeza da ISO 9613-1). A umidade entra como fator: ar seco absorve
// MAIS o agudo (relaxação do oxigênio) — dia seco, avião longe perde o
// brilho antes; dia úmido o agudo viaja mais. Temperatura modula leve.
const ABS_BANDS: [number, number][] = [
  [63, 0.1], [125, 0.4], [250, 1.0], [500, 1.9], [1000, 3.7],
  [2000, 9.7], [4000, 32.8], [8000, 105], [16000, 290],
];

export function airAbsorptionDbPerKm(freqHz: number, tempC: number, rh01: number): number {
  const f = clamp(freqHz, 40, 20000);
  let base = ABS_BANDS[ABS_BANDS.length - 1][1];
  for (let i = 1; i < ABS_BANDS.length; i++) {
    if (f <= ABS_BANDS[i][0]) {
      const [f0, a0] = ABS_BANDS[i - 1];
      const [f1, a1] = ABS_BANDS[i];
      const k = Math.log(f / f0) / Math.log(f1 / f0);
      base = a0 * Math.pow(a1 / a0, k);
      break;
    }
  }
  // umidade: efeito cresce com a frequência (no grave quase nada)
  const hfK = smooth01(400, 4000, f);
  const rhFactor = 1 + hfK * (0.85 - 1.15 * clamp01(rh01)); // seco ~1,85× · úmido ~0,7×
  const tempFactor = 1 + clamp((20 - tempC) / 120, -0.15, 0.3);
  return base * Math.max(0.35, rhFactor) * tempFactor;
}

/**
 * Frequência de corte efetiva (Hz) a uma distância: onde a absorção
 * acumulada chega a ~14 dB. Perto = espectro inteiro; a 3 km sobra
 * grave/médio (o rugido abafado de quem passa longe).
 */
export function absorptionCutoffHz(distM: number, tempC: number, rh01: number): number {
  const dKm = Math.max(0, distM) / 1000;
  if (dKm < 0.05) return 16000;
  let lo = 180, hi = 16000;
  for (let i = 0; i < 24; i++) {
    const mid = Math.sqrt(lo * hi);
    if (airAbsorptionDbPerKm(mid, tempC, rh01) * dKm > 14) hi = mid;
    else lo = mid;
  }
  return clamp(lo, 180, 16000);
}

/**
 * Doppler pela velocidade radial fonte↔ouvinte.
 * toSrc = direção unitária ouvinte→fonte. Aproximando sobe o tom,
 * afastando cai — a queda clássica de quem passa na torre.
 */
export function dopplerFactor(
  srcVel: Vec3Like, listenerVel: Vec3Like, toSrc: Vec3Like, tempC = 20,
): number {
  const c = speedOfSoundMs(tempC);
  const vr = (listenerVel.x - srcVel.x) * toSrc.x
    + (listenerVel.y - srcVel.y) * toSrc.y
    + (listenerVel.z - srcVel.z) * toSrc.z; // >0 aproximando
  return clamp(c / Math.max(c * 0.42, c - vr), 0.5, 1.8);
}

/**
 * Diretividade: aspect = cosseno entre (fonte→ouvinte) e o nariz da
 * aeronave (+1 ouvinte na frente, −1 atrás do escape).
 * Jato: rugido do escape domina atrás; assovio do fan domina na frente.
 * Hélice: bem mais uniforme (pás irradiam p/ os lados/frente).
 */
export function directivity(aspect: number, propeller: boolean): { roar: number; whine: number } {
  const a = clamp(aspect, -1, 1);
  if (propeller) {
    return { roar: 0.82 + 0.18 * Math.abs(a), whine: 0.55 + 0.3 * Math.max(0, a) };
  }
  return {
    roar: clamp(0.78 - 0.42 * a, 0.34, 1.22), // atrás 1,20 · lado 0,78 · frente 0,36
    whine: clamp(0.5 + 0.55 * a, 0.12, 1.05), // frente 1,05 · atrás 0,12 (mín.)
  };
}

export interface EmitterInput {
  distM: number;
  /** empuxo máximo da ficha (N) — tamanho acústico da fonte */
  thrustN: number;
  /** regime 0..1 (idle ~0,2 · militar 1) */
  eng01: number;
  afterburner?: boolean;
  propeller?: boolean;
  /** +1 ouvinte na frente do nariz · −1 atrás do escape */
  aspect: number;
  tempC?: number;
  rh01?: number;
  /** 0..1 audibilidade pelo cone de Mach (0 = som ainda não chegou) */
  coneGain?: number;
}

/**
 * Ganho linear de um emissor distante (0..~1). Distância de referência
 * cresce com √empuxo: 737 (215 kN) continua audível muito além de um
 * C172 (2,5 kN). Absorção entra como perda de banda larga (~800 Hz).
 */
export function emitterGain(o: EmitterInput): number {
  const eng = clamp01(o.eng01);
  if (eng <= 0.01) return 0;
  const ref = clamp(20 + Math.sqrt(Math.max(400, o.thrustN)) * 0.75, 34, 380);
  const distK = ref / (ref + Math.max(0, o.distM));
  const powerK = (0.22 + 0.78 * eng) * (o.afterburner ? 1.45 : 1);
  const dir = directivity(o.aspect, Boolean(o.propeller));
  const dirK = 0.72 * dir.roar + 0.28 * dir.whine;
  const absDb = airAbsorptionDbPerKm(800, o.tempC ?? 20, o.rh01 ?? 0.6) * (Math.max(0, o.distM) / 1000);
  const absK = Math.pow(10, -absDb / 20);
  return clamp(distK * powerK * dirK * absK * clamp01(o.coneGain ?? 1), 0, 1);
}

/** Abaixo disto o emissor não merece uma voz do pool (inaudível). */
export const EMITTER_MIN_SCORE = 0.012;

/**
 * Seleção do pool de emissores: as N mais audíveis, com histerese —
 * quem já está soando ganha bônus de 40% p/ não piscar entrando e
 * saindo quando duas aeronaves têm audibilidade parecida (piscar de
 * voz = pipoco). Devolve ids ordenados por audibilidade real.
 */
export function selectEmitters(
  cands: { id: string; score: number }[],
  maxVoices: number,
  activeIds: ReadonlySet<string>,
): string[] {
  return cands
    .filter((c) => c.score >= EMITTER_MIN_SCORE)
    .map((c) => ({ id: c.id, score: c.score, rank: c.score * (activeIds.has(c.id) ? 1.4 : 1) }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, Math.max(0, maxVoices))
    .sort((a, b) => b.score - a.score)
    .map((c) => c.id);
}

/** Regime do motor p/ o híbrido: amostras em loop por regime + crossfade. */
export type EngineRegime = "off" | "start" | "idle" | "military" | "ab" | "cut";

export interface RegimeWeights { idle: number; military: number; ab: number }

/**
 * Pesos de crossfade idle↔militar↔AB pelo RPM/regime (soma = 1 com
 * motor girando). É a mesma conta p/ amostra real (ganho de cada loop)
 * e p/ camada procedural (timbre acompanha o regime).
 */
export function regimeWeights(eng01: number, afterburner: boolean, engineOn: boolean, crossfade = 1): RegimeWeights {
  if (!engineOn || eng01 <= 0.015) return { idle: 0, military: 0, ab: 0 };
  // largura do crossfade (Laboratório de Áudio): 1 = padrão histórico
  const w = Math.min(2, Math.max(0.2, crossfade));
  const ab = afterburner ? smooth01(0.935 - 0.055 * w, 0.935 + 0.055 * w, eng01) : 0;
  const mil = smooth01(0.6 - 0.26 * w, 0.6 + 0.26 * w, eng01) * (1 - ab);
  return { idle: Math.max(0, 1 - mil - ab), military: mil, ab };
}

/** Pitch da amostra/procedural: RPM manda, Doppler multiplica. */
export function regimePitch(eng01: number, doppler: number): number {
  return clamp((0.72 + 0.5 * clamp01(eng01)) * doppler, 0.35, 2.2);
}

/**
 * Regime inferido p/ quem não reporta manete (NPC por fase do circuito,
 * ADS-B/multiplayer por velocidade vertical/aceleração). Não inventa
 * precisão: é a leitura física disponível — subindo = potência,
 * descendo em final = reduzido, rollout desacelerando = reverso/idle.
 */
export function phaseEngine01(phase: string): { eng01: number; reverse01: number } {
  switch (phase) {
    case "hold": return { eng01: 0.2, reverse01: 0 };
    case "lineup": return { eng01: 0.32, reverse01: 0 };
    case "takeoff": return { eng01: 0.98, reverse01: 0 };
    case "climb": case "crosswind": return { eng01: 0.88, reverse01: 0 };
    case "downwind": return { eng01: 0.55, reverse01: 0 };
    case "base": return { eng01: 0.42, reverse01: 0 };
    case "final": case "flare": return { eng01: 0.36, reverse01: 0 };
    case "rollout": return { eng01: 0.3, reverse01: 0.85 };
    case "exit": case "taxiback": return { eng01: 0.26, reverse01: 0 };
    default: return { eng01: 0.5, reverse01: 0 };
  }
}

export function inferEngine01(o: {
  onGround: boolean; speedMs: number; vsMs: number; accelMs2: number; propeller?: boolean;
}): { eng01: number; reverse01: number } {
  const { onGround, speedMs, vsMs, accelMs2 } = o;
  if (onGround) {
    if (speedMs < 3) return { eng01: 0.2, reverse01: 0 }; // idle no pátio/ponto de espera
    if (accelMs2 > 0.7 && speedMs > 18) return { eng01: 0.97, reverse01: 0 }; // corrida de decolagem
    if (accelMs2 < -0.55 && speedMs > 22 && !o.propeller) {
      return { eng01: 0.34, reverse01: clamp01((-accelMs2 - 0.4) / 1.6) }; // reverso no rollout
    }
    return { eng01: clamp(0.24 + speedMs / 220, 0.24, 0.5), reverse01: 0 }; // táxi
  }
  // voo: razão de subida e aceleração denunciam a manete
  const eng = clamp(0.52 + vsMs * 0.045 + accelMs2 * 0.09, 0.3, 0.98);
  return { eng01: eng, reverse01: 0 };
}

/**
 * Envelope do reverso após o toque (Chris: bem alto por 5 a 10 s
 * depois do pouso e depois para). Sobe com o spool (~1,2 s), segura
 * forte enquanto a velocidade é alta, e recolhe quando a aeronave
 * já desacelerou — aeronave grande segura mais tempo. Fora da
 * janela ou devagar demais, zero (táxi não tem reverso).
 */
export function reverseEnvelope(ageSec: number, speedMs: number, large01: number): number {
  if (ageSec < 0 || speedMs < 17) return 0;
  const hold = 5 + 5 * clamp01(large01); // 5 s (pequeno) .. 10 s (grande)
  const spool = smooth01(0.15, 1.35, ageSec);
  const release = 1 - smooth01(hold, hold + 2.2, ageSec);
  const speedK = smooth01(17, 34, speedMs);
  return clamp01(spool * release * (0.35 + 0.65 * speedK));
}

/** Timbre do impacto por peça/material (Frente 7: onde o tiro pegou). */
export interface ImpactTimbre {
  material: string;
  /** ressonância metálica/vítrea (Hz) */
  ringHz: number;
  /** corpo grave conduzido pelo casco (Hz) */
  bodyHz: number;
  decaySec: number;
  /** brilho 0..1 (canopy estilhaça agudo; fuselagem é baque surdo) */
  brightness: number;
}

export function impactTimbre(part: string | undefined): ImpactTimbre {
  switch (part) {
    case "canopy":
      return { material: "canopy (acrílico)", ringHz: 3400, bodyHz: 210, decaySec: 0.16, brightness: 1 };
    case "wingL": case "wingR": case "stabL": case "stabR":
      return { material: "asa (chapa fina)", ringHz: 1750, bodyHz: 130, decaySec: 0.22, brightness: 0.7 };
    case "fin": case "finL": case "finR": case "tailBoom":
      return { material: "deriva (chapa fina)", ringHz: 1950, bodyHz: 120, decaySec: 0.2, brightness: 0.65 };
    case "nacelleL": case "nacelleR": case "engine":
      return { material: "motor/nacele (metal denso)", ringHz: 980, bodyHz: 85, decaySec: 0.3, brightness: 0.45 };
    case "propeller": case "rotor":
      return { material: "hélice/rotor", ringHz: 1250, bodyHz: 100, decaySec: 0.18, brightness: 0.6 };
    case "building":
      return { material: "alvenaria", ringHz: 420, bodyHz: 65, decaySec: 0.34, brightness: 0.2 };
    default:
      return { material: "fuselagem (casco)", ringHz: 720, bodyHz: 95, decaySec: 0.26, brightness: 0.4 };
  }
}

/** Ponto de maior aproximação de um segmento a→b a um ponto (crack). */
export function closestApproach(a: Vec3Like, b: Vec3Like, p: Vec3Like): { distM: number; t: number } {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const len2 = abx * abx + aby * aby + abz * abz;
  const t = len2 < 1e-9 ? 0 : clamp01(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2);
  const dx = a.x + abx * t - p.x, dy = a.y + aby * t - p.y, dz = a.z + abz * t - p.z;
  return { distM: Math.hypot(dx, dy, dz), t };
}

/**
 * Crack do projétil supersônico passando perto (sem acertar): a onda de
 * choque da bala é um estalo seco, audível a dezenas de metros e some
 * rápido com a distância lateral. Subsônico não tem crack (só zumbido,
 * fora de escopo). Devolve intensidade 0..1.
 */
export function crackIntensity(missDistM: number, speedMs: number, tempC = 20): number {
  const mach = speedMs / speedOfSoundMs(tempC);
  if (mach <= 1.02 || missDistM > 170 || missDistM < 0.5) return 0;
  const distK = Math.pow(clamp01(1 - missDistM / 170), 1.6);
  const machK = clamp(0.55 + (mach - 1) * 0.35, 0.55, 1);
  return clamp01(distK * machK * 1.6);
}

/**
 * Anti-pipoco do boom: só dispara com aproximação SUSTENTADA (ouvinte à
 * frente por ≥1,2 s — jitter de track do ADS-B não sustenta), cooldown
 * longo por contato (45 s: a mesma aeronave não dá boom de novo na
 * mesma passagem) e cooldown global (6 s: vários contatos não viram
 * salva). Mach precisa ser claramente supersônico (>1,04).
 */
export function shouldBoom(o: {
  wasAhead: boolean; ahead: boolean; aheadForMs: number;
  nowMs: number; lastBoomAtMs: number; lastGlobalBoomAtMs: number;
  mach: number; distM: number;
}): boolean {
  return o.wasAhead && !o.ahead
    && o.aheadForMs >= 1200
    && o.mach > 1.04
    && o.distM <= 9000
    && o.nowMs - o.lastBoomAtMs > 45000
    && o.nowMs - o.lastGlobalBoomAtMs > 6000;
}
