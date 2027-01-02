// Fundação atmosférica física (Frente 2, fase 1 — etapa 4 de 30/12/2026).
// Módulo puro (sem three.js), testável em node:test.
//
// Princípio: UMA atmosfera calculada servindo para tudo — cor do disco
// solar, degradê do céu, luz ambiente, airlight (a cor do ar iluminado na
// direção da vista, no lugar do fog de cena) e extinção de aeronaves/
// luzes/estrelas distantes saem das mesmas contas, não de estilos soltos.
//
// Modelo (analítico + LUT, nunca raymarching pesado):
// - Densidade do ar por altitude: perfil exponencial (altura de escala
//   ~8,5-9 km p/ moléculas; ~1,2 km p/ aerossóis/Mie, que vivem na camada
//   limite), ancorado na temperatura/pressão REAIS de superfície quando
//   há meteorologia (sem dado real, ISA).
// - Extinção entre observador e objeto: integra o coeficiente de
//   extinção ao longo do segmento (amostras), por canal RGB:
//   Rayleigh (λ^-4, azul some primeiro) + Mie (aerossóis, turbidez
//   derivada de visibilidade/umidade/precipitação) + ozônio (banda de
//   Chappuis, absorve verde/amarelo — o azul profundo do crepúsculo).
//   Transmitância T = exp(-τ). Objeto distante: cor = cor*T + airlight*(1-T).
// - Cor do Sol: transmitância da coluna inclinada (massa de ar de
//   Kasten–Young corrigida pela pressão na altitude do observador)
//   aplicada ao espectro solar — amanhecer/entardecer avermelham porque
//   o caminho longo remove azul/verde, não por gradiente de cena.
//   LUT pré-computada por elevação do Sol (quantizada pelos parâmetros
//   meteorológicos) p/ custo ~zero por quadro.
// - Céu/airlight: espalhamento simples aproximado — Rayleigh (fase
//   1+cos²θ) + Mie (Henyey–Greenstein g≈0,76, brilho p/ frente perto do
//   Sol), saturando com a profundidade óptica do caminho; subindo, a
//   coluna acima afina e o zênite escurece p/ azul profundo/preto
//   emergindo da densidade, enquanto o horizonte (caminho longo na
//   camada baixa) segue claro.
//
// Meteorologia do observador: helpers puros p/ decidir quando buscar
// (/api/weather já aceita lat/lon), cache por célula geográfica e
// interpolação suave entre leituras (sem salto visual).

const clamp = (v: number, a: number, b: number) =>
  Math.max(a, Math.min(b, Number.isFinite(v) ? v : a));
const D2R = Math.PI / 180;

export type Rgb = [number, number, number];

/** Parâmetros de entrada vindos da meteorologia (real ou preset simulado). */
export interface AtmosphereParams {
  /** temperatura de superfície (°C) */
  tempC: number;
  /** pressão ao nível do mar / QNH (hPa) */
  pressureHpa: number;
  /** umidade relativa de superfície 0..100 (%) */
  humidity: number;
  /** visibilidade meteorológica (m); <=0 = desconhecida (estima da umidade) */
  visM: number;
  /** precipitação (mm/h) — entra na turbidez e prepara a ótica futura */
  precipMmH: number;
  /** cobertura de nuvens 0..1 (sombra/cinza; não muda a extinção do ar limpo) */
  cloud01: number;
}

export const ISA_ATMOSPHERE: AtmosphereParams = {
  tempC: 15, pressureHpa: 1013.25, humidity: 50, visM: 24000, precipMmH: 0, cloud01: 0,
};

/** Extrai os parâmetros da meteorologia do simulador (mesma fonte da etapa 3). */
export function atmosphereParamsFromWeather(w: {
  tempC: number; pressureHpa: number; humidity: number; visM: number;
  precip: number; snow?: number; cloud: number;
}): AtmosphereParams {
  return {
    tempC: clamp(w.tempC, -60, 55),
    pressureHpa: clamp(w.pressureHpa, 900, 1080),
    humidity: clamp(w.humidity, 0, 100),
    visM: clamp(w.visM, 0, 100000),
    precipMmH: clamp(Math.max(w.precip, (w.snow ?? 0) * 0.7), 0, 60),
    cloud01: clamp(w.cloud, 0, 1),
  };
}

