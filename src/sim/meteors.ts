// Efemérides de meteoros — matemática pura (sem three.js), testável.
//
// Chuvas anuais principais (datas de pico, radiante J2000, ZHR e
// velocidade geocêntrica nos valores clássicos IMO/AMS), meteoros
// esporádicos de fundo e bólidos ocasionais. A taxa visível sai da
// geometria real: atividade pela data (gaussiana ao redor do pico),
// altura do radiante no céu do observador, escuridão, cobertura de
// nuvens, luar (fase × altura) e poluição luminosa estimada. O
// render (MeteorLayer em skyRender.ts) só sorteia eventos de um
// processo de Poisson com essa taxa — nada de roteiro.
//
// Cor: meteoro NÃO é branco genérico. A emissão vem do vapor do
// meteoroide e do ar ionizado: magnésio/oxigênio dão o verde
// característico, nitrogênio puxa p/ azul-violeta, sódio p/ amarelo-
// laranja e cálcio p/ violeta. Velocidade alta (Perseidas, Leonidas)
// excita mais o ar: verde-azulado intenso com núcleo quase branco;
// velocidade baixa (Draconidas, Geminidas) tende ao verde-amarelado.

import { equatorialToAltAzObs } from "./astro";

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export interface MeteorShower {
  id: string;
  name: string;
  /** pico: mês (1-12) e dia fracionário UTC aproximado */
  peakMonth: number;
  peakDay: number;
  /** largura da atividade (dias, sigma da gaussiana) */
  sigmaDays: number;
  /** radiante J2000 */
  raDeg: number;
  decDeg: number;
  /** Zenithal Hourly Rate no pico, céu escuro, radiante no zênite */
  zhr: number;
  /** velocidade geocêntrica (km/s) */
  velocityKmS: number;
  /** índice populacional (razão de brilho entre magnitudes) */
  popIndex: number;
}

/** Chuvas principais do ano (valores clássicos IMO/AMS). */
export const METEOR_SHOWERS: readonly MeteorShower[] = [
  { id: "QUA", name: "Quadrantídeas", peakMonth: 1, peakDay: 3.5, sigmaDays: 1.2, raDeg: 230, decDeg: 49.5, zhr: 110, velocityKmS: 41, popIndex: 2.1 },
  { id: "ACE", name: "Alfa Centaurídeas", peakMonth: 2, peakDay: 8, sigmaDays: 3, raDeg: 210, decDeg: -59, zhr: 6, velocityKmS: 58, popIndex: 2.0 },
  { id: "GNO", name: "Gama Normídeas", peakMonth: 3, peakDay: 14, sigmaDays: 3, raDeg: 239, decDeg: -50, zhr: 6, velocityKmS: 56, popIndex: 2.4 },
  { id: "LYR", name: "Lirídeas", peakMonth: 4, peakDay: 22.5, sigmaDays: 1.6, raDeg: 271, decDeg: 34, zhr: 18, velocityKmS: 49, popIndex: 2.1 },
  { id: "ETA", name: "Eta Aquarídeas", peakMonth: 5, peakDay: 6, sigmaDays: 4, raDeg: 338, decDeg: -1, zhr: 50, velocityKmS: 66, popIndex: 2.4 },
  { id: "SDA", name: "Delta Aquarídeas do Sul", peakMonth: 7, peakDay: 30, sigmaDays: 5, raDeg: 340, decDeg: -16, zhr: 25, velocityKmS: 41, popIndex: 3.2 },
  { id: "PER", name: "Perseidas", peakMonth: 8, peakDay: 12.7, sigmaDays: 3.2, raDeg: 48, decDeg: 58, zhr: 100, velocityKmS: 59, popIndex: 2.2 },
  { id: "DRA", name: "Draconídeas", peakMonth: 10, peakDay: 8.5, sigmaDays: 1.0, raDeg: 262, decDeg: 54, zhr: 10, velocityKmS: 20, popIndex: 2.6 },
  { id: "ORI", name: "Orionídeas", peakMonth: 10, peakDay: 21, sigmaDays: 4, raDeg: 95, decDeg: 16, zhr: 20, velocityKmS: 66, popIndex: 2.5 },
  { id: "LEO", name: "Leonídeas", peakMonth: 11, peakDay: 17.5, sigmaDays: 1.8, raDeg: 152, decDeg: 22, zhr: 15, velocityKmS: 71, popIndex: 2.5 },
  { id: "PHO", name: "Fenicídeas", peakMonth: 12, peakDay: 6, sigmaDays: 1.5, raDeg: 15, decDeg: -53, zhr: 5, velocityKmS: 18, popIndex: 2.8 },
  { id: "GEM", name: "Geminídeas", peakMonth: 12, peakDay: 14.3, sigmaDays: 2.6, raDeg: 112, decDeg: 33, zhr: 150, velocityKmS: 35, popIndex: 2.6 },
  { id: "URS", name: "Ursídeas", peakMonth: 12, peakDay: 22.5, sigmaDays: 1.5, raDeg: 217, decDeg: 76, zhr: 10, velocityKmS: 33, popIndex: 3.0 },
];

