/**
 * DANOS AMBIENTAIS (Frente 9 — 31/12/2026).
 *
 * Granizo, turbulência de CB, gelo, raio e wind shear como CAUSA
 * física localizada: o perigo mora onde a célula está (o mesmo campo
 * de células do radar WX/sombra/cortina da etapa 9), não no clima
 * regional inteiro. Fora da célula não há granizo nem gelo de nuvem,
 * mesmo com trovoada no METAR regional; dentro do núcleo, a exposição
 * cobra por peça na saúde contínua da Frente 7 (bordos de ataque,
 * canopy e superfícies de comando primeiro).
 *
 * Fontes, sem inventar dado:
 *  - clima real: /api/weather estendida com perfil Open-Meteo
 *    (freezing_level_height, cape, lifted_index, convective_inhibition
 *    e níveis de pressão 1000–300 hPa: temperatura, umidade, nuvem,
 *    vento e altura geopotencial). Temperatura no nível de voo e
 *    nível de congelamento saem do perfil quando ele existe;
 *  - sem perfil (clima simulado do hangar, fonte fora do ar ou campo
 *    ausente na resposta): estimativa DOCUMENTADA por lapse rate
 *    padrão de 6,5 °C/km sobre a superfície e energia convectiva
 *    estimada de trovoada/granizo/turbulência pedidos — o snapshot
 *    diz "perfil estimado" p/ ninguém confundir com sondagem real.
 *
 * Habilidade gerenciável (não é dado de morte): granizo cobra
 * intensidade × velocidade² (desacelerar e sair da célula salva);
 * turbulência de CB cobra estresse estrutural crescente com a
 * velocidade (reduzir p/ velocidade de penetração preserva a
 * estrutura já enfraquecida — o passo de G da Frente 7 continua
 * valendo); gelo acumula em nuvem úmida perto do nível de
 * congelamento e degrada sustentação/arrasto/estol até sair da
 * nuvem, descer p/ ar quente ou ligar o anti-gelo (F6); raio derruba
 * rádio/sistemas por um tempo e marca a fuselagem, sem explodir
 * ninguém; wind shear/microburst na final é vento de verdade
 * (outflow + downdraft da célula convectiva perto do solo) — a
 * arremetida salva, insistir cobra no toque pela física.
 *
 * Módulo puro (sem THREE), testável em node. Vale p/ jogador, NPC do
 * circuito e cópia ADS-B rompida: todos amostram o mesmo campo.
 */
import type { Weather } from "./weather";
import { localPrecipAt, clamp01, type WxCell, type WxPrecipInput, type PrecipKind } from "./wxField";
import type { PartDamageState, HealthPartId } from "./partDamage";
import type { PartId } from "./damageModel";

const clamp = (v: number, a: number, b: number) =>
  Math.max(a, Math.min(b, Number.isFinite(v) ? v : a));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * Decaimento vertical da turbulência REGIONAL (preset/METAR): ela
 * mora na camada limite e na convecção baixa — cheia até ~900 m AGL
 * e caindo exponencialmente acima. A 35–40 mil pés em céu azul o
 * fator é ~0 (antes era um piso eterno de 40% do preset: sacudia
 * para sempre acima das nuvens). Dentro/perto de célula quem manda
 * é o termo localizado (cloudTurb/envHazard), que já decai com a
 * distância horizontal e vertical da célula.
 */
export function regionalTurbFactor(aglM: number): number {
  if (!Number.isFinite(aglM) || aglM <= 900) return 1;
  return Math.exp(-(aglM - 900) / 1600);
}

/**
 * Fator de turbulência com contato no solo: parada = ZERO (aeronave
 * estacionada não treme, nem em preset de tempestade); rolando,
 * cresce suave e pequeno com a velocidade no solo — o tranco de
 * verdade volta ao sair do chão.
 */
export function groundTurbFactor(contact: boolean, groundSpeedMs: number): number {
  if (!contact) return 1;
  return 0.15 * smooth(3, 30, Math.max(0, groundSpeedMs || 0));
}

