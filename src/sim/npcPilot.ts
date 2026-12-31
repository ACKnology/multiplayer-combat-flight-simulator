/**
 * Piloto automático do NPC do circuito (Frente 6) — módulo PURO (sem THREE),
 * testável em node, no mesmo espírito do flightModel.ts.
 *
 * O NPC não é mais cinemático: quem move a aeronave é o MESMO
 * flightModel.stepFlight do jogador (inércia, vento, esteira, trem por
 * pontos de contato, dano). Este módulo é só o PILOTO: lê o estado físico
 * (posição/velocidade/atitude) e o próximo ponto do circuito e gera os
 * comandos que um piloto geraria — pitch/roll/yaw (−1..1, mesmos sinais do
 * flightModel), manete, freio progressivo, esterçamento da bequilha, flap,
 * trem e spoiler. Nada aqui teleporta nem impõe velocidade: se o vento
 * empurra, o piloto corrige com banco; se a esteira sacode, ele compensa
 * com a autoridade que tem; se o motor está fraco (dano), a subida não vem.
 *
 * Leis de controle (clássicas, sem roteiro por situação):
 * - Lateral: erro de rumo p/ o ponto de mira → banco alvo proporcional
 *   (teto por fase/aeronave) → comando de rolagem proporcional ao erro de
 *   banco, amortecido pela taxa de rolagem. Curva coordenada emerge.
 * - Vertical: altitude alvo da fase (circuito, rampa de 3° na final,
 *   flare achatando a razão) → razão vertical alvo → trajetória (gamma)
 *   alvo → comando de arfagem, com proteção de velocidade/estol por cima
 *   (lento demais baixa o nariz mesmo que a altitude peça subida).
 * - Energia/manete: aceleração desejada (erro de velocidade + troca
 *   altitude↔velocidade) + gravidade na trajetória + arrasto estimado da
 *   configuração → empuxo necessário → manete invertendo a curva
 *   manete→empuxo do motor (a mesma do jogador). O spool real é aplicado
 *   no traffic.ts, igual ao do jogador (737 demora, hélice responde rápido).
 * - Solo: esterçamento proporcional ao erro de rumo com autoridade que cai
 *   com a velocidade (curva fechada devagar, alinhamento fino rápido),
 *   velocidade alvo de táxi que cai na curva e perto do ponto, freio
 *   progressivo quando a manete não basta (rollout, parada, separação).
 * - Separação: tráfego à frente na mesma perna → reduz velocidade (e sobe
 *   um pouco se perto demais); conflito cruzando/de frente com CPA curto →
 *   desvia o rumo p/ o lado que abre e sobe; no solo, aeronave/jogador à
 *   frente na taxiway → para e espera. Pista ocupada na final e aproximação
 *   instável são decididos no traffic.ts (arremetida), com a torre falando.
 * - LOD por distância ao observador: perto = passo do quadro com subpassos
 *   de 240 Hz (igual ao jogador); médio = piloto/física a 20 Hz com
 *   subpassos de 120 Hz; longe = 8 Hz com subpassos de 60 Hz (no solo nunca
 *   abaixo de 120 Hz: o contato mola-amortecedor pede). O estado é sempre o
 *   mesmo corpo rígido contínuo — só a cadência muda, sem teleporte; o
 *   traffic.ts interpola o desenho entre passos p/ não tremer de longe.
 */

export interface NpcVec { x: number; y: number; z: number }

export type NpcPhase =
  | "hold" | "lineup" | "takeoff" | "climb" | "crosswind" | "downwind"
  | "base" | "final" | "flare" | "rollout" | "exit" | "taxiback";

export const NPC_GROUND_PHASES: NpcPhase[] = ["hold", "lineup", "takeoff", "rollout", "exit", "taxiback"];

/** Subconjunto da AircraftSpec de que o piloto precisa. */
export interface NpcSpec {
  id?: string;
  stallSpeed: number; maxSpeed: number; thrust: number; mass: number;
  wingArea: number; cd0: number; gearHeight: number; span: number;
  propeller: boolean; fixedGear: boolean; afterburner: boolean;
  gLimit: number; rollRate: number; pitchRate: number;
}

export interface NpcState {
  pos: NpcVec; vel: NpcVec;
  /** rumo do nariz (rad): 0 = −z, + = p/ leste (+x), igual a atan2(fwd.x, −fwd.z) */
  heading: number;
  /** banco (rad): + = asa direita p/ baixo */
  bank: number;
  /** atitude de arfagem do nariz (rad): + = nariz p/ cima */
  pitchAtt: number;
  /** taxas angulares no corpo (rad/s): x arfagem (+ nariz sobe), z rolagem (omega.z<0 = rolando p/ direita) */
  omega: NpcVec;
  /** altura do CG acima do solo local (m) */
  agl: number;
  /** contato com o solo no último passo físico */
  contact: boolean;
  /** ângulo de ataque atual (rad, do flightModel) — proteção de estol do piloto */
  alpha: number;
}