/** Esporádicos: fundo permanente, céu escuro, ~10/hora. */
export const SPORADIC_ZHR = 10;
export const SPORADIC_POP_INDEX = 3.0;

const DAY_MS = 86400000;

/** Atividade 0..1 da chuva na data (gaussiana ao redor do pico anual). */
export function showerActivity(sh: MeteorShower, ms: number): number {
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  let best = 0;
  for (const y of [year - 1, year, year + 1]) {
    const peak = Date.UTC(y, sh.peakMonth - 1, 1) + (sh.peakDay - 1) * DAY_MS;
    const dtDays = (ms - peak) / DAY_MS;
    best = Math.max(best, Math.exp(-0.5 * (dtDays / sh.sigmaDays) ** 2));
  }
  return best;
}

export interface MeteorSkyInput {
  ms: number;
  latDeg: number;
  lonDeg: number;
  observerAltM: number;
  /** 0 = dia, 1 = noite fechada (mesmo dark do mundo) */
  dark01: number;
  /** cobertura de nuvens efetiva 0..1 (acima do teto já descontada) */
  cloud01: number;
  /** fração iluminada da Lua 0..1 e altura dela (graus) */
  moonIllum: number;
  moonAltDeg: number;
  /** poluição luminosa estimada 0..1 (0 = céu rural escuro) */
  lightPollution01: number;
}

/**
 * Fração dos meteoros que o olho realmente pega nas condições dadas:
 * escuridão (crepúsculo mata os fracos), nuvens, luar e poluição
 * luminosa sobem a magnitude limite e cortam a contagem pelo índice
 * populacional — Lua cheia alta ou cidade grande deixam só os
 * brilhantes (e o bólido, que atravessa quase tudo).
 */
export function meteorVisibility(o: MeteorSkyInput, popIndex = 2.5): number {
  const dark = smooth(0.25, 0.95, clamp01(o.dark01));
  const cloud = 1 - clamp01(o.cloud01) ** 1.3;
  // luar: fase × altura; Lua cheia no alto apaga ~2,5 magnitudes
  const moonK = clamp01(o.moonIllum) * smooth(-2, 35, o.moonAltDeg);
  const moonMagLoss = 2.5 * moonK ** 1.4;
  // poluição luminosa: cidade apaga até ~3 magnitudes perto do solo;
  // subir acima da camada urbana recupera boa parte
  const altK = Math.exp(-Math.max(0, o.observerAltM) / 3500);
  const pollutionMagLoss = 3.0 * clamp01(o.lightPollution01) * (0.25 + 0.75 * altK);
  const magLoss = moonMagLoss + pollutionMagLoss;
  const countK = Math.pow(Math.max(1.4, popIndex), -magLoss);
  return clamp01(dark * cloud * countK);
}

export interface ShowerRate {
  shower: MeteorShower;
  activity: number;
  radiantAltDeg: number;
  radiantAzDeg: number;
  radiantVec: [number, number, number];
  /** meteoros visíveis/hora desta chuva, nas condições dadas */
  ratePerHour: number;
}

export interface MeteorRates {
  showers: ShowerRate[];
  sporadicPerHour: number;
  totalPerHour: number;
  /** chuva dominante agora (maior taxa), ou null se só esporádicos */
  dominant: ShowerRate | null;
  visibility: number;
}

