// Curvatura visual do horizonte + ótica da precipitação — módulo PURO
// (sem three.js), etapa 8 (Frente 2, fases 5+6 do plano de 30/12/2026).
//
// Princípio do Chris: simular a causa, não desenhar o efeito.
// - Curvatura: a física local continua PLANA (colisão, pouso, trem por
//   perna, prédios — nada muda); só o RENDER curva. Um ponto do terreno
//   a distância horizontal d do observador desce d²/(2R) em relação ao
//   plano tangente local — a queda real da superfície da Terra. Daí o
//   horizonte mergulha (dip) com a altitude e objetos distantes somem
//   de baixo para cima, como na vida real.
// - Ótica da precipitação: arco-íris, glória, fogbow e halo NÃO são
//   desenhos colados na tela; são funções do ÂNGULO entre a direção do
//   olhar e o ponto antissolar (ou o Sol, no halo), com intensidade
//   decidida pela meteorologia/células existentes. O shader do domo
//   (horizonRender.ts) espelha estas fórmulas por fragmento; este
//   módulo é a fonte testável dos números.

/** Raio médio da Terra (m). Refração atmosférica (que "levanta" o
 *  horizonte ~8% em condições padrão) fica fora: queda geométrica pura,
 *  como pedido (d²/2R). */
export const EARTH_RADIUS_M = 6371000;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * Queda da superfície (m) a uma distância horizontal `distM` do
 * observador, em relação ao plano tangente: ≈ d²/(2R).
 * 10 km ≈ 7,8 m · 50 km ≈ 196 m · 100 km ≈ 785 m.
 * `k` é o liga/desliga suave do toggle (1 = curvatura real, 0 = plano).
 */
export function curvatureDropM(distM: number, k = 1): number {
  const d = Math.max(0, distM);
  return (k * d * d) / (2 * EARTH_RADIUS_M);
}

/** Distância (m) até o horizonte geométrico de um observador a `altM`
 *  sobre a superfície: sqrt((R+h)²−R²) ≈ sqrt(2Rh). A 10 km ≈ 357 km. */
export function horizonDistanceM(altM: number): number {
  const h = Math.max(0, altM);
  return Math.sqrt(2 * EARTH_RADIUS_M * h + h * h);
}

/** Mergulho (dip) do horizonte em graus abaixo da horizontal local:
 *  acos(R/(R+h)). No solo 0°; a 1 km ≈ 1,0°; a 10 km ≈ 3,2°. */
export function horizonDipDeg(altM: number): number {
  const h = Math.max(0, altM);
  return (Math.acos(EARTH_RADIUS_M / (EARTH_RADIUS_M + h)) * 180) / Math.PI;
}

/**
 * Altura do topo do arco primário sobre o horizonte (graus) para um
 * Sol a `sunElevDeg`: o centro do arco é o ponto antissolar, a
 * −sunElev; o topo fica 42° acima dele. Sol acima de ~42° = arco
 * inteiro abaixo do horizonte (do solo não se vê; de altitude, olhando
 * para baixo, o círculo fecha — o domo angular cuida disso sozinho).
 */
export function rainbowTopDeg(sunElevDeg: number): number {
  return RAINBOW_PRIMARY_RED_DEG - sunElevDeg;
}

// ------------------------------------------------------------------ arco
/** Arco primário: violeta por dentro, vermelho por fora (dispersão na
 *  gota: uma reflexão interna; ângulo de desvio mínimo por cor). */
export const RAINBOW_PRIMARY_VIOLET_DEG = 40.6;
export const RAINBOW_PRIMARY_RED_DEG = 42.4;
/** Arco secundário: duas reflexões internas — cores INVERTIDAS
 *  (vermelho por dentro), bem mais fraco e mais largo. */
export const RAINBOW_SECONDARY_RED_DEG = 50.4;
export const RAINBOW_SECONDARY_VIOLET_DEG = 53.6;
/** Banda escura de Alexandre: entre os dois arcos quase não chega luz
 *  refratada das gotas — o céu ali é visivelmente mais escuro. */
export const ALEXANDER_BAND: readonly [number, number] = [
  RAINBOW_PRIMARY_RED_DEG,
  RAINBOW_SECONDARY_RED_DEG,
];
/** Halo de cristal de gelo (cirrus): anel a 22° do Sol, borda interna
 *  avermelhada; o de 46° é bem mais fraco. */
export const HALO_22_DEG = 22;
export const HALO_46_DEG = 46;
/** Fogbow (arco de névoa): gotículas minúsculas difratam e apagam as
 *  cores — arco branco, largo, centrado perto de 40° do antissolar. */
export const FOGBOW_CENTER_DEG = 40;
export const FOGBOW_WIDTH_DEG = 5;

export type Rgb = [number, number, number];

