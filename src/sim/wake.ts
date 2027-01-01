// Vórtices de esteira + esteira de condensação (contrail) calculados
// (Frente 3, item 3 + Frente 8 — etapa 10). Módulo puro (sem three.js),
// testável em node:test. O encaixe no three.js (segmentos, cordas,
// fitas) mora em wakeFx.ts; aqui só a matemática.
//
// Princípio: simular a CAUSA, não desenhar o efeito.
// - Esteira: a circulação Γ de cada vórtice de ponta nasce da
//   sustentação REAL do momento (Γ = L/(ρ·V·b₀), b₀ = π/4·envergadura
//   do carregamento elíptico; flap concentra o carregamento p/ dentro
//   e encolhe o b₀ efetivo). Pesado-lento-com-flap = Γ grande;
//   leve-rápido = Γ pequeno. As categorias leve/médio/pesado e a
//   separação de aproximação EMERGEM da conta, não de tabela.
// - Quem cruza a esteira amostra a velocidade induzida (Biot–Savart
//   de segmento finito, núcleo regularizado, imagem no solo) nos
//   pontos aerodinâmicos da asa/empenagem/deriva: o tranco de
//   rolagem/arfagem é o Δα local virando sustentação diferencial no
//   flightModel — igual p/ jogador e (visual) NPC.
// - Visibilidade dos vórtices: o núcleo esfria o ar (queda de pressão
//   do giro); se cruza o ponto de orvalho do ambiente real
//   (condensation.ts, etapa 3), condensa e desenha a corda branca.
//   Dia seco: a esteira existe invisível e o tranco surpreende.
// - Contrail: critério de Schmidt–Appleman decide a FORMAÇÃO
//   (temperatura/umidade/pressão no nível de voo + eficiência do
//   motor por classe); a PERSISTÊNCIA/espalhamento vêm da
//   supersaturação de gelo da camada. Sem critério, sem risco:
//   nada fixo/inventado.
//
// ESTIMATIVA DO PERFIL VERTICAL (honestidade): a meteorologia do
// observador (etapa 4) é de superfície, sem perfil vertical real.
// P/ o nível de voo estimamos: temperatura = ISA + anomalia da
// superfície decaindo com a altura (extrapolar o lapse de superfície
// até 11 km erraria feio nos trópicos: 30 °C no solo viraria −40 °C
// no FL350, quando o real é ≈ −54 °C); pressão = ISA × QNH;
// umidade de gelo = camada gaussiana centrada ~10,5 km cuja
// amplitude cresce com a cobertura de nuvens altas/cirrus e com a
// umidade de superfície. É estimativa documentada, não medição:
// com cirrus/umidade alta a camada supersatura e o risco persiste e
// vira cirrus; seco/sem nuvem alta, o risco é curto ou nem forma.

const clamp = (v: number, a: number, b: number) =>
  Math.max(a, Math.min(b, Number.isFinite(v) ? v : a));
const smooth01 = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export interface Vec3Like { x: number; y: number; z: number }

// ---------------------------------------------------------- categorias

/** Categoria de esteira ICAO pela massa máxima (só p/ rótulo/diagnóstico;
 *  a força vem da circulação calculada, não da categoria). */
export function wakeCategory(massKg: number): "leve" | "medio" | "pesado" {
  if (massKg > 136000) return "pesado";
  if (massKg >= 7000) return "medio";
  return "leve";
}

// ---------------------------------------------------------- circulação

export interface Circulation {
  /** circulação de cada vórtice (m²/s) */
  gamma: number;
  /** separação inicial entre os núcleos b₀ (m) */
  b0: number;
  /** velocidade de descida inicial do par Γ/(2πb₀) (m/s) */
  sinkMs: number;
  /** raio inicial do núcleo (m) */
  coreRadius0: number;
}

