/**
 * Modelo de voo por PONTOS AERODINÂMICOS (blade element simplificado) +
 * contato com o solo por pontos — substitui o modelo cinemático antigo
 * (taxas de atitude comandadas direto no quaternion + "solo sólido" que
 * levantava o CG), que permitia tonneau no solo, não colidia com o chão
 * e fazia a aeronave parecer uma pena.
 *
 * Como funciona (sem simular o fluido inteiro):
 * - Forças calculadas em pontos: asa esquerda, asa direita, estabilizador
 *   horizontal/profundor, deriva/leme e fuselagem. Em cada ponto entra a
 *   velocidade LOCAL do ar (velocidade da aeronave + rotação ω×r − vento),
 *   o ângulo de ataque local e a curva CL/CD da superfície, com ESTOL
 *   (queda de sustentação e aumento de arrasto além do ângulo crítico).
 * - Aileron = deflexão diferencial nas duas asas; profundor deflete o
 *   estabilizador; leme deflete a deriva. Diedro (rollStab), efeito
 *   cata-vento, amortecimento de rolagem/arfagem/guinada emergem dos
 *   pontos (a ponta da asa que desce vê mais ângulo de ataque etc.).
 * - Forças e TORQUES somados em torno do CG; integração de corpo rígido
 *   com massa real (seca + combustível + armamento) e momentos de
 *   inércia derivados das dimensões: Ixx = m·(0,15·envergadura)²,
 *   Iyy = m·(0,23·comprimento)², Izz ≈ Ixx + Iyy. Peso e inércia de
 *   verdade: só decola com sustentação ≥ peso, rotação na decolagem
 *   exige autoridade real do profundor contra o momento do peso sobre
 *   o trem principal.
 * - Solo por PONTOS DE CONTATO: bequilha, dois trens principais (mola +
 *   amortecedor + atrito longitudinal/lateral, freio, esterçamento na
 *   bequilha) e pontos de barriga/pontas de asa/cauda/nariz para batida.
 *   No solo NÃO rola: o contato segura a atitude fisicamente (tonneau no
 *   solo é impossível; puxar sem velocidade só apoia a cauda e arrasta).
 *
 * Convenções (iguais ao resto do simulador): eixos do corpo x = direita,
 * y = cima, z = para trás (nariz em −z). Comandos: pitch > 0 puxa o
 * nariz para cima, roll > 0 asa direita para baixo, yaw > 0 nariz para
 * a direita. Módulo puro (sem THREE) para ser testável em node.
 */

import type { AircraftGeometry } from "./aircraftGeometry";

export interface Vec3 { x: number; y: number; z: number }
export interface Quat { x: number; y: number; z: number; w: number }

const v3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Subconjunto da AircraftSpec de que a física precisa (custom-* idem). */
export interface FlightSpec {
  length: number; span: number; gearHeight: number;
  mass: number; // massa de referência (calibra CLmax pela stallSpeed)
  wingArea: number; stallSpeed: number;
  pitchRate: number; rollRate: number; yawRate: number;
  gLimit: number; cd0: number; aStall: number; rollStab: number;
  tailStrike: number; propeller: boolean; supersonic: boolean;
}

export interface FlightParams {
  clmax: number; // CL máximo da asa (calibrado p/ stallSpeed na massa de referência)
  aWing: number; // inclinação CL/rad da asa
  a0: number; // ângulo de sustentação nula (rad)
  kInd: number; // fator de arrasto induzido
  tailArea: number; finArea: number;
  wingZ: number; tailZ: number; wingX: number; // posições dos pontos (m, corpo)
  gearTrack: number; noseGearZ: number; mainGearZ: number;
  inertia: Vec3; // por kg de massa (multiplicar pela massa atual)
  elevMax: number; ailMax: number; rudMax: number; // deflexões equivalentes (rad)
  qAuth: number; // pressão dinâmica onde a autoridade começa a ser limitada (FBW)
  // ---- física pelo formato (branch fisica-formato; ausente = ficha)
  wingArea: number; // área efetiva (medida na malha quando há geometria)
  wingY: number; tailY: number; finY: number; finZ: number;
  thrustY: number; thrustZ: number; // linha de empuxo vs CG
  cd0: number; // arrasto parasita efetivo (área frontal da malha ajusta)
  trimBias: number; // incidência extra do estabilizador p/ equilibrar o momento da asa
  geometry: AircraftGeometry | null;
}

/** Parâmetros derivados da spec — fórmulas documentadas no cabeçalho. */
export function deriveParams(s: FlightSpec, geo?: AircraftGeometry | null): FlightParams {
  const wingArea = geo?.wingArea ?? s.wingArea;
  // CLmax calibrado para que, na massa de referência e ao nível do mar,
  // a sustentação máxima iguale o peso um pouco abaixo da stallSpeed
  // declarada (fator 1,22 como no modelo antigo).
  const clmax = clamp(((2 * s.mass * 9.81) / (1.225 * s.stallSpeed ** 2 * wingArea)) * 1.45, 0.9, 2.9) // vórtice de strake/LERX dos caças: CLmax real ~2;
  const a0 = -0.012;
  const aWing = clmax / Math.max(0.12, s.aStall - a0);
  const kxx = 0.12 * s.span, kyy = 0.20 * s.length; // inércia um pouco menor: resposta viva, sem virar pena
  return {
    clmax, aWing, a0,
    kInd: 1 / (Math.PI * 0.8 * (s.span ** 2 / wingArea)),
    tailArea: geo?.tailArea ?? 0.24 * wingArea,
    finArea: geo?.finArea ?? 0.15 * wingArea,
    wingZ: geo?.wingZ ?? 0.0, // sem geometria: estabilidade relaxada FBW; com formato: centro aerodinâmico medido atrás do CG
    tailZ: geo?.tailZ ?? 0.40 * s.length,
    wingX: geo?.wingX ?? 0.30 * s.span, // ponto de aplicação de cada semiasa
    gearTrack: clamp(0.26 * s.span, 1.4, 6.2),
    noseGearZ: -0.32 * s.length,
    mainGearZ: 0.06 * s.length, // trem principal atrás do CG: o peso segura o nariz
    inertia: geo ? v3(geo.gyro.x ** 2, geo.gyro.y ** 2, geo.gyro.z ** 2) : v3(kxx * kxx, kyy * kyy, (kxx * kxx + kyy * kyy) * 0.95),
    elevMax: 0.22 * clamp(s.pitchRate / 1.1, 0.55, 1.3),
    ailMax: 0.14 * clamp(s.rollRate / 3.0, 0.5, 1.25),
    rudMax: 0.42 * clamp(s.yawRate / 0.6, 0.6, 1.3),
    qAuth: 0.5 * 1.225 * (2.6 * s.stallSpeed) ** 2,
    wingArea,
    wingY: geo?.wingY ?? 0.02 * s.length,
    tailY: geo?.tailY ?? 0.04 * s.length,
    finY: geo?.finY ?? 0.09 * s.length,
    finZ: geo?.finZ ?? 0.40 * s.length,
    thrustY: geo?.thrustY ?? -0.1,
    thrustZ: geo?.thrustZ ?? 0.2 * s.length,
    // área frontal medida ajusta o parasita sem sair da faixa da ficha
    cd0: geo ? clamp(s.cd0 * clamp((geo.frontalArea / wingArea) / 0.09, 0.75, 1.45), 0.012, 0.05) : s.cd0,
    // trim que equilibra, em cruzeiro (CL~0,25), o momento da sustentação
    // da asa atrás do CG: empenagem gera força p/ baixo proporcional ao
    // braço da asa sobre o braço dela (aTail negativo = downforce)
    trimBias: geo ? clamp(-(0.25 * wingArea * geo.wingZ) / Math.max(1, 2.0 * (geo.tailArea) * geo.tailZ), -0.09, 0) : 0,
    geometry: geo ?? null,
  };
}

