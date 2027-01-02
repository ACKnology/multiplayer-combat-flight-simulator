import * as THREE from "three";
import { GeoFrame, ElevationCache, loadImage, tileUrls, MAP_PROVIDERS, type MapProvider } from "./geo";
import { AIRPORTS, NEARBY_AIRPORT_RADIUS_M } from "./airports";
import { DYNAMIC_AIRPORT_RADIUS_M } from "./longFlight";
import type { StreamedAirport } from "@/lib/airportData";
import { applyCurvature, applyHorizonFade } from "./horizonRender";

export type Quality = "low" | "medium" | "high";

export interface FlatZone {
  cx: number; cz: number; ux: number; uz: number; halfLen: number; halfWid: number;
  /** altura do platô em relação à elevação do aeroporto principal (m);
   *  0/ausente = aeroporto principal, outro valor = aeroporto vizinho */
  level?: number;
}

// ---- amostrador global (usado por física, armas, IA) ----
let active: Terrain | null = null;
export function setActiveTerrain(t: Terrain | null) { active = t; }
/**
 * Nível do "plateau" do aeroporto: dentro das zonas planas o terreno (físico E
 * renderizado — a mesma função!) é elevado a +0,12 m, e os planos pintados
 * (pista/taxiway/pátio) flutuam ~1,2 cm acima. Como a ordem de desenho é fixa
 * (terreno → decks, via renderOrder), empates de quantização viram vitórias
 * determinísticas do deck — o flickering era exatamente um empate indeterminado.
 */
export const DECK_LEVEL = 0.12;
export function groundHeight(x: number, z: number): number {
  return active ? active.height(x, z) : 0;
}
export function isWater(x: number, z: number): boolean { return active ? active.isWater(x, z) : false; }

/** Terra (fora do oceano) nunca fica abaixo disto (m MSL): praias e baixadas
 *  ficam claramente acima do plano da água, sem afundar nem disputar o depth buffer. */
export const LAND_MIN_M = 1.5;
/** Rampa visual da plataforma continental: -SHELF_TOP na linha da costa até
 *  -SHELF_DEPTH a SHELF_RUN metros mar adentro. */
const SHELF_TOP = 6, SHELF_DEPTH = 40, SHELF_RUN = 400;
/** Máscara de oceano: grade em torno do jogador. */
const MASK_CELL = 200, MASK_HALF = 50000, MASK_N = (MASK_HALF * 2) / MASK_CELL;
/** semente segura de oceano aberto (batimetria claramente negativa) */
const OCEAN_SEED_M = -5;

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

function n2(x: number, z: number) {
  return (
    Math.sin(x * 0.00042 + 1.7) * Math.cos(z * 0.00038 - 0.6) +
    0.5 * Math.sin(x * 0.0011 - 3.1) * Math.cos(z * 0.0009 + 2.2) +
    0.25 * Math.sin(x * 0.0027 + 0.4) * Math.sin(z * 0.0031)
  );
}

interface TileEntry {
  key: string; z: number; x: number; y: number;
  mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; tex: THREE.Texture | null;
  pendingElev: boolean; state: "queued" | "loading" | "done" | "error"; prio: number;
}

export class Terrain {
  readonly mode: "procedural" | "map";
  readonly group = new THREE.Group();
  readonly elev = new ElevationCache();
  readonly frame: GeoFrame;
  readonly elevM: number;
  /** platôs achatados ativos: aeroporto de partida + catálogo próximo
   *  (dinâmico, voo longo: o destino ganha platô ao se aproximar) */
  zones: FlatZone[] = [];
  readonly provider: MapProvider;
  readonly quality: Quality;
  lakes: { x: number; z: number; r: number }[] = [];
  coastal = false;
  readonly seaY: number;
  private tiles = new Map<string, TileEntry>();
  private queue: TileEntry[] = [];
  private inflight = 0;
  private placeholder: THREE.DataTexture;
  private oceanPlaceholder: THREE.DataTexture;
  private anisotropy: number;
  private centerKey = "";
  private lastUpdate = 0;
  private lastElevVersion = 0;
  private disposed = false;
  private grid: Float32Array | null = null;
  private gridN = 0;
  private gridSize = 0;
  // máscara de oceano (modo mapa): 1 = oceano conectado ao mar aberto
  private mask: Uint8Array | null = null;
  /** distância (m) até a terra mais próxima, só para células de oceano */
  private shoreDist: Float32Array | null = null;
  private maskCx = 0;
  private maskCz = 0;
  private maskVersion = -1;
  private maskAt = 0;
  // voo longo: platôs/pistas desenhadas dos aeroportos do catálogo perto
  // da aeronave (destino utilizável), reconstruídos ao mudar o conjunto
  // ou ao reancorar o GeoFrame (a escala ao redor muda)
  private baseZones: FlatZone[] = [];
  private dynamicZones: FlatZone[] = [];
  private dynamicDecks = new THREE.Group();
  private dynamicKey = "";
  private dynamicCx = Infinity;
  private dynamicCz = Infinity;
  /** aeroportos que já nascem com deck estático do world.ts (vizinhos da
   *  partida) + o principal: o dinâmico não duplica o pavimento deles */
  private staticDeckIcaos = new Set<string>();
  /** aeroportos do mundo (OurAirports) transmitidos por proximidade:
   *  dentro do raio dinâmico ganham platô + pista pousável como os do
   *  catálogo; fora, só marcador no mapa (engine). Teto de decks p/
   *  performance em região densa. */
  private streamed: StreamedAirport[] = [];

