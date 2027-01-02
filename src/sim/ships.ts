import * as THREE from "three";
import type { GeoFrame } from "./geo";
import { attachSingleLabel, makeLabel, stripAircraftLabels } from "./models";
import {
  SHIP_KIND_LABEL, distKm, extrapolateShip, mergeRealSynthetic,
  type ShipContact, type ShipKind,
} from "@/lib/shipData";

// Navios no mundo: AIS real (Open Waters AIS via /api/ships, caixa de
// ~150 km ao redor do jogador) + sintético de porto onde não há
// cobertura AIS. Real identificado como REAL na etiqueta, sintético
// como SIMULAÇÃO (regra do Chris, 02/01/2027). Modelo 3D procedural
// por tipo/tamanho AIS, esteira de espuma em movimento, LOD: modelo
// perto (<=60 km, teto 40), etiqueta <=30 km, longe só contato no mapa.

const FETCH_RADIUS_KM = 150;
const POLL_MS = 30_000;
const MODEL_MAX_DIST_M = 60_000;
const MODEL_CAP = 40;
const TOTAL_CAP = 60;

interface ShipEntry {
  contact: ShipContact;
  group: THREE.Group | null;
  label: THREE.Sprite | null;
  wake: THREE.Mesh | null;
  pos: THREE.Vector3;
  distM: number;
  bobPhase: number;
}

const MAT = {
  hullDark: new THREE.MeshStandardMaterial({ color: 0x2b3440, roughness: 0.85 }),
  hullRed: new THREE.MeshStandardMaterial({ color: 0x7a2e26, roughness: 0.85 }),
  hullBlue: new THREE.MeshStandardMaterial({ color: 0x24425e, roughness: 0.85 }),
  deck: new THREE.MeshStandardMaterial({ color: 0x4a5560, roughness: 0.95 }),
  white: new THREE.MeshStandardMaterial({ color: 0xe8edf2, roughness: 0.7 }),
  funnel: new THREE.MeshStandardMaterial({ color: 0x1c2128, roughness: 0.8 }),
  tank: new THREE.MeshStandardMaterial({ color: 0x8a4b32, roughness: 0.8 }),
  sail: new THREE.MeshStandardMaterial({ color: 0xf2f0e6, roughness: 0.9, side: THREE.DoubleSide }),
};
const CONTAINER_COLORS = [0xb8452e, 0x2e6db8, 0x2ea86b, 0xd98a2b, 0x7a4bb8, 0x3aa6a0]
  .map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 }));

let wakeTexture: THREE.CanvasTexture | null = null;
function getWakeTexture(): THREE.CanvasTexture {
  if (wakeTexture) return wakeTexture;
  const cv = document.createElement("canvas");
  cv.width = 128; cv.height = 256;
  const ctx = cv.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, "rgba(255,255,255,0.85)");
  grad.addColorStop(0.35, "rgba(240,248,255,0.38)");
  grad.addColorStop(1, "rgba(240,248,255,0)");
  ctx.fillStyle = grad;
  // V da esteira: duas faixas divergindo da popa + miolo turbulento
  ctx.beginPath();
  ctx.moveTo(58, 0); ctx.lineTo(70, 0); ctx.lineTo(126, 256); ctx.lineTo(96, 256);
  ctx.closePath(); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(58, 0); ctx.lineTo(70, 0); ctx.lineTo(32, 256); ctx.lineTo(2, 256);
  ctx.closePath(); ctx.fill();
  const grad2 = ctx.createLinearGradient(0, 0, 0, 160);
  grad2.addColorStop(0, "rgba(255,255,255,0.55)");
  grad2.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = grad2;
  ctx.fillRect(52, 0, 24, 160);
  wakeTexture = new THREE.CanvasTexture(cv);
  return wakeTexture;
}

