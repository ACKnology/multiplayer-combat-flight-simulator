import * as THREE from "three";
import { byId, type AircraftSpec } from "./aircraft";
import { buildAircraft, makeLabel, type AircraftModel } from "./models";
import type { GeoFrame } from "./geo";
import { groundHeight } from "./terrain";
import type { Layout } from "./world";
import { resolveAdsbIdentity, type ResolvedIdentity } from "@/lib/aircraft/identity";
import type { DamageRegistry, Damageable } from "./damage";
import type { FX } from "./fx";
import type { AdsbAircraft } from "@/app/api/adsb/route";

export interface LiveFlightInfo {
  hex: string; cs: string; type: string; reg: string; desc: string; squawk: string;
  altFt: number; gsKt: number; vsFpm: number; distKm: number;
  onGround: boolean; emergency: boolean;
  lat: number; lon: number; trackDeg: number;
  /** identidade resolvida pelo Aircraft Registry (geometria/livery/confiança) */
  identity?: ResolvedIdentity | null;
}

export interface LiveFollowState {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  vel: THREE.Vector3;
  span: number;
  isJet: boolean;
  info: LiveFlightInfo;
}

export type LiveStatusKind = "loading" | "live" | "offline";

export interface LiveInfo {
  on: boolean;
  status: LiveStatusKind;
  source: string;
  ageSec: number;
  count: number; // renderizados
  total: number; // recebidos no raio
  flights: LiveFlightInfo[];
}

interface LiveModel {
  group: THREE.Group;
  gear: THREE.Object3D;
  prop: THREE.Object3D | null;
  strobes: THREE.Object3D[];
  beacons: THREE.Object3D[];
  rotor?: THREE.Object3D;
  tailRotor?: THREE.Object3D;
  span: number;
  gearH: number;
}

interface Entry {
  hex: string;
  model: LiveModel;
  identity?: ResolvedIdentity;
  poolKey: string;
  label: THREE.Sprite;
  dmg: Damageable;
  data: AdsbAircraft;
  pos: THREE.Vector3; // posição renderizada
  target: THREE.Vector3; // última posição reportada (avança por dead-reckoning)
  vel: THREE.Vector3;
  velT: THREE.Vector3; // velocidade-alvo (transição suave)
  vsMs: number;
  vsT: number;
  trackRad: number;
  trackT: number;
  bank: number;
  pitch: number;
  lastFix: number;
  prevTrack: number;
  prevFixT: number;
  trailT: number;
  /** live = feed real; synthetic = feed sumiu em aproximação, continua e pousa;
      rollout/taxi/parked = sequência sintética no solo até estacionar e sumir */
  phase: "live" | "synthetic" | "rollout" | "taxi" | "parked";
  phaseT: number; // início da fase atual (ms)
  taxiDist: number; // metros taxiados na fase taxi
  /** sequência sintética no solo: velocidade e nível são estado próprio,
      integrados diretamente (sem o lerp de suavização do feed) */
  gndSpd: number; // m/s no solo (rollout/taxi/parked)
  gndY: number; // nível plano do aeroporto capturado no toque
  gndDirX: number; // sentido de pouso (unitário, XZ)
  gndDirZ: number;
  taxiPts: THREE.Vector3[]; // [saída da pista, taxiway, aproximação, vaga no pátio]
  taxiIdx: number; // waypoint atual do taxi
}

const MAX_MODELS = 36;
const RENDER_DIST = 48000;
const LABEL_DIST = 30000;
const POLL_MS = 3000;
const FT = 3.28084;
const clamp = THREE.MathUtils.clamp;

const HELI_TYPES = /^(H60|UH60|SH60|MH60|H500|H269|R22|R44|R66|B06|B407|B429|B412|B430|AS50|AS55|AS65|AS32|EC20|EC25|EC30|EC35|EC45|EC55|A109|A119|A139|A169|A189|S76|S92|S61|S64|MD52|MD60|EXPL|GAZL|PUMA|LYNX|MERL|NH90|CH47|H47|MI8|MI17|MI24|KA52)/;
const FIGHTER_TYPES = /^(F15|F16|F18|F22|F35|FA18|EUFI|TYPH|TOR|GRIP|JAS39|MIR2|M200|RFAL|J10|J11|J20|KFIR|F5|F4|HAR|AV8)/;
const RUSSIAN_TYPES = /^(SU27|SU30|SU33|SU34|SU35|SU57|MIG2|MIG3|TU95|TU160|TU22)/;