/**
 * Taxa de estresse estrutural de CB (perda de saúde/s da asa antes
 * do fator de velocidade): núcleo cobra de forma perceptível numa
 * travessia de dezenas de segundos, borda/topo quase nada — sem
 * morte instantânea. Antes: limiar 0,55 com quadrado × 0,03 era
 * desprezível fora do núcleo perfeito.
 */
export function cbStressRate(turb01: number, cb01: number): number {
  const intensity = Math.max(clamp01(turb01), clamp01(cb01) * 0.95);
  const excess = Math.max(0, intensity - 0.4);
  return Math.pow(excess, 1.5) * 0.025;
}

/** Um nível do perfil vertical (Open-Meteo, níveis de pressão). */
export interface WxProfileLevel {
  pressureHpa: number;
  heightM: number; // altura geopotencial (m MSL)
  tempC: number;
  rh01: number; // 0..1
  cloud01: number; // 0..1
  windMs: number;
  windDir: number; // de onde sopra (graus)
}

/** Perigo ambiental amostrado num ponto (onde a aeronave está). */
export interface EnvHazard {
  /** granizo local 0..1 (0 fora da cortina da célula) */
  hail01: number;
  precipRateMmH: number;
  precipKind: PrecipKind;
  inCurtain: boolean;
  /** dentro de nuvem 0..1 (célula ou deck) e dentro de CB 0..1 */
  inCloud01: number;
  cb01: number;
  /** turbulência local 0..1 (cortina/CB) */
  turb01: number;
  /** potencial de formação de gelo 0..1 neste ponto/nível */
  icing01: number;
  /** temperatura do ar no nível (°C) e nível de congelamento (m MSL) */
  tempC: number;
  freezingLevelMslM: number;
  /** true = sem perfil real: lapse rate estimado (documentado) */
  profileEstimated: boolean;
  /** energia convectiva regional 0..1 (CAPE/LI/CIN ou estimativa) */
  convective01: number;
  /** exposição a raio 0..1 (núcleo de CB >> perto da célula) */
  lightning01: number;
  /** wind shear/microburst perto do solo 0..1 + vento induzido (m/s) */
  shear01: number;
  shearWind: { x: number; y: number; z: number };
}

export const NO_HAZARD: EnvHazard = {
  hail01: 0, precipRateMmH: 0, precipKind: "rain", inCurtain: false,
  inCloud01: 0, cb01: 0, turb01: 0, icing01: 0, tempC: 15,
  freezingLevelMslM: 3000, profileEstimated: true, convective01: 0,
  lightning01: 0, shear01: 0, shearWind: { x: 0, y: 0, z: 0 },
};

/** Entrada do campo de precipitação a partir da meteorologia. */
export function precipInputOf(wx: Weather, windX = 0, windZ = 0): WxPrecipInput {
  return {
    precipMmH: wx.precip, snowCmH: wx.snow,
    // código WMO 96/99 é trovoada COM granizo observado: sem o campo
    // simulado `hail`, o código real já diz que há granizo na célula
    hail01: wx.hail ?? (wx.code === 99 ? 0.85 : wx.code === 96 ? 0.6 : 0),
    thunder: wx.thunder, code: wx.code,
    humidity01: wx.humidity / 100, tempC: wx.tempC, windX, windZ,
  };
}

/**
 * Energia convectiva 0..1: CAPE manda (2500 J/kg ≈ ambiente severo),
 * LI muito negativo soma, CIN alto (tampa) segura. Sem CAPE (clima
 * simulado/offline), estima do que foi pedido/observado: trovoada,
 * granizo e turbulência — estimativa declarada, não sondagem.
 */
export function convective01Of(wx: Weather): number {
  if (typeof wx.capeJkg === "number" && Number.isFinite(wx.capeJkg)) {
    let k = clamp01(wx.capeJkg / 2500);
    if (typeof wx.liftedIndex === "number") k += clamp((-wx.liftedIndex - 2) / 14, -0.12, 0.25);
    if (typeof wx.convectiveInhibition === "number") {
      k -= clamp01((wx.convectiveInhibition - 75) / 300) * 0.35;
    }
    // trovoada observada com CAPE baixo do modelo: o céu já decidiu
    if (wx.thunder) k = Math.max(k, 0.45);
    return clamp01(k);
  }
  return clamp01(
    (wx.thunder ? 0.55 : 0) + (wx.hail ?? 0) * 0.35 +
    (wx.turbulence ?? 0) * 0.3 + (wx.code >= 95 ? 0.15 : 0),
  );
}

