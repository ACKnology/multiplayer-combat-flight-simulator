import * as THREE from "three";
import { byId, computeMassKg, type AircraftSpec } from "./aircraft";
import { deriveParams, stepFlight, type FlightParams, type FlightState } from "./flightModel";
import {
  npcPilotCommand, npcLod, separationAdjustment, NPC_GROUND_PHASES,
  type NpcPhase, type NpcTrafficInfo,
} from "./npcPilot";
import { buildAircraft, makeLabel, type AircraftModel } from "./models";
import { groundHeight } from "./terrain";
import type { Layout } from "./world";
import type { DamageRegistry, Damageable } from "./damage";
import type { FX } from "./fx";
import { explosionSize, explosionThreshold, fireIntensity } from "./damageModel";
import { boundingRadius, buildAircraftVolumes, dimsForSpec } from "./collisionVolumes";

type Phase = "hold" | "lineup" | "takeoff" | "climb" | "crosswind" | "downwind" | "base" | "final" | "flare" | "rollout" | "exit" | "taxiback";

interface WP {
  pos: THREE.Vector3;
  speed: number;
  phase: Phase;
  radius: number;
  radio?: [string, string][];
}

export interface TrafficPlane {
  id: string;
  callsign: string;
  spec: AircraftSpec;
  model: AircraftModel;
  label: THREE.Sprite;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  quat: THREE.Quaternion;
  bank: number;
  prevHdg: number;
  wps: WP[];
  wpIndex: number;
  holdTimer: number;
  goAround: boolean;
  state: "ok" | "falling" | "dead";
  respawnAt: number;
  spin: number;
  dmg: Damageable;
  shedStage: number;
  // ---- Frente 6: estado físico (mesmo flightModel do jogador) ----
  /** corpo rígido contínuo; pos/vel/quat acima espelham este estado */
  phys: FlightState;
  params: FlightParams;
  massKg: number;
  eng: number; // spool atual 0..1
  throttleCmd: number; // manete comandada pelo piloto (som/emissão)
  gearPos: number;
  flapsPos: number;
  steerAngle: number;
  alpha: number;
  liftN: number;
  contact: boolean;
  cmdFilt: { pitch: number; roll: number; throttle: number };
  lodAcc: number;
  lodTier: string;
  /** pose do passo anterior p/ interpolar o desenho no LOD médio/longe */
  prevPos: THREE.Vector3;
  prevQuat: THREE.Quaternion;
  /** arremetida: perna de subida virtual a partir de onde arremeteu */
  goAroundFrom: THREE.Vector3 | null;
  scrapeT: number;
}

export interface PlayerCtx { pos: THREE.Vector3; onGround: boolean; onRunway: boolean; vel?: THREE.Vector3 }

/** Ambiente físico que o engine passa ao NPC (mesmo do jogador). */
export interface TrafficEnv {
  /** observador p/ LOD (câmera/jogador) */
  observer: THREE.Vector3;
  /** vento por altitude AGL, escrito em `out` (sem mutar o do jogador) */
  windAt: (agl: number, out: THREE.Vector3) => void;
  /** densidade do ar na altitude do NPC */
  rhoAt: (posY: number) => number;
  /** aderência do piso (chuva/neve), igual à do jogador */
  grip: number;
  /** velocidade induzida da esteira alheia num ponto (null = sem esteira) */
  wakeSample: ((pos: THREE.Vector3, selfId: string) => { x: number; y: number; z: number }) | null;
}

const UP = new THREE.Vector3(0, 1, 0);
const ZAXIS = new THREE.Vector3(0, 0, 1);
const GROUND: Phase[] = ["hold", "lineup", "takeoff", "rollout", "exit", "taxiback"];
const RUNWAY_USE: Phase[] = ["lineup", "takeoff", "flare", "rollout"];

export class TrafficSystem {
  planes: TrafficPlane[] = [];
  private scene: THREE.Scene;
  private L: Layout;
  private registry: DamageRegistry;
  private fx: FX;
  private onRadio: (callsign: string, text: string, kind: "pilot" | "atc") => void;
  private queue: { at: number; callsign: string; text: string; kind: "pilot" | "atc" }[] = [];
  private tpl: Record<string, string>;
  private labels = true;
  /** Frente 6: NPC voa pelo flightModel (ligado) ou cinemático clássico */
  physicsOn = true;