export interface NpcTarget {
  phase: NpcPhase;
  /** ponto do circuito perseguido agora (mundo; y = altitude alvo nas pernas aéreas) */
  wp: NpcVec;
  /** velocidade alvo da perna (m/s, da tabela do circuito) */
  wpSpeed: number;
  /** próximo ponto (antecipação de curva/alinhamento) */
  nextWp: NpcVec;
  /** ponto anterior: a perna prevWp→wp é a linha que o piloto segue
   *  (cross-track), em vez de perseguir o ponto e orbitá-lo quando o
   *  raio de curva é maior que a distância até ele */
  prevWp: NpcVec;
  nextPhase: NpcPhase;
  /** cabeceira e sentido da pista ativa (p/ final/rollout/decolagem) */
  runwayThr: NpcVec;
  runwayDir: NpcVec; // unitário horizontal, sentido de pouso/decolagem
  /** dimensões da pista ativa (m); ausentes = pista típica de 45 m */
  runwayWidth?: number;
  runwayLength?: number;
  /** solo sob a aeronave e à frente (evitar morro fora da final) */
  groundY: number;
  groundAheadY: number;
  /** ajustes de separação (separationAdjustment) */
  speedOffset: number; // m/s somados à velocidade alvo
  altOffset: number; // m somados à altitude alvo (pernas aéreas)
  headingOffset: number; // rad somados ao rumo desejado (desvio)
  holdShort: boolean; // parar e esperar (solo)
  /** razão máxima de descida nas pernas aéreas (m/s, positivo).
      Ausente = 4 m/s do circuito. A cópia ADS-B rompida (Frente 8)
      desce em emergência a 10–16 m/s p/ interceptar a rampa. */
  maxDescentMs?: number;
}