/**
 * Cor espectral p/ t em 0..1 (0 = violeta ~380 nm, 1 = vermelho
 * ~700 nm): gradiente contínuo pelas cores físicas na ordem —
 * violeta, anil, azul, verde, amarelo, laranja, vermelho — com
 * interpolação suave entre paradas. (Antes eram gaussianas largas
 * por canal: verde borrado, violeta rosado, sem anil/amarelo —
 * o arco saía feio e com cores fora de ordem percebida.) É cálculo,
 * não configuração: a ordem vem da dispersão na gota (vermelho
 * desvia menos, fica por fora no primário). Espelhada no shader.
 */
const SPECTRUM_STOPS: readonly (readonly [number, Rgb])[] = [
  [0.00, [0.42, 0.10, 0.85]], // violeta
  [0.14, [0.25, 0.12, 0.90]], // anil
  [0.30, [0.05, 0.35, 1.00]], // azul
  [0.48, [0.05, 0.85, 0.35]], // verde
  [0.64, [0.95, 0.90, 0.10]], // amarelo
  [0.80, [1.00, 0.48, 0.05]], // laranja
  [1.00, [1.00, 0.06, 0.03]], // vermelho
];
export function spectrumRgb(t: number): Rgb {
  const x = clamp01(t);
  for (let i = 1; i < SPECTRUM_STOPS.length; i++) {
    const [x1, c1] = SPECTRUM_STOPS[i];
    if (x <= x1) {
      const [x0, c0] = SPECTRUM_STOPS[i - 1];
      const u = (x - x0) / Math.max(1e-9, x1 - x0);
      const k = u * u * (3 - 2 * u); // suave, sem degrau entre cores
      return [
        c0[0] + (c1[0] - c0[0]) * k,
        c0[1] + (c1[1] - c0[1]) * k,
        c0[2] + (c1[2] - c0[2]) * k,
      ];
    }
  }
  return [...SPECTRUM_STOPS[SPECTRUM_STOPS.length - 1][1]] as Rgb;
}

/**
 * Cor+alpha do arco primário num ângulo `angleDeg` do ponto antissolar
 * (antes da intensidade meteorológica). Fora da faixa 40,6–42,4° sobram
 * só os arcos supranumerários: franjas pastel fracas logo por dentro,
 * da interferência entre raios da mesma gota.
 */
export function primaryBowAt(angleDeg: number): { rgb: Rgb; alpha: number } {
  const lo = RAINBOW_PRIMARY_VIOLET_DEG;
  const hi = RAINBOW_PRIMARY_RED_DEG;
  if (angleDeg >= lo - 2.4 && angleDeg < lo) {
    // supranumerários: franjas que decaem p/ dentro
    const d = lo - angleDeg;
    const fringe = 0.22 * Math.exp(-d / 0.9) * (0.5 + 0.5 * Math.cos(d * 9.0));
    return { rgb: spectrumRgb(0.25 + 0.2 * Math.sin(d * 4.5)), alpha: fringe };
  }
  if (angleDeg < lo || angleDeg > hi) return { rgb: [0, 0, 0], alpha: 0 };
  const t = (angleDeg - lo) / (hi - lo); // 0 violeta (dentro) → 1 vermelho (fora)
  // perfil sem piso: bordas nascem e morrem suaves (o piso antigo
  // cortava o arco com borda dura); leve reforço nas causticas
  const profile = Math.sin(Math.PI * clamp01(t)) ** 0.75;
  return { rgb: spectrumRgb(t), alpha: profile };
}

/** Arco secundário: faixa 50,4–53,6°, cores invertidas, alpha ~1/3. */
export function secondaryBowAt(angleDeg: number): { rgb: Rgb; alpha: number } {
  const lo = RAINBOW_SECONDARY_RED_DEG;
  const hi = RAINBOW_SECONDARY_VIOLET_DEG;
  if (angleDeg < lo || angleDeg > hi) return { rgb: [0, 0, 0], alpha: 0 };
  const t = (angleDeg - lo) / (hi - lo); // 0 vermelho (dentro) → 1 violeta (fora)
  const profile = Math.sin(Math.PI * clamp01(t)) ** 0.8;
  return { rgb: spectrumRgb(1 - t), alpha: 0.30 * profile };
}

/** Peso da banda escura de Alexandre (0..1) num ângulo do antissolar. */
export function alexanderBandAt(angleDeg: number): number {
  const [lo, hi] = ALEXANDER_BAND;
  return smooth(lo, lo + 1.2, angleDeg) * (1 - smooth(hi - 1.2, hi, angleDeg));
}

// ------------------------------------------------------------- intensidade
export interface PrecipOpticsInput {
  /** elevação geométrica do Sol (graus; negativa = abaixo do horizonte) */
  sunElevDeg: number;
  /** precipitação no observador (mm/h) */
  precipMmH: number;
  /** 0..1: chuva na DIREÇÃO do ponto antissolar (células do campo de
   *  nuvens naquela direção); arco precisa de chuva lá, não aqui */
  rainAhead01: number;
  /** cobertura de nuvens 0..1 (sol precisa de uma brecha atrás) */
  cloudCover01: number;
  /** umidade relativa 0..1 */
  humidity01: number;
  /** visibilidade (m) — névoa/neblina alimenta o fogbow */
  visM: number;
  /** 0..1: cirrus/cristais de gelo em altitude (halo) */
  cirrus01: number;
  /** 0..1: observador acima da camada de nuvem/chuva (glória na sombra) */
  aboveCloud01: number;
  /** 0..1: dentro de nuvem/chuva — sem ótica (não há caminho livre) */
  inCloud01: number;
}