  constructor(
    scene: THREE.Scene, L: Layout, registry: DamageRegistry, fx: FX,
    ctx: { atcName: string; gnd: string; wind: string },
    configs: [string, string][],
    onRadio: (callsign: string, text: string, kind: "pilot" | "atc") => void
  ) {
    this.scene = scene;
    this.L = L;
    this.registry = registry;
    this.fx = fx;
    this.onRadio = onRadio;
    this.tpl = { "{TWR}": `Torre ${ctx.atcName}`, "{RWY}": L.activeIdent, "{GND}": ctx.gnd, "{WIND}": ctx.wind };
    const starts = [0, 6, 4];
    configs.forEach(([id, callsign], idx) => {
      const spec = byId(id);
      const model = buildAircraft(spec);
      const label = makeLabel(callsign, "#86efac", spec.short);
      model.group.add(label);
      scene.add(model.group);
      const wps = this.circuit(spec);
      const start = starts[idx % starts.length];
      const wp = wps[start];
      const pos = wp.pos.clone();
      if (GROUND.includes(wp.phase)) pos.y = groundHeight(pos.x, pos.z) + spec.gearHeight;
      const next = wps[(start + 1) % wps.length].pos;
      const vel = GROUND.includes(wp.phase) ? new THREE.Vector3() : next.clone().sub(pos).setLength(wp.speed);
      const plane: TrafficPlane = {
        id: `ai-${idx}`, callsign, spec, model, label, pos, vel, quat: new THREE.Quaternion(), bank: 0, prevHdg: 0,
        wps, wpIndex: start, holdTimer: 10 + idx * 15, goAround: false, state: "ok", respawnAt: 0, spin: 0,
        dmg: null as unknown as Damageable, shedStage: 0,
        phys: {
          pos: { x: pos.x, y: pos.y, z: pos.z }, vel: { x: vel.x, y: vel.y, z: vel.z },
          quat: { x: 0, y: 0, z: 0, w: 1 }, omega: { x: 0, y: 0, z: 0 }, trim: -0.06,
        },
        params: deriveParams(spec),
        // massa com 85% de combustível, sem consumo no circuito (limitação
        // documentada: o NPC não reabastece nem fica leve com o tempo)
        massKg: computeMassKg(spec, spec.propeller ? 0.5 : 0.85, { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0 }).totalKg,
        eng: 0.18, throttleCmd: 0, gearPos: 1, flapsPos: 0.5, steerAngle: 0,
        alpha: 0, liftN: 0, contact: GROUND.includes(wp.phase),
        cmdFilt: { pitch: 0, roll: 0, throttle: 0 }, lodAcc: 0, lodTier: "perto",
        prevPos: pos.clone(), prevQuat: new THREE.Quaternion(),
        goAroundFrom: null, scrapeT: 0,
      };
      const volumes = buildAircraftVolumes(dimsForSpec(spec));
      plane.dmg = registry.add({
        id: plane.id, name: callsign, kind: "aircraft", team: "friendly", center: pos.clone(), radius: spec.span * 0.42,
        hp: spec.hp * 0.8, points: -500, heat: spec.afterburner ? 0.95 : 0.8, respawnMs: 0,
        // colisão pela geometria: cápsulas por peça + pose viva do NPC
        volumes, poseQuat: plane.quat, boundingRadius: boundingRadius(volumes), massKg: spec.mass,
        onDestroyed: () => this.shotDown(plane),
      });
      if (vel.lengthSq() > 1) this.orient(plane, 1, true);
      this.planes.push(plane);
    });
  }

  setLabels(on: boolean) {
    this.labels = on;
    for (const p of this.planes) p.label.visible = on && p.state === "ok";
  }

  private circuit(spec: AircraftSpec): WP[] {
    const L = this.L;
    const left = L.right.clone().negate();
    const W = (a: number, c: number, h: number) => L.thr.clone().addScaledVector(L.dir, a).addScaledVector(left, c).setY(h);
    const len = L.active.len;
    const ts = L.out.dot(left) > 0 ? 1 : -1;
    const taxi = ts * (L.active.wid / 2 + 110);
    const vR = spec.stallSpeed * 1.35, vC = Math.min(spec.maxSpeed * 0.5, spec.stallSpeed * 2.4), vF = spec.stallSpeed * 1.3;
    const big = spec.id === "b737", small = spec.id === "c172";
    // Frente 6: circuito retangular dimensionado p/ o raio de curva físico
    // na velocidade da categoria (o diagonal antigo, a 130 m/s no 737,
    // pedia raio de ~5 km e não fechava com inércia). O modo cinemático
    // clássico (toggle desligado) voa o mesmo desenho, só sem física.
    const pw = small ? 1300 : big ? 4600 : 3200, ph = small ? 200 : big ? 600 : 450;
    const ext = big ? 4600 : 3400, fin = small ? 2000 : big ? 6500 : 5000;
    const roll = Math.min(len * 0.72, 1700);
    return [
      { pos: W(90, taxi, 0), speed: 0, phase: "hold", radius: 16, radio: [["{CS}", "{TWR}, {CS} no ponto de espera da pista {RWY}, pronto para decolagem."], ["TWR", "{CS}, vento {WIND}, pista {RWY}, autorizado alinhar e decolar."]] },
      { pos: W(130, 0, 0), speed: 8, phase: "lineup", radius: 12 },
      { pos: W(len * 0.62, 0, 0), speed: vR, phase: "takeoff", radius: 70 },
      { pos: W(len + ext * 0.6, 0, ph * 0.6), speed: vC, phase: "climb", radius: 200, radio: [["TWR", "{CS}, após a decolagem curva à esquerda, mantenha o circuito de tráfego."]] },
      { pos: W(len + ext, pw, ph), speed: vC, phase: "crosswind", radius: 230 },
      { pos: W(len * 0.5, pw, ph), speed: vC, phase: "downwind", radius: 250 },
      { pos: W(-fin * 0.5, pw, ph), speed: vC * 0.9, phase: "downwind", radius: 250, radio: [["{CS}", "{TWR}, {CS} na perna do vento, trem baixado e travado, pouso completo."]] },
      { pos: W(-fin, pw, ph * 0.75), speed: vF * 1.2, phase: "base", radius: 230, radio: [["TWR", "{CS}, pista {RWY}, vento {WIND}, autorizado pouso."]] },
      { pos: W(-fin, 0, Math.tan((3 * Math.PI) / 180) * fin + 15), speed: vF, phase: "final", radius: 170 },
      { pos: W(260, 0, 6), speed: vF * 0.95, phase: "flare", radius: 80 },
      { pos: W(roll, 0, 0), speed: 12, phase: "rollout", radius: 55, radio: [["TWR", "{CS}, livre a próxima à direita, chame o Solo {GND}. Bem-vindo."]] },
      { pos: W(roll + 60, taxi, 0), speed: 9, phase: "exit", radius: 26 },
      { pos: W(90, taxi, 0), speed: 10, phase: "taxiback", radius: 18 },
    ];
  }

