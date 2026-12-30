// Céu noturno realista — matemática pura (sem three.js), testável.
//
// Posiciona estrelas reais (catálogo embutido em skyCatalog.ts) e os planetas
// visíveis (Mercúrio..Saturno) a partir da data/hora da simulação e da
// latitude/longitude do aeroporto: tempo sideral local -> altitude/azimute.
//
// Precisão: estrelas J2000 sem precessão (erro < ~0,5°); planetas por
// elementos orbitais keplerianos aproximados estilo JPL (tabela de elementos
// médios J2000 + taxas por século, valores de conhecimento padrão) — posição
// tipicamente a poucos décimos de grau, magnitude ±~0,3. Sem API externa.

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const wrap24 = (h: number) => ((h % 24) + 24) % 24;
const wrap360 = (d: number) => ((d % 360) + 360) % 360;

/** Dias desde J2000.0 (2000-01-01 12:00 TT ≈ UTC para esta precisão). */
export function daysSinceJ2000(date: Date): number {
  return date.getTime() / 86400000 + 2440587.5 - 2451545.0;
}

/** Tempo sideral médio de Greenwich, em horas (0..24). */
export function gmstHours(date: Date): number {
  return wrap24(18.697374558 + 24.06570982441908 * daysSinceJ2000(date));
}

/** Tempo sideral local, em horas (0..24). lon em graus, leste positivo. */
export function lstHours(date: Date, lonDeg: number): number {
  return wrap24(gmstHours(date) + lonDeg / 15);
}

/**
 * Equatorial -> horizontal. Retorna altitude e azimute em graus
 * (azimute do norte para leste: 0=N, 90=E, 180=S, 270=O).
 */
export function equatorialToAltAz(
  raH: number, decDeg: number, latDeg: number, lstH: number,
): { alt: number; az: number } {
  const ha = ((lstH - raH) * 15) * D2R;
  const dec = decDeg * D2R, lat = latDeg * D2R;
  const sinAlt = Math.sin(dec) * Math.sin(lat) + Math.cos(dec) * Math.cos(lat) * Math.cos(ha);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt))) * R2D;
  const azS = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat));
  return { alt, az: wrap360(azS * R2D + 180) };
}

/** Vetor unitário equatorial: x p/ RA 0h, y p/ RA 6h, z p/ polo norte celeste. */
export function equatorialVec(raH: number, decDeg: number): [number, number, number] {
  const ra = raH * 15 * D2R, dec = decDeg * D2R;
  return [Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)];
}

/**
 * Matriz (linhas) que leva vetor equatorial ao mundo da simulação
 * (x = leste, y = cima, z = sul — mesma convenção de sunVec em weather.ts),
 * para a latitude e o tempo sideral local dados. Linhas: leste, zênite, sul.
 * Aplicar a matriz é barato: o céu inteiro gira com um único uniform.
 */
export function equatorialToWorldMatrix(latDeg: number, lstH: number): number[][] {
  const th = lstH * 15 * D2R, ph = latDeg * D2R;
  const east = [-Math.sin(th), Math.cos(th), 0];
  const up = [Math.cos(ph) * Math.cos(th), Math.cos(ph) * Math.sin(th), Math.sin(ph)];
  const north = [-Math.sin(ph) * Math.cos(th), -Math.sin(ph) * Math.sin(th), Math.cos(ph)];
  const south = north.map((v) => -v);
  return [east, up, south];
}

