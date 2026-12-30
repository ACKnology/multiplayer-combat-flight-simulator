// Condensação calculada pelo ponto de orvalho (Frente 3, item 2 — etapa 3).
// Módulo puro (sem three.js), testável em node:test.
//
// Princípio: simular a CAUSA, não desenhar o efeito. A queda de pressão
// sobre a asa / no núcleo do vórtice de ponta / na expansão transônica
// esfria o ar local (expansão isentrópica); se esse ar cruza o ponto de
// orvalho do ambiente REAL (temperatura + umidade da meteorologia,
// transportadas p/ a altitude do voo), condensa — e a força do efeito é
// quanto cruzou. Dia seco (spread grande) = nada aparece, nem a 7G;
// dia úmido (spread pequeno) = condensa cedo, inclusive névoa sobre a
// superfície superior da asa/fuselagem em curva forte.
//
// Antes (constantes, ainda usadas com o toggle desligado): cone de vapor
// por vaporConeStrength(mach, umidade) e fitas de ponta de asa por
// G > 3,2 / alfa, ignorando a umidade.

const clamp = (v: number, a: number, b: number) =>
  Math.max(a, Math.min(b, Number.isFinite(v) ? v : a));

/** Pressão de vapor de saturação (hPa) — Magnus/Alduchov–Eskridge sobre água. */
export function saturationVaporPressureHpa(tempC: number): number {
  const t = clamp(tempC, -80, 60);
  return 6.112 * Math.exp((17.67 * t) / (t + 243.5));
}

/** Ponto de orvalho (°C) a partir de temperatura e umidade relativa 0..1 (Magnus inverso). */
export function dewPointC(tempC: number, rh01: number): number {
  const t = clamp(tempC, -80, 60);
  const alpha = Math.log(clamp(rh01, 0.01, 1)) + (17.67 * t) / (243.5 + t);
  return (243.5 * alpha) / (17.67 - alpha);
}

export interface AmbientAir {
  /** temperatura do ar no nível do voo (°C) */
  tempC: number;
  /** pressão no nível do voo (hPa) */
  pressureHpa: number;
  /** umidade relativa no nível do voo 0..1 */
  rh01: number;
  /** ponto de orvalho no nível do voo (°C) */
  dewPointC: number;
  /** tempC − dewPointC: quanto o ar precisa esfriar p/ condensar (°C) */
  spreadC: number;
}

/**
 * Transporta a meteorologia de superfície (aeroporto) p/ o nível do voo.
 * A razão de mistura do vapor decai com a altura (escala ~2,2 km: a
 * atmosfera real seca com a altitude) e a pressão parcial do vapor
 * acompanha a pressão total; a temperatura/pressão ambientes vêm do
 * modelo que o sim já usa (airDensity: lapse rate + QNH). No solo
 * (altura 0) devolve exatamente a meteorologia de superfície.
 */
export function ambientAtAltitude(o: {
  surfaceTempC: number;
  surfaceRh01: number;
  heightAboveSurfaceM: number;
  ambientTempC: number;
  ambientPressureHpa: number;
}): AmbientAir {
  const h = Math.max(0, o.heightAboveSurfaceM || 0);
  const pAmb = clamp(o.ambientPressureHpa, 50, 1100);
  // pressão de superfície estimada a partir da do nível (escala ~7,6 km),
  // p/ a razão p/p_superfície valer 1 no solo em qualquer aeroporto
  const pSurf = pAmb * Math.exp(h / 7600);
  const eSurf = clamp(o.surfaceRh01, 0, 1) * saturationVaporPressureHpa(o.surfaceTempC);
  const eAmb = eSurf * (pAmb / pSurf) * Math.exp(-h / 2200);
  const rh01 = clamp(eAmb / saturationVaporPressureHpa(o.ambientTempC), 0, 1);
  const dew = dewPointC(o.ambientTempC, rh01);
  return {
    tempC: o.ambientTempC,
    pressureHpa: pAmb,
    rh01,
    dewPointC: dew,
    spreadC: Math.max(0, o.ambientTempC - dew),
  };
}

/**
 * Resfriamento local efetivo (°C) de uma expansão isentrópica com
 * coeficiente de pressão Cp (negativo = sucção; aqui entra |Cp|):
 *   p_local/p = 1 − |Cp|·(γ/2)·M²,  T_local/T = (p_local/p)^((γ−1)/γ)
 * `mixing` < 1 é a fração que sobrevive à mistura turbulenta com o ar
 * vizinho antes de condensar (o pico instantâneo de sucção é maior que
 * o resfriamento médio da parcela que de fato condensa) — é a calibração
 * que faz dia seco (spread ~19 °C a 25 °C/30% UR) não condensar nem a 7G,
 * enquanto dia úmido (spread ~2,7 °C a 25 °C/85% UR) condensa a ~3–4G.
 */
