/**
 * TREM DE POUSO POR PERNA (Frente 1, itens 1–2 — etapa 2 de 30/12/2026).
 *
 * Cada perna (bequilha, principal esquerdo, principal direito) tem estado
 * próprio {posição, trava, saúde}. O comando do piloto move as três, mas
 * uma perna danificada pode:
 *  - descer/subir mais devagar (saúde baixa = atuador fraco);
 *  - travar no meio do curso (saúde quase zero = mecanismo emperrado);
 *  - chegar perto do fim sem TRAVAR (saúde abaixo do limiar da trava) —
 *    e perna sem trava NÃO gera ponto de contato no solo (fim da roda
 *    invisível: o contato nasce da pose real, ver flightModel);
 *  - COLAPSAR sob peso: a carga sustentada sobre a perna (fração do peso,
 *    medida no ponto de contato) comparada à capacidade estrutural que
 *    cai com a saúde. Colapsada, a perna dobra (posição cai) e some do
 *    apoio — embicar sem bequilha e tombar sem um principal emergem da
 *    física de contato, sem roteiro.
 *
 * Fontes de dano à saúde (engine): combate (tiro/míssil/estilhaço com o
 * trem fora do compartimento), pouso duro, carga lateral no toque,
 * cratera na pista e peça arrancada (damageModel). Módulo puro (sem
 * THREE) para ser testável em node.
 */

export type GearLegId = "nose" | "left" | "right";

export const GEAR_LEG_IDS: GearLegId[] = ["nose", "left", "right"];

export const GEAR_LEG_LABEL: Record<GearLegId, string> = {
  nose: "bequilha",
  left: "trem principal esquerdo",
  right: "trem principal direito",
};

export interface GearLegState {
  /** curso do atuador: 0 recolhida .. 1 totalmente baixada */
  pos: number;
  /** trava mecânica engatada (só com pos≈1 e saúde suficiente) */
  locked: boolean;
  /** saúde estrutural/atuador 0..1 (1 = íntegra) */
  health: number;
  /** dobrou sob peso / foi arrancada: não apoia mais */
  collapsed: boolean;
  /** tempo acumulado de sobrecarga (s) — colapso exige carga SUSTENTADA */
  overloadT: number;
}

export type GearLegs = Record<GearLegId, GearLegState>;

/** fração do peso que cada perna carrega em repouso (bate com o share
 *  dos pontos de contato do flightModel: bequilha leve, principais o resto) */
export const GEAR_LEG_SHARE: Record<GearLegId, number> = {
  nose: 0.16,
  left: 0.42,
  right: 0.42,
};

/** abaixo desta saúde a trava não engata: a perna desce mas não trava */
export const GEAR_LOCK_MIN_HEALTH = 0.35;
/** abaixo desta saúde o atuador emperra: a perna fica onde está */
export const GEAR_JAM_HEALTH = 0.12;
/** curso máximo de uma perna que não consegue travar (quase embaixo) */
export const GEAR_UNLOCKED_MAX_POS = 0.93;
/** posição visual de perna colapsada (dobrada sob a aeronave) */
export const GEAR_COLLAPSED_POS = 0.18;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function leg(down: boolean): GearLegState {
  return {
    pos: down ? 1 : 0,
    locked: down,
    health: 1,
    collapsed: false,
    overloadT: 0,
  };
}

/** Trem novo (spawn/respawn/reparo): íntegro, baixado e travado por padrão. */
export function createGearLegs(down = true): GearLegs {
  return { nose: leg(down), left: leg(down), right: leg(down) };
}

/** Reparo da equipe de solo / respawn: saúde e trava restauradas. */
export function resetGearLegs(legs: GearLegs, down = true): void {
  for (const id of GEAR_LEG_IDS) Object.assign(legs[id], leg(down));
}

/**
 * Capacidade estrutural da perna como fração do peso total.
 * Íntegra aguenta ~3,5× a sua carga de repouso (pouso duro sem colapsar);
 * com saúde 0,3 aguenta só ~1,7× — o peso parado já ameaça, e qualquer
 * frenagem/curva que transfira carga derruba a perna.
 */
export function legCapacityFrac(id: GearLegId, health: number): number {
  return GEAR_LEG_SHARE[id] * (0.9 + 2.6 * clamp01(health));
}

/** A perna gera ponto de contato? Só baixada E travada E não colapsada. */
export function legSupports(l: GearLegState): boolean {
  return l.locked && !l.collapsed && l.pos > 0.98;
}

export function allLegsLocked(legs: GearLegs): boolean {
  return GEAR_LEG_IDS.every((id) => legSupports(legs[id]));
}

/** posição média (arrasto, luzes, visual clássico, multiplayer) */
export function gearPosAverage(legs: GearLegs): number {
  return (legs.nose.pos + legs.left.pos + legs.right.pos) / 3;
}

export interface GearStepEvents {
  /** pernas que travaram neste passo (som de trava / aviso) */
  justLocked: GearLegId[];
  /** pernas que terminaram o curso sem travar neste passo (aviso) */
  justFailedToLock: GearLegId[];
}

/**
 * Avança os atuadores por dt em direção ao comando (baixo/cima).
 * Ritmos levemente diferentes por perna (bequilha um pouco mais rápida,
 * direito um pouco mais lento — como no avião real, as três nunca
 * chegam juntas) e saúde baixa deixa o atuador lento.
 */
