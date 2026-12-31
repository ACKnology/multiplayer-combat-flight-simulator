// Relógio astronômico + Sol/Lua físicos — matemática pura (sem three.js),
// testável isoladamente (astro.test.ts).
//
// Etapa 7 (Frente 2, fases 2–3): UMA fonte de verdade para o céu —
// data/hora UTC da simulação (simMs do motor: hora real, hora escolhida
// no hangar/opções ou acelerada; mudar a hora muda a DATA junto ao cruzar
// a meia-noite, então fase da Lua e passes de satélite acompanham) +
// posição do OBSERVADOR (lat/lon/alt da aeronave própria, do ADS-B
// acompanhado ou da torre — a mesma âncora da meteorologia da etapa 4).
// Antes, Sol/estrelas ancoravam no aeroporto e a Lua era um disco cheio
// fictício sempre oposto ao Sol.
//
// Algoritmos de baixa precisão padrão (Meeus/NOAA simplificados):
// - Sol: longitude aparente com correção de aberração/nutação curta;
//   posição a ~0,01°, declinação a ~0,01° (solstício/equinócio nos testes).
// - Lua: série truncada dos termos principais (elongação, anomalias,
//   argumento de latitude); longitude/latitude a ~0,3°, distância a
//   ~centenas de km, fase (fração iluminada) a ~0,01. Suficiente p/ o
//   disco/terminador/luar do simulador; eclipses NÃO são escopo (a
//   geometria até acerta a conjunção/oposição, mas não desenhamos sombra).
// - Paralaxe topocêntrica da Lua incluída (até ~1° perto do horizonte —
//   sem ela a Lua nasceria no lugar errado); a do Sol é desprezível.
// - Refração atmosférica (Bennett) entra só na elevação APARENTE do
//   disco; a elevação geométrica segue mandando em dia/noite (dark),
//   como antes.

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const wrap360 = (d: number) => ((d % 360) + 360) % 360;
const wrap180 = (d: number) => wrap360(d + 180) - 180;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Dias desde J2000.0 (2000-01-01 12:00 UTC ≈ TT nesta precisão). */
export function daysSinceJ2000Ms(ms: number): number {
  return ms / 86400000 + 2440587.5 - 2451545.0;
}

/** Tempo sideral médio de Greenwich, em graus (0..360). */
export function gmstDeg(ms: number): number {
  return wrap360(280.46061837 + 360.98564736629 * daysSinceJ2000Ms(ms));
}

export interface Equatorial {
  raDeg: number; // ascensão reta (graus, 0..360)
  decDeg: number; // declinação (graus)
  distKm: number; // distância geocêntrica (Lua) / ~1 UA (Sol)
}

export interface AltAz {
  altDeg: number; // elevação geométrica (sem refração)
  apparentAltDeg: number; // com refração de Bennett (disco visual)
  azDeg: number; // azimute do norte p/ leste (0=N, 90=E, 180=S, 270=O)
  /** vetor unitário do mundo da simulação (x leste, y cima, z sul) */
  vec: [number, number, number];
}

/** Alt/az (graus) -> vetor unitário do mundo (x leste, y cima, z sul). */
export function altAzVec(altDeg: number, azDeg: number): [number, number, number] {
  const e = altDeg * D2R, a = azDeg * D2R;
  return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
}

/** Refração de Bennett (graus) p/ elevação aparente; some em altitude. */
export function refractionDeg(altDeg: number, observerAltM = 0): number {
  if (altDeg < -1) return 0;
  const density = Math.exp(-Math.max(0, observerAltM) / 8500);
  // Bennett: R(arcmin) = 1 / tan(h + 7,31/(h+4,4)); h em graus
  const h = Math.max(altDeg, -0.5);
  return (density / Math.tan((h + 7.31 / (h + 4.4)) * D2R)) / 60;
}

/**
 * Equatorial -> horizontal p/ o observador (lat/lon em graus, leste +).
 * Mesma convenção de sky.ts/weather.ts (azimute do norte p/ leste).
 */