/** escolhe o modelo 3D mais próximo do tipo real reportado pelo transponder */
/**
 * Resolve o registro ADS-B em uma entrada do Aircraft Registry central.
 * O tipo ICAO é a referência principal para a geometria; o callsign apenas
 * ajuda a identificar o operador/livery (nunca a geometria).
 */
function specFor(a: AdsbAircraft): { key: string; spec: AircraftSpec; scale: number; identity: ResolvedIdentity } {
  const identity = resolveAdsbIdentity({
    hex: a.hex,
    type: a.type,
    registration: a.reg,
    callsign: a.flight,
    category: a.category,
    groundSpeedKts: a.gsKt,
  });
  return { key: `${identity.proceduralSpec}:${identity.scale}`, spec: byId(identity.proceduralSpec), scale: identity.scale, identity };
}

function buildHeli(): LiveModel {
  const g = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: 0xb8412e, roughness: 0.35, metalness: 0.3 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1c2126, roughness: 0.5, metalness: 0.5 });
  const fus = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 14), body);
  fus.scale.set(1.25, 1.35, 2.9);
  fus.position.y = 1.6;
  const glass = new THREE.Mesh(
    new THREE.SphereGeometry(1, 14, 10),
    new THREE.MeshPhysicalMaterial({ color: 0x27455e, roughness: 0.05, metalness: 0.85, transparent: true, opacity: 0.85 })
  );
  glass.scale.set(1.05, 1.0, 1.4);
  glass.position.set(0, 1.75, -1.9);
  const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.34, 5.4, 10).rotateX(Math.PI / 2), body);
  boom.position.set(0, 1.9, 4.4);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.5, 0.7), body);
  fin.position.set(0, 2.6, 6.9);
  const stab = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.07, 0.55), body);
  stab.position.set(0, 1.95, 5.9);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.7, 8), dark);
  mast.position.set(0, 3.1, 0);
  const rotor = new THREE.Group();
  for (let i = 0; i < 2; i++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.05, 0.34), dark);
    blade.rotation.y = (i * Math.PI) / 2;
    rotor.add(blade);
  }
  rotor.position.set(0, 3.45, 0);
  const tailRotor = new THREE.Group();
  for (let i = 0; i < 2; i++) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.7, 0.16), dark);
    b.rotation.x = (i * Math.PI) / 2;
    tailRotor.add(b);
  }
  tailRotor.position.set(0.28, 2.7, 6.9);
  const skids = new THREE.Group();
  for (const s of [-0.95, 0.95]) {
    const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3.6, 8).rotateX(Math.PI / 2), dark);
    skid.position.set(s, 0.12, -0.3);
    const strutA = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.1, 6), dark);
    strutA.position.set(s * 0.8, 0.7, -1.1);
    strutA.rotation.z = s * 0.35;
    const strutB = strutA.clone();
    strutB.position.z = 0.7;
    skids.add(skid, strutA, strutB);
  }
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.4, 0.3) }));
  beacon.position.set(0, 3.0, 6.9);
  const navL = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.5, 0.5) }));
  navL.position.set(-1.3, 1.5, -0.5);
  const navR = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 6, 1) }));
  navR.position.set(1.3, 1.5, -0.5);
  g.add(fus, glass, boom, fin, stab, mast, rotor, tailRotor, skids, beacon, navL, navR);
  g.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  return { group: g, gear: skids, prop: null, strobes: [], beacons: [beacon], rotor, tailRotor, span: 11.5, gearH: 0.15 };
}

const emergencyOf = (a: AdsbAircraft) => a.squawk === "7500" || a.squawk === "7600" || a.squawk === "7700";

/**
 * Tráfego aéreo REAL via ADS-B (adsb.fi / OpenSky), no estilo FlightRadar24:
 * posições, altitudes, velocidades e rumos verdadeiros, atualizados a cada 6 s
 * com dead-reckoning entre transmissões. Tecla U liga/desliga.
 */
export class LiveTraffic {
  enabled = true;
  private entries = new Map<string, Entry>();
  private pool = new Map<string, LiveModel[]>();
  private downed = new Set<string>();
  private timer = 0;
  private status: LiveStatusKind = "loading";
  private source = "";
  private lastOk = 0;
  private total = 0;
  private fetching = false;
  private announced = false;
  private playerPos = new THREE.Vector3();
  private followHex: string | null = null;
  private disposed = false;

  constructor(
    private scene: THREE.Scene,
    private frame: GeoFrame,
    private registry: DamageRegistry,
    private fx: FX,
    private elevM: number,
    private lat: number,
    private lon: number,
    private onEvent: (text: string) => void,
    private layout?: Layout
  ) {
    void this.poll();
    this.timer = window.setInterval(() => void this.poll(), POLL_MS);
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    for (const e of this.entries.values()) {
      e.model.group.visible = this.enabled;
      e.label.visible = false;
    }
    if (this.enabled) void this.poll();
    return this.enabled;
  }

