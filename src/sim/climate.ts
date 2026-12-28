// Clima simulado (hangar), QNH/altímetro, marcas de velocidade e boom sônico
// — módulo puro (sem three.js), testável em node:test.
// O clima REAL continua sendo o padrão; o simulado só entra quando o piloto
// escolhe no hangar (preset pronto ou controle manual completo).

import type { Weather } from "./weather";

export type SimCloudKind = "none" | "cumulus" | "stratus" | "cirrus" | "cb" | "mixed";
export type SimPresetId = "limpo" | "nublado" | "chuva" | "tempestade" | "granizo" | "furacao" | "neve" | "neblina";

export interface SimWeatherSettings {
  /** preset de origem; mexer em qualquer parâmetro vira "custom" (personalizado) */
  preset: SimPresetId | "custom";
  windKt: number; // velocidade do vento de superfície
  windDir: number; // de onde sopra (graus verdadeiros)
  gustKt: number; // rajada (pico)
  turbulence: number; // 0..1 turbulência atmosférica extra
  cloudKind: SimCloudKind;
  cloudCover: number; // 0..1 (1 = overcast, céu todo coberto)
  cloudBaseM: number; // base das nuvens (m AGL)
  cloudTopM: number; // topo estimado (m AGL)
  rainMmH: number; // chuva mm/h (0 = sem chuva)
  hail: number; // 0..1 intensidade do granizo
  lightning: boolean;
  lightningPerMin: number; // descargas por minuto (frequência)
  visKm: number; // visibilidade / haze
  tempC: number;
  qnh: number; // pressão ao nível do mar (hPa)
  snowCmH: number; // neve cm/h
}

export const SIM_PRESETS: { id: SimPresetId; label: string; settings: Omit<SimWeatherSettings, "preset"> }[] = [
  { id: "limpo", label: "Céu limpo", settings: { windKt: 6, windDir: 90, gustKt: 9, turbulence: 0.05, cloudKind: "cumulus", cloudCover: 0.08, cloudBaseM: 1800, cloudTopM: 2600, rainMmH: 0, hail: 0, lightning: false, lightningPerMin: 0, visKm: 40, tempC: 26, qnh: 1016, snowCmH: 0 } },
  { id: "nublado", label: "Nublado (overcast)", settings: { windKt: 10, windDir: 140, gustKt: 15, turbulence: 0.15, cloudKind: "stratus", cloudCover: 1, cloudBaseM: 700, cloudTopM: 1600, rainMmH: 0, hail: 0, lightning: false, lightningPerMin: 0, visKm: 12, tempC: 21, qnh: 1010, snowCmH: 0 } },
  { id: "chuva", label: "Chuva", settings: { windKt: 14, windDir: 160, gustKt: 22, turbulence: 0.3, cloudKind: "stratus", cloudCover: 0.95, cloudBaseM: 500, cloudTopM: 2200, rainMmH: 8, hail: 0, lightning: false, lightningPerMin: 0, visKm: 5, tempC: 20, qnh: 1004, snowCmH: 0 } },
  { id: "tempestade", label: "Tempestade c/ raios", settings: { windKt: 22, windDir: 200, gustKt: 38, turbulence: 0.75, cloudKind: "cb", cloudCover: 0.9, cloudBaseM: 800, cloudTopM: 9000, rainMmH: 25, hail: 0.25, lightning: true, lightningPerMin: 6, visKm: 4, tempC: 24, qnh: 998, snowCmH: 0 } },
  { id: "granizo", label: "Granizo", settings: { windKt: 18, windDir: 210, gustKt: 32, turbulence: 0.65, cloudKind: "cb", cloudCover: 0.92, cloudBaseM: 900, cloudTopM: 8500, rainMmH: 14, hail: 1, lightning: true, lightningPerMin: 4, visKm: 3.5, tempC: 18, qnh: 1000, snowCmH: 0 } },
  { id: "furacao", label: "Furacão / vento forte", settings: { windKt: 72, windDir: 120, gustKt: 98, turbulence: 1, cloudKind: "cb", cloudCover: 1, cloudBaseM: 350, cloudTopM: 11000, rainMmH: 45, hail: 0.3, lightning: true, lightningPerMin: 3, visKm: 1.8, tempC: 27, qnh: 962, snowCmH: 0 } },
  { id: "neve", label: "Neve", settings: { windKt: 12, windDir: 300, gustKt: 19, turbulence: 0.25, cloudKind: "stratus", cloudCover: 0.97, cloudBaseM: 450, cloudTopM: 1800, rainMmH: 0, hail: 0, lightning: false, lightningPerMin: 0, visKm: 2.5, tempC: -3, qnh: 1008, snowCmH: 3 } },
  { id: "neblina", label: "Neblina", settings: { windKt: 3, windDir: 80, gustKt: 5, turbulence: 0.05, cloudKind: "stratus", cloudCover: 1, cloudBaseM: 90, cloudTopM: 420, rainMmH: 0, hail: 0, lightning: false, lightningPerMin: 0, visKm: 0.45, tempC: 17, qnh: 1018, snowCmH: 0 } },
];

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, Number.isFinite(v) ? v : a));
const KINDS: SimCloudKind[] = ["none", "cumulus", "stratus", "cirrus", "cb", "mixed"];