/**
 * Circulação do par de vórtices pela sustentação do momento:
 * Γ = L/(ρ·V·b₀). Exemplos (aproximação, flap, ρ≈1,15):
 * B737 62 t a 72 m/s → Γ≈320 m²/s, descida ≈2,2 m/s;
 * C172 1,05 t a 30 m/s → Γ≈42; F-16 9,5 t a 75 m/s → Γ≈138;
 * widebody ADS-B 300 t a 75 m/s → Γ≈830 (é o "pesado" de verdade).
 * Em cruzeiro (240 m/s, ρ≈0,38) o mesmo B737 fica em Γ≈237: a
 * velocidade derruba, o ar rarefeito devolve — por isso separação
 * vertical em cruzeiro também existe; o perigo clássico continua
 * sendo aproximação/decolagem, onde quem segue está lento e baixo.
 */
export function circulation(o: {
  liftN: number;
  rhoKgM3: number;
  speedMs: number;
  spanM: number;
  flaps01?: number;
}): Circulation {
  const span = Math.max(2, o.spanM);
  const flap = clamp(o.flaps01 ?? 0, 0, 1);
  // carregamento elíptico: b₀ = (π/4)·span; flap concentra a
  // sustentação na parte interna → b₀ efetivo menor → Γ maior
  const b0 = (Math.PI / 4) * span * (1 - 0.18 * flap);
  const v = Math.max(12, o.speedMs);
  const rho = clamp(o.rhoKgM3, 0.05, 1.4);
  const gamma = Math.max(0, o.liftN) / (rho * v * b0);
  return {
    gamma,
    b0,
    sinkMs: gamma / (2 * Math.PI * b0),
    // flap: núcleo do vórtice de borda de flap é mais concentrado
    coreRadius0: clamp(0.04 * span * (1 - 0.35 * flap), 0.35, 2.2),
  };
}

/**
 * Tempo característico de decaimento da circulação (s). Vórtice
 * forte em ar calmo dura minutos (o perigo real é 1–3 min atrás de
 * um pesado); turbulência ambiente quebra o par mais rápido.
 */
export function vortexDecayTauS(gamma: number, turbulence01 = 0): number {
  const tau = clamp(26 + gamma * 0.34, 24, 130);
  return tau * (1 - 0.45 * clamp(turbulence01, 0, 1));
}

/** Circulação restante na idade t: decaimento lento no início
 *  (fase de difusão) e rápido depois (instabilidade do par). */
export function gammaAtAge(gamma0: number, ageS: number, tauS: number): number {
  const k = Math.max(0, ageS) / Math.max(5, tauS);
  return gamma0 * Math.exp(-Math.pow(k, 1.6));
}

/** Raio do núcleo cresce por difusão turbulenta: r² = r₀² + 0,35·t. */
export function coreRadiusAt(coreRadius0: number, ageS: number): number {
  return Math.sqrt(coreRadius0 * coreRadius0 + 0.35 * Math.max(0, ageS));
}

/**
 * Visibilidade da corda do vórtice 0..1 pela condensação no núcleo:
 * a velocidade tangencial máxima vt = Γ/(2πr_c) derruba a pressão e
 * esfria o ar do núcleo (ΔT ≈ 2·vt²/(2·cp), fator 2 = calibração da
 * mistura, mesmo espírito do `mixing` de condensation.ts); cruzou o
 * spread (T − orvalho) do ambiente, condensa. B737 em aproximação:
 * vt≈35 m/s → resfriamento ≈1,2 °C → corda só com spread ≲1–2 °C
 * (dia bem úmido); caça a 5G: vt satura → condensa até spread
 * grande. Dia seco = 0 (esteira invisível, tranco presente).
 */
export function wakeVisibility(o: {
  gamma: number;
  coreRadiusM: number;
  spreadC: number;
}): { visibility01: number; coolingC: number; tangentialMs: number } {
  const vt = Math.min(95, o.gamma / (2 * Math.PI * Math.max(0.2, o.coreRadiusM)));
  const coolingC = Math.min(18, (2 * vt * vt) / 2010); // 2·cp ≈ 2010 J/(kg·K)
  const excess = Math.max(0, coolingC - Math.max(0, o.spreadC));
  return {
    visibility01: 1 - Math.exp(-excess / 1.6),
    coolingC,
    tangentialMs: vt,
  };
}

// ------------------------------------------------- velocidade induzida

