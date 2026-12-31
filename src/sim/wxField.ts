// Campo meteorológico único — módulo PURO (sem three.js), etapa 9
// (Frente 2: radar WX orgânico + sombra de nuvem + precipitação
// localizada, plano de 30/12/2026).
//
// Princípio do Chris: simular a causa, não desenhar o efeito. Existe
// UM campo de células (clouds.ts/cloudModel.ts): a mesma célula que
// aparece na cena é a que precipita (cortina base→solo ou virga), a
// que projeta sombra no solo ao longo do Sol e a que o radar WX
// amostra em refletividade (dBZ). Célula vermelha no radar = célula
// de chuva forte visível na cena; nuvem sem precipitação quase não
// aparece no radar (radar vê precipitação, não nuvem).
//
// Convenções do mundo: x = leste, y = cima, z = sul. Alturas em m
// AGL aproximado (base/topo da célula já nascem assim em clouds.ts).

import type { CloudKind } from "./cloudModel";

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Célula do campo de nuvens, na forma que radar/sombra/cortina leem. */
export interface WxCell {
  x: number;
  z: number;
  rx: number; // semieixo leste-oeste da pegada (m)
  rz: number; // semieixo norte-sul (m)
  baseM: number; // base da nuvem (m AGL)
  topM: number; // topo (m AGL)
  kind: CloudKind;
  intensity: number; // 0..1 (clouds.ts: reflete precipitação/trovoada)
  fade: number; // 0..1 nascimento/morte suaves
  seed: number; // semente da célula (ruído da sombra/cortina/radar)
}

/** Meteorologia que decide se/quanto a célula precipita. */
export interface WxPrecipInput {
  precipMmH: number;
  snowCmH: number;
  hail01: number; // 0..1
  thunder: boolean;
  code: number; // WMO
  humidity01: number; // 0..1
  tempC: number; // superfície
  windX: number; // vento p/ onde sopra (m/s), nível baixo
  windZ: number;
}

export type PrecipKind = "rain" | "snow" | "hail" | "freezing";

/**
 * Potencial regional de precipitação (mm/h equivalente): sem ele
 * (dia seco, sem trovoada/granizo/neve) NENHUMA célula precipita —
 * cumulus de tempo bom é só nuvem, não eco de radar nem cortina.
 * Trovoada sozinha já implica pancada convectiva localizada.
 */
export function precipPotentialMmH(wx: WxPrecipInput): number {
  return Math.max(
    Math.max(0, wx.precipMmH),
    Math.max(0, wx.snowCmH) * 1.6, // neve derretida ≈ 1,6 mm por cm
    clamp01(wx.hail01) * 14,
    wx.thunder || wx.code >= 95 ? 9 : 0,
  );
}

/**
 * Taxa de precipitação da célula (mm/h equivalente no núcleo).
 * O tipo manda no teto (CB despeja, stratus garoa amplo, cirrus é
 * gelo alto sem precipitação que chegue), a intensidade da célula
 * modula e o potencial regional liga/desliga o sistema inteiro.
 */
export function cellPrecipRateMmH(cell: WxCell, wx: WxPrecipInput): number {
  if (cell.kind === "cirrus" || cell.fade <= 0.02) return 0;
  const potential = precipPotentialMmH(wx);
  if (potential < 0.05) return 0; // nuvem sem precipitação: radar não vê
  const cap = cell.kind === "cb" ? 42 : cell.kind === "stratus" ? 10 : 7;
  const regional = potential / (potential + 3.5); // satura: tempestade liga tudo
  const rate = cap * Math.pow(clamp01(cell.intensity), 1.5) * regional * cell.fade;
  return rate < 0.04 ? 0 : rate;
}

/**
 * Refletividade (dBZ) de uma taxa de chuva pela relação Z–R de
 * Marshall–Palmer (Z = 200·R^1,6): 1 mm/h ≈ 23 dBZ (verde),
 * 6 mm/h ≈ 35 (amarelo), 25 mm/h ≈ 45 (vermelho), 60 ≈ 51.
 * Granizo reflete muito mais que chuva da mesma taxa (+até 14 dB);
 * neve reflete menos por mm equivalente (−4 dB).
 */