  private async poll() {
    if (this.fetching || this.disposed || !this.enabled) return;
    this.fetching = true;
    try {
      const r = await fetch(`/api/adsb?lat=${this.lat.toFixed(4)}&lon=${this.lon.toFixed(4)}&dist=30`);
      const j = await r.json();
      if (this.disposed) return;
      if (j.source === "offline") {
        if (this.status !== "offline") this.onEvent("📡 ADS-B indisponível no momento — o tráfego IA do aeroporto continua ativo. Nova tentativa em instantes.");
        this.status = "offline";
      } else {
        this.status = "live";
        this.source = j.source ?? "";
        this.lastOk = performance.now();
        this.total = j.total ?? (j.aircraft?.length || 0);
        this.ingest(j.aircraft ?? []);
        if (!this.announced) {
          this.announced = true;
          this.onEvent(`📡 ADS-B conectado (${this.source}): ${this.total} aeronaves reais num raio de 55 km. Posições ao vivo como no FlightRadar24 — U liga/desliga.`);
        }
      }
    } catch {
      if (this.status === "live" && performance.now() - this.lastOk > 20000) this.status = "offline";
    } finally {
      this.fetching = false;
    }
  }

  private acquire(key: string, spec: AircraftSpec, scale: number, reg = ""): LiveModel {
    const pooled = this.pool.get(key)?.pop();
    if (pooled) return pooled;
    if (key === "heli") return buildHeli();
    const m: AircraftModel = buildAircraft(spec, reg);
    if (scale !== 1) m.group.scale.multiplyScalar(scale);
    for (const b of m.stores.bomb) b.visible = false;
    for (const s of m.stores.missileIR) s.visible = false;
    for (const s of m.stores.missileRAD) s.visible = false;
    return {
      group: m.group, gear: m.gear, prop: m.prop, strobes: m.strobes, beacons: m.beacons,
      span: spec.span * scale, gearH: spec.gearHeight * scale,
    };
  }

  private release(e: Entry) {
    this.scene.remove(e.model.group);
    this.scene.remove(e.label);
    this.registry.remove(e.dmg);
    const arr = this.pool.get(e.poolKey) ?? [];
    if (arr.length < 10) arr.push(e.model);
    this.pool.set(e.poolKey, arr);
    this.entries.delete(e.hex);
  }