/**
 * Um segmento do par de vórtices (trecho reto da esteira atrás da
 * aeronave geradora). Centro + vetor "direita" da geradora + eixo
 * (proa da geradora); os núcleos ficam em centro ± direita·halfSep.
 * Convenção de sinal: núcleo esquerdo (centro − direita·halfSep)
 * tem circulação +Γ ao longo do eixo; o direito, −Γ — entre os
 * núcleos o ar DESCE, fora SOBE, como na esteira real.
 */
export interface WakeSegment {
  cx: number; cy: number; cz: number;
  rx: number; ry: number; rz: number; // direita unitária da geradora
  ax: number; ay: number; az: number; // eixo unitário (proa)
  halfSep: number; // b₀/2 (cresce perto do solo: efeito solo)
  halfLen: number; // metade do comprimento do trecho
  gamma: number; // circulação atual (já decaída), magnitude
  coreR: number;
  groundY: number | null; // p/ vórtice-imagem no solo
  src?: string;
}

/** Velocidade induzida por UM núcleo finito (Biot–Savart) no ponto P. */
function coreInduced(
  px: number, py: number, pz: number,
  cx: number, cy: number, cz: number,
  ax: number, ay: number, az: number,
  halfLen: number, gammaSigned: number, coreR: number,
  out: Vec3Like,
) {
  const axp = cx - ax * halfLen, ayp = cy - ay * halfLen, azp = cz - az * halfLen;
  const bxp = cx + ax * halfLen, byp = cy + ay * halfLen, bzp = cz + az * halfLen;
  const r1x = px - axp, r1y = py - ayp, r1z = pz - azp;
  const r2x = px - bxp, r2y = py - byp, r2z = pz - bzp;
  const l1 = Math.hypot(r1x, r1y, r1z), l2 = Math.hypot(r2x, r2y, r2z);
  if (l1 < 1e-6 || l2 < 1e-6) return;
  // r1 × r2
  const crx = r1y * r2z - r1z * r2y;
  const cry = r1z * r2x - r1x * r2z;
  const crz = r1x * r2y - r1y * r2x;
  const cr2 = crx * crx + cry * cry + crz * crz;
  const segLen = 2 * halfLen;
  if (cr2 < 1e-9 || segLen < 1e-6) return;
  const dPerp = Math.sqrt(cr2) / segLen; // distância do ponto à reta do núcleo
  // (B−A)·(r̂1 − r̂2)
  const lx = bxp - axp, ly = byp - ayp, lz = bzp - azp;
  const dot = lx * (r1x / l1 - r2x / l2) + ly * (r1y / l1 - r2y / l2) + lz * (r1z / l1 - r2z / l2);
  // regularização do núcleo (Lamb–Oseen aproximado): dentro do núcleo
  // a velocidade tangencial cai p/ zero no centro em vez de explodir
  const reg = (dPerp * dPerp) / (dPerp * dPerp + coreR * coreR);
  const f = ((gammaSigned / (4 * Math.PI)) * dot * reg) / cr2;
  out.x += crx * f; out.y += cry * f; out.z += crz * f;
}

/**
 * Velocidade induzida total (m/s, mundo) no ponto, somando os pares
 * de vórtices (+ imagens no solo quando o segmento está baixo: a
 * imagem freia a descida e empurra os núcleos p/ os lados — efeito
 * solo real). Segmentos da própria aeronave (`excludeSrc`) fora.
 */