/**
 * Fator de empuxo de jato em altitude: cai com a densidade (sigma), mas
 * a pressão de impacto do Mach (ram recovery) devolve parte do empuxo —
 * sem isso o caça batia numa parede invisível muito abaixo do teto de
 * serviço da ficha. Ao nível do mar o fator é ~1 em qualquer Mach.
 */
export function jetThrustFactor(sigma: number, mach: number): number {
  const sig = Math.max(0.01, Math.min(1.2, sigma));
  const m2 = Math.max(0, mach) ** 2;
  const ram = 1 + 0.55 * (m2 / (1 + m2)) * (1 - Math.min(1, sig));
  return Math.pow(sig, 0.85) * ram;
}

/**
 * Aviso/estado de estol: só em VOO de verdade. Parado no solo ou em táxi
 * lento o alfa calculado é lixo (vento de través/trás com u≈0 ou negativo
 * joga atan2 p/ perto de ±π) — era o "estolando parado" relatado.
 * Exige: sem contato, escoamento frontal de verdade (u acima de fração da
 * velocidade de estol) e alfa acima do crítico.
 */
export function stallWarning(o: { alpha: number; aStall: number; forwardAirspeed: number; stallSpeed: number; contact: boolean; arcade?: boolean }): boolean {
  if (o.arcade || o.contact) return false;
  if (!(o.forwardAirspeed > Math.max(8, o.stallSpeed * 0.35))) return false;
  return o.alpha > o.aStall;
}

/** Velocidade de estol (m/s) para uma massa, flap e densidade dados. */
export function stallSpeedAt(s: FlightSpec, p: FlightParams, massKg: number, flaps = 0, rho = 1.225): number {
  const cl = p.clmax * (1 + 0.28 * flaps);
  return Math.sqrt((2 * massKg * 9.81) / (rho * p.wingArea * cl));
}

/**
 * Curva CL da asa: linear até o ângulo crítico, depois ESTOL — a
 * sustentação cai e (via cdCurve) o arrasto sobe. Ângulos em rad.
 */
export function clCurve(alpha: number, clmax: number, aStall: number, a0: number, aWing: number): number {
  // pós-estol GENTIL (caça com strake/FBW): perde sustentação, mas não
  // despenca irrecuperável — nariz baixo + potência recupera.
  if (alpha > aStall) return clmax * Math.max(0.55, 1 - 1.05 * (alpha - aStall));
  if (alpha < -aStall) return -0.7 * clmax * Math.max(0.55, 1 - 1.05 * (-alpha - aStall));
  return clamp(aWing * (alpha - a0), -0.7 * clmax, clmax);
}

/** CD da asa: perfil + induzido + arrasto de estol. */
export function cdCurve(cl: number, alpha: number, aStall: number, kInd: number): number {
  const stallDrag = Math.abs(alpha) > aStall ? 0.45 * (Math.abs(alpha) - aStall) ** 2 + 0.03 * (Math.abs(alpha) - aStall) : 0;
  // perfil mínimo aqui: o arrasto parasita já entra via cd0 da fuselagem
  // (antes contava duas vezes e travava a velocidade máxima dos caças)
  return 0.002 + kInd * cl * cl + stallDrag;
}

export interface FlightState {
  pos: Vec3; // CG, mundo (m)
  vel: Vec3; // mundo (m/s)
  quat: Quat; // corpo → mundo
  omega: Vec3; // velocidade angular no corpo (rad/s)
  trim: number; // incidência do estabilizador ajustada pelo compensador (rad)
}

export interface FlightInput {
  pitch: number; roll: number; yaw: number; // −1..1 (sinais no cabeçalho)
  thrustN: number; // empuxo total (N), já com spool/densidade/dano
  flaps: number; // 0..1
  spoiler: number;
  speedBrake?: number; // freio aerodinâmico 0..1 (tecla N): arrasto forte, sem matar sustentação // 0..1
  gearPos: number; // 0 recolhido .. 1 baixado
  brake: boolean; // estacionamento (liga/desliga)
  brakeForce?: number; // freio progressivo 0..1 (tecla ; segurada)
  /** compensador de arfagem do piloto −1..1 (+ = nariz p/ cima): mãos fora,
   *  o FBW busca a trajetória (gamma) compensada em vez de nivelar sempre */
  trimPilot?: number;
  steer: number; // esterçamento da bequilha −1..1 (+ = direita)
  grip: number; // aderência do piso 0..1 (chuva/neve reduz)
  offroad: boolean; // fora de pista/pátio: mais resistência de rolamento
  controlEff: number; // 0..1 (dano estrutural reduz autoridade)
  arcade: boolean;
  /** peças perdidas (damageModel.aeroDamage): sustentação/autoridade por superfície */
  dmg?: { liftL: number; liftR: number; elevEff: number; rudEff: number; flapL: number; flapR: number };
}

export interface FlightEnv {
  rho: number; // densidade do ar (kg/m³)
  wind: Vec3; // vento, mundo (m/s)
  groundHeight: (x: number, z: number) => number;
  extraAccel?: Vec3; // turbulência etc. (m/s², mundo)
  liftFactor?: number; // gelo em CB etc. (multiplica CL da asa)
  waveDrag?: number; // CD adicional (onda de choque)
  gearDrag?: number; // CD adicional do trem
  flapDrag?: number;
  damageDrag?: number;
}

