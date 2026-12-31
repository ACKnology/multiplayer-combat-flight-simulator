"use client";
/**
 * GLBAircraft (PRD 03 §7) — instancia um modelo importado do catálogo como
 * representação VISUAL de uma aeronave física existente.
 *
 *  - Geometria/materiais/animações: GLTFLoader (+ Meshopt quando presente).
 *  - Articulações: o MESMO `ArticulationEngine` do laboratório (PRD 02), dirigido
 *    pela conversão única `toArticulationState` — nenhuma física nova.
 *  - Adaptador `AircraftModel`: o FlightEngine continua usando a mesma API da
 *    geometria procedural (luzes, pós-combustão, cargas, escapamentos…).
 *  - Pontos de montagem (armas/efeitos), cabine e LOD expostos para o motor.
 *  - Cache: bytes por URL (LRU) + cena parseada com contagem de referências;
 *    instâncias compartilham geometria/materiais via SkeletonUtils.clone.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { clone as skeletonClone } from "three/examples/jsm/utils/SkeletonUtils.js";
import { aircraftLightGroup, attachLightHalo, type AircraftLightKind, type AircraftModel } from "@/sim/models";
import type { AircraftSpec } from "@/sim/aircraft";
import { ArticulationEngine, toArticulationState, type FlightVisualState } from "./articulation";
import { inspectGlb } from "./catalog/files";
import { fetchCatalogFileCached, onGlbCacheInvalidate, parseCatalogFileUrl } from "./catalog/glbCache";
import { labConfigFromManifest, validateManifest, type AircraftAssetManifest, type HardpointKind, type EmitterKind, type Vec3, lightAimVector, lightModeOf, clampLightCone } from "./catalog/manifest";
import { boundWorldPosition, nodeLocalQuaternion, nodeLocalDeltaQuaternion } from "./nodeBinding";
import { applySeparations } from "./separation";

const isCatalogUrl = (url: string) => url.startsWith("/api/aircraft-assets/");

/**
 * Texturas externas (`textures/x.png`) de um GLB do catálogo também podem passar
 * de 4,5 MB: são baixadas em partes e entregues ao GLTFLoader por blob: URLs.
 */
async function externalTextureUrls(glb: ArrayBuffer, base: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!isCatalogUrl(base) || typeof URL.createObjectURL !== "function") return out;
  const uris = inspectGlb(new Uint8Array(glb)).externalImageUris;
  for (const uri of uris) {
    const full = base + uri;
    if (out.has(full)) continue;
    const bytes = await fetchCatalogFileCached(full);
    out.set(full, URL.createObjectURL(new Blob([bytes])));
  }
  return out;
}

// ------------------------------------------------------------------ cache de bytes (LRU)
const BYTES_MAX = 3;
const bytesCache = new Map<string, Promise<ArrayBuffer>>();

