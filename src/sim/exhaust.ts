// Exaustão dinâmica calculada (Frente 3, item 1 — etapa 3).
// Módulo puro (sem three.js), testável em node:test.
//
// Princípio: simular a CAUSA, não desenhar o efeito. A temperatura de
// saída vem da classe da turbina e do regime (marcha lenta / militar /
// pós-combustão); a pluma esfria ao misturar (entrainment) com o ar
// ambiente REAL (temperatura, umidade e pressão da meteorologia no nível
// do voo); o gradiente de índice de refração é proporcional ao contraste
// de densidade pluma × ambiente (Gladstone–Dale: n−1 ∝ ρ; à mesma
// pressão, ρ_pluma/ρ_ambiente = T_ambiente/T_pluma). Daí emergem, sem
// constantes por cenário: dia frio = contraste maior; altitude/ar
// rarefeito = mais fraco; motor desligado/planando = zero; perto do
// bocal distorção forte e rápida, longe some na distância calculada.
//
// Saída: poucos parâmetros por quadro p/ o passe de heat haze que já
// existe (força, comprimento, raios, posição do pico, decaimento e
// velocidade da tremulação) — nenhum passe novo, custo ~zero.
// Antes (constantes, ainda usadas com o toggle desligado): força
// 0,22 + potência·0,75, comprimento e raio por fórmula fixa de potência.

import { saturationVaporPressureHpa, type AmbientAir } from "./condensation";

const clamp = (v: number, a: number, b: number) =>
  Math.max(a, Math.min(b, Number.isFinite(v) ? v : a));

export type ExhaustClass = "fighter" | "jet" | "bypass" | "piston";

/**
 * Temperaturas típicas de saída (°C) por classe/regime — valores de
 * referência de EGT/pluma misturada, não de uma turbina específica:
 * - fighter: turbofan de baixo bypass c/ pós-combustão (F-16/Su-35/F/A-18);
 *   PC é a temperatura da pluma atrás do bocal, bem acima do EGT seco.
 * - jet: jato sem PC e sem bypass grande (A-10/TF34).
 * - bypass: turbofan de alto bypass (737/CFM56) — a pluma já sai misturada
 *   com o ar frio do fan, bem mais fria que o núcleo.
 * - piston: escapamento de motor a pistão (C-172), fluxo pequeno.
 */
export const EXHAUST_TEMPS_C: Record<ExhaustClass, { idle: number; military: number; afterburner: number }> = {
  fighter: { idle: 420, military: 720, afterburner: 1750 },
  jet: { idle: 380, military: 680, afterburner: 680 },
  bypass: { idle: 260, military: 480, afterburner: 480 },
  piston: { idle: 380, military: 720, afterburner: 720 },
};

/** Classe da turbina a partir da ficha (vale também p/ aeronave custom). */
export function exhaustClassFor(o: {
  propeller: boolean;
  afterburner: boolean;
  spanM: number;
  thrustN: number;
}): ExhaustClass {
  if (o.propeller) return "piston";
  if (o.afterburner) return "fighter";
  if (o.spanM >= 28 || o.thrustN >= 180000) return "bypass";
  return "jet";
}

export interface ExhaustInput {
  engineOn: boolean;
  /** rotação 0..1 (0 desligado, ~0,18 marcha lenta, 1 máxima) */
  rpm: number;
  /** comando de potência do sim 0..1 (0,9 = militar seco; >0,9 = PC) */
  eng: number;
  afterburnerActive: boolean;
  propeller: boolean;
  afterburner: boolean;
  spanM: number;
  thrustN: number;
  exhaustCount: number;
  ambient: AmbientAir;
  /** densidade do ar no nível do voo (kg/m³, do airDensity do sim) */
  rhoKgM3: number;
}

export interface ExhaustPlume {
  exhaustClass: ExhaustClass;
  /** temperatura de saída calculada (°C) */
  exitTempC: number;
  /** força da distorção 0..~1,3 (alimenta uParams.z do shader) */
  strength: number;
  /** comprimento visível da pluma (m): onde ΔT cai ao limiar de mistura */
  lengthM: number;
  /** raio da pluma no bocal (m) e no fim do comprimento (m) */
  radiusM: number;
  radiusEndM: number;
  /** fração do comprimento onde a distorção atinge o pico (perto do bocal) */
  peakFrac: number;
  /** expoente do decaimento ao longo da pluma (maior = some mais rápido) */
  decay: number;
  /** velocidade da tremulação (× a calibração atual do shader) */
  speedScale: number;
}

