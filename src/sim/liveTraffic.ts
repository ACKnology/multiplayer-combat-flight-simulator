import * as THREE from "three";
import { byId, type AircraftSpec } from "./aircraft";
import { buildAircraft, makeLabel, type AircraftModel } from "./models";
import type { GeoFrame } from "./geo";
import { groundHeight } from "./terrain";
import type { Layout } from "./world";
import { AIRPORTS, NEARBY_AIRPORT_RADIUS_M } from "./airports";
import { resolveAdsbIdentity, type ResolvedIdentity } from "@/lib/aircraft/identity";
import { loadCatalog, refFromEntry, visualSourceFor, type ImportedModelRef } from "@/lib/aircraft/catalog/client";
import { buildImportedVisual, type ImportedVisual } from "@/lib/aircraft/importedVisual";
import type { DamageRegistry, Damageable } from "./damage";
import type { FX } from "./fx";
import { explosionSize, explosionThreshold, fireIntensity } from "./damageModel";
import {
  boundingRadius, buildAircraftVolumes, buildHelicopterVolumes, dimsForSpec,
} from "./collisionVolumes";
import type { AdsbAircraft } from "@/app/api/adsb/route";
import type { AdsbTowerContact } from "@/lib/atc/adsbTower";
import {
  POLL_OK_MS, backoffDelayMs, correctionRate, extrapolateLimitMs,
  feedPhase, isNewerSnapshot,
} from "@/lib/adsbFeed";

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

export type LiveStatusKind = "loading" | "live" | "reconnecting" | "offline";

export interface LiveInfo {
  on: boolean;
  status: LiveStatusKind;
  source: string;
  /** idade REAL do último dado fresco (conta durante a queda, não zera) */
  ageSec: number;
  /** segundos até a próxima tentativa de reconexão (0 = feed vivo) */
  retryInSec: number;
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
  /** visual GLB do catálogo (quando trocado); dispose libera a referência */
  imported?: ImportedVisual;
}

/** pista de um aeroporto do catálogo em coordenadas do mundo */
interface GroundRunway { cx: number; cz: number; ux: number; uz: number; len: number; wid: number }
/** contexto de solo de um aeroporto (ativo ou vizinho com pista procedural) */
interface GroundCtx {
  icao: string;
  level: number; // platô em relação ao aeroporto ativo
  runways: GroundRunway[];
  apronX: number; apronZ: number;
  outX: number; outZ: number; // lado físico do pátio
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
  /** já esteve voando nesta sessão (distingue pouso de decolagem/taxi inicial) */
  wasAirborne: boolean;
  /** aeroporto/pista da sequência sintética no solo */
  gndCtx: GroundCtx | null;
  gndRwy: GroundRunway | null;
  /** spec procedural (chave do GLB do catálogo) e escala da identidade */
  specId: string;
  specScale: number;
  glbTried: boolean;
}