export function reflectivityDbz(rateMmH: number, kind: PrecipKind = "rain", hail01 = 0): number {
  if (rateMmH <= 0.01) return -10;
  let dbz = 10 * Math.log10(200) + 16 * Math.log10(rateMmH);
  if (kind === "snow") dbz -= 4;
  if (kind === "hail") dbz += 6 + 8 * clamp01(hail01);
  return dbz;
}

/** Tipo de precipitação da célula pelo perfil (freezing level estimado). */
export function precipKindOf(cell: WxCell, wx: WxPrecipInput): PrecipKind {
  if (cell.kind === "cb" && (wx.hail01 > 0.12 || wx.code === 96 || wx.code === 99)) return "hail";
  if (wx.code === 66 || wx.code === 67 || wx.code === 56 || wx.code === 57) return "freezing";
  // freezing level por lapse rate padrão (6,5 °C/km) sobre a superfície:
  // superfície abaixo de ~1 °C com precipitação = neve chega ao solo;
  // faixa 0..1,5 °C com base baixa = chuva congelante possível
  if (wx.snowCmH > 0.05 || (wx.code >= 71 && wx.code <= 77) || wx.code >= 85) return "snow";
  if (wx.tempC <= 0.5 && precipPotentialMmH(wx) > 0.05) return "snow";
  if (wx.tempC <= 1.5 && cell.baseM < 900 && wx.humidity01 > 0.8) return "freezing";
  return "rain";
}

/** Nível de congelamento estimado (m AGL) pelo lapse rate padrão. */
export function freezingLevelM(tempC: number): number {
  return clamp((tempC / 6.5) * 1000, 0, 6000);
}

// ------------------------------------------------------------- radar WX
/** Altura do feixe do radar (m AGL) a `rangeM`, com tilt e curvatura. */
export function beamHeightM(rangeM: number, tiltDeg: number, aircraftAltM: number): number {
  const r = Math.max(0, rangeM);
  // feixe sobe pelo tilt e a Terra cai d²/2R embaixo dele
  return aircraftAltM + Math.tan((tiltDeg * Math.PI) / 180) * r + (r * r) / (2 * 6371000);
}

/**
 * Quanto da célula o feixe enxerga (0..1): feixe de ~3° de largura
 * (padrão de radar meteorológico embarcado) amostrado na altura do
 * tilt — tilt alto demais passa por cima da chuva baixa (eco some),
 * tilt baixo demais mergulha no solo (eco de solo, ver abaixo).
 */
export function tiltFactor(cell: WxCell, rangeM: number, tiltDeg: number, aircraftAltM: number): number {
  const beam = beamHeightM(rangeM, tiltDeg, aircraftAltM);
  const halfBeam = Math.max(180, rangeM * Math.tan((1.5 * Math.PI) / 180));
  const lo = cell.baseM - 250; // chuva abaixo da base também reflete
  const hi = cell.topM;
  const overlap = Math.min(beam + halfBeam, hi) - Math.max(beam - halfBeam, lo);
  return clamp01(overlap / (2 * halfBeam) + 0.12);
}

/**
 * Atenuação específica (dB/km, ida) da chuva em banda X — é o que
 * cria a área cega atrás de célula muito forte: o feixe atravessa a
 * cortina pesada duas vezes (ida e volta) e o eco de trás some.
 * ~0,03·R^1,2: 40 mm/h ≈ 2,5 dB/km; 3 km de núcleo ≈ 15 dB ida+volta.
 */
export function specificAttenuationDbPerKm(rateMmH: number): number {
  return 0.03 * Math.pow(Math.max(0, rateMmH), 1.2);
}

/** Atenuação ida+volta (dB) ao longo do raio observador→ponto. */
export function pathAttenuationDb(
  cells: readonly WxCell[], wx: WxPrecipInput,
  ox: number, oz: number, x: number, z: number,
): number {
  const dist = Math.hypot(x - ox, z - oz);
  if (dist < 200) return 0;
  const steps = Math.min(40, Math.max(6, Math.round(dist / 600)));
  let db = 0;
  for (let i = 1; i < steps; i++) {
    const f = i / steps;
    const rate = precipRateAt(cells, wx, ox + (x - ox) * f, oz + (z - oz) * f);
    db += specificAttenuationDbPerKm(rate) * (dist / steps / 1000);
  }
  return Math.min(38, 2 * db); // ida + volta
}

