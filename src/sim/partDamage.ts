/**
 * DANO LOCALIZADO COMPLETO (Frente 7 — 30/12/2026).
 *
 * "Metralhadora acertando o leme destrói o leme; no profundor, o
 * profundor — perda de controle naquele sentido, nada aleatório."
 *
 * Antes, o projétil já testava os volumes por peça (etapa 5), mas o
 * efeito era um hp agregado: em estágios fixos (55%/30%) uma peça de
 * uma lista fixa se desprendia, tivesse o tiro pegado onde fosse, e a
 * perna do trem atingida era sorteada. Agora cada peça tem SAÚDE
 * CONTÍNUA 0..1 e o dano cai onde o tiro pegou:
 *
 *  - leme, profundor, semiasas, flaps, fuselagem, motor, tanque,
 *    trem e canopy degradam por interpolação (nunca binário): a
 *    eficiência aerodinâmica, o empuxo e a autoridade acompanham a
 *    saúde da peça, e o piloto (jogador ou automático do NPC)
 *    compensa com o que restou — ou perde o eixo pela física;
 *  - a peça só se DESPRENDE no fim da saúde (0), e é a peça certa;
 *  - estados intermediários emergem da conta: avariada voável, pouso
 *    forçado (motor/tanque), fogo LOCALIZADO que se espalha p/ as
 *    peças vizinhas se houver combustível, estrutura enfraquecida
 *    cedendo sob G, perda de sistemas (rádio, hidráulica, trem);
 *  - vazamento de combustível em fita do furo: taxa pelo tamanho do
 *    dano e pela pressão (nível do tanque), parando ao esvaziar;
 *  - EXPLOSÃO é só o fim de uma cadeia física: fogo em tanque cheio
 *    sustentado até romper, ou velocidade × combustível no impacto
 *    (damageModel) — nunca o destino padrão de um tiro.
 *
 * Módulo puro (sem THREE), testável em node. Vale p/ jogador, NPC e
 * multiplayer (a peça viaja codificada no campo weapon do sync, sem
 * migração de banco: "bullet:fin" cabe nos 24 chars da coluna).
 */
import type { AeroDamage, PartId } from "./damageModel";
import type { VolumePart } from "./collisionVolumes";

export type HealthPartId =
  | "wingL" | "wingR" | "flapL" | "flapR"
  | "elevator" | "rudder"
  | "fuselage" | "engine" | "tank" | "gear" | "canopy";

export const HEALTH_PARTS: HealthPartId[] = [
  "wingL", "wingR", "flapL", "flapR", "elevator", "rudder",
  "fuselage", "engine", "tank", "gear", "canopy",
];

export const HEALTH_LABEL: Record<HealthPartId, string> = {
  wingL: "asa esquerda", wingR: "asa direita",
  flapL: "flap esquerdo", flapR: "flap direito",
  elevator: "profundor", rudder: "leme",
  fuselage: "fuselagem", engine: "motor", tank: "tanque",
  gear: "trem de pouso", canopy: "canopy",
};

/** resistência da peça, como fração do hp agregado: superfície de
 *  comando é frágil (poucos tiros destroem o leme), fuselagem aguenta
 *  muito mais que o hp agregado sugere sozinha. */
const TOUGHNESS: Record<HealthPartId, number> = {
  wingL: 0.85, wingR: 0.85, flapL: 0.35, flapR: 0.35,
  elevator: 0.42, rudder: 0.38,
  fuselage: 1.25, engine: 0.55, tank: 0.5, gear: 0.45, canopy: 0.3,
};

/** quanto do hp AGREGADO o acerto cobra: tiro só no leme não derruba
 *  a aeronave inteira por hp — ele tira o leme. Asa/fuselagem/motor/
 *  tanque são estruturais e cobram integral. */
const HP_WEIGHT: Record<HealthPartId, number> = {
  wingL: 1, wingR: 1, flapL: 0.45, flapR: 0.45,
  elevator: 0.55, rudder: 0.5,
  fuselage: 1, engine: 0.9, tank: 0.85, gear: 0.4, canopy: 0.3,
};