export function inducedVelocityAt(
  px: number, py: number, pz: number,
  segments: readonly WakeSegment[],
  excludeSrc?: string,
): Vec3Like & { strengthMs: number } {
  const out = { x: 0, y: 0, z: 0, strengthMs: 0 };
  for (const s of segments) {
    if (excludeSrc && s.src === excludeSrc) continue;
    if (s.gamma < 1) continue;
    // rejeição barata: longe do centro, contribuição desprezível
    const dx = px - s.cx, dy = py - s.cy, dz = pz - s.cz;
    const reach = 420 + s.halfLen;
    if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
    const lx = s.cx - s.rx * s.halfSep, ly = s.cy - s.ry * s.halfSep, lz = s.cz - s.rz * s.halfSep;
    const rxp = s.cx + s.rx * s.halfSep, ryp = s.cy + s.ry * s.halfSep, rzp = s.cz + s.rz * s.halfSep;
    coreInduced(px, py, pz, lx, ly, lz, s.ax, s.ay, s.az, s.halfLen, s.gamma, s.coreR, out);
    coreInduced(px, py, pz, rxp, ryp, rzp, s.ax, s.ay, s.az, s.halfLen, -s.gamma, s.coreR, out);
    if (s.groundY !== null && s.cy - s.groundY < 6 * s.halfSep + 12) {
      const g2 = 2 * s.groundY;
      coreInduced(px, py, pz, lx, g2 - ly, lz, s.ax, s.ay, s.az, s.halfLen, -s.gamma, s.coreR, out);
      coreInduced(px, py, pz, rxp, g2 - ryp, rzp, s.ax, s.ay, s.az, s.halfLen, s.gamma, s.coreR, out);
    }
  }
  // teto de sanidade (núcleo colado na asa): tranco forte, sem explodir
  const m = Math.hypot(out.x, out.y, out.z);
  const cap = 20;
  if (m > cap) { const k = cap / m; out.x *= k; out.y *= k; out.z *= k; }
  out.strengthMs = Math.min(m, cap);
  return out;
}

// ------------------------------------------------------ Schmidt–Appleman

/** Pressão de vapor de saturação sobre GELO (hPa) — Magnus p/ gelo. */
export function saturationVaporPressureIceHpa(tempC: number): number {
  const t = clamp(tempC, -90, 10);
  return 6.112 * Math.exp((22.46 * t) / (t + 272.62));
}

/** Pressão de vapor de saturação sobre ÁGUA (hPa) — mesmo Magnus de condensation.ts. */
export function saturationVaporPressureWaterHpa(tempC: number): number {
  const t = clamp(tempC, -90, 60);
  return 6.112 * Math.exp((17.67 * t) / (t + 243.5));
}

/** UR sobre água a partir da UR sobre gelo (a −50 °C, gelo 100% ≈ água 62%). */
export function rhWaterFromIce(rhIce01: number, tempC: number): number {
  return clamp(
    (rhIce01 * saturationVaporPressureIceHpa(tempC)) /
      Math.max(1e-6, saturationVaporPressureWaterHpa(tempC)),
    0, 1.2,
  );
}

/**
 * Eficiência propulsiva global η por classe de motor (a do critério
 * de Schmidt–Appleman): bypass alto moderno converte mais energia
 * em empuxo e menos em calor → forma contrail em ar mais quente.
 * Pós-combustão derruba a eficiência (muito calor, pouco empuxo
 * extra) → precisa de ar bem mais frio.
 */
export function engineEfficiency(
  cls: "fighter" | "jet" | "bypass" | "piston",
  afterburnerActive: boolean,
): number {
  if (afterburnerActive) return 0.12;
  return cls === "bypass" ? 0.36 : cls === "jet" ? 0.3 : cls === "fighter" ? 0.24 : 0.15;
}

export interface SchmidtAppleman {
  forms: boolean;
  /** temperatura ambiente máxima que ainda forma, nestas condições (°C) */
  thresholdC: number;
  /** thresholdC − tempC: positivo = forma, e quanto sobra (°C) */
  marginC: number;
  /** inclinação G da linha de mistura (hPa/K) */
  slopeGHpaPerK: number;
  /** temperatura do ponto de tangência da linha de mistura (°C) */
  tangentC: number;
}

/**
 * Critério de Schmidt–Appleman: a pluma mistura ar ambiente com
 * vapor/ calor do escapamento ao longo da linha de mistura
 * e = e_amb + G·(T − T_amb), G = EI_H2O·cp·p/(ε·Q·(1−η))
 * (EI_H2O = 1,25 kg/kg, Q = 43 MJ/kg). Forma contrail se a linha
 * cruza a saturação sobre água. Limiares típicos (bypass η=0,36):
 * FL350/250 hPa e UR_água 60% → forma abaixo de ≈ −47,6 °C
 * (ISA no FL350 é −54 °C: forma); FL300 → ≈ −45,8 °C (ISA −44 °C:
 * não forma); caça η=0,24 no FL350 → ≈ −49,2 °C; com PC η=0,12 →
 * ≈ −50,7 °C. No solo (1013 hPa) só abaixo de ≈ −33 °C.
 */