const MAX_MODELS = 36;
const RENDER_DIST = 48000;
const LABEL_DIST = 30000;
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
 * Tráfego aéreo REAL via ADS-B (adsb.fi / adsb.lol / OpenSky), no estilo
 * FlightRadar24: posições, altitudes, velocidades e rumos verdadeiros,
 * com dead-reckoning entre transmissões E durante queda do feed (o tempo
 * do tráfego nunca congela: snapshot repetido/stale não é reingerido,
 * reconexão com backoff exponencial + jitter, correção lenta na volta).
 * Tecla U liga/desliga.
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
  /** carimbo `t` do último snapshot ingerido (dedupe de cache stale) */
  private lastDataT = 0;
  private failStreak = 0;
  private nextPollAt = 0;
  private startedAt = performance.now();
  private downAnnounced = false;
  private total = 0;
  private fetching = false;
  private announced = false;
  private playerPos = new THREE.Vector3();
  private followHex: string | null = null;
  private disposed = false;
  /** aeroportos do catálogo no raio (ativo + vizinhos com pista procedural) */
  private groundCtxs: GroundCtx[] = [];
  private activeIcao = "";
  /** GLBs ativos do catálogo por spec (b737/c172/caças), p/ tráfego próximo */
  private glbRefs = new Map<string, ImportedModelRef>();
  private glbCount = 0;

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
    // Contexto de solo de TODOS os aeroportos do catálogo no raio das pistas
    // procedurais — pouso em vizinho (ex.: Congonhas visto de Guarulhos)
    // também freia, sai da pista e taxia até o pátio daquele aeroporto.
    for (const ap of AIRPORTS) {
      const c = frame.toWorld(ap.lat, ap.lon);
      const isActive = Math.abs(ap.lat - lat) < 0.01 && Math.abs(ap.lon - lon) < 0.01;
      if (isActive) this.activeIcao = ap.icao;
      if (!isActive && Math.hypot(c.x, c.z) > NEARBY_AIRPORT_RADIUS_M) continue;
      const runways: GroundRunway[] = ap.runways.map((r) => {
        const p = frame.toWorld(r.le.lat, r.le.lon), q = frame.toWorld(r.he.lat, r.he.lon);
        const dx = q.x - p.x, dz = q.z - p.z, lenC = Math.hypot(dx, dz) || 1;
        return { cx: (p.x + q.x) / 2, cz: (p.z + q.z) / 2, ux: dx / lenC, uz: dz / lenC, len: Math.max(lenC, r.lengthM), wid: r.widthM };
      });
      const act = ap.runways.findIndex((r) => r.le.ident === ap.active || r.he.ident === ap.active);
      const ar = runways[Math.max(0, act)];
      const fromHe = ap.runways[Math.max(0, act)]?.he.ident === ap.active;
      const dirx = fromHe ? -ar.ux : ar.ux, dirz = fromHe ? -ar.uz : ar.uz;
      // out = direita do sentido ativo × lado do terminal (lado físico fixo)
      const outX = -dirz * ap.terminalSide, outZ = dirx * ap.terminalSide;
      const ctx: GroundCtx = {
        icao: ap.icao, level: ap.elevM - elevM, runways,
        apronX: ar.cx + outX * (ar.wid / 2 + 300), apronZ: ar.cz + outZ * (ar.wid / 2 + 300),
        outX, outZ,
      };
      if (isActive && layout) {
        // aeroporto ativo: usa o pátio real já posicionado no mundo
        ctx.level = 0;
        ctx.apronX = layout.apron.x; ctx.apronZ = layout.apron.z;
        ctx.outX = layout.out.x; ctx.outZ = layout.out.z;
        ctx.runways = layout.runways.map((r) => ({ cx: r.cx, cz: r.cz, ux: r.ux, uz: r.uz, len: r.len, wid: r.wid }));
      }
      this.groundCtxs.push(ctx);
    }
    // GLBs do catálogo (os mesmos do jogador: b737, c172, f16, a10, su35,
    // fa18 quando enviados/ativos) para o tráfego ADS-B próximo
    void loadCatalog().then((cat) => {
      if (this.disposed) return;
      for (const entry of cat.aircraft) {
        const ref = refFromEntry(entry);
        if (ref && visualSourceFor(entry.aircraftId, true) === "imported") this.glbRefs.set(entry.aircraftId, ref);
      }
      for (const e of this.entries.values()) this.maybeUpgradeGlb(e);
    }).catch(() => { /* sem catálogo: tráfego segue procedural */ });
    void this.poll();
  }

  /** aeroporto do catálogo cuja pista está mais perto do ponto (ou null) */
  private nearestCtx(x: number, z: number, maxDist: number): { ctx: GroundCtx; rwy: GroundRunway; along: number; across: number } | null {
    let best: { ctx: GroundCtx; rwy: GroundRunway; along: number; across: number; d: number } | null = null;
    for (const ctx of this.groundCtxs) {
      for (const rwy of ctx.runways) {
        const dx = x - rwy.cx, dz = z - rwy.cz;
        const along = dx * rwy.ux + dz * rwy.uz;
        const across = -dx * rwy.uz + dz * rwy.ux;
        const dAlong = Math.max(0, Math.abs(along) - rwy.len / 2);
        const d = Math.hypot(dAlong, across);
        if (d < maxDist && (!best || d < best.d)) best = { ctx, rwy, along, across, d };
      }
    }
    return best;
  }

  /**
   * Troca o visual procedural pelo GLB do catálogo quando houver modelo
   * compatível com o spec da identidade (comercial→b737, pequeno→c172,
   * caça→spec do caça). Teto de instâncias e só tráfego próximo; geometria/
   * materiais são compartilhados entre instâncias (cache do importedVisual).
   * Qualquer falha mantém o procedural.
   */
  private maybeUpgradeGlb(e: Entry) {
    if (e.glbTried || e.model.imported || this.disposed) return;
    if (HELI_TYPES.test(e.data.type || "")) return; // sem GLB de helicóptero no catálogo
    const ref = this.glbRefs.get(e.specId);
    if (!ref || this.glbCount >= 8) return;
    if (e.pos.distanceTo(this.playerPos) > 18000) return;
    e.glbTried = true;
    const spec = byId(e.specId);
    void buildImportedVisual({ spec, modelUrl: ref.modelUrl, manifest: ref.manifest, maxTextureSize: 1024 })
      .then((iv) => {
        if (this.disposed || this.entries.get(e.hex) !== e || e.model.imported || this.glbCount >= 8) { iv.dispose(); return; }
        const old = e.model;
        iv.model.group.scale.multiplyScalar(e.specScale);
        iv.model.group.position.copy(old.group.position);
        iv.model.group.quaternion.copy(old.group.quaternion);
        iv.model.group.visible = old.group.visible;
        old.group.remove(e.label);
        e.label.position.y = spec.span * e.specScale * 0.28 + 5;
        iv.model.group.add(e.label);
        this.scene.add(iv.model.group);
        this.scene.remove(old.group);
        const arr = this.pool.get(e.poolKey) ?? [];
        if (arr.length < 10) arr.push(old);
        this.pool.set(e.poolKey, arr);
        e.dmg.poseQuat = iv.model.group.quaternion; // colisão segue o visual novo
        e.model = {
          group: iv.model.group, gear: iv.model.gear, prop: null,
          strobes: iv.model.strobes, beacons: iv.model.beacons,
          span: spec.span * e.specScale, gearH: spec.gearHeight * e.specScale, imported: iv,
        };
        this.glbCount++;
      })
      .catch(() => { /* GLB indisponível: segue procedural */ });
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    for (const e of this.entries.values()) {
      e.model.group.visible = this.enabled;
      e.label.visible = false;
    }
    if (this.enabled) { this.failStreak = 0; void this.poll(); }
    else window.clearTimeout(this.timer);
    return this.enabled;
  }

  /** agenda o próximo poll (timeout em cadeia, não setInterval fixo) */
  private schedule(delayMs: number) {
    if (this.disposed || !this.enabled) return;
    window.clearTimeout(this.timer);
    this.nextPollAt = performance.now() + delayMs;
    this.timer = window.setTimeout(() => void this.poll(), delayMs);
  }

  /** queda do feed: estado visível, idade contando, backoff c/ jitter.
      As aeronaves NÃO são tocadas aqui — seguem extrapoladas no update(). */
  private onFeedDown(serverRetryMs: number) {
    this.failStreak++;
    this.status = feedPhase(
      this.lastOk ? performance.now() - this.lastOk : Infinity,
      this.lastOk > 0, true,
    );
    // anuncia só quando a idade passa do limiar "ao vivo" (anti-piscada:
    // uma falha isolada com dado ainda fresco não vira alarme)
    if (this.lastOk && !this.downAnnounced && performance.now() - this.lastOk > 15000) {
      this.downAnnounced = true;
      this.onEvent("📡 Sem sinal ADS-B — reconectando com espera crescente. O tráfego real segue extrapolado pela última velocidade conhecida; o relógio dele não para.");
    }
    const backoff = backoffDelayMs(this.failStreak - 1);
    this.schedule(Math.max(backoff, Math.min(60000, serverRetryMs || 0)));
  }

  private async poll() {
    if (this.fetching || this.disposed || !this.enabled) return;
    this.fetching = true;
    try {
      const r = await fetch(
        `/api/adsb?lat=${this.lat.toFixed(4)}&lon=${this.lon.toFixed(4)}&dist=30`,
        { signal: AbortSignal.timeout(15000) },
      );
      if (!r.ok) throw new Error(`adsb ${r.status}`);
      const j = await r.json();
      if (this.disposed) return;
      // Snapshot repetido (cache stale re-servido) ou offline NÃO é dado
      // novo: reingerir era o bug que congelava o tráfego — o alvo de
      // cada aeronave voltava p/ a posição antiga a cada poll e a idade
      // zerava. Aqui ele só conta como "ainda sem sinal".
      const ageMs = typeof j.ageMs === "number" && Number.isFinite(j.ageMs) ? Math.max(0, j.ageMs) : 0;
      if (j.source === "offline" || !isNewerSnapshot(this.lastDataT, j.t)) {
        // mesmo snapshot ainda dentro da janela de cache fresco do
        // servidor (3,5 s) é só compartilhamento de cache, não queda:
        // não reingere, mas também não entra em backoff nem anuncia
        if (j.source !== "offline" && !j.stale && this.lastOk && ageMs <= 8000) {
          this.status = "live";
          this.schedule(POLL_OK_MS);
          return;
        }
        this.onFeedDown(typeof j.retryAfterMs === "number" ? j.retryAfterMs : 0);
        return;
      }
      const wasDown = this.downAnnounced;
      this.lastDataT = j.t;
      this.source = j.source ?? "";
      // idade honesta: dado obtido há ageMs, não "agora"
      this.lastOk = performance.now() - ageMs;
      this.total = j.total ?? (j.aircraft?.length || 0);
      this.ingest(j.aircraft ?? []);
      this.status = feedPhase(ageMs, true, false);
      if (this.status === "live") {
        this.failStreak = 0;
        this.downAnnounced = false;
        if (wasDown) this.onEvent(`📡 ADS-B reconectado (${this.source}): ${this.total} aeronaves reais. Correção das posições extrapoladas é gradual, sem salto.`);
        this.schedule(POLL_OK_MS);
      } else {
        // snapshot novo mas já velho (ex.: 1ª carga vinda do cache):
        // ingere extrapolado, mas segue em ritmo de reconexão
        this.onFeedDown(typeof j.retryAfterMs === "number" ? j.retryAfterMs : 0);
      }
      if (!this.announced) {
        this.announced = true;
        this.onEvent(`📡 ADS-B conectado (${this.source}): ${this.total} aeronaves reais num raio de 55 km. Posições ao vivo como no FlightRadar24 — U liga/desliga.`);
      }
    } catch {
      if (!this.disposed) this.onFeedDown(0);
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
    if (e.model.imported) {
      e.model.imported.dispose();
      this.glbCount = Math.max(0, this.glbCount - 1);
    } else {
      const arr = this.pool.get(e.poolKey) ?? [];
      if (arr.length < 10) arr.push(e.model);
      this.pool.set(e.poolKey, arr);
    }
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
        // colisão pela geometria: volumes da spec resolvida na escala do
        // modelo (helicóptero tem volumes próprios); pose viva do grupo
        const volumes = HELI_TYPES.test(a.type || "")
          ? buildHelicopterVolumes(model.span)
          : buildAircraftVolumes(dimsForSpec(spec, scale));
        const dmg = this.registry.add({
          id: `adsb-${a.hex}`, name: `${cs} (TRÁFEGO REAL)`, kind: "aircraft", team: "neutral",
          center: pos.clone(), radius: Math.max(6, model.span * 0.42), hp: 160, points: -500, heat: 0.8, respawnMs: 0,
          volumes, poseQuat: model.group.quaternion,
          boundingRadius: boundingRadius(volumes), massKg: spec.mass * scale ** 3,
        });
        e = {
          hex: a.hex, model, identity, poolKey: key, label, dmg, data: a, pos, target: pos.clone(), vel,
          vsMs: a.vsFpm / 196.85, vsT: a.vsFpm / 196.85, velT: vel.clone(), trackRad, trackT: trackRad, bank: 0, pitch: 0, lastFix: now - Math.min(120, Math.max(0, a.seenSec || 0)) * 1000, prevTrack: trackRad, prevFixT: now, trailT: 0, phase: "live", phaseT: now, taxiDist: 0,
          gndSpd: 0, gndY: 0, gndDirX: 0, gndDirZ: -1, taxiPts: [], taxiIdx: 0,
          wasAirborne: !a.onGround, gndCtx: null, gndRwy: null,
          specId: identity.proceduralSpec, specScale: scale, glbTried: false,
        };
        dmg.onDestroyed = (_w, at) => {
          this.downed.add(a.hex);
          const ent0 = this.entries.get(a.hex);
          // combustível da spec resolvida (qualquer aeronave): explosão
          // proporcional, despedaçamento com peças independentes
          const fuelKg = byId(ent0?.specId ?? identity.proceduralSpec).fuelKg;
          const spd = ent0 ? Math.hypot(ent0.vel.x, ent0.vsMs, ent0.vel.z) : 60;
          this.fx.explosion(at, Math.max(12, explosionSize(model.span, fuelKg, Math.max(38, spd)) * 0.55));
          this.fx.breakBurst(at, model.span * 1.2, ent0?.vel ?? new THREE.Vector3());
          const ent = ent0;
          if (!ent) return;
          {
            const right = new THREE.Vector3(1, 0, 0).applyQuaternion(ent.model.group.quaternion);
            const up = new THREE.Vector3(0, 1, 0).applyQuaternion(ent.model.group.quaternion);
            for (const sep of [
              right.clone().multiplyScalar(-8).addScaledVector(up, 3),
              right.clone().multiplyScalar(8).addScaledVector(up, 3),
              up.clone().multiplyScalar(6),
              right.clone().multiplyScalar(-10),
              right.clone().multiplyScalar(10),
            ]) {
              this.fx.dropWreck({
                obj: null, pos: ent.pos.clone(),
                vel: ent.vel.clone().setY(ent.vsMs).multiplyScalar(0.88).add(sep),
                quat: ent.model.group.quaternion.clone(), span: ent.model.span * 0.24, quiet: true,
              });
            }
          }
          // sai do feed/registry, mas o modelo vira destroço em chamas até o chão
          this.entries.delete(ent.hex);
          this.registry.remove(ent.dmg);
          ent.label.visible = false;
          if (this.followHex === ent.hex) this.followHex = null;
          const vel = ent.vel.clone(); vel.y = ent.vsMs;
          this.fx.dropWreck({
            obj: ent.model.group, pos: ent.pos.clone(), vel,
            quat: ent.model.group.quaternion, span: ent.model.span,
            impactBlast: (speed) => speed >= explosionThreshold(fuelKg, "nose")
              ? explosionSize(ent.model.span, fuelKg, speed) : 0,
            fire: fireIntensity(fuelKg, 55),
            onImpact: (hit, _gy, _water, speed) => {
              if (speed >= explosionThreshold(fuelKg, "nose")) {
                this.registry.explode(hit, Math.max(30, explosionSize(ent.model.span, fuelKg, speed) * 0.9), 140, "blast", false, performance.now());
              }
            },
            onDone: () => {
              this.scene.remove(ent.model.group);
              if (ent.model.imported) {
                ent.model.imported.dispose();
                this.glbCount = Math.max(0, this.glbCount - 1);
              } else {
                const arr = this.pool.get(ent.poolKey) ?? [];
                if (arr.length < 10) arr.push(ent.model);
                this.pool.set(ent.poolKey, arr);
              }
            },
          });
        };
        this.entries.set(a.hex, e);
        this.maybeUpgradeGlb(e);
      } else {
        // Idade REAL do fix: o adsb.fi mantém a aeronave na lista com a
        // posição velha (seen_pos crescendo) durante pouso/taxi. Antes
        // lastFix=now a cada poll, então o gatilho de "feed sumiu" (>8 s)
        // nunca disparava e o dead-reckoning extrapolava reto na velocidade
        // de pouso — subindo montanha e indo para o oceano.
        const seenAge = Math.min(120, Math.max(0, a.seenSec || 0));
        e.lastFix = Math.max(e.lastFix, now - seenAge * 1000);
        e.data = a;
        e.dmg.name = `${a.flight || a.reg || a.hex.toUpperCase()} (TRÁFEGO REAL)`;
        if (!a.onGround && (altY > 50 || gsMs > 45)) e.wasAirborne = true;
        const synthGround = e.phase === "rollout" || e.phase === "taxi" || e.phase === "parked";
        if (synthGround) {
          // A sequência sintética no solo é dona da aeronave: fix novo NÃO
          // devolve para "live" (era isso que fazia seguir direto). Só volta
          // se o feed mostrar voo de verdade de novo (arremetida/decolagem).
          if (!a.onGround && seenAge < 5 && altY > (e.gndCtx?.level ?? 0) + 150 && gsMs > 50) {
            e.phase = "live"; e.phaseT = now; e.wasAirborne = true;
            e.pos.set(w.x, altY, w.z); e.target.copy(e.pos);
            e.vel.copy(vel); e.velT.copy(vel); e.trackRad = trackRad; e.trackT = trackRad;
          }
          continue;
        }
        if (e.phase === "synthetic" && a.onGround) {
          // toque confirmado pelo feed: assume a sequência no solo já
          e.pos.set(w.x, altY + e.model.gearH, w.z);
          e.vel.copy(vel); e.trackRad = trackRad;
          this.beginGround(e, now);
          continue;
        }
        if (e.phase === "synthetic" && seenAge >= 5) continue; // posição velha não cancela o pouso sintético
        if (e.phase !== "live") { e.phase = "live"; e.phaseT = now; }
        // TOQUE com feed vivo: pousou (estava voando, agora onGround rápido
        // na área de um aeroporto do catálogo) → a sequência sintética
        // assume na hora: freia, sai da pista, taxia ao pátio, estaciona e
        // some. Seguir o feed no solo era o bug: gs/track do rollout vêm
        // espaçados/velhos e a extrapolação seguia reta para fora.
        if (a.onGround && e.wasAirborne && gsMs > 12) {
          const near = this.nearestCtx(w.x, w.z, 900);
          if (near) {
            e.pos.set(w.x, near.ctx.level + e.model.gearH, w.z);
            e.vel.copy(vel); e.trackRad = trackRad; e.trackT = trackRad;
            this.beginGround(e, now, near.ctx, near.rwy);
            continue;
          }
        }
        // correção suave: a posição reportada já nasce velha (seenSec);
        // extrapola até "agora" para o alvo não ficar para trás e saltar.
        // No solo a extrapolação é curta: posição de taxi velha não pode
        // virar uma reta longa para fora do aeroporto.
        const age = a.onGround ? Math.min(2, seenAge) : Math.min(45, seenAge);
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
        this.maybeUpgradeGlb(e);
      }
    }
    // remove quem sumiu do feed (pousou fora do raio, transponder
    // desligado…). Durante queda do feed inteiro o limite no ar é bem
    // maior: extrapola, não some (ver extrapolateLimitMs).
    const feedDown = this.status !== "live";
    for (const e of [...this.entries.values()]) {
      if (!seen.has(e.hex) && e.phase === "live"
        && now - e.lastFix > extrapolateLimitMs(e.data.onGround, feedDown)) this.release(e);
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
   * Inicia a sequência no solo (toque com feed vivo, toque sintético ou feed
   * que sumiu já no solo): captura velocidade, escolhe uma saída da pista e
   * monta a rota de taxi até uma vaga no pátio DAQUELE aeroporto — ativo ou
   * vizinho do catálogo. Nível plano do platô do aeroporto; nunca o relevo.
   */
  private beginGround(e: Entry, now: number, ctxIn?: GroundCtx, rwyIn?: GroundRunway) {
    e.phase = "rollout"; e.phaseT = now; e.taxiDist = 0; e.taxiIdx = 1;
    e.gndSpd = Math.max(e.vel.length(), 8);
    e.vsT = 0; e.vsMs = 0; e.bank = 0;
    const near = ctxIn && rwyIn ? { ctx: ctxIn, rwy: rwyIn } : this.nearestCtx(e.pos.x, e.pos.z, 2500);
    if (!near) {
      // fora de qualquer aeroporto do catálogo: freia reto curto e estaciona
      e.gndCtx = null; e.gndRwy = null;
      e.gndY = groundHeight(e.pos.x, e.pos.z);
      e.pos.y = e.gndY + e.model.gearH;
      e.gndDirX = Math.sin(e.trackRad); e.gndDirZ = -Math.cos(e.trackRad);
      const ahead = e.pos.clone(); ahead.y = e.gndY;
      ahead.x += e.gndDirX * 500; ahead.z += e.gndDirZ * 500;
      const park = ahead.clone(); park.x += e.gndDirX * 60; park.z += e.gndDirZ * 60;
      e.taxiPts = [ahead, park, park.clone(), park.clone()];
      return;
    }
    const { ctx, rwy } = near;
    e.gndCtx = ctx; e.gndRwy = rwy;
    e.gndY = ctx.level;
    e.pos.y = e.gndY + e.model.gearH;
    // sentido de pouso = o do eixo da pista mais próximo do rumo atual
    const sign = e.vel.x * rwy.ux + e.vel.z * rwy.uz >= 0 ? 1 : -1;
    const dx = rwy.ux * sign, dz = rwy.uz * sign;
    e.gndDirX = dx; e.gndDirZ = dz;
    // vetor unitário para o lado do pátio, perpendicular ao sentido de pouso
    const px = -dz, pz = dx; // direita do sentido de pouso
    const side = px * ctx.outX + pz * ctx.outZ >= 0 ? 1 : -1;
    const ox = px * side, oz = pz * side;
    const cx = rwy.cx, cz = rwy.cz, len = rwy.len, wid = rwy.wid;
    const relX = e.pos.x - cx, relZ = e.pos.z - cz;
    const along = relX * dx + relZ * dz; // ao longo da pista, no sentido do pouso
    const across = relX * ox + relZ * oz; // deslocamento para o lado do pátio
    // saídas em -0,45/0/+0,45 do comprimento (conectores desenhados no
    // aeroporto ativo; nos vizinhos são saídas sintéticas equivalentes),
    // convertidas para o sentido do pouso; primeira à frente com folga,
    // senão sai perto da cabeceira final
    const exits = [-0.45, 0, 0.45].map((f) => f * len * sign).sort((a, b) => a - b);
    const exitAlong = exits.find((x) => x > along + 120) ?? len / 2 - 140;
    const at = (a: number, o: number) => new THREE.Vector3(
      cx + dx * a + ox * o, e.gndY, cz + dz * a + oz * o);
    const taxiwayOut = wid / 2 + 110; // taxiway paralela
    // vaga no pátio com deslocamento determinístico por hex (não empilha)
    let hash = 0;
    for (const ch of e.hex) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const apronAlong = (ctx.apronX - cx) * dx + (ctx.apronZ - cz) * dz + ((hash % 5) - 2) * 55;
    const apronOut = Math.max(taxiwayOut + 60, (ctx.apronX - cx) * ox + (ctx.apronZ - cz) * oz) + (hash % 3) * 45;
    if (Math.abs(across) > wid / 2 + 20 && e.gndSpd < 20) {
      // já estava fora da pista (taxiando/pátio): direto para a vaga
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
      const fixAge = now - e.lastFix;
      if (e.phase === "live") {
        // toque sem flag onGround (alt_baro atrasa): estava voando, chegou
        // ao nível do platô de um aeroporto do catálogo rápido → solo
        const nearTouch = e.wasAirborne && e.vel.length() > 25 && e.vsT < 1
          ? this.nearestCtx(e.pos.x, e.pos.z, 700) : null;
        if (nearTouch && e.pos.y <= nearTouch.ctx.level + e.model.gearH + 4) {
          this.beginGround(e, now, nearTouch.ctx, nearTouch.rwy);
        } else if (fixAge > 6000) {
          // feed sumiu/velho (idade real via seen_pos, não o poll)
          const near = this.nearestCtx(e.pos.x, e.pos.z, 12000);
          const aglCtx = near ? e.pos.y - near.ctx.level : agl;
          const aligned = near
            ? Math.abs(Math.sin(e.trackRad) * near.rwy.ux - Math.cos(e.trackRad) * near.rwy.uz) > 0.65
            : false;
          if (!e.data.onGround && near && aglCtx < 900 && e.vel.length() > 30
            && (e.vsT < -0.5 || aglCtx < 350 || aligned)) {
            // aproximação a aeroporto do catálogo (ativo ou vizinho):
            // completa o pouso sintético em vez de seguir reto/sumir
            e.phase = "synthetic"; e.phaseT = now;
            e.gndCtx = near.ctx; e.gndRwy = near.rwy;
          } else if (e.data.onGround && e.wasAirborne && e.vel.length() > 5) {
            this.beginGround(e, now);
          } else if (e.data.onGround && fixAge > 20000) {
            // no solo sem sequência (taxi/decolagem de quem nunca voou aqui)
            // e sem fix fresco: encerra em vez de extrapolar para fora
            this.release(e); continue;
          } else if (fixAge > extrapolateLimitMs(false, this.status !== "live")) {
            // sumiu com feed vivo: 25 s. Feed caído: extrapola até 3 min
            // pela velocidade conhecida — tempo parado, nunca.
            this.release(e); continue;
          }
          // sem sinal por muito tempo a razão vertical conhecida nivela
          // aos poucos (ninguém sobe/desce reto por 3 min); a velocidade
          // horizontal conhecida continua integral no dead-reckoning
          if (!e.data.onGround && fixAge > 25000) e.vsT *= Math.exp(-dt / 20);
        }
        // live no solo com fix velho: velocidade-alvo morre — nada de
        // dead-reckoning reto para fora do aeroporto
        if (e.phase === "live" && e.data.onGround && fixAge > 4000) {
          e.velT.multiplyScalar(Math.max(0, 1 - dt * 0.8));
          if (fixAge > 10000) e.velT.set(0, 0, 0);
        }
      }
      if (e.phase === "synthetic") {
        if (now - e.phaseT > 180000) { this.release(e); continue; }
        // mira um ponto do eixo da pista (do aeroporto certo) à frente:
        // alinha o rumo E corrige o deslocamento lateral
        const near = e.gndCtx && e.gndRwy
          ? { ctx: e.gndCtx, rwy: e.gndRwy }
          : this.nearestCtx(e.pos.x, e.pos.z, 12000);
        let level = gy0;
        if (near) {
          e.gndCtx = near.ctx; e.gndRwy = near.rwy; level = near.ctx.level;
          const sign = Math.sin(e.trackRad) * near.rwy.ux - Math.cos(e.trackRad) * near.rwy.uz >= 0 ? 1 : -1;
          const dx = near.rwy.ux * sign, dz = near.rwy.uz * sign;
          const along = (e.pos.x - near.rwy.cx) * dx + (e.pos.z - near.rwy.cz) * dz;
          const aimAlong = clamp(along + 900, -near.rwy.len / 2 + 250, near.rwy.len / 2 - 250);
          const aimX = near.rwy.cx + dx * aimAlong, aimZ = near.rwy.cz + dz * aimAlong;
          e.trackT = Math.atan2(aimX - e.pos.x, -(aimZ - e.pos.z));
        }
        const spd = Math.max(48, e.vel.length());
        e.velT.set(Math.sin(e.trackT) * spd, 0, -Math.cos(e.trackT) * spd);
        // flare até o nível do platô daquele aeroporto
        const aglL = e.pos.y - level;
        e.vsT = aglL < 30 ? -0.6 : clamp(-aglL / 16, -6, -1.2);
        e.bank *= Math.max(0, 1 - dt);
        if (aglL <= e.model.gearH + 0.5) this.beginGround(e, now, e.gndCtx ?? undefined, e.gndRwy ?? undefined);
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
        const Lc = e.gndCtx;
        if (Lc && e.gndRwy) {
          const dCenter = Math.hypot(e.pos.x - e.gndRwy.cx, e.pos.z - e.gndRwy.cz);
          const dApron = Math.hypot(e.pos.x - Lc.apronX, e.pos.z - Lc.apronZ);
          const alongC = (e.pos.x - e.gndRwy.cx) * e.gndDirX + (e.pos.z - e.gndRwy.cz) * e.gndDirZ;
          if ((dCenter > e.gndRwy.len / 2 + 1500 && dApron > 1500)
            || (e.phase === "rollout" && alongC > e.gndRwy.len / 2 + 250)) {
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
          if (e.gndRwy) {
            const along = (e.pos.x - e.gndRwy.cx) * e.gndDirX + (e.pos.z - e.gndRwy.cz) * e.gndDirZ;
            allowed = Math.min(allowed, Math.sqrt(64 + 7 * Math.max(e.gndRwy.len / 2 - along - 100, 0)));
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
          if (e.gndRwy) {
            // deslocamento lateral em relação ao eixo (perp. ao sentido)
            const px = -e.gndDirZ, pz = e.gndDirX;
            const across = (e.pos.x - e.gndRwy.cx) * px + (e.pos.z - e.gndRwy.cz) * pz;
            const corr = clamp(across / 250, -0.35, 0.35);
            hx -= px * corr; hz -= pz * corr;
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
            let desired = Math.abs(angErr) > 0.6 ? 4 : 11;
            if (last) desired = Math.min(desired, Math.max(2.5, dist * 0.15));
            e.gndSpd += clamp(desired - e.gndSpd, -2.5 * dt, 2.5 * dt);
            e.taxiDist += e.gndSpd * dt;
          }
          if (now - e.phaseT > 300000) { e.phase = "parked"; e.phaseT = now; }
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
      if (e.phase === "live") {
        // correção lenta quando o erro é grande (volta do sinal após
        // extrapolar): converge em ~10–15 s, sem teleporte
        const rate = correctionRate(e.pos.distanceTo(e.target));
        e.pos.lerp(e.target, 1 - Math.exp(-rate * dt));
      }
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
      e.dmg.vel = e.dmg.vel ?? new THREE.Vector3();
      e.dmg.vel.set(e.vel.x, e.vsMs, e.vel.z);
      e.dmg.rotY = -e.trackRad;

      const parked = e.phase === "parked" || (ground && e.phase === "live" && e.data.gsKt < 2);
      e.model.gear.visible = ground || e.pos.y - gy < 300;
      if (e.model.prop) e.model.prop.rotation.z += dt * (parked ? 0 : 45);
      if (e.model.rotor) e.model.rotor.rotation.y += dt * (parked ? 4 : 28);
      if (e.model.tailRotor) e.model.tailRotor.rotation.x += dt * (parked ? 8 : 55);
      for (const s of e.model.strobes) s.visible = !parked && now % 1300 < 70;
      for (const b of e.model.beacons) b.visible = !parked && now % 1000 < 120;
      e.label.visible = labelsOn && dist < LABEL_DIST;
      if (!e.model.imported && dist < 18000) this.maybeUpgradeGlb(e);
      if (e.model.imported) {
        const gearPos = ground || e.pos.y - gy < 300 ? 1 : 0;
        e.model.imported.update(dt, {
          rollIn: clamp(-e.bank * 2, -1, 1), pitchIn: clamp(-e.pitch * 2, -1, 1), yawIn: 0,
          flaps: ground ? 0.4 : e.pos.y - gy < 600 ? 0.7 : 0,
          spoilerPos: e.phase === "rollout" && e.gndSpd > 15 ? 1 : 0,
          gearPos, gearDown: gearPos > 0.5,
          eng: parked ? 0 : ground ? 0.35 : 0.65,
        });
        e.model.imported.updateLod(playerPos);
      }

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
  /** Rótulos p/ escala de tela constante no motor de voo. */
  /** grupos visíveis p/ extinção atmosférica no motor (etapa 4) */
  aircraftGroups(): { group: THREE.Group; pos: THREE.Vector3; label: THREE.Sprite }[] {
    return [...this.entries.values()].filter((e) => e.model.group.visible)
      .map((e) => ({ group: e.model.group, pos: e.pos, label: e.label }));
  }

  labelSprites(): { label: THREE.Sprite; pos: THREE.Vector3 }[] {
    return [...this.entries.values()].filter((e) => e.model.group.visible).map((e) => ({ label: e.label, pos: e.pos }));
  }

  contacts(): { hex: string; cs: string; type: string; lat: number; lon: number; pos: THREE.Vector3; vel: THREE.Vector3; altFt: number; gsKt: number; trackDeg: number; onGround: boolean; specId: string; specScale: number; span: number; quat: THREE.Quaternion }[] {
    if (!this.enabled) return [];
    return [...this.entries.values()]
      .filter((e) => e.model.group.visible)
      .map((e) => ({
        hex: e.hex,
        cs: e.data.flight || e.data.reg || e.hex.toUpperCase(),
        type: e.data.type || "ADSB",
        // posição extrapolada (não a última reportada): mapa/radar
        // continuam andando durante a queda do feed
        ...(() => { const [la, lo] = this.frame.toLatLon(e.pos.x, e.pos.z); return { lat: la, lon: lo }; })(),
        pos: e.pos,
        vel: e.vel,
        altFt: e.data.onGround ? this.elevM * FT : (e.pos.y + this.elevM) * FT,
        gsKt: e.vel.length() * 1.94384,
        trackDeg: ((e.trackRad * 180) / Math.PI + 360) % 360,
        onGround: e.data.onGround,
        // etapa 10: identidade/envergadura/pose p/ esteira e contrail
        // nascerem da aeronave real (massa da spec × escala³, como na colisão)
        specId: e.specId,
        specScale: e.specScale,
        span: e.model.span,
        quat: e.model.group.quaternion,
      }));
  }

  private toInfo(e: Entry): LiveFlightInfo {
    const [lat, lon] = this.frame.toLatLon(e.pos.x, e.pos.z);
    return {
      hex: e.hex,
      cs: e.data.flight || e.data.reg || e.hex.toUpperCase(),
      type: e.data.type || e.data.category || "—",
      reg: e.data.reg,
      desc: e.data.desc,
      squawk: e.data.squawk,
      // valores extrapolados ao vivo: painel/mapa não congelam sem sinal
      altFt: e.data.onGround ? this.elevM * FT : (e.pos.y + this.elevM) * FT,
      gsKt: Math.round(e.vel.length() * 1.94384),
      vsFpm: Math.round((e.data.onGround ? 0 : e.vsMs) * 196.85),
      distKm: e.pos.distanceTo(this.playerPos) / 1000,
      onGround: e.data.onGround,
      emergency: emergencyOf(e.data),
      lat,
      lon,
      trackDeg: ((e.trackRad * 180) / Math.PI + 360) % 360,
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

  /**
   * Contatos normalizados p/ a torre do simulador controlar o tráfego ADS-B
   * em aproximação do aeroporto ATIVO (alt, razão vertical, distância e rumo
   * ao aeroporto, solo efetivo incl. sequência sintética de pouso/táxi).
   */
  approachContacts(): AdsbTowerContact[] {
    if (!this.enabled) return [];
    const now = performance.now();
    const rwyHeading = this.layout
      ? ((Math.atan2(this.layout.dir.x, -this.layout.dir.z) * 180) / Math.PI + 360) % 360
      : undefined;
    return [...this.entries.values()].map((e) => {
      const synthGround = e.phase === "rollout" || e.phase === "taxi" || e.phase === "parked";
      const onGround = e.data.onGround || synthGround;
      const near = this.nearestCtx(e.pos.x, e.pos.z, 90);
      return {
        hex: e.hex,
        callsign: e.data.flight || e.data.reg || e.hex.toUpperCase(),
        altFt: onGround ? this.elevM * FT : e.data.altFt,
        gsKt: synthGround ? e.gndSpd * 1.94384 : e.data.gsKt,
        vsFpm: onGround ? 0 : e.data.vsFpm,
        trackDeg: e.data.trackDeg,
        onGround,
        distAirportKm: Math.hypot(e.pos.x, e.pos.z) / 1000,
        bearingToAirportDeg: ((Math.atan2(-e.pos.x, e.pos.z) * 180) / Math.PI + 360) % 360,
        onRunway: Boolean(near && near.ctx.icao === this.activeIcao && Math.abs(near.across) <= near.rwy.wid / 2 + 25 && Math.abs(near.along) <= near.rwy.len / 2),
        runwayHeadingDeg: rwyHeading,
        wasAirborne: e.wasAirborne,
        ageSec: Math.max(0, (now - e.lastFix) / 1000),
        synthetic: e.phase !== "live",
      };
    });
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
      ageSec: Math.round((performance.now() - (this.lastOk || this.startedAt)) / 1000),
      retryInSec: this.status === "live" ? 0
        : Math.max(0, Math.ceil((this.nextPollAt - performance.now()) / 1000)),
      count: this.entries.size,
      total: this.total,
      flights,
    };
  }

  dispose() {
    this.disposed = true;
    window.clearTimeout(this.timer);
    for (const e of [...this.entries.values()]) this.release(e);
    this.pool.clear();
  }
}