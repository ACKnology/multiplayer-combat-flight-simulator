// Modelo puro das nuvens (sem three.js): deriva tipo/cobertura/base/vento da
// meteorologia já usada pela simulação e interpola entre leituras sem salto.
// Testável em node:test (src/sim/__tests__/cloudModel.test.ts).
//
// Convenções do mundo: x = leste, y = cima, z = sul (idem weather.sunVec).
// windDir é meteorológico: direção DE ONDE o vento sopra (graus verdadeiros).

export type CloudKind = "cumulus" | "stratus" | "cirrus" | "cb";
export type CloudQuality = "low" | "medium" | "high";

/** Subconjunto da meteorologia que interessa às nuvens (+ campos futuros opcionais). */
export interface CloudWxInput {
  cloud: number; // cobertura 0..1
  precip: number; // mm/h
  snow: number; // cm/h
  code: number; // WMO
  thunder: boolean;
  windMs: number;
  windDir: number; // de onde sopra
  humidity: number; // %
  tempC: number;
  visM: number;
  /** altura da base (m AGL), se um dia a fonte fornecer; senão estima-se pelo LCL */
  cloudBaseM?: number;
  cloudLow?: number; // 0..1 por camada, se a fonte fornecer
  cloudMid?: number;
  cloudHigh?: number;
  /** tipo pedido no clima simulado do hangar (manda na mistura) */
  cloudKind?: "none" | "cumulus" | "stratus" | "cirrus" | "cb" | "mixed";
  cloudTopM?: number;
}

export interface DeckParams {
  coverage: number; // 0..1 cobertura da camada stratus (limiar do ruído)
  baseM: number; // base da camada (m)
  topM: number; // topo da camada (m) — acima dele, mar de nuvens
  alpha: number; // 0..1 presença/opacidade da camada
}

export interface CloudState {
  cover: number; // 0..1
  opacity: number; // 0..1 opacidade global alvo
  baseM: number; // base das nuvens baixas/médias (m)
  weights: Record<CloudKind, number>; // soma 1 (mistura de tipos p/ novos spawns)
  wind: { x: number; z: number }; // vento no nível da nuvem (m/s), p/ onde sopra
  deck: DeckParams; // camada stratus atravessável (item 12)
}

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const D2R = Math.PI / 180;

/**
 * Vetor do vento (para onde sopra) a partir da direção meteorológica.
 * Vento de norte (0°) sopra para o sul => +z. De leste (90°) => -x (oeste).
 * `heightM` aplica cisalhamento simples: mais rápido e levemente girado em
 * altitude (mesmo sentido do windAt do engine, p/ coerência com a simulação).
 */
export function windVector(windDirFromDeg: number, windMs: number, heightM = 0): { x: number; z: number } {
  const hFrac = clamp(heightM / 2500, 0, 1);
  const sp = Math.max(0, windMs) * (1 + 0.55 * hFrac);
  const dir = (windDirFromDeg + 12 * hFrac) * D2R;
  return { x: -Math.sin(dir) * sp, z: Math.cos(dir) * sp };
}

/** Ponto de orvalho (Magnus) e nível de condensação por levantamento (LCL ≈ base do cumulus). */
export function cloudBaseFromLcl(tempC: number, humidity: number): number {
  const rh = clamp(humidity, 5, 100);
  const a = 17.625, b = 243.04;
  const gamma = Math.log(rh / 100) + (a * tempC) / (b + tempC);
  const dew = (b * gamma) / (a - gamma);
  return clamp(125 * Math.max(0, tempC - dew), 250, 3200);
}