export function schmidtAppleman(o: {
  tempC: number;
  pressureHpa: number;
  rhWater01: number;
  efficiency: number;
}): SchmidtAppleman {
  const p = clamp(o.pressureHpa, 40, 1100);
  const eta = clamp(o.efficiency, 0.02, 0.6);
  const G = (1.25 * 1004 * p) / (0.622 * 43e6 * (1 - eta)); // hPa/K
  // ponto de tangência T_LM: de_sat/dT = G (bisseção; derivada
  // numérica do Magnus sobre água, monotônica em T)
  const desdT = (t: number) =>
    (saturationVaporPressureWaterHpa(t + 0.05) - saturationVaporPressureWaterHpa(t - 0.05)) / 0.1;
  let lo = -85, hi = 5;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (desdT(mid) < G) lo = mid; else hi = mid;
  }
  const tangentC = (lo + hi) / 2;
  const eTangent = saturationVaporPressureWaterHpa(tangentC);
  // temperatura-limiar ambiente: a linha de mistura tangencia a
  // saturação: e_sat(T_LM) − G·(T_LM − T) = UR·e_sat(T)
  const rh = clamp(o.rhWater01, 0, 1.05);
  const f = (t: number) => eTangent - G * (tangentC - t) - rh * saturationVaporPressureWaterHpa(t);
  let tLo = -90, tHi = tangentC;
  if (f(tHi) <= 0) {
    // ambiente já saturado/super-saturado sobre água: forma sempre
    return { forms: true, thresholdC: tangentC, marginC: tangentC - o.tempC, slopeGHpaPerK: G, tangentC };
  }
  for (let i = 0; i < 60; i++) {
    const mid = (tLo + tHi) / 2;
    if (f(mid) > 0) tHi = mid; else tLo = mid;
  }
  const thresholdC = (tLo + tHi) / 2;
  return {
    forms: o.tempC <= thresholdC,
    thresholdC,
    marginC: thresholdC - o.tempC,
    slopeGHpaPerK: G,
    tangentC,
  };
}

// ------------------------------------------- perfil vertical estimado

export interface UpperAirEstimate {
  tempC: number;
  pressureHpa: number;
  /** umidade relativa sobre gelo 0..~1,28 (>1 = supersaturado) */
  rhIce01: number;
  rhWater01: number;
}

/**
 * Estimativa do ar no nível de voo a partir da meteorologia de
 * superfície do observador (sem perfil vertical real — ver cabeçalho).
 * Temperatura ISA + anomalia de superfície decaindo; pressão ISA×QNH;
 * camada de umidade de gelo ~10,2 km alimentada por nuvem alta/
 * cirrus + umidade de superfície. Cenários: superfície úmida (85%)
 * com cirrus (70%) → UR_gelo ≈105% no FL350 (persistente); seco
 * (30%) sem nuvem alta → ≈41% (risco curto); intermediário → ≈50%
 * (risco de ~25 s). Abaixo de ~7 km a camada some e o critério de
 * Schmidt–Appleman normalmente já barra a formação pelo calor.
 */