/** vizinhança p/ o fogo se espalhar (geometria real da aeronave) */
const NEIGHBORS: Record<HealthPartId, HealthPartId[]> = {
  wingL: ["flapL", "tank", "gear", "fuselage"],
  wingR: ["flapR", "tank", "gear", "fuselage"],
  flapL: ["wingL"], flapR: ["wingR"],
  elevator: ["rudder", "fuselage"], rudder: ["elevator", "fuselage"],
  fuselage: ["canopy", "tank", "engine", "gear", "wingL", "wingR", "elevator", "rudder"],
  engine: ["fuselage", "tank"], tank: ["wingL", "wingR", "fuselage", "engine"],
  gear: ["wingL", "wingR", "fuselage"], canopy: ["fuselage"],
};

/** peças com combustível/óleo p/ alimentar fogo próprio */
const FLAMMABLE: ReadonlySet<HealthPartId> = new Set(["tank", "engine", "wingL", "wingR", "fuselage"]);

export interface PartDamageState {
  /** saúde contínua 0..1 por peça (1 = íntegra, 0 = destruída/desprendida) */
  health: Record<HealthPartId, number>;
  /** intensidade de fogo localizado 0..1 por peça */
  fire: Record<HealthPartId, number>;
  /** tempo de fogo intenso em tanque (s) — a cadeia p/ a explosão */
  tankFireT: number;
  /** já explodiu pela cadeia de fogo (uma vez só) */
  exploded: boolean;
  /** sistemas já anunciados como perdidos (rádio/hidráulica) */
  announced: Set<string>;
}

export function createPartDamage(): PartDamageState {
  const health = {} as Record<HealthPartId, number>;
  const fire = {} as Record<HealthPartId, number>;
  for (const p of HEALTH_PARTS) { health[p] = 1; fire[p] = 0; }
  return { health, fire, tankFireT: 0, exploded: false, announced: new Set() };
}

export function resetPartDamage(st: PartDamageState) {
  for (const p of HEALTH_PARTS) { st.health[p] = 1; st.fire[p] = 0; }
  st.tankFireT = 0;
  st.exploded = false;
  st.announced.clear();
}

/**
 * Para onde o dano de um volume vai. O tiro pega numa cápsula, mas a
 * energia se reparte pelas peças que moram ali: asa guarda tanque e
 * flap, deriva é leme + cone, nacela é motor + raiz da asa. Pesos
 * somam ~1 — nada de dano fantasma em peça distante.
 */
export function volumeWeights(part: VolumePart | undefined): [HealthPartId, number][] {
  switch (part) {
    case "wingL": return [["wingL", 0.62], ["tank", 0.22], ["flapL", 0.16]];
    case "wingR": return [["wingR", 0.62], ["tank", 0.22], ["flapR", 0.16]];
    case "stabL": case "stabR": return [["elevator", 0.85], ["fuselage", 0.15]];
    case "fin": case "finL": case "finR": return [["rudder", 0.85], ["fuselage", 0.15]];
    case "tailBoom": return [["fuselage", 0.5], ["rudder", 0.25], ["elevator", 0.25]];
    case "canopy": return [["canopy", 0.8], ["fuselage", 0.2]];
    case "nacelleL": return [["engine", 0.7], ["wingL", 0.2], ["tank", 0.1]];
    case "nacelleR": return [["engine", 0.7], ["wingR", 0.2], ["tank", 0.1]];
    case "engine": return [["engine", 0.8], ["fuselage", 0.2]];
    case "propeller": return [["engine", 0.85], ["fuselage", 0.15]];
    case "rotor": return [["engine", 0.6], ["fuselage", 0.4]];
    case "fuselage": return [["fuselage", 0.55], ["tank", 0.2], ["engine", 0.15], ["gear", 0.1]];
    // sem peça (explosão/míssil próximo, colisão clássica): estilhaço
    // se reparte pelo núcleo — determinístico, sem sorteio de peça
    default: return [["fuselage", 0.34], ["engine", 0.22], ["tank", 0.18], ["wingL", 0.13], ["wingR", 0.13]];
  }
}