  constructor(o: { frame: GeoFrame; elevM: number; zones: FlatZone[]; provider: MapProvider; quality: Quality; anisotropy: number }) {
    this.frame = o.frame;
    this.elevM = o.elevM;
    this.baseZones = [...o.zones];
    for (const a of AIRPORTS) {
      const c = o.frame.toWorld(a.lat, a.lon);
      if (Math.hypot(c.x, c.z) <= NEARBY_AIRPORT_RADIUS_M) this.staticDeckIcaos.add(a.icao);
    }
    this.provider = o.provider;
    this.quality = o.quality;
    this.anisotropy = o.anisotropy;
    this.mode = o.provider === "procedural" ? "procedural" : "map";
    this.seaY = -o.elevM;
    this.placeholder = new THREE.DataTexture(new Uint8Array([92, 106, 80, 255]), 1, 1);
    this.placeholder.colorSpace = THREE.SRGBColorSpace;
    this.placeholder.needsUpdate = true;
    // tile de oceano ainda sem imagem (ou com erro): cor de mar fundo,
    // nunca o verde-terra — quadradão verde/azul-claro no meio do mar
    // era o tile faltante desenhado chapado (Chris, Mar do Japão)
    this.oceanPlaceholder = new THREE.DataTexture(new Uint8Array([29, 74, 99, 255]), 1, 1);
    this.oceanPlaceholder.colorSpace = THREE.SRGBColorSpace;
    this.oceanPlaceholder.needsUpdate = true;
    this.group.add(this.dynamicDecks);
    this.refreshDynamicAirports(0, 0, true);
  }

  /**
   * Aeroportos do catálogo dentro do raio dinâmico da aeronave ganham
   * platô achatado no nível real deles + pista desenhada sobre a imagem
   * (destino do voo longo pousável de verdade, não só o aeroporto de
   * partida e vizinhos). Fora do raio, somem. Reconstrói só quando o
   * conjunto muda ou em force (reancoragem do GeoFrame muda a escala).
   */
  /** lista transmitida pelo servidor (proximidade); força reconstrução */
  setStreamedAirports(list: StreamedAirport[], px: number, pz: number) {
    this.streamed = list;
    this.refreshDynamicAirports(px, pz, true);
  }

  refreshDynamicAirports(px: number, pz: number, force = false) {
    if (!force && Math.hypot(px - this.dynamicCx, pz - this.dynamicCz) < 20000) return;
    this.dynamicCx = px;
    this.dynamicCz = pz;
    const near = AIRPORTS.filter((a) => {
      const c = this.frame.toWorld(a.lat, a.lon);
      return Math.hypot(c.x - px, c.z - pz) <= DYNAMIC_AIRPORT_RADIUS_M;
    });
    // transmitidos (OurAirports): mesmo raio, sem duplicar o catálogo,
    // mais próximos primeiro, teto de 40 aeroportos com deck/platô
    const catalogIcaos = new Set(AIRPORTS.map((a) => a.icao));
    const nearStreamed = this.streamed
      .filter((a) => !catalogIcaos.has(a.icao) && !catalogIcaos.has(a.ident))
      .map((a) => {
        const c = this.frame.toWorld(a.lat, a.lon);
        return { a, d: Math.hypot(c.x - px, c.z - pz) };
      })
      .filter((x) => x.d <= DYNAMIC_AIRPORT_RADIUS_M)
      .sort((x, y) => x.d - y.d)
      .slice(0, 40)
      .map((x) => x.a);
    const key = near.map((a) => a.icao).join(",") + "|" +
      nearStreamed.map((a) => a.ident).join(",");
    if (!force && key === this.dynamicKey) return;
    this.dynamicKey = key;
    const zones: FlatZone[] = [];
    // limpa decks anteriores
    for (const m of [...this.dynamicDecks.children]) {
      const mesh = m as THREE.Mesh;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      this.dynamicDecks.remove(mesh);
    }
    const deckMat = () => applyCurvature(applyHorizonFade(new THREE.MeshStandardMaterial({
      color: 0x3a3d42, roughness: 0.95,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6,
    })));
    for (const a of near) {
      const level = a.elevM - this.elevM;
      for (const r of a.runways) {
        const p0 = this.frame.toWorld(r.le.lat, r.le.lon);
        const q0 = this.frame.toWorld(r.he.lat, r.he.lon);
        const dx = q0.x - p0.x, dz = q0.z - p0.z;
        const lenC = Math.hypot(dx, dz) || 1;
        const len = Math.max(lenC, r.lengthM);
        const cx = (p0.x + q0.x) / 2, cz = (p0.z + q0.z) / 2;
        const ux = dx / lenC, uz = dz / lenC;
        zones.push({
          cx, cz, ux, uz,
          halfLen: len / 2 + 200, halfWid: r.widthM / 2 + 240, level,
        });
        if (this.staticDeckIcaos.has(a.icao)) continue; // deck estático já existe
        const deck = new THREE.Mesh(
          new THREE.PlaneGeometry(len, r.widthM).rotateX(-Math.PI / 2), deckMat(),
        );
        deck.position.set(cx, level + DECK_LEVEL + 0.012, cz);
        deck.rotation.y = Math.atan2(-uz, ux);
        deck.receiveShadow = true;
        deck.renderOrder = 1;
        this.dynamicDecks.add(deck);
      }
    }
    for (const a of nearStreamed) {
      const level = a.elevFt * 0.3048 - this.elevM;
      for (const r of a.runways) {
        const p0 = this.frame.toWorld(r.leLat, r.leLon);
        const q0 = this.frame.toWorld(r.heLat, r.heLon);
        const dx = q0.x - p0.x, dz = q0.z - p0.z;
        const lenC = Math.hypot(dx, dz) || 1;
        const len = Math.max(lenC, r.lengthM);
        const wid = Math.max(12, r.widthM);
        const cx = (p0.x + q0.x) / 2, cz = (p0.z + q0.z) / 2;
        const ux = dx / lenC, uz = dz / lenC;
        zones.push({
          cx, cz, ux, uz,
          halfLen: len / 2 + 200, halfWid: wid / 2 + 240, level,
        });
        const deck = new THREE.Mesh(
          new THREE.PlaneGeometry(len, wid).rotateX(-Math.PI / 2), deckMat(),
        );
        deck.position.set(cx, level + DECK_LEVEL + 0.012, cz);
        deck.rotation.y = Math.atan2(-uz, ux);
        deck.receiveShadow = true;
        deck.renderOrder = 1;
        this.dynamicDecks.add(deck);
        // linha central: pista legível de longe sem textura por aeroporto
        const stripe = new THREE.Mesh(
          new THREE.PlaneGeometry(len * 0.92, Math.min(1.2, wid * 0.04)).rotateX(-Math.PI / 2),
          applyCurvature(applyHorizonFade(new THREE.MeshStandardMaterial({
            color: 0xd8dde2, roughness: 0.9,
            polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -8,
          }))),
        );
        stripe.position.set(cx, level + DECK_LEVEL + 0.02, cz);
        stripe.rotation.y = Math.atan2(-uz, ux);
        stripe.renderOrder = 1;
        this.dynamicDecks.add(stripe);
      }
    }
    this.dynamicZones = zones;
    this.zones = [...this.baseZones, ...this.dynamicZones];
  }