/** Interpola um campo do perfil na altitude MSL (null sem perfil). */
function profileAt(wx: Weather, mslM: number): { tempC: number; rh01: number; cloud01: number } | null {
  const p = wx.profile;
  if (!p || p.length < 2) return null;
  const sorted = [...p].sort((a, b) => a.heightM - b.heightM);
  if (mslM <= sorted[0].heightM) {
    const l = sorted[0];
    // abaixo do nível mais baixo: lapse a partir dele
    return { tempC: l.tempC + (l.heightM - mslM) * 0.0065, rh01: l.rh01, cloud01: l.cloud01 };
  }
  for (let i = 1; i < sorted.length; i++) {
    if (mslM <= sorted[i].heightM) {
      const a = sorted[i - 1], b = sorted[i];
      const f = (mslM - a.heightM) / Math.max(1, b.heightM - a.heightM);
      return {
        tempC: a.tempC + (b.tempC - a.tempC) * f,
        rh01: a.rh01 + (b.rh01 - a.rh01) * f,
        cloud01: a.cloud01 + (b.cloud01 - a.cloud01) * f,
      };
    }
  }
  const top = sorted[sorted.length - 1];
  return { tempC: top.tempC - (mslM - top.heightM) * 0.0065, rh01: top.rh01, cloud01: top.cloud01 };
}

/**
 * Temperatura no nível + nível de congelamento. Com perfil real,
 * interpola; sem, lapse rate padrão de 6,5 °C/km sobre a superfície
 * (a mesma estimativa que o wxField já usava p/ tipo de precipitação).
 */
export function airTempAt(wx: Weather, aglM: number, elevM: number): {
  tempC: number; rh01: number; freezingLevelMslM: number; estimated: boolean;
} {
  const msl = aglM + elevM;
  const prof = profileAt(wx, msl);
  let freezing: number | undefined =
    typeof wx.freezingLevelM === "number" && Number.isFinite(wx.freezingLevelM)
      ? wx.freezingLevelM : undefined;
  if (freezing === undefined && wx.profile && wx.profile.length >= 2) {
    const sorted = [...wx.profile].sort((a, b) => a.heightM - b.heightM);
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1], b = sorted[i];
      if (a.tempC > 0 && b.tempC <= 0) {
        freezing = a.heightM + ((b.heightM - a.heightM) * a.tempC) / Math.max(0.01, a.tempC - b.tempC);
        break;
      }
    }
    if (freezing === undefined) freezing = sorted[0].tempC <= 0 ? sorted[0].heightM : elevM + 6500;
  }
  if (prof) {
    return {
      tempC: prof.tempC, rh01: prof.rh01,
      freezingLevelMslM: freezing ?? elevM + clamp((wx.tempC / 6.5) * 1000, 0, 6500),
      estimated: false,
    };
  }
  return {
    tempC: wx.tempC - 6.5 * (Math.max(0, aglM) / 1000),
    rh01: clamp01(wx.humidity / 100),
    freezingLevelMslM: freezing ?? elevM + clamp((wx.tempC / 6.5) * 1000, 0, 6500),
    estimated: true,
  };
}

/**
 * Amostra o perigo no ponto. `pos.y` é altura no mundo (≈ AGL, como
 * as células nascem); `elevM` é a elevação do aeroporto p/ converter
 * ao MSL do perfil. `cloudOverride` deixa o jogador usar a densidade
 * de nuvem que o render já amostrou (mesma célula, leitura fina).
 */
