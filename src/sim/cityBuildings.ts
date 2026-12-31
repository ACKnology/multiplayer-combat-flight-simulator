import * as THREE from "three";
import type { GeoFrame } from "./geo";
import { groundHeight, type Quality } from "./terrain";
import type { DamageRegistry, Damageable, WeaponType } from "./damage";
import { boundingRadius } from "./collisionVolumes";
import { applyCurvature } from "./horizonRender";
import type { FX } from "./fx";
import type { Scars } from "./scars";
import {
  OSM_BUILDING_RESPAWN_MS, OSM_CELL_M, OSM_MAX_ACTIVE, OSM_SPAWN_RADIUS_M,
  airportDetailCoverage, buildingCapsules, buildingDisplayName, buildingHp, buildingState, cellOf,
  hash01, localRingMetrics, lodVisibleByAltitude, ringAreaCentroid,
  selectLod, simplifyRing, wallColor,
  type LocalPoint, type OsmFootprint,
} from "./osmBuildings";

/**
 * Prédios destrutíveis do OpenStreetMap (Frente 4 item 1 — etapa 6).
 *
 * Pegadas reais (Overpass via /api/buildings, proxy+cache no servidor)
 * extrudadas no motor ao redor da aeronave em voo baixo: em altitude o
 * satélite basta e a malha some (histerese), descendo ela volta.
 * Fachada procedural por shader (janelas por grade métrica, variação
 * de parede determinística por id, teto escuro, só parte das janelas
 * acesa à noite — ocupação por prédio, temperatura de cor variada
 * (branca, amarela menos/mais quente) e acende/apaga bem lento, em
 * ciclos de muitos minutos, como gente em casa — com o mesmo `dark`
 * das luzes da cidade), sombra do Sol do sistema
 * atual (castShadow na malha mesclada).
 *
 * Cada prédio ativo é um Damageable comum: cápsulas de colisão da
 * pegada (etapa 5) p/ projétil/colisão, caixa envolvente p/ explosão,
 * saúde pela massa, íntegro→avariado (fumaça, fachada enegrece)→
 * colapsado (entulho no lugar, fogo, chamuscado) e recuperação em
 * 150 s no relógio de recuperação (pausa em guerra), como crateras
 * de pista e prédios do aeroporto. Dano local vira evento no
 * multiplayer (agregado ~1 s, alvo `osm-<id>` no /api/sync): todos
 * veem o mesmo entulho; dano remoto de prédio ainda não spawnado aqui
 * fica pendente e aplica quando ele aparecer.
 *
 * Performance: UMA malha mesclada indexada p/ todos os ativos (1 draw
 * call + sombra), teto por qualidade, busca por célula (~1,2 km) com
 * cache em memória, seleção LOD com histerese (sticky) e rebuild da
 * malha só quando o conjunto muda de verdade. Desligado nas Opções =
 * mundo atual exato (sem fetch, sem malha, sem Damageables).
 */

interface Prepared {
  fp: OsmFootprint;
  ring: LocalPoint[]; // mundo local (m), simplificado
  cx: number; cz: number; // centróide
  areaM2: number;
  halfX: number; halfZ: number; radius: number;
  groundY: number; baseY: number; topY: number;
  maxHp: number;
  name: string;
  /** dentro da área detalhada do aeroporto (Santos Dumont) */
  detail: boolean;
}

interface Active {
  p: Prepared;
  dmg: Damageable;
  vStart: number; vCount: number;
  baseColor: [number, number, number];
  smoking: boolean;
}

interface CellEntry {
  state: "loading" | "done" | "failed";
  buildings: Prepared[];
  t: number;
}

const IDENTITY_Q = () => new THREE.Quaternion(0, 0, 0, 1);

export class CityBuildings {
  private group = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private material: THREE.MeshStandardMaterial;
  private nightUniform = { value: 0 };
  /** relógio lento das janelas (s acumulados; fase estável por janela) */
  private timeUniform = { value: 0 };
  private cells = new Map<string, CellEntry>();
  private fetchQueue: { key: string; lat: number; lon: number }[] = [];
  private fetching = 0;
  private active = new Map<number, Active>();
  /** estado persistente por prédio (sobrevive a sair/voltar do LOD) */
  private state = new Map<number, { hpFrac: number; deadUntilEff: number }>();
  private pendingRemote = new Map<number, number>();
  private pendingEmit = new Map<number, { dmg: number; weapon: WeaponType }>();
  private suppressEmit = false;
  private suppressFx = false;
  private enabled = true;
  private visible = false;
  private checkT = 0;
  private emitT = 0;
  private lastSelectPos = new THREE.Vector3(1e9, 0, 1e9);
  private dirtySelect = true;
  private origPos: Float32Array | null = null;
  private origKind: Float32Array | null = null;
  readonly radiusM: number;
  readonly maxActive: number;