/** Deriva o estado-alvo das nuvens de uma leitura meteorológica. */
export function deriveCloudState(wx: CloudWxInput): CloudState {
  const cover = clamp01(wx.cloud);
  const foggy = wx.code === 45 || wx.code === 48 || wx.visM < 1000;
  const stormy = wx.thunder || wx.code >= 95;
  const wet = wx.precip > 0.08 || wx.snow > 0.05;
  const heavy = wx.precip > 2.5 || wx.snow > 0.8;

  // mistura de tipos (aproximação honesta: a fonte atual só dá cobertura total
  // + código WMO; se um dia vierem camadas low/mid/high, elas mandam).
  const w: Record<CloudKind, number> = { cumulus: 0, stratus: 0, cirrus: 0, cb: 0 };
  if (wx.cloudKind && wx.cloudKind !== "mixed" && wx.cloudKind !== "none") {
    // clima simulado: o tipo escolhido domina (resto é mistura de fundo)
    w[wx.cloudKind] = 0.86;
    w.cumulus += wx.cloudKind === "cumulus" ? 0 : 0.08;
    w.stratus += wx.cloudKind === "stratus" ? 0 : 0.06;
  } else if (wx.cloudLow !== undefined || wx.cloudMid !== undefined || wx.cloudHigh !== undefined) {
    w.stratus = clamp01(wx.cloudLow ?? 0) * (wet || cover > 0.7 ? 1 : 0.45);
    w.cumulus = clamp01(wx.cloudLow ?? 0) * 0.7 + clamp01(wx.cloudMid ?? 0) * 0.5;
    w.cirrus = clamp01(wx.cloudHigh ?? 0);
    w.cb = stormy ? 0.55 : heavy ? 0.3 : 0;
  } else if (stormy) {
    w.cb = 0.5; w.cumulus = 0.3; w.stratus = 0.2;
  } else if (foggy) {
    w.stratus = 0.92; w.cumulus = 0.08;
  } else if (heavy) {
    w.cb = 0.28; w.stratus = 0.5; w.cumulus = 0.22;
  } else if (wet || cover > 0.78) {
    w.stratus = 0.62; w.cumulus = 0.3; w.cirrus = 0.08;
  } else if (cover > 0.45) {
    w.cumulus = 0.68; w.stratus = 0.2; w.cirrus = 0.12;
  } else if (cover > 0.12) {
    w.cumulus = 0.78; w.cirrus = 0.22;
  } else {
    // céu quase limpo: o pouco que há é cirrus alto / cumulus ralo
    w.cirrus = 0.55; w.cumulus = 0.45;
  }
  const sum = w.cumulus + w.stratus + w.cirrus + w.cb || 1;
  for (const k of Object.keys(w) as CloudKind[]) w[k] /= sum;

  let baseM = wx.cloudBaseM !== undefined && Number.isFinite(wx.cloudBaseM)
    ? clamp(wx.cloudBaseM, 80, 4500)
    : cloudBaseFromLcl(wx.tempC, wx.humidity);
  // tetos só na base ESTIMADA; base explícita (clima simulado) manda
  if (wx.cloudBaseM === undefined) {
    if (foggy) baseM = Math.min(baseM, 260);
    else if (w.stratus > 0.5) baseM = Math.min(baseM, 950); // teto baixo de stratus
    else if (stormy) baseM = Math.min(baseM, 1500);
  }

  const opacity = clamp01(0.32 + 0.62 * cover + Math.min(0.18, wx.precip * 0.03));
  const deck = deriveDeck(cover, w.stratus, baseM, wx.precip);
  if (wx.cloudTopM !== undefined && Number.isFinite(wx.cloudTopM)) {
    deck.topM = Math.max(deck.baseM + 80, Math.min(14000, wx.cloudTopM));
  }
  return { cover, opacity, baseM, weights: w, wind: windVector(wx.windDir, wx.windMs, baseM), deck };
}

/**
 * Camada stratus (deck) a partir da cobertura/tipo. A fonte atual não dá
 * base/topo da camada: base = estimativa (LCL/código, ver deriveCloudState),
 * espessura estimada pela cobertura/precipitação — declarado como estimativa.
 * Encoberto (cover>=0.88) força cobertura ~1: céu totalmente coberto, sem
 * buracos. Tempo de cumulus ralo não ganha deck (só as células volumétricas).
 */
export function deriveDeck(cover: number, stratusWeight: number, baseM: number, precip = 0): DeckParams {
  let coverage = clamp01(cover * (0.25 + 0.9 * stratusWeight));
  if (cover >= 0.88) coverage = Math.max(coverage, 0.98);
  else if (cover >= 0.75) coverage = Math.max(coverage, 0.82);
  const present = clamp01((coverage - 0.18) / 0.27); // some abaixo de ~0.18
  const thickness = clamp(220 + 380 * cover + Math.min(160, precip * 22), 200, 720);
  return {
    coverage,
    baseM,
    topM: baseM + thickness,
    alpha: present * (0.55 + 0.45 * coverage),
  };
}