// ------------------------------------------------------------ densidade
/** Altura de escala molecular (m): cresce com a temperatura da coluna. */
export function scaleHeightM(p: AtmosphereParams): number {
  const tK = clamp(p.tempC, -40, 45) + 273.15 - 22; // temperatura média da coluna
  return clamp((287.05 * tK) / 9.80665 + 700, 7400, 9800);
}

/** Altura de escala dos aerossóis (Mie): camada limite, ~1,2 km. */
export const AEROSOL_SCALE_HEIGHT_M = 1200;

/**
 * Densidade relativa do ar (1 = ISA ao nível do mar) na altitude MSL,
 * integrando o perfil padrão ancorado em T/P reais de superfície:
 * ρ/ρ0 = (P/P0)·(T0/Tsup)·exp(-h/H). Acima de ~30 km tende a zero.
 */
export function relativeDensity(altMslM: number, p: AtmosphereParams): number {
  const h = clamp(altMslM, -500, 60000);
  const surface = (clamp(p.pressureHpa, 900, 1080) / 1013.25) *
    (288.15 / (clamp(p.tempC, -60, 55) + 273.15));
  return surface * Math.exp(-Math.max(0, h) / scaleHeightM(p));
}

/** Densidade absoluta (kg/m³) — coerente com airDensity de weather.ts. */
export function airDensityKgM3(altMslM: number, p: AtmosphereParams): number {
  return 1.225 * relativeDensity(altMslM, p);
}

/** Coluna de ar acima do observador (fração da coluna total ao nível do mar). */
export function columnAbove(altMslM: number, p: AtmosphereParams): number {
  return Math.exp(-Math.max(0, clamp(altMslM, 0, 60000)) / scaleHeightM(p));
}

// ------------------------------------------------------------ turbidez
// Coeficientes de extinção ao nível do mar (1/m), por canal R/G/B
// (λ ≈ 650/550/450 nm). Rayleigh: τ vertical ≈ 0,046/0,092/0,20 sobre
// H≈8,5 km. Ozônio (Chappuis): pico no verde-amarelo, τ≈0,01-0,03.
const BETA_RAYLEIGH: Rgb = [5.4e-6, 1.08e-5, 2.35e-5];
const BETA_OZONE: Rgb = [0.5e-6, 1.4e-6, 0.3e-6]; // camada alta (~25 km)
const OZONE_PEAK_M = 25000;
const OZONE_WIDTH_M = 9000;
/** expoente de Ångström dos aerossóis (Mie ~ λ^-1,3) */
const ANGSTROM = 1.3;
const LAMBDA_NM: Rgb = [650, 550, 450];

/**
 * Coeficiente de extinção Mie de superfície (1/m) derivado da
 * visibilidade (Koschmieder: β = 3,912/vis, contraste de 2%), descontado
 * o Rayleigh; sem visibilidade, estima do crescimento higroscópico com a
 * umidade; precipitação soma gotas ao caminho. Poeira/umidade entram
 * porque já estão embutidas na visibilidade observada.
 */
export function mieBetaSurface(p: AtmosphereParams): number {
  let beta: number;
  if (p.visM > 0) {
    // A visibilidade do modelo satura em ~24 km (teto do Open-Meteo): perto
    // do teto ela é um PISO ("pelo menos isso"), não a medida — tratar ao
    // pé da letra faria todo dia limpo virar névoa. Calibração suave:
    // vis baixa (nevoeiro, confiável) ~integral; vis no teto ~0,35x.
    const vis = clamp(p.visM, 80, 100000);
    const calib = 0.35 + 0.65 * Math.exp(-vis / 3000);
    beta = Math.max(0, 3.912 / vis - BETA_RAYLEIGH[1]) * calib;
  } else {
    const rh = clamp(p.humidity, 0, 100) / 100;
    // crescimento higroscópico ~1/(1-RH): ar seco limpo -> névoa úmida
    beta = 1.6e-5 * (0.35 + 1.9 * Math.pow(rh, 3) / Math.max(0.06, 1.02 - rh) * 0.32);
  }
  // chuva/neve no caminho: gotas extinguem (prepara a ótica da fase 6)
  beta += clamp(p.precipMmH, 0, 60) * 6e-6;
  return clamp(beta, 2e-6, 0.02);
}