export interface PrecipOpticsIntensity {
  primary: number;
  secondary: number;
  darkBand: number;
  fogbow: number;
  glory: number;
  halo: number;
}

/**
 * Intensidades 0..1 de cada fenômeno a partir da meteorologia real/
 * simulada e das células existentes. Condições reais, sem roteiro:
 * arco exige chuva na direção antissolar + Sol atrás e baixo o
 * bastante; glória exige nuvem/chuva ABAIXO com Sol acima; fogbow
 * exige névoa com Sol baixo atrás; halo exige cirrus e Sol no céu.
 */
export function precipOpticsIntensity(o: PrecipOpticsInput): PrecipOpticsIntensity {
  const clear = 1 - clamp01(o.inCloud01);
  // Sol no céu (a ótica some no crepúsculo fundo/noite)
  const sunUp = smooth(-1.5, 1.5, o.sunElevDeg);
  // chuva disponível na direção certa: célula direcional OU precipitação
  // geral (chuva em volta implica chuva na direção do arco)
  const rainGeneral = clamp01(o.precipMmH / (o.precipMmH + 1.6));
  const rain = Math.max(clamp01(o.rainAhead01), rainGeneral);
  // brecha de Sol atrás do observador: cobertura total enfraquece muito,
  // mas não zera (a cobertura é média do céu, não a direção do Sol)
  const sunBreak = 0.22 + 0.78 * (1 - clamp01(o.cloudCover01)) ** 1.4;

  // arco: topo acima do horizonte exige Sol < ~42°; arco mais alto e
  // forte com Sol baixo (amanhecer/entardecer com chuva oposta)
  const bowSun = sunUp * (1 - smooth(30, RAINBOW_PRIMARY_RED_DEG, o.sunElevDeg));
  const primary = clamp01(bowSun * rain * sunBreak * clear * 1.25);
  const secondary = clamp01(primary * 0.55); // secundário bem mais fraco
  const darkBand = clamp01(primary * 0.9);

  // fogbow: névoa/neblina (vis baixa + umidade alta) com Sol baixo atrás;
  // gotícula pequena apaga a cor — se a chuva é forte, quem manda é o arco
  const fog = clamp01((3500 - o.visM) / 3000) * smooth(0.72, 0.95, clamp01(o.humidity01));
  const fogbow = clamp01(
    sunUp * (1 - smooth(24, 38, o.sunElevDeg)) * fog * sunBreak * clear *
      (1 - 0.65 * rainGeneral) * 1.2,
  );

  // glória: anéis ao redor da sombra da aeronave projetada na nuvem/
  // chuva abaixo — exige estar acima da camada e Sol razoavelmente alto
  // p/ o ponto antissolar cair na nuvem (não no horizonte)
  const glory = clamp01(
    smooth(2, 10, o.sunElevDeg) * (1 - smooth(55, 75, o.sunElevDeg)) *
      clamp01(o.aboveCloud01) * smooth(0.18, 0.55, clamp01(o.cloudCover01)) *
      clear * 1.15,
  );

  // halo de 22°: cristais de gelo do cirrus; Sol no céu, sem exigir chuva
  const halo = clamp01(
    sunUp * (1 - smooth(58, 78, o.sunElevDeg)) * clamp01(o.cirrus01) * clear * 1.1,
  );

  return { primary, secondary, darkBand, fogbow, glory, halo };
}

/**
 * Chuva na direção do ponto antissolar a partir das células de
 * precipitação existentes (weatherCells do campo de nuvens): maior
 * intensidade ponderada pelo alinhamento com o azimute antissolar e
 * pela distância (célula colada no observador não forma arco; o arco
 * mora na cortina de chuva a quilômetros). Puro p/ testar.
 */
export function rainAhead01(
  cells: readonly { x: number; z: number; radius: number; intensity: number }[],
  camX: number,
  camZ: number,
  sunDirX: number,
  sunDirZ: number,
): number {
  const sl = Math.hypot(sunDirX, sunDirZ);
  if (sl < 1e-6) return 0; // Sol a pino: antissolar é o nadir, sem azimute
  const ax = -sunDirX / sl;
  const az = -sunDirZ / sl;
  let best = 0;
  for (const c of cells) {
    const dx = c.x - camX;
    const dz = c.z - camZ;
    const dist = Math.hypot(dx, dz);
    if (dist < 1) continue;
    const align = (dx * ax + dz * az) / dist; // 1 = bem na direção do arco
    if (align < 0.35) continue;
    // cortina útil: nem colada (dentro da chuva) nem além do alcance visual
    const rangeK = smooth(600, 2500, dist) * (1 - smooth(26000, 42000, dist));
    const v = clamp01(c.intensity) * smooth(0.35, 0.92, align) * rangeK;
    if (v > best) best = v;
  }
  return clamp01(best);
}