/**
 * Alpha da camada num ponto de ruído n∈[0,1] (espelho puro do shader):
 * limiar pela cobertura; cobertura>=0.97 => 1 em todo ponto (sem buracos),
 * cobertura 0 => 0. Bordas suaves (soft) p/ não virar recorte duro.
 */
export function deckAlphaAt(noise: number, coverage: number, soft = 0.18): number {
  if (coverage >= 0.97) return 1;
  if (coverage <= 0.01) return 0;
  const t0 = 1 - coverage - soft, t1 = 1 - coverage + soft;
  const k = clamp01((noise - t0) / Math.max(1e-6, t1 - t0));
  return k * k * (3 - 2 * k);
}

/**
 * Densidade de névoa interna na altitude y dentro da camada (0 fora, ~1 no
 * miolo): entrar na camada derruba a visibilidade (voo por instrumento),
 * sair por cima devolve o céu e o mar de nuvens embaixo. Rampas de ~70 m
 * nas bordas p/ transição contínua, escala pela cobertura (buraco = menos
 * névoa em média).
 */
export function layerFogDensity(y: number, deck: DeckParams): number {
  if (deck.alpha <= 0.02) return 0;
  const ramp = 70;
  const inK = clamp01((y - (deck.baseM - ramp)) / (2 * ramp));
  const outK = clamp01(((deck.topM + ramp) - y) / (2 * ramp));
  const k = Math.min(inK, outK);
  const smooth = k * k * (3 - 2 * k);
  return clamp01(smooth * deck.coverage * (0.35 + 0.65 * deck.alpha));
}

/** Quantidade-alvo de células por qualidade/cobertura (monotônica na cobertura). */
export function targetCellCount(quality: CloudQuality, cover: number): number {
  const max = quality === "low" ? 30 : quality === "medium" ? 52 : 76;
  const c = clamp01(cover);
  if (c < 0.02) return 0;
  return Math.max(3, Math.round(max * Math.pow(c, 0.72)));
}

/** Puffs por célula (massa fundida, não bolotinha): escala com a qualidade. */
export function puffsPerCell(quality: CloudQuality, kind: CloudKind): number {
  const base = quality === "low" ? 0.55 : quality === "medium" ? 0.8 : 1;
  const n = kind === "cb" ? 30 : kind === "stratus" ? 18 : kind === "cirrus" ? 10 : 22;
  return Math.max(6, Math.round(n * base));
}

/** Teto de instâncias (1 draw call) por qualidade. */
export function maxPuffs(quality: CloudQuality): number {
  return quality === "low" ? 700 : quality === "medium" ? 1250 : 1900;
}

/**
 * Interpolação temporal entre leituras: o estado corrente persegue o alvo com
 * constante de tempo `tauSec` (exponencial). Posições das nuvens NÃO entram
 * aqui — elas derivam continuamente pelo vento corrente, então uma leitura
 * nova nunca teleporta nuvem alguma; só muda vento/cobertura/base aos poucos.
 */
export class CloudStateBlend {
  current: CloudState;
  target: CloudState;
  constructor(initial: CloudState) {
    this.current = structuredCloneState(initial);
    this.target = structuredCloneState(initial);
  }
  setTarget(s: CloudState) {
    this.target = structuredCloneState(s);
  }
  /** Avança dt segundos; retorna o estado corrente (referência interna). */
  step(dt: number, tauSec = 120): CloudState {
    if (dt <= 0) return this.current;
    const k = 1 - Math.exp(-dt / Math.max(1, tauSec));
    const c = this.current, t = this.target;
    c.cover += (t.cover - c.cover) * k;
    c.opacity += (t.opacity - c.opacity) * k;
    c.baseM += (t.baseM - c.baseM) * k;
    // vento como vetor: interpola sem o salto de 359°->0° da direção
    c.wind.x += (t.wind.x - c.wind.x) * k;
    c.wind.z += (t.wind.z - c.wind.z) * k;
    for (const key of Object.keys(c.weights) as CloudKind[]) {
      c.weights[key] += (t.weights[key] - c.weights[key]) * k;
    }
    c.deck.coverage += (t.deck.coverage - c.deck.coverage) * k;
    c.deck.baseM += (t.deck.baseM - c.deck.baseM) * k;
    c.deck.topM += (t.deck.topM - c.deck.topM) * k;
    c.deck.alpha += (t.deck.alpha - c.deck.alpha) * k;
    return c;
  }
}