/** Turbidez de Linke aproximada (1 = Rayleigh puro; dia limpo ~2-3, névoa >6). */
export function linkeTurbidity(p: AtmosphereParams): number {
  return 1 + mieBetaSurface(p) / BETA_RAYLEIGH[1];
}

/** β de extinção total por canal na altitude dada (1/m). */
export function extinctionBetaAt(altMslM: number, p: AtmosphereParams): Rgb {
  const h = Math.max(0, clamp(altMslM, 0, 60000));
  const mol = relativeDensity(h, p);
  const aer = Math.exp(-h / AEROSOL_SCALE_HEIGHT_M);
  const mie0 = mieBetaSurface(p);
  const oz = Math.exp(-Math.pow((h - OZONE_PEAK_M) / OZONE_WIDTH_M, 2));
  return [0, 1, 2].map((i) =>
    BETA_RAYLEIGH[i] * mol +
    mie0 * Math.pow(550 / LAMBDA_NM[i], ANGSTROM) * aer +
    BETA_OZONE[i] * oz,
  ) as Rgb;
}

// ------------------------------------------------- extinção observador->objeto
export interface SegmentExtinction {
  /** profundidade óptica por canal ao longo do segmento */
  tau: Rgb;
  /** transmitância por canal 0..1 (fração da luz do objeto que chega) */
  transmittance: Rgb;
  /** transmitância luminosa (verde, referência visual) */
  luminance: number;
  distanceM: number;
}

/**
 * Extinção entre observador e objeto integrando β ao longo do segmento
 * (8 amostras — dezenas de objetos por quadro, custo desprezível).
 * Altitudes em m MSL; distância é a do segmento 3D.
 */
export function segmentExtinction(
  observerAltMslM: number, objectAltMslM: number, distanceM: number,
  p: AtmosphereParams, samples = 8,
): SegmentExtinction {
  const d = clamp(distanceM, 0, 400000);
  const tau: Rgb = [0, 0, 0];
  if (d > 0) {
    const n = Math.max(2, Math.min(24, Math.round(samples)));
    for (let i = 0; i < n; i++) {
      const f = (i + 0.5) / n;
      const alt = observerAltMslM + (objectAltMslM - observerAltMslM) * f;
      const beta = extinctionBetaAt(alt, p);
      for (let c = 0; c < 3; c++) tau[c] += beta[c] * (d / n);
    }
  }
  const t = tau.map((v) => Math.exp(-v)) as Rgb;
  return { tau, transmittance: t, luminance: t[1], distanceM: d };
}

/** Mistura a cor do objeto com o airlight pela transmitância do caminho. */
export function applyAirlight(objectRgb: Rgb, airlightRgb: Rgb, t: Rgb): Rgb {
  return [0, 1, 2].map((i) => objectRgb[i] * t[i] + airlightRgb[i] * (1 - t[i])) as Rgb;
}

/**
 * Densidade equivalente p/ THREE.FogExp2 (T=exp(-(d·ρ)²)) casando a
 * transmitância física na distância de referência (aérea: ~12 km); perto
 * fica mais claro que o físico (jogabilidade), longe converge ao airlight.
 */
export function fogExp2Density(p: AtmosphereParams, observerAltMslM = 0, refDistanceM = 12000): number {
  const beta = extinctionBetaAt(observerAltMslM, p)[1];
  return clamp(Math.sqrt(beta / Math.max(1000, refDistanceM)), 4e-6, 0.004);
}

// ------------------------------------------------------------ cor do Sol
/** Massa de ar relativa (Kasten–Young), corrigida pela pressão local. */
export function airMass(sunElevDeg: number, observerAltMslM: number, p: AtmosphereParams): number {
  const el = clamp(sunElevDeg, -2, 90);
  const zenith = (90 - el) * D2R;
  const m0 = 1 / (Math.cos(zenith) + 0.50572 * Math.pow(96.07995 - (90 - el), -1.6364));
  // coluna acima do observador: em altitude o caminho encurta de verdade
  return clamp(m0, 0.2, 45) * columnAbove(observerAltMslM, p) *
    (clamp(p.pressureHpa, 900, 1080) / 1013.25);
}

export interface SunColor {
  /** RGB linear 0..1 do disco solar (já extinto pela atmosfera) */
  rgb: Rgb;
  /** brilho relativo (luminância da transmitância, 0..1) */
  intensity: number;
  airMass: number;
}