  /**
   * GeoFrame reancorado (escala nova ao redor) ou resetado (respawn):
   * tiles/máscara/platôs dinâmicos foram construídos com a escala antiga
   * e são refeitos no lugar; o cache de elevação (chave com wrap) fica.
   * Nenhuma coordenada de mundo muda — só o mapeamento geográfico.
   */
  onFrameReanchored(px: number, pz: number) {
    // preserva mesh/material/textura de cada tile (sem pop p/ placeholder
    // nem re-download): só a posição/tamanho e a malha de relevo mudam
    // com a escala nova; o sync seguinte ajusta o conjunto desejado
    for (const t of this.tiles.values()) {
      const o = this.frame.tileOrigin(t.z, t.x, t.y);
      const size = this.frame.tileSize(t.z);
      const { geo, pending } = this.tileGeometry(o.x, o.z, size, this.segFor(t.z), t.z);
      t.mesh.geometry.dispose();
      t.mesh.geometry = geo;
      t.mesh.position.set(o.x + size / 2, 0, o.z + size / 2);
      t.mesh.updateMatrix();
      t.pendingElev = pending;
    }
    this.centerKey = "";
    this.mask = null;
    this.shoreDist = null;
    this.maskVersion = -1;
    this.lastElevVersion = -1;
    this.refreshDynamicAirports(px, pz, true);
    if (this.mode === "map") {
      this.sync(px, pz);
      this.refreshOceanMask(px, pz, performance.now(), true);
    }
  }

  // ------------------------------------------------------------ amostragem
  height(x: number, z: number): number {
    return this.rawHeight(x, z) + DECK_LEVEL * this.flatWeight(x, z);
  }

  /**
   * Altura exclusiva da malha visual dos tiles.
   *
   * Oceano = água conectada ao mar aberto (máscara por flood fill), não
   * simplesmente "altitude <= 0,5 m". Assim:
   *  - terra (praia, restinga, baixada, erro do DEM abaixo de 0) nunca fica
   *    abaixo de LAND_MIN_M e não afunda;
   *  - o fundo do mar desce em rampa a partir da costa (-6 m na linha d'água
   *    até -40 m em ~400 m), dando separação geométrica real do plano do
   *    oceano e eliminando o Z-fighting.
   * Montanhas e relevo acima de LAND_MIN_M ficam intactos.
   *
   * Se a amostra ainda não existe, mantém-se a altura física temporária; os
   * tiles pendentes são reconstruídos quando o cache de elevação é atualizado.
   */
  private visualHeight(x: number, z: number): number {
    if (this.mode !== "map") return this.height(x, z);

    const { w, level } = this.flatBlend(x, z);
    // Aeroportos e demais platôs permanecem idênticos à superfície física.
    if (w > 0.3) return this.height(x, z);

    const [mx, my] = this.frame.toMerc(x, z);
    const e = this.elev.sample(mx, my);
    if (e === null) return this.height(x, z);

    let visualElevation: number;
    const ocean = this.oceanWeight(x, z, e);
    if (ocean <= 0) {
      visualElevation = Math.max(e, LAND_MIN_M);
    } else {
      // rampa da plataforma continental pela distância da costa; batimetria
      // real mais funda que a rampa é preservada
      const d = this.shoreDistance(x, z);
      const ramp = -SHELF_TOP - (SHELF_DEPTH - SHELF_TOP) * smooth(0, SHELF_RUN, d);
      const sea = Math.min(e, ramp);
      // transição contínua na linha da costa (célula parcialmente oceano)
      visualElevation = ocean >= 1 ? sea : LAND_MIN_M + (sea - LAND_MIN_M) * ocean;
    }
    const base = visualElevation - this.elevM;
    return base * (1 - w) + level * w + DECK_LEVEL * w;
  }

  /** superfície crua (sem plateau), usada pelo build da grade procedural */
  rawHeight(x: number, z: number): number {
    if (this.mode === "procedural" && this.grid) {
      const half = this.gridSize / 2;
      const step = this.gridSize / (this.gridN - 1);
      const fx = (x + half) / step, fz = (z + half) / step;
      if (fx >= 0 && fz >= 0 && fx < this.gridN - 1 && fz < this.gridN - 1) {
        const ix = Math.floor(fx), iz = Math.floor(fz), ax = fx - ix, az = fz - iz, n = this.gridN, g = this.grid;
        return (g[iz * n + ix] * (1 - ax) + g[iz * n + ix + 1] * ax) * (1 - az) + (g[(iz + 1) * n + ix] * (1 - ax) + g[(iz + 1) * n + ix + 1] * ax) * az;
      }
    }
    const { w, level } = this.flatBlend(x, z);
    if (w >= 1) return level;
    let h: number;
    if (this.mode === "map") {
      const [mx, my] = this.frame.toMerc(x, z);
      const e = this.elev.sample(mx, my);
      h = e === null ? 0 : (this.oceanWeight(x, z, e) >= 0.5 ? Math.max(e, 0) : Math.max(e, LAND_MIN_M)) - this.elevM;
    } else {
      h = this.procHeight(x, z);
    }
    return h * (1 - w) + level * w;
  }

