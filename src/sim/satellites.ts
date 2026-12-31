// Satélites reais (CelesTrak) — matemática pura (sem three.js), testável
// isoladamente (satellites.test.ts). Etapa 7 (Frente 2, fase 4).
//
// Fonte: elementos orbitais públicos do CelesTrak (TLE, gratuito, sem
// chave), grupos "visual" (objetos mais brilhantes) + "stations" (ISS,
// estação chinesa...), buscados pela rota própria /api/satellites com
// cache no servidor (padrão /api/weather e /api/buildings). O cliente
// só busca à noite/crepúsculo e com o toggle ligado.
//
// Propagador: Kepler + perturbações seculares J2 (precessão do nodo e
// do perigeu, correção do movimento médio) + arrasto médio do TLE
// (derivada do movimento médio), código próprio puro — SEM dependência
// nova (satellite.js/SGP4 completo não entra sem poder validar build;
// CDN em runtime também não). Precisão esperada com TLE fresco (<1 dia):
// posição ao longo da órbita a poucos km nas primeiras horas, crescendo
// p/ dezenas de km em 1–2 dias (o SGP4 completo ficaria em ~1 km).
// Na tela isso é fração de grau a ~1° no pior caso — o satélite cruza
// o céu no lugar/hora certos e some na sombra da Terra na hora certa,
// que é o que se vê; não serve p/ apontamento fino. TLE velho (>3 dias,
// sem rede) degrada graciosamente: continua cruzando, cada vez mais
// fora do passe real.
//
// Visibilidade calculada, não roteirizada: acima do horizonte do
// observador (com depressão do horizonte pela altitude) + iluminado
// pelo Sol (sombra cilíndrica da Terra com penumbra) + magnitude pela
// distância/ângulo de fase + extinção atmosférica do caminho (etapa 4,
// aplicada por quem renderiza) + escuridão do céu (de dia some, como
// estrela; no crepúsculo os brilhantes aparecem primeiro).

import { gmstDeg, sunDirectionEci } from "./astro";

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const MU = 398600.4418; // km³/s²
const RE = 6378.137; // raio equatorial WGS84 (km)
const J2 = 1.08262668e-3;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const wrap360 = (d: number) => ((d % 360) + 360) % 360;

export interface TleElements {
  name: string;
  norad: number;
  epochMs: number;
  inclDeg: number;
  raanDeg: number;
  ecc: number;
  argPerigeeDeg: number;
  meanAnomalyDeg: number;
  meanMotionRevDay: number;
  /** derivada do movimento médio (rev/dia²) — arrasto médio */
  meanMotionDot: number;
  bstar: number;
  /** magnitude padrão estimada (a 1000 km, fase cheia) p/ brilho */
  stdMag: number;
  line1: string;
  line2: string;
}

/** Magnitude padrão estimada por objeto conhecido / tipo de nome.
 *  Valores típicos publicados (Heavens-Above): ISS ~-1,8 (chega a -4
 *  em passe bom), estação chinesa ~-0,5, Hubble ~1,5. O resto do grupo
 *  "visual" é corpo de foguete/satélite grande: ~3,0–3,8. É estimativa
 *  de brilho, não fotometria — a variação por atitude/painéis é real e
 *  não modelada. */
export function standardMagnitude(name: string, norad: number): number {
  if (norad === 25544) return -1.8; // ISS (ZARYA)
  if (norad === 48274) return -0.5; // CSS (TIANHE)
  if (norad === 20580) return 1.5; // HST
  const n = name.toUpperCase();
  if (n.includes("ISS") || n.includes("CSS") || n.includes("TIANHE")) return 0.5;
  if (n.endsWith("R/B") || n.includes("ROCKET")) return 3.0;
  if (n.includes("DEB")) return 4.2;
  return 3.6;
}

function parseEpochMs(line1: string): number {
  // colunas 19–20: ano (2 dígitos, pivô 57); 21–32: dia do ano fracionário
  const yy = Number(line1.slice(18, 20));
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const dayOfYear = Number(line1.slice(20, 32));
  return Date.UTC(year, 0, 1) + (dayOfYear - 1) * 86400000;
}