/**
 * Cor do Sol calculada: espectro solar (levemente quente) × transmitância
 * da coluna inclinada (Rayleigh+Mie+ozônio integrados na vertical × massa
 * de ar). Sol alto = branco-quente; 5° = dourado; 0° = laranja/vermelho
 * escuro; em altitude o mesmo Sol baixo avermelha bem menos.
 */
export function sunColor(sunElevDeg: number, observerAltMslM: number, p: AtmosphereParams): SunColor {
  const m = airMass(sunElevDeg, observerAltMslM, p);
  const h = Math.max(0, observerAltMslM);
  const mie0 = mieBetaSurface(p);
  // profundidade óptica vertical da coluna ACIMA do observador
  const tauV: Rgb = [0, 1, 2].map((i) =>
    BETA_RAYLEIGH[i] * scaleHeightM(p) * columnAbove(h, p) * relativeDensity(0, p) +
    mie0 * Math.pow(550 / LAMBDA_NM[i], ANGSTROM) * AEROSOL_SCALE_HEIGHT_M *
      Math.exp(-h / AEROSOL_SCALE_HEIGHT_M) +
    BETA_OZONE[i] * OZONE_WIDTH_M * Math.sqrt(Math.PI) *
      (h < OZONE_PEAK_M ? 1 : Math.exp(-Math.pow((h - OZONE_PEAK_M) / OZONE_WIDTH_M, 2))),
  ) as Rgb;
  const solar: Rgb = [1.0, 0.96, 0.90]; // espectro no topo da atmosfera
  const rgb = solar.map((s, i) => s * Math.exp(-tauV[i] * m)) as Rgb;
  const intensity = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  return { rgb, intensity: clamp(intensity, 0, 1), airMass: m };
}

// LUT da cor do Sol por elevação (-2°..90°, passo 0,5°), reconstruída só
// quando os parâmetros meteorológicos quantizados mudam.
const LUT_STEP = 0.5, LUT_MIN = -2, LUT_N = Math.round((90 - LUT_MIN) / LUT_STEP) + 1;
let lutKey = "";
let lutAltM = -1;
let lut: SunColor[] = [];
export function sunColorLut(sunElevDeg: number, observerAltMslM: number, p: AtmosphereParams): SunColor {
  const key = [Math.round(p.tempC / 4), Math.round(p.pressureHpa / 8),
    Math.round(mieBetaSurface(p) * 1e6)].join("/");
  const altQ = Math.round(clamp(observerAltMslM, 0, 20000) / 500) * 500;
  if (key !== lutKey || altQ !== lutAltM) {
    lutKey = key; lutAltM = altQ;
    lut = Array.from({ length: LUT_N }, (_, i) => sunColor(LUT_MIN + i * LUT_STEP, altQ, p));
  }
  const x = clamp((clamp(sunElevDeg, LUT_MIN, 90) - LUT_MIN) / LUT_STEP, 0, LUT_N - 1.001);
  const i = Math.floor(x), f = x - i;
  const a = lut[i], b = lut[Math.min(LUT_N - 1, i + 1)];
  return {
    rgb: [0, 1, 2].map((c) => a.rgb[c] + (b.rgb[c] - a.rgb[c]) * f) as Rgb,
    intensity: a.intensity + (b.intensity - a.intensity) * f,
    airMass: a.airMass + (b.airMass - a.airMass) * f,
  };
}

// ------------------------------------------------------------ céu / airlight
export interface SkyRadiance {
  /** cor do céu no zênite (RGB linear) */
  zenith: Rgb;
  /** cor do céu no horizonte, direção média (RGB linear) */
  horizon: Rgb;
  /** airlight p/ névoa/objetos distantes (horizonte na direção da vista) */
  airlight: Rgb;
  /** luz ambiente coerente (hemisfério): céu de cima */
  ambientSky: Rgb;
  /** luz ambiente do solo (reflexão média) */
  ambientGround: Rgb;
}

const rayleighPhase = (cosT: number) => 0.75 * (1 + cosT * cosT);
function miePhase(cosT: number, g = 0.76) {
  const d = 1 + g * g - 2 * g * cosT;
  return (1 - g * g) / Math.pow(Math.max(0.02, d), 1.5);
}