/** casco em planta (proa em -Z) extrudado na altura do bordo livre */
function hullMesh(lengthM: number, beamM: number, freeboardM: number, mat: THREE.Material): THREE.Mesh {
  const L = lengthM, B = beamM;
  const s = new THREE.Shape();
  s.moveTo(0, -L / 2); // proa
  s.quadraticCurveTo(B / 2, -L * 0.32, B / 2, -L * 0.08);
  s.lineTo(B / 2, L * 0.42);
  s.quadraticCurveTo(B / 2, L / 2, B * 0.34, L / 2);
  s.lineTo(-B * 0.34, L / 2);
  s.quadraticCurveTo(-B / 2, L / 2, -B / 2, L * 0.42);
  s.lineTo(-B / 2, -L * 0.08);
  s.quadraticCurveTo(-B / 2, -L * 0.32, 0, -L / 2);
  const geo = new THREE.ExtrudeGeometry(s, { depth: freeboardM, bevelEnabled: false });
  geo.rotateX(Math.PI / 2); // planta XZ, extrusão p/ baixo a partir do convés
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = freeboardM * 0.55; // linha d'água: parte do casco submersa
  return mesh;
}

function box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

/** modelo procedural por tipo e dimensões reais do AIS */
export function buildShipModel(kind: ShipKind, lengthM: number, beamM: number): THREE.Group {
  const g = new THREE.Group();
  const L = lengthM, B = beamM;
  const freeboard = Math.max(1.2, Math.min(9, L * 0.045));
  const deckY = freeboard * 0.55;
  const hullMat = kind === "tanker" ? MAT.hullRed : kind === "passenger" || kind === "pleasure" || kind === "sailing" ? MAT.white : kind === "cargo" ? MAT.hullBlue : MAT.hullDark;
  g.add(hullMesh(L, B, freeboard, hullMat));
  const bridge = (zFrac: number, wFrac = 0.82, h = Math.max(3, L * 0.055)) => {
    g.add(box(B * wFrac, h, Math.max(4, L * 0.07), MAT.white, 0, deckY + h / 2, L * zFrac));
    g.add(box(B * 0.3, h * 0.7, Math.max(3, L * 0.035), MAT.funnel, 0, deckY + h + h * 0.3, L * (zFrac + 0.045)));
  };
  switch (kind) {
    case "cargo": {
      // pilhas de contêineres coloridos entre proa e superestrutura de popa
      const rows = Math.max(2, Math.floor(B / 9));
      const bays = Math.max(3, Math.floor(L / 26));
      for (let bay = 0; bay < bays; bay++) {
        for (let row = 0; row < rows; row++) {
          const stack = 1 + ((bay * 7 + row * 3) % 3);
          for (let lvl = 0; lvl < stack; lvl++) {
            const ch = Math.max(2.4, L * 0.016);
            g.add(box(B / rows - 0.6, ch, L / bays - 2,
              CONTAINER_COLORS[(bay + row + lvl) % CONTAINER_COLORS.length],
              (row - (rows - 1) / 2) * (B / rows),
              deckY + ch / 2 + lvl * ch,
              -L * 0.34 + (bay + 0.5) * ((L * 0.62) / bays)));
          }
        }
      }
      bridge(0.4);
      break;
    }
    case "tanker": {
      // convés de tanques: cilindros baixos + manifold central
      const tanks = Math.max(3, Math.floor(L / 34));
      for (let i = 0; i < tanks; i++) {
        const cyl = new THREE.Mesh(
          new THREE.CylinderGeometry(B * 0.36, B * 0.36, L / tanks - 3, 12), MAT.tank);
        cyl.rotation.x = Math.PI / 2;
        cyl.position.set(0, deckY + B * 0.1, -L * 0.34 + (i + 0.5) * ((L * 0.64) / tanks));
        g.add(cyl);
      }
      bridge(0.4);
      break;
    }
    case "passenger": {
      // conveses brancos empilhados (cruzeiro/ferry)
      const decks = 4;
      for (let i = 0; i < decks; i++) {
        const h = Math.max(2.6, L * 0.018);
        g.add(box(B * (0.92 - i * 0.08), h, L * (0.78 - i * 0.07), MAT.white,
          0, deckY + h / 2 + i * h, L * 0.02 + i * L * 0.012));
      }
      g.add(box(B * 0.34, Math.max(4, L * 0.035), Math.max(4, L * 0.05), MAT.funnel,
        0, deckY + decks * Math.max(2.6, L * 0.018) + L * 0.014, L * 0.22));
      break;
    }
    case "fishing": {
      g.add(box(B * 0.7, Math.max(2.2, L * 0.12), L * 0.24, MAT.white, 0, deckY + L * 0.06, -L * 0.08));
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, L * 0.55, 6), MAT.funnel);
      mast.position.set(0, deckY + L * 0.27, L * 0.18);
      g.add(mast);
      break;
    }
    case "tug": {
      g.add(box(B * 0.78, Math.max(3, L * 0.16), L * 0.3, MAT.white, 0, deckY + L * 0.08, -L * 0.05));
      g.add(box(B * 0.42, Math.max(3.4, L * 0.18), L * 0.14, MAT.funnel, 0, deckY + L * 0.2, L * 0.14));
      break;
    }
    case "sailing": {
      const mastH = L * 1.15;
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, mastH, 6), MAT.funnel);
      mast.position.set(0, deckY + mastH / 2, -L * 0.05);
      g.add(mast);
      const sailShape = new THREE.Shape();
      sailShape.moveTo(0, 0); sailShape.lineTo(0, mastH * 0.92); sailShape.lineTo(L * 0.42, mastH * 0.06);
      sailShape.closePath();
      const sail = new THREE.Mesh(new THREE.ShapeGeometry(sailShape), MAT.sail);
      sail.rotation.y = Math.PI / 2;
      sail.position.set(0, deckY + 1, -L * 0.05);
      g.add(sail);
      break;
    }
    default: {
      g.add(box(B * 0.8, Math.max(2.6, L * 0.05), L * 0.16, MAT.white, 0, deckY + L * 0.025, L * 0.3));
      g.add(box(B * 0.7, Math.max(1.6, L * 0.02), L * 0.4, MAT.deck, 0, deckY + L * 0.01, -L * 0.12));
      break;
    }
  }
  return g;
}