/** Taxas visíveis/hora por chuva + esporádicos, p/ data/local/condições. */
export function meteorRates(o: MeteorSkyInput): MeteorRates {
  const showers: ShowerRate[] = [];
  let total = 0;
  let dominant: ShowerRate | null = null;
  for (const sh of METEOR_SHOWERS) {
    const activity = showerActivity(sh, o.ms);
    if (activity < 0.004) continue;
    const rad = equatorialToAltAzObs(sh.raDeg, sh.decDeg, o.ms, o.latDeg, o.lonDeg, o.observerAltM);
    // taxa ∝ seno da altura do radiante (ZHR é definido no zênite);
    // radiante abaixo do horizonte = nada (só earthgrazers raros, fora)
    const sinAlt = Math.sin(Math.max(0, rad.altDeg) * Math.PI / 180);
    const vis = meteorVisibility(o, sh.popIndex);
    const rate = sh.zhr * activity * Math.pow(sinAlt, 1.15) * vis;
    const entry: ShowerRate = {
      shower: sh, activity,
      radiantAltDeg: rad.altDeg, radiantAzDeg: rad.azDeg, radiantVec: rad.vec,
      ratePerHour: rate,
    };
    showers.push(entry);
    total += rate;
    if (rate > 0.4 && (!dominant || rate > dominant.ratePerHour)) dominant = entry;
  }
  const visibility = meteorVisibility(o, SPORADIC_POP_INDEX);
  // esporádicos rendem mais depois da meia-noite local (lado da Terra
  // voltado p/ o movimento orbital): fator pela hora sideral local
  // aproximado pela longitude do ápice — simplificado: pico ~6h local.
  const localHour = ((o.ms / 3600000 + o.lonDeg / 15) % 24 + 24) % 24;
  const apexK = 0.55 + 0.45 * Math.cos((localHour - 6) * Math.PI / 12);
  const sporadic = SPORADIC_ZHR * apexK * visibility;
  total += sporadic;
  return { showers, sporadicPerHour: sporadic, totalPerHour: total, dominant, visibility };
}

export type MeteorKind = "shower" | "sporadic" | "bolide";

/** Probabilidade de um evento sorteado ser bólido (mag ≤ −4). */
export const BOLIDE_PROBABILITY = 0.008;

export interface MeteorColor {
  /** cor do rastro (verde-azulada característica, varia c/ composição) */
  trail: [number, number, number];
  /** cor da cabeça (mais quente/branca, mas tingida — nunca branco puro) */
  head: [number, number, number];
  composition: "magnesio" | "oxigenio" | "sodio" | "calcio" | "nitrogenio";
}

/**
 * Cor pela composição dominante + velocidade. `r` 0..1 sorteia a
 * composição; velocidade alta puxa p/ verde-azulado elétrico,
 * baixa p/ verde-amarelado. Bólido satura o verde-azulado.
 */
export function meteorColor(velocityKmS: number, r: number, bolide = false): MeteorColor {
  const fast = clamp01((velocityKmS - 25) / 45); // 25→0, 70→1
  let composition: MeteorColor["composition"];
  let trail: [number, number, number];
  if (r < 0.42) { composition = "magnesio"; trail = [0.30, 1.00, 0.62]; }
  else if (r < 0.68) { composition = "oxigenio"; trail = [0.25, 0.95, 0.55]; }
  else if (r < 0.84) { composition = "nitrogenio"; trail = [0.35, 0.75, 1.00]; }
  else if (r < 0.94) { composition = "sodio"; trail = [1.00, 0.72, 0.28]; }
  else { composition = "calcio"; trail = [0.62, 0.45, 1.00]; }
  // velocidade mistura p/ o verde-azulado do ar ionizado
  const ion: [number, number, number] = [0.30, 1.00, 0.78];
  const mixK = 0.25 + 0.55 * fast + (bolide ? 0.25 : 0);
  trail = [
    trail[0] + (ion[0] - trail[0]) * Math.min(0.9, mixK),
    trail[1] + (ion[1] - trail[1]) * Math.min(0.9, mixK),
    trail[2] + (ion[2] - trail[2]) * Math.min(0.9, mixK),
  ];
  // cabeça: núcleo quente tingido pela mesma cor
  const head: [number, number, number] = [
    clamp01(0.75 + 0.25 * trail[0]),
    clamp01(0.85 + 0.15 * trail[1]),
    clamp01(0.70 + 0.30 * trail[2]),
  ];
  return { trail, head, composition };
}

/** Magnitude sorteada pela distribuição do índice populacional. */
export function meteorMagnitude(popIndex: number, r: number, bolide = false): number {
  if (bolide) return -4 - 4 * Math.pow(clamp01(r), 1.6); // −4 .. −8
  // P(mag > m) cai por popIndex a cada magnitude; teto visual ~+5
  const u = clamp01(r);
  const mag = 5.2 + Math.log(Math.max(1e-6, 1 - u)) / Math.log(Math.max(1.4, popIndex));
  return clamp(mag, -3.5, 5.2);
}

/** Duração aparente (s) e comprimento angular (graus) pela velocidade. */
export function meteorKinematics(velocityKmS: number, bolide = false): {
  durationSec: number; arcDeg: number; trainSec: number;
} {
  const v = clamp(velocityKmS, 11, 72);
  const durationSec = bolide ? 1.4 + v / 55 : 0.35 + v / 75;
  const arcDeg = bolide ? 22 + v * 0.55 : 7 + v * 0.34;
  // rastro persistente (train): só brilhantes/bólidos deixam fita que
  // fica segundos derivando depois que a cabeça apaga
  const trainSec = bolide ? 3.5 + v / 18 : 0;
  return { durationSec, arcDeg, trainSec };
}