export function equatorialToAltAzObs(
  raDeg: number, decDeg: number, ms: number, latDeg: number, lonDeg: number, observerAltM = 0,
): AltAz {
  const lst = gmstDeg(ms) + lonDeg;
  const ha = wrap180(lst - raDeg) * D2R;
  const dec = decDeg * D2R, lat = latDeg * D2R;
  const sinAlt = Math.sin(dec) * Math.sin(lat) + Math.cos(dec) * Math.cos(lat) * Math.cos(ha);
  const altDeg = Math.asin(clamp(sinAlt, -1, 1)) * R2D;
  const azS = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat));
  const azDeg = wrap360(azS * R2D + 180);
  const apparentAltDeg = altDeg + refractionDeg(altDeg, observerAltM);
  return { altDeg, apparentAltDeg, azDeg, vec: altAzVec(apparentAltDeg, azDeg) };
}

// ------------------------------------------------------------------- Sol

/** Posição geocêntrica aparente do Sol (Meeus cap. 25, baixa precisão). */
export function sunEquatorial(ms: number): Equatorial & { eclipticLonDeg: number } {
  const T = daysSinceJ2000Ms(ms) / 36525;
  const L0 = wrap360(280.46646 + T * (36000.76983 + 0.0003032 * T));
  const M = (357.52911 + T * (35999.05029 - 0.0001537 * T)) * D2R;
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C =
    (1.914602 - T * (0.004817 + 0.000014 * T)) * Math.sin(M) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * M) +
    0.000289 * Math.sin(3 * M);
  const trueLon = L0 + C;
  const omega = (125.04 - 1934.136 * T) * D2R;
  const lambda = (trueLon - 0.00569 - 0.00478 * Math.sin(omega)) * D2R; // aparente
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = (eps0 + 0.00256 * Math.cos(omega)) * D2R;
  const raDeg = wrap360(Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) * R2D);
  const decDeg = Math.asin(Math.sin(eps) * Math.sin(lambda)) * R2D;
  // distância Terra–Sol pela anomalia verdadeira (UA -> km)
  const nu = M + C * D2R;
  const rAU = (1.000001018 * (1 - e * e)) / (1 + e * Math.cos(nu));
  return { raDeg, decDeg, distKm: rAU * 149597870.7, eclipticLonDeg: wrap360(lambda * R2D) };
}

export interface SunState extends AltAz {
  raDeg: number;
  decDeg: number;
  distKm: number;
}

/** Sol visto do observador (lat/lon/alt): elevação, azimute e vetor. */
export function sunPosition(ms: number, latDeg: number, lonDeg: number, observerAltM = 0): SunState {
  const eq = sunEquatorial(ms);
  return { ...equatorialToAltAzObs(eq.raDeg, eq.decDeg, ms, latDeg, lonDeg, observerAltM), ...eq };
}

/** Direção unitária geocêntrica p/ o Sol em coordenadas equatoriais (ECI):
 *  x p/ RA 0h, y p/ RA 6h, z p/ polo norte — p/ sombra da Terra/satélites. */
export function sunDirectionEci(ms: number): [number, number, number] {
  const { raDeg, decDeg } = sunEquatorial(ms);
  const ra = raDeg * D2R, dec = decDeg * D2R;
  return [Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)];
}

// ------------------------------------------------------------------- Lua

/**
 * Posição geocêntrica da Lua: série truncada dos termos principais
 * (Meeus cap. 47 simplificado / NOAA). Erro típico ~0,3° em longitude,
 * ~0,2° em latitude — o disco tem ~0,5° reais (exagerado no render),
 * então fase/terminador/luar saem certos e o nascer/pôr dentro de
 * ~1–2 min do real.
 */