function fetchBytes(url: string, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<ArrayBuffer> {
  const hit = bytesCache.get(url);
  if (hit) {
    bytesCache.delete(url);
    bytesCache.set(url, hit);
    return hit;
  }
  const p = (async () => {
    // arquivos do catálogo passam por Function: na Vercel a resposta é limitada a
    // 4,5 MB → baixa em partes de 3,5 MiB (`?part=n`) e concatena
    // catálogo: Cache Storage persistente por aeronave+versão+checksum;
    // na falta, download em partes de 3,5 MiB (glbCache.ts)
    if (isCatalogUrl(url)) return fetchCatalogFileCached(url, { onProgress, signal });
    const r = await fetch(url, { signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} ao baixar o modelo`);
    const total = Number(r.headers.get("content-length") ?? 0);
    if (!r.body || !total) return r.arrayBuffer();
    // carregamento progressivo (stream com progresso)
    const reader = r.body.getReader();
    const out = new Uint8Array(total);
    let off = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (off + value.byteLength > total) throw new Error("tamanho recebido difere do anunciado");
      out.set(value, off);
      off += value.byteLength;
      onProgress?.(off / total);
    }
    if (off !== total) throw new Error("download incompleto");
    return out.buffer;
  })();
  p.catch(() => bytesCache.delete(url));
  bytesCache.set(url, p);
  while (bytesCache.size > BYTES_MAX) bytesCache.delete(bytesCache.keys().next().value as string);
  return p;
}

// ------------------------------------------------------------------ cena parseada com refcount
interface ParsedEntry {
  scene: THREE.Group;
  clips: THREE.AnimationClip[];
  refs: number;
  maxTex: number;
  /** texturas reduzidas no parse */
  downscaled: number;
}
const parsed = new Map<string, Promise<ParsedEntry>>();
/** cenas removidas do mapa por invalidação mas ainda em uso: descartadas no release */
const orphanedParsed = new Map<string, Promise<ParsedEntry>>();

// Salvar/ativar/excluir no catálogo invalida também a memória desta sessão:
// sem isto, bytes/cena da versão antiga (ou de número reaproveitado) seriam
// servidos sem passar pelo cache persistente.
onGlbCacheInvalidate((aircraftId, scope) => {
  const hit = (url: string) => {
    const ref = parseCatalogFileUrl(url);
    if (!ref || ref.aircraftId !== aircraftId) return false;
    if (scope.version !== undefined && ref.version !== scope.version) return false;
    if (scope.keepVersion !== undefined && ref.version === scope.keepVersion) return false;
    return true;
  };
  for (const url of [...bytesCache.keys()]) if (hit(url)) bytesCache.delete(url);
  for (const key of [...parsed.keys()]) {
    if (hit(key.replace(/#\d+$/, ""))) {
      orphanedParsed.set(key, parsed.get(key)!);
      parsed.delete(key);
    }
  }
});

function disposeDeep(root: THREE.Object3D) {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    if (m.geometry) geos.add(m.geometry);
    (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => x && mats.add(x));
  });
  for (const m of mats) {
    for (const v of Object.values(m)) if (v && (v as THREE.Texture).isTexture) (v as THREE.Texture).dispose();
    m.dispose();
  }
  for (const g of geos) g.dispose();
}

/** Reduz texturas maiores que `max` (dispositivos móveis / qualidade baixa). */
function downscaleTextures(root: THREE.Object3D, max: number) {
  if (!max || typeof document === "undefined") return 0;
  let n = 0;
  const seen = new Set<THREE.Texture>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      for (const v of Object.values(mat ?? {})) {
        const tex = v as THREE.Texture;
        if (!tex?.isTexture || seen.has(tex)) continue;
        seen.add(tex);
        const img = tex.image as { width?: number; height?: number } | undefined;
        if (!img?.width || !img.height || Math.max(img.width, img.height) <= max) continue;
        const k = max / Math.max(img.width, img.height);
        const cv = document.createElement("canvas");
        cv.width = Math.max(1, Math.round(img.width * k));
        cv.height = Math.max(1, Math.round(img.height * k));
        cv.getContext("2d")?.drawImage(img as CanvasImageSource, 0, 0, cv.width, cv.height);
        tex.image = cv;
        tex.needsUpdate = true;
        n++;
      }
    }
  });
  return n;
}

async function acquire(url: string, maxTex: number, onProgress?: (p: number) => void): Promise<ParsedEntry> {
  const key = `${url}#${maxTex}`;
  let p = parsed.get(key);
  if (!p) {
    p = (async () => {
      const bytes = await fetchBytes(url, onProgress);
      const base = url.slice(0, url.lastIndexOf("/") + 1);
      const blobs = await externalTextureUrls(bytes, base);
      const manager = new THREE.LoadingManager();
      if (blobs.size) manager.setURLModifier((u) => blobs.get(u) ?? u);
      const loader = new GLTFLoader(manager);
      loader.setMeshoptDecoder(MeshoptDecoder);
      const gltf = await loader.parseAsync(bytes.slice(0), base).finally(() => blobs.forEach((b) => URL.revokeObjectURL(b)));
      const downscaled = downscaleTextures(gltf.scene, maxTex);
      return { scene: gltf.scene, clips: gltf.animations ?? [], refs: 0, maxTex, downscaled };
    })();
    p.catch(() => parsed.delete(key));
    parsed.set(key, p);
  }
  const e = await p;
  e.refs++;
  return e;
}

function release(url: string, maxTex: number) {
  const key = `${url}#${maxTex}`;
  // órfã primeiro: é a instância mais antiga daquele URL
  const orphan = orphanedParsed.get(key);
  const p = orphan ?? parsed.get(key);
  if (!p) return;
  void p.then((e) => {
    e.refs--;
    if (e.refs <= 0) {
      if (orphan) orphanedParsed.delete(key);
      else parsed.delete(key);
      disposeDeep(e.scene);
    }
  });
}

/** Somente diagnóstico/testes. */
export function importedCacheStats() {
  return { bytes: bytesCache.size, parsed: parsed.size };
}

// ------------------------------------------------------------------ instância
export interface ImportedVisualOptions {
  spec: AircraftSpec;
  modelUrl: string;
  manifest: AircraftAssetManifest;
  /** limite de textura (px); 0 = sem redução */
  maxTextureSize?: number;
  onProgress?: (p: number) => void;
}

export interface MountPoints {
  /** posição no referencial da aeronave (group local) para a n-ésima carga do tipo */
  hardpoint(kind: HardpointKind, n: number): THREE.Vector3 | null;
  emitter(kind: EmitterKind, n?: number): THREE.Vector3 | null;
  count(kind: HardpointKind): number;
}

export interface ImportedVisual {
  /** adaptador com a MESMA API da geometria procedural, consumido pelo FlightEngine */
  model: AircraftModel;
  manifest: AircraftAssetManifest;
  mounts: MountPoints;
  /** olho do piloto no referencial da aeronave (null = câmera atual do simulador) */
  cockpitEye: THREE.Vector3 | null;
  cockpitFov: number | null;
  cockpitRotation: THREE.Quaternion;
  hasCockpitNodes: boolean;
  /** segue os estados produzidos pelo motor de voo */
  update(dt: number, s: FlightVisualState & { gearMoving?: boolean }): void;
  /** LOD por distância da câmera (no-op sem LODs) */
  updateLod(cameraWorld: THREE.Vector3): void;
  /** modo cabine: exibe apenas os nós de cabine do próprio GLB (quando configurados) */
  setCockpitView(on: boolean): void;
  dispose(): void;
  info: { triangles: number; nodes: number; articulations: number; boundArticulations: number; textureLimit: number; texturesDownscaled: number };
}

const DEG = Math.PI / 180;
const v3 = (p: Vec3) => new THREE.Vector3(p[0], p[1], p[2]);

function glowMat(color: string | number, opacity = 1) {
  return new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: false, toneMapped: false });
}

/**
 * Constrói o GLBAircraft. Lança em qualquer falha (download, decode, manifesto) —
 * o AircraftFactory captura e cai para o procedural.
 */
export async function buildImportedVisual(o: ImportedVisualOptions): Promise<ImportedVisual> {
  // manifesto é validado por schema antes de ser usado pelo simulador
  const val = validateManifest(o.manifest);
  if (!val.ok || !val.manifest) throw new Error(`manifesto inválido: ${val.errors.slice(0, 3).map((e) => `${e.path} ${e.message}`).join("; ")}`);
  const m = val.manifest;
  const maxTex = o.maxTextureSize ?? 0;
  const entry = await acquire(o.modelUrl, maxTex, o.onProgress);
  let disposed = false;
  try {
    const scene = skeletonClone(entry.scene) as THREE.Group;
    const spec = o.spec;

    const root = new THREE.Group();
    root.name = `Imported_${m.id}_v${m.version}`;
    const align = new THREE.Group();
    align.name = "__align";
    const orient = new THREE.Group();
    orient.name = "__orient";
    orient.rotation.set(m.orientation.x * DEG, m.orientation.y * DEG, m.orientation.z * DEG, "YXZ");
    orient.scale.setScalar(m.scale);
    orient.add(scene);
    align.add(orient);
    root.add(align);
    let triangles = 0;
    let nodes = 0;
    scene.traverse((ob) => {
      nodes++;
      const mesh = ob as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const g = mesh.geometry;
        triangles += g.index ? g.index.count / 3 : (g.getAttribute("position")?.count ?? 0) / 3;
      }
    });
    if (triangles === 0) throw new Error("modelo sem geometria renderizável");
    root.updateMatrixWorld(true);
    // alinhamento: auto = centraliza X/Z e apoia o ponto mais baixo no solo pela altura do trem do SBVS
    if (m.alignment === "auto") {
      const box = new THREE.Box3().setFromObject(align);
      const c = box.getCenter(new THREE.Vector3());
      align.position.set(-c.x, -spec.gearHeight - box.min.y, -c.z);
    } else align.position.copy(v3(m.offset));
    root.updateMatrixWorld(true);

    /** ponto do referencial do GLB → referencial da aeronave (root local) */
    const toAircraft = (p: Vec3) => root.worldToLocal(scene.localToWorld(v3(p)));
    const nodeOf = (name?: string | null) => (name ? scene.getObjectByName(name) ?? null : null);
    // ponto vinculado: origem do nó + offset LOCAL (acompanha translação e
    // rotação do pivô); sem offset (manifesto antigo) = origem do nó, como antes
    const livePoint = (p: Vec3, node: string | null | undefined, nodeOffset?: Vec3) => {
      const n = nodeOf(node);
      if (!n) return toAircraft(p);
      root.updateMatrixWorld(true);
      return root.worldToLocal(boundWorldPosition(n, nodeOffset));
    };

    // ---------- elementos separados no Inspector: nós novos nomeados nascem
    // na carga (reparenting), ANTES das articulações p/ poderem ser articulados
    const lab = labConfigFromManifest(m);
    applySeparations(scene, lab.separations);

    // ---------- articulações (mesmo motor do laboratório)
    const art = lab.articulations.length ? new ArticulationEngine(scene) : null;
    art?.setDefs(lab.articulations);
    const bound = art ? lab.articulations.filter((a) => a.enabled && Boolean(scene.getObjectByName(a.objectName))).length : 0;

    // ---------- animações incorporadas (clipes ligados a canais ou em loop)
    const mixer = entry.clips.length && m.animations.length ? new THREE.AnimationMixer(scene) : null;
    const actions: { action: THREE.AnimationAction; channel: string | null; dur: number }[] = [];
    if (mixer) {
      for (const a of m.animations) {
        const clip = entry.clips.find((c) => c.name === a.clip);
        if (!clip) continue;
        const action = mixer.clipAction(clip);
        action.setLoop(a.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
        action.timeScale = a.channel ? 0 : a.speed;
        action.clampWhenFinished = true;
        action.play();
        actions.push({ action, channel: a.channel ?? null, dur: clip.duration });
      }
    }

    // ajustes de material do Inspector (roughness/metalness/alpha por nome);
    // clona antes de mexer para não contaminar o cache compartilhado
    const matOverrides = new Map((m.materials ?? []).filter((x) => x.roughness !== undefined || x.metalness !== undefined || x.opacity !== undefined).map((x) => [x.name, x]));
    if (matOverrides.size) {
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const apply = (mat: THREE.Material) => {
          const ov = matOverrides.get(mat.name);
          if (!ov) return mat;
          const c = mat.clone() as THREE.MeshStandardMaterial;
          if (ov.roughness !== undefined && typeof c.roughness === "number") c.roughness = ov.roughness;
          if (ov.metalness !== undefined && typeof c.metalness === "number") c.metalness = ov.metalness;
          if (ov.opacity !== undefined) {
            c.opacity = ov.opacity;
            c.transparent = ov.opacity < 1 || mat.transparent;
            c.depthWrite = ov.opacity < 1 ? false : mat.depthWrite;
          }
          c.needsUpdate = true;
          return c;
        };
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(apply) : apply(mesh.material);
      });
    }

    // ---------- adaptador AircraftModel
    const created: THREE.Object3D[] = [];
    const add = (ob: THREE.Object3D) => {
      root.add(ob);
      created.push(ob);
      return ob;
    };
    const len = Math.max(1, m.dimensions.length || spec.length);
    const bulb = THREE.MathUtils.clamp(len * 0.012, 0.08, 0.35);
    const lights = { nav: [] as THREE.Object3D[], beacons: [] as THREE.Object3D[], strobes: [] as THREE.Object3D[], landing: [] as THREE.Object3D[] };
    const cockpitLights: { position: THREE.Vector3; color?: string; intensity: number }[] = [];
    const cockpitLens: THREE.Object3D[] = [];
    // Sem pontos de luz no manifesto: luzes procedurais padrão pela caixa do
    // modelo (pontas de asa, cauda, dorso, nariz) — nunca ficam escondidas.
    // O usuário pode reposicionar cada ponto no Inspector (aba LABORATÓRIO).
    const lightBox = new THREE.Box3().setFromObject(align);
    const lightSpan = lightBox.getSize(new THREE.Vector3()).x || spec.span;
    const manifestLights: typeof m.lights = m.lights.length ? m.lights : (() => {
      const b = lightBox;
      const c = b.getCenter(new THREE.Vector3());
      const at = (x: number, y: number, z: number) => ({ position: [x, y, z] as [number, number, number], node: null });
      return [
        { id: "nav-left", kind: "nav" as const, color: "#ff2a2a", ...at(b.min.x, c.y, c.z) },
        { id: "nav-right", kind: "nav" as const, color: "#22ff55", ...at(b.max.x, c.y, c.z) },
        { id: "nav-tail", kind: "nav" as const, color: "#ffffff", ...at(c.x, c.y, b.max.z) },
        { id: "beacon-top", kind: "beacon" as const, color: "#ff3b1f", ...at(c.x, b.max.y, c.z) },
        { id: "strobe-left", kind: "strobe" as const, color: "#ffffff", ...at(b.min.x, c.y, c.z) },
        { id: "strobe-right", kind: "strobe" as const, color: "#ffffff", ...at(b.max.x, c.y, c.z) },
        { id: "landing-nose", kind: "landing" as const, color: "#fff4e0", ...at(c.x, b.min.y + (b.max.y - b.min.y) * 0.25, b.min.z) },
      ];
    })();
    const landingAim: { position: THREE.Vector3; direction: THREE.Vector3; taxi: boolean; intensity: number; kind: AircraftLightKind; mode: "omni" | "directional"; coneAngle: number; color?: string }[] = [];
    // luz/exaustão presa a nó acompanha o nó em tempo real (trem, leme, qualquer
    // articulação/animação): posição (origem + offset local) recalculada a cada
    // update, não congelada; `rotate` gira junto feixe/chama pela rotação do pivô
    interface BoundFollower {
      position: Vec3;
      node: string;
      nodeOffset?: Vec3;
      sinks: ((pt: THREE.Vector3) => void)[];
      rotate?: (delta: THREE.Quaternion) => void;
      /** pose de REPOUSO do nó no referencial da aeronave (referência do delta) */
      refLocalQuat?: THREE.Quaternion;
    }
    const boundFollowers: BoundFollower[] = [];
    // Referência = pose de repouso (articulações zeradas), NUNCA a pose do
    // instante da montagem: capturar com o trem recolhido fazia a direção
    // configurada girar ao baixar de novo (luz apontando para baixo).
    const restLocalQuat = (n: THREE.Object3D): THREE.Quaternion => {
      if (!art) return nodeLocalQuaternion(n, root);
      root.updateWorldMatrix(true, false);
      const rootQ = root.getWorldQuaternion(new THREE.Quaternion());
      return rootQ.invert().multiply(art.restWorldQuaternion(n));
    };
    const follow = (position: Vec3, node: string, nodeOffset: Vec3 | undefined, sinks: BoundFollower["sinks"], rotate?: BoundFollower["rotate"]) => {
      const n = nodeOf(node);
      boundFollowers.push({
        position, node, nodeOffset, sinks, rotate,
        refLocalQuat: rotate && n ? restLocalQuat(n) : undefined,
      });
    };
    for (const l of manifestLights) {
      if ((l as { enabled?: boolean }).enabled === false) continue; // desligada no Inspector: não acende no voo
      // MESMA lente HDR + halo do procedural (antes: esferinha cor ≤1 sem halo,
      // abaixo do limiar do bloom — strobe piscava invisível)
      const color = l.color ?? (l.kind === "nav" && /left|esq/i.test(l.id) ? "#ff2a2a" : l.kind === "nav" && /right|dir/i.test(l.id) ? "#22ff55" : undefined);
      const mesh = aircraftLightGroup({ kind: l.kind, color, span: lightSpan, bulbRadius: l.kind === "landing" || l.kind === "taxi" ? bulb * 1.4 : bulb, intensity: (l as { intensity?: number }).intensity, hdr: (l as { hdr?: boolean }).hdr, haloScale: (l as { halo?: number }).halo, lensScale: (l as { lensSize?: number }).lensSize });
      mesh.position.copy(m.lights.length ? livePoint(l.position, l.node, l.nodeOffset) : v3(l.position));
      mesh.name = `__light_${l.id}`;
      mesh.userData.lightKind = l.kind;
      const mode = lightModeOf(l);
      const hideSource = l.hideSource === true;
      // fonte invisível: sem lente/halo, só o efeito (feixe/iluminação abaixo)
      if (hideSource) mesh.visible = false;
      add(mesh);
      const lightFollower = m.lights.length && l.node
        ? (follow(l.position, l.node, l.nodeOffset, [(pt) => mesh.position.copy(pt)]), boundFollowers[boundFollowers.length - 1])
        : null;
      if (l.kind === "cockpit" && mode === "omni") {
        // luz interna: lente discreta + ponto p/ o PointLight do motor (tecla L)
        mesh.visible = false;
        if (!hideSource) cockpitLens.push(mesh);
        const cp = { position: mesh.position.clone(), color: l.color, intensity: (l as { intensity?: number }).intensity ?? 1 };
        cockpitLights.push(cp);
        if (lightFollower) lightFollower.sinks.push((pt) => cp.position.copy(pt));
      } else if (!hideSource) {
        // fonte invisível NÃO entra nas listas que o motor liga/desliga por
        // visibilidade (senão o interruptor ressuscitaria a lente escondida)
        (l.kind === "nav" ? lights.nav : l.kind === "beacon" ? lights.beacons : l.kind === "strobe" ? lights.strobes : lights.landing).push(mesh);
      }
      // efeito: direcional = feixe apontado (qualquer tipo); omni com fonte
      // invisível = iluminação sem lente. Omni visível = só lente/halo, como antes.
      if (mode === "directional" || (hideSource && l.kind !== "cockpit")) {
        const d = lightAimVector((l as { direction?: { yaw: number; pitch: number } }).direction);
        const aim = {
          position: mesh.position.clone(), direction: new THREE.Vector3(d[0], d[1], d[2]),
          taxi: l.kind === "taxi", intensity: (l as { intensity?: number }).intensity ?? 1,
          kind: l.kind, mode, coneAngle: clampLightCone(l.coneAngle), color: l.color,
        };
        landingAim.push(aim);
        if (lightFollower) {
          // feixe acompanha posição E rotação do pivô (luz no trem que recolhe);
          // delta já vem no referencial da aeronave, desde a pose de repouso
          const baseDir = aim.direction.clone();
          lightFollower.sinks.push((pt) => aim.position.copy(pt));
          lightFollower.rotate = (delta) => {
            aim.direction.copy(baseDir).applyQuaternion(delta).normalize();
          };
          const n = nodeOf(l.node);
          if (n) lightFollower.refLocalQuat = restLocalQuat(n);
        }
      }
    }
    // pouso primeiro (feixe principal), táxi depois, demais efeitos por último
    const aimRank = (a: (typeof landingAim)[number]) => (a.kind === "landing" ? 0 : a.kind === "taxi" ? 1 : 2);
    landingAim.sort((a, b) => aimRank(a) - aimRank(b));
    // nós de luz do próprio GLB (nomes padronizados do Blender) obedecem aos
    // mesmos interruptores das procedurais: Luz_Navegacao_*, Luz_Cauda_Branca,
    // Beacon_*, Strobe_* (e pouso/táxi quando houver)
    const namedLights: { ob: THREE.Object3D; kind: AircraftLightKind; color?: string }[] = [];
    scene.traverse((ob) => {
      const n = ob.name;
      if (!n || n.startsWith("__")) return;
      if (/^(luz_)?navegacao_|^luz_cauda|^nav[_-]/i.test(n)) {
        lights.nav.push(ob);
        namedLights.push({ ob, kind: "nav", color: /esq|left/i.test(n) ? "#ff2a2a" : /dir|right/i.test(n) ? "#22ff55" : "#ffffff" });
      } else if (/^beacon[_-]/i.test(n)) { lights.beacons.push(ob); namedLights.push({ ob, kind: "beacon" }); }
      else if (/^strobe[_-]/i.test(n)) { lights.strobes.push(ob); namedLights.push({ ob, kind: "strobe" }); }
      else if (/^(luz_)?(pouso|taxi|landing)[_-]/i.test(n)) { lights.landing.push(ob); namedLights.push({ ob, kind: /taxi/i.test(n) ? "taxi" : "landing" }); }
    });
    // halo procedural nos nós do GLB (a lente do arquivo sozinha não passa do bloom);
    // registrado em `created` p/ o dispose liberar o material do sprite
    root.updateMatrixWorld(true);
    for (const { ob, kind, color } of namedLights) { ob.userData.lightKind = kind; created.push(attachLightHalo(ob, kind, color, lightSpan)); }
    const abGroups: THREE.Group[] = [];
    const nozzleGlow: THREE.Mesh[] = [];
    const engPts = m.engines.map((e) => ({ p: livePoint(e.position, e.node, e.nodeOffset), pos: e.position, node: e.node, nodeOffset: e.nodeOffset, r: (e.radius ?? len * 0.03) * m.scale, ab: e.afterburner ?? spec.afterburner }));
    const abPts = m.emitters.filter((e) => e.kind === "afterburner").map((e) => ({ p: livePoint(e.position, e.node, e.nodeOffset), pos: e.position, node: e.node, nodeOffset: e.nodeOffset, r: len * 0.03 * (e.scale ?? 1), ab: true }));
    for (const e of abPts.length ? abPts : engPts) {
      if (!e.ab) continue;
      const g = new THREE.Group();
      g.position.copy(e.p);
      const flameLen = e.r * 7;
      const outer = new THREE.ConeGeometry(e.r * 0.95, flameLen, 16, 1, true).rotateX(Math.PI / 2).translate(0, 0, flameLen / 2);
      const inner = new THREE.ConeGeometry(e.r * 0.6, flameLen * 0.6, 12, 1, true).rotateX(Math.PI / 2).translate(0, 0, flameLen * 0.3);
      const mo = glowMat(0xff7a2a, 0.55);
      mo.blending = THREE.AdditiveBlending;
      const mi = glowMat(0x9ad0ff, 0.8);
      mi.blending = THREE.AdditiveBlending;
      g.add(new THREE.Mesh(outer, mo), new THREE.Mesh(inner, mi));
      g.visible = false;
      g.name = "__afterburner";
      add(g);
      if (e.node) follow(e.pos, e.node, e.nodeOffset, [(pt) => g.position.copy(pt)], (delta) => {
        g.quaternion.copy(delta); // delta no referencial da aeronave, desde o repouso
      });
      abGroups.push(g);
    }
    for (const e of engPts) {
      const disc = new THREE.Mesh(new THREE.CircleGeometry(e.r * 0.85, 18), glowMat(0xff8a3c, 0.1));
      disc.position.copy(e.p).add(new THREE.Vector3(0, 0, 0.02));
      disc.name = "__nozzle_glow";
      add(disc);
      if (e.node) follow(e.pos, e.node, e.nodeOffset, [(pt) => disc.position.copy(pt).add(new THREE.Vector3(0, 0, 0.02))], (delta) => {
        disc.quaternion.copy(delta);
      });
      nozzleGlow.push(disc);
    }

    // cargas: nó do GLB (controlado pelo motor de armas) ou marcador procedural no ponto
    const stores = { bomb: [] as THREE.Object3D[], missileIR: [] as THREE.Object3D[], missileRAD: [] as THREE.Object3D[] };
    const storeMat = new THREE.MeshStandardMaterial({ color: 0xd6dbe0, roughness: 0.5, metalness: 0.4 });
    const sortedHp = (kind: HardpointKind) => m.hardpoints.filter((h) => h.kind === kind).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    for (const kind of ["bomb", "missileIR", "missileRAD"] as const) {
      for (const h of sortedHp(kind)) {
        const n = nodeOf(h.node);
        if (n) stores[kind].push(n);
        else {
          const geo = kind === "bomb" ? new THREE.CapsuleGeometry(0.18, 1.6, 4, 10).rotateX(Math.PI / 2) : new THREE.CylinderGeometry(0.07, 0.07, 2.9, 8).rotateX(Math.PI / 2);
          const mesh = new THREE.Mesh(geo, storeMat);
          mesh.position.copy(toAircraft(h.position));
          mesh.castShadow = true;
          mesh.name = `__store_${h.id}`;
          add(mesh);
          stores[kind].push(mesh);
        }
      }
    }

    // pontos de efeitos: fumaça/chamas de dano saem dos emissores (ou dos motores)
    const fxPts = m.emitters.filter((e) => e.kind === "smoke" || e.kind === "flame").map((e) => livePoint(e.position, e.node, e.nodeOffset));
    const box = new THREE.Box3().setFromObject(align);
    // âncora de exaustão (heat haze, chama, rastro): pontos configurados no
    // Inspector (emitters "afterburner") > motores detectados > fumaça > caixa
    // âncoras de exaustão (heat haze/rastro no motor de voo) são os MESMOS
    // Vector3 de model.exhausts: se o ponto é vinculado, o follower atualiza
    // a âncora junto — antes era clone congelado e o efeito ficava parado
    const exhaustSrc = abPts.length ? abPts : engPts;
    const exhausts = exhaustSrc.length ? exhaustSrc.map((e) => e.p.clone()) : fxPts.length ? fxPts : [new THREE.Vector3(0, box.getCenter(new THREE.Vector3()).y, box.max.z)];
    exhaustSrc.forEach((e, i) => {
      if (e.node) follow(e.pos, e.node, e.nodeOffset, [(pt) => exhausts[i].copy(pt)]);
    });
    const wingtips = [new THREE.Vector3(box.min.x, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2), new THREE.Vector3(box.max.x, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2)];

    // trem: o motor anima o `gear` procedural por escala — aqui é um grupo neutro
    // (o trem do GLB é movido pelas articulações; ocultação opcional pelo manifesto)
    const gearDummy = new THREE.Group();
    gearDummy.name = "__gear_proxy";
    add(gearDummy);
    const gearNodes = m.landingGear.hideWhenRetracted ? m.landingGear.nodes.map((n) => nodeOf(n)).filter((x): x is THREE.Object3D => Boolean(x)) : [];

    const model: AircraftModel = {
      group: root,
      gear: gearDummy,
      ab: abGroups,
      nozzleGlow,
      prop: null,
      propDisc: null,
      strobes: lights.strobes,
      beacons: lights.beacons,
      nav: lights.nav,
      landing: lights.landing,
      spoilers: [],
      stores,
      wingtips,
      exhausts,
      landingLight: null,
      landingAim,
      cockpitLights,
      cockpitLens,
    };

    // ---------- montagens (armas/efeitos)
    const mounts: MountPoints = {
      count: (kind) => sortedHp(kind).length,
      hardpoint(kind, n) {
        const list = sortedHp(kind);
        if (!list.length) {
          if (kind === "missileIR" || kind === "missileRAD") {
            const trail = m.emitters.filter((e) => e.kind === "missileTrail");
            if (trail.length) return toAircraft(trail[Math.abs(n) % trail.length].position);
          }
          return null;
        }
        const h = list[Math.abs(n) % list.length];
        return livePoint(h.position, h.node);
      },
      emitter(kind, n = 0) {
        const list = m.emitters.filter((e) => e.kind === kind);
        if (!list.length) return null;
        const e = list[Math.abs(n) % list.length];
        return livePoint(e.position, e.node, e.nodeOffset);
      },
    };

    // ---------- cabine
    const cockpitEye = m.cockpit.eye ? toAircraft(m.cockpit.eye) : null;
    const cockpitRotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(m.cockpit.orientation.pitch * DEG, m.cockpit.orientation.yaw * DEG, m.cockpit.orientation.roll * DEG, "YXZ"));
    const cockpitSet = new Set<THREE.Object3D>();
    for (const n of m.cockpit.nodes) nodeOf(n)?.traverse((x) => cockpitSet.add(x));
    const hidden = new Map<THREE.Object3D, boolean>();

    // ---------- LOD (nós do mesmo GLB)
    const lods = m.lods.map((l) => ({ ...l, obj: nodeOf(l.node) })).filter((l) => l.obj).sort((a, b) => a.distance - b.distance);
    const tmp = new THREE.Vector3();

    let propAcc = 0;
    const info = { triangles: Math.round(triangles), nodes, articulations: lab.articulations.length, boundArticulations: bound, textureLimit: maxTex, texturesDownscaled: entry.downscaled };

    return {
      model,
      manifest: m,
      mounts,
      cockpitEye,
      cockpitFov: m.cockpit.fov,
      cockpitRotation,
      hasCockpitNodes: cockpitSet.size > 0,
      info,
      update(dt, s) {
        propAcc = (propAcc + dt * (8 + s.eng * 70)) % (Math.PI * 2);
        const st = toArticulationState({ ...s, propAngle: s.propAngle ?? (propAcc * 180) / Math.PI }, dt);
        art?.update(dt, st);
        if (mixer) {
          for (const a of actions) {
            if (!a.channel) continue;
            const v = (st as Record<string, number | undefined>)[a.channel] ?? 0;
            a.action.time = THREE.MathUtils.clamp(Math.abs(v), 0, 1) * a.dur;
          }
          mixer.update(dt);
        }
        if (gearNodes.length) for (const g of gearNodes) g.visible = s.gearPos > 0.05;
        // luz/exaustão presa a nó segue o nó neste quadro (articulação/animação),
        // na posição exata do offset local; feixe/chama giram com o pivô
        for (const f of boundFollowers) {
          const pt = livePoint(f.position, f.node, f.nodeOffset);
          for (const sink of f.sinks) sink(pt);
          if (f.rotate && f.refLocalQuat) {
            const n = nodeOf(f.node);
            if (n) f.rotate(nodeLocalDeltaQuaternion(n, root, f.refLocalQuat));
          }
        }
      },
      updateLod(cameraWorld) {
        if (!lods.length) return;
        const d = cameraWorld.distanceTo(root.getWorldPosition(tmp));
        let pick = lods[0];
        for (const l of lods) if (d >= l.distance) pick = l;
        for (const l of lods) l.obj!.visible = l === pick;
      },
      setCockpitView(on) {
        if (!cockpitSet.size) return;
        if (on && !hidden.size) {
          scene.traverse((x) => {
            if ((x as THREE.Mesh).isMesh && !cockpitSet.has(x)) {
              hidden.set(x, x.visible);
              x.visible = false;
            }
          });
          for (const c of created) {
            hidden.set(c, c.visible);
            c.visible = false;
          }
        } else if (!on && hidden.size) {
          for (const [x, vis] of hidden) x.visible = vis;
          hidden.clear();
        }
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        mixer?.stopAllAction();
        art?.dispose();
        for (const c of created) {
          c.removeFromParent();
          c.traverse((x) => {
            const mm = x as THREE.Mesh;
            if (mm.isMesh) {
              mm.geometry.dispose();
              (mm.material as THREE.Material).dispose();
            } else if ((x as THREE.Sprite).isSprite) ((x as THREE.Sprite).material as THREE.Material).dispose();
          });
        }
        storeMat.dispose();
        root.removeFromParent();
        release(o.modelUrl, maxTex);
      },
    };
  } catch (e) {
    if (!disposed) release(o.modelUrl, maxTex);
    throw e;
  }
}