export class ShipSystem {
  enabled = true;
  private entries = new Map<string, ShipEntry>();
  private realShips: ShipContact[] = [];
  private attribution = "";
  private hasFetched = false;
  private fetching = false;
  private nextPollAt = 0;
  private fetchLat = 999;
  private fetchLon = 999;
  private mergeT = 0;
  private timeS = 0;

  constructor(
    private scene: THREE.Scene,
    private frame: GeoFrame,
    private seaY: number,
  ) {}

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on) for (const e of this.entries.values()) if (e.group) e.group.visible = false;
  }

  summary(): string {
    let real = 0, syn = 0;
    for (const e of this.entries.values()) (e.contact.real ? real++ : syn++);
    if (!this.hasFetched) return "buscando AIS…";
    const parts: string[] = [];
    if (real) parts.push(`${real} reais AIS`);
    if (syn) parts.push(`${syn} sintéticos de porto`);
    if (!parts.length) return "nenhum navio na área (sem cobertura AIS nem porto perto)";
    return parts.join(" · ") + (this.attribution ? ` — ${this.attribution}` : "");
  }

  /** contatos p/ o mapa (todos, inclusive LOD distante só-dado) */
  contacts(nowMs: number) {
    if (!this.enabled) return [];
    return [...this.entries.values()].map((e) => {
      const p = extrapolateShip(e.contact, nowMs);
      return {
        id: e.contact.id, name: e.contact.name, lat: p.lat, lon: p.lon,
        hdg: e.contact.headingDeg, sogKt: Math.round(e.contact.sogKt * 10) / 10,
        real: e.contact.real, kind: SHIP_KIND_LABEL[e.contact.kind],
      };
    });
  }

  /** alvo seguido pela câmera: posição viva mesmo fora do LOD de modelo */
  followView(id: string): { pos: THREE.Vector3; headingDeg: number; lengthM: number } | null {
    const e = this.entries.get(id);
    if (!e || !this.enabled) return null;
    const p = extrapolateShip(e.contact, Date.now());
    const w = this.frame.toWorld(p.lat, p.lon);
    return { pos: new THREE.Vector3(w.x, this.seaY, w.z), headingDeg: e.contact.headingDeg, lengthM: e.contact.lengthM };
  }

  /** fichinha do navio seguido */
  followInfo(id: string) {
    const e = this.entries.get(id);
    if (!e || !this.enabled) return null;
    const c = e.contact;
    const p = extrapolateShip(c, Date.now());
    const navLabel = c.navStatus === 1 ? "ancorado" : c.navStatus === 5 ? "atracado"
      : c.navStatus === 6 ? "encalhado" : c.sogKt > 0.5 ? "navegando" : "parado";
    return {
      name: c.name, real: c.real, kindLabel: SHIP_KIND_LABEL[c.kind],
      lat: p.lat, lon: p.lon, sogKt: c.sogKt, headingDeg: c.headingDeg,
      mmsi: c.mmsi, lengthM: c.lengthM, beamM: c.beamM, navLabel,
    };
  }

  labelSprites(): { label: THREE.Sprite; pos: THREE.Vector3 }[] {
    const out: { label: THREE.Sprite; pos: THREE.Vector3 }[] = [];
    if (!this.enabled) return out;
    for (const e of this.entries.values()) {
      if (e.label && e.group?.visible) out.push({ label: e.label, pos: e.pos });
    }
    return out;
  }

  private maybeFetch(lat: number, lon: number) {
    const now = performance.now();
    if (this.fetching || now < this.nextPollAt) return;
    const movedKm = distKm(lat, lon, this.fetchLat, this.fetchLon);
    if (this.hasFetched && movedKm < 40 && now - (this.nextPollAt - POLL_MS) < POLL_MS) return;
    this.fetching = true;
    this.fetchLat = lat; this.fetchLon = lon;
    this.nextPollAt = now + POLL_MS;
    void fetch(`/api/ships?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&distKm=${FETCH_RADIUS_KM}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        this.hasFetched = true;
        if (!j || !Array.isArray(j.ships)) return;
        this.realShips = j.ships as ShipContact[];
        if (typeof j.attribution === "string" && j.attribution) this.attribution = j.attribution;
        if (typeof j.retryAfterMs === "number" && j.retryAfterMs > POLL_MS) {
          this.nextPollAt = performance.now() + j.retryAfterMs;
        }
        this.mergeT = 0; // funde já no próximo update
      })
      .catch(() => { this.hasFetched = true; /* sem rede: sintético de porto assume */ })
      .finally(() => { this.fetching = false; });
  }

  /** funde real×sintético e reconcilia entradas (uma por navio) */
  private reconcile(lat: number, lon: number) {
    const nowMs = Date.now();
    const merged = this.hasFetched
      ? mergeRealSynthetic(this.realShips, lat, lon, FETCH_RADIUS_KM, TOTAL_CAP, nowMs)
      : [];
    const seen = new Set<string>();
    for (const contact of merged) {
      seen.add(contact.id);
      const prev = this.entries.get(contact.id);
      if (prev) {
        // mesmo navio: atualiza o dado, mantém modelo/etiqueta (sem duplicar)
        const changedKind = prev.contact.kind !== contact.kind ||
          Math.abs(prev.contact.lengthM - contact.lengthM) > 25;
        prev.contact = contact;
        if (changedKind && prev.group) this.dropModel(prev);
      } else {
        this.entries.set(contact.id, {
          contact, group: null, label: null, wake: null,
          pos: new THREE.Vector3(), distM: Infinity,
          bobPhase: (contact.id.length * 1.7) % (Math.PI * 2),
        });
      }
    }
    for (const [id, e] of this.entries) {
      if (!seen.has(id)) {
        this.dropModel(e);
        this.entries.delete(id);
      }
    }
  }

  private dropModel(e: ShipEntry) {
    if (!e.group) return;
    stripAircraftLabels(e.group);
    e.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | undefined;
      // materiais compartilhados (MAT/contêineres) não são descartados;
      // só o da esteira, que é por navio
      if (o === e.wake) mat?.dispose();
    });
    this.scene.remove(e.group);
    e.group = null; e.label = null; e.wake = null;
  }

  private ensureModel(e: ShipEntry, labelsOn: boolean) {
    const c = e.contact;
    if (!e.group) {
      e.group = buildShipModel(c.kind, c.lengthM, c.beamM);
      // esteira de espuma atrás da popa (+Z local), só em movimento
      const wakeLen = Math.max(60, c.lengthM * 3.2);
      const wake = new THREE.Mesh(
        new THREE.PlaneGeometry(Math.max(14, c.beamM * 2.6), wakeLen),
        new THREE.MeshBasicMaterial({
          map: getWakeTexture(), transparent: true, opacity: 0,
          depthWrite: false, toneMapped: false,
        }),
      );
      wake.rotation.x = -Math.PI / 2;
      wake.position.set(0, 0.35, c.lengthM / 2 + wakeLen / 2 - 4);
      wake.renderOrder = 2;
      e.wake = wake;
      e.group.add(wake);
      this.scene.add(e.group);
    }
    if (labelsOn && !e.label) {
      const name = c.name.length > 22 ? c.name.slice(0, 22) : c.name;
      e.label = makeLabel(
        name,
        c.real ? "#34d399" : "#fbbf24",
        c.real
          ? `AIS REAL · ${SHIP_KIND_LABEL[c.kind]} · ${Math.round(c.lengthM)}m`
          : `SIMULAÇÃO · ${SHIP_KIND_LABEL[c.kind]} · ${Math.round(c.lengthM)}m`,
      );
      e.label.position.y = Math.max(10, c.lengthM * 0.16);
      attachSingleLabel(e.group, e.label); // exatamente uma etiqueta por navio
    }
    if (!labelsOn && e.label) {
      stripAircraftLabels(e.group);
      e.label = null;
    }
  }

  update(dt: number, playerPos: THREE.Vector3, labelsOn: boolean) {
    this.timeS += dt;
    if (!this.enabled) return;
    const [lat, lon] = this.frame.toLatLon(playerPos.x, playerPos.z);
    this.maybeFetch(lat, lon);
    this.mergeT -= dt;
    if (this.mergeT <= 0) {
      this.mergeT = 2; // sintético anda; real refresca no poll
      this.reconcile(lat, lon);
    }
    const nowMs = Date.now();
    const sorted = [...this.entries.values()];
    for (const e of sorted) {
      const p = extrapolateShip(e.contact, nowMs);
      const w = this.frame.toWorld(p.lat, p.lon);
      e.pos.set(w.x, this.seaY, w.z);
      e.distM = Math.hypot(w.x - playerPos.x, w.z - playerPos.z);
    }
    sorted.sort((a, b) => a.distM - b.distM);
    let models = 0;
    for (const e of sorted) {
      const showModel = e.distM <= MODEL_MAX_DIST_M && models < MODEL_CAP;
      if (!showModel) {
        if (e.group) e.group.visible = false;
        continue;
      }
      models++;
      this.ensureModel(e, labelsOn);
      const g = e.group!;
      g.visible = true;
      const c = e.contact;
      // balanço suave no mar (navio grande balança menos)
      const bobAmp = Math.max(0.15, Math.min(1.1, 60 / c.lengthM));
      g.position.set(e.pos.x, this.seaY + Math.sin(this.timeS * 0.5 + e.bobPhase) * 0.35 * bobAmp, e.pos.z);
      g.rotation.set(
        Math.sin(this.timeS * 0.42 + e.bobPhase) * 0.008 * bobAmp,
        -(c.headingDeg * Math.PI) / 180,
        Math.sin(this.timeS * 0.36 + e.bobPhase * 1.3) * 0.014 * bobAmp,
      );
      if (e.wake) {
        const mat = e.wake.material as THREE.MeshBasicMaterial;
        const target = c.sogKt > 2 ? Math.min(0.75, 0.18 + c.sogKt * 0.045) : 0;
        mat.opacity += (target - mat.opacity) * Math.min(1, dt * 0.8);
        e.wake.visible = mat.opacity > 0.02;
      }
    }
  }

  dispose() {
    for (const e of this.entries.values()) this.dropModel(e);
    this.entries.clear();
  }
}