/** escala do hp agregado p/ este acerto (ver HP_WEIGHT) */
export function hpScaleForVolume(part: VolumePart | undefined): number {
  let s = 0;
  for (const [id, w] of volumeWeights(part)) s += w * HP_WEIGHT[id];
  return Math.max(0.25, Math.min(1, s));
}

export interface PartHitEvent {
  /** peça de saúde mais atingida (p/ aviso/visual) */
  main: HealthPartId;
  /** saúde da peça principal antes/depois */
  before: number; after: number;
  /** peças aerodinâmicas que chegaram a 0 neste acerto (desprender) */
  detached: PartId[];
  /** peças que pegaram fogo neste acerto */
  ignited: HealthPartId[];
  /** cruzou p/ crítico (<35%) neste acerto */
  becameCritical: HealthPartId[];
}

const DETACHABLE: Partial<Record<HealthPartId, PartId>> = {
  wingL: "wingL", wingR: "wingR", flapL: "flapL", flapR: "flapR",
  elevator: "elevator", rudder: "rudder", canopy: "cockpit",
};

/**
 * Aplica um acerto localizado. `dmg`/`maxHp` nas unidades de sempre
 * (canhão 16–30, míssil ~50, colisão pela velocidade). Ignição é por
 * energia + estado, sem sorteio: projétil em tanque/motor já furado
 * acende; tanque seco não pega fogo.
 */
export function applyLocalizedHit(
  st: PartDamageState,
  o: { part?: VolumePart; dmg: number; maxHp: number; fuelFrac: number },
): PartHitEvent {
  const frac = Math.max(0, o.dmg) / Math.max(1, o.maxHp);
  const weights = volumeWeights(o.part);
  const main = weights[0][0];
  const before = st.health[main];
  const detached: PartId[] = [];
  const ignited: HealthPartId[] = [];
  const becameCritical: HealthPartId[] = [];
  for (const [id, w] of weights) {
    const prev = st.health[id];
    if (prev <= 0) continue;
    st.health[id] = Math.max(0, prev - (frac * w) / TOUGHNESS[id]);
    if (prev >= 0.35 && st.health[id] < 0.35) becameCritical.push(id);
    const det = DETACHABLE[id];
    if (det && st.health[id] <= 0) detached.push(det);
    // ignição: energia do acerto + peça furada + combustível a bordo
    const incendiary = frac > 0.06;
    if (incendiary && st.fire[id] <= 0 && o.fuelFrac > 0.02) {
      if ((id === "tank" && st.health[id] < 0.62) || (id === "engine" && st.health[id] < 0.5)
        || ((id === "wingL" || id === "wingR") && st.health.tank < 0.5 && st.health[id] < 0.45)) {
        st.fire[id] = 0.35;
        ignited.push(id);
      }
    }
  }
  return { main, before, after: st.health[main], detached, ignited, becameCritical };
}

export interface PartStepEvent {
  /** fração do tanque vazada neste passo (0 quando íntegro ou seco) */
  fuelLeakFrac: number;
  /** taxa instantânea do vazamento (fração do tanque/s) p/ visual */
  leakRate: number;
  /** peças que se desprenderam neste passo (fogo/G) */
  detached: PartId[];
  /** fogo que se espalhou p/ uma peça nova neste passo */
  spreadTo: HealthPartId[];
  /** dreno de hp agregado pelo fogo (fração do hpMax/s × dt já aplicado) */
  hpDrainFrac: number;
  /** cadeia completa: tanque em fogo intenso rompeu — explode AGORA */
  exploded: boolean;
  /** intensidade máxima de fogo em qualquer peça (visual/som) */
  maxFire: number;
}

/**
 * Passo contínuo: vazamento, fogo crescendo/espalhando/consumindo a
 * peça, estrutura enfraquecida cedendo sob G. Sem combustível o fogo
 * morre; com tanque cheio e fogo intenso sustentado, a cadeia termina
 * em explosão — e só aí.
 */