/**
 * Taxa de precipitação do campo num ponto (mm/h): soma das pegadas
 * elípticas das células com perfil gaussiano (metaball — células
 * vizinhas fundem numa mancha só, sem bolotinha). `noise01` opcional
 * (0..1, ancorado no mundo) erode a borda p/ a mancha ser orgânica.
 */
export function precipRateAt(
  cells: readonly WxCell[], wx: WxPrecipInput, x: number, z: number, noise01?: number,
): number {
  let rate = 0;
  for (const c of cells) {
    const cellRate = cellPrecipRateMmH(c, wx);
    if (cellRate <= 0) continue;
    // pegada da chuva um pouco menor que a da nuvem (o núcleo chove)
    const dx = (x - c.x) / (c.rx * 0.82);
    const dz = (z - c.z) / (c.rz * 0.82);
    const q2 = dx * dx + dz * dz;
    if (q2 > 3.2) continue;
    let profile = Math.exp(-q2 * 1.35);
    if (noise01 !== undefined) profile *= 0.62 + 0.62 * clamp01(noise01);
    rate += cellRate * profile;
  }
  return rate;
}

/**
 * Eco de solo (dBZ) — barato e honesto: feixe baixo/perto do relevo
 * devolve mancha fraca e irregular perto da aeronave; tilt p/ cima
 * ou altitude alta limpam. Sem relevo amostrado: cai com a distância
 * e com a folga do feixe sobre o solo.
 */
export function groundEchoDbz(
  rangeM: number, tiltDeg: number, aircraftAltM: number, noise01: number,
): number {
  const beam = beamHeightM(rangeM, tiltDeg, aircraftAltM);
  const clearance = smooth(60, 900, beam); // feixe alto = sem eco de solo
  const near = 1 - smooth(6000, 26000, rangeM);
  const k = (1 - clearance) * near;
  if (k <= 0.02) return -10;
  return 8 + 20 * k * (0.35 + 0.65 * clamp01(noise01));
}

/** Paleta dBZ do radar WX: verde→amarelo→vermelho→magenta, contínua. */
const DBZ_STOPS: readonly [number, number, number, number][] = [
  // dBZ, r, g, b
  [12, 22, 163, 74],
  [22, 34, 197, 94],
  [30, 132, 204, 22],
  [36, 234, 179, 8],
  [42, 249, 115, 22],
  [48, 239, 68, 68],
  [55, 220, 38, 38],
  [62, 232, 38, 180], // núcleo de granizo/CB: magenta
];
export function dbzColor(dbz: number): { r: number; g: number; b: number; a: number } {
  if (dbz < 10) return { r: 0, g: 0, b: 0, a: 0 };
  const a = smooth(10, 19, dbz) * 0.88;
  const stops = DBZ_STOPS;
  if (dbz <= stops[0][0]) return { r: stops[0][1], g: stops[0][2], b: stops[0][3], a };
  for (let i = 1; i < stops.length; i++) {
    if (dbz <= stops[i][0]) {
      const [d1, r1, g1, b1] = stops[i - 1];
      const [d2, r2, g2, b2] = stops[i];
      const f = (dbz - d1) / (d2 - d1);
      return {
        r: Math.round(r1 + (r2 - r1) * f),
        g: Math.round(g1 + (g2 - g1) * f),
        b: Math.round(b1 + (b2 - b1) * f),
        a,
      };
    }
  }
  const last = stops[stops.length - 1];
  return { r: last[1], g: last[2], b: last[3], a };
}

// ---------------------------------------------------------- sombra
export interface CloudShadow {
  x: number; // centro da pegada no solo
  z: number;
  rx: number; // semieixos da mancha (alongada ao longo do Sol)
  rz: number;
  angleRad: number; // rotação da elipse (eixo maior = direção da sombra)
  alpha: number; // 0..1 força do escurecimento
}