/** Normaliza qualquer objeto (prefs antigas/corrompidas) p/ configurações sãs. */
export function normalizeSimWeather(raw: unknown): SimWeatherSettings {
  const base = SIM_PRESETS[0].settings;
  const o = (raw && typeof raw === "object" ? raw : {}) as Partial<SimWeatherSettings>;
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const preset = SIM_PRESETS.some((p) => p.id === o.preset) ? (o.preset as SimPresetId) : "custom";
  const cloudBaseM = clamp(num(o.cloudBaseM, base.cloudBaseM), 30, 6000);
  return {
    preset,
    windKt: clamp(num(o.windKt, base.windKt), 0, 120),
    windDir: ((Math.round(num(o.windDir, base.windDir)) % 360) + 360) % 360,
    gustKt: clamp(num(o.gustKt, base.gustKt), 0, 150),
    turbulence: clamp(num(o.turbulence, base.turbulence), 0, 1),
    cloudKind: KINDS.includes(o.cloudKind as SimCloudKind) ? (o.cloudKind as SimCloudKind) : base.cloudKind,
    cloudCover: clamp(num(o.cloudCover, base.cloudCover), 0, 1),
    cloudBaseM,
    cloudTopM: clamp(num(o.cloudTopM, base.cloudTopM), cloudBaseM + 80, 14000),
    rainMmH: clamp(num(o.rainMmH, base.rainMmH), 0, 80),
    hail: clamp(num(o.hail, base.hail), 0, 1),
    lightning: o.lightning === true,
    lightningPerMin: clamp(num(o.lightningPerMin, base.lightningPerMin), 0, 30),
    visKm: clamp(num(o.visKm, base.visKm), 0.1, 60),
    tempC: clamp(num(o.tempC, base.tempC), -40, 48),
    qnh: clamp(num(o.qnh, base.qnh), 920, 1060),
    snowCmH: clamp(num(o.snowCmH, base.snowCmH), 0, 12),
  };
}

export function applySimPreset(id: SimPresetId): SimWeatherSettings {
  const p = SIM_PRESETS.find((x) => x.id === id) ?? SIM_PRESETS[0];
  return normalizeSimWeather({ ...p.settings, preset: p.id });
}

/** Mexer num parâmetro manual transforma o preset em "personalizado". */
export function editSimWeather(s: SimWeatherSettings, patch: Partial<SimWeatherSettings>): SimWeatherSettings {
  return normalizeSimWeather({ ...s, ...patch, preset: "custom" });
}

const KT_TO_MS = 0.514444;

/** Converte as configurações do hangar na meteorologia que a simulação consome. */
export function simWeatherToWeather(sIn: SimWeatherSettings): Weather {
  const s = normalizeSimWeather(sIn);
  const thunder = s.lightning && s.lightningPerMin > 0;
  const code = thunder ? (s.hail > 0.4 ? 99 : 95)
    : s.snowCmH > 0.05 ? 73
    : s.visKm < 1 ? 45
    : s.rainMmH >= 7.6 ? 65
    : s.rainMmH >= 2.5 ? 63
    : s.rainMmH > 0.05 ? 61
    : s.cloudCover >= 0.9 ? 3
    : s.cloudCover >= 0.45 ? 2
    : s.cloudCover >= 0.12 ? 1 : 0;
  const summary = s.preset !== "custom"
    ? (SIM_PRESETS.find((p) => p.id === s.preset)?.label ?? "Clima simulado")
    : thunder ? "Tempestade (simulado)"
    : s.hail > 0.05 ? "Granizo (simulado)"
    : s.snowCmH > 0.05 ? "Neve (simulado)"
    : s.rainMmH > 0.05 ? "Chuva (simulado)"
    : s.visKm < 1 ? "Neblina (simulado)"
    : s.cloudCover >= 0.97 ? "Overcast (simulado)"
    : s.cloudCover >= 0.45 ? "Nublado (simulado)" : "Céu limpo (simulado)";
  // umidade coerente com chuva/neblina (alimenta base de nuvem e vapor)
  const humidity = clamp(42 + s.cloudCover * 38 + Math.min(18, s.rainMmH) + (s.visKm < 1.5 ? 14 : 0), 15, 100);
  return {
    tempC: s.tempC,
    pressureHpa: s.qnh,
    humidity,
    cloud: s.cloudKind === "none" ? 0 : s.cloudCover,
    precip: s.rainMmH,
    snow: s.snowCmH,
    code,
    windMs: s.windKt * KT_TO_MS,
    windDir: s.windDir,
    gustMs: Math.max(s.windKt, s.gustKt) * KT_TO_MS,
    visM: s.visKm * 1000,
    thunder,
    cloudBaseM: s.cloudBaseM,
    summary,
    source: "simulated",
    observed: "",
    hail: s.hail,
    lightningPerMin: thunder ? s.lightningPerMin : 0,
    turbulence: s.turbulence,
    cloudKind: s.cloudKind,
    cloudTopM: s.cloudTopM,
  };
}