export interface FlightEvents {
  contact: boolean; // qualquer ponto tocando o solo
  gearContact: boolean;
  bellyContact: boolean;
  wingtipContact: boolean;
  tailContact: boolean;
  noseContact: boolean;
  /** transição ar→solo neste passo (toque): velocidades do impacto
   *  capturadas ANTES dos subpassos de contato amortecerem a queda
   *  (ler no fim do passo subestimava o impacto e a aeronave "fincava"
   *  inteira no solo). `kind` = primeiro ponto que tocou; `side` = lado
   *  da ponta de asa (-1 esq, +1 dir, 0 outro); `speed` = módulo total. */
  touchdown: {
    vy: number; lat: number; gs: number; speed: number;
    kind: "gear" | "belly" | "wingtip" | "tail" | "nose";
    side: -1 | 0 | 1;
  } | null;
  normalFrac: number; // fração do peso sobre as rodas (0 voando, 1 parado)
  compression: number; // compressão do trem 0..1 (visual/som)
  liftN: number; alpha: number; beta: number; airspeed: number;
  stalled: boolean; gForce: number;
  scrapeSpeed: number; // velocidade arrastando barriga/asa/cauda (dano)
}

// ---------------------------------------------------------- álgebra mínima
function rotQ(q: Quat, v: Vec3, out: Vec3): Vec3 {
  const { x, y, z, w } = q;
  const ix = w * v.x + y * v.z - z * v.y;
  const iy = w * v.y + z * v.x - x * v.z;
  const iz = w * v.z + x * v.y - y * v.x;
  const iw = -x * v.x - y * v.y - z * v.z;
  out.x = ix * w + iw * -x + iy * -z - iz * -y;
  out.y = iy * w + iw * -y + iz * -x - ix * -z;
  out.z = iz * w + iw * -z + ix * -y - iy * -x;
  return out;
}
function rotQInv(q: Quat, v: Vec3, out: Vec3): Vec3 {
  return rotQ({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, v, out);
}
const cross = (a: Vec3, b: Vec3, out: Vec3) => {
  out.x = a.y * b.z - a.z * b.y; out.y = a.z * b.x - a.x * b.z; out.z = a.x * b.y - a.y * b.x;
  return out;
};

const G = 9.81;

/** Gradiente do terreno (dh/dx, dh/dz) por diferenças centrais. */
export function terrainGradient(
  groundHeight: (x: number, z: number) => number, x: number, z: number, eps = 2.5,
): { gx: number; gz: number } {
  return {
    gx: (groundHeight(x + eps, z) - groundHeight(x - eps, z)) / (2 * eps),
    gz: (groundHeight(x, z + eps) - groundHeight(x, z - eps)) / (2 * eps),
  };
}

/**
 * Aceleração horizontal de um corpo apoiado num plano inclinado (destroço,
 * peça solta): componente da gravidade no plano, g·sinθ na direção de
 * descida, menos o atrito cinético μ·g·cosθ contra o movimento. Parado,
 * só vence o atrito estático se tanθ > μ (senão fica onde está).
 */
export function slopeSlideAccel(
  gx: number, gz: number, vx: number, vz: number, mu: number,
): { ax: number; az: number; tan: number; sliding: boolean } {
  const g2 = gx * gx + gz * gz;
  const tan = Math.sqrt(g2);
  const cos = 1 / Math.sqrt(1 + g2);
  // gravidade projetada no plano (componentes horizontais)
  const axg = (-G * gx) / (1 + g2), azg = (-G * gz) / (1 + g2);
  const sp = Math.hypot(vx, vz);
  const fric = mu * G * cos;
  if (sp < 0.05) {
    // parado: atrito estático segura até tanθ = μ
    if (tan <= mu) return { ax: 0, az: 0, tan, sliding: false };
    return { ax: axg, az: azg, tan, sliding: true };
  }
  return {
    ax: axg - (fric * vx) / sp,
    az: azg - (fric * vz) / sp,
    tan, sliding: true,
  };
}

/**
 * Avança o estado por dt (com subpassos de até 1/240 s para o contato
 * mola-amortecedor ficar estável). Muta `st` e devolve os eventos do passo.
 */
export function stepFlight(
  st: FlightState, s: FlightSpec, p: FlightParams, massKg: number,
  inp: FlightInput, env: FlightEnv, dt: number,
): FlightEvents {
  const ev: FlightEvents = {
    contact: false, gearContact: false, bellyContact: false, wingtipContact: false,
    tailContact: false, noseContact: false, touchdown: null, normalFrac: 0,
    compression: 0, liftN: 0, alpha: 0, beta: 0, airspeed: 0, stalled: false,
    gForce: 1, scrapeSpeed: 0,
  };
  const n = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / n;
  const wasContact = contactProbe(st, s, p, inp, env);
  let maxPen = 0, normalSum = 0;
  // velocidade no início do subpasso em que o primeiro contato acontece
  // (antes da mola/amortecedor do contato comer a velocidade de queda)
  let impactVel: Vec3 | null = null;
  let impactKind: "gear" | "belly" | "wingtip" | "tail" | "nose" = "gear";
  let impactSide: -1 | 0 | 1 = 0;

  // temporários reutilizados
  const F = v3(), Tq = v3(), tmp = v3(), tmp2 = v3(), tmp3 = v3(), rW = v3(), vPt = v3(), vB = v3(), fB = v3();

  for (let i = 0; i < n; i++) {
    F.x = 0; F.y = -massKg * G; F.z = 0; // força total (mundo), começa com o peso
    Tq.x = 0; Tq.y = 0; Tq.z = 0; // torque total (corpo)

    const addForceBody = (r: Vec3, fBody: Vec3) => {
      rotQ(st.quat, fBody, tmp);
      F.x += tmp.x; F.y += tmp.y; F.z += tmp.z;
      cross(r, fBody, tmp2);
      Tq.x += tmp2.x; Tq.y += tmp2.y; Tq.z += tmp2.z;
    };
    /** velocidade do ar relativa ao ponto, em eixos do corpo */
    const localAir = (r: Vec3): Vec3 => {
      cross(st.omega, r, tmp); // ω×r (corpo)
      rotQ(st.quat, tmp, rW);
      vPt.x = st.vel.x + rW.x - env.wind.x;
      vPt.y = st.vel.y + rW.y - env.wind.y;
      vPt.z = st.vel.z + rW.z - env.wind.z;
      return rotQInv(st.quat, vPt, vB);
    };

    // ---- dados do ar no CG (p/ eventos, autoridade, limitador)
    const vaB = localAir(v3());
    const V = Math.hypot(vaB.x, vaB.y, vaB.z);
    const u = -vaB.z;
    const alpha = Math.atan2(-vaB.y, u);
    const beta = Math.atan2(vaB.x, Math.max(1, u));
    const q = 0.5 * env.rho * V * V;
    ev.alpha = alpha; ev.beta = beta; ev.airspeed = V;

    // autoridade dos comandos: acima de qAuth a deflexão é limitada
    // (fly-by-wire / força no manche) para o torque não explodir com q.
    const auth = clamp(p.qAuth / Math.max(q, p.qAuth), 0.45, 1) * inp.controlEff * (inp.arcade ? 1.25 : 1);
    const aStall = s.aStall * (1 + 0.08 * inp.flaps) * (inp.arcade ? 1.35 : 1);
    const clmax = p.clmax * (1 + 0.28 * inp.flaps) * (inp.arcade ? 1.15 : 1);
    const a0 = p.a0 - 0.042 * inp.flaps;
    const aWing = clmax / Math.max(0.12, aStall - a0);
    const agl = st.pos.y - env.groundHeight(st.pos.x, st.pos.z);
    const groundEffect = 1 + 0.1 * Math.exp(-Math.max(0, agl) / (0.55 * s.span));

    // ---- asas (esquerda/direita): sustentação, arrasto, aileron diferencial, diedro
    let liftTotal = 0;
    for (const side of [-1, 1]) {
      const r = v3(side * p.wingX, p.wingY, p.wingZ);
      const vb = localAir(r);
      const uu = -vb.z;
      const sp2 = uu * uu + vb.y * vb.y;
      const qp = 0.5 * env.rho * sp2;
      // aileron: roll>0 (direita p/ baixo) tira sustentação da asa direita
      const liftFac = side < 0 ? (inp.dmg?.liftL ?? 1) : (inp.dmg?.liftR ?? 1);
      const flapFac = side < 0 ? (inp.dmg?.flapL ?? 1) : (inp.dmg?.flapR ?? 1);
      const dAil = -side * inp.roll * p.ailMax * auth * Math.min(1, liftFac + 0.25);
      // diedro: vento lateral levanta a asa do lado do vento
      const dDihedral = side * s.rollStab * 0.55 * beta;
      const aLoc = Math.atan2(-vb.y, uu) + dAil + dDihedral + 0.09 * inp.flaps * flapFac;
      let cl = clCurve(aLoc, clmax, aStall, a0, aWing);
      cl *= (1 - 0.55 * inp.spoiler) * groundEffect * (env.liftFactor ?? 1) * liftFac;
      const cd = cdCurve(cl, aLoc, aStall, p.kInd * (2 - groundEffect)) + 0.1 * inp.spoiler;
      const L = qp * (p.wingArea / 2) * cl;
      const D = qp * (p.wingArea / 2) * cd;
      liftTotal += L;
      const spd = Math.max(1e-6, Math.sqrt(sp2));
      // sustentação ⊥ ao escoamento no plano y-z; arrasto contra o movimento
      fB.x = 0;
      // eixos do vento (formato): sustentação ⊥ à velocidade e arrasto
      // contra ela. O modelo da ficha gira os dois pelo sinal oposto
      // (sustentação ⊥ ao nariz), o que achata o planeio e segura o
      // mergulho; mantido fora do modo formato p/ comparação A/B.
      const wSign = p.geometry ? -1 : 1;
      fB.y = (L * uu - wSign * D * -vb.y) / spd;
      fB.z = (wSign * L * -vb.y + D * uu) / spd;
      addForceBody(r, fB);
      if (side === 1) ev.stalled = stallWarning({ alpha, aStall, forwardAirspeed: u, stallSpeed: s.stallSpeed, contact: ev.contact, arcade: inp.arcade });
    }
    ev.liftN = liftTotal;

    // ---- estabilizador horizontal + profundor (downwash reduz o alfa local)
    {
      const r = v3(0, p.tailY, p.tailZ);
      const vb = localAir(r);
      // sopro da hélice mantém o profundor vivo em baixa velocidade
      const wash = s.propeller ? clamp(inp.thrustN / Math.max(1, massKg * G), 0, 0.6) * 14 : 0;
      const uu = -vb.z + wash;
      const sp2 = uu * uu + vb.y * vb.y;
      const qp = 0.5 * env.rho * sp2;
      // limitador de alfa tipo FBW nos caças (não impede o estol nos demais)
      // autoridade do profundor cai forte com q (FBW): em alta velocidade
      // deflexão pequena já gera o momento todo — sem isso o torque do
      // estabilizador atropela o servo e enfia o nariz no estol a 9G+.
      const authElev = clamp(((1.6 * s.stallSpeed) / Math.max(V, 1)) ** 2, 0.06, 0.6) * inp.controlEff;
      let dElev = inp.pitch * p.elevMax * authElev * (inp.dmg?.elevEff ?? 1);
      if (s.gLimit >= 7.5 && inp.pitch > 0 && !inp.arcade) {
        // LIMITADOR FBW de G/alfa: permite puxar até o G da spec (9G no
        // F-16) em velocidade adequada, segurando o alfa no necessário p/
        // esse G — sem passar muito do limite nem enfiar o nariz no estol
        // sangrando energia à toa. Em baixa velocidade o teto vira o alfa
        // de sustentação máxima (corner speed emerge da física).
        const clNeed = (s.gLimit * 1.12 * massKg * G) / Math.max(1, q * p.wingArea);
        const alphaCap = clamp(a0 + clNeed / aWing, 0.1, aStall * 0.92);
        dElev *= clamp((alphaCap + 0.035 - alpha) / 0.07, -0.6, 1); // passou do teto: empurra de volta
      }
      const aTail = Math.atan2(-vb.y, uu) * 0.65 + st.trim + p.trimBias - dElev * 0.78;
      const aT = 2.0; // inclinação do estabilizador (menor alongamento que a asa)
      const clT = clamp(aT * aTail, -1.3, 1.3) * (0.25 + 0.75 * (inp.dmg?.elevEff ?? 1));
      const L = qp * p.tailArea * clT;
      const D = qp * p.tailArea * (0.01 + 0.09 * clT * clT);
      const spd = Math.max(1e-6, Math.sqrt(sp2));
      fB.x = 0;
      // eixos do vento (formato): sustentação ⊥ à velocidade e arrasto
      // contra ela. O modelo da ficha gira os dois pelo sinal oposto
      // (sustentação ⊥ ao nariz), o que achata o planeio e segura o
      // mergulho; mantido fora do modo formato p/ comparação A/B.
      const wSign = p.geometry ? -1 : 1;
      fB.y = (L * uu - wSign * D * -vb.y) / spd;
      fB.z = (wSign * L * -vb.y + D * uu) / spd;
      addForceBody(r, fB);
      liftTotal += L;
    }

    // ---- deriva + leme: força lateral (cata-vento + comando)
    {
      const r = v3(0, p.finY, p.finZ);
      const vb = localAir(r);
      const uu = -vb.z;
      const qp = 0.5 * env.rho * (uu * uu + vb.x * vb.x);
      const betaLoc = Math.atan2(vb.x, Math.max(1, uu));
      const dRud = inp.yaw * p.rudMax * auth;
      const fx = -qp * p.finArea * 3.0 * (betaLoc * (0.3 + 0.7 * (inp.dmg?.rudEff ?? 1)) + dRud * 0.55 * (inp.dmg?.rudEff ?? 1));
      const dz = qp * p.finArea * 0.012;
      addForceBody(r, v3(fx, 0, dz));
    }

    // ---- fuselagem: arrasto parasita + força lateral de derrapagem
    {
      const sb = clamp(inp.speedBrake ?? 0, 0, 1);
      const cd0 = p.cd0 + (env.waveDrag ?? 0) + (env.gearDrag ?? 0) + (env.flapDrag ?? 0) + (env.damageDrag ?? 0) + 0.062 * sb;
      const d = q * p.wingArea * cd0;
      const vhat = V > 1 ? v3(vaB.x / V, vaB.y / V, vaB.z / V) : v3(0, 0, -1);
      const side = -q * p.wingArea * 0.35 * Math.sin(beta);
      addForceBody(v3(0, 0, 0.02 * s.length), v3(-d * vhat.x + side, -d * vhat.y, -d * vhat.z));
      // pétalas do freio aerodinâmico atrás/acima do CG: leve tendência de cabrar
      if (sb > 0) addForceBody(v3(0, 0.1 * s.length, 0.34 * s.length), v3(0, 0, q * p.wingArea * 0.02 * sb));
    }

    // ---- empuxo (linha levemente abaixo do CG)
    addForceBody(v3(0, p.thrustY, p.thrustZ), v3(0, 0, -inp.thrustN));

    // ---- amortecimento angular residual (o grosso emerge dos pontos)
    const dampK = clamp(V / (2 * s.stallSpeed), 0, 1.4) * (inp.arcade ? 1.8 : 1);
    Tq.x -= p.inertia.x * massKg * 0.18 * dampK * st.omega.x;
    Tq.y -= p.inertia.y * massKg * 0.06 * dampK * st.omega.y;
    Tq.z -= p.inertia.z * massKg * 0.05 * dampK * st.omega.z;

    // ---- FLY-BY-WIRE: comando = TAXA desejada (rate command), como nos
    // caças reais. Virar o manche gira na taxa proporcional; CENTRALIZOU,
    // o servo freia a rotação em fração de segundo (com inércia plausível,
    // sem teleporte) em vez de continuar girando como aeronave analógica.
    // Só em voo (no solo quem manda é o contato — tonneau continua
    // impossível), autoridade cresce com a velocidade e cai com dano.
    if (!contactProbe(st, s, p, inp, env)) {
      const fbw = clamp(V / (1.15 * s.stallSpeed), 0.3, 1) * inp.controlEff * (inp.arcade ? 1.25 : 1);
      const gRate = (s.gLimit * G) / Math.max(V, 45); // taxa de arfagem p/ o G limite
      let pitchDes = inp.pitch * Math.min(s.pitchRate, Math.max(0.5, gRate * 1.5));
      // TRIM MÃOS-FORA = TRAJETÓRIA (gamma), não alfa de 1G. O trim de alfa
      // anterior era a causa do "estol à toa" (relato do Chris, 28/12):
      // buscando o alfa de 1G (teto ~10,8°), em subida o alfa ficava abaixo
      // do alvo e o FBW cabrava sem parar (pitch 20°→50° mãos fora após a
      // rotação com PC, velocidade 84→65 m/s); em aproximação/baixa potência
      // o alfa assentava em 13-21° (mush: arrasto induzido enorme, nariz
      // embicado, afundando 20-35 m/s sem ganhar velocidade) e o compensador
      // automático saturava cabrado. Agora, como no FBW de caça (1G/flight-
      // path hold): mãos fora segura a trajetória compensada pelo piloto
      // (trimPilot; zero = nivelado, excesso de empuxo vira aceleração, não
      // trepada), com PROTEÇÃO DE ALFA/ENERGIA por cima: passou do alfa
      // macio (ou lento demais p/ o alfa), o nariz baixa com autoridade até
      // recuperar velocidade — nivelar/embicar sai do mush/estol rápido.
      // Comando do piloto vence a tendência (blend some com |pitch|≥0,3).
      const trimPilot = clamp(inp.trimPilot ?? 0, -1, 1);
      const gamma = Math.asin(clamp((st.vel.y - env.wind.y) / Math.max(1, V), -1, 1));
      const gammaTgt = trimPilot * 0.16; // ±9,2° de trajetória compensada
      let trimRate = 0;
      if (u > Math.max(8, s.stallSpeed * 0.35)) {
        trimRate = clamp(0.6 * (gammaTgt - gamma), -0.22, 0.22);
        // FÍSICA PELO FORMATO sem empuxo: segurar trajetória nivelada sem
        // motor só sangra velocidade até o mush (caixa de papelão). Como no
        // avião real compensado, mãos-fora segura o ALFA de melhor planeio
        // (CL ótimo = √(cd0/kInd)): o nariz baixa, altitude vira velocidade
        // e a descida assenta estável. Com empuxo, volta o flight-path hold.
        if (p.geometry && inp.thrustN < massKg * G * 0.06) {
          const clOpt = Math.sqrt(Math.max(0.004, p.cd0) / Math.max(0.02, p.kInd));
          const alphaOpt = clamp(a0 + clOpt / aWing + trimPilot * 0.03, 0.03, aStall * 0.45);
          // velocidade de melhor planeio manda: abaixo dela o nariz baixa
          // (troca altitude por velocidade), acima pode aliviar — sem isso
          // segurar a trajetória sangra velocidade até o mush
          const vOpt = Math.sqrt((2 * massKg * G) / (Math.max(0.2, env.rho) * p.wingArea * clOpt));
          // descida íngreme demais já com velocidade de planeio: alivia o
          // nariz p/ a sustentação curvar a trajetória de volta (fugoide)
          const steep = V > vOpt * 0.92 ? 0.9 * Math.max(0, -0.14 - gamma) : 0;
          trimRate = clamp(-1.2 * (alpha - alphaOpt) - 0.006 * (vOpt - V) + steep, -0.4, 0.3);
        }
        // teto macio de alfa mãos-fora (flap permite mais, p/ aproximação)
        const alphaSoft = aStall * (0.3 + 0.18 * inp.flaps) + trimPilot * 0.03;
        if (alpha > alphaSoft) {
          trimRate = Math.min(trimRate, clamp(-2.0 * (alpha - alphaSoft), -0.65, 0));
        }
        // alfa negativo fundo (invertido/tonneau mãos fora): limitador
        // simétrico suave, sem lutar contra o comando do piloto
        if (alpha < -aStall * 0.22) {
          trimRate = Math.max(trimRate, clamp(-2.0 * (alpha + aStall * 0.22), 0, 0.5));
        }
        // lento e com alfa alto = mush: baixa o nariz mesmo abaixo do teto
        const vsNow = stallSpeedAt(s, p, massKg, inp.flaps, env.rho);
        if (V < vsNow * 1.25 && alpha > aStall * 0.3) {
          trimRate = Math.min(trimRate, clamp(-1.2 * (alpha - aStall * 0.3), -0.45, 0));
        }
      }
      // manobrando em rolagem/guinada (glissada, curva), a tendência de
      // trajetória atenua — quem manda é o piloto, sem o trim puxando junto
      const maneuver = Math.max(Math.abs(inp.roll), Math.abs(inp.yaw) * 0.7);
      const trimBlend = (1 - Math.min(1, Math.abs(inp.pitch) / 0.3))
        * (1 - 0.65 * Math.min(1, maneuver / 0.5));
      pitchDes += trimBlend * trimRate;
      // limitador de alfa suave (FBW): a puxada morre ao aproximar do
      // crítico e vira embicada leve além dele — sem isto a rotação na
      // decolagem levava o alfa a 22° e a velocidade estagnava no estol
      if (!inp.arcade && pitchDes > 0 && V < 1.6 * s.stallSpeed) {
        pitchDes *= clamp((aStall * 0.92 - alpha) / (aStall * 0.32), 0, 1);
        if (alpha > aStall) pitchDes = Math.min(pitchDes, -0.15);
      }
      // segurando no limite G: passou do limite, o FBW alivia a puxada
      // taxa comandada também respeita o alfa do G limite (senão o servo
      // enfia o nariz no estol e sangra energia mesmo com o profundor limitado)
      if (!inp.arcade && s.gLimit >= 7.5 && pitchDes > 0) {
        const clNeed = (s.gLimit * 1.12 * massKg * G) / Math.max(1, q * p.wingArea);
        const alphaCap = clamp(a0 + clNeed / aWing, 0.1, aStall * 0.92);
        pitchDes = alpha > alphaCap ? Math.max(-0.5, -(alpha - alphaCap) * 2.2) : pitchDes * clamp((alphaCap + 0.02 - alpha) / 0.03, 0, 1);
      }
      const gNow = liftTotal / (massKg * G);
      if (!inp.arcade && inp.pitch > 0 && gNow > s.gLimit) pitchDes = Math.min(pitchDes, -(gNow - s.gLimit) * 0.18);
      const rollDes = -inp.roll * s.rollRate; // omega.z>0 = asa esquerda p/ baixo
      // GUINADA de combate: leme com autoridade de verdade e derrapada
      // (sideslip) controlada — o FBW segura o beta num teto que cai com
      // a velocidade (muito beta devagar p/ apontar o nariz, pouco em
      // alta velocidade), sem virar analógico ingovernável: centralizou
      // o leme, o servo + cata-vento trazem o beta de volta a zero.
      let yawDes = -inp.yaw * s.yawRate;
      if (!inp.arcade && s.gLimit >= 7.5 && inp.yaw !== 0) {
        const betaCap = clamp(0.34 - V * 0.0005, 0.2, 0.32); // ~19°→11°
        // beta cresce no sinal oposto ao comando de leme
        if (Math.sign(beta) === -Math.sign(inp.yaw) && Math.abs(beta) > betaCap - 0.08) {
          yawDes *= clamp((betaCap - Math.abs(beta)) / 0.08, -0.35, 1);
        }
      }
      const servo = (axis: "x" | "y" | "z", des: number, gain: number, maxAcc: number, eff: number) => {
        const I = p.inertia[axis] * massKg;
        const acc = clamp(gain * (des - st.omega[axis]), -maxAcc, maxAcc) * fbw * eff;
        Tq[axis] += I * acc;
      };
      const elevEff = inp.dmg?.elevEff ?? 1, rudEff = inp.dmg?.rudEff ?? 1;
      const wingEff = Math.min(inp.dmg?.liftL ?? 1, inp.dmg?.liftR ?? 1);
      servo("x", pitchDes, 120, 60, elevEff * elevEff); // autoridade p/ embicar e sair do estol em baixa velocidade
      servo("z", rollDes, 7, 9, wingEff * wingEff);
      // servo de guinada mais firme nos caças (segura a taxa comandada
      // contra o cata-vento da deriva); demais aeronaves como estavam
      if (s.gLimit >= 7.5) servo("y", yawDes, 5, 2.2, rudEff * rudEff);
      else servo("y", yawDes, 3, 1.2, rudEff * rudEff);
    }

    // ---- contato com o solo por pontos
    const gh = s.gearHeight * (0.42 + 0.58 * inp.gearPos);
    const gearDown = inp.gearPos > 0.7;
    interface Contact { r: Vec3; kind: "nose" | "main" | "belly" | "wingtip" | "tail" | "noseTip"; share: number }
    const contacts: Contact[] = [];
    if (gearDown) {
      contacts.push({ r: v3(0, -gh, p.noseGearZ), kind: "nose", share: 0.16 });
      contacts.push({ r: v3(-p.gearTrack / 2, -gh, p.mainGearZ), kind: "main", share: 0.42 });
      contacts.push({ r: v3(p.gearTrack / 2, -gh, p.mainGearZ), kind: "main", share: 0.42 });
    }
    contacts.push({ r: v3(0, -gh * 0.55, -0.34 * s.length), kind: "belly", share: 0.3 });
    contacts.push({ r: v3(0, -gh * 0.4, 0.3 * s.length), kind: "belly", share: 0.3 });
    contacts.push({ r: v3(-s.span / 2, -gh * 0.3, 0.02 * s.length), kind: "wingtip", share: 0.18 });
    contacts.push({ r: v3(s.span / 2, -gh * 0.3, 0.02 * s.length), kind: "wingtip", share: 0.18 });
    contacts.push({ r: v3(0, -gh * 0.28, 0.42 * s.length), kind: "tail", share: 0.2 });
    contacts.push({ r: v3(0, -gh * 0.42, -0.48 * s.length), kind: "noseTip", share: 0.2 });

    // direções planas do corpo (p/ atrito longitudinal/lateral)
    rotQ(st.quat, v3(0, 0, -1), tmp3);
    const flatLen = Math.hypot(tmp3.x, tmp3.z) || 1;
    const fwdFlat = { x: tmp3.x / flatLen, z: tmp3.z / flatLen };
    const rightFlat = { x: -fwdFlat.z, z: fwdFlat.x };

    let normalNow = 0;
    const subVel = { x: st.vel.x, y: st.vel.y, z: st.vel.z };
    for (const c of contacts) {
      rotQ(st.quat, c.r, rW);
      const px = st.pos.x + rW.x, py = st.pos.y + rW.y, pz = st.pos.z + rW.z;
      const gy = env.groundHeight(px, pz);
      const pen = gy - py;
      if (pen <= 0) continue;
      ev.contact = true;
      if (c.kind === "nose" || c.kind === "main") { ev.gearContact = true; maxPen = Math.max(maxPen, pen); }
      if (c.kind === "belly") ev.bellyContact = true;
      if (c.kind === "wingtip") ev.wingtipContact = true;
      if (c.kind === "tail") ev.tailContact = true;
      if (c.kind === "noseTip") ev.noseContact = true;
      if (!wasContact && !impactVel) {
        impactVel = subVel;
        impactKind = c.kind === "nose" || c.kind === "main" ? "gear"
          : c.kind === "noseTip" ? "nose" : c.kind;
        impactSide = c.kind === "wingtip" ? (c.r.x < 0 ? -1 : 1) : 0;
      }

      // velocidade do ponto (mundo)
      cross(st.omega, c.r, tmp);
      rotQ(st.quat, tmp, tmp2);
      const pvx = st.vel.x + tmp2.x, pvy = st.vel.y + tmp2.y, pvz = st.vel.z + tmp2.z;

      const isGear = c.kind === "nose" || c.kind === "main";
      // mola: compressão estática ~0,15 m no trem; estrutura bem mais dura
      const kSpring = (massKg * G * c.share) / (isGear ? 0.15 : 0.04);
      const cDamp = 2 * 1.05 * Math.sqrt(kSpring * massKg * c.share);
      // amortecedor nos dois sentidos: sem ricochete elástico no toque duro
      let nForce = kSpring * pen - cDamp * pvy;
      nForce = Math.max(0, nForce);
      normalNow += nForce;

      // PLANO INCLINADO: a normal segue o gradiente do terreno e o atrito
      // vive no plano tangente — a gravidade ganha a resultante g·sinθ
      // morro abaixo (antes a normal era sempre vertical e a aeronave
      // ficava grudada em rampa/montanha, sem freio ou com freio igual).
      // Em plano (pista/pátio) gradiente ~0 e nada muda.
      const { gx, gz } = terrainGradient(env.groundHeight, px, pz);
      const nLen = Math.hypot(gx, 1, gz) || 1;
      const nx = -gx / nLen, ny = 1 / nLen, nz = -gz / nLen;
      // atrito: longitudinal (rolamento/freio) x lateral (aderência)
      let fx = fwdFlat.x, fz = fwdFlat.z, rx = rightFlat.x, rz = rightFlat.z;
      if (c.kind === "nose" && inp.steer !== 0) {
        // bequilha esterçada: o atrito lateral gira junto e guina a aeronave
        const a = inp.steer * 0.5, ca = Math.cos(a), sa = Math.sin(a);
        const nfx = fx * ca - fz * sa, nfz = fx * sa + fz * ca;
        fx = nfx; fz = nfz; rx = -fz; rz = fx;
      }
      // direções de atrito projetadas no plano tangente
      const tangent = (dx: number, dz: number) => {
        const d = dx * nx + dz * nz;
        const tx = dx - d * nx, ty = -d * ny, tz = dz - d * nz;
        const l = Math.hypot(tx, ty, tz) || 1;
        return { x: tx / l, y: ty / l, z: tz / l };
      };
      const fT = tangent(fx, fz), rT = tangent(rx, rz);
      const vLong = pvx * fT.x + pvy * fT.y + pvz * fT.z;
      const vLat = pvx * rT.x + pvy * rT.y + pvz * rT.z;
      const bf = inp.brake ? 1 : clamp(inp.brakeForce ?? 0, 0, 1);
      const muLong = isGear
        ? (bf > 0 ? (0.028 + 0.59 * bf) * inp.grip : 0.028 + (inp.offroad ? 0.075 : 0) + 0.04 * inp.spoiler)
        : 0.5;
      const muLat = isGear ? 0.75 * inp.grip : 0.55;
      let fLong = -muLong * nForce * Math.tanh(vLong / (bf > 0 ? 0.22 : 0.45));
      if (isGear && bf > 0) {
        // atrito estático do freio: segura parada mesmo com empuxo moderado
        // e em rampa (até tanθ ~0,6; tanh sozinho zera parado e rastejava)
        fLong += -bf * clamp(vLong * nForce * 30, -0.55 * nForce, 0.55 * nForce) / (1 + Math.abs(vLong) / 0.6);
      }
      // bequilha com transição mais macia: guinada progressiva no táxi,
      // sem degrau de atrito que fazia a direção dar saltos
      let fLat = -muLat * nForce * Math.tanh(vLat / (c.kind === "nose" ? 1.1 : 0.45));
      if (isGear) {
        // aderência lateral estática: em encosta de lado o pneu segura
        // (sem isto rastejava de lado a ~0,1-0,4 m/s em qualquer rampa)
        fLat += -clamp(vLat * nForce * 20, -0.55 * nForce, 0.55 * nForce) / (1 + Math.abs(vLat) / 0.8);
      }
      const fWorld = v3(
        nx * nForce + fT.x * fLong + rT.x * fLat,
        ny * nForce + fT.y * fLong + rT.y * fLat,
        nz * nForce + fT.z * fLong + rT.z * fLat,
      );
      F.x += fWorld.x; F.y += fWorld.y; F.z += fWorld.z;
      rotQInv(st.quat, fWorld, fB);
      cross(c.r, fB, tmp2);
      Tq.x += tmp2.x; Tq.y += tmp2.y; Tq.z += tmp2.z;

      if (!isGear) ev.scrapeSpeed = Math.max(ev.scrapeSpeed, Math.hypot(pvx, pvz));
    }
    normalSum = normalNow;

    // ---- integração de corpo rígido
    if (env.extraAccel) {
      F.x += env.extraAccel.x * massKg; F.y += env.extraAccel.y * massKg; F.z += env.extraAccel.z * massKg;
    }
    st.vel.x += (F.x / massKg) * h;
    st.vel.y += (F.y / massKg) * h;
    st.vel.z += (F.z / massKg) * h;
    st.pos.x += st.vel.x * h;
    st.pos.y += st.vel.y * h;
    st.pos.z += st.vel.z * h;

    const Ix = p.inertia.x * massKg, Iy = p.inertia.y * massKg, Iz = p.inertia.z * massKg;
    const w = st.omega;
    // ω̇ = I⁻¹(τ − ω×Iω)
    const gx = w.y * Iz * w.z - w.z * Iy * w.y;
    const gy2 = w.z * Ix * w.x - w.x * Iz * w.z;
    const gz = w.x * Iy * w.y - w.y * Ix * w.x;
    w.x += ((Tq.x - gx) / Ix) * h;
    w.y += ((Tq.y - gy2) / Iy) * h;
    w.z += ((Tq.z - gz) / Iz) * h;
    // teto de sanidade (giros extremos continuam possíveis, sem explodir numericamente)
    const wMax = 6;
    w.x = clamp(w.x, -wMax, wMax); w.y = clamp(w.y, -wMax, wMax); w.z = clamp(w.z, -wMax, wMax);

    // q̇ = ½ q⊗ω
    const q0 = st.quat;
    const dqx = 0.5 * (q0.w * w.x + q0.y * w.z - q0.z * w.y);
    const dqy = 0.5 * (q0.w * w.y + q0.z * w.x - q0.x * w.z);
    const dqz = 0.5 * (q0.w * w.z + q0.x * w.y - q0.y * w.x);
    const dqw = 0.5 * (-q0.x * w.x - q0.y * w.y - q0.z * w.z);
    q0.x += dqx * h; q0.y += dqy * h; q0.z += dqz * h; q0.w += dqw * h;
    const qn = Math.hypot(q0.x, q0.y, q0.z, q0.w) || 1;
    q0.x /= qn; q0.y /= qn; q0.z /= qn; q0.w /= qn;

    // compensador automático lento do estabilizador: mãos fora, busca a
    // incidência que NEUTRALIZA o estabilizador no alfa atual (aTail≈0),
    // aliviando o servo sem criar momento próprio. Antes ele "aprendia"
    // pelo erro de alfa e saturava cabrado (−0,25, "profundor todo
    // puxado") no mush/estol e em alta velocidade, lutando contra o FBW
    // de trajetória e contra a recuperação; agora sem windup possível.
    if (!ev.contact && Math.abs(inp.pitch) < 0.05 && !ev.stalled && V > s.stallSpeed * 0.8) {
      const trimNeutral = clamp(-0.65 * alpha, -0.12, 0.08);
      st.trim += clamp(trimNeutral - st.trim, -0.12 * h, 0.12 * h);
    }
  }

  if (ev.contact) ev.stalled = false; // tocou o solo: sem estol parado/táxi
  ev.normalFrac = clamp(normalSum / (massKg * G), 0, 1.6);
  ev.compression = clamp(maxPen / 0.4, 0, 1);
  ev.gForce = ev.contact ? 1 + ev.compression * 0.8 : clamp(ev.liftN / (massKg * G), -3, 12);
  if (ev.contact && !wasContact) {
    // velocidades do impacto = início do subpasso do primeiro contato,
    // NÃO o fim do passo (o contato já amortizou a queda até lá)
    const iv = impactVel ?? st.vel;
    const fwd = rotQ(st.quat, v3(0, 0, -1), v3());
    const fl = Math.hypot(fwd.x, fwd.z) || 1;
    const lat = Math.abs(iv.x * (-fwd.z / fl) + iv.z * (fwd.x / fl));
    ev.touchdown = {
      vy: Math.min(0, iv.y), lat, gs: Math.hypot(iv.x, iv.z),
      speed: Math.hypot(iv.x, iv.y, iv.z), kind: impactKind, side: impactSide,
    };
  }
  return ev;
}

/** Algum ponto de contato já está no solo? (p/ detectar o toque) */
function contactProbe(st: FlightState, s: FlightSpec, p: FlightParams, inp: FlightInput, env: FlightEnv): boolean {
  const gh = s.gearHeight * (0.42 + 0.58 * inp.gearPos);
  // mesmos pontos do contato (inclui ponta do nariz e cauda: sem eles,
  // queda de nariz/cauda não era detectada como toque)
  const pts: Vec3[] = [
    ...(inp.gearPos > 0.7
      ? [v3(0, -gh, p.noseGearZ), v3(-p.gearTrack / 2, -gh, p.mainGearZ), v3(p.gearTrack / 2, -gh, p.mainGearZ)]
      : []),
    v3(0, -gh * 0.55, -0.34 * s.length), v3(0, -gh * 0.4, 0.3 * s.length),
    v3(-s.span / 2, -gh * 0.3, 0.02 * s.length), v3(s.span / 2, -gh * 0.3, 0.02 * s.length),
    v3(0, -gh * 0.28, 0.42 * s.length), v3(0, -gh * 0.42, -0.48 * s.length),
  ];
  const tmp = v3();
  for (const r of pts) {
    rotQ(st.quat, r, tmp);
    if (st.pos.y + tmp.y <= env.groundHeight(st.pos.x + tmp.x, st.pos.z + tmp.z) + 0.01) return true;
  }
  return false;
}

/**
 * Dano de colisão entre aeronaves pela velocidade relativa (pontos de hp):
 * encostão de táxi machuca pouco e empurra; colisão em voo destrói.
 */
export function collisionDamage(relSpeed: number): number {
  if (relSpeed < 2) return 4;
  return 6 + 1.15 * relSpeed * relSpeed;
}