/**
 * Sombra da célula projetada no solo ao longo da direção do Sol:
 * deslocamento = base/tan(elevação), oposto ao azimute solar; mancha
 * alongada e difusa com Sol baixo, some à noite. Intensidade pela
 * espessura ótica: CB/cumulus denso forte, cirrus quase nada,
 * stratus escurecimento amplo e moderado. `sunDir` aponta P/ o Sol.
 */
export function cloudShadowOf(
  cell: WxCell, sunDir: { x: number; y: number; z: number }, precipRateMmH = 0,
): CloudShadow | null {
  const elev = Math.asin(clamp(sunDir.y, -1, 1));
  if (elev <= 0.008) return null; // noite/crepúsculo fundo: sem sombra
  const horiz = Math.hypot(sunDir.x, sunDir.z);
  const base = Math.max(60, cell.baseM);
  // deslocamento horizontal da pegada (limitado: Sol rasante não joga
  // a sombra a 50 km — ela difunde e some antes)
  const shift = Math.min(base / Math.max(0.06, Math.tan(elev)), base * 6 + 4000);
  const ux = horiz > 1e-4 ? -sunDir.x / horiz : 0; // oposto ao azimute
  const uz = horiz > 1e-4 ? -sunDir.z / horiz : 0;
  const thickness = Math.max(60, cell.topM - cell.baseM);
  const optical =
    cell.kind === "cb" ? 0.85 :
    cell.kind === "cumulus" ? 0.62 :
    cell.kind === "stratus" ? 0.42 : 0.07; // cirrus: véu, quase nada
  const thickK = clamp01(thickness / (cell.kind === "cirrus" ? 900 : 1400));
  const sunK = smooth(0.01, 0.22, Math.sin(elev)); // Sol baixo = sombra fraca/difusa
  // cortina de chuva que chega ao solo continua a sombra (mesma mancha)
  const rainK = clamp01(precipRateMmH / 14) * 0.22;
  const alpha = clamp01((optical * (0.35 + 0.65 * thickK) + rainK) * sunK * cell.fade);
  if (alpha < 0.015) return null;
  // difusão penumbral: Sol baixo espalha e alonga a mancha
  const diffuse = 1 + (1 - Math.sin(elev)) * 0.55 + base / 9000;
  const stretch = 1 + clamp01(shift / Math.max(400, cell.rx)) * 0.45;
  return {
    x: cell.x + ux * shift,
    z: cell.z + uz * shift,
    rx: cell.rx * diffuse * stretch,
    rz: cell.rz * diffuse,
    angleRad: Math.atan2(uz, ux),
    alpha,
  };
}

// ------------------------------------------------- cortina / virga
export interface PrecipCurtain {
  rateMmH: number;
  kind: PrecipKind;
  baseM: number; // onde a cortina nasce (base da nuvem)
  bottomM: number; // onde ela acaba (0 = chega ao solo; >0 = virga)
  reachesGround: boolean;
  groundRateMmH: number; // taxa que de fato chega ao solo
  shearX: number; // deslocamento do pé da cortina pelo cisalhamento (m)
  shearZ: number;
  alpha: number; // 0..1 opacidade da cortina à distância
}

/**
 * Cortina de precipitação da célula: nasce na base, cai inclinada
 * pelo cisalhamento (vento baixo arrasta o pé), e evapora antes do
 * solo (virga) se o ar abaixo está seco — alcance da queda cresce
 * com a umidade e com a taxa (chuva forte satura o caminho).
 */
export function precipCurtainOf(cell: WxCell, wx: WxPrecipInput): PrecipCurtain | null {
  const rate = cellPrecipRateMmH(cell, wx);
  if (rate <= 0) return null;
  const kind = precipKindOf(cell, wx);
  const base = Math.max(80, cell.baseM);
  const rh = clamp01(wx.humidity01);
  // distância de evaporação: ar seco (RH 40%) come ~700 m de chuva
  // fraca; ar úmido (RH >85%) deixa chegar; neve cai devagar e
  // sublima mais, granizo atravessa quase tudo
  const dryness = clamp01((0.88 - rh) / 0.55);
  const evapM = dryness * (kind === "snow" ? 1500 : kind === "hail" ? 260 : 950) /
    (0.35 + Math.min(2.2, rate / 6));
  const bottomM = clamp(evapM - base * 0.12, 0, base * 0.92);
  const reachesGround = bottomM < 25;
  const fallSpeed = kind === "snow" ? 2.2 : kind === "hail" ? 26 : 9;
  const fallTime = (base - bottomM) / fallSpeed;
  // cisalhamento: o pé deriva com o vento baixo durante a queda
  // (fator 0,55: a gota acelera até o vento, não nasce nele)
  const shearX = wx.windX * fallTime * 0.55;
  const shearZ = wx.windZ * fallTime * 0.55;
  const groundRateMmH = reachesGround ? rate * (1 - dryness * 0.35) : 0;
  return {
    rateMmH: rate,
    kind,
    baseM: base,
    bottomM,
    reachesGround,
    groundRateMmH,
    shearX: clamp(shearX, -2600, 2600),
    shearZ: clamp(shearZ, -2600, 2600),
    alpha: clamp01(0.16 + 0.5 * clamp01(rate / 18)) * cell.fade,
  };
}