  private ingest(list: AdsbAircraft[]) {
    const now = performance.now();
    const seen = new Set<string>();
    for (const a of list) {
      if (!a.hex || this.downed.has(a.hex)) continue;
      seen.add(a.hex);
      const w = this.frame.toWorld(a.lat, a.lon);
      const altY = a.onGround ? groundHeight(w.x, w.z) : a.altFt / FT - this.elevM;
      const trackRad = (a.trackDeg * Math.PI) / 180;
      const gsMs = a.gsKt / 1.94384;
      const vel = new THREE.Vector3(Math.sin(trackRad) * gsMs, 0, -Math.cos(trackRad) * gsMs);
      let e = this.entries.get(a.hex);
      if (!e) {
        if (this.entries.size >= MAX_MODELS) {
          // substitui o mais distante, se o novo estiver mais perto
          let far: Entry | null = null;
          let fd = 0;
          for (const x of this.entries.values()) {
            if (x.hex === this.followHex) continue;
            const d = x.pos.distanceToSquared(this.playerPos);
            if (d > fd) { fd = d; far = x; }
          }
          const nd = (w.x - this.playerPos.x) ** 2 + (w.z - this.playerPos.z) ** 2;
          if (!far || nd >= fd) continue;
          this.release(far);
        }
        const { key, spec, scale, identity } = specFor(a);
        const model = this.acquire(key, spec, scale, a.flight || a.reg || "");
        const cs = a.flight || a.reg || a.hex.toUpperCase();
        const label = makeLabel(cs, emergencyOf(a) ? "#f87171" : "#fcd34d", `${a.type || a.category || "ADS-B"}${a.reg ? " · " + a.reg : ""}`);
        label.position.y = model.span * 0.28 + 5;
        model.group.add(label);
        this.scene.add(model.group);
        const pos = new THREE.Vector3(w.x, altY + (a.onGround ? model.gearH : 0), w.z);
        model.group.position.copy(pos);
        const dmg = this.registry.add({
          id: `adsb-${a.hex}`, name: `${cs} (TRÁFEGO REAL)`, kind: "aircraft", team: "neutral",
          center: pos.clone(), radius: Math.max(6, model.span * 0.42), hp: 160, points: -500, heat: 0.8, respawnMs: 0,
        });
        e = {
          hex: a.hex, model, identity, poolKey: key, label, dmg, data: a, pos, target: pos.clone(), vel,
          vsMs: a.vsFpm / 196.85, vsT: a.vsFpm / 196.85, velT: vel.clone(), trackRad, trackT: trackRad, bank: 0, pitch: 0, lastFix: now, prevTrack: trackRad, prevFixT: now, trailT: 0, phase: "live", phaseT: now, taxiDist: 0,
          gndSpd: 0, gndY: 0, gndDirX: 0, gndDirZ: -1, taxiPts: [], taxiIdx: 0,
        };
        dmg.onDestroyed = (_w, at) => {
          this.downed.add(a.hex);
          this.fx.explosion(at, Math.max(16, model.span * 0.9));
          const ent = this.entries.get(a.hex);
          if (!ent) return;
          // sai do feed/registry, mas o modelo vira destroço em chamas até o chão
          this.entries.delete(ent.hex);
          this.registry.remove(ent.dmg);
          ent.label.visible = false;
          if (this.followHex === ent.hex) this.followHex = null;
          const vel = ent.vel.clone(); vel.y = ent.vsMs;
          this.fx.dropWreck({
            obj: ent.model.group, pos: ent.pos.clone(), vel,
            quat: ent.model.group.quaternion, span: ent.model.span,
            onImpact: (hit) => this.registry.explode(hit, Math.max(30, ent.model.span), 140, "blast", false, performance.now()),
            onDone: () => {
              this.scene.remove(ent.model.group);
              const arr = this.pool.get(ent.poolKey) ?? [];
              if (arr.length < 10) arr.push(ent.model);
              this.pool.set(ent.poolKey, arr);
            },
          });
        };
        this.entries.set(a.hex, e);
      } else {
        // correção suave: a posição reportada já nasce velha (seenSec);
        // extrapola até "agora" para o alvo não ficar para trás e saltar
        const age = Math.min(15, Math.max(0, a.seenSec || 0));
        e.target.set(w.x + vel.x * age, altY + (a.onGround ? e.model.gearH : (a.vsFpm / 196.85) * age), w.z + vel.z * age);
        if (e.pos.distanceToSquared(e.target) > 2500 * 2500) e.pos.copy(e.target);
        // inclinação em curva a partir da razão de guinada reportada
        let dT = trackRad - e.prevTrack;
        while (dT > Math.PI) dT -= 2 * Math.PI;
        while (dT < -Math.PI) dT += 2 * Math.PI;
        const dtFix = Math.max(1, (now - e.prevFixT) / 1000);
        const yawRate = dT / dtFix;
        e.bank = a.onGround ? 0 : clamp(Math.atan((gsMs * yawRate) / 9.81), -0.5, 0.5);
        e.prevTrack = trackRad;
        e.prevFixT = now;
        e.velT.copy(vel);
        e.vsT = a.onGround ? 0 : a.vsFpm / 196.85;
        e.trackT = trackRad;
        e.data = a;
        e.lastFix = now;
        if (e.phase !== "live") { e.phase = "live"; e.phaseT = now; }
        e.dmg.name = `${a.flight || a.reg || a.hex.toUpperCase()} (TRÁFEGO REAL)`;
      }
    }
    // remove quem sumiu do feed (pousou fora do raio, transponder desligado…)
    for (const e of [...this.entries.values()]) {
      if (!seen.has(e.hex) && e.phase === "live" && now - e.lastFix > 25000) this.release(e);
    }
  }

  /** gira trackRad em direção ao rumo desejado com taxa máxima (rad/s) */
  private turnToward(e: Entry, desired: number, maxRate: number, dt: number) {
    let d = desired - e.trackRad;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    e.trackRad += clamp(d, -maxRate * dt, maxRate * dt);
    return d;
  }