function structuredCloneState(s: CloudState): CloudState {
  return { cover: s.cover, opacity: s.opacity, baseM: s.baseM, weights: { ...s.weights }, wind: { ...s.wind }, deck: { ...s.deck } };
}

/** Deriva contínua de uma posição pelo vento (m/s) durante dt. Puro. */
export function drift(x: number, z: number, wind: { x: number; z: number }, dt: number): { x: number; z: number } {
  return { x: x + wind.x * dt, z: z + wind.z * dt };
}

/**
 * Ponto de reciclagem: borda do campo do lado de onde o vento sopra (upwind),
 * para o fluxo entrar continuamente. `spread` (rad) e `distFrac` vêm de um RNG
 * do chamador (determinístico nos testes).
 */
export function recyclePoint(
  px: number, pz: number, radius: number,
  wind: { x: number; z: number }, spread: number, distFrac: number,
): { x: number; z: number } {
  const len = Math.hypot(wind.x, wind.z);
  // sem vento, recicla em qualquer borda (spread cobre o círculo via chamador)
  const baseAng = len > 0.05 ? Math.atan2(-wind.z, -wind.x) : 0;
  const ang = baseAng + spread;
  const dist = radius * clamp(distFrac, 0.7, 1);
  return { x: px + Math.cos(ang) * dist, z: pz + Math.sin(ang) * dist };
}

/** Escolhe o tipo de um novo spawn pela mistura de pesos (r em [0,1)). */
export function pickKind(weights: Record<CloudKind, number>, r: number): CloudKind {
  let acc = 0;
  for (const k of ["cb", "stratus", "cumulus", "cirrus"] as CloudKind[]) {
    acc += weights[k];
    if (r < acc) return k;
  }
  return "cumulus";
}

/** RNG determinístico (mulberry32) p/ layout dos puffs e testes. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Teto absoluto das nuvens (m AGL): nem o maior cumulonimbus passa daqui. */
export const MAX_CLOUD_TOP_M = 14000;

/**
 * Teto das nuvens do estado corrente (m AGL): o ponto mais alto que qualquer
 * camada/célula alcança. Acima dele NÃO há nuvem, névoa de tempestade nem céu
 * cinza — abre o azul e as nuvens viram mar de algodão embaixo. O topo
 * explícito do clima simulado manda, mas nunca abaixo do topo real das
 * células (CB sobe base+~5,2 km, cirrus mora ~9 km) nem acima do teto absoluto.
 */
export function cloudCeilingM(st: CloudState, explicitTopM?: number): number {
  let top = 0;
  if (st.deck.alpha > 0.02) top = Math.max(top, st.deck.topM);
  if (st.weights.cb > 0.12) top = Math.max(top, st.baseM + 5200);
  if (st.weights.cirrus > 0.25) top = Math.max(top, 9000);
  if (st.weights.cumulus > 0.2) top = Math.max(top, st.baseM + 1500);
  if (st.weights.stratus > 0.2) top = Math.max(top, st.baseM + 800);
  if (explicitTopM !== undefined && Number.isFinite(explicitTopM)) top = Math.max(top, explicitTopM);
  return Math.min(MAX_CLOUD_TOP_M, top);
}

/**
 * 0 = dentro/abaixo das nuvens (céu cinza, névoa da tempestade valem);
 * 1 = bem acima do teto (céu azul aberto). Transição suave ao furar o topo.
 */
export function aboveCloudK(yM: number, ceilingM: number): number {
  if (ceilingM <= 0) return 1;
  const k = clamp01((yM - (ceilingM - 100)) / 800);
  return k * k * (3 - 2 * k);
}