export function moonEquatorial(ms: number): Equatorial & { eclipticLonDeg: number; eclipticLatDeg: number } {
  const d = daysSinceJ2000Ms(ms);
  const L = wrap360(218.3164477 + 13.17639648 * d); // longitude média
  const D = wrap360(297.8501921 + 12.19074912 * d) * D2R; // elongação média
  const M = wrap360(357.5291092 + 0.98560028 * d) * D2R; // anomalia média do Sol
  const Mp = wrap360(134.9633964 + 13.06499295 * d) * D2R; // anomalia média da Lua
  const F = wrap360(93.2720950 + 13.22935024 * d) * D2R; // argumento de latitude
  const lon =
    L +
    6.289 * Math.sin(Mp) +
    1.274 * Math.sin(2 * D - Mp) +
    0.658 * Math.sin(2 * D) +
    0.214 * Math.sin(2 * Mp) -
    0.186 * Math.sin(M) -
    0.114 * Math.sin(2 * F);
  const lat =
    5.128 * Math.sin(F) +
    0.281 * Math.sin(Mp + F) +
    0.278 * Math.sin(Mp - F) +
    0.173 * Math.sin(2 * D - F);
  const distKm =
    385000.56 -
    20905.35 * Math.cos(Mp) -
    3699.11 * Math.cos(2 * D - Mp) -
    2955.97 * Math.cos(2 * D) -
    569.93 * Math.cos(2 * Mp);
  const eps = 23.4392911 * D2R;
  const lam = lon * D2R, bet = lat * D2R;
  const raDeg = wrap360(
    Math.atan2(
      Math.sin(lam) * Math.cos(eps) - Math.tan(bet) * Math.sin(eps),
      Math.cos(lam),
    ) * R2D,
  );
  const decDeg = Math.asin(
    Math.sin(bet) * Math.cos(eps) + Math.cos(bet) * Math.sin(eps) * Math.sin(lam),
  ) * R2D;
  return { raDeg, decDeg, distKm, eclipticLonDeg: wrap360(lon), eclipticLatDeg: lat };
}

export interface MoonState extends AltAz {
  raDeg: number;
  decDeg: number;
  distKm: number;
  /** fração iluminada do disco (0 = nova, 1 = cheia) */
  illum: number;
  /** ângulo de fase Sol–Lua–Terra (graus): 0 = cheia, 180 = nova */
  phaseAngleDeg: number;
  /** elongação Lua–Sol vista da Terra (graus, com sinal: + = crescente,
   *  Lua a leste do Sol; − = minguante) */
  elongationDeg: number;
  waxing: boolean;
  /** diâmetro angular aparente (graus) — varia com a distância */
  angularDiameterDeg: number;
  /** paralaxe horizontal equatorial (graus) aplicada na posição */
  parallaxDeg: number;
}

/**
 * Lua vista do observador, COM paralaxe topocêntrica: o observador está
 * a um raio terrestre do centro, e a Lua está perto o bastante p/ isso
 * deslocar a posição aparente em até ~1° (ela "desce" perto do horizonte
 * em relação à posição geocêntrica). Correção padrão (Meeus cap. 40)
 * com achatamento terrestre aproximado.
 */
export function moonPosition(ms: number, latDeg: number, lonDeg: number, observerAltM = 0): MoonState {
  const moon = moonEquatorial(ms);
  const sun = sunEquatorial(ms);
  // fase pela geometria Sol–Terra–Lua (ângulo no vértice da Lua)
  const elongationDeg = wrap180(moon.eclipticLonDeg - sun.eclipticLonDeg);
  const cosElong = Math.cos(elongationDeg * D2R) * Math.cos(moon.eclipticLatDeg * D2R);
  const elongAbs = Math.acos(clamp(cosElong, -1, 1));
  // ângulo de fase: tan i = R_sun·sin(elong) / (dist_lua − R_sun·cos(elong))
  const phaseAngleDeg = Math.atan2(
    sun.distKm * Math.sin(elongAbs),
    moon.distKm - sun.distKm * Math.cos(elongAbs),
  ) * R2D;
  const illum = (1 + Math.cos(phaseAngleDeg * D2R)) / 2;

  // --- paralaxe topocêntrica (Meeus 40): corrige RA/Dec geocêntricos
  const parallaxDeg = Math.asin(6378.14 / moon.distKm) * R2D;
  const lat = latDeg * D2R;
  const u = Math.atan(0.99664719 * Math.tan(lat));
  const rhoSinPhi = 0.99664719 * Math.sin(u) + (observerAltM / 6378140) * Math.sin(lat);
  const rhoCosPhi = Math.cos(u) + (observerAltM / 6378140) * Math.cos(lat);
  const lstDeg = gmstDeg(ms) + lonDeg;
  const ha = wrap180(lstDeg - moon.raDeg) * D2R;
  const dec = moon.decDeg * D2R;
  const sinPar = Math.sin(parallaxDeg * D2R);
  const dRa = Math.atan2(
    -rhoCosPhi * sinPar * Math.sin(ha),
    Math.cos(dec) - rhoCosPhi * sinPar * Math.cos(ha),
  );
  const raTopo = moon.raDeg + dRa * R2D;
  const decTopo = Math.atan2(
    (Math.sin(dec) - rhoSinPhi * sinPar) * Math.cos(dRa),
    Math.cos(dec) - rhoCosPhi * sinPar * Math.cos(ha),
  ) * R2D;

  const altAz = equatorialToAltAzObs(raTopo, decTopo, ms, latDeg, lonDeg, observerAltM);
  return {
    ...altAz,
    raDeg: wrap360(raTopo),
    decDeg: decTopo,
    distKm: moon.distKm,
    illum,
    phaseAngleDeg,
    elongationDeg,
    waxing: elongationDeg > 0,
    angularDiameterDeg: 2 * Math.asin(1737.4 / moon.distKm) * R2D,
    parallaxDeg,
  };
}