/**
 * Radiância do céu por espalhamento simples aproximado. viewSinAlt:
 * direção da vista (-1..1); sunCos: cosseno vista×Sol. A cor emerge de:
 * luz do Sol já extinta × (Rayleigh azul + Mie branco p/ frente) ×
 * saturação do caminho (1-exp(-τ)) — horizonte claro, zênite azul que
 * escurece com a altitude do observador, crepúsculo avermelhado do lado
 * do Sol e azul profundo (ozônio) do lado oposto.
 */
export function skyRadiance(
  viewSinAlt: number, sunCos: number, sunElevDeg: number,
  observerAltMslM: number, p: AtmosphereParams,
): SkyRadiance {
  const sun = sunColorLut(sunElevDeg, observerAltMslM, p);
  const daylight = clamp((sunElevDeg + 7) / 13, 0, 1); // crepúsculo civil
  const col = columnAbove(observerAltMslM, p);
  const mie0 = mieBetaSurface(p);
  const tauRayV: Rgb = BETA_RAYLEIGH.map((b) => b * scaleHeightM(p) * col) as Rgb;
  const tauMieV = mie0 * AEROSOL_SCALE_HEIGHT_M * Math.exp(-Math.max(0, observerAltMslM) / AEROSOL_SCALE_HEIGHT_M);

  // Olhando p/ o horizonte de bem alto, o caminho DESCE p/ o ar denso
  // de baixo: a coluna efetiva é a de uma altitude bem menor que a do
  // observador (senão a faixa do horizonte escurece e o azul some a
  // 42 mil pés — relato do Chris sobre Cabo Frio). Zênite usa a coluna
  // verdadeira (escurece subindo, como na vida real).
  const colHorizon = columnAbove(observerAltMslM * 0.28, p);
  const tauRayH: Rgb = BETA_RAYLEIGH.map((b) => b * scaleHeightM(p) * colHorizon) as Rgb;
  const tauMieH = mie0 * AEROSOL_SCALE_HEIGHT_M * Math.exp(-Math.max(0, observerAltMslM * 0.28) / AEROSOL_SCALE_HEIGHT_M);
  const radiance = (sinAlt: number, cosT: number, horizonPath = false): Rgb => {
    const tauRay = horizonPath ? tauRayH : tauRayV;
    const tauMie = horizonPath ? tauMieH : tauMieV;
    const up = clamp(sinAlt, 0.012, 1);
    // caminho relativo da vista (horizonte atravessa ~20-30x o zênite)
    const path = 1 / (up + 0.12) * 0.35 + 0.65;
    const pr = rayleighPhase(cosT) / 1.5;
    const pm = Math.min(6, miePhase(cosT)) / 6;
    return [0, 1, 2].map((i) => {
      // Rayleigh (azul, fase suave) + Mie (branco, p/ frente perto do Sol)
      const tauR = tauRay[i] * (0.35 + pr) * path;
      const tauM = tauMie * Math.pow(550 / LAMBDA_NM[i], ANGSTROM) * (0.10 + 1.5 * pm) * path;
      const inscatter = (1 - Math.exp(-tauR * 2.0)) + 0.55 * (1 - Math.exp(-tauM * 2.2));
      // luz que ilumina o ar ao longo do caminho: menos extinta que o disco
      // (o espalhamento acontece no caminho, não só no fim dele) + resíduo
      // crepuscular azul (ozônio/Rayleigh do terminador)
      const illum = Math.pow(Math.max(0.0001, sun.rgb[i]), 0.30) * clamp(Math.pow(sun.intensity, 0.25) * 1.2, 0, 1)
        + Math.pow(1 - daylight, 2) * [0.02, 0.04, 0.10][i] * col;
      return illum * inscatter * (0.14 + 0.86 * daylight) * 1.9;
    }) as Rgb;
  };

  const zenith = radiance(1, clamp(Math.sin(clamp(sunElevDeg, -90, 90) * D2R), -1, 1));
  const horizon = radiance(0.02, 0, true); // direção média (perpendicular ao Sol)
  const airlight = radiance(clamp(viewSinAlt, 0.005, 1), clamp(sunCos, -1, 1));
  const ambientSky = zenith.map((v, i) => v * 0.75 + horizon[i] * 0.45) as Rgb;
  const ambientGround = horizon.map((v) => v * 0.32 * (0.25 + 0.75 * daylight)) as Rgb;
  // cobertura fecha o céu p/ cinza iluminado (sombra da nuvem no ambiente)
  if (p.cloud01 > 0) {
    const gray = (0.05 + 0.5 * daylight) * (1 - 0.35 * p.cloud01);
    const mix = (c: Rgb, k: number): Rgb => c.map((v) => v + (gray - v) * k) as Rgb;
    const k = p.cloud01 >= 0.97 ? 1 : p.cloud01 * 0.85;
    return {
      zenith: mix(zenith, k), horizon: mix(horizon, k), airlight: mix(airlight, k),
      ambientSky: ambientSky.map((v) => v * (1 - 0.3 * p.cloud01)) as Rgb,
      ambientGround,
    };
  }
  return { zenith, horizon, airlight, ambientSky, ambientGround };
}