function parseBstar(line1: string): number {
  // formato TLE: sinal, 5 dígitos de mantissa implícita 0.xxxxx, expoente
  const s = line1.slice(53, 61).trim();
  const m = /^([+-]?)(\d{5})([+-]\d)$/.exec(s.replace(/\s/g, ""));
  if (!m) return 0;
  const v = Number(`0.${m[2]}`) * Math.pow(10, Number(m[3]));
  return m[1] === "-" ? -v : v;
}

/** Parse de texto TLE (nome + linha 1 + linha 2 por objeto). Tolera
 *  linhas em branco e objetos sem nome (só as duas linhas). */
export function parseTle(text: string): TleElements[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, ""));
  const out: TleElements[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l1 = lines[i];
    if (!l1.startsWith("1 ") || i + 1 >= lines.length || !lines[i + 1].startsWith("2 ")) continue;
    const l2 = lines[i + 1];
    const nameRaw = i > 0 && !lines[i - 1].startsWith("1 ") && !lines[i - 1].startsWith("2 ")
      ? lines[i - 1].trim().replace(/^0 /, "")
      : "";
    const norad = Number(l1.slice(2, 7));
    const meanMotionRevDay = Number(l2.slice(52, 63));
    const ecc = Number(`0.${l2.slice(26, 33).trim()}`);
    if (!Number.isFinite(norad) || !(meanMotionRevDay > 0) || !(ecc >= 0 && ecc < 1)) continue;
    const name = nameRaw || `NORAD ${norad}`;
    out.push({
      name,
      norad,
      epochMs: parseEpochMs(l1),
      inclDeg: Number(l2.slice(8, 16)),
      raanDeg: Number(l2.slice(17, 25)),
      ecc,
      argPerigeeDeg: Number(l2.slice(34, 42)),
      meanAnomalyDeg: Number(l2.slice(43, 51)),
      meanMotionRevDay,
      meanMotionDot: Number(l1.slice(33, 43)) || 0,
      bstar: parseBstar(l1),
      stdMag: standardMagnitude(name, norad),
      line1: l1,
      line2: l2,
    });
    i++; // consome a linha 2
  }
  return out;
}

/** Semieixo maior (km) e altitudes de perigeu/apogeu a partir do TLE. */
export function orbitShape(el: TleElements): { aKm: number; perigeeAltKm: number; apogeeAltKm: number; periodMin: number } {
  const n = (el.meanMotionRevDay * 2 * Math.PI) / 86400; // rad/s
  const aKm = Math.cbrt(MU / (n * n));
  return {
    aKm,
    perigeeAltKm: aKm * (1 - el.ecc) - RE,
    apogeeAltKm: aKm * (1 + el.ecc) - RE,
    periodMin: 1440 / el.meanMotionRevDay,
  };
}

/**
 * Curadoria dos objetos que valem desenhar: sem duplicar NORAD (ISS vem
 * em "stations" E "visual"), só órbita baixa/média visível (período
 * < 6 h e perigeu < 2.500 km — fora GEO/HEO que não cruza o céu),
 * estações/Hubble primeiro, depois a ordem do grupo "visual" (mais
 * brilhantes primeiro no CelesTrak), teto p/ propagação barata.
 */
export function curateSatellites(list: TleElements[], limit = 140): TleElements[] {
  const seen = new Set<number>();
  const seenOrbit = new Set<string>();
  const priority = (el: TleElements) =>
    el.norad === 25544 ? 0 : el.norad === 48274 ? 1 : el.norad === 20580 ? 2 : 3;
  const kept: TleElements[] = [];
  for (const el of list) {
    if (seen.has(el.norad)) continue;
    // módulos acoplados (POISK/NAUKA na ISS, WENTIAN/MENGTIAN na CSS)
    // vêm com elementos idênticos aos da estação: desenhar todos só
    // empilha pontos no mesmo lugar e infla o brilho
    const orbitKey = [el.inclDeg, el.raanDeg, el.meanAnomalyDeg, el.meanMotionRevDay]
      .map((v) => v.toFixed(3)).join("/");
    if (seenOrbit.has(orbitKey)) continue;
    const shape = orbitShape(el);
    if (shape.periodMin > 360 || shape.perigeeAltKm > 2500 || shape.perigeeAltKm < 120) continue;
    seen.add(el.norad);
    seenOrbit.add(orbitKey);
    kept.push(el);
  }
  kept.sort((a, b) => priority(a) - priority(b)); // estável: mantém ordem do grupo
  return kept.slice(0, limit);
}