  /**
   * Inicia a sequência no solo (toque sintético ou feed que sumiu já no solo):
   * captura velocidade/nível, escolhe uma saída da pista e monta a rota de
   * taxi até uma vaga no pátio. Perto do aeroporto ativo o nível é o platô
   * (y=0); longe dele, congela a altura do toque — nunca segue o relevo.
   */
  private beginGround(e: Entry, now: number) {
    e.phase = "rollout"; e.phaseT = now; e.taxiDist = 0; e.taxiIdx = 1;
    e.gndSpd = Math.max(e.vel.length(), 8);
    e.vsT = 0; e.vsMs = 0; e.bank = 0;
    const L = this.layout;
    const nearActive = !!L && Math.hypot(e.pos.x - L.active.cx, e.pos.z - L.active.cz) < 3500;
    e.gndY = nearActive ? 0 : groundHeight(e.pos.x, e.pos.z);
    e.pos.y = e.gndY + e.model.gearH;
    if (!L || !nearActive) {
      // sem layout por perto: freia reto, taxia um trecho curto e estaciona
      e.gndDirX = Math.sin(e.trackRad); e.gndDirZ = -Math.cos(e.trackRad);
      const ahead = e.pos.clone(); ahead.y = e.gndY;
      ahead.x += e.gndDirX * 500; ahead.z += e.gndDirZ * 500;
      const park = ahead.clone(); park.x += e.gndDirX * 60; park.z += e.gndDirZ * 60;
      e.taxiPts = [ahead, park, park.clone(), park.clone()];
      return;
    }
    // sentido de pouso = o do eixo da pista mais próximo do rumo atual
    const sign = e.vel.x * L.dir.x + e.vel.z * L.dir.z >= 0 ? 1 : -1;
    const dx = L.dir.x * sign, dz = L.dir.z * sign;
    e.gndDirX = dx; e.gndDirZ = dz;
    const cx = L.active.cx, cz = L.active.cz, len = L.active.len, wid = L.active.wid;
    const relX = e.pos.x - cx, relZ = e.pos.z - cz;
    const along = relX * dx + relZ * dz; // ao longo da pista, no sentido do pouso
    // saídas (conectores desenhados em -0,45/0/+0,45 do comprimento, em
    // coordenadas de layout.dir) convertidas para o sentido do pouso;
    // escolhe a primeira à frente com folga, senão sai perto da cabeceira final
    const exits = [-0.45, 0, 0.45].map((f) => f * len * sign).sort((a, b) => a - b);
    const exitAlong = exits.find((x) => x > along + 120) ?? len / 2 - 140;
    const at = (a: number, o: number) => new THREE.Vector3(
      cx + dx * a + L.out.x * o, e.gndY, cz + dz * a + L.out.z * o);
    const taxiwayOut = wid / 2 + 110; // taxiway paralela desenhada no mundo
    // vaga no pátio com deslocamento determinístico por hex (não empilha)
    let hash = 0;
    for (const ch of e.hex) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const apronAlong = (L.apron.x - cx) * dx + (L.apron.z - cz) * dz + ((hash % 5) - 2) * 55;
    const apronOut = (L.apron.x - cx) * L.out.x + (L.apron.z - cz) * L.out.z + (hash % 3) * 45;
    const across = relX * L.out.x + relZ * L.out.z;
    if (Math.abs(across) > wid / 2 + 20 && e.gndSpd < 20) {
      // já estava fora da pista (taxiando/pátio) quando o feed sumiu:
      // vai direto para a vaga, sem voltar para a pista
      e.phase = "taxi";
      e.gndSpd = Math.min(e.gndSpd, 8);
      const here = e.pos.clone(); here.y = e.gndY;
      e.taxiPts = [here, at(apronAlong, apronOut)];
      return;
    }
    e.taxiPts = [
      at(exitAlong, 0), // saída, ainda no eixo da pista
      at(exitAlong, taxiwayOut), // conector até a taxiway paralela
      at(apronAlong, taxiwayOut), // taxiway paralela até a altura do pátio
      at(apronAlong, apronOut), // vaga no pátio
    ];
  }