/**
 * Extinção de astro (estrela/planeta/Lua) na direção dada: transmitância
 * da coluna inclinada acima do observador — perto do horizonte some e
 * avermelha pela mesma conta do Sol.
 */
export function celestialTransmittance(sinAlt: number, observerAltMslM: number, p: AtmosphereParams): Rgb {
  const elevDeg = Math.asin(clamp(sinAlt, -1, 1)) / D2R;
  if (elevDeg <= -0.5) return [0, 0, 0];
  const m = airMass(Math.max(0, elevDeg), observerAltMslM, p);
  const h = Math.max(0, observerAltMslM);
  const mie0 = mieBetaSurface(p);
  return [0, 1, 2].map((i) => Math.exp(-m * (
    BETA_RAYLEIGH[i] * scaleHeightM(p) * columnAbove(h, p) +
    mie0 * Math.pow(550 / LAMBDA_NM[i], ANGSTROM) * AEROSOL_SCALE_HEIGHT_M * Math.exp(-h / AEROSOL_SCALE_HEIGHT_M) +
    BETA_OZONE[i] * OZONE_WIDTH_M * Math.sqrt(Math.PI) * 0.8
  ))) as Rgb;
}

// ------------------------------------------- meteorologia do observador
export interface ObserverFix { lat: number; lon: number; atMs: number }
export const OBSERVER_WX_MIN_MOVE_M = 20000; // buscar só após ~20 km
export const OBSERVER_WX_MAX_AGE_MS = 10 * 60 * 1000; // ou ~10 min
export const OBSERVER_WX_CHECK_MS = 45000; // verificar a cada ~45 s

export function haversineM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = (bLat - aLat) * D2R, dLon = (bLon - aLon) * D2R;
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * D2R) * Math.cos(bLat * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Deve buscar meteorologia nova p/ o observador? (distância OU idade) */
export function shouldRefetchObserverWeather(
  last: ObserverFix | null, lat: number, lon: number, nowMs: number,
): boolean {
  if (!last) return true;
  if (nowMs - last.atMs >= OBSERVER_WX_MAX_AGE_MS) return true;
  return haversineM(last.lat, last.lon, lat, lon) >= OBSERVER_WX_MIN_MOVE_M;
}

/** Célula geográfica do cache (~0,25° ≈ 25 km, casa com o limiar de busca).
 *  Longitude normalizada: +179,9 e -179,9 são células vizinhas do mesmo
 *  Pacífico, não pontas opostas do cache. */
export function weatherCellKey(lat: number, lon: number): string {
  const nLon = ((lon + 180) % 360 + 360) % 360 - 180;
  return `${Math.round(lat / 0.25)},${Math.round(nLon / 0.25)}`;
}

/**
 * Interpola duas leituras meteorológicas (números) — transição suave sem
 * salto visual ao trocar de célula. Campos não-numéricos vêm de `b`.
 */
export function blendWeather<T extends object>(a: T, b: T, k: number): T {
  const t = clamp(k, 0, 1);
  const out: Record<string, unknown> = { ...(b as Record<string, unknown>) };
  for (const key of Object.keys(b)) {
    const av = (a as Record<string, unknown>)[key], bv = (b as Record<string, unknown>)[key];
    if (typeof av === "number" && typeof bv === "number" && Number.isFinite(av) && Number.isFinite(bv)) {
      out[key] = key === "windDir"
        ? ((av + (((bv - av + 540) % 360) - 180) * t) % 360 + 360) % 360 // rumo pelo caminho curto
        : av + (bv - av) * t;
    }
  }
  return out as T;
}