export interface NpcCommand {
  pitch: number; roll: number; yaw: number; // −1..1 (sinais do flightModel)
  throttle: number; // 0..1 (sem pós-combustão: teto 0,9 em caça)
  brakeForce: number; // 0..1 progressivo
  steer: number; // −1..1 esterçamento da bequilha (+ = direita)
  flaps: number; // 0..1 alvo (a transição é no traffic)
  gearDown: boolean;
  spoiler: number; // 0..1 alvo
  // diagnóstico p/ Opções/testes (não comanda nada)
  targetSpeed: number; targetBank: number; targetVs: number; targetAlt: number;
  desiredHeading: number; mode: string;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const wrapPi = (a: number) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
export const headingTo = (from: NpcVec, to: NpcVec) => Math.atan2(to.x - from.x, -(to.z - from.z));
export const headingError = (desired: number, current: number) => wrapPi(desired - current);

/**
 * Portão de entrada em corrida de decolagem: só libera potência de
 * decolagem com a aeronave de fato sobre o eixo da pista ativa, nariz
 * alinhado ao sentido da pista e ainda no trecho inicial dela. Sem
 * isto, o NPC começava a corrida ainda cruzando a pista na diagonal
 * (lateral de até 18 m e erro de rumo de até 31°) e rotacionava fora
 * do pavimento — o relato do Chris em 31/12/2026.
 */
export function npcLineupAligned(args: {
  lateral: number; // m do eixo (+ = direita do sentido da pista)
  headingError: number; // rad p/ o rumo da pista
  along: number; // m além da cabeceira
  groundSpeed: number; // m/s
  runwayWidth?: number;
  runwayLength?: number;
}): boolean {
  const wid = args.runwayWidth ?? 45;
  const len = args.runwayLength ?? 3000;
  return Math.abs(args.lateral) <= clamp(wid * 0.16, 3.5, 7)
    && Math.abs(args.headingError) <= 0.075
    && args.along >= 90
    && args.along <= Math.max(420, len * 0.38)
    && args.groundSpeed <= 8.5;
}

/** Velocidade de estol aproximada na configuração (flap reduz). */
export function npcStallSpeed(spec: NpcSpec, flaps: number, massKg: number): number {
  return spec.stallSpeed * Math.sqrt(Math.max(0.4, massKg / spec.mass)) / Math.sqrt(1 + 0.28 * flaps);
}

/** Configuração (flap/trem/spoiler) por fase — o piloto configura, a física sente o arrasto. */
export function npcConfig(phase: NpcPhase, agl: number, spec: NpcSpec): { flaps: number; gearDown: boolean; spoiler: number } {
  switch (phase) {
    case "hold": case "lineup": return { flaps: spec.propeller ? 0.25 : 0.5, gearDown: true, spoiler: 0 };
    case "takeoff": return { flaps: spec.propeller ? 0.25 : 0.5, gearDown: true, spoiler: 0 };
    case "climb": return { flaps: spec.propeller ? 0 : 0.5, gearDown: agl < 30, spoiler: 0 };
    case "crosswind": return { flaps: spec.propeller ? 0.25 : 0.5, gearDown: false, spoiler: 0 };
    case "downwind": return { flaps: spec.propeller ? 0.25 : 0.5, gearDown: true, spoiler: 0 };
    case "base": return { flaps: spec.propeller ? 0.5 : 0.75, gearDown: true, spoiler: 0 };
    case "final": case "flare": return { flaps: spec.propeller ? 0.75 : 1, gearDown: true, spoiler: 0 };
    case "rollout": return { flaps: 1, gearDown: true, spoiler: 1 };
    case "exit": case "taxiback": return { flaps: 0, gearDown: true, spoiler: 0 };
    default: return { flaps: 0, gearDown: spec.fixedGear, spoiler: 0 };
  }
}

/**
 * Manete p/ um empuxo desejado, invertendo a curva do jogador
 * T = thrust·(0,02 + 0,98·min(eng,0,9)/0,9). Hélice perde empuxo com a
 * velocidade (mesmo fator do jogador) — a inversão compensa.
 */
export function throttleForThrust(spec: NpcSpec, thrustN: number, airspeed: number): number {
  let t = thrustN / Math.max(1, spec.thrust);
  if (spec.propeller) t /= Math.max(0.22, 1 - airspeed / (1.35 * spec.maxSpeed));
  const eng = ((t - 0.02) * 0.9) / 0.98;
  return clamp(eng, 0, spec.afterburner ? 0.9 : 1);
}

/**
 * O piloto em si: estado físico + alvo do circuito → comandos.
 * `massKg` é a massa atual (seca + combustível), `rho` a densidade do ar.
 */
export function npcPilotCommand(
  st: NpcState, spec: NpcSpec, massKg: number, rho: number, tgt: NpcTarget,
): NpcCommand {
  const gs = Math.hypot(st.vel.x, st.vel.z);
  const speed = Math.hypot(st.vel.x, st.vel.y, st.vel.z);
  const cfg = npcConfig(tgt.phase, st.agl, spec);
  const vs = npcStallSpeed(spec, cfg.flaps, massKg);
  const distWp = Math.hypot(tgt.wp.x - st.pos.x, tgt.wp.z - st.pos.z);
  const runwayHdg = Math.atan2(tgt.runwayDir.x, -tgt.runwayDir.z);
  const cmd: NpcCommand = {
    pitch: 0, roll: 0, yaw: 0, throttle: 0, brakeForce: 0, steer: 0,
    flaps: cfg.flaps, gearDown: cfg.gearDown, spoiler: cfg.spoiler,
    targetSpeed: tgt.wpSpeed, targetBank: 0, targetVs: 0, targetAlt: tgt.wp.y,
    desiredHeading: st.heading, mode: tgt.phase,
  };

  // ------------------------------------------------------------ solo
  const groundPhase = NPC_GROUND_PHASES.includes(tgt.phase);
  const rollingTakeoff = tgt.phase === "takeoff" && !st.contact && st.agl > spec.gearHeight + 1.2;
  if (groundPhase && !rollingTakeoff) {
    // rumo desejado: ponto de mira; na corrida/rollout, o eixo da pista
    // (o ponto de saída só vira mira quando já está lento p/ sair)
    const relRwy = { x: st.pos.x - tgt.runwayThr.x, z: st.pos.z - tgt.runwayThr.z };
    const alongRwy = relRwy.x * tgt.runwayDir.x + relRwy.z * tgt.runwayDir.z;
    const lateralRwy = relRwy.x * -tgt.runwayDir.z + relRwy.z * tgt.runwayDir.x;
    let desired = headingTo(st.pos, tgt.wp);
    if (tgt.phase === "lineup" && tgt.nextPhase !== "lineup") {
      // perna de alinhamento: captura do eixo (centerline) com ângulo de
      // interceptação que fecha conforme o desvio some — o nariz termina
      // paralelo à pista sobre o eixo, não cruzando a pista na diagonal
      const look = clamp(Math.abs(lateralRwy) * 2.4, 60, 190);
      desired = runwayHdg - clamp(Math.atan2(lateralRwy, look), -0.62, 0.62);
    }
    if (tgt.phase === "takeoff" || (tgt.phase === "rollout" && gs > 16)) {
      // corrida/rollout: correção firme p/ o eixo, com lookahead pela
      // velocidade (520 m fixos corrigiam tarde demais e a aeronave
      // saía pela lateral antes de convergir)
      const look = clamp(gs * 4.5, 150, 430);
      desired = runwayHdg - clamp(Math.atan2(lateralRwy, look), -0.20, 0.20);
    }
    cmd.desiredHeading = desired;
    const hErr = headingError(desired, st.heading);
    // esterçamento: proporcional, autoridade cai com a velocidade
    // a autoridade por velocidade é aplicada no atuador (traffic), igual ao jogador
    cmd.steer = clamp(hErr * 2.1, -1, 1);
    cmd.yaw = cmd.steer * 0.35; // leme junto, como piloto de verdade

    // velocidade alvo no solo
    let vt = tgt.wpSpeed;
    if (tgt.phase === "hold") vt = 0;
    else if (tgt.phase === "lineup") {
      // entrada pela conexão: encosta devagar no eixo; alinhamento:
      // devagar enquanto gira p/ o rumo da pista, só acelera alinhado
      vt = tgt.nextPhase === "lineup"
        ? clamp(Math.min(distWp * 0.22, 6), 2.4, 6)
        : Math.abs(hErr) > 0.45 ? 2.8
        : Math.abs(hErr) > 0.18 || Math.abs(lateralRwy) > 14 ? 3.8
        : 5.8;
    }
    else if (tgt.phase === "exit" || tgt.phase === "taxiback") {
      // curva fechada devagar; perto do ponto, encosta devagar
      vt = Math.min(tgt.wpSpeed, 3.2 + 7 * Math.max(0, 1 - Math.abs(hErr) / 1.2));
      vt = Math.min(vt, Math.max(2.2, distWp * 0.22));
    } else if (tgt.phase === "rollout") {
      const rel = { x: st.pos.x - tgt.runwayThr.x, z: st.pos.z - tgt.runwayThr.z };
      const along = rel.x * tgt.runwayDir.x + rel.z * tgt.runwayDir.z;
      const wpAlong = (tgt.wp.x - tgt.runwayThr.x) * tgt.runwayDir.x + (tgt.wp.z - tgt.runwayThr.z) * tgt.runwayDir.z;
      vt = along > wpAlong - 120 ? 9 : Math.min(tgt.wpSpeed, Math.max(6, distWp * 0.18));
    }
    if (tgt.holdShort) vt = 0;
    cmd.targetSpeed = vt;

    if (tgt.phase === "takeoff") {
      // Tráfego à frente ainda em baixa velocidade: aborta a corrida e
      // freia antes do conflito. Perto de Vr, parar já não é a opção
      // segura — continua e sai do solo (a separação não manda parar).
      if (tgt.holdShort && gs < vs * 0.85) {
        cmd.throttle = 0;
        cmd.brakeForce = 1;
        cmd.spoiler = 1;
        cmd.mode = "abort-takeoff";
        return cmd;
      }
      // Fora do pavimento (ou sem pista restante) em baixa velocidade:
      // aborta em vez de decolar do gramado/taxiway. O portão de
      // alinhamento torna isto raro; vento/separação não viram desculpa.
      const halfWid = (tgt.runwayWidth ?? 45) / 2;
      const rwyLen = tgt.runwayLength ?? 3000;
      const offPavement = Math.abs(lateralRwy) > halfWid - 2;
      const noRunwayLeft = alongRwy > rwyLen - 260;
      if ((offPavement || noRunwayLeft) && gs < vs * 0.85) {
        cmd.throttle = 0;
        cmd.brakeForce = 1;
        cmd.spoiler = 1;
        cmd.mode = offPavement ? "abort-off-runway" : "abort-no-runway";
        return cmd;
      }
      // corrida: potência de decolagem, nariz no chão até Vr, rotação
      // suave — e só rotaciona sobre a pista (emergência só bem acima
      // de Vr, quando parar já não é opção)
      cmd.throttle = spec.afterburner ? 0.9 : 1;
      cmd.brakeForce = 0;
      const vr = vs * 1.18;
      if (speed > vr && (Math.abs(lateralRwy) <= halfWid || speed > vs * 1.32)) {
        const pitchTgt = spec.propeller ? 0.09 : spec.span > 30 ? 0.14 : 0.16;
        cmd.pitch = clamp(1.9 * clamp(0.55 / spec.pitchRate, 0.6, 1.8) * (pitchTgt - st.pitchAtt) - 0.55 * st.omega.x, -0.2, 0.9);
        cmd.mode = "rotate";
      }
      return cmd;
    }

    // táxi/rollout/parada: aceleração desejada → empuxo (feedforward do
    // atrito de rolamento) ; se precisa frear mais do que o arrasto/atrito
    // dão, entra o freio progressivo (rollout usa reverso no som, freio aqui)
    const aDes = clamp(0.45 * (vt - gs), tgt.phase === "rollout" ? -2.6 : -1.6, 0.85);
    const thrustNeed = massKg * (aDes + 0.028 * 9.81) ;
    cmd.throttle = aDes < -0.25 ? 0 : throttleForThrust(spec, Math.max(0, thrustNeed), gs);
    cmd.brakeForce = clamp((-aDes - 0.35) / 2.2, 0, 1);
    if (vt === 0 && gs < 0.4) { cmd.brakeForce = 1; cmd.throttle = 0; }
    cmd.pitch = 0;
    return cmd;
  }

  // ------------------------------------------------------------ voo
  // seguimento de perna (cross-track): rumo da perna prevWp→wp corrigido
  // pelo desvio lateral — o piloto voa a linha do circuito e corta a curva
  // no canto, em vez de perseguir o ponto e orbitá-lo (raio de curva de
  // 737 a 90 m/s é ~1,5 km, maior que a distância ao ponto no canto).
  const legHdg = headingTo(tgt.prevWp, tgt.wp);
  const legRel = { x: st.pos.x - tgt.prevWp.x, z: st.pos.z - tgt.prevWp.z };
  const crossTrack = legRel.x * Math.cos(legHdg) + legRel.z * Math.sin(legHdg);
  const lookahead = clamp(speed * 7, 320, 950);
  let desired = legHdg - Math.atan2(crossTrack, lookahead) + tgt.headingOffset;
  // antecipação de curva (fly-by waypoint): começa a virar antes do canto,
  // a uma distância do raio de curva × tan(ângulo/2) — sem isso o jato
  // passa 2–3 km do lado de fora de cada perna e nunca fecha o circuito.
  if (tgt.phase !== "final" && tgt.phase !== "flare" && tgt.phase !== "climb") {
    const nextHdg = headingTo(tgt.wp, tgt.nextWp);
    const turn = Math.abs(headingError(nextHdg, legHdg));
    const bankForTurn = spec.span > 30 ? 0.44 : 0.5;
    const turnRadius = (speed * speed) / (9.81 * Math.tan(bankForTurn));
    const lead = clamp(turnRadius * Math.tan(Math.min(turn, 2.4) / 2), 0, 3400);
    const distWpH = Math.hypot(tgt.wp.x - st.pos.x, tgt.wp.z - st.pos.z);
    if (turn > 0.35 && distWpH < lead) {
      const relN = { x: st.pos.x - tgt.wp.x, z: st.pos.z - tgt.wp.z };
      const crossNext = relN.x * Math.cos(nextHdg) + relN.z * Math.sin(nextHdg);
      desired = nextHdg - Math.atan2(crossNext, lookahead) + tgt.headingOffset;
    }
  }
  if (tgt.phase === "final" || tgt.phase === "flare") {
    // final: captura do eixo tipo localizer — ângulo de interceptação
    // proporcional ao desvio lateral, teto de ~30°, fechando p/ o rumo da
    // pista conforme alinha (sem S-turn por cima do eixo)
    const rel = { x: st.pos.x - tgt.runwayThr.x, z: st.pos.z - tgt.runwayThr.z };
    const along = rel.x * tgt.runwayDir.x + rel.z * tgt.runwayDir.z;
    const lateral = rel.x * -tgt.runwayDir.z + rel.z * tgt.runwayDir.x;
    const look = clamp(-along * 0.4, 400, 1000);
    desired = runwayHdg - clamp(Math.atan2(lateral, look), -0.52, 0.52) + tgt.headingOffset;
  }
  cmd.desiredHeading = desired;
  const hErr = headingError(desired, st.heading);
  // na final longe do eixo ainda é interceptação (banco de curva normal);
  // alinhado e perto, banco pequeno p/ não desestabilizar a aproximação
  const distThr = Math.hypot(st.pos.x - tgt.runwayThr.x, st.pos.z - tgt.runwayThr.z);
  const maxBank = tgt.phase === "flare" ? 0.30
    : tgt.phase === "final" ? (distThr > 2400 ? 0.46 : 0.32)
    : spec.span > 30 ? 0.48 : 0.52;
  // banco alvo pela taxa de rumo desejada: erro grande vira no teto da
  // perna, erro pequeno já reduz o banco (sem overshoot de S-turn na final)
  const spdH = Math.max(20, Math.hypot(st.vel.x, st.vel.z));
  const hRateDes = clamp(hErr * 0.085, -0.055, 0.055);
  cmd.targetBank = clamp(Math.atan((spdH * hRateDes) / 9.81), -maxBank, maxBank);
  // comando de rolagem: erro de banco + amortecimento da taxa
  // (omega.z<0 rolando p/ direita; roll>0 = asa direita p/ baixo)
  // taxa de rolagem desejada proporcional ao erro de banco; o comando é
  // essa taxa dividida pela taxa máxima da ficha (737 rola devagar, caça rápido)
  const rollRateDes = clamp(0.62 * (cmd.targetBank - st.bank), -0.38, 0.38);
  cmd.roll = clamp((rollRateDes + 0.65 * st.omega.z) / Math.max(0.3, spec.rollRate), -0.8, 0.8);
  cmd.yaw = clamp(-st.bank * 0.12, -0.25, 0.25);

  // ---- vertical
  const groundAlt = tgt.groundY + spec.gearHeight;
  let altTgt = tgt.wp.y + tgt.altOffset;
  let vsTgt: number;
  const maxClimb = spec.propeller ? 2.6 : spec.span > 30 ? 7 : spec.gLimit >= 7.5 ? 22 : 14;
  if (tgt.phase === "final") {
    // rampa de 3° até o ponto de toque (~260 m além da cabeceira)
    const rel = { x: st.pos.x - tgt.runwayThr.x, z: st.pos.z - tgt.runwayThr.z };
    const along = rel.x * tgt.runwayDir.x + rel.z * tgt.runwayDir.z;
    const distTouch = Math.max(0, 260 - along);
    altTgt = groundAlt + Math.tan((3 * Math.PI) / 180) * distTouch;
    vsTgt = clamp(-speed * 0.052 + 0.04 * (altTgt - st.pos.y), -5.5, 2.5);
  } else if (tgt.phase === "flare") {
    altTgt = groundAlt;
    // arredonda: razão de descida some conforme o solo chega
    vsTgt = clamp(-0.55 - Math.max(0, st.agl - spec.gearHeight) * 0.10, -3.2, -0.45);
  } else if (tgt.phase === "climb" || tgt.phase === "takeoff") {
    altTgt = Math.max(tgt.wp.y, groundAlt + 160) + tgt.altOffset;
    vsTgt = clamp(0.10 * (altTgt - st.pos.y), -2, maxClimb);
    if (st.agl < 90) vsTgt = Math.max(vsTgt, Math.min(maxClimb, 2.2)); // sai do solo subindo
  } else {
    // pernas do circuito: segura a altura do circuito; morro à frente manda subir
    altTgt = Math.max(altTgt, tgt.groundAheadY + 150);
    vsTgt = clamp(0.05 * (altTgt - st.pos.y), -(tgt.maxDescentMs ?? 4), maxClimb);
  }
  cmd.targetAlt = altTgt;
  cmd.targetVs = vsTgt;

  // ---- velocidade alvo (com piso de segurança sobre o estol)
  let vt = tgt.wpSpeed + tgt.speedOffset;
  // Separação atrás de tráfego mais lento precisa poder baixar a
  // velocidade de verdade: os pisos normais de padrão (96 m/s no 737)
  // anulavam o speedOffset e o NPC alcançava/batia em quem ia à frente.
  // Com conflito, o piso vira margem segura sobre o estol, não o padrão.
  const separating = tgt.speedOffset < -0.5;
  if (tgt.phase === "flare") vt = Math.max(vt, vs * 1.12);
  else if (tgt.phase === "final" || tgt.phase === "base") vt = Math.max(vt, vs * (separating ? 1.24 : 1.38));
  else vt = Math.max(vt, vs * (separating ? 1.18 : 1.35));
  // teto de velocidade do circuito por categoria: a tabela cinemática antiga
  // mandava o 737 a 130 m/s na perna do vento (raio de curva de 5 km, o
  // circuito não fecha com física) — piloto de verdade voa o padrão na
  // velocidade da categoria, e a curva fecha no banco normal.
  const patternCap = spec.propeller ? 52 : spec.span > 30 ? 108 : spec.gLimit >= 7.5 ? 112 : 92;
  // velocidade mínima de padrão por categoria: devagar demais o alfa sobe,
  // o arrasto induzido (e a sustentação inclinada do modelo) come o empuxo
  // e a aeronave afunda na curva — piloto voa o padrão com margem de alfa.
  const patternMin = spec.propeller ? 36 : spec.span > 30 ? 96 : spec.gLimit >= 7.5 ? 100 : 86;
  if (!["base", "final", "flare"].includes(tgt.phase) && !separating) vt = Math.max(vt, patternMin);
  vt = Math.min(vt, patternCap, spec.maxSpeed * 0.72);
  if (tgt.phase === "final") vt = Math.min(vt, vs * 1.34);
  if (tgt.phase === "flare") vt = vs * 1.24;
  if (tgt.phase === "base") vt = Math.min(vt, vs * 1.55);
  cmd.targetSpeed = vt;

  // ---- arfagem: trajetória alvo, com proteção de energia/estol
  const gamma = Math.asin(clamp(st.vel.y / Math.max(8, speed), -1, 1));
  let gammaTgt = Math.asin(clamp(vsTgt / Math.max(8, speed), -0.5, 0.5));
  // lento demais p/ a configuração: baixa o nariz antes de subir (energia)
  const vFloor = vs * (tgt.phase === "flare" ? 1.03 : 1.02);
  if (speed < vFloor) gammaTgt = Math.min(gammaTgt, -0.02 - 0.08 * (vFloor - speed) / Math.max(8, vs));
  // lento p/ a perna: acelera primeiro, sobe depois (energia antes de altitude)
  if (speed < vt * 0.85 && tgt.phase !== "final" && tgt.phase !== "flare") gammaTgt = Math.min(gammaTgt, 0.03);
  // rápido demais descendo p/ a final: não mergulha atrás da rampa
  if (speed > vt * 1.12 && tgt.phase !== "climb") gammaTgt = Math.max(gammaTgt, 0.008);
  // ganho escalado pela taxa de arfagem da ficha + feedforward da trajetória
  // (o trim mãos-fora do FBW segura gamma=0; subir pede comando sustentado)
  const pitchK = clamp(0.55 / spec.pitchRate, 0.55, 1.7);
  cmd.pitch = clamp(pitchK * (1.6 * (gammaTgt - gamma) + 0.9 * gammaTgt) - 0.55 * st.omega.x, -0.7, 0.7);
  // proteção de alfa do piloto: alfa alto fora do flare = não puxa mais,
  // deixa a velocidade voltar (o FBW também protege, mas quem pilota é ele)
  if (st.alpha > 0.20 && tgt.phase !== "flare") cmd.pitch = Math.min(cmd.pitch, -0.12);
  // lento e com alfa alto (saída do solo de hélice, curva apertada): baixa
  // o nariz p/ acelerar antes que o arrasto induzido coma a velocidade
  if (st.alpha > 0.12 && speed < vt * 0.9 && tgt.phase !== "flare") cmd.pitch = Math.min(cmd.pitch, -0.08);
  // lento p/ a perna: segura alfa baixo (~3,5°) e acelera — nariz alto com
  // pouca velocidade só gera arrasto induzido e afunda (hélice na subida)
  if (speed < vt * 0.92 && ["climb", "crosswind", "downwind"].includes(tgt.phase)) {
    cmd.pitch = clamp(3.5 * ((spec.propeller ? 0.05 : 0.03) - st.alpha) - 0.7 * st.omega.x, -0.35, 0.15);
  }
  if (spec.propeller && ["climb", "crosswind", "downwind"].includes(tgt.phase)) {
    cmd.pitch = Math.min(cmd.pitch, 0.035); // hélice leve: pitch demais = porpoise
  }
  // flare perto do solo: atitude de toque fixa, manete idle (abaixo) e
  // spoiler parcial p/ assentar sem porpoisar no efeito solo
  if (tgt.phase === "flare" && st.agl < spec.gearHeight + 10) {
    cmd.pitch = clamp(0.9 * (0.06 - st.pitchAtt) - 0.8 * st.omega.x, -0.1, 0.18);
    cmd.spoiler = Math.max(cmd.spoiler, 0.18);
  }
  // ---- manete por energia total
  const cdEst = spec.cd0 + 0.018 * cfg.flaps + (cfg.gearDown && !spec.fixedGear ? 0.02 : 0) + 0.035;
  const dragN = 0.5 * rho * speed * speed * spec.wingArea * cdEst;
  const aDes = clamp((speed < vt ? 0.30 : 0.15) * (vt - speed) + 0.18 * (vsTgt - st.vel.y), -2.0, 2.2);
  const thrustNeed = dragN + massKg * (aDes + 9.81 * Math.sin(gammaTgt));
  cmd.throttle = throttleForThrust(spec, Math.max(0, thrustNeed), speed);
  if (tgt.phase === "climb" && st.agl < 160) cmd.throttle = Math.max(cmd.throttle, 0.82);
  // flare perto do solo: manete no mínimo, velocidade sangra e assenta
  if (tgt.phase === "flare" && st.agl < spec.gearHeight + 20) cmd.throttle = 0;
  // rápido demais p/ a perna com manete já no mínimo: spoiler/freio
  // aerodinâmico p/ sangrar energia (base/final de jato pesado)
  if (["downwind", "base", "final"].includes(tgt.phase) && speed > vt + 6) {
    cmd.spoiler = clamp((speed - vt - 6) / 22, 0, 1);
  }
  cmd.brakeForce = 0;
  cmd.steer = 0;
  return cmd;
}

// ------------------------------------------------------------ separação
export interface NpcTrafficInfo {
  pos: NpcVec; vel: NpcVec; phase: NpcPhase; onGround: boolean;
  /** identidade estável p/ desempate de prioridade no solo */
  id?: string;
  /** prioridade explícita (maior = passa primeiro); ausente = pela fase */
  priority?: number;
}
export interface SeparationResult {
  speedOffset: number; altOffset: number; headingOffset: number; holdShort: boolean;
  /** conflito sério na final (tráfego à frente perto demais): arremeter */
  goAround: boolean;
  reason: string;
}

/**
 * Prioridade de passagem no solo. Sem isto, dois NPC de frente na
 * taxiway viam um ao outro "à frente", os dois paravam (holdShort
 * mútuo) e ninguém mais decolava — o deadlock relatado. Quem tem
 * prioridade maior segue; o outro espera fora do conflito. A fila de
 * taxiback atrás do ponto de espera NÃO bloqueia quem vai alinhar:
 * hold/lineup passam antes de taxiback/exit.
 */
export function groundPriority(phase: NpcPhase): number {
  switch (phase) {
    case "takeoff": return 90;
    case "rollout": return 85;
    case "lineup": return 80;
    case "hold": return 70;
    case "exit": return 60;
    case "taxiback": return 50;
    default: return 40;
  }
}

function yieldsTo(self: NpcTrafficInfo, other: NpcTrafficInfo): boolean {
  const sp = self.priority ?? groundPriority(self.phase);
  const op = other.priority ?? groundPriority(other.phase);
  if (sp !== op) return sp < op;
  // mesma prioridade: desempate estável pela identidade (um só espera)
  return (self.id ?? "") > (other.id ?? "");
}

/**
 * Separação do piloto automático: olha os outros NPC e o jogador.
 * - mesma direção à frente (perna do circuito/final): reduz p/ não alcançar;
 *   perto demais na final = arremetida (a torre fala no traffic.ts).
 * - conflito cruzando/de frente com CPA curto: desvia p/ o lado que abre
 *   a geometria e separa na vertical (um sobe, o outro desce).
 * - no solo: conflito à frente/cruzando manda esperar — mas só quem tem
 *   menor prioridade (sem deadlock mútuo); corrida de decolagem em baixa
 *   velocidade aborta, rollout freia atrás de quem está na pista.
 * Jogador em voo NÃO é desviado agressivamente (ele é quem manda no céu):
 * só redução de velocidade se o NPC estiver alcançando por trás.
 */
export function separationAdjustment(
  self: NpcTrafficInfo & { heading: number },
  others: NpcTrafficInfo[],
  player: { pos: NpcVec; vel: NpcVec; onGround: boolean } | null,
): SeparationResult {
  const out: SeparationResult = { speedOffset: 0, altOffset: 0, headingOffset: 0, holdShort: false, goAround: false, reason: "" };
  const selfGs = Math.hypot(self.vel.x, self.vel.z);
  const fwd = { x: Math.sin(self.heading), z: -Math.cos(self.heading) };

  const consider = (o: NpcTrafficInfo, isPlayer: boolean) => {
    const dx = o.pos.x - self.pos.x, dy = o.pos.y - self.pos.y, dz = o.pos.z - self.pos.z;
    const distH = Math.hypot(dx, dz);
    const ahead = dx * fwd.x + dz * fwd.z;
    const lateral = dx * -fwd.z + dz * fwd.x;
    // CPA horizontal (solo e ar): quando/onde as trajetórias se cruzam
    const rvx = o.vel.x - self.vel.x, rvz = o.vel.z - self.vel.z;
    const rv2 = rvx * rvx + rvz * rvz;
    const tCpaRaw = rv2 > 0.25 ? -(dx * rvx + dz * rvz) / rv2 : 99;
    const tCpa = clamp(tCpaRaw, 0, 30);
    const cpa = Math.hypot(dx + rvx * tCpa, dz + rvz * tCpa);
    const closing = rv2 > 0.25 ? -(dx * rvx + dz * rvz) / Math.max(1, distH) : 0;

    if (self.onGround && o.onGround) {
      if (distH > 340) return;
      const otherGs = Math.hypot(o.vel.x, o.vel.z);
      // corredor à frente: distância de parada pela velocidade de
      // fechamento (táxi lento para perto; corrida/rollout olham longe)
      const lookAhead = self.phase === "takeoff" || self.phase === "rollout"
        ? clamp(180 + selfGs * 7, 220, 620)
        : clamp(105 + Math.max(0, closing) * 9, 115, 230);
      const inCorridor = ahead > -18 && ahead < lookAhead && Math.abs(lateral) < 48;
      // cruzamento/de frente: trajetórias vão se encontrar perto, mesmo
      // que o outro ainda esteja de lado (antes só o corredor contava e
      // eles se encontravam no cruzamento da taxiway com a pista)
      const crossing = tCpaRaw > 0.4 && tCpaRaw < 11 && cpa < 58 && closing > 0.8;
      // colado e na frente: espera, qualquer que seja a geometria fina
      const tooClose = distH < 72 && ahead > -10;
      if (!inCorridor && !crossing && !tooClose) return;
      // Quem espera depende da geometria, p/ nunca travar os dois:
      // - fila na mesma direção / tráfego parado à frente: quem está
      //   atrás espera (rollout freia atrás de quem alinhou, táxi para
      //   atrás da fila);
      // - de frente ou cruzando: só a menor prioridade espera, a maior
      //   segue e libera o cruzamento (sem holdShort mútuo);
      // - taxiback parado na fila atrás do ponto de espera não bloqueia
      //   quem está no hold/alinhando p/ decolar — ele é quem espera.
      const otherInfo = isPlayer ? { ...o, priority: 100 } : o;
      const velDot = self.vel.x * o.vel.x + self.vel.z * o.vel.z;
      const headOn = velDot < -4 && otherGs > 1.5 && selfGs > 1.5;
      let shouldYield: boolean;
      if (headOn || (crossing && !inCorridor)) {
        shouldYield = yieldsTo(self, otherInfo) && ahead > -40;
      } else if ((self.phase === "hold" || self.phase === "lineup")
        && o.phase === "taxiback" && otherGs < 2) {
        shouldYield = false;
      } else {
        shouldYield = true;
      }
      if (!shouldYield) return;
      out.holdShort = true;
      out.reason = self.phase === "takeoff"
        ? "tráfego à frente na pista — abortar corrida"
        : crossing && !inCorridor
          ? "tráfego cruzando no solo — esperar"
          : "tráfego à frente no solo";
      return;
    }
    if (self.onGround || o.onGround) return;
    if (Math.abs(dy) > 260) return; // separação vertical já resolve

    const sameDir = (o.vel.x * self.vel.x + o.vel.z * self.vel.z) > 0;

    if (sameDir && ahead > 0 && Math.abs(lateral) < 340 && distH < 2800) {
      // alcançando quem vai à frente na mesma perna: iguala/reduz de
      // verdade (o piloto agora respeita a redução abaixo do padrão)
      const otherGs = Math.hypot(o.vel.x, o.vel.z);
      if (selfGs > otherGs - 2) {
        const k = clamp(1 - distH / 2800, 0, 1);
        out.speedOffset = Math.min(out.speedOffset, -(selfGs - otherGs + 5) * (0.45 + 0.75 * k));
        out.reason = "tráfego à frente na mesma perna";
      }
      if (distH < 900 && self.phase === "final") {
        out.goAround = true;
        out.reason = "tráfego à frente na final";
      } else if (distH < 1100 && self.phase !== "final" && self.phase !== "flare") {
        // perto demais atrás: além de reduzir, abre lateral/vertical
        // p/ não ficar no rastro nem alcançar por cima
        const side = lateral >= 0 ? -1 : 1;
        out.headingOffset += side * 0.22 * clamp(1 - distH / 1100, 0.25, 1);
        out.altOffset = Math.max(out.altOffset, 60);
      }
      return;
    }

    if (!isPlayer && cpa < 260 && tCpa < 16 && distH < 3600 && self.phase !== "final" && self.phase !== "flare") {
      // desvia p/ o lado oposto ao do conflito; na vertical, um sobe e
      // o outro desce (antes os dois subiam juntos e o conflito ficava)
      const side = lateral >= 0 ? -1 : 1;
      out.headingOffset += side * 0.42 * clamp(1 - tCpa / 16, 0.35, 1);
      const vertical = yieldsTo(self, o) ? -55 : 65;
      out.altOffset = vertical > 0 ? Math.max(out.altOffset, vertical) : Math.min(out.altOffset, vertical);
      out.reason = "conflito cruzando — desvio";
    }
  };

  for (const o of others) consider(o, false);
  if (player) consider({ pos: player.pos, vel: player.vel, phase: "downwind", onGround: player.onGround, id: "player", priority: 100 }, true);
  return out;
}

// ------------------------------------------------------------ LOD
export interface NpcLod { tier: "perto" | "medio" | "longe"; periodS: number; substepHz: number; sampleWake: boolean }

/**
 * LOD de física por distância ao observador. Perto: todo quadro, subpassos
 * de 240 Hz (idêntico ao jogador). Médio (2,5–8 km): piloto/física a 20 Hz,
 * subpassos de 120 Hz. Longe (> 8 km): 8 Hz, subpassos de 60 Hz — no solo
 * nunca abaixo de 120 Hz (contato). O corpo rígido é o mesmo; só a cadência
 * muda, e o desenho interpola entre passos (sem teleporte ao aproximar:
 * ao cruzar p/ perto, o estado já é o estado físico contínuo).
 */
export function npcLod(distM: number, onGround: boolean): NpcLod {
  if (distM < 2500) return { tier: "perto", periodS: 0, substepHz: 240, sampleWake: true };
  if (distM < 8000) return { tier: "medio", periodS: 0.05, substepHz: 120, sampleWake: true };
  return { tier: "longe", periodS: 0.125, substepHz: onGround ? 120 : 60, sampleWake: false };
}