// ------------------------------------------- precipitação no ponto
export interface LocalPrecip {
  intensity01: number; // 0 fora da cortina .. 1 núcleo
  rateMmH: number;
  kind: PrecipKind;
  hail01: number;
  turb01: number; // turbulência extra dentro da cortina/CB
  inCurtain: boolean;
}

/**
 * Precipitação LOCAL num ponto (a aeronave): dentro da pegada da
 * cortina (deslocada pelo cisalhamento na altura do ponto) a chuva
 * em partículas liga forte; fora, zero — mesmo com tempo regional
 * chuvoso. Camada stratus fechada (deck) mantém garoa ampla sob ela:
 * é a exceção física do stratiforme, não chuva em todo lugar.
 */
export function localPrecipAt(
  cells: readonly WxCell[], wx: WxPrecipInput,
  x: number, y: number, z: number,
  deck?: { coverage: number; alpha: number; baseM: number; topM: number },
): LocalPrecip {
  let best: LocalPrecip = { intensity01: 0, rateMmH: 0, kind: "rain", hail01: 0, turb01: 0, inCurtain: false };
  for (const c of cells) {
    const curtain = precipCurtainOf(c, wx);
    if (!curtain) continue;
    if (y > c.topM + 120 || y < curtain.bottomM - 40) continue;
    // centro da cortina na altura y: interpola base→pé pelo cisalhamento
    const f = clamp01((curtain.baseM - y) / Math.max(60, curtain.baseM - curtain.bottomM));
    const cx = c.x + curtain.shearX * f;
    const cz = c.z + curtain.shearZ * f;
    const dx = (x - cx) / (c.rx * 0.85);
    const dz = (z - cz) / (c.rz * 0.85);
    const q2 = dx * dx + dz * dz;
    if (q2 > 1.45) continue;
    const profile = Math.exp(-q2 * 1.15);
    const rate = curtain.rateMmH * profile;
    if (rate <= best.rateMmH) continue;
    const kind = curtain.kind;
    best = {
      intensity01: clamp01(0.25 + rate / 16),
      rateMmH: rate,
      kind,
      hail01: kind === "hail" ? clamp01(0.3 + rate / 22) : clamp01(wx.hail01) * clamp01(rate / 18) * (c.kind === "cb" ? 1 : 0.25),
      turb01: clamp01(profile * (c.kind === "cb" ? 0.85 : 0.4) * clamp01(0.4 + rate / 20)),
      inCurtain: profile > 0.16,
    };
  }
  // stratiforme fechado: sob o deck, garoa/chuva ampla pela cobertura
  if (deck && deck.alpha > 0.25 && deck.coverage > 0.72 && y < deck.baseM + 60) {
    const potential = precipPotentialMmH(wx);
    if (potential > 0.08) {
      const rate = Math.min(9, potential) * deck.coverage * deck.alpha * 0.8;
      if (rate > best.rateMmH) {
        const kind = wx.snowCmH > 0.05 || wx.tempC <= 0.5 ? "snow" : wx.code === 66 || wx.code === 67 ? "freezing" : "rain";
        best = {
          intensity01: clamp01(0.2 + rate / 13),
          rateMmH: rate,
          kind,
          hail01: 0,
          turb01: 0.12,
          inCurtain: true,
        };
      }
    }
  }
  return best;
}