/**
 * Intensidade do luar (0..1, 1 = Lua cheia alta em céu limpo) pela fase
 * e pela altura: o brilho real cai MUITO mais rápido que a fração
 * iluminada (quarto crescente ilumina ~1/10 da cheia — oposição/surge e
 * geometria do terminador); expoente comprime p/ o simulador sem sumir
 * com a crescente. Abaixo do horizonte = 0; extinção atmosférica e
 * nuvens são aplicadas por quem renderiza (etapa 4).
 */
export function moonlightFactor(illum: number, moonAltDeg: number): number {
  if (moonAltDeg <= -1) return 0;
  const heightK = clamp((moonAltDeg + 1) / 26, 0, 1); // satura ~25° de altura
  return Math.pow(clamp(illum, 0, 1), 1.7) * (0.25 + 0.75 * heightK * heightK);
}

/** Nome da fase em português (p/ Opções/HUD), pela elongação com sinal. */
export function moonPhaseName(elongationDeg: number): string {
  const e = wrap360(elongationDeg);
  if (e < 22.5 || e >= 337.5) return "Lua nova";
  if (e < 67.5) return "Crescente";
  if (e < 112.5) return "Quarto crescente";
  if (e < 157.5) return "Gibosa crescente";
  if (e < 202.5) return "Lua cheia";
  if (e < 247.5) return "Gibosa minguante";
  if (e < 292.5) return "Quarto minguante";
  return "Minguante";
}

/**
 * Ângulo (rad, tela: x p/ direita, y p/ cima) do limbo iluminado da Lua
 * p/ orientar o sprite: o lado claro aponta p/ o Sol ao longo do céu.
 * Vetores do mundo (x leste, y cima, z sul); assume câmera olhando p/ a
 * Lua (direita da tela = moonDir × cima). No hemisfério sul a crescente
 * deita ao contrário do norte — sai da geometria, sem caso especial.
 */
export function moonBrightLimbAngle(
  moonVec: [number, number, number],
  sunVec: [number, number, number],
): number {
  const dot = moonVec[0] * sunVec[0] + moonVec[1] * sunVec[1] + moonVec[2] * sunVec[2];
  // direção do Sol projetada no plano tangente do disco lunar
  let tx = sunVec[0] - moonVec[0] * dot;
  let ty = sunVec[1] - moonVec[1] * dot;
  let tz = sunVec[2] - moonVec[2] * dot;
  const tl = Math.hypot(tx, ty, tz);
  if (tl < 1e-6) return 0; // Lua cheia/nova: limbo sem direção definida
  tx /= tl; ty /= tl; tz /= tl;
  // direita/cima da tela olhando p/ a Lua
  let rx = moonVec[1] * 0 - moonVec[2] * 1; // moonDir × up(0,1,0)
  let ry = moonVec[2] * 0 - moonVec[0] * 0;
  let rz = moonVec[0] * 1 - moonVec[1] * 0;
  const rl = Math.hypot(rx, ry, rz);
  if (rl < 1e-6) return 0; // Lua no zênite: orientação indefinida
  rx /= rl; ry /= rl; rz /= rl;
  const ux = ry * moonVec[2] - rz * moonVec[1]; // direita × moonDir = cima da tela
  const uy = rz * moonVec[0] - rx * moonVec[2];
  const uz = rx * moonVec[1] - ry * moonVec[0];
  return Math.atan2(tx * ux + ty * uy + tz * uz, tx * rx + ty * ry + tz * rz);
}