export function stepGearLegs(
  legs: GearLegs,
  commandDown: boolean,
  dt: number,
  fixedGear = false,
): GearStepEvents {
  const ev: GearStepEvents = { justLocked: [], justFailedToLock: [] };
  const rateMul: Record<GearLegId, number> = { nose: 1.08, left: 1, right: 0.94 };
  for (const id of GEAR_LEG_IDS) {
    const l = legs[id];
    const wasLocked = l.locked;
    const prevPos = l.pos;
    if (l.collapsed) {
      // dobrada sob a aeronave: a posição cai e fica (não apoia, não trava)
      l.pos += Math.sign(GEAR_COLLAPSED_POS - l.pos)
        * Math.min(Math.abs(GEAR_COLLAPSED_POS - l.pos), dt * 1.6);
      l.locked = false;
      continue;
    }
    if (fixedGear) {
      l.pos = 1;
      l.locked = l.health >= GEAR_LOCK_MIN_HEALTH || wasLocked;
      continue;
    }
    if (l.health <= GEAR_JAM_HEALTH) {
      // mecanismo emperrado: fica onde está; se estava travada e o comando
      // é recolher, a trava solta mas a perna não sobe (pendurada)
      if (!commandDown) l.locked = false;
      continue;
    }
    const target = commandDown
      ? (l.health >= GEAR_LOCK_MIN_HEALTH || wasLocked ? 1 : GEAR_UNLOCKED_MAX_POS)
      : 0;
    const rate = (dt / 3.2) * rateMul[id] * (0.4 + 0.6 * clamp01(l.health));
    l.pos += Math.sign(target - l.pos) * Math.min(Math.abs(target - l.pos), rate);
    l.pos = clamp01(l.pos);
    // trava engata só com saúde suficiente, mas uma vez engatada segura
    // mesmo se a saúde cair depois (pouso duro): quem derruba a perna
    // travada é a carga acima da capacidade, não o atuador.
    l.locked = commandDown && l.pos >= 0.995
      && (l.health >= GEAR_LOCK_MIN_HEALTH || wasLocked);
    if (l.locked && !wasLocked) ev.justLocked.push(id);
    if (
      commandDown && !l.locked && l.health < GEAR_LOCK_MIN_HEALTH
      && prevPos < GEAR_UNLOCKED_MAX_POS && l.pos >= GEAR_UNLOCKED_MAX_POS - 1e-6
    ) {
      ev.justFailedToLock.push(id);
    }
  }
  return ev;
}

/**
 * Dano direto à perna (combate, pouso duro, lateral, cratera).
 * Saúde zerada = perna arrancada/dobrada (colapsada, sem apoio).
 * Devolve true se colapsou agora.
 */
export function damageGearLeg(legs: GearLegs, id: GearLegId, amount: number): boolean {
  const l = legs[id];
  if (amount <= 0 || l.collapsed) return false;
  l.health = clamp01(l.health - amount);
  if (l.health <= 0) {
    l.collapsed = true;
    l.locked = false;
    return true;
  }
  // trava já engatada continua segurando (quem derruba é a carga, via
  // applyLegLoad com a capacidade reduzida); a saúde baixa só impede
  // travar DE NOVO depois de recolher/baixar outra vez.
  return false;
}

/**
 * Carga sustentada sobre a perna (fração do peso, filtrada pelo engine).
 * Sobrecarga breve (o pico do toque) não colapsa: acumula tempo ponderado
 * pela razão carga/capacidade; ~0,1 s sustentado acima da capacidade (ou
 * um pico extremo >2,2×) dobra a perna. Devolve true se colapsou agora.
 */
export function applyLegLoad(
  legs: GearLegs,
  id: GearLegId,
  loadFrac: number,
  dt: number,
): boolean {
  const l = legs[id];
  if (!legSupports(l)) {
    l.overloadT = 0;
    return false;
  }
  const cap = legCapacityFrac(id, l.health);
  if (loadFrac > cap) {
    l.overloadT += dt * (loadFrac / cap);
    if (l.overloadT > 0.1 || loadFrac > cap * 2.2) {
      l.collapsed = true;
      l.locked = false;
      l.health = Math.min(l.health, 0.08);
      l.overloadT = 0;
      return true;
    }
  } else {
    l.overloadT = Math.max(0, l.overloadT - dt * 2);
  }
  return false;
}

/** Indicação do painel por perna (três verdes). */
export type GearIndicator = "green" | "red" | "transit" | "off";

export function gearIndicator(l: GearLegState, commandDown: boolean): GearIndicator {
  if (legSupports(l)) return "green";
  if (l.collapsed) return "red";
  if (commandDown) {
    // comandado baixo e não travou: vermelho se já devia ter travado
    // (saúde insuficiente ou curso praticamente completo), âmbar em trânsito
    if (l.health < GEAR_LOCK_MIN_HEALTH || l.pos >= GEAR_UNLOCKED_MAX_POS - 1e-6) return "red";
    return "transit";
  }
  if (l.pos > 0.05) return l.health <= GEAR_JAM_HEALTH ? "red" : "transit";
  return "off";
}

export function gearIndicators(
  legs: GearLegs,
  commandDown: boolean,
): Record<GearLegId, GearIndicator> {
  return {
    nose: gearIndicator(legs.nose, commandDown),
    left: gearIndicator(legs.left, commandDown),
    right: gearIndicator(legs.right, commandDown),
  };
}