export function applyMatrix(m: number[][], v: [number, number, number]): [number, number, number] {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

/** Alt/az (graus) -> vetor unitário do mundo (x leste, y cima, z sul). */
export function altAzToVec(altDeg: number, azDeg: number): [number, number, number] {
  const e = altDeg * D2R, a = azDeg * D2R;
  return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
}

// ---------------------------------------------------------- brilho/tamanho/cor

/**
 * Tamanho do ponto (px, antes do pixelRatio) por magnitude: estrelas
 * brilhantes maiores, fracas ~1 px. Comprimido em relação ao fluxo real
 * para caber na tela sem estourar (Sirius ~5,4 px; mag 5 ~1,2 px).
 */
export function magnitudeToSizePx(mag: number): number {
  return Math.min(5.6, Math.max(0.85, 4.4 * Math.pow(10, -0.11 * mag)));
}

/** Intensidade (HDR, pré-tonemapping) por magnitude. Mag 1 ≈ 1,15. */
export function magnitudeToIntensity(mag: number): number {
  return Math.min(4.2, Math.max(0.05, 1.15 * Math.pow(10, -0.16 * (mag - 1))));
}

// Paradas de cor por B−V, propositalmente DESATURADAS (diferença mínima):
// azulada -> branca -> amarelada -> levemente avermelhada, nunca saturado.
const BV_STOPS: readonly (readonly [bv: number, r: number, g: number, b: number])[] = [
  [-0.30, 0.86, 0.90, 1.00],
  [0.00, 0.95, 0.97, 1.00],
  [0.40, 1.00, 0.99, 0.95],
  [0.80, 1.00, 0.96, 0.89],
  [1.20, 1.00, 0.92, 0.82],
  [1.60, 1.00, 0.87, 0.75],
  [2.00, 1.00, 0.83, 0.69],
];

/** Cor RGB (0..1) sutil a partir do índice B−V. Espalhamento máx. de canal ~0,31. */
export function bvToRgb(bv: number): [number, number, number] {
  const x = Math.max(BV_STOPS[0][0], Math.min(BV_STOPS[BV_STOPS.length - 1][0], bv));
  for (let i = 1; i < BV_STOPS.length; i++) {
    const [b1, r1, g1, bl1] = BV_STOPS[i];
    if (x <= b1) {
      const [b0, r0, g0, bl0] = BV_STOPS[i - 1];
      const t = (x - b0) / (b1 - b0);
      return [r0 + (r1 - r0) * t, g0 + (g1 - g0) * t, bl0 + (bl1 - bl0) * t];
    }
  }
  const last = BV_STOPS[BV_STOPS.length - 1];
  return [last[1], last[2], last[3]];
}

/**
 * Amplitude da cintilação atmosférica (fração do brilho) por altitude:
 * forte perto do horizonte (mais ar atravessado), quase nula no zênite.
 * Planetas têm disco aparente e praticamente não cintilam (fator 0,03).
 */
export function scintillationAmplitude(altDeg: number, isPlanet = false): number {
  const sinAlt = Math.sin(Math.max(0, altDeg) * D2R);
  const amp = 0.012 + 0.20 * Math.pow(1 - sinAlt, 1.6);
  return isPlanet ? amp * 0.03 : amp;
}

/**
 * Fração visível de estrelas/planetas dada a cobertura de nuvens (0..1):
 * proporcional à área livre do céu — cobertura total (overcast) = 0.
 * É o parâmetro simples de integração com o sistema de nuvens (item 12):
 * NightSky.setCloudCover(cobertura01).
 */
export function cloudVisibility(cloudCover01: number): number {
  return 1 - Math.max(0, Math.min(1, cloudCover01));
}

// ---------------------------------------------------------- planetas

interface OrbitalElements {
  name: string;
  a: number; e: number; incl: number; L: number; varpi: number; node: number; // J2000
  da: number; de: number; dIncl: number; dL: number; dVarpi: number; dNode: number; // por século
  magBase: number; // magnitude a 1 UA do Sol e da Terra, fase cheia (aprox.)
  rgb: [number, number, number]; // cor aparente sutil
}

// Elementos keplerianos médios J2000 + taxas/século (aproximação estilo JPL,
// válida ~1800–2050). Terra = baricentro Terra-Lua. Cores dessaturadas.
const PLANETS: readonly OrbitalElements[] = [
  { name: "Mercúrio", a: 0.38709927, e: 0.20563593, incl: 7.00497902, L: 252.25032350, varpi: 77.45779628, node: 48.33076593,
    da: 0.00000037, de: 0.00001906, dIncl: -0.00594749, dL: 149472.67411175, dVarpi: 0.16047689, dNode: -0.12534081,
    magBase: -0.60, rgb: [0.98, 0.93, 0.86] },
  { name: "Vênus", a: 0.72333566, e: 0.00677672, incl: 3.39467605, L: 181.97909950, varpi: 131.60246718, node: 76.67984255,
    da: 0.00000390, de: -0.00004107, dIncl: -0.00078890, dL: 58517.81538729, dVarpi: 0.00268329, dNode: -0.27769418,
    magBase: -4.47, rgb: [1.00, 0.97, 0.90] },
  { name: "Marte", a: 1.52371034, e: 0.09339410, incl: 1.84969142, L: -4.55343205, varpi: -23.94362959, node: 49.55953891,
    da: 0.00001847, de: 0.00007882, dIncl: -0.00813131, dL: 19140.30268499, dVarpi: 0.44441088, dNode: -0.29257343,
    magBase: -1.52, rgb: [1.00, 0.85, 0.72] },
  { name: "Júpiter", a: 5.20288700, e: 0.04838624, incl: 1.30439695, L: 34.39644051, varpi: 14.72847983, node: 100.46490909,
    da: -0.00011607, de: -0.00013253, dIncl: -0.00183714, dL: 3034.74612775, dVarpi: 0.21252668, dNode: 0.20469106,
    magBase: -9.40, rgb: [1.00, 0.95, 0.86] },
  { name: "Saturno", a: 9.53667594, e: 0.05386179, incl: 2.48599187, L: 49.95424423, varpi: 92.59887831, node: 113.66242448,
    da: -0.00125060, de: -0.00050991, dIncl: 0.00193609, dL: 1222.49362201, dVarpi: -0.41897216, dNode: -0.28867794,
    magBase: -9.00, rgb: [1.00, 0.94, 0.80] },
];

const EARTH: OrbitalElements = {
  name: "Terra", a: 1.00000261, e: 0.01671123, incl: -0.00001531, L: 100.46457166, varpi: 102.93768193, node: 0,
  da: 0.00000562, de: -0.00004392, dIncl: -0.01294668, dL: 35999.37244981, dVarpi: 0.32327364, dNode: 0,
  magBase: 0, rgb: [1, 1, 1],
};

/** Posição heliocêntrica eclíptica (UA) a partir dos elementos keplerianos. */
function heliocentric(el: OrbitalElements, centuries: number): [number, number, number] {
  const a = el.a + el.da * centuries;
  const e = el.e + el.de * centuries;
  const incl = (el.incl + el.dIncl * centuries) * D2R;
  const L = wrap360(el.L + el.dL * centuries);
  const varpi = el.varpi + el.dVarpi * centuries;
  const node = (el.node + el.dNode * centuries) * D2R;
  const argPeri = (varpi - (el.node + el.dNode * centuries)) * D2R;
  const M = wrap360(L - varpi) * D2R;
  // equação de Kepler por Newton (e < 0,21 em todos os casos aqui)
  let E = M + e * Math.sin(M);
  for (let i = 0; i < 6; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  const xp = a * (Math.cos(E) - e), yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const cw = Math.cos(argPeri), sw = Math.sin(argPeri);
  const cO = Math.cos(node), sO = Math.sin(node);
  const ci = Math.cos(incl), si = Math.sin(incl);
  return [
    (cw * cO - sw * sO * ci) * xp + (-sw * cO - cw * sO * ci) * yp,
    (cw * sO + sw * cO * ci) * xp + (-sw * sO + cw * cO * ci) * yp,
    (sw * si) * xp + (cw * si) * yp,
  ];
}

export interface PlanetState {
  name: string;
  raH: number;
  decDeg: number;
  mag: number;
  rgb: [number, number, number];
  distAU: number; // distância geocêntrica
  elongationDeg: number; // afastamento angular do Sol visto da Terra
}

/** Correção de fase aproximada (graus de ângulo de fase -> magnitudes). */
function phaseCorrection(name: string, phaseDeg: number): number {
  const i = phaseDeg;
  switch (name) {
    case "Mercúrio": return 0.0380 * i - 0.000273 * i * i + 0.000002 * i * i * i;
    case "Vênus": return 0.0103 * i + 0.000057 * i * i + 0.00000013 * i * i * i;
    case "Marte": return 0.016 * i;
    case "Júpiter": return 0.005 * i;
    default: return 0.004 * i; // Saturno (anéis ignorados)
  }
}

/** Planetas visíveis a olho nu (Mercúrio..Saturno) na data dada. */
export function planetStates(date: Date): PlanetState[] {
  const T = daysSinceJ2000(date) / 36525;
  const earth = heliocentric(EARTH, T);
  const eps = 23.43928 * D2R;
  return PLANETS.map((el) => {
    const p = heliocentric(el, T);
    const g: [number, number, number] = [p[0] - earth[0], p[1] - earth[1], p[2] - earth[2]];
    const dist = Math.hypot(g[0], g[1], g[2]);
    const rHelio = Math.hypot(p[0], p[1], p[2]);
    // eclíptica -> equatorial (rotação em torno do eixo x pela obliquidade)
    const x = g[0], y = g[1] * Math.cos(eps) - g[2] * Math.sin(eps), z = g[1] * Math.sin(eps) + g[2] * Math.cos(eps);
    const raH = wrap24(Math.atan2(y, x) * R2D / 15);
    const decDeg = Math.asin(z / dist) * R2D;
    // ângulo de fase Sol-planeta-Terra e elongação Sol-Terra-planeta
    const toSun: [number, number, number] = [-p[0], -p[1], -p[2]];
    const toEarth: [number, number, number] = [-g[0], -g[1], -g[2]];
    const cosPhase = (toSun[0] * toEarth[0] + toSun[1] * toEarth[1] + toSun[2] * toEarth[2]) / (rHelio * dist);
    const phaseDeg = Math.acos(Math.max(-1, Math.min(1, cosPhase))) * R2D;
    const sunDir: [number, number, number] = [-earth[0], -earth[1], -earth[2]];
    const rEarth = Math.hypot(earth[0], earth[1], earth[2]);
    const cosElong = (sunDir[0] * g[0] + sunDir[1] * g[1] + sunDir[2] * g[2]) / (rEarth * dist);
    const elongationDeg = Math.acos(Math.max(-1, Math.min(1, cosElong))) * R2D;
    const mag = el.magBase + 5 * Math.log10(rHelio * dist) + phaseCorrection(el.name, phaseDeg);
    return { name: el.name, raH, decDeg, mag, rgb: el.rgb, distAU: dist, elongationDeg };
  });
}

// ---------------------------------------------------------- atmosfera/altitude

/** Densidade do ar relativa ao nível do mar (escala de altura ~8,5 km). */
export function airDensityRatio(altitudeM: number): number {
  return Math.exp(-Math.max(0, altitudeM) / 8500);
}

export interface LimitingMagnitudeInput {
  dark01: number; // 0 = dia, 1 = noite fechada
  altitudeM: number; // altitude da câmera (MSL aprox.)
  sinAlt: number; // seno da altura do astro sobre o horizonte (-1..1)
  sunCosAngle: number; // cosseno do ângulo astro-Sol (-1 oposto, 1 junto ao Sol)
}

/**
 * Magnitude limite visível a olho nu naquela direção. Calibrado para o teto
 * de caça (~65.000 pés = 19,8 km): de dia, longe do Sol e olhando para cima,
 * o limite sobe gradualmente de ~-5,6 no solo (nenhuma estrela) para ~-0,5 a
 * 10 km (Vênus/Júpiter/Sirius), ~1,0 a 15 km e ~2,1 a 19,8 km (as mais
 * brilhantes), sem virar noite de repente. Perto do horizonte e perto do Sol
 * o limite cai bastante. À noite: ~6,3 no zênite ao nível do mar.
 */
export function limitingMagnitude(o: LimitingMagnitudeInput): number {
  const alt = Math.max(0, o.altitudeM);
  const up = Math.max(0, Math.min(1, o.sinAlt));
  const dayLimit =
    -5.6 + 10.5 * (1 - Math.exp(-alt / 15000))
    - 3.2 * Math.pow(1 - up, 1.25)
    - 4.5 * Math.pow(Math.max(0, o.sunCosAngle), 6);
  const nightLimit =
    6.3 + 0.9 * (1 - Math.exp(-alt / 18000))
    - 2.4 * Math.pow(1 - up, 1.5);
  const dark = Math.max(0, Math.min(1, o.dark01));
  return dayLimit + (nightLimit - dayLimit) * Math.pow(dark, 0.75);
}

/** Visibilidade suave (0..1) de um astro de magnitude dada frente ao limite. */
export function magnitudeVisibility(mag: number, limit: number): number {
  const t = Math.max(0, Math.min(1, (limit + 0.55 - mag) / 1.4));
  return t * t * (3 - 2 * t);
}

export interface SkyColorInput {
  viewSinAlt: number; // direção do olhar: -1 baixo, 0 horizonte, 1 zênite
  sunCosAngle: number; // cosseno do ângulo olhar-Sol
  sunElevDeg: number;
  dark01: number;
  altitudeM: number;
  cloudCover01: number;
}

/**
 * Cor (RGB linear, pode passar de 1 perto do Sol/horizonte) do degradê do
 * céu naquela direção. Ao nível do mar de dia: azul no zênite, claro no
 * horizonte. Subindo, o zênite escurece tendendo ao preto (ar rarefeito —
 * a ~19,8 km já é azul-marinho bem escuro) enquanto a faixa do horizonte
 * continua azulada/clara pelo caminho longo na atmosfera baixa. Pôr do sol
 * avermelha perto do Sol/horizonte; noite é quase preta com leve brilho no
 * horizonte; cobertura de nuvens puxa para o cinza proporcionalmente.
 * O shader do domo (skyRender.ts) espelha esta fórmula.
 */
export function skyColorAt(o: SkyColorInput): [number, number, number] {
  const sinAlt = Math.max(-1, Math.min(1, o.viewSinAlt));
  const up = Math.max(0, sinAlt);
  const density = airDensityRatio(o.altitudeM);
  const dark = Math.max(0, Math.min(1, o.dark01));
  const daylight = 1 - dark;
  // espalhamento: zênite depende da coluna de ar acima; horizonte atravessa
  // muito mais atmosfera, então continua claro mesmo em altitude alta
  const zenithScatter = Math.pow(density, 0.55);
  const horizonScatter = 1 - Math.exp(-density * 7);
  const horizonBand = Math.pow(1 - up, 2.4);
  const scatter = zenithScatter + (horizonScatter - zenithScatter) * horizonBand;
  // base diurna: zênite AZUL ANIL saturado -> horizonte azul-claro (sem
  // lavar p/ branco: o horizonte soma menos vermelho/verde que azul)
  let r = (0.018 + 0.34 * horizonBand) * scatter * daylight;
  let g = (0.145 + 0.40 * horizonBand) * scatter * daylight;
  let b = (0.62 + 0.36 * horizonBand) * scatter * daylight;
  // brilho em torno do Sol (halo), mais forte com Sol baixo
  const sunCos = Math.max(0, o.sunCosAngle);
  const lowSun = Math.max(0, Math.min(1, 1 - Math.abs(o.sunElevDeg) / 22));
  const halo = Math.pow(sunCos, 7) * (0.10 + 0.55 * lowSun) * daylight;
  r += halo * 1.0; g += halo * (0.72 - 0.25 * lowSun); b += halo * (0.48 - 0.30 * lowSun);
  // faixa quente do crepúsculo no horizonte, do lado do Sol
  const dusk = horizonBand * Math.pow(sunCos, 2) * lowSun * daylight;
  r += dusk * 0.85; g += dusk * 0.34; b += dusk * 0.10;
  // noite: quase preto, leve brilho residual no horizonte
  const nightGlow = dark * (0.010 + 0.045 * horizonBand) * (0.35 + 0.65 * horizonScatter);
  r += nightGlow * 0.55; g += nightGlow * 0.75; b += nightGlow * 1.15;
  // abaixo do horizonte: névoa do solo, escurecendo para baixo
  if (sinAlt < 0) {
    const f = Math.min(1, -sinAlt * 3);
    const haze = daylight * (0.30 + 0.25 * horizonScatter);
    r = r + (haze * 0.92 - r) * f;
    g = g + (haze * 0.98 - g) * f;
    b = b + (haze * 1.05 - b) * f;
  }
  // nuvens: puxa para cinza (claro de dia, escuro à noite) proporcional
  const cover = Math.max(0, Math.min(1, o.cloudCover01));
  if (cover > 0) {
    const gray = (0.045 + 0.52 * daylight * (0.45 + 0.55 * scatter)) * (0.75 + 0.25 * horizonBand);
    // overcast (>=0,97): cinza TOTAL, nenhum pedacinho azul sobra
    const k = cover >= 0.97 ? 1 : cover * 0.93;
    r += (gray * 0.96 - r) * k;
    g += (gray * 1.00 - g) * k;
    b += (gray * 1.02 - b) * k;
  }
  return [r, g, b];
}