export function envHazardAt(
  cells: readonly WxCell[],
  wx: Weather,
  pos: { x: number; y: number; z: number },
  o: {
    elevM: number;
    windX?: number; windZ?: number;
    deck?: { coverage: number; alpha: number; baseM: number; topM: number };
    cloudOverride?: { density: number; isCB: boolean };
  },
): EnvHazard {
  const wxIn = precipInputOf(wx, o.windX ?? 0, o.windZ ?? 0);
  const lp = localPrecipAt(cells, wxIn, pos.x, pos.y, pos.z, o.deck);
  const air = airTempAt(wx, pos.y, o.elevM);
  const convective01 = convective01Of(wx);

  // geometria das células: dentro da elipse e entre base/topo
  let inCloud01 = 0;
  let cb01 = 0;
  let nearCb01 = 0; // CB perto (raio/shear alcançam além da borda)
  let shear01 = 0;
  const shearWind = { x: 0, y: 0, z: 0 };
  for (const c of cells) {
    if (c.fade <= 0.02 || c.kind === "cirrus") continue;
    const dx = pos.x - c.x, dz = pos.z - c.z;
    const q2 = (dx / c.rx) ** 2 + (dz / c.rz) ** 2;
    const dist = Math.hypot(dx, dz);
    const vert = smooth(c.baseM - 260, c.baseM + 160, pos.y) *
      (1 - smooth(c.topM - 200, c.topM + 320, pos.y));
    if (q2 < 2.6 && vert > 0) {
      const prof = Math.exp(-q2 * 1.25) * vert * c.fade;
      const dens = prof * (c.kind === "cb" ? 1 : c.kind === "stratus" ? 0.72 : 0.85);
      inCloud01 = Math.max(inCloud01, clamp01(dens * (0.45 + 0.55 * c.intensity + 0.3)));
      if (c.kind === "cb") cb01 = Math.max(cb01, clamp01(prof * (0.35 + 0.65 * c.intensity)));
    }
    if (c.kind === "cb") {
      const reach = Math.max(c.rx, c.rz) * 2.4 + 1200;
      if (dist < reach) {
        nearCb01 = Math.max(nearCb01,
          clamp01((1 - dist / reach) * c.intensity * c.fade));
      }
      // microburst/outflow: célula convectiva precipitante perto do
      // solo empurra ar p/ fora e p/ baixo. Na final, atravessar o
      // outflow é ganho de proa seguido de perda + downdraft — o
      // wind shear clássico, como vento de verdade no modelo.
      if (pos.y < 750 && c.intensity > 0.35) {
        const reachS = Math.max(c.rx, c.rz) * 1.9 + 900;
        if (dist < reachS) {
          const lowK = 1 - smooth(320, 750, pos.y);
          const strength = clamp01(c.intensity * c.fade * (0.35 + 0.65 * convective01) *
            clamp01(lp.rateMmH / 14 + 0.35));
          const k = strength * lowK * clamp01(1.15 - dist / reachS);
          if (k > shear01) {
            shear01 = k;
            const inv = dist > 40 ? 1 / dist : 0;
            // outflow horizontal (afasta do centro) + downdraft no núcleo
            const out = 13 * k * smooth(0.12, 0.75, dist / reachS);
            shearWind.x = dx * inv * out;
            shearWind.z = dz * inv * out;
            shearWind.y = -7.5 * k * (1 - smooth(0.35, 1, dist / reachS));
          }
        }
      }
    }
  }
  if (o.deck && o.deck.alpha > 0.2 && pos.y > o.deck.baseM - 120 && pos.y < o.deck.topM + 160) {
    inCloud01 = Math.max(inCloud01, clamp01(o.deck.alpha * o.deck.coverage));
  }
  if (o.cloudOverride) {
    inCloud01 = Math.max(inCloud01, clamp01(o.cloudOverride.density));
    if (o.cloudOverride.isCB) cb01 = Math.max(cb01, clamp01(o.cloudOverride.density));
  }

  // gelo: nuvem úmida (água super-resfriada) entre +2 e −22 °C, pico
  // −1..−12 °C; chuva congelante forma gelo mesmo abaixo da base.
  const t = air.tempC;
  const tempBand = smooth(2.5, 0.5, t) * (1 - smooth(-22, -30, t)) *
    (0.55 + 0.45 * smooth(-16, -8, t));
  const moisture = clamp01(0.35 + 0.65 * air.rh01);
  let icing01 = clamp01(inCloud01 * tempBand * moisture * (0.7 + 0.5 * cb01));
  if (lp.kind === "freezing" && lp.inCurtain && t <= 2.5) {
    icing01 = Math.max(icing01, clamp01(0.55 + 0.45 * lp.intensity01));
  }
  // granizo só onde a cortina está; núcleo de CB acima do nível de
  // congelamento também tem granizo em suspensão mesmo sem cortina
  // embaixo (é lá que ele nasce) — limitado ao CB e ao nível frio.
  let hail01 = lp.hail01;
  if (cb01 > 0.3 && pos.y + o.elevM > air.freezingLevelMslM - 700) {
    hail01 = Math.max(hail01, clamp01(cb01 * (0.3 + 0.7 * Math.max(wxIn.hail01, convective01 * 0.8))));
  }

  const turb01 = clamp01(Math.max(
    lp.turb01,
    cb01 * (0.55 + 0.45 * convective01),
    inCloud01 * (wx.turbulence ?? 0) * 0.8,
  ));
  const thunderK = wx.thunder || (wx.lightningPerMin ?? 0) > 0 ? 1 : 0;
  const lightning01 = clamp01(thunderK * Math.max(
    cb01 * (0.45 + 0.55 * convective01),
    nearCb01 * 0.22,
  ));

  return {
    hail01, precipRateMmH: lp.rateMmH, precipKind: lp.kind,
    inCurtain: lp.inCurtain, inCloud01, cb01, turb01, icing01,
    tempC: t, freezingLevelMslM: air.freezingLevelMslM,
    profileEstimated: air.estimated, convective01, lightning01,
    shear01, shearWind,
  };
}