  update(dt: number, now: number, playerPos: THREE.Vector3, labelsOn: boolean, followHex: string | null = null) {
    this.playerPos.copy(playerPos);
    this.followHex = followHex;
    if (!this.enabled) return;
    for (const e of [...this.entries.values()]) {
      // ---- continuação sintética de pouso ----
      // O feed ADS-B costuma sumir em baixa altitude na aproximação; em vez de
      // a aeronave parar/oscilar na rampa e sumir, ela completa o pouso,
      // desacelera, taxia para o lado do pátio, estaciona e só então some.
      const gy0 = groundHeight(e.pos.x, e.pos.z);
      const agl = e.pos.y - gy0;
      if (e.phase === "live" && now - e.lastFix > 8000) {
        if (!e.data.onGround && e.vsT < -1 && agl < 700 && e.vel.length() > 35) {
          e.phase = "synthetic"; e.phaseT = now;
        } else if (e.data.onGround && e.vel.length() > 5) {
          // feed sumiu já no solo (pousou e o transponder calou): sem isto o
          // dead-reckoning seguia reto na velocidade do último fix, subindo
          // montanha e indo para o oceano até a remoção por idade
          this.beginGround(e, now);
        } else if (now - e.lastFix > 25000) {
          // stale sem sequência sintética (ex.: poll offline, ingest não roda)
          this.release(e); continue;
        }
      }
      if (e.phase === "synthetic") {
        if (now - e.phaseT > 180000) { this.release(e); continue; }
        // mira um ponto do eixo da pista à frente: alinha o rumo E corrige o
        // deslocamento lateral, para tocar na pista (não ao lado dela)
        const L = this.layout;
        if (L && Math.hypot(e.pos.x - L.active.cx, e.pos.z - L.active.cz) < 6000) {
          const sign = Math.sin(e.trackRad) * L.dir.x - Math.cos(e.trackRad) * L.dir.z >= 0 ? 1 : -1;
          const dx = L.dir.x * sign, dz = L.dir.z * sign;
          const along = (e.pos.x - L.active.cx) * dx + (e.pos.z - L.active.cz) * dz;
          const aimAlong = clamp(along + 900, -L.active.len / 2 + 250, L.active.len / 2 - 250);
          const aimX = L.active.cx + dx * aimAlong, aimZ = L.active.cz + dz * aimAlong;
          e.trackT = Math.atan2(aimX - e.pos.x, -(aimZ - e.pos.z));
        }
        const spd = Math.max(48, e.vel.length());
        e.velT.set(Math.sin(e.trackT) * spd, 0, -Math.cos(e.trackT) * spd);
        // flare: razão de descida amacia perto do solo até tocar
        e.vsT = agl < 30 ? -0.6 : clamp(-agl / 16, -6, -1.2);
        e.bank *= Math.max(0, 1 - dt);
        if (agl <= e.model.gearH + 0.5) this.beginGround(e, now);
      }
      const synthGround = e.phase === "rollout" || e.phase === "taxi" || e.phase === "parked";
      if (synthGround) {
        // Solo sintético integra velocidade/rumo DIRETAMENTE. Antes o rollout
        // recalculava velT a partir da velocidade atual a cada quadro e o
        // lerp de suavização (kv≈0,8·dt) só andava essa fração do passo de
        // frenagem: a desaceleração efetiva era ~2·dt m/s² (≈0,03 a 60 fps),
        // a aeronave nunca chegava ao limiar do taxi e seguia reta na
        // velocidade de pouso, com y seguindo o relevo — montanha e oceano.
        e.vsT = 0; e.vsMs = 0; e.bank = 0;
        // confinamento: o taxi sintético vive na superfície do aeroporto
        // (pista → saída → pátio). Se por algum caminho sair dessa área no
        // solo, encerra/remove — nunca atravessa terreno, montanha ou oceano
        // como se não houvesse colisão
        const Lc = this.layout;
        if (Lc) {
          const dCenter = Math.hypot(e.pos.x - Lc.active.cx, e.pos.z - Lc.active.cz);
          const dApron = Math.hypot(e.pos.x - Lc.apron.x, e.pos.z - Lc.apron.z);
          const alongC = (e.pos.x - Lc.active.cx) * e.gndDirX + (e.pos.z - Lc.active.cz) * e.gndDirZ;
          if ((dCenter > Lc.active.len / 2 + 1500 && dApron > 1500)
            || (e.phase === "rollout" && alongC > Lc.active.len / 2 + 250)) {
            this.release(e); continue;
          }
        } else if (e.taxiPts.length && e.pos.distanceTo(e.taxiPts[e.taxiPts.length - 1]) > 1200) {
          this.release(e); continue;
        }
        if (e.phase === "rollout") {
          const exit = e.taxiPts[0];
          const distExit = (exit.x - e.pos.x) * e.gndDirX + (exit.z - e.pos.z) * e.gndDirZ;
          // perfil de frenagem: velocidade permitida para chegar à saída a
          // ~8 m/s freando a 3 m/s², sem atravessar o fim da pista rápido
          let allowed = Math.sqrt(64 + 6 * Math.max(distExit - 40, 0));
          const L = this.layout;
          if (L && Math.hypot(e.pos.x - L.active.cx, e.pos.z - L.active.cz) < 3500) {
            const along = (e.pos.x - L.active.cx) * e.gndDirX + (e.pos.z - L.active.cz) * e.gndDirZ;
            allowed = Math.min(allowed, Math.sqrt(64 + 7 * Math.max(L.active.len / 2 - along - 100, 0)));
          }
          const desired = Math.min(allowed, 45);
          if (e.gndSpd > desired) {
            // acima do perfil freia forte (até 6,5 m/s²); dentro dele, 2,8
            const brake = e.gndSpd > allowed ? clamp(3 + (e.gndSpd - allowed) * 0.5, 3, 6.5) : 2.8;
            e.gndSpd = Math.max(desired, e.gndSpd - brake * dt);
          } else {
            e.gndSpd = Math.min(desired, e.gndSpd + 1.2 * dt);
          }
          // mantém o eixo da pista, corrigindo o deslocamento lateral
          let hx = e.gndDirX, hz = e.gndDirZ;
          if (L) {
            const across = (e.pos.x - L.active.cx) * L.out.x + (e.pos.z - L.active.cz) * L.out.z;
            const corr = clamp(across / 250, -0.35, 0.35);
            hx -= L.out.x * corr; hz -= L.out.z * corr;
          }
          this.turnToward(e, Math.atan2(hx, -hz), clamp(14 / Math.max(e.gndSpd, 10), 0.07, 0.45), dt);
          if ((distExit < 55 || distExit < 0) && e.gndSpd < 14) {
            e.phase = "taxi"; e.phaseT = now; e.taxiIdx = 1;
          } else if (now - e.phaseT > 120000) {
            e.phase = "parked"; e.phaseT = now; // trava de segurança
          }
        } else if (e.phase === "taxi") {
          const target = e.taxiPts[Math.min(e.taxiIdx, e.taxiPts.length - 1)];
          const tdx = target.x - e.pos.x, tdz = target.z - e.pos.z;
          const dist = Math.hypot(tdx, tdz);
          const last = e.taxiIdx >= e.taxiPts.length - 1;
          if (!last && dist < 20) {
            e.taxiIdx++;
          } else if (last && dist < 14) {
            e.phase = "parked"; e.phaseT = now;
          } else {
            const angErr = this.turnToward(e, Math.atan2(tdx, -tdz), 0.35, dt);
            let desired = Math.abs(angErr) > 0.6 ? 4 : 8;
            if (last) desired = Math.min(desired, Math.max(2.5, dist * 0.15));
            e.gndSpd += clamp(desired - e.gndSpd, -2.5 * dt, 2.5 * dt);
            e.taxiDist += e.gndSpd * dt;
          }
          if (now - e.phaseT > 180000) { e.phase = "parked"; e.phaseT = now; }
        } else {
          // estacionado: para de vez e some após ~35 s (pousou, acabou ali)
          e.gndSpd = Math.max(0, e.gndSpd - 3 * dt);
          if (now - e.phaseT > 35000) { this.release(e); continue; }
        }
        e.vel.set(Math.sin(e.trackRad) * e.gndSpd, 0, -Math.cos(e.trackRad) * e.gndSpd);
        e.velT.copy(e.vel);
        e.trackT = e.trackRad;
      }
      const ground = e.data.onGround || synthGround;
      if (!synthGround) {
        // velocidade, razão vertical e rumo transitam suave (sem tranco a cada fix)
        const kv = 1 - Math.exp(-0.8 * dt);
        e.vel.lerp(e.velT, kv);
        e.vsMs += (e.vsT - e.vsMs) * kv;
        let dTr = e.trackT - e.trackRad;
        while (dTr > Math.PI) dTr -= 2 * Math.PI;
        while (dTr < -Math.PI) dTr += 2 * Math.PI;
        e.trackRad += dTr * (1 - Math.exp(-0.8 * dt));
      }
      // dead-reckoning entre transmissões
      e.target.addScaledVector(e.vel, dt);
      if (!ground) e.target.y += e.vsMs * dt;
      e.pos.addScaledVector(e.vel, dt);
      if (!ground) e.pos.y += e.vsMs * dt;
      if (e.phase === "live") e.pos.lerp(e.target, 1 - Math.exp(-0.55 * dt));
      else e.target.copy(e.pos);
      const gy = groundHeight(e.pos.x, e.pos.z);
      if (synthGround) e.pos.y = e.gndY + e.model.gearH; // nível plano do aeroporto
      else if (ground) e.pos.y = gy + e.model.gearH;
      else if (e.phase === "live" && e.pos.y < gy + 8) e.pos.y = gy + 8;
      else if (e.pos.y < gy + e.model.gearH) e.pos.y = gy + e.model.gearH;

      const dist = e.pos.distanceTo(playerPos);
      const vis = dist < RENDER_DIST || e.hex === followHex;
      e.model.group.visible = vis;
      e.dmg.alive = vis;
      if (!vis) continue;

      // atitude: rumo verdadeiro + inclinação de curva + arfagem pela razão de subida
      const gsMs = Math.max(e.vel.length(), 1);
      const pitchT = ground ? 0 : clamp(Math.atan2(e.vsMs, gsMs), -0.22, 0.3);
      e.pitch += (pitchT - e.pitch) * Math.min(1, 2 * dt);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(e.pitch, -e.trackRad, -e.bank, "YXZ"));
      e.model.group.quaternion.slerp(q, 1 - Math.exp(-3 * dt));
      e.model.group.position.copy(e.pos);
      e.dmg.center.copy(e.pos);
      e.dmg.rotY = -e.trackRad;

      const parked = e.phase === "parked" || (ground && e.phase === "live" && e.data.gsKt < 2);
      e.model.gear.visible = ground || e.pos.y - gy < 300;
      if (e.model.prop) e.model.prop.rotation.z += dt * (parked ? 0 : 45);
      if (e.model.rotor) e.model.rotor.rotation.y += dt * (parked ? 4 : 28);
      if (e.model.tailRotor) e.model.tailRotor.rotation.x += dt * (parked ? 8 : 55);
      for (const s of e.model.strobes) s.visible = !parked && now % 1300 < 70;
      for (const b of e.model.beacons) b.visible = !parked && now % 1000 < 120;
      e.label.visible = labelsOn && dist < LABEL_DIST;

      // esteira de condensação em altitude de cruzeiro
      if (!ground && e.pos.y > 8200 && dist < 26000) {
        e.trailT -= dt;
        if (e.trailT <= 0) {
          e.trailT = 0.16;
          const back = e.vel.clone().normalize().multiplyScalar(-e.model.span * 0.4);
          this.fx.puff(e.pos.clone().add(back), [2.3, 2.3, 2.4], 0.22, 2.5, 14, 7);
        }
      }
    }
  }

  /** contatos para o radar ATC e mapa real */
  contacts(): { hex: string; cs: string; type: string; lat: number; lon: number; pos: THREE.Vector3; vel: THREE.Vector3; altFt: number; gsKt: number; trackDeg: number; onGround: boolean }[] {
    if (!this.enabled) return [];
    return [...this.entries.values()]
      .filter((e) => e.model.group.visible)
      .map((e) => ({
        hex: e.hex,
        cs: e.data.flight || e.data.reg || e.hex.toUpperCase(),
        type: e.data.type || "ADSB",
        lat: e.data.lat,
        lon: e.data.lon,
        pos: e.pos,
        vel: e.vel,
        altFt: e.data.onGround ? this.elevM * FT : e.data.altFt,
        gsKt: e.data.gsKt,
        trackDeg: e.data.trackDeg,
        onGround: e.data.onGround,
      }));
  }

  private toInfo(e: Entry): LiveFlightInfo {
    return {
      hex: e.hex,
      cs: e.data.flight || e.data.reg || e.hex.toUpperCase(),
      type: e.data.type || e.data.category || "—",
      reg: e.data.reg,
      desc: e.data.desc,
      squawk: e.data.squawk,
      altFt: e.data.onGround ? this.elevM * FT : e.data.altFt,
      gsKt: Math.round(e.data.gsKt),
      vsFpm: Math.round(e.data.vsFpm),
      distKm: e.pos.distanceTo(this.playerPos) / 1000,
      onGround: e.data.onGround,
      emergency: emergencyOf(e.data),
      lat: e.data.lat,
      lon: e.data.lon,
      trackDeg: e.data.trackDeg,
      identity: e.identity ?? null,
    };
  }

  /** dados completos de um voo (para o painel Live ATC e telemetria) */
  getFlight(hex: string): LiveFlightInfo | null {
    const e = this.entries.get(hex);
    return e ? this.toInfo(e) : null;
  }

  /** estado 3D completo para a câmera de acompanhamento do voo ADS-B */
  getFollowView(hex: string): LiveFollowState | null {
    const e = this.entries.get(hex);
    if (!e) return null;
    return {
      pos: e.pos.clone(),
      quat: e.model.group.quaternion.clone(),
      vel: e.vel.clone(),
      span: e.model.span,
      isJet: e.poolKey !== "c172" && e.poolKey !== "heli",
      info: this.toInfo(e),
    };
  }

  info(): LiveInfo {
    const flights: LiveFlightInfo[] = [...this.entries.values()]
      .map((e) => this.toInfo(e))
      .sort((a, b) => Number(b.emergency) - Number(a.emergency) || a.distKm - b.distKm)
      .slice(0, 10);
    return {
      on: this.enabled,
      status: this.status,
      source: this.source,
      ageSec: this.lastOk ? Math.round((performance.now() - this.lastOk) / 1000) : 0,
      count: this.entries.size,
      total: this.total,
      flights,
    };
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.timer);
    for (const e of [...this.entries.values()]) this.release(e);
    this.pool.clear();
  }
}