export function stepPartDamage(
  st: PartDamageState,
  dt: number,
  o: { fuelFrac: number; gForce: number; gLimit: number; airspeed: number },
): PartStepEvent {
  const ev: PartStepEvent = {
    fuelLeakFrac: 0, leakRate: 0, detached: [], spreadTo: [],
    hpDrainFrac: 0, exploded: false, maxFire: 0,
  };
  if (dt <= 0) return ev;

  // ---- vazamento: furo maior (saúde menor) + pressão (nível) = fita
  // mais grossa; tanque vazio = fita some sozinha
  const tankHole = Math.max(0, 0.97 - st.health.tank) / 0.97; // 0..1 (um tiro já fura)
  if (tankHole > 0 && o.fuelFrac > 0) {
    ev.leakRate = Math.pow(tankHole, 1.4) * 0.0035 * (0.35 + 0.65 * o.fuelFrac);
    ev.fuelLeakFrac = Math.min(o.fuelFrac, ev.leakRate * dt);
  }

  // ---- fogo localizado
  for (const id of HEALTH_PARTS) {
    if (st.fire[id] <= 0) continue;
    const fed = FLAMMABLE.has(id) && o.fuelFrac > 0.01;
    // vento forte alimenta mas também arranca a chama da superfície:
    // crescimento máximo em velocidade moderada, menor muito rápido
    const windK = 1 - Math.min(0.55, Math.max(0, o.airspeed - 90) / 260);
    if (fed) st.fire[id] = Math.min(1, st.fire[id] + dt * 0.055 * windK * (0.4 + o.fuelFrac));
    else st.fire[id] = Math.max(0, st.fire[id] - dt * 0.09); // sem combustível, apaga
    // o fogo consome a própria peça e cobra do hp agregado
    const burn = st.fire[id] * dt * 0.016;
    const prev = st.health[id];
    st.health[id] = Math.max(0, prev - burn);
    ev.hpDrainFrac += burn * 0.35;
    const det = DETACHABLE[id];
    if (det && prev > 0 && st.health[id] <= 0) ev.detached.push(det);
    ev.maxFire = Math.max(ev.maxFire, st.fire[id]);
    // espalha p/ vizinha íntegra só com fogo intenso e combustível
    if (st.fire[id] > 0.62 && fed) {
      for (const nb of NEIGHBORS[id]) {
        if (st.fire[nb] <= 0 && st.health[nb] > 0 && FLAMMABLE.has(nb)) {
          st.fire[nb] = 0.22;
          ev.spreadTo.push(nb);
          break; // uma peça por vez: a cadeia leva tempo
        }
      }
    }
  }

  // ---- cadeia do tanque: fogo intenso + combustível + tanque rompido
  if (st.fire.tank > 0.8 && o.fuelFrac > 0.12 && st.health.tank < 0.3) {
    st.tankFireT += dt;
    if (st.tankFireT > 6 && !st.exploded) {
      st.exploded = true;
      ev.exploded = true;
    }
  } else {
    st.tankFireT = Math.max(0, st.tankFireT - dt * 0.5);
  }

  // ---- estrutura enfraquecida cede sob G: o limiar cai com a saúde;
  // puxar G numa asa furada arranca a asa, voar suave preserva
  const g = Math.abs(o.gForce);
  for (const id of ["wingL", "wingR", "elevator", "rudder", "flapL", "flapR"] as HealthPartId[]) {
    const h = st.health[id];
    if (h <= 0 || h >= 0.98) continue;
    const limit = o.gLimit * (0.28 + 0.72 * h);
    if (g > limit) {
      const prev = h;
      st.health[id] = Math.max(0, h - dt * 0.11 * (g - limit));
      const det = DETACHABLE[id];
      if (det && prev > 0 && st.health[id] <= 0) ev.detached.push(det);
    }
  }
  return ev;
}

/**
 * Aerodinâmica interpolada pela saúde (substitui o binário
 * aeroDamage(lostParts) no modo localizado): semiasa furada perde
 * sustentação aos poucos e rola p/ o lado avariado; profundor/leme
 * perdem autoridade na proporção — o FBW/piloto compensa até onde dá.
 */