// ---------------------------------------------------------- passo
export type EnvWarningKind =
  | "hail" | "icing" | "iceSevere" | "cb" | "shear" | "lightning" | "radioBack";

export interface EnvDamageState {
  /** gelo acumulado nos bordos 0..1 (degrada aero até derreter) */
  ice01: number;
  /** segundos de rádio/sistemas fora (raio) */
  radioOutT: number;
  systemsOutT: number;
  /** acumulador determinístico p/ o raio (limiar por aeronave) */
  strikeCharge: number;
  strikeThreshold: number;
  /** cooldown de avisos por tipo (s restantes) */
  warnT: Partial<Record<EnvWarningKind, number>>;
  /** exposição acumulada (snapshot/diagnóstico) */
  hailExposureS: number;
  cbExposureS: number;
}

export function createEnvDamage(seed = 0): EnvDamageState {
  // limiar pseudoaleatório estável por aeronave (sem sorteio por quadro)
  const h = Math.abs(Math.sin(seed * 127.1 + 311.7) * 43758.5453) % 1;
  return {
    ice01: 0, radioOutT: 0, systemsOutT: 0,
    strikeCharge: 0, strikeThreshold: 0.55 + h * 0.9,
    warnT: {}, hailExposureS: 0, cbExposureS: 0,
  };
}

export function resetEnvDamage(st: EnvDamageState) {
  st.ice01 = 0; st.radioOutT = 0; st.systemsOutT = 0;
  st.strikeCharge = 0; st.warnT = {};
  st.hailExposureS = 0; st.cbExposureS = 0;
}

export interface EnvStepEvent {
  /** fração do hpMax drenada neste passo (granizo/estresse/raio) */
  hpDrainFrac: number;
  detached: PartId[];
  warnings: EnvWarningKind[];
  lightningStrike: boolean;
  /** multiplicadores aerodinâmicos vigentes (gelo) */
  liftFactor: number;
  dragAdd: number;
  stallSpeedFactor: number;
  /** autoridade de comando vigente (sistemas pós-raio) */
  controlFactorMul: number;
  radioOut: boolean;
  /** G extra de rajada p/ o passo estrutural (turbulência de CB) */
  gustG: number;
}