/** ΔT (°C) abaixo do qual a refração da pluma deixa de ser visível. */
const PLUME_VISIBLE_DT_C = 90;

export function exhaustPlume(o: ExhaustInput): ExhaustPlume {
  const cls = exhaustClassFor(o);
  const temps = EXHAUST_TEMPS_C[cls];
  const amb = o.ambient;
  const tAmbK = amb.tempC + 273.15;

  // regime: spool pela rotação (partida/corte acompanham o RPM real),
  // militar seco até eng=0,9 e pós-combustão acima — mesma convenção do sim
  const spool = clamp(o.rpm / 0.18, 0, 1);
  const military = Math.pow(clamp(o.eng / 0.9, 0, 1), 0.85);
  const ab = o.afterburnerActive && cls === "fighter" ? clamp((o.eng - 0.9) / 0.1, 0, 1) : 0;
  const exitTempC = amb.tempC
    + (temps.idle - amb.tempC) * spool
    + (temps.military - temps.idle) * military * spool
    + (temps.afterburner - temps.military) * ab;
  const dT = Math.max(0, exitTempC - amb.tempC);

  // diâmetro do bocal estimado do empuxo por exaustão (pistão: escapamento)
  const thrustPer = Math.max(0, o.thrustN) / Math.max(1, o.exhaustCount);
  const diameterM = cls === "piston"
    ? 0.14
    : clamp(0.35 + Math.sqrt(thrustPer / 70000) * 0.55, 0.3, 1.7);

  // ar úmido é menos denso (ρ cai com a pressão parcial do vapor) e tem
  // cp maior (a pluma esfria um pouco mais rápido ao misturar)
  const eHpa = clamp(amb.rh01, 0, 1) * saturationVaporPressureHpa(amb.tempC);
  const rhoMoist = Math.max(0.02, o.rhoKgM3) * (1 - (0.378 * eHpa) / Math.max(50, amb.pressureHpa));
  const humidityRatio = (0.622 * eHpa) / Math.max(1, amb.pressureHpa - 0.378 * eHpa);

  // contraste de refração: ρ_ambiente·(1 − T_ambiente/T_pluma), normalizado
  // pelo militar de caça ao nível do mar a 25 °C (≈0,82 kg/m³). O fator de
  // fluxo entra porque a distorção também depende da velocidade/turbulência
  // do jato: marcha lenta tremula pouco, PC tremula forte e rápido.
  const contrast = rhoMoist * (1 - tAmbK / (exitTempC + 273.15));
  let flow = 0.22 + 0.78 * Math.pow(military, 1.3) + 0.3 * ab;
  if (cls === "piston") flow *= 0.35;
  if (cls === "bypass") flow *= 0.8;
  const running = o.engineOn && o.rpm > 0.05;
  const strength = running ? clamp((1.15 * contrast) / 0.82 * flow, 0, 1.3) : 0;

  // mistura (entrainment): ΔT no eixo cai ~ x0/(x+x0), com x0 proporcional
  // ao diâmetro e ao regime; o comprimento visível é onde ΔT cruza o
  // limiar. Ar rarefeito alonga um pouco a pluma (menos massa p/ misturar),
  // mas a força cai com ρ — altitude = mais fraco, como no real.
  const x0 = (2.6 * diameterM * (0.75 + 0.45 * military + 0.3 * ab)) / (1 + 0.9 * humidityRatio);
  const lengthM = running && dT > PLUME_VISIBLE_DT_C
    ? Math.min(18, x0 * (dT / PLUME_VISIBLE_DT_C - 1) * clamp(Math.sqrt(1.225 / Math.max(0.05, o.rhoKgM3)), 0.85, 1.5))
    : 0;

  return {
    exhaustClass: cls,
    exitTempC,
    strength,
    lengthM,
    radiusM: diameterM / 2,
    radiusEndM: diameterM / 2 + 0.085 * lengthM, // abertura do jato turbulento
    peakFrac: lengthM > 0 ? clamp((2.5 * diameterM) / lengthM, 0.08, 0.38) : 0.38,
    decay: clamp(1.6 + 0.9 * military + 0.5 * ab, 1.6, 2.9),
    speedScale: clamp(0.55 + 0.75 * military + 0.9 * ab, 0.5, 2.2),
  };
}