// ------------------------------------------------------------------ QNH
/** Pés de erro de indicação por hPa de diferença (perto do nível do mar). */
export const FT_PER_HPA = 28;

/**
 * Altitude INDICADA pelo altímetro (ft): com o QNH ajustado igual ao do
 * ambiente, indica a altitude verdadeira; cada hPa a mais no ajuste sobe a
 * indicação ~28 ft (e vice-versa) — o erro clássico de QNH errado.
 */
export function indicatedAltFt(trueAltFt: number, ambientQnh: number, setQnh: number): number {
  return trueAltFt + (setQnh - ambientQnh) * FT_PER_HPA;
}
export const clampQnhSet = (v: number) => Math.max(850, Math.min(1080, Math.round(v)));

// ------------------------------------------------------- marcas de velocidade
export interface SpeedMarks { vsKt: number; vrKt: number; vneKt: number }
const MS_TO_KT = 1.94384;

/**
 * Marcas da fita/painel (kt IAS): Vs pela configuração (massa, flap, G),
 * Vr = 1,1·Vs (rotação), Vne = limite estrutural do modelo em IAS na
 * densidade atual. Trem baixado adiciona ~2% ao Vs (arrasto/configuração).
 */
export function speedMarksKt(o: {
  stallSpeedMs: number; massKg: number; refMassKg: number;
  flaps: number; gearDown: boolean; gForce: number;
  maxSpeedMs: number; sigma: number;
}): SpeedMarks {
  const massK = Math.sqrt(Math.max(0.2, o.massKg / Math.max(1, o.refMassKg)));
  const flapK = 1 / Math.sqrt(1 + 0.28 * clamp(o.flaps, 0, 1));
  const gK = Math.sqrt(Math.max(1, Math.abs(o.gForce)));
  const gearK = o.gearDown ? 1.02 : 1;
  const vsKt = o.stallSpeedMs * MS_TO_KT * massK * flapK * gK * gearK;
  return {
    vsKt,
    vrKt: vsKt * 1.1,
    vneKt: o.maxSpeedMs * MS_TO_KT * Math.sqrt(clamp(o.sigma, 0.02, 1.2)) * 0.97,
  };
}

// ------------------------------------------------------------- boom sônico
export const SPEED_OF_SOUND = 343; // m/s (referência pedida p/ atrasos)

/** Atraso do som/boom até o ouvinte: distância / 343 (300 m ≈ 0,87 s). */
export const boomDelaySec = (distM: number) => Math.max(0, distM) / SPEED_OF_SOUND;

/**
 * O som da aeronave já alcançou o ouvinte? Subsônico: sim. Supersônico:
 * só dentro do cone de Mach (atrás da aeronave) — na frente/lado, silêncio
 * até o cone passar (é o boom). `rel` = ouvinte − aeronave; `vel` = velocidade.
 */
export function machConeAudible(mach: number, rel: { x: number; y: number; z: number }, vel: { x: number; y: number; z: number }): boolean {
  if (mach <= 1) return true;
  const vLen = Math.hypot(vel.x, vel.y, vel.z);
  const rLen = Math.hypot(rel.x, rel.y, rel.z);
  if (vLen < 1 || rLen < 1) return true;
  // cosseno do ângulo entre o eixo de trás (−vel) e o ouvinte
  const cosBack = -(rel.x * vel.x + rel.y * vel.y + rel.z * vel.z) / (rLen * vLen);
  const cosMu = Math.cos(Math.asin(1 / mach)); // semiângulo do cone
  return cosBack >= cosMu;
}

/** Intensidade do cone de vapor (Prandtl–Glauert): pico perto de Mach 1. */
export function vaporConeStrength(mach: number, humidity01: number): number {
  if (mach < 0.82 || mach > 1.3) return 0;
  const bell = Math.exp(-Math.pow((mach - 0.99) / 0.075, 2));
  const tail = mach > 1.02 ? Math.max(0, 1 - (mach - 1.02) / 0.25) * 0.35 : 0;
  return clamp(Math.max(bell, tail) * (0.35 + 0.65 * clamp(humidity01, 0, 1)), 0, 1);
}

/** Envelope de um flash de raio (pulsos que se dispersam), t em segundos. */
export function lightningEnvelope(tSec: number): number {
  if (tSec < 0 || tSec > 1.1) return 0;
  const pulse = (c: number, w: number, a: number) => a * Math.exp(-Math.pow((tSec - c) / w, 2));
  return clamp(pulse(0.03, 0.035, 1) + pulse(0.16, 0.05, 0.75) + pulse(0.34, 0.08, 0.55) + pulse(0.62, 0.14, 0.32), 0, 1.25);
}

/** Distância à frente p/ posicionar a câmera flyby: velocidade × tempo de
    aproximação pedido (o mesmo tempo é esperado depois da passagem). */
export function flybyAheadM(speedMs: number, seconds: number): number {
  const sec = clamp(seconds, 2, 10);
  return Math.max(160, Math.max(0, speedMs) * sec);
}
export const clampFlybySeconds = (v: number) => clamp(Number.isFinite(v) ? v : 3, 2, 10);