const DETACHABLE: Partial<Record<HealthPartId, PartId>> = {
  wingL: "wingL", wingR: "wingR", flapL: "flapL", flapR: "flapR",
  elevator: "elevator", rudder: "rudder", canopy: "cockpit",
};

/** taxa de perda de saúde/s por peça no granizo severo (antes de
 *  intensidade × velocidade²): canopy e bordos de ataque primeiro. */
const HAIL_RATE: Partial<Record<HealthPartId, number>> = {
  canopy: 0.012, wingL: 0.006, wingR: 0.006,
  elevator: 0.005, rudder: 0.005, flapL: 0.004, flapR: 0.004,
  fuselage: 0.003, engine: 0.004, // ingestão de gelo/granizo
};

/**
 * Passo contínuo do dano ambiental sobre a saúde por peça.
 * `stallSpeedMs` calibra a velocidade de penetração: rápido no CB /
 * no granizo cobra quadrático; devagar, atravessa avariado mas vivo.
 */
export function stepEnvDamage(
  st: EnvDamageState,
  part: PartDamageState,
  hz: EnvHazard,
  dt: number,
  o: {
    airspeedMs: number;
    stallSpeedMs: number;
    antiIce: boolean;
    onGround: boolean;
  },
): EnvStepEvent {
  const ev: EnvStepEvent = {
    hpDrainFrac: 0, detached: [], warnings: [], lightningStrike: false,
    liftFactor: 1, dragAdd: 0, stallSpeedFactor: 1,
    controlFactorMul: 1, radioOut: false, gustG: 0,
  };
  if (dt <= 0) return ev;
  const warn = (kind: EnvWarningKind, cooldownS: number) => {
    if ((st.warnT[kind] ?? 0) <= 0) {
      ev.warnings.push(kind);
      st.warnT[kind] = cooldownS;
    }
  };
  for (const k of Object.keys(st.warnT) as EnvWarningKind[]) {
    st.warnT[k] = Math.max(0, (st.warnT[k] ?? 0) - dt);
  }

  const hurt = (id: HealthPartId, loss: number) => {
    if (loss <= 0 || part.health[id] <= 0) return;
    const prev = part.health[id];
    part.health[id] = Math.max(0, prev - loss);
    ev.hpDrainFrac += loss * 0.32;
    const det = DETACHABLE[id];
    if (det && prev > 0 && part.health[id] <= 0 && !ev.detached.includes(det)) {
      ev.detached.push(det);
    }
  };

  // ---- granizo: intensidade × velocidade² × exposição, por peça.
  // No solo, granizo amassa mas não arranca superfície (sem fluxo).
  if (hz.hail01 > 0.04) {
    st.hailExposureS += dt;
    const speedK = o.onGround
      ? 0.12
      : clamp((o.airspeedMs / 70) ** 2, 0.08, 2.1);
    const k = Math.pow(hz.hail01, 1.4) * speedK * dt;
    for (const [id, rate] of Object.entries(HAIL_RATE) as [HealthPartId, number][]) {
      hurt(id, rate * k);
    }
    if (hz.hail01 > 0.25 && !o.onGround) warn("hail", 25);
  }

  // ---- turbulência de CB: estresse estrutural. Rajada vira G extra
  // (o passo da Frente 7 cobra da estrutura já enfraquecida) e, em
  // turbulência severa sustentada, fadiga direta nas superfícies —
  // crescente com a velocidade: reduzir p/ penetração preserva.
  if (hz.cb01 > 0.15 || hz.turb01 > 0.5) {
    st.cbExposureS += dt;
    ev.gustG = Math.max(0, hz.turb01 - 0.35) * 3.6 *
      clamp(o.airspeedMs / Math.max(30, o.stallSpeedMs * 2.2), 0.4, 1.8);
    const stress = cbStressRate(hz.turb01, hz.cb01);
    if (stress > 0 && !o.onGround) {
      const speedK = clamp((o.airspeedMs / Math.max(35, o.stallSpeedMs * 2)) ** 2, 0.25, 2.5);
      const k = stress * speedK * dt;
      hurt("wingL", k); hurt("wingR", k);
      hurt("elevator", k * 0.7); hurt("rudder", k * 0.7);
      hurt("fuselage", k * 0.4);
    }
    if (hz.cb01 > 0.35 && !o.onGround) warn("cb", 30);
  }

  // ---- gelo: acumula em nuvem úmida fria; anti-gelo corta a
  // formação e derrete o acumulado; ar quente/seco também limpa.
  const collectK = clamp(0.55 + o.airspeedMs / 160, 0.55, 1.35);
  if (hz.icing01 > 0.03 && !o.onGround) {
    const form = hz.icing01 * 0.013 * collectK * (o.antiIce ? 0.14 : 1);
    st.ice01 = clamp01(st.ice01 + form * dt);
    if (hz.icing01 > 0.3 && !o.antiIce) warn("icing", 30);
  }
  const melt = (o.antiIce ? 0.011 : 0) +
    (hz.tempC > 3 ? 0.02 : hz.inCloud01 < 0.08 && hz.tempC > 0 ? 0.004 : 0);
  if (melt > 0) st.ice01 = Math.max(0, st.ice01 - melt * dt);
  if (st.ice01 > 0.45) warn("iceSevere", 30);
  ev.liftFactor = 1 - 0.38 * st.ice01;
  ev.dragAdd = 0.02 * st.ice01 + 0.012 * st.ice01 * st.ice01;
  ev.stallSpeedFactor = 1 + 0.45 * st.ice01;

  // ---- raio: exposição acumulada no núcleo/near CB. Derruba rádio
  // e sistemas por um tempo e marca a estrutura — não explode, não
  // arranca asa: o perigo é ficar sem rádio/comando pesado na final.
  if (hz.lightning01 > 0.03 && !o.onGround) {
    st.strikeCharge += (hz.lightning01 / 150) * dt;
    if (st.strikeCharge >= st.strikeThreshold) {
      st.strikeCharge = 0;
      st.strikeThreshold = 0.55 + ((st.strikeThreshold * 7.13) % 0.9);
      ev.lightningStrike = true;
      st.radioOutT = Math.max(st.radioOutT, 26);
      st.systemsOutT = Math.max(st.systemsOutT, 7);
      hurt("fuselage", 0.045);
      hurt("canopy", 0.03);
      hurt("engine", 0.025);
      warn("lightning", 10);
    }
  }
  const radioWasOut = st.radioOutT > 0;
  st.radioOutT = Math.max(0, st.radioOutT - dt);
  st.systemsOutT = Math.max(0, st.systemsOutT - dt);
  if (radioWasOut && st.radioOutT <= 0) warn("radioBack", 5);
  ev.radioOut = st.radioOutT > 0;
  ev.controlFactorMul = st.systemsOutT > 0 ? 0.55 : 1;

  // ---- wind shear: só aviso aqui; o vento induzido entra no modelo
  if (hz.shear01 > 0.42 && !o.onGround) warn("shear", 18);

  return ev;
}

/** Resumo curto p/ Opções/HUD: "granizo 70% · gelo 35% · anti-gelo ON". */
export function envSummary(hz: EnvHazard, st: EnvDamageState, antiIce: boolean): string {
  const parts: string[] = [];
  if (hz.hail01 > 0.04) parts.push(`granizo ${Math.round(hz.hail01 * 100)}%`);
  if (hz.cb01 > 0.15) parts.push(`CB ${Math.round(hz.cb01 * 100)}%`);
  if (st.ice01 > 0.03) parts.push(`gelo ${Math.round(st.ice01 * 100)}%`);
  else if (hz.icing01 > 0.25) parts.push("formando gelo");
  if (hz.shear01 > 0.3) parts.push(`wind shear ${Math.round(hz.shear01 * 100)}%`);
  if (st.radioOutT > 0) parts.push(`rádio fora ${Math.ceil(st.radioOutT)}s`);
  parts.push(`anti-gelo ${antiIce ? "ON" : "OFF (F6)"}`);
  parts.push(hz.profileEstimated ? "perfil estimado" : "perfil Open-Meteo");
  return parts.join(" · ");
}