export function estimateUpperAir(o: {
  altMslM: number;
  surfaceTempC: number;
  surfaceRh01: number;
  cloud01: number;
  cloudHigh01?: number;
  cirrus01?: number;
  qnhHpa: number;
}): UpperAirEstimate {
  const h = clamp(o.altMslM, -300, 20000);
  const isaTempC = h <= 11000 ? 15 - 0.0065 * h : -56.5;
  const anomaly = (o.surfaceTempC - 15) * Math.exp(-Math.max(0, h) / 4500);
  const tempC = isaTempC + anomaly;
  const isaPressure = h <= 11000
    ? 1013.25 * Math.pow(Math.max(0.05, 1 - 2.25577e-5 * h), 5.25588)
    : 226.3 * Math.exp(-(h - 11000) / 6341);
  const pressureHpa = isaPressure * (clamp(o.qnhHpa, 900, 1080) / 1013.25);
  const highCloud = Math.max(
    clamp(o.cloudHigh01 ?? clamp(o.cloud01, 0, 1) * 0.55, 0, 1),
    clamp(o.cirrus01 ?? 0, 0, 1),
  );
  const surfRh = clamp(o.surfaceRh01, 0, 1);
  const layerAmp = 0.18 + 0.75 * highCloud + 0.3 * surfRh;
  const layer = Math.exp(-Math.pow((h - 10500) / 3000, 2));
  const rhIce01 = clamp(
    0.1 + 0.2 * surfRh * Math.exp(-Math.max(0, h) / 5000) + layerAmp * layer,
    0.03, 1.28,
  );
  return { tempC, pressureHpa, rhIce01, rhWater01: rhWaterFromIce(rhIce01, tempC) };
}

/**
 * Persistência do contrail pela supersaturação de gelo da camada:
 * UR_gelo < 100% o gelo sublima (risco curto, dezenas de segundos);
 * ≥100% os cristais crescem, o risco alarga e vira cirrus
 * (persistente, dezenas de minutos — o teto de segmentos corta o
 * rabo mais velho, como o LOD manda).
 */
export function contrailPersistence(rhIce01: number): {
  lifeS: number;
  widthGrowthMs: number;
  persistent: boolean;
} {
  const rh = clamp(rhIce01, 0, 1.3);
  const sub = 10 + 140 * Math.pow(clamp((rh - 0.3) / 0.7, 0, 1), 2);
  const persistK = smooth01(0.97, 1.08, rh);
  return {
    lifeS: sub + 1700 * persistK,
    widthGrowthMs: 0.35 + 2.4 * persistK + 0.8 * smooth01(0.8, 1.0, rh),
    persistent: rh >= 1,
  };
}

/** Opacidade do trecho de contrail: nasce, alarga diluindo e some no fim da vida. */
export function contrailAlpha(o: {
  ageS: number;
  lifeS: number;
  widthM: number;
  width0M: number;
  strength01: number;
}): number {
  const k = clamp(o.ageS / Math.max(1, o.lifeS), 0, 1);
  // nasce como vapor contínuo junto à aeronave (a cabeça viva do
  // WakeSystem cobre o trecho até ela); ~1,2 s p/ o risco fechar,
  // sem o degrau de segmentos que o nascimento lento criava
  const born = clamp(o.ageS / 1.2, 0, 1);
  const dilute = Math.pow(Math.max(1, o.width0M) / Math.max(1, o.widthM), 0.55);
  return clamp(o.strength01, 0, 1) * 0.62 * born * dilute * Math.pow(1 - k, 1.35);
}

// ------------------------------------------------------------- vento

/**
 * Perfil de vento estimado p/ deriva dos segmentos: o vento de
 * superfície acelera com a altura (camada limite → vento de
 * altitude, até ~2,9×) e gira (veer no hemisfério norte, backing no
 * sul — `latSign` = sinal da latitude). O cisalhamento entre
 * camadas é o que estica/desloca o contrail e a esteira com o tempo.
 */
export function windProfile(
  surfaceWind: { x: number; z: number },
  altAglM: number,
  latSign = -1,
): Vec3Like {
  const h = Math.max(0, altAglM);
  const speedK = 1 + 1.9 * (1 - Math.exp(-h / 6500));
  const veerRad = (28 * Math.PI) / 180 * (1 - Math.exp(-h / 8000)) * (latSign >= 0 ? 1 : -1);
  const cos = Math.cos(veerRad), sin = Math.sin(veerRad);
  // plano XZ (x = leste, z = sul): ângulo crescente = horário visto de cima
  return {
    x: (surfaceWind.x * cos - surfaceWind.z * sin) * speedK,
    y: 0,
    z: (surfaceWind.x * sin + surfaceWind.z * cos) * speedK,
  };
}