  // ------------------------------------------------------------ máscara de oceano
  /** 0 = terra, 1 = oceano (bilinear entre células). Fora da grade, cai no
   *  critério simples pela elevação. */
  private oceanWeight(x: number, z: number, e: number): number {
    const m = this.mask;
    if (!m) return e <= 0 ? 1 : 0;
    const fx = (x - this.maskCx + MASK_HALF) / MASK_CELL - 0.5;
    const fz = (z - this.maskCz + MASK_HALF) / MASK_CELL - 0.5;
    if (fx < 0 || fz < 0 || fx >= MASK_N - 1 || fz >= MASK_N - 1) return e <= 0 ? 1 : 0;
    const ix = Math.floor(fx), iz = Math.floor(fz), ax = fx - ix, az = fz - iz, n = MASK_N;
    const v = (m[iz * n + ix] * (1 - ax) + m[iz * n + ix + 1] * ax) * (1 - az) + (m[(iz + 1) * n + ix] * (1 - ax) + m[(iz + 1) * n + ix + 1] * ax) * az;
    // borda nítida mas contínua: 0 abaixo de 0,25, 1 acima de 0,75. Além da
    // máscara (200 m), a própria amostra precisa estar no nível do mar ou
    // abaixo: praia estreita com elevação > 0 (Charitas, Jurujuba) nunca é
    // puxada para o fundo do mar só por estar perto da água.
    return smooth(0.25, 0.75, v) * (1 - smooth(-0.5, 0.5, e));
  }

  private shoreDistance(x: number, z: number): number {
    const d = this.shoreDist;
    if (!d) return SHELF_RUN;
    const fx = (x - this.maskCx + MASK_HALF) / MASK_CELL - 0.5;
    const fz = (z - this.maskCz + MASK_HALF) / MASK_CELL - 0.5;
    if (fx < 0 || fz < 0 || fx >= MASK_N - 1 || fz >= MASK_N - 1) return SHELF_RUN;
    const ix = Math.floor(fx), iz = Math.floor(fz), ax = fx - ix, az = fz - iz, n = MASK_N;
    return (d[iz * n + ix] * (1 - ax) + d[iz * n + ix + 1] * ax) * (1 - az) + (d[(iz + 1) * n + ix] * (1 - ax) + d[(iz + 1) * n + ix + 1] * ax) * az;
  }

  /**
   * Oceano = células com elevação <= 0 conectadas (flood fill) a sementes de
   * mar aberto (batimetria <= OCEAN_SEED_M). Bolsões isolados abaixo de 0
   * (erros do DEM em baixadas e praias) viram terra. Depois, distância até a
   * terra mais próxima (chamfer 3-4) para a rampa da plataforma.
   * Retorna true se a máscara mudou.
   */
  private buildOceanMask(cx: number, cz: number): boolean {
    const n = MASK_N, N = n * n;
    const elev = new Float32Array(N);
    const known = new Uint8Array(N);
    for (let j = 0; j < n; j++) {
      const z = cz - MASK_HALF + (j + 0.5) * MASK_CELL;
      for (let i = 0; i < n; i++) {
        const x = cx - MASK_HALF + (i + 0.5) * MASK_CELL;
        const [mx, my] = this.frame.toMerc(x, z);
        const e = this.elev.sample(mx, my);
        if (e !== null) { elev[j * n + i] = e; known[j * n + i] = 1; }
      }
    }
    const mask = new Uint8Array(N);
    const stack: number[] = [];
    for (let k = 0; k < N; k++) if (known[k] && elev[k] <= OCEAN_SEED_M) { mask[k] = 1; stack.push(k); }
    while (stack.length) {
      const k = stack.pop()!;
      const i = k % n, j = (k - i) / n;
      const nb = [i > 0 ? k - 1 : -1, i < n - 1 ? k + 1 : -1, j > 0 ? k - n : -1, j < n - 1 ? k + n : -1];
      for (const q of nb) {
        if (q < 0 || mask[q] || !known[q] || elev[q] > 0) continue;
        mask[q] = 1;
        stack.push(q);
      }
    }
    // distância até a terra (só importa dentro de SHELF_RUN)
    const INF = 1e9;
    const dist = new Float32Array(N);
    for (let k = 0; k < N; k++) dist[k] = mask[k] ? INF : 0;
    const a = MASK_CELL, b = MASK_CELL * Math.SQRT2;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i; let v = dist[k]; if (v === 0) continue;
      if (i > 0) v = Math.min(v, dist[k - 1] + a);
      if (j > 0) {
        v = Math.min(v, dist[k - n] + a);
        if (i > 0) v = Math.min(v, dist[k - n - 1] + b);
        if (i < n - 1) v = Math.min(v, dist[k - n + 1] + b);
      }
      dist[k] = v;
    }
    for (let j = n - 1; j >= 0; j--) for (let i = n - 1; i >= 0; i--) {
      const k = j * n + i; let v = dist[k]; if (v === 0) continue;
      if (i < n - 1) v = Math.min(v, dist[k + 1] + a);
      if (j < n - 1) {
        v = Math.min(v, dist[k + n] + a);
        if (i < n - 1) v = Math.min(v, dist[k + n + 1] + b);
        if (i > 0) v = Math.min(v, dist[k + n - 1] + b);
      }
      dist[k] = v;
    }
    // célula de oceano vizinha da terra: a linha d'água fica no meio dela
    for (let k = 0; k < N; k++) if (mask[k]) dist[k] = Math.min(SHELF_RUN * 2, Math.max(0, dist[k] - MASK_CELL / 2));