function expansionCoolingC(cpMag: number, mach: number, ambientTempC: number, mixing: number): number {
  const f = clamp(cpMag * 0.7 * mach * mach, 0, 0.45); // (γ/2) = 0,7
  const tK = ambientTempC + 273.15;
  return tK * (1 - Math.pow(1 - f, 0.2857)) * mixing; // (γ−1)/γ ≈ 0,2857
}

/** Força 0..1 a partir de quanto o resfriamento passou do spread (saturante). */
const strengthFromExcess = (coolingC: number, spreadC: number, scaleC: number) =>
  1 - Math.exp(-Math.max(0, coolingC - spreadC) / scaleC);

export interface CondensationInput {
  gForce: number;
  alphaRad: number;
  mach: number;
  speedMs: number;
  ambient: AmbientAir;
}

export interface CondensationStrengths {
  /** fitas de ponta de asa 0..1 */
  wingtip: number;
  /** névoa sobre a superfície superior da asa/fuselagem 0..1 (curva forte) */
  wingMist: number;
  /** cone de vapor transônico (Prandtl–Glauert) 0..1 */
  vaporCone: number;
  /** resfriamento local calculado por sítio (°C), p/ diagnóstico/teste */
  coolingC: { wingtip: number; wing: number; vaporCone: number };
  /** spread do ambiente (°C): limiar que o resfriamento precisa cruzar */
  spreadC: number;
}

/**
 * As três condensações pela MESMA conta: sucção (por G, alfa e Mach)
 * esfria; cruzou o orvalho, condensa; força = quanto cruzou.
 * - Ponta de asa: |Cp| cresce com a carga (G−1) e com o alfa; em alfa
 *   alto e baixa velocidade manda o núcleo do vórtice (ΔT ∝ (alfa·V)²,
 *   circulação ∝ CL·V), que é o rastro de ponta em aproximação/estol.
 * - Névoa sobre a asa: sucção média da superfície superior, menor que a
 *   do núcleo de ponta — só aparece em curva forte com ar úmido.
 * - Cone transônico: |Cp| da expansão segue o sino de Prandtl–Glauert
 *   (pico em Mach ~0,99, cauda supersônica curta), mas agora quem decide
 *   se aparece é o spread, não um piso fixo de umidade.
 */
export function condensationStrengths(o: CondensationInput): CondensationStrengths {
  const amb = o.ambient;
  const mach = clamp(o.mach, 0, 3);
  const load = Math.max(0, Math.abs(o.gForce || 0) - 1);
  const alphaExcess = Math.max(0, Math.abs(o.alphaRad || 0) - 0.05);

  // ponta de asa: sucção da asa + núcleo do vórtice (o maior dos dois)
  const tipCp = Math.min(1.6, 0.14 + 0.11 * load + 2.2 * alphaExcess);
  const tipSuctionC = expansionCoolingC(tipCp, mach, amb.tempC, 0.38);
  const vortexCoreC = o.speedMs > 40
    ? Math.min(15, (26 * Math.pow(Math.max(0, Math.abs(o.alphaRad || 0) - 0.06) * o.speedMs, 2)) / 2010)
    : 0;
  const tipCoolingC = Math.max(tipSuctionC, vortexCoreC);

  // superfície superior da asa/fuselagem: sucção média, mais fraca
  const wingCp = Math.min(0.95, 0.08 + 0.095 * load + 1.4 * alphaExcess);
  const wingCoolingC = expansionCoolingC(wingCp, mach, amb.tempC, 0.36);

  // cone transônico: sino de Prandtl–Glauert como |Cp| da expansão
  let coneCoolingC = 0;
  if (mach >= 0.82 && mach <= 1.3) {
    const bell = Math.exp(-Math.pow((mach - 0.99) / 0.075, 2));
    const tail = mach > 1.02 ? Math.max(0, 1 - (mach - 1.02) / 0.25) * 0.35 : 0;
    coneCoolingC = expansionCoolingC(0.55 * Math.max(bell, tail), mach, amb.tempC, 0.35);
  }

  // fitas/névoa desvanecem no transônico/supersônico (quem manda ali é o
  // cone); piso de 25% p/ curva forte transônica ainda deixar rastro
  const subsonicFade = 0.25 + 0.75 * clamp((1.02 - mach) / 0.12, 0, 1);

  return {
    wingtip: strengthFromExcess(tipCoolingC, amb.spreadC, 4) * subsonicFade,
    wingMist: Math.min(0.85, strengthFromExcess(wingCoolingC, amb.spreadC, 5)) * subsonicFade,
    vaporCone: strengthFromExcess(coneCoolingC, amb.spreadC, 4),
    coolingC: { wingtip: tipCoolingC, wing: wingCoolingC, vaporCone: coneCoolingC },
    spreadC: amb.spreadC,
  };
}