  private queueRadio(p: TrafficPlane, lines: [string, string][], now: number) {
    lines.forEach(([who, text], i) => {
      let t = text.replace(/\{CS\}/g, p.callsign);
      for (const [k, v] of Object.entries(this.tpl)) t = t.split(k).join(v);
      const isAtc = who === "TWR";
      this.queue.push({ at: now + 500 + i * 3400, callsign: isAtc ? this.tpl["{TWR}"].toUpperCase() : p.callsign, text: t, kind: isAtc ? "atc" : "pilot" });
    });
  }

  private shotDown(p: TrafficPlane) {
    p.state = "falling";
    p.spin = (Math.random() < 0.5 ? -1 : 1) * (0.6 + Math.random());
    p.label.visible = false;
    // NPC despedaça igual ao jogador: explosão proporcional ao
    // combustível da aeronave (spec; NPC voa de tanque cheio) e peças
    // independentes caindo (asa, cabine, trem p/ os lados)
    const fuelKg = p.spec.fuelKg;
    this.fx.explosion(p.pos.clone(), Math.max(12, explosionSize(p.spec.span, fuelKg, Math.max(38, p.vel.length())) * 0.55));
    this.fx.breakBurst(p.pos.clone(), p.spec.span * 1.2, p.vel);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(p.quat);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(p.quat);
    for (const sep of [
      right.clone().multiplyScalar(-8).addScaledVector(up, 3),
      right.clone().multiplyScalar(8).addScaledVector(up, 3),
      up.clone().multiplyScalar(6),
      right.clone().multiplyScalar(-10),
      right.clone().multiplyScalar(10),
    ]) {
      this.fx.dropWreck({
        obj: null, pos: p.pos.clone(), vel: p.vel.clone().multiplyScalar(0.88).add(sep),
        quat: p.quat.clone(), span: p.spec.span * 0.24, quiet: true,
      });
    }
    // destroço em chamas com rastro longo; no solo explode só se
    // velocidade × combustível condizentes (senão fogo/fumaça; água splash)
    this.fx.dropWreck({
      obj: p.model.group, pos: p.pos, vel: p.vel, quat: p.quat, span: p.spec.span,
      impactBlast: (speed) => speed >= explosionThreshold(fuelKg, "nose")
        ? explosionSize(p.spec.span, fuelKg, speed) : 0,
      fire: fireIntensity(fuelKg, 55),
      onImpact: (at, _gy, _water, speed) => {
        if (speed >= explosionThreshold(fuelKg, "nose")) {
          this.registry.explode(at, Math.max(35, explosionSize(p.spec.span, fuelKg, speed) * 0.9), 180, "blast", false, performance.now());
        }
      },
      onDone: () => { p.state = "dead"; p.respawnAt = performance.now() + 75000; },
    });
    this.queueRadio(p, [["TWR", `Atenção todas as estações: ${p.callsign} atingido! Emergência no setor, equipes de resgate acionadas.`]], performance.now());
  }

  private runwayBusy(except: TrafficPlane, player: PlayerCtx): boolean {
    if (player.onRunway) return true;
    const rel = player.pos.clone().sub(this.L.thr);
    const along = rel.dot(this.L.dir);
    const lateral = Math.abs(rel.dot(this.L.right));
    const playerFinal = !player.onGround && along < 0 && along > -5000 && lateral < 400 && player.pos.y < 450;
    if (playerFinal) return true;
    return this.planes.some((o) => {
      if (o === except || o.state !== "ok") return false;
      const ph = o.wps[o.wpIndex].phase;
      if (RUNWAY_USE.includes(ph)) return true;
      return ph === "final" && o.pos.distanceTo(this.L.thr) < 4500;
    });
  }