export function aeroFromHealth(st: PartDamageState): AeroDamage {
  const h = st.health;
  const lift = (w: number, f: number) => (0.2 + 0.8 * Math.pow(w, 0.75)) * (0.9 + 0.1 * f);
  let dragAdd = 0;
  for (const id of HEALTH_PARTS) dragAdd += (1 - h[id]) * 0.0035;
  if (h.canopy <= 0) dragAdd += 0.008; // cockpit aberto
  return {
    liftL: lift(h.wingL, h.flapL), liftR: lift(h.wingR, h.flapR),
    elevEff: 0.1 + 0.9 * Math.pow(h.elevator, 0.8),
    rudEff: 0.12 + 0.88 * Math.pow(h.rudder, 0.8),
    flapL: Math.pow(h.flapL, 0.7) * (h.wingL > 0 ? 1 : 0),
    flapR: Math.pow(h.flapR, 0.7) * (h.wingR > 0 ? 1 : 0),
    dragAdd,
  };
}

/** empuxo disponível pela saúde do motor (0 = morto, mas gira em moinho) */
export function thrustFactor(st: PartDamageState): number {
  return Math.pow(st.health.engine, 0.65);
}

/** hidráulica 0..1: fuselagem/motor furados = comandos pesados,
 *  trem e flap lentos ou presos */
export function hydraulics(st: PartDamageState): number {
  return Math.max(0.12, Math.min(1, 0.25 + 0.75 * Math.min(st.health.fuselage, 0.3 + 0.7 * st.health.engine)));
}

/** autoridade geral de comando (hidráulica × estrutura) */
export function controlFactor(st: PartDamageState): number {
  return Math.max(0.25, hydraulics(st) * (0.55 + 0.45 * st.health.fuselage));
}

export interface SystemsState {
  radio: boolean;
  hydraulics: number;
  gearOk: boolean;
  /** emergência: fogo, motor morto ou controle crítico — pouso forçado */
  emergency: boolean;
}

export function systems(st: PartDamageState): SystemsState {
  const maxFire = Math.max(...HEALTH_PARTS.map((p) => st.fire[p]));
  return {
    radio: st.health.fuselage > 0.32 && st.health.canopy > 0.08,
    hydraulics: hydraulics(st),
    gearOk: st.health.gear > 0.25,
    emergency: maxFire > 0.25 || st.health.engine < 0.22
      || st.health.elevator < 0.18 || st.health.rudder < 0.15
      || st.health.wingL < 0.25 || st.health.wingR < 0.25,
  };
}

/** pior peça (snapshot/Opções): "leme 32% · fogo no tanque" */
export function damageSummary(st: PartDamageState): string {
  let worst: HealthPartId = "fuselage";
  for (const id of HEALTH_PARTS) if (st.health[id] < st.health[worst]) worst = id;
  const firePart = HEALTH_PARTS.find((p) => st.fire[p] > 0.05);
  if (st.health[worst] > 0.97 && !firePart) return "íntegra";
  const base = `${HEALTH_LABEL[worst]} ${Math.round(st.health[worst] * 100)}%`;
  return firePart ? `${base} · fogo: ${HEALTH_LABEL[firePart]}` : base;
}

// ------------------------------------------------------- multiplayer
// A peça atingida viaja no campo `weapon` do evento de sync
// ("bullet:fin", "collision:wingL") — a coluna tem 24 chars e o
// servidor só repassa a string, então não precisa migração de banco.
// Cliente antigo ignora o sufixo? Não: ele mostra a string crua na
// causa, mas o dano entra igual (compatível nos dois sentidos).

export function encodeHitWeapon(weapon: string, part?: VolumePart): string {
  return part ? `${weapon}:${part}`.slice(0, 24) : weapon;
}

export function parseHitWeapon(s: string): { weapon: string; part?: VolumePart } {
  const i = s.indexOf(":");
  if (i < 0) return { weapon: s };
  const part = s.slice(i + 1) as VolumePart;
  const known: VolumePart[] = [
    "fuselage", "canopy", "wingL", "wingR", "stabL", "stabR", "fin",
    "finL", "finR", "nacelleL", "nacelleR", "engine", "propeller",
    "rotor", "tailBoom", "building",
  ];
  return known.includes(part) ? { weapon: s.slice(0, i), part } : { weapon: s };
}