  constructor(private c: {
    scene: THREE.Scene;
    frame: GeoFrame;
    quality: Quality;
    registry: DamageRegistry;
    fx: FX;
    scars: Scars;
    /** fora da área do aeroporto (terminal/torre procedurais já existem) */
    exclude: (x: number, z: number) => boolean;
    isWater: (x: number, z: number) => boolean;
    /** dano local agregado p/ virar evento no multiplayer */
    onLocalDamage: (osmId: number, dmg: number, weapon: WeaponType) => void;
    /** aeroporto detalhado (Chris, 31/12/2026 — Santos Dumont): prédios
     *  OSM dentro do raio ganham fachada de terminal, prioridade total
     *  no LOD e visibilidade mesmo em altitude de aproximação. Só o
     *  aeroporto; o resto da cidade segue o LOD comum. */
    detailCenter?: { x: number; z: number; radiusM: number };
  }) {
    this.radiusM = OSM_SPAWN_RADIUS_M[c.quality];
    this.maxActive = OSM_MAX_ACTIVE[c.quality];
    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.86, metalness: 0.06,
      side: THREE.DoubleSide, // anel do OSM pode vir em qualquer sentido
    });
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uNight = this.nightUniform;
      shader.uniforms.uTime = this.timeUniform;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>
          attribute vec4 aFacade; // u ao longo da parede, v altura, semente, tipo (0 parede, 1 teto, 2 entulho)
          varying vec4 vFacade;
          varying vec3 vWPos;
          varying vec3 vObjN;`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vFacade = aFacade;
          vWPos = position;
          vObjN = normal;`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
          uniform float uNight;
          uniform float uTime;
          varying vec4 vFacade;
          varying vec3 vWPos;
          varying vec3 vObjN;
          float osmHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          // hash estável sem sin (o de sin agrupa valores em algumas GPUs)
          float osmHash12(vec2 p){
            vec3 p3 = fract(vec3(p.xyx) * 0.1031);
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.x + p3.y) * p3.z);
          }
          // máscara de janela (grade métrica 3,2 x 3,1 m) + hashes
          // independentes da janela: x máscara, y ciclo acende/apaga,
          // z temperatura de cor, w brilho. Estáveis por prédio+janela.
          vec4 osmWindow(){
            // cada prédio tem seu ritmo: largura de vão, pé-direito,
            // tamanho/tipo de janela e densidade próprios (semente) —
            // nada de janelinha igual em tudo (Chris)
            float h1 = osmHash12(vec2(vFacade.z * 3.1, 1.7));
            float h2 = osmHash12(vec2(vFacade.z * 5.3, 8.9));
            float h3 = osmHash12(vec2(vFacade.z * 7.9, 4.3));
            float h4 = osmHash12(vec2(vFacade.z * 11.3, 6.1));
            float colW = mix(2.7, 4.8, h1);          // vão horizontal
            float rowH = mix(2.8, 3.9, h2);          // pé-direito
            float style = floor(h3 * 4.0);           // 0 comum,1 fita,2 fenda,3 pares
            float winW = colW * (style < 0.5 ? mix(0.34, 0.46, h4)
                        : style < 1.5 ? 0.86
                        : style < 2.5 ? 0.20 : 0.58);
            float winH = rowH * (style < 0.5 ? mix(0.38, 0.52, h1)
                        : style < 1.5 ? 0.30
                        : style < 2.5 ? 0.68 : 0.44);
            float col = floor(vFacade.x / colW);
            float row = floor(vFacade.y / rowH);
            float fx = fract(vFacade.x / colW) * colW;
            float fy = fract(vFacade.y / rowH) * rowH;
            float x0 = (colW - winW) * 0.5;
            float y0 = (rowH - winH) * 0.58;
            float mask = step(x0, fx) * step(fx, x0 + winW)
                       * step(y0, fy) * step(fy, y0 + winH);
            if (style > 2.5) // pares: montante central largo
              mask *= 1.0 - step(abs(fx - colW * 0.5), colW * 0.07);
            mask *= step(2.2, vFacade.y); // térreo sem janela
            vec2 cell = vec2(col + vFacade.z * 37.0, row + vFacade.z * 91.0);
            // densidade menor: parte dos vãos é parede cega por prédio
            float skip = mix(0.12, 0.42, h4);
            mask *= step(skip, osmHash12(cell + vec2(5.0, 11.0)));
            return vec4(mask,
              osmHash12(cell + vec2(17.0, 3.0)),
              osmHash12(cell + vec2(43.0, 29.0)),
              osmHash12(cell + vec2(71.0, 53.0)));
          }
          // de longe a fachada é praticamente uniforme: janela diurna
          // desvanece com a distância, detalhe só de perto (Chris)
          float osmWinFade(){
            float d = distance(cameraPosition, vWPos);
            return 1.0 - smoothstep(320.0, 1500.0, d);
          }`)
        .replace("#include <color_fragment>", `#include <color_fragment>
          {
            float kind = vFacade.w;
            if (kind < 0.5) {
              // parede: embasamento escuro + janelas (vidro de dia)
              diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(0.0, 2.4, vFacade.y));
              vec4 win = osmWindow();
              vec3 glass = mix(vec3(0.07, 0.10, 0.14), vec3(0.30, 0.38, 0.44), step(0.82, win.w));
              // à noite o vidro apagado continua escuro (contraste c/ acesas)
              diffuseColor.rgb = mix(diffuseColor.rgb, glass, win.x * (1.0 - uNight * 0.35) * mix(0.10, 1.0, osmWinFade()));
            } else if (kind < 1.5) {
              // teto amostrado/escuro com variação por quadra de 7 m
              float h = osmHash(floor(vWPos.xz / 7.0) + vFacade.z);
              diffuseColor.rgb *= 0.42 + 0.30 * h;
            } else if (kind > 2.5 && kind < 3.5) {
              // fachada de aeroporto detalhado: painéis claros, faixa de
              // vidro envidraçada com montantes a cada 1,8 m, embasamento
              float mullion = step(fract(vFacade.x / 1.8), 0.07);
              float band = smoothstep(2.6, 3.4, vFacade.y)
                         * (1.0 - smoothstep(10.5, 12.5, vFacade.y));
              vec3 glass = mix(vec3(0.05, 0.10, 0.16), vec3(0.20, 0.32, 0.42),
                               step(0.7, osmHash12(vec2(floor(vFacade.x / 1.8), floor(vFacade.y / 3.1)))));
              diffuseColor.rgb = mix(diffuseColor.rgb * 0.72, diffuseColor.rgb, smoothstep(0.0, 2.6, vFacade.y));
              diffuseColor.rgb = mix(diffuseColor.rgb, glass, band * (1.0 - mullion));
              diffuseColor.rgb *= 1.0 - mullion * band * 0.55;
              // juntas horizontais dos painéis a cada 3,1 m
              diffuseColor.rgb *= 1.0 - step(fract(vFacade.y / 3.1), 0.045) * 0.28;
              diffuseColor.rgb *= 1.0 - step(fract(vFacade.x / 7.2), 0.025) * 0.22;
            } else if (kind > 3.5) {
              // teto de terminal/hangar: claro, costuras a cada 6 m
              float seam = max(step(fract(vWPos.x / 6.0), 0.03), step(fract(vWPos.z / 6.0), 0.03));
              diffuseColor.rgb *= 0.92 - seam * 0.22;
            } else {
              // entulho: blocos quebrados por célula de ~1,4 m
              float h = osmHash(floor(vWPos.xz / 1.4) + floor(vWPos.y * 1.7) + vFacade.z);
              diffuseColor.rgb *= 0.30 + 0.55 * h;
            }
          }`)
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          {
            // Só algumas janelas acesas (ninguém dorme, não): ocupação
            // varia por prédio e cada janela acende/apaga num ciclo bem
            // lento e aleatório — período de 40 a 80 min, acesa por
            // muitos minutos seguidos, fade de ~3 s. Nada de pisca-pisca.
            if ((vFacade.w < 0.5 || (vFacade.w > 2.5 && vFacade.w < 3.5)) && uNight > 0.01) {
              vec4 win = osmWindow();
              float occupancy = vFacade.w > 2.5 ? mix(0.24, 0.36, osmHash12(vec2(vFacade.z * 7.1, 9.3))) : mix(0.05, 0.14, osmHash12(vec2(vFacade.z * 13.7, 4.2))); // saguão aceso à noite, sem excesso
              float period = mix(2400.0, 4800.0, win.w); // 40–80 min
              float phase = fract(uTime / period + win.y);
              float fade = 3.0 / period;
              float lit = smoothstep(0.0, fade, phase)
                        * (1.0 - smoothstep(occupancy - fade, occupancy, phase));
              // temperatura de cor variada: amarela bem quente, amarela
              // menos quente, branca neutra e branca fria
              // maioria branca (neutra/fria), amarela é minoria, com
              // variação contínua de tonalidade entre elas (Chris)
              vec3 lamp = vec3(1.0, 0.60, 0.28);
              lamp = mix(lamp, vec3(1.0, 0.80, 0.55), smoothstep(0.10, 0.24, win.z));
              lamp = mix(lamp, vec3(1.0, 0.94, 0.86), smoothstep(0.24, 0.45, win.z));
              lamp = mix(lamp, vec3(0.94, 0.97, 1.0), smoothstep(0.45, 0.72, win.z));
              lamp = mix(lamp, vec3(0.78, 0.88, 1.0), smoothstep(0.72, 0.95, win.z));
              float bright = mix(0.55, 1.15, win.w);
              totalEmissiveRadiance += lamp * (win.x * lit * uNight * 1.25 * bright * mix(0.30, 1.0, osmWinFade()));
            }
          }`);
    };
    applyCurvature(this.material); // etapa 8: prédio distante desce com o terreno (encadeia a fachada)
    this.group.visible = false;
    c.scene.add(this.group);
  }

  get activeCount() { return this.active.size; }
  /** prédios do aeroporto detalhado já ativos (terminal/hangares OSM) */
  get detailActiveCount() {
    let n = 0;
    for (const a of this.active.values()) if (a.p.detail) n++;
    return n;
  }
  /** cobertura real do aeroporto detalhado: reserva procedural só
   *  some quando terminal+hangares OSM estão ativos de verdade */
  get detailCoverage() {
    return airportDetailCoverage([...this.active.values()].map((a) => ({
      detail: a.p.detail, alive: a.dmg.alive, areaM2: a.p.areaM2,
      kind: a.p.fp.kind, name: a.p.fp.name,
    })));
  }
  get cellCount() { return this.cells.size; }

  setEnabled(on: boolean) {
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) {
      this.clearActive();
      this.group.visible = false;
      this.visible = false;
      this.fetchQueue.length = 0;
      this.pendingEmit.clear(); // dano velho não vira evento ao religar
    } else {
      this.dirtySelect = true;
      this.lastSelectPos.set(1e9, 0, 1e9);
    }
  }

  dispose() {
    this.clearActive();
    this.c.scene.remove(this.group);
    this.mesh?.geometry.dispose();
    this.material.dispose();
  }

  private clearActive() {
    for (const a of this.active.values()) this.c.registry.remove(a.dmg);
    this.active.clear();
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    this.origPos = null;
  }

  /** dano vindo de outro jogador (evento do /api/sync) */
  applyRemoteDamage(osmId: number, dmg: number, weapon: string, replay = false) {
    if (!(dmg > 0)) return;
    const a = this.active.get(osmId);
    if (!a) {
      // prédio ainda não spawnado aqui (LOD/altitude/célula): guarda e
      // aplica no spawn — o entulho aparece igual quando ele surgir
      this.pendingRemote.set(osmId, (this.pendingRemote.get(osmId) ?? 0) + dmg);
      return;
    }
    if (!a.dmg.alive) return;
    const w: WeaponType = (["bullet", "bomb", "ir", "radio", "collision", "blast"] as const)
      .includes(weapon as WeaponType) ? (weapon as WeaponType) : "blast";
    this.suppressEmit = true;
    this.suppressFx = replay;
    try {
      this.c.registry.damage(a.dmg, dmg, a.dmg.center.clone(), w, false, performance.now());
    } finally {
      this.suppressEmit = false;
      this.suppressFx = false;
    }
  }

  update(dt: number, pos: THREE.Vector3, aglM: number, dark: number, nowMs: number) {
    if (!this.enabled) return;
    this.nightUniform.value = dark;
    this.timeUniform.value += dt;
    // visibilidade por altitude com histerese (malha some em altitude;
    // Damageables ficam: bomba de altitude ainda acerta a cidade)
    this.visible = lodVisibleByAltitude(this.visible, aglM);
    const dc = this.c.detailCenter;
    if (dc && Math.hypot(pos.x - dc.x, pos.z - dc.z) < 7000) this.visible = true;
    this.group.visible = this.visible && this.active.size > 0;

    // emite dano local agregado ~1×/s (canhão não vira 60 eventos)
    this.emitT -= dt;
    if (this.emitT <= 0) {
      this.emitT = 1;
      for (const [id, e] of this.pendingEmit) this.c.onLocalDamage(id, e.dmg, e.weapon);
      this.pendingEmit.clear();
    }

    this.checkT -= dt;
    if (this.checkT > 0) return;
    this.checkT = 0.7;
    // busca/seleção só em voo baixo/médio: cruzeiro não gasta Overpass
    if (aglM > 2000 && !(dc && Math.hypot(pos.x - dc.x, pos.z - dc.z) < 7000)) return;
    this.requestCells(pos, nowMs);
    const moved = Math.hypot(pos.x - this.lastSelectPos.x, pos.z - this.lastSelectPos.z);
    if (this.dirtySelect || moved > 260) {
      this.lastSelectPos.copy(pos);
      this.reselect(pos, moved > 650);
    }
  }

  // ---------------------------------------------------------- células
  private requestCells(pos: THREE.Vector3, nowMs: number) {
    const R = this.radiusM + OSM_CELL_M * 0.6;
    const step = OSM_CELL_M * 0.8;
    const needed = new Set<string>();
    for (let dx = -R; dx <= R; dx += step) {
      for (let dz = -R; dz <= R; dz += step) {
        if (Math.hypot(dx, dz) > R) continue;
        const [la, lo] = this.c.frame.toLatLon(pos.x + dx, pos.z + dz);
        const { key } = cellOf(la, lo);
        needed.add(key);
        const cur = this.cells.get(key);
        if (cur && (cur.state !== "failed" || nowMs - cur.t < 60000)) continue;
        if (this.fetchQueue.some((q) => q.key === key)) continue;
        if (this.fetchQueue.length > 14) continue; // voo rápido: não enfileira o mundo
        this.cells.set(key, { state: "loading", buildings: [], t: nowMs });
        this.fetchQueue.push({ key, lat: la, lon: lo });
      }
    }
    // teto de cache: despeja células longe e fora do conjunto necessário
    if (this.cells.size > 72) {
      for (const [key, entry] of this.cells) {
        if (this.cells.size <= 56) break;
        if (!needed.has(key) && entry.state !== "loading") this.cells.delete(key);
      }
    }
    while (this.fetching < 3 && this.fetchQueue.length) {
      const q = this.fetchQueue.shift()!;
      this.fetching++;
      void this.fetchCell(q.key, q.lat, q.lon);
    }
  }

  private async fetchCell(key: string, lat: number, lon: number) {
    try {
      const r = await fetch(`/api/buildings?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}`);
      if (!r.ok) throw new Error(`buildings ${r.status}`);
      const j = (await r.json()) as { buildings?: OsmFootprint[]; source?: string };
      const fps = Array.isArray(j.buildings) ? j.buildings : [];
      const prepared: Prepared[] = [];
      for (const fp of fps) {
        const p = this.prepare(fp);
        if (p) prepared.push(p);
      }
      this.cells.set(key, {
        state: j.source === "unavailable" && !prepared.length ? "failed" : "done",
        buildings: prepared, t: performance.now(),
      });
      if (prepared.length) this.dirtySelect = true;
    } catch {
      // sem rede/sem dados: célula marcada e sim continua igual
      this.cells.set(key, { state: "failed", buildings: [], t: performance.now() });
    } finally {
      this.fetching--;
    }
  }

  private prepare(fp: OsmFootprint): Prepared | null {
    const local = fp.ring.map((p) => this.c.frame.toWorld(p.lat, p.lon));
    const ring = simplifyRing(local);
    if (ring.length < 3) return null;
    const m = localRingMetrics(ring);
    const cx = m.centroid.x, cz = m.centroid.z;
    if (this.c.exclude(cx, cz) || this.c.isWater(cx, cz)) return null;
    const areaM2 = ringAreaCentroid(fp.ring).areaM2;
    const groundY = groundHeight(cx, cz);
    let minG = groundY;
    for (const p of ring) minG = Math.min(minG, groundHeight(p.x, p.z));
    const dc = this.c.detailCenter;
    return {
      detail: !!dc && Math.hypot(cx - dc.x, cz - dc.z) < dc.radiusM,
      fp, ring, cx, cz, areaM2,
      halfX: m.halfX, halfZ: m.halfZ, radius: m.radius,
      groundY, baseY: minG - 1.2, topY: groundY + fp.heightM,
      maxHp: buildingHp(areaM2, fp.heightM),
      name: buildingDisplayName(fp),
    };
  }

  // ---------------------------------------------------------- seleção
  private reselect(pos: THREE.Vector3, force: boolean) {
    const cands: (Prepared & { id: number; distM: number; heightM: number })[] = [];
    const seen = new Set<number>();
    for (const entry of this.cells.values()) {
      if (entry.state !== "done") continue;
      for (const p of entry.buildings) {
        if (seen.has(p.fp.id)) continue;
        seen.add(p.fp.id);
        const dist = Math.hypot(p.cx - pos.x, p.cz - pos.z);
        if (!p.detail && dist > this.radiusM * 1.25 + p.fp.heightM) continue;
        if (p.detail && dist > 9000) continue; // aeroporto some só longe de verdade
        // sticky: quem já está ativo ganha folga (menos churn de rebuild);
        // detalhe do aeroporto entra sempre, na frente de tudo
        const sticky = this.active.has(p.fp.id) ? 280 : 0;
        cands.push(Object.assign(p, {
          id: p.fp.id, heightM: p.fp.heightM,
          distM: p.detail ? -100000 + dist : dist - sticky,
        }));
      }
    }
    const chosen = selectLod(cands, this.radiusM, this.maxActive);
    const chosenIds = new Set(chosen.map((p) => p.fp.id));
    let diff = 0, detailDiff = 0;
    for (const p of chosen) if (!this.active.has(p.fp.id)) { diff++; if (p.detail) detailDiff++; }
    for (const [id, a] of this.active) if (!chosenIds.has(id)) { diff++; if (a.p.detail) detailDiff++; }
    this.dirtySelect = false;
    if (!force && this.active.size && diff < 14 && detailDiff === 0) return; // mudança pequena: espera acumular
    if (!chosen.length && !this.active.size) return;
    this.rebuild(chosen);
  }

  // ---------------------------------------------------------- malha
  private rebuild(chosen: Prepared[]) {
    // preserva estado de quem sai; remove Damageables antigos
    for (const a of this.active.values()) this.c.registry.remove(a.dmg);
    this.active.clear();
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    if (!chosen.length) { this.origPos = null; return; }

    const posArr: number[] = [], nrmArr: number[] = [], colArr: number[] = [],
      facArr: number[] = [], idxArr: number[] = [];
    const effNow = this.c.registry.recovery.effectiveNow(performance.now());

    for (const p of chosen) {
      const vStart = posArr.length / 3;
      const ring = p.ring;
      const n = ring.length;
      const base = wallColor(p.fp.id, p.fp.kind);
      const seed = hash01(p.fp.id, 13) * 10;
      // paredes: 2 vértices por canto (base/topo), u acumulado ao longo
      let u = hash01(p.fp.id, 17) * 40;
      const uAt: number[] = [];
      for (let i = 0; i < n; i++) {
        uAt.push(u);
        const q = ring[(i + 1) % n];
        u += Math.hypot(q.x - ring[i].x, q.z - ring[i].z);
      }
      // normal externa (anel em qualquer sentido: sinal pela área)
      const area2 = ring.reduce((sum, pt, j) => {
        const q = ring[(j + 1) % n];
        return sum + pt.x * q.z - q.x * pt.z;
      }, 0);
      const sgn = area2 >= 0 ? 1 : -1;
      for (let i = 0; i < n; i++) {
        const a = ring[i], b = ring[(i + 1) % n];
        const dx = b.x - a.x, dz = b.z - a.z;
        const len = Math.max(1e-6, Math.hypot(dx, dz));
        const nx = (dz / len) * sgn, nz = (-dx / len) * sgn;
        const quad: [number, number, number, number][] = [
          [a.x, p.baseY, a.z, uAt[i]],
          [b.x, p.baseY, b.z, uAt[i] + len],
          [b.x, p.topY, b.z, uAt[i] + len],
          [a.x, p.topY, a.z, uAt[i]],
        ];
        const vBase = posArr.length / 3;
        for (const [x, y, z, uu] of quad) {
          posArr.push(x, y, z);
          nrmArr.push(nx, 0, nz);
          colArr.push(base[0], base[1], base[2]);
          facArr.push(uu, y - p.groundY, seed, p.detail ? 3 : 0);
        }
        idxArr.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      }
      // teto: leque do centróide (escuro pelo shader, kind=1)
      const cIdx = posArr.length / 3;
      posArr.push(p.cx, p.topY, p.cz);
      nrmArr.push(0, 1, 0);
      colArr.push(base[0], base[1], base[2]);
      facArr.push(0, p.fp.heightM, seed, p.detail ? 4 : 1);
      const roofStart = posArr.length / 3;
      for (let i = 0; i < n; i++) {
        posArr.push(ring[i].x, p.topY, ring[i].z);
        nrmArr.push(0, 1, 0);
        colArr.push(base[0], base[1], base[2]);
        facArr.push(0, p.fp.heightM, seed, p.detail ? 4 : 1);
      }
      for (let i = 0; i < n; i++) {
        idxArr.push(cIdx, roofStart + ((i + 1) % n), roofStart + i);
      }
      const vCount = posArr.length / 3 - vStart;

      // estado (dano anterior + remoto pendente + recuperação vencida)
      let st = this.state.get(p.fp.id);
      const pend = this.pendingRemote.get(p.fp.id) ?? 0;
      if (pend > 0) {
        this.pendingRemote.delete(p.fp.id);
        const frac = (st?.hpFrac ?? 1) - pend / p.maxHp;
        st = frac <= 0
          ? { hpFrac: 0, deadUntilEff: effNow + OSM_BUILDING_RESPAWN_MS }
          : { hpFrac: frac, deadUntilEff: 0 };
        this.state.set(p.fp.id, st);
      }
      if (st && st.hpFrac <= 0 && effNow >= st.deadUntilEff) {
        st = { hpFrac: 1, deadUntilEff: 0 };
        this.state.set(p.fp.id, st);
      }
      const hpFrac = st?.hpFrac ?? 1;
      const collapsed = hpFrac <= 0;

      const center = new THREE.Vector3(p.cx, p.groundY + p.fp.heightM / 2, p.cz);
      const vols = buildingCapsules(ring, { x: p.cx, z: p.cz }, p.fp.heightM);
      const dmg = this.c.registry.add({
        id: `osm-${p.fp.id}`, name: p.name, kind: "building", team: "neutral",
        center,
        half: new THREE.Vector3(Math.max(2, p.halfX), p.fp.heightM / 2, Math.max(2, p.halfZ)),
        rotY: 0,
        radius: Math.hypot(p.radius, p.fp.heightM / 2),
        volumes: vols, poseQuat: IDENTITY_Q(),
        boundingRadius: boundingRadius(vols),
        hp: Math.max(0, p.maxHp * hpFrac),
        points: -10, heat: 0.08,
        respawnMs: OSM_BUILDING_RESPAWN_MS,
      });
      // add() nasce vivo com maxHp=hp: corrige p/ o estado real
      dmg.maxHp = p.maxHp;
      dmg.hp = Math.max(0, p.maxHp * hpFrac);
      if (collapsed) {
        dmg.alive = false;
        dmg.deadUntil = st?.deadUntilEff ?? effNow + OSM_BUILDING_RESPAWN_MS;
      }

      const act: Active = { p, dmg, vStart, vCount, baseColor: base, smoking: false };
      this.active.set(p.fp.id, act);
      dmg.onHit = (amount, _at, w) => this.onHit(act, amount, w);
      dmg.onDestroyed = () => this.onDestroyed(act);
      dmg.onRespawn = () => this.onRespawn(act);
      if (collapsed) {
        // entulho aplicado depois que a geometria existir (abaixo)
        act.smoking = true;
      } else if (buildingState(hpFrac) === "avariado") {
        this.applyDamageTint(act, hpFrac, colArr);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(posArr, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(nrmArr, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colArr, 3));
    geo.setAttribute("aFacade", new THREE.Float32BufferAttribute(facArr, 4));
    geo.setIndex(idxArr);
    this.origPos = new Float32Array(posArr);
    this.origKind = new Float32Array(chosen.length ? facArr.filter((_, i) => i % 4 === 3) : []);
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.castShadow = this.c.quality !== "low";
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false; // malha cobre a cidade ao redor
    this.group.add(this.mesh);
    this.group.visible = this.visible && this.active.size > 0;
    // colapsados que voltaram ao LOD já nascem entulho
    for (const act of this.active.values()) {
      if (!act.dmg.alive) this.applyRubble(act, true);
    }
  }

  private applyDamageTint(act: Active, hpFrac: number, colArr?: number[]) {
    const k = 0.3 + 0.7 * Math.max(0, hpFrac);
    const [r, g, b] = act.baseColor;
    if (colArr) {
      for (let i = act.vStart; i < act.vStart + act.vCount; i++) {
        colArr[i * 3] = r * k; colArr[i * 3 + 1] = g * k; colArr[i * 3 + 2] = b * k;
      }
      return;
    }
    const attr = this.mesh?.geometry.getAttribute("color") as THREE.BufferAttribute | undefined;
    if (!attr) return;
    for (let i = act.vStart; i < act.vStart + act.vCount; i++) {
      attr.setXYZ(i, r * k, g * k, b * k);
    }
    attr.needsUpdate = true;
  }

  /** colapso: a própria malha vira entulho (mesmos vértices, altura
   *  esmagada com jitter determinístico por quadra, kind=2 no shader) */
  private applyRubble(act: Active, silent = false) {
    const geo = this.mesh?.geometry;
    if (!geo || !this.origPos) return;
    const pos = geo.getAttribute("position") as THREE.BufferAttribute;
    const fac = geo.getAttribute("aFacade") as THREE.BufferAttribute;
    const p = act.p;
    for (let i = act.vStart; i < act.vStart + act.vCount; i++) {
      const ox = this.origPos[i * 3], oy = this.origPos[i * 3 + 1], oz = this.origPos[i * 3 + 2];
      const hFrac = Math.max(0, (oy - p.groundY) / Math.max(1, p.fp.heightM));
      const jitter = 0.55 + hash01(
        Math.floor(ox / 4) * 73856093 ^ Math.floor(oz / 4) * 19349663, 23,
      ) * 0.9;
      const rubbleTop = Math.max(1.6, p.fp.heightM * 0.14);
      const y = p.groundY - 0.4 + hFrac * rubbleTop * jitter;
      // desmorona p/ dentro: puxa 12% p/ o centróide
      pos.setXYZ(i, ox + (p.cx - ox) * 0.12 * hFrac, y, oz + (p.cz - oz) * 0.12 * hFrac);
      fac.setW(i, 2);
    }
    pos.needsUpdate = true;
    fac.needsUpdate = true;
    this.applyDamageTint(act, 0.12);
    if (silent) return;
    if (!this.suppressFx) {
      const top = new THREE.Vector3(p.cx, p.groundY + p.fp.heightM * 0.45, p.cz);
      this.c.fx.explosion(top, Math.max(10, Math.min(46, p.radius * 0.8)), { groundY: p.groundY });
      this.c.fx.burn(new THREE.Vector3(p.cx, p.groundY + 2, p.cz),
        Math.max(5, Math.min(16, p.radius * 0.35)), 50000);
    }
    this.c.scars.scorch(new THREE.Vector3(p.cx, p.groundY, p.cz),
      new THREE.Vector3(0, 1, 0), Math.max(14, p.radius * 1.7));
  }

  private restoreIntact(act: Active) {
    const geo = this.mesh?.geometry;
    if (!geo || !this.origPos) return;
    const pos = geo.getAttribute("position") as THREE.BufferAttribute;
    const fac = geo.getAttribute("aFacade") as THREE.BufferAttribute;
    for (let i = act.vStart; i < act.vStart + act.vCount; i++) {
      pos.setXYZ(i, this.origPos[i * 3], this.origPos[i * 3 + 1], this.origPos[i * 3 + 2]);
      fac.setW(i, this.origKind?.[i] ?? 0); // kind original (parede/teto)
    }
    pos.needsUpdate = true;
    fac.needsUpdate = true;
    this.applyDamageTint(act, 1);
  }
  private onHit(act: Active, amount: number, w: WeaponType) {
    const d = act.dmg;
    const frac = Math.max(0, d.hp / d.maxHp);
    this.state.set(act.p.fp.id, {
      hpFrac: frac,
      deadUntilEff: this.state.get(act.p.fp.id)?.deadUntilEff ?? 0,
    });
    if (!this.suppressEmit) {
      const cur = this.pendingEmit.get(act.p.fp.id) ?? { dmg: 0, weapon: w };
      cur.dmg += amount;
      cur.weapon = w;
      this.pendingEmit.set(act.p.fp.id, cur);
    }
    if (d.alive) {
      this.applyDamageTint(act, frac);
      if (!act.smoking && buildingState(frac) === "avariado") {
        act.smoking = true;
        if (!this.suppressFx) {
          const p = act.p;
          this.c.fx.burn(
            new THREE.Vector3(p.cx, p.topY - 2, p.cz),
            Math.max(4, Math.min(12, p.radius * 0.3)), 35000, undefined, true,
          );
        }
      }
    }
  }

  private onDestroyed(act: Active) {
    this.state.set(act.p.fp.id, { hpFrac: 0, deadUntilEff: act.dmg.deadUntil });
    this.applyRubble(act);
  }

  private onRespawn(act: Active) {
    this.state.set(act.p.fp.id, { hpFrac: 1, deadUntilEff: 0 });
    act.smoking = false;
    this.restoreIntact(act);
  }
}