  private orient(p: TrafficPlane, dt: number, snap = false) {
    const speed = p.vel.length();
    if (speed < 0.5) return;
    const fwd = p.vel.clone().divideScalar(speed);
    // nariz em -Z: lookAt(eye=0, target=fwd) faz -Z apontar para fwd (corrige o voo "de ré")
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(), fwd, UP));
    const hdg = Math.atan2(fwd.x, -fwd.z);
    let dh = hdg - p.prevHdg;
    if (dh > Math.PI) dh -= Math.PI * 2;
    if (dh < -Math.PI) dh += Math.PI * 2;
    p.prevHdg = hdg;
    const onGround = GROUND.includes(p.wps[p.wpIndex].phase) && p.state === "ok";
    const target = onGround ? 0 : THREE.MathUtils.clamp(Math.atan((speed * (dh / Math.max(dt, 1e-3))) / 9.81), -0.62, 0.62);
    p.bank = snap ? target : THREE.MathUtils.lerp(p.bank, target, 1 - Math.exp(-2.5 * dt));
    if (p.state === "falling") p.bank += p.spin * dt * 2;
    q.multiply(new THREE.Quaternion().setFromAxisAngle(ZAXIS, -p.bank));
    if (snap) p.quat.copy(q);
    else p.quat.slerp(q, 1 - Math.exp(-4 * dt));
  }

  private advance(p: TrafficPlane, now: number) {
    p.wpIndex = (p.wpIndex + 1) % p.wps.length;
    const wp = p.wps[p.wpIndex];
    if (wp.phase === "hold") p.holdTimer = 20 + Math.random() * 25;
    if (wp.phase === "climb") { p.goAround = false; p.goAroundFrom = null; }
    if (wp.radio) this.queueRadio(p, wp.radio, now);
  }

  /** Liga/desliga a física do NPC (Frente 6, A/B nas Opções). Ligar no meio
   *  do voo sincroniza o corpo rígido da pose cinemática atual — sem
   *  teleporte; desligar, o cinemático continua de onde o físico parou. */
  setPhysics(on: boolean) {
    if (this.physicsOn === on) return;
    this.physicsOn = on;
    if (on) for (const p of this.planes) if (p.state === "ok") this.syncPhysics(p);
  }

  private syncPhysics(p: TrafficPlane) {
    p.phys.pos = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
    p.phys.vel = { x: p.vel.x, y: p.vel.y, z: p.vel.z };
    p.phys.quat = { x: p.quat.x, y: p.quat.y, z: p.quat.z, w: p.quat.w };
    p.phys.omega = { x: 0, y: 0, z: 0 };
    p.phys.trim = -0.06;
    p.prevPos.copy(p.pos);
    p.prevQuat.copy(p.quat);
    p.lodAcc = 0;
    const phase = p.wps[p.wpIndex].phase;
    p.eng = phase === "takeoff" || phase === "climb" ? 0.9 : phase === "final" || phase === "flare" ? 0.35 : 0.18;
    p.gearPos = 1;
    p.flapsPos = phase === "final" || phase === "flare" ? 1 : 0.5;
    p.cmdFilt = { pitch: 0, roll: 0, throttle: p.eng };
    p.contact = GROUND.includes(phase);
  }

  /** Resumo LOD p/ Opções: quantos NPC em cada cadência agora. */
  lodLabel(): string {
    const n = { perto: 0, medio: 0, longe: 0 } as Record<string, number>;
    for (const p of this.planes) if (p.state === "ok") n[p.lodTier] = (n[p.lodTier] ?? 0) + 1;
    return `${n.perto} perto · ${n.medio} médio · ${n.longe} longe`;
  }

  private startGoAround(p: TrafficPlane, now: number, lines: [string, string][]) {
    p.goAround = true;
    p.goAroundFrom = p.pos.clone();
    this.queueRadio(p, lines, now);
    p.wpIndex = p.wps.findIndex((w) => w.phase === "climb");
  }

  /** Desenho + dano visual, comum ao cinemático e ao físico. */
  private visual(p: TrafficPlane, dt: number, now: number, dispPos: THREE.Vector3, dispQuat: THREE.Quaternion, onGroundPhase: boolean) {
    p.model.group.position.copy(dispPos);
    p.model.group.quaternion.copy(dispQuat);
    const gy = groundHeight(p.pos.x, p.pos.z) + p.spec.gearHeight;
    p.model.gear.visible = this.physicsOn
      ? p.spec.fixedGear || p.gearPos > 0.05
      : p.spec.fixedGear || p.pos.y - gy < 200 || onGroundPhase;
    const speed = p.vel.length();
    if (p.model.prop) p.model.prop.rotation.z += dt * (this.physicsOn ? 8 + p.eng * 55 : 15 + speed * 0.6);
    if (p.model.propDisc) (p.model.propDisc.material as THREE.MeshBasicMaterial).opacity = speed > 5 ? 0.14 : 0;
    for (const st of p.model.strobes) st.visible = !onGroundPhase && now % 1200 < 70;
    for (const b of p.model.beacons) b.visible = now % 1000 < 120;
    p.dmg.center.copy(p.pos);
    p.dmg.vel = p.vel;
    p.dmg.onHit = () => {
      if (p.dmg.hp < p.dmg.maxHp * 0.5) this.fx.puff(p.pos, [0.15, 0.14, 0.13], 0.7, 3, 10, 2.5);
      const stage = p.dmg.hp < p.dmg.maxHp * 0.3 ? 2 : p.dmg.hp < p.dmg.maxHp * 0.6 ? 1 : 0;
      if (stage > p.shedStage && p.dmg.hp > 0 && p.state === "ok") {
        p.shedStage = stage;
        this.fx.breakBurst(p.pos.clone(), p.spec.span, p.vel);
        this.fx.dropWreck({
          obj: null, pos: p.pos.clone(), vel: p.vel.clone().multiplyScalar(0.9),
          quat: p.quat.clone(), span: p.spec.span * 0.24, quiet: true,
        });
      }
    };
  }

  /**
   * Frente 6: um NPC pelo MESMO flightModel do jogador, pilotado pelo
   * piloto automático puro (npcPilot.ts). Inércia, vento, esteira, trem,
   * dano e som emergem das mesmas contas — nada aqui impõe velocidade.
   * LOD por distância ao observador muda só a cadência (perto: todo quadro
   * a 240 Hz; médio: 20 Hz/120 Hz; longe: 8 Hz/60 Hz, solo ≥120 Hz) e o
   * desenho interpola entre passos reais, sem teleporte ao aproximar.
   */
  private updatePhysical(p: TrafficPlane, dt: number, now: number, player: PlayerCtx, env: TrafficEnv) {
    const wp = p.wps[p.wpIndex];
    const phase = wp.phase as NpcPhase;
    const groundPhase = NPC_GROUND_PHASES.includes(phase);
    const gy = groundHeight(p.pos.x, p.pos.z);
    const agl = p.pos.y - gy;
    const gs = Math.hypot(p.vel.x, p.vel.z);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(p.quat);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(p.quat);
    const heading = Math.atan2(fwd.x, -fwd.z);
    const relThr = p.pos.clone().sub(this.L.thr);
    const along = relThr.dot(this.L.dir);
    const lateral = relThr.dot(this.L.right);
    const distWp = Math.hypot(wp.pos.x - p.pos.x, wp.pos.z - p.pos.z);
    const prevWp = p.wps[(p.wpIndex + p.wps.length - 1) % p.wps.length];
    const prevPos = phase === "climb" && p.goAroundFrom ? p.goAroundFrom : prevWp.pos;
    const abeam = (wp.pos.x - p.pos.x) * (wp.pos.x - prevPos.x) + (wp.pos.z - p.pos.z) * (wp.pos.z - prevPos.z) < 0;

    // ---- torre/separação: arremetida (pista ocupada, tráfego, instável)
    const others: NpcTrafficInfo[] = this.planes
      .filter((o) => o !== p && o.state === "ok")
      .map((o) => ({
        pos: { x: o.pos.x, y: o.pos.y, z: o.pos.z },
        vel: { x: o.vel.x, y: o.vel.y, z: o.vel.z },
        phase: o.wps[o.wpIndex].phase as NpcPhase,
        onGround: o.contact,
      }));
    const sep = separationAdjustment(
      { pos: { x: p.pos.x, y: p.pos.y, z: p.pos.z }, vel: { x: p.vel.x, y: p.vel.y, z: p.vel.z }, phase, onGround: p.contact, heading },
      others,
      { pos: { x: player.pos.x, y: player.pos.y, z: player.pos.z }, vel: player.vel ? { x: player.vel.x, y: player.vel.y, z: player.vel.z } : { x: 0, y: 0, z: 0 }, onGround: player.onGround },
    );
    if (phase === "final" && !p.goAround) {
      if (p.pos.distanceTo(this.L.thr) < 2400 && this.runwayBusy(p, player)) {
        this.startGoAround(p, now, [["TWR", "{CS}, ARREMETA! Pista ocupada. Suba e mantenha o circuito."], ["{CS}", "Arremetendo, {CS}."]]);
        this.visual(p, dt, now, p.pos, p.quat, groundPhase);
        return;
      }
      if (sep.goAround) {
        this.startGoAround(p, now, [["TWR", "{CS}, ARREMETA! Tráfego à frente na final."], ["{CS}", "Arremetendo, {CS}."]]);
        this.visual(p, dt, now, p.pos, p.quat, groundPhase);
        return;
      }
      const runwayHdg = Math.atan2(this.L.dir.x, -this.L.dir.z);
      let hErr = heading - runwayHdg;
      while (hErr > Math.PI) hErr -= Math.PI * 2;
      while (hErr < -Math.PI) hErr += Math.PI * 2;
      if (along > -2500 && (Math.abs(lateral) > 320 || Math.abs(hErr) > 0.7)) {
        this.startGoAround(p, now, [["{CS}", "{TWR}, {CS} arremetendo, aproximação instável."], ["TWR", "{CS}, suba e mantenha o circuito."]]);
        this.visual(p, dt, now, p.pos, p.quat, groundPhase);
        return;
      }
    }

    // ---- avanço de perna (mesma regra validada no teste puro)
    let advance = false;
    if (phase === "hold") {
      p.holdTimer -= dt;
      if (p.holdTimer <= 0) {
        if (this.runwayBusy(p, player) || sep.holdShort) p.holdTimer = 4;
        else advance = true;
      }
    } else if (phase === "lineup") {
      const runwayHdg = Math.atan2(this.L.dir.x, -this.L.dir.z);
      let hErr = Math.abs(heading - runwayHdg);
      if (hErr > Math.PI) hErr = Math.PI * 2 - hErr;
      advance = Math.abs(lateral) < 18 && hErr < 0.55 && along > 50;
    } else if (phase === "takeoff") advance = agl > p.spec.gearHeight + 6 || (abeam && distWp < 500);
    else if (phase === "flare") advance = p.contact && gs > 10;
    else if (phase === "rollout") advance = gs < 15 && (distWp < wp.radius * 1.8 || abeam);
    else if (phase === "final") advance = along > -900 && agl < 140;
    else if (phase === "base") {
      const turnR = (gs * gs) / (9.81 * Math.tan(0.44));
      advance = Math.abs(lateral) < turnR * 1.15 || abeam;
    } else if (phase === "climb" || phase === "crosswind" || phase === "downwind") {
      advance = distWp < wp.radius || abeam;
    } else advance = distWp < wp.radius * 1.15;
    if (advance) {
      this.advance(p, now);
      this.visual(p, dt, now, p.pos, p.quat, groundPhase);
      return;
    }

    // ---- LOD: cadência do piloto/física por distância ao observador
    const lod = npcLod(p.pos.distanceTo(env.observer), p.contact || groundPhase);
    p.lodTier = lod.tier;
    p.lodAcc += dt;
    if (lod.periodS > 0 && p.lodAcc < lod.periodS) {
      const a = Math.min(1, p.lodAcc / lod.periodS);
      const dispPos = p.prevPos.clone().lerp(p.pos, a);
      const dispQuat = p.prevQuat.clone().slerp(p.quat, a);
      this.visual(p, dt, now, dispPos, dispQuat, groundPhase);
      return;
    }
    const stepDt = lod.periodS === 0 ? dt : Math.min(p.lodAcc, 0.25);
    p.lodAcc = 0;
    p.prevPos.copy(p.pos);
    p.prevQuat.copy(p.quat);

    // ---- piloto automático: estado físico + perna → comandos
    const nextWp = p.wps[(p.wpIndex + 1) % p.wps.length];
    const wpTarget = wp.pos.clone();
    if (groundPhase) wpTarget.y = groundHeight(wpTarget.x, wpTarget.z) + p.spec.gearHeight;
    else if (!["final", "flare", "climb"].includes(phase)) wpTarget.y = Math.max(wpTarget.y, groundHeight(wpTarget.x, wpTarget.z) + 150);
    const aheadPos = p.pos.clone().addScaledVector(fwd, 800);
    const cmd = npcPilotCommand(
      {
        pos: { x: p.pos.x, y: p.pos.y, z: p.pos.z },
        vel: { x: p.vel.x, y: p.vel.y, z: p.vel.z },
        heading,
        bank: Math.atan2(-right.y, Math.hypot(right.x, right.z)),
        pitchAtt: Math.asin(Math.max(-1, Math.min(1, fwd.y))),
        omega: { x: p.phys.omega.x, y: p.phys.omega.y, z: p.phys.omega.z },
        agl, contact: p.contact, alpha: p.alpha,
      },
      p.spec, p.massKg, env.rhoAt(p.pos.y),
      {
        phase,
        wp: { x: wpTarget.x, y: wpTarget.y, z: wpTarget.z },
        wpSpeed: wp.speed,
        nextWp: { x: nextWp.pos.x, y: nextWp.pos.y, z: nextWp.pos.z },
        nextPhase: nextWp.phase as NpcPhase,
        prevWp: { x: prevPos.x, y: prevPos.y, z: prevPos.z },
        runwayThr: { x: this.L.thr.x, y: this.L.thr.y, z: this.L.thr.z },
        runwayDir: { x: this.L.dir.x, y: 0, z: this.L.dir.z },
        groundY: gy,
        groundAheadY: groundHeight(aheadPos.x, aheadPos.z),
        speedOffset: sep.speedOffset, altOffset: sep.altOffset,
        headingOffset: sep.headingOffset, holdShort: sep.holdShort,
      },
    );

    // atuadores com taxa limitada (piloto/servo não teleporta comando)
    const pitchLim = p.spec.propeller ? 0.35 : 0.8;
    p.cmdFilt.pitch += Math.max(-pitchLim * stepDt, Math.min(pitchLim * stepDt, cmd.pitch - p.cmdFilt.pitch));
    p.cmdFilt.roll += Math.max(-1.2 * stepDt, Math.min(1.2 * stepDt, cmd.roll - p.cmdFilt.roll));
    p.cmdFilt.throttle += Math.max(-0.6 * stepDt, Math.min(1.5 * stepDt, cmd.throttle - p.cmdFilt.throttle));
    p.throttleCmd = p.cmdFilt.throttle;

    // spool + transições iguais às do jogador
    const spool = p.spec.propeller ? 2.4 : p.spec.id === "b737" ? (p.cmdFilt.throttle > p.eng ? 0.35 : 0.65) : p.cmdFilt.throttle > p.eng ? 0.85 : 1.4;
    p.eng += Math.sign(p.cmdFilt.throttle - p.eng) * Math.min(Math.abs(p.cmdFilt.throttle - p.eng), spool * stepDt);
    p.gearPos += Math.sign((cmd.gearDown ? 1 : 0) - p.gearPos) * Math.min(Math.abs((cmd.gearDown ? 1 : 0) - p.gearPos), stepDt / 3.2);
    if (p.spec.fixedGear) p.gearPos = 1;
    p.flapsPos += Math.sign(cmd.flaps - p.flapsPos) * Math.min(Math.abs(cmd.flaps - p.flapsPos), stepDt / 2.4);
    const steerAuth = Math.max(0.16, Math.min(1, 1.7 / (1 + gs / 7)));
    const steerTgt = gs > 0.35 ? cmd.steer * steerAuth : cmd.steer;
    p.steerAngle += Math.max(-2.4 * stepDt, Math.min(2.4 * stepDt, steerTgt - p.steerAngle));

    // ambiente igual ao do jogador: vento por altitude, densidade, grip,
    // esteira amostrada nos pontos aerodinâmicos (perto/médio)
    const wind = new THREE.Vector3();
    env.windAt(Math.max(0, agl), wind);
    const airspeed = Math.hypot(p.vel.x - wind.x, p.vel.y, p.vel.z - wind.z);
    const hpFrac = Math.max(0, Math.min(1, p.dmg.hp / Math.max(1, p.dmg.maxHp)));
    let thrustN = p.spec.thrust * (0.02 + (0.98 * Math.min(p.eng, 0.9)) / 0.9);
    if (p.spec.propeller) thrustN *= Math.max(0.22, 1 - airspeed / (1.35 * p.spec.maxSpeed));
    thrustN *= hpFrac < 0.5 ? 0.55 + hpFrac * 0.9 : 1; // motor danificado empurra menos
    let inducedVel: { wingL: { x: number; y: number; z: number }; wingR: { x: number; y: number; z: number }; tail: { x: number; y: number; z: number }; fin: { x: number; y: number; z: number } } | undefined;
    if (lod.sampleWake && env.wakeSample && !p.contact) {
      const off = p.spec.span * 0.3;
      const tailPos = p.pos.clone().addScaledVector(fwd, -p.spec.length * 0.42);
      inducedVel = {
        wingL: env.wakeSample(p.pos.clone().addScaledVector(right, -off), p.id),
        wingR: env.wakeSample(p.pos.clone().addScaledVector(right, off), p.id),
        tail: env.wakeSample(tailPos, p.id),
        fin: env.wakeSample(tailPos.clone().add(new THREE.Vector3(0, p.spec.span * 0.12, 0)), p.id),
      };
    }
    const ev = stepFlight(p.phys, p.spec, p.params, p.massKg, {
      pitch: p.cmdFilt.pitch, roll: p.cmdFilt.roll, yaw: cmd.yaw, thrustN,
      flaps: p.flapsPos, spoiler: cmd.spoiler, gearPos: p.gearPos,
      allAttitudeContact: true,
      brake: false, brakeForce: cmd.brakeForce, steer: p.steerAngle, grip: env.grip,
      offroad: false,
      controlEff: hpFrac < 0.5 ? 0.6 + hpFrac * 0.8 : 1,
      arcade: false,
      dmg: {
        liftL: 1 - 0.06 * p.shedStage, liftR: 1,
        elevEff: 1 - 0.15 * p.shedStage, rudEff: 1 - 0.15 * p.shedStage,
        flapL: 1, flapR: 1,
      },
    }, {
      rho: env.rhoAt(p.pos.y),
      wind: { x: wind.x, y: wind.y, z: wind.z },
      groundHeight: (x, z) => groundHeight(x, z),
      inducedVel,
      gearDrag: p.spec.fixedGear ? 0 : 0.02 * p.gearPos,
      flapDrag: p.flapsPos * 0.018,
      damageDrag: (hpFrac < 0.5 ? 0.012 : 0) + p.shedStage * 0.006,
      substepHz: lod.substepHz,
    }, stepDt);

    p.pos.set(p.phys.pos.x, p.phys.pos.y, p.phys.pos.z);
    p.vel.set(p.phys.vel.x, p.phys.vel.y, p.phys.vel.z);
    p.quat.set(p.phys.quat.x, p.phys.quat.y, p.phys.quat.z, p.phys.quat.w);
    p.bank = Math.atan2(-right.y, Math.hypot(right.x, right.z));
    p.alpha = ev.alpha;
    p.liftN = ev.liftN;
    p.contact = ev.contact;

    // toque duro / raspagem: dano físico igual ao jogador
    if (ev.touchdown && ev.touchdown.vy < -6) {
      p.dmg.hp -= (-ev.touchdown.vy - 6) * p.dmg.maxHp * 0.04;
      this.fx.puff(p.pos, [0.2, 0.18, 0.16], 0.8, 4, 12, 3);
      if (ev.touchdown.vy < -13 || (ev.touchdown.kind === "top" && ev.touchdown.speed > 25)) {
        p.dmg.hp = 0;
        p.dmg.alive = false;
        this.shotDown(p);
        return;
      }
      this.queueRadio(p, [["{CS}", "{TWR}, {CS} no solo, toque firme. Solicito inspeção no pátio."]], now);
    }
    if (ev.scrapeSpeed > 8) {
      p.scrapeT += stepDt;
      p.dmg.hp -= stepDt * p.dmg.maxHp * 0.02;
      if (p.scrapeT > 0.4) { p.scrapeT = 0; this.fx.puff(p.pos, [0.25, 0.2, 0.15], 0.6, 3, 8, 2); }
      if (p.dmg.hp <= 0) { p.dmg.alive = false; this.shotDown(p); return; }
    }

    this.visual(p, dt, now, p.pos, p.quat, groundPhase);
  }

  update(dt: number, now: number, player: PlayerCtx, env?: TrafficEnv) {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (now >= this.queue[i].at) {
        const r = this.queue.splice(i, 1)[0];
        this.onRadio(r.callsign, r.text, r.kind);
      }
    }

    for (const p of this.planes) {
      if (p.state === "dead") {
        if (now >= p.respawnAt) {
          p.state = "ok";
          p.wpIndex = 0;
          p.holdTimer = 15;
          const wp = p.wps[0];
          p.pos.copy(wp.pos).setY(groundHeight(wp.pos.x, wp.pos.z) + p.spec.gearHeight);
          p.vel.set(0, 0, 0);
          p.model.group.visible = true;
          p.label.visible = this.labels;
          p.dmg.alive = true;
          p.dmg.hp = p.dmg.maxHp;
          p.shedStage = 0;
          p.bank = 0;
          p.goAround = false;
          p.goAroundFrom = null;
          this.syncPhysics(p);
        }
        continue;
      }
      if (p.state === "falling") continue; // queda/rastro/impacto a cargo do FX (dropWreck)
      if (this.physicsOn && env) { this.updatePhysical(p, dt, now, player, env); continue; }

      const wp = p.wps[p.wpIndex];
      const onGroundPhase = GROUND.includes(wp.phase);
      const target = wp.pos.clone();
      if (onGroundPhase) target.y = groundHeight(target.x, target.z) + p.spec.gearHeight;
      else if (!["final", "flare", "climb"].includes(wp.phase)) target.y = Math.max(target.y, groundHeight(target.x, target.z) + 150);

      // torre gerencia a separação
      if (wp.phase === "final" && !p.goAround && p.pos.distanceTo(this.L.thr) < 2400 && this.runwayBusy(p, player)) {
        p.goAround = true;
        this.queueRadio(p, [["TWR", "{CS}, ARREMETA! Pista ocupada. Suba e mantenha o circuito."], ["{CS}", "Arremetendo, {CS}."]], now);
        p.wpIndex = p.wps.findIndex((w) => w.phase === "climb");
        continue;
      }

      if (wp.phase === "hold") {
        p.holdTimer -= dt;
        p.vel.multiplyScalar(Math.max(0, 1 - 3 * dt));
        if (p.holdTimer <= 0) {
          if (this.runwayBusy(p, player)) p.holdTimer = 4;
          else this.advance(p, now);
        }
      } else {
        const to = target.clone().sub(p.pos);
        const dist = to.length();
        if (dist < wp.radius) {
          this.advance(p, now);
        } else {
          const desired = to.divideScalar(dist).multiplyScalar(wp.speed);
          const accel = wp.phase === "takeoff" ? 7 : wp.phase === "rollout" ? 5 : onGroundPhase ? 3 : 12;
          const dv = desired.sub(p.vel);
          const dvl = dv.length();
          if (dvl > accel * dt) dv.multiplyScalar((accel * dt) / dvl);
          p.vel.add(dv);
        }
      }
      p.pos.addScaledVector(p.vel, dt);
      const gy = groundHeight(p.pos.x, p.pos.z) + p.spec.gearHeight;
      if (p.pos.y < gy) {
        p.pos.y = gy;
        if (p.vel.y < 0) p.vel.y = 0;
      }
      if (onGroundPhase && wp.phase !== "takeoff") p.pos.y = gy;
      this.orient(p, dt);
      this.visual(p, dt, now, p.pos, p.quat, onGroundPhase);
    }
  }

  dispose() {
    for (const p of this.planes) this.scene.remove(p.model.group);
  }
}