// ------------------------------------------------------------- propagação

export interface EciState {
  /** posição ECI (km): x p/ RA 0h, y p/ RA 6h, z p/ polo norte */
  pos: [number, number, number];
  /** velocidade ECI (km/s) */
  vel: [number, number, number];
  altKm: number;
}

/**
 * Propaga os elementos médios do TLE até `ms`: Kepler com taxas
 * seculares J2 no nodo/perigeu/anomalia média + arrasto médio
 * (movimento médio cresce com a derivada do TLE, semieixo encolhe
 * junto). Ver precisão esperada no cabeçalho do módulo.
 */
export function propagate(el: TleElements, ms: number): EciState {
  const dtSec = (ms - el.epochMs) / 1000;
  const dtDay = dtSec / 86400;
  // movimento médio com arrasto: n(t) = n0 + ndot·t (rev/dia -> rad/s)
  const nRevDay = el.meanMotionRevDay + el.meanMotionDot * dtDay;
  const n = (nRevDay * 2 * Math.PI) / 86400;
  const a = Math.cbrt(MU / (n * n));
  const e = el.ecc;
  const incl = el.inclDeg * D2R;
  const cosI = Math.cos(incl);
  const p = a * (1 - e * e);
  // taxas seculares J2 (rad/s)
  const j2f = 1.5 * J2 * (RE / p) * (RE / p) * n;
  const raanRate = -j2f * cosI;
  const argpRate = 0.5 * j2f * (5 * cosI * cosI - 1);
  const mRateCorr = 0.5 * j2f * Math.sqrt(1 - e * e) * (3 * cosI * cosI - 1);
  const raan = el.raanDeg * D2R + raanRate * dtSec;
  const argp = el.argPerigeeDeg * D2R + argpRate * dtSec;
  // anomalia média: integral do movimento médio (arrasto) + correção J2
  const mRev = el.meanAnomalyDeg / 360 +
    el.meanMotionRevDay * dtDay +
    0.5 * el.meanMotionDot * dtDay * dtDay;
  const M = mRev * 2 * Math.PI + mRateCorr * dtSec;
  // equação de Kepler (Newton; e < 0,1 na curadoria, converge rápido)
  let E = M + e * Math.sin(M);
  for (let i = 0; i < 8; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  const cosE = Math.cos(E), sinE = Math.sin(E);
  const r = a * (1 - e * cosE);
  const nu = Math.atan2(Math.sqrt(1 - e * e) * sinE, cosE - e);
  // posição/velocidade no plano orbital (perifocal)
  const xp = r * Math.cos(nu), yp = r * Math.sin(nu);
  const h = Math.sqrt(MU * p);
  const vxp = -(MU / h) * Math.sin(nu);
  const vyp = (MU / h) * (e + Math.cos(nu));
  // perifocal -> ECI (Rz(-nodo) Rx(-incl) Rz(-argp) aplicado ao vetor)
  const cO = Math.cos(raan), sO = Math.sin(raan);
  const ci = cosI, si = Math.sin(incl);
  const cw = Math.cos(argp), sw = Math.sin(argp);
  const m00 = cO * cw - sO * sw * ci, m01 = -cO * sw - sO * cw * ci;
  const m10 = sO * cw + cO * sw * ci, m11 = -sO * sw + cO * cw * ci;
  const m20 = sw * si, m21 = cw * si;
  const pos: [number, number, number] = [
    m00 * xp + m01 * yp,
    m10 * xp + m11 * yp,
    m20 * xp + m21 * yp,
  ];
  const vel: [number, number, number] = [
    m00 * vxp + m01 * vyp,
    m10 * vxp + m11 * vyp,
    m20 * vxp + m21 * vyp,
  ];
  return { pos, vel, altKm: r - RE };
}

// ------------------------------------------------- observador / visibilidade

/** Posição ECEF do observador (km, WGS84) a partir de lat/lon/alt. */
export function observerEcefKm(latDeg: number, lonDeg: number, altM: number): [number, number, number] {
  const lat = latDeg * D2R, lon = lonDeg * D2R;
  const f = 1 / 298.257223563;
  const e2 = f * (2 - f);
  const sinLat = Math.sin(lat);
  const N = RE / Math.sqrt(1 - e2 * sinLat * sinLat);
  const h = altM / 1000;
  return [
    (N + h) * Math.cos(lat) * Math.cos(lon),
    (N + h) * Math.cos(lat) * Math.sin(lon),
    (N * (1 - e2) + h) * sinLat,
  ];
}

/** ECI (km) -> ECEF (km) girando pelo tempo sideral de Greenwich. */
export function eciToEcefKm(pos: [number, number, number], ms: number): [number, number, number] {
  const th = gmstDeg(ms) * D2R;
  const c = Math.cos(th), s = Math.sin(th);
  return [c * pos[0] + s * pos[1], -s * pos[0] + c * pos[1], pos[2]];
}

/**
 * Fração de luz do Sol no satélite (1 = pleno Sol, 0 = sombra da
 * Terra): sombra cilíndrica com penumbra suave (largura pelo raio
 * angular do Sol na distância do satélite + atmosfera ~80 km que já
 * apaga a luz direta). É o "some no meio do céu" dos passes reais.
 */
export function sunlightFactor(posEciKm: [number, number, number], ms: number): number {
  const sun = sunDirectionEci(ms);
  const along = posEciKm[0] * sun[0] + posEciKm[1] * sun[1] + posEciKm[2] * sun[2];
  if (along >= 0) return 1; // lado do Sol: sem sombra
  const perp2 = posEciKm[0] ** 2 + posEciKm[1] ** 2 + posEciKm[2] ** 2 - along * along;
  const perp = Math.sqrt(Math.max(0, perp2));
  const shadowR = RE + 80; // atmosfera apaga antes da superfície
  const penumbraKm = Math.abs(along) * Math.tan(0.264 * D2R) + 30; // raio angular do Sol
  const t = clamp((perp - (shadowR - penumbraKm)) / (2 * penumbraKm), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface SatelliteView {
  name: string;
  norad: number;
  altDeg: number; // elevação sobre o horizonte do observador
  azDeg: number;
  rangeKm: number;
  /** vetor unitário do mundo (x leste, y cima, z sul) */
  vec: [number, number, number];
  /** magnitude aparente estimada (menor = mais brilhante) */
  mag: number;
  /** 0 = na sombra da Terra, 1 = pleno Sol */
  sunlight: number;
  phaseAngleDeg: number; // Sol–satélite–observador
}

/**
 * Satélite visto do observador num instante: direção no céu local,
 * distância, fase e magnitude aparente (esfera difusa: brilho cai com
 * o ângulo de fase e com o quadrado da distância). Extinção/escuridão
 * são aplicadas por quem renderiza.
 */
export function satelliteView(
  el: TleElements, ms: number, latDeg: number, lonDeg: number, observerAltM = 0,
): SatelliteView {
  const st = propagate(el, ms);
  const satEcef = eciToEcefKm(st.pos, ms);
  const obsEcef = observerEcefKm(latDeg, lonDeg, observerAltM);
  const dx = satEcef[0] - obsEcef[0];
  const dy = satEcef[1] - obsEcef[1];
  const dz = satEcef[2] - obsEcef[2];
  const rangeKm = Math.hypot(dx, dy, dz);
  // ECEF -> ENU local (leste, norte, cima)
  const lat = latDeg * D2R, lon = lonDeg * D2R;
  const east = -Math.sin(lon) * dx + Math.cos(lon) * dy;
  const north = -Math.sin(lat) * Math.cos(lon) * dx - Math.sin(lat) * Math.sin(lon) * dy + Math.cos(lat) * dz;
  const up = Math.cos(lat) * Math.cos(lon) * dx + Math.cos(lat) * Math.sin(lon) * dy + Math.sin(lat) * dz;
  const altDeg = Math.asin(clamp(up / rangeKm, -1, 1)) * R2D;
  const azDeg = wrap360(Math.atan2(east, north) * R2D);
  // ângulo de fase: entre direção do Sol e do observador, no satélite
  const sun = sunDirectionEci(ms);
  // observador em ECI p/ comparar com a direção do Sol (ECI)
  const th = gmstDeg(ms) * D2R;
  const c = Math.cos(th), s = Math.sin(th);
  const obsEci: [number, number, number] = [
    c * obsEcef[0] - s * obsEcef[1],
    s * obsEcef[0] + c * obsEcef[1],
    obsEcef[2],
  ];
  const toObsEci: [number, number, number] = [
    (obsEci[0] - st.pos[0]) / rangeKm,
    (obsEci[1] - st.pos[1]) / rangeKm,
    (obsEci[2] - st.pos[2]) / rangeKm,
  ];
  const cosPhase = clamp(
    sun[0] * toObsEci[0] + sun[1] * toObsEci[1] + sun[2] * toObsEci[2], -1, 1,
  );
  const phaseAngleDeg = Math.acos(cosPhase) * R2D;
  const beta = phaseAngleDeg * D2R;
  const phaseFn = Math.max(0.004, ((Math.PI - beta) * Math.cos(beta) + Math.sin(beta)) / Math.PI);
  const mag = el.stdMag + 5 * Math.log10(Math.max(50, rangeKm) / 1000) - 2.5 * Math.log10(phaseFn);
  return {
    name: el.name,
    norad: el.norad,
    altDeg,
    azDeg,
    rangeKm,
    vec: [east / rangeKm, up / rangeKm, -north / rangeKm],
    mag,
    sunlight: sunlightFactor(st.pos, ms),
    phaseAngleDeg,
  };
}

/** Depressão do horizonte (graus) pela altitude do observador: voando
 *  alto enxerga-se satélite um pouco abaixo do horizonte geométrico. */
export function horizonDipDeg(observerAltM: number): number {
  return Math.acos(RE / (RE + Math.max(0, observerAltM) / 1000)) * R2D;
}

/**
 * Brilho de desenho (0..1) de um satélite: magnitude aparente contra a
 * magnitude limite do céu (escuridão/crepúsculo), sombra da Terra,
 * horizonte e cobertura de nuvens. Extinção atmosférica do caminho
 * entra como fator multiplicativo calculado fora (etapa 4).
 */
export function satelliteBrightness(o: {
  mag: number;
  altDeg: number;
  sunlight: number;
  dark01: number; // 0 dia, 1 noite fechada
  cloudCover01: number;
  observerAltM?: number;
}): number {
  const dip = horizonDipDeg(o.observerAltM ?? 0);
  if (o.altDeg < -dip - 0.5 || o.sunlight <= 0.01) return 0;
  // limite: crepúsculo revela primeiro os brilhantes (ISS a -2 aparece
  // com dark ~0,3; mag 4 só em noite fechada) — mesma ideia das estrelas
  const dark = clamp(o.dark01, 0, 1);
  const limit = -3.5 + 9.5 * Math.pow(dark, 0.8);
  const t = clamp((limit + 0.6 - o.mag) / 1.6, 0, 1);
  const magK = t * t * (3 - 2 * t);
  const horizonK = clamp((o.altDeg + dip + 0.5) / 3, 0, 1);
  const cloudK = 1 - clamp(o.cloudCover01, 0, 1);
  return magK * horizonK * cloudK * o.sunlight;
}