    const prev = this.mask;
    let changed = !prev || cx !== this.maskCx || cz !== this.maskCz;
    if (!changed && prev) for (let k = 0; k < N; k++) if (prev[k] !== mask[k]) { changed = true; break; }
    this.mask = mask;
    this.shoreDist = dist;
    this.maskCx = cx;
    this.maskCz = cz;
    return changed;
  }

  /** reconstrói a máscara quando o relevo carregado muda ou o jogador se afasta */
  private refreshOceanMask(px: number, pz: number, now: number, force = false) {
    if (this.mode !== "map") return;
    const far = Math.hypot(px - this.maskCx, pz - this.maskCz) > MASK_HALF * 0.4;
    const stale = this.elev.version !== this.maskVersion;
    if (!force && !(far || (stale && now - this.maskAt > 4000))) return;
    const snap = (v: number) => Math.round(v / MASK_CELL) * MASK_CELL;
    const cx = far || !this.mask ? snap(px) : this.maskCx, cz = far || !this.mask ? snap(pz) : this.maskCz;
    this.maskVersion = this.elev.version;
    this.maskAt = now;
    if (this.buildOceanMask(cx, cz)) {
      // a costa mudou: refaz a malha dos tiles já construídos
      for (const t of this.tiles.values()) t.pendingElev = true;
      this.lastElevVersion = -1;
    }
  }

  isWaterRaw(x: number, z: number): boolean {
    if (this.mode === "map") {
      const [mx, my] = this.frame.toMerc(x, z);
      const e = this.elev.sample(mx, my);
      return e !== null && this.oceanWeight(x, z, e) >= 0.5;
    }
    return this.lakes.some((l) => (x - l.x) ** 2 + (z - l.z) ** 2 < (l.r * 0.75) ** 2);
  }

  isWater(x: number, z: number): boolean {
    if (this.flatWeight(x, z) > 0.3) return false;
    return this.isWaterRaw(x, z);
  }

  /** Máscara de oceano p/ o shader do mar realista (world.ts): grade de
   *  MASK_N×MASK_N células de MASK_CELL m centrada em (cx,cz) — mask 1 =
   *  oceano conectado ao mar aberto, shoreDist = distância (m) até a
   *  terra. `version` muda quando a máscara é reconstruída. Null antes
   *  da primeira construção (o shader cai p/ mar aberto uniforme). */
  oceanMaskData(): {
    mask: Uint8Array; shoreDist: Float32Array;
    cx: number; cz: number; half: number; n: number; version: number;
  } | null {
    if (!this.mask || !this.shoreDist) return null;
    return {
      mask: this.mask, shoreDist: this.shoreDist,
      cx: this.maskCx, cz: this.maskCz,
      half: MASK_HALF, n: MASK_N, version: this.maskVersion,
    };
  }

  flatWeight(x: number, z: number): number {
    return this.flatBlend(x, z).w;
  }

  /** peso do achatamento + nível do platô da zona dominante */
  private flatBlend(x: number, z: number): { w: number; level: number } {
    let w = 0, level = 0;
    for (const f of this.zones) {
      const dx = x - f.cx, dz = z - f.cz;
      const a = Math.abs(dx * f.ux + dz * f.uz) - f.halfLen;
      const c = Math.abs(-dx * f.uz + dz * f.ux) - f.halfWid;
      const d = Math.hypot(Math.max(a, 0), Math.max(c, 0));
      const ww = 1 - smooth(0, this.mode === "map" ? 1000 : 1600, d);
      if (ww > w) { w = ww; level = f.level ?? 0; }
      if (w >= 1) break;
    }
    return { w, level };
  }

  procHeight(x: number, z: number): number {
    const d = Math.hypot(x, z);
    const hills = Math.max(0, n2(x, z)) * 380 * smooth(2500, 8000, d);
    const ridge = Math.max(0, n2(x * 0.45 + 9000, z * 0.45 - 4000)) * 1400 * smooth(9000, 19000, d);
    let h = hills + ridge;
    for (const l of this.lakes) {
      const ld = Math.hypot(x - l.x, z - l.z);
      if (ld < l.r) h = THREE.MathUtils.lerp(h, -22, 1 - smooth(l.r * 0.55, l.r, ld));
    }
    return h;
  }

  // ------------------------------------------------------------ inicialização
  async init(onProgress: (text: string, pct: number) => void): Promise<void> {
    if (this.mode === "procedural") {
      this.buildProcedural();
      onProgress("Terreno procedural gerado", 1);
      return;
    }
    const [mx, my] = this.frame.toMerc(0, 0);
    const reqs = this.elevTiles(mx, my);
    let done = 0;
    onProgress("Baixando relevo real (AWS Terrain Tiles)…", 0.02);
    await Promise.race([
      Promise.all(
        reqs.map(([z, x, y]) =>
          this.elev.request(z, x, y).then(() => {
            done++;
            onProgress(`Relevo real ${done}/${reqs.length}`, 0.02 + (0.33 * done) / reqs.length);
          })
        )
      ),
      new Promise((r) => setTimeout(r, 12000)),
    ]);
    this.lastElevVersion = this.elev.version;
    this.refreshOceanMask(0, 0, performance.now(), true);
    this.detectCoast();
    this.centerKey = "";
    this.sync(0, 0);
    const name = MAP_PROVIDERS.find((p) => p.id === this.provider)?.name ?? this.provider;
    const t0 = performance.now();
    while (!this.disposed && performance.now() - t0 < 14000) {
      const all = [...this.tiles.values()];
      const near = all.filter((t) => t.z === 15);
      const fin = (t: TileEntry) => t.state === "done" || t.state === "error";
      const loaded = all.filter(fin).length;
      onProgress(`Imagens ${name}: ${loaded}/${all.length} tiles`, 0.35 + (0.65 * loaded) / Math.max(1, all.length));
      if (near.filter(fin).length >= near.length * 0.9 && loaded >= all.length * 0.6) break;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  private detectCoast() {
    let sea = 0, tot = 0;
    for (let i = -12; i <= 12; i++)
      for (let j = -12; j <= 12; j++) {
        const [mx, my] = this.frame.toMerc(i * 1800, j * 1800);
        const e = this.elev.sample(mx, my);
        if (e === null) continue;
        tot++;
        if (this.oceanWeight(i * 1800, j * 1800, e) >= 0.5) sea++;
      }
    this.coastal = tot > 0 && sea > 6;
  }

  // ------------------------------------------------------------ procedural
  private buildProcedural() {
    // lago em local livre de pistas
    for (const [lx, lz] of [[-5200, 5600], [5600, 5200], [-5600, -5200], [5200, -5600]]) {
      if (this.flatWeight(lx, lz) < 0.02) {
        this.lakes.push({ x: lx, z: lz, r: 1500 });
        break;
      }
    }
    const size = 60000;
    const seg = this.quality === "low" ? 150 : this.quality === "medium" ? 210 : 270;
    const n = seg + 1;
    const geo = new THREE.PlaneGeometry(size, size, seg, seg);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const grid = new Float32Array(n * n);
    const cGrass = new THREE.Color(0x4a6a30), cGrass2 = new THREE.Color(0x5f7a38), cFarm = new THREE.Color(0x8b8a4c),
      cDry = new THREE.Color(0x9a8f5e), cRock = new THREE.Color(0x6f675d), cSnow = new THREE.Color(0xeef2f5),
      cSand = new THREE.Color(0xa99b6c), cForest = new THREE.Color(0x2f4a22);
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      // o grid armazena o valor CRU (o plateau é somado por height() na leitura,
      // exatamente como em rawHeight → height dos tiles: mesma superfície física)
      const fb = this.flatBlend(x, z);
      const h = this.procHeight(x, z) * (1 - fb.w) + fb.level * fb.w;
      pos.setY(i, h);
      grid[i] = h;
      const v = n2(x * 2.1 + 500, z * 2.1 - 300);
      const v2 = n2(x * 5.3 - 900, z * 4.7 + 1200);
      tmp.copy(v > 0.45 ? cFarm : v > 0.2 ? cDry : v < -0.55 ? cForest : v2 > 0.3 ? cGrass2 : cGrass);
      if (h > 420) tmp.lerp(cRock, smooth(420, 1000, h));
      if (h > 1150) tmp.lerp(cSnow, smooth(1150, 1600, h));
      if (this.flatWeight(x, z) > 0.5) tmp.lerp(cSand, 0.18);
      for (const l of this.lakes) {
        const ld = Math.hypot(x - l.x, z - l.z);
        if (ld < l.r * 1.1) tmp.lerp(cSand, 1 - smooth(l.r * 0.8, l.r * 1.1, ld));
      }
      tmp.multiplyScalar(0.9 + Math.random() * 0.18);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    this.grid = grid;
    this.gridN = n;
    this.gridSize = size;

    // textura de detalhe (ruído) multiplicada pelas cores
    const cv = document.createElement("canvas");
    cv.width = cv.height = 256;
    const c = cv.getContext("2d")!;
    const img = c.createImageData(256, 256);
    for (let i = 0; i < 256 * 256; i++) {
      const g = 205 + Math.random() * 50;
      img.data[i * 4] = g;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = g;
      img.data[i * 4 + 3] = 255;
    }
    c.putImageData(img, 0, 0);
    for (let i = 0; i < 90; i++) {
      c.fillStyle = `rgba(${60 + Math.random() * 60},${70 + Math.random() * 50},40,0.12)`;
      c.beginPath();
      c.arc(Math.random() * 256, Math.random() * 256, 4 + Math.random() * 18, 0, Math.PI * 2);
      c.fill();
    }
    const detail = new THREE.CanvasTexture(cv);
    detail.wrapS = detail.wrapT = THREE.RepeatWrapping;
    detail.repeat.set(size / 70, size / 70);
    detail.colorSpace = THREE.SRGBColorSpace;
    detail.anisotropy = this.anisotropy;
    // curvatura visual (etapa 8): vértices descem d²/2R no shader;
    // a altura física (height/groundHeight) continua plana
    const mesh = new THREE.Mesh(geo, applyCurvature(applyHorizonFade(new THREE.MeshStandardMaterial({ vertexColors: true, map: detail, roughness: 1, metalness: 0 }))));
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  // ------------------------------------------------------------ tiles de mapa (LOD)
  private blocks(mx: number, my: number) {
    const c10x = Math.floor(mx * 1024), c10y = Math.floor(my * 1024);
    const half = (f: number) => Math.floor(f) - (f - Math.floor(f) < 0.5 ? 1 : 0);
    return { c10x, c10y, b11x: half(mx * 2048), b11y: half(my * 2048), b13x: half(mx * 8192), b13y: half(my * 8192) };
  }

  private elevTiles(mx: number, my: number): [number, number, number][] {
    const b = this.blocks(mx, my);
    const out: [number, number, number][] = [];
    for (let x = b.b11x * 2; x < b.b11x * 2 + 4; x++) for (let y = b.b11y * 2; y < b.b11y * 2 + 4; y++) out.push([12, x, y]);
    for (let x = b.c10x - 2; x <= b.c10x + 2; x++) for (let y = b.c10y - 2; y <= b.c10y + 2; y++) out.push([10, x, y]);
    return out;
  }

  private desired(mx: number, my: number) {
    const b = this.blocks(mx, my);
    const out: { z: number; x: number; y: number }[] = [];
    // anel distante z10 ao redor da área z11: empurra a borda quadrada
    // dos tiles p/ >= 2 tiles z10 da aeronave em qualquer direção. É o
    // que dá espaço p/ o degradê radial do solo (applyHorizonFade)
    // terminar ANTES da borda — sem isso, em altitude (fog ralo) o
    // quadrado dos tiles aparecia no horizonte (relato do Chris a
    // 23 mil pés, de novo). O miolo 3x3 z10 já é coberto pelos z11.
    for (let x = b.c10x - 2; x <= b.c10x + 2; x++)
      for (let y = b.c10y - 2; y <= b.c10y + 2; y++) {
        if (x >= b.c10x - 1 && x <= b.c10x + 1 && y >= b.c10y - 1 && y <= b.c10y + 1) continue;
        out.push({ z: 10, x, y });
      }
    for (let x = b.c10x * 2 - 2; x <= b.c10x * 2 + 3; x++)
      for (let y = b.c10y * 2 - 2; y <= b.c10y * 2 + 3; y++) {
        if (x >= b.b11x && x <= b.b11x + 1 && y >= b.b11y && y <= b.b11y + 1) continue;
        out.push({ z: 11, x, y });
      }
    for (let x = b.b11x * 4; x < b.b11x * 4 + 8; x++)
      for (let y = b.b11y * 4; y < b.b11y * 4 + 8; y++) {
        if (x >= b.b13x && x <= b.b13x + 1 && y >= b.b13y && y <= b.b13y + 1) continue;
        out.push({ z: 13, x, y });
      }
    for (let x = b.b13x * 4; x < b.b13x * 4 + 8; x++) for (let y = b.b13y * 4; y < b.b13y * 4 + 8; y++) out.push({ z: 15, x, y });
    return { out, key: `${b.c10x},${b.c10y},${b.b11x},${b.b11y},${b.b13x},${b.b13y}` };
  }

  private segFor(z: number) {
    const q = this.quality === "low" ? 0.6 : this.quality === "medium" ? 0.85 : 1;
    return Math.round((z >= 15 ? 18 : z >= 13 ? 22 : z >= 11 ? 18 : 12) * q);
  }

  private elevReady(x0: number, z0: number, size: number, tz: number): boolean {
    const need = tz >= 13 ? 12 : 10;
    const n = 2 ** need;
    for (const [px, pz] of [[x0, z0], [x0 + size, z0], [x0, z0 + size], [x0 + size, z0 + size]]) {
      const [mx, my] = this.frame.toMerc(Math.min(px, x0 + size - 1), Math.min(pz, z0 + size - 1));
      if (!this.elev.settled(need, Math.floor(mx * n), Math.floor(my * n))) return false;
    }
    return true;
  }

  private tileGeometry(x0: number, z0: number, size: number, seg: number, tz: number) {
    const n = seg + 1, m = n + 2, step = size / seg;
    const cx = x0 + size / 2, cz = z0 + size / 2;
    const H = new Float32Array(m * m);
    // A malha renderizada usa o fundo visual submerso; consultas físicas
    // continuam usando height()/rawHeight() e não recebem essa profundidade.
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) H[j * m + i] = this.visualHeight(x0 + (i - 1) * step, z0 + (j - 1) * step);
    const vCount = n * n + 8 * n;
    const pos = new Float32Array(vCount * 3), nor = new Float32Array(vCount * 3), uv = new Float32Array(vCount * 2);
    const col = new Float32Array(vCount * 3).fill(1);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        pos[k * 3] = x0 + i * step - cx;
        pos[k * 3 + 1] = H[(j + 1) * m + i + 1];
        pos[k * 3 + 2] = z0 + j * step - cz;
        const nx = H[(j + 1) * m + i] - H[(j + 1) * m + i + 2];
        const nz = H[j * m + i + 1] - H[(j + 2) * m + i + 1];
        const ny = 2 * step;
        const L = Math.hypot(nx, ny, nz);
        nor[k * 3] = nx / L;
        nor[k * 3 + 1] = ny / L;
        nor[k * 3 + 2] = nz / L;
        uv[k * 2] = i / seg;
        uv[k * 2 + 1] = 1 - j / seg;
      }
    const idx: number[] = [];
    for (let j = 0; j < seg; j++)
      for (let i = 0; i < seg; i++) {
        const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    // saias para esconder frestas entre níveis de LOD
    const edges = [
      Array.from({ length: n }, (_, i) => i),
      Array.from({ length: n }, (_, i) => (n - 1) * n + i),
      Array.from({ length: n }, (_, j) => j * n),
      Array.from({ length: n }, (_, j) => j * n + n - 1),
    ];
    const drop = 10 + size * 0.0016;
    let v = n * n;
    for (const e of edges) {
      const top = v;
      for (const k of e) {
        pos.copyWithin(v * 3, k * 3, k * 3 + 3);
        nor.copyWithin(v * 3, k * 3, k * 3 + 3);
        uv.copyWithin(v * 2, k * 2, k * 2 + 2);
        v++;
      }
      const bot = v;
      for (const k of e) {
        pos.copyWithin(v * 3, k * 3, k * 3 + 3);
        pos[v * 3 + 1] -= drop;
        nor.copyWithin(v * 3, k * 3, k * 3 + 3);
        uv.copyWithin(v * 2, k * 2, k * 2 + 2);
        // saia dissolve p/ um tom de horizonte: sem listra/linha de
        // montagem entre níveis de LOD vista de cima
        col[v * 3] = 0.42; col[v * 3 + 1] = 0.52; col[v * 3 + 2] = 0.62;
        v++;
      }
      for (let t = 0; t < n - 1; t++) {
        const a = top + t, b = top + t + 1, c = bot + t, d = bot + t + 1;
        idx.push(a, c, b, b, c, d, a, b, c, b, d, c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    return { geo, pending: !this.elevReady(x0, z0, size, tz) };
  }

  /** tile predominantemente oceano? (centro + cantos pela máscara/
   *  elevação; sem dado de elevação ainda, assume terra — o placeholder
   *  é trocado quando a imagem chega) */
  private tileMostlyOcean(x0: number, z0: number, size: number): boolean {
    let ocean = 0, known = 0;
    for (const [fx, fz] of [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]] as const) {
      const x = x0 + size * fx, z = z0 + size * fz;
      const [mx, my] = this.frame.toMerc(x, z);
      const e = this.elev.sample(mx, my);
      if (e === null) continue;
      known++;
      if (this.oceanWeight(x, z, e) >= 0.5) ocean++;
    }
    return known > 0 && ocean / known >= 0.6;
  }

  private makeTile(z: number, x: number, y: number): TileEntry {
    const o = this.frame.tileOrigin(z, x, y);
    const size = this.frame.tileSize(z);
    const { geo, pending } = this.tileGeometry(o.x, o.z, size, this.segFor(z), z);
    // albedo levemente reduzido: as imagens de satélite já trazem iluminação "assada"
    const oceanTile = this.tileMostlyOcean(o.x, o.z, size);
    const mat = applyCurvature(applyHorizonFade(new THREE.MeshStandardMaterial({
      map: oceanTile ? this.oceanPlaceholder : this.placeholder,
      color: oceanTile ? 0xffffff : 0xb4b4b4, roughness: 1, metalness: 0, vertexColors: true,
    }))); // curvatura + degradê p/ o horizonte (sem quadrado dos tiles)
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(o.x + size / 2, 0, o.z + size / 2);
    mesh.receiveShadow = z >= 15;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
    return { key: `${z}/${x}/${y}`, z, x, y, mesh, mat, tex: null, pendingElev: pending, state: "queued", prio: 0 };
  }

  private sync(px: number, pz: number) {
    const [mx, my] = this.frame.toMerc(px, pz);
    const { out, key } = this.desired(mx, my);
    if (key === this.centerKey) return;
    this.centerKey = key;
    const want = new Set(out.map((t) => `${t.z}/${t.x}/${t.y}`));
    for (const [k, t] of this.tiles) {
      if (want.has(k)) continue;
      this.group.remove(t.mesh);
      t.mesh.geometry.dispose();
      t.mat.dispose();
      t.tex?.dispose();
      this.tiles.delete(k);
    }
    for (const w of out) {
      const k = `${w.z}/${w.x}/${w.y}`;
      if (this.tiles.has(k)) continue;
      const t = this.makeTile(w.z, w.x, w.y);
      this.tiles.set(k, t);
      this.queue.push(t);
    }
    for (const t of this.queue) {
      const o = this.frame.tileOrigin(t.z, t.x, t.y), s = this.frame.tileSize(t.z);
      const d = Math.hypot(o.x + s / 2 - px, o.z + s / 2 - pz);
      t.prio = d / (t.z >= 15 ? 5 : t.z >= 13 ? 1.6 : t.z >= 11 ? 1 : 0.55); // anel z10 carrega por último
    }
    this.queue = this.queue.filter((t) => this.tiles.has(t.key) && t.state === "queued").sort((a, b) => a.prio - b.prio);
    for (const [z, x, y] of this.elevTiles(mx, my)) void this.elev.request(z, x, y);
    this.pump();
  }

  private pump() {
    while (this.inflight < 10 && this.queue.length) {
      const t = this.queue.shift()!;
      if (t.state !== "queued" || !this.tiles.has(t.key)) continue;
      t.state = "loading";
      this.inflight++;
      loadImage(tileUrls(this.provider, t.z, t.x, t.y))
        .then((img) => {
          if (this.disposed || !this.tiles.has(t.key)) return;
          const tex = new THREE.Texture(img);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = this.anisotropy;
          tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.needsUpdate = true;
          t.tex = tex;
          t.mat.map = tex;
          t.state = "done";
        })
        .catch(() => {
          t.state = "error";
          // sem imagem: mar continua mar, terra continua terra — nunca
          // um retângulo chapado de outra cor no meio do oceano
          const o = this.frame.tileOrigin(t.z, t.x, t.y), s = this.frame.tileSize(t.z);
          if (this.tileMostlyOcean(o.x, o.z, s)) {
            t.mat.map = this.oceanPlaceholder;
            t.mat.color.setHex(0xffffff);
          } else {
            t.mat.color.setHex(0x7d8a6a);
          }
          t.mat.needsUpdate = true;
        })
        .finally(() => {
          this.inflight--;
          if (!this.disposed) this.pump();
        });
    }
  }

  /** chamado a cada quadro; trabalho pesado limitado a 1x/s */
  update(px: number, pz: number, now: number) {
    this.refreshDynamicAirports(px, pz);
    if (this.mode !== "map" || now - this.lastUpdate < 1000) return;
    this.lastUpdate = now;
    this.sync(px, pz);
    this.refreshOceanMask(px, pz, now);
    if (this.elev.version !== this.lastElevVersion) {
      this.lastElevVersion = this.elev.version;
      let rebuilt = 0;
      for (const t of this.tiles.values()) {
        if (!t.pendingElev) continue;
        const o = this.frame.tileOrigin(t.z, t.x, t.y), size = this.frame.tileSize(t.z);
        const { geo, pending } = this.tileGeometry(o.x, o.z, size, this.segFor(t.z), t.z);
        t.mesh.geometry.dispose();
        t.mesh.geometry = geo;
        t.pendingElev = pending;
        if (++rebuilt >= 14) {
          this.lastElevVersion = -1;
          break;
        }
      }
    }
  }

  dispose() {
    this.disposed = true;
    for (const t of this.tiles.values()) {
      t.mesh.geometry.dispose();
      t.mat.dispose();
      t.tex?.dispose();
    }
    this.tiles.clear();
    for (const m of [...this.dynamicDecks.children]) {
      const mesh = m as THREE.Mesh;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
  }
}
