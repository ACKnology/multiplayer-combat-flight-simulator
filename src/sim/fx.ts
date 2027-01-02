import * as THREE from "three";
import { pullOffset } from "../lib/depthMode";
import { groundHeight, isWater, type Quality } from "./terrain";
import { terrainGradient, slopeSlideAccel } from "./flightModel";
import type { Scars } from "./scars";
import { relaxVel, ADVECT_TAU, type WindXZ } from "./advection";

function canvasTex(size: number, draw: (c: CanvasRenderingContext2D, s: number) => void): THREE.CanvasTexture {
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  draw(cv.getContext("2d")!, size);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function glowTexture() {
  return canvasTex(64, (c, s) => {
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.22, "rgba(255,255,255,0.85)");
    g.addColorStop(0.55, "rgba(255,255,255,0.2)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
  });
}

function blobs(c: CanvasRenderingContext2D, s: number, count: number, spread: number, alpha: number, shade = false) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2, r = Math.random() * s * spread;
    const x = s / 2 + Math.cos(a) * r, y = s / 2 + Math.sin(a) * r * (shade ? 0.7 : 1);
    const rr = s * (0.12 + Math.random() * 0.2);
    const g = c.createRadialGradient(x, y, 0, x, y, rr);
    const v = shade ? Math.round(255 - Math.max(0, (y - s * 0.4) / s) * 120) : 200 + Math.floor(Math.random() * 55);
    g.addColorStop(0, `rgba(${v},${v},${Math.min(255, v + 6)},${alpha})`);
    g.addColorStop(1, `rgba(${v},${v},${v},0)`);
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
  }
}

export function smokeTexture() {
  return canvasTex(128, (c, s) => blobs(c, s, 22, 0.22, 0.34));
}

export function cloudTexture() {
  return canvasTex(128, (c, s) => blobs(c, s, 30, 0.26, 0.3, true));
}

function craterTexture() {
  return canvasTex(128, (c, s) => {
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, "rgba(14,11,9,0.95)");
    g.addColorStop(0.45, "rgba(30,24,18,0.85)");
    g.addColorStop(0.75, "rgba(45,38,30,0.35)");
    g.addColorStop(1, "rgba(45,38,30,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
    for (let i = 0; i < 26; i++) {
      c.fillStyle = `rgba(10,8,6,${0.2 + Math.random() * 0.3})`;
      c.beginPath();
      const a = Math.random() * Math.PI * 2, r = s * (0.2 + Math.random() * 0.25);
      c.arc(s / 2 + Math.cos(a) * r, s / 2 + Math.sin(a) * r, 2 + Math.random() * 6, 0, Math.PI * 2);
      c.fill();
    }
  });
}

export interface PSpawn {
  x: number; y: number; z: number;
  vx?: number; vy?: number; vz?: number;
  life: number; s0: number; s1: number;
  c0: [number, number, number, number];
  c1: [number, number, number, number];
  drag?: number; grav?: number; rot?: number; rotV?: number;
}

/** Partículas em billboards instanciados (1 draw call por camada). */
export class ParticleLayer {
  readonly mesh: THREE.Mesh;
  uniforms!: Record<string, THREE.IUniform>;
  readonly max: number;
  n = 0;
  private geo: THREE.InstancedBufferGeometry;
  private pos: Float32Array; private vel: Float32Array; private life: Float32Array;
  private sz: Float32Array; private c0: Float32Array; private c1: Float32Array;
  private rot: Float32Array; private dg: Float32Array;
  private aPos: THREE.InstancedBufferAttribute; private aSize: THREE.InstancedBufferAttribute;
  private aCol: THREE.InstancedBufferAttribute; private aRot: THREE.InstancedBufferAttribute;

  constructor(max: number, tex: THREE.Texture, additive: boolean, fog: boolean) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max * 2);
    this.sz = new Float32Array(max * 2);
    this.c0 = new Float32Array(max * 4);
    this.c1 = new Float32Array(max * 4);
    this.rot = new Float32Array(max * 2);
    this.dg = new Float32Array(max * 2);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.aPos = new THREE.InstancedBufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aRot = new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("iPos", this.aPos);
    g.setAttribute("iSize", this.aSize);
    g.setAttribute("iCol", this.aCol);
    g.setAttribute("iRot", this.aRot);
    g.instanceCount = 0;
    this.geo = g;
    const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
    uniforms.map = { value: tex };
    uniforms.tint = { value: new THREE.Color(1, 1, 1) };
    uniforms.opacity = { value: 1 };
    this.uniforms = uniforms;
    const mat = new THREE.ShaderMaterial({
      uniforms,
      fog,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: /* glsl */ `
        attribute vec3 iPos; attribute float iSize; attribute vec4 iCol; attribute float iRot;
        varying vec2 vUv; varying vec4 vCol;
        #include <fog_pars_vertex>
        #include <logdepthbuf_pars_vertex>
        void main() {
          vUv = uv; vCol = iCol;
          vec4 mvPosition = modelViewMatrix * vec4(iPos, 1.0);
          float c = cos(iRot), s = sin(iRot);
          vec2 p = vec2(c * position.x - s * position.y, s * position.x + c * position.y);
          mvPosition.xy += p * iSize;
          gl_Position = projectionMatrix * mvPosition;
          #include <logdepthbuf_vertex>
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D map; uniform vec3 tint; uniform float opacity;
        varying vec2 vUv; varying vec4 vCol;
        #include <fog_pars_fragment>
        #include <logdepthbuf_pars_fragment>
        void main() {
          #include <logdepthbuf_fragment>
          vec4 t = texture2D(map, vUv);
          gl_FragColor = vec4(vCol.rgb * t.rgb * tint, vCol.a * t.a * opacity);
          if (gl_FragColor.a < 0.004) discard;
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 12 : 10;
  }

  spawn(p: PSpawn) {
    if (this.n >= this.max) return;
    const i = this.n++;
    this.pos[i * 3] = p.x; this.pos[i * 3 + 1] = p.y; this.pos[i * 3 + 2] = p.z;
    this.vel[i * 3] = p.vx ?? 0; this.vel[i * 3 + 1] = p.vy ?? 0; this.vel[i * 3 + 2] = p.vz ?? 0;
    this.life[i * 2] = p.life; this.life[i * 2 + 1] = p.life;
    this.sz[i * 2] = p.s0; this.sz[i * 2 + 1] = p.s1;
    this.c0.set(p.c0, i * 4);
    this.c1.set(p.c1, i * 4);
    this.rot[i * 2] = p.rot ?? Math.random() * 6.28; this.rot[i * 2 + 1] = p.rotV ?? (Math.random() - 0.5) * 0.6;
    this.dg[i * 2] = p.drag ?? 0; this.dg[i * 2 + 1] = p.grav ?? 0;
  }

  private kill(i: number) {
    const j = --this.n;
    if (i === j) return;
    this.pos.copyWithin(i * 3, j * 3, j * 3 + 3);
    this.vel.copyWithin(i * 3, j * 3, j * 3 + 3);
    this.life.copyWithin(i * 2, j * 2, j * 2 + 2);
    this.sz.copyWithin(i * 2, j * 2, j * 2 + 2);
    this.c0.copyWithin(i * 4, j * 4, j * 4 + 4);
    this.c1.copyWithin(i * 4, j * 4, j * 4 + 4);
    this.rot.copyWithin(i * 2, j * 2, j * 2 + 2);
    this.dg.copyWithin(i * 2, j * 2, j * 2 + 2);
  }

  update(dt: number, windAt?: (y: number) => WindXZ) {
    let i = 0;
    while (i < this.n) {
      this.life[i * 2] -= dt;
      if (this.life[i * 2] <= 0) this.kill(i);
      else i++;
    }
    const size = this.aSize.array as Float32Array, col = this.aCol.array as Float32Array, rot = this.aRot.array as Float32Array;
    for (let k = 0; k < this.n; k++) {
      const t = 1 - this.life[k * 2] / this.life[k * 2 + 1];
      const drag = this.dg[k * 2];
      const damp = Math.max(0, 1 - drag * dt);
      if (windAt && drag > 0) {
        // advecção unificada: a partícula relaxa p/ o vento do
        // modelo de voo (não p/ zero) — fumaça/poeira derivam igual
        // à esteira e ao contrail, gradualmente (advection.ts).
        const w = windAt(this.pos[k * 3 + 1]);
        const rv = relaxVel(this.vel[k * 3], this.vel[k * 3 + 2], w, dt, 1 / drag);
        this.vel[k * 3] = rv.x;
        this.vel[k * 3 + 2] = rv.z;
      } else {
        this.vel[k * 3] *= damp;
        this.vel[k * 3 + 2] *= damp;
      }
      this.vel[k * 3 + 1] = this.vel[k * 3 + 1] * damp - this.dg[k * 2 + 1] * dt;
      this.pos[k * 3] += this.vel[k * 3] * dt;
      this.pos[k * 3 + 1] += this.vel[k * 3 + 1] * dt;
      this.pos[k * 3 + 2] += this.vel[k * 3 + 2] * dt;
      this.rot[k * 2] += this.rot[k * 2 + 1] * dt;
      const e = 1 - (1 - t) * (1 - t);
      size[k] = this.sz[k * 2] + (this.sz[k * 2 + 1] - this.sz[k * 2]) * e;
      rot[k] = this.rot[k * 2];
      const fadeIn = Math.min(1, t * 12 + 0.08);
      for (let c = 0; c < 4; c++) {
        const v = this.c0[k * 4 + c] + (this.c1[k * 4 + c] - this.c0[k * 4 + c]) * t;
        col[k * 4 + c] = c === 3 ? v * fadeIn : v;
      }
    }
    this.geo.instanceCount = this.n;
    this.aPos.needsUpdate = true;
    this.aSize.needsUpdate = true;
    this.aCol.needsUpdate = true;
    this.aRot.needsUpdate = true;
  }
}

interface Emitter {
  id: number;
  pos: THREE.Vector3; until: number; size: number; acc: number; smokeOnly: boolean;
  follow?: () => THREE.Vector3 | null;
}

const R = (a: number, b: number) => a + Math.random() * (b - a);

interface RibbonOpts { color: [number, number, number]; life: number; width0: number; width1: number; alpha: number; spacing: number; max: number; tauS?: number; noise01?: number;
  /** cor na cauda (gradiente ao longo da fita — chama: amarelo-branco -> laranja-vermelho) */
  colorTail?: [number, number, number];
  /** mistura aditiva (chama brilha sobre o fundo, sem forma sólida) */
  additive?: boolean;
  /** cabeça é o ponto mais forte e desvanece p/ a cauda (chama), em vez de nascer suave */
  headBright?: boolean }

/** Fita contínua semitransparente (condensação / fumaça de exaustão) — sem bolotinhas. */
class CondensationRibbon {
  readonly mesh: THREE.Mesh;
  private o: RibbonOpts;
  private pts: { p: THREE.Vector3; side: THREE.Vector3; age: number; str: number; vx: number; vy: number; vz: number; s: number }[] = [];
  get empty() { return this.pts.length === 0; }
  private posAttr: THREE.BufferAttribute;
  private alphaAttr: THREE.BufferAttribute;
  private edgeAttr: THREE.BufferAttribute;
  private sAttr: THREE.BufferAttribute;
  private kAttr: THREE.BufferAttribute;
  constructor(o: RibbonOpts = { color: [1.05, 1.06, 1.08], life: 1.7, width0: 0.22, width1: 1.72, alpha: 0.55, spacing: 1.2, max: 140 }) {
    this.o = o;
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(new Float32Array(o.max * 2 * 3), 3);
    this.alphaAttr = new THREE.BufferAttribute(new Float32Array(o.max * 2), 1);
    this.edgeAttr = new THREE.BufferAttribute(new Float32Array(o.max * 2), 1);
    this.sAttr = new THREE.BufferAttribute(new Float32Array(o.max * 2), 1);
    this.kAttr = new THREE.BufferAttribute(new Float32Array(o.max * 2), 1);
    for (let i = 0; i < o.max; i++) { this.edgeAttr.setX(i * 2, -1); this.edgeAttr.setX(i * 2 + 1, 1); }
    const idx: number[] = [];
    for (let i = 0; i < o.max - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    geo.setIndex(idx);
    geo.setAttribute("position", this.posAttr);
    geo.setAttribute("aAlpha", this.alphaAttr);
    geo.setAttribute("aEdge", this.edgeAttr);
    geo.setAttribute("aS", this.sAttr);
    geo.setAttribute("aK", this.kAttr);
    geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      // premultiplicado (igual ao wakeFx): borda sem linha escura
      blending: o.additive ? THREE.AdditiveBlending : THREE.CustomBlending,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      vertexShader: "attribute float aAlpha; attribute float aEdge; attribute float aS; attribute float aK; varying float vA; varying float vE; varying float vS; varying float vK;\n#include <logdepthbuf_pars_vertex>\nvoid main(){ vA=aAlpha; vE=aEdge; vS=aS; vK=aK; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);\n#include <logdepthbuf_vertex>\n}",
      uniforms: { uColor: { value: new THREE.Vector3(...o.color) }, uColorTail: { value: new THREE.Vector3(...(o.colorTail ?? o.color)) }, uNoise: { value: o.noise01 ?? 0.35 } },
      fragmentShader: "uniform vec3 uColor; uniform vec3 uColorTail; uniform float uNoise; varying float vA; varying float vE; varying float vS; varying float vK;\n#include <logdepthbuf_pars_fragment>\nfloat hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }\nfloat vnoise(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }\nvoid main(){\n#include <logdepthbuf_fragment>\nfloat edge=1.0-abs(vE); float n = vnoise(vec2(vS, vE * 1.6)) * 0.65 + vnoise(vec2(vS * 2.7, vE * 3.4)) * 0.35; float prof = edge * edge * (3.0 - 2.0 * edge); float a = vA * prof * mix(1.0, 0.35 + 0.95 * n, uNoise); if (a < 0.003) discard; gl_FragColor=vec4(mix(uColor, uColorTail, vK) * a, a); }",
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = o.additive ? 11 : 5;
  }
  /** ajusta largura/alfa/cor sem recriar a fita (intensidade muda com o dano) */
  configure(o: Partial<RibbonOpts>) {
    Object.assign(this.o, o);
    const u = (this.mesh.material as THREE.ShaderMaterial).uniforms;
    if (o.color) u.uColor.value.set(...o.color);
    if (o.colorTail) u.uColorTail.value.set(...o.colorTail);
  }
  /** head=null: só envelhece a cauda. side: direção lateral da fita (normalizada). */
  push(head: THREE.Vector3 | null, side: THREE.Vector3, strength: number, spacing = this.o.spacing, initVel?: THREE.Vector3) {
    if (head && strength > 0.02) {
      const last = this.pts[0];
      if (!last || last.p.distanceToSquared(head) > spacing * spacing) {
        const sCoord = last ? last.s + last.p.distanceTo(head) * 0.09 : 0;
        // INERCIAL (Chris, 31/12/2026): a fumaça já emitida fica na
        // trajetória do MUNDO — não sacode junto com a aeronave na
        // turbulência. O ponto novo nasce amortecido em direção à
        // trajetória prevista pelos dois pontos anteriores (só 45% do
        // desvio instantâneo da cabeça), e a orientação da fita idem:
        // a sacudida de alta frequência não entra na fita; curva
        // sustentada entra, porque o desvio persiste quadro a quadro.
        // Depois de emitido, o ponto só advecta c/ o vento (update).
        let emitP = head.clone();
        let emitSide = side.clone();
        const prev = this.pts[1];
        if (last && prev) {
          const predicted = last.p.clone().add(last.p.clone().sub(prev.p));
          emitP = predicted.add(head.clone().sub(predicted).multiplyScalar(0.45));
          emitSide = last.side.clone().lerp(side, 0.5).normalize();
        }
        this.pts.unshift({
          p: emitP, side: emitSide, age: 0, str: strength,
          vx: initVel?.x ?? 0, vy: initVel?.y ?? 0, vz: initVel?.z ?? 0, s: sCoord,
        });
        if (this.pts.length > this.o.max) this.pts.pop();
      } else { last.str = Math.max(last.str, strength); }
    }
  }
  update(dt: number, windAt?: (y: number) => WindXZ) {
    const LIFE = this.o.life;
    const tau = this.o.tauS ?? ADVECT_TAU.condensation;
    for (let i = this.pts.length - 1; i >= 0; i--) {
      const q = this.pts[i];
      q.age += dt;
      if (q.age > LIFE) { this.pts.splice(i, 1); continue; }
      // advecção unificada: nasce na trajetória, entrainment gradual
      // p/ o vento (perto não curva; longe deriva com o vento)
      if (windAt) {
        const rv = relaxVel(q.vx, q.vz, windAt(q.p.y), dt, tau);
        q.vx = rv.x; q.vz = rv.z;
      }
      q.vy *= Math.exp(-dt / tau);
      q.p.x += q.vx * dt; q.p.y += q.vy * dt; q.p.z += q.vz * dt;
    }
    const n = this.pts.length;
    for (let i = 0; i < n; i++) {
      const q = this.pts[i], k = q.age / LIFE;
      const w = this.o.width0 + k * (this.o.width1 - this.o.width0);
      const a = this.o.headBright
        ? q.str * this.o.alpha * Math.pow(1 - k, 0.85)
        : q.str * this.o.alpha * Math.pow(1 - k, 1.4) * Math.min(1, q.age * 6 + 0.25);
      this.posAttr.setXYZ(i * 2, q.p.x - q.side.x * w, q.p.y - q.side.y * w, q.p.z - q.side.z * w);
      this.posAttr.setXYZ(i * 2 + 1, q.p.x + q.side.x * w, q.p.y + q.side.y * w, q.p.z + q.side.z * w);
      this.alphaAttr.setX(i * 2, a); this.alphaAttr.setX(i * 2 + 1, a);
      this.sAttr.setX(i * 2, q.s); this.sAttr.setX(i * 2 + 1, q.s);
      this.kAttr.setX(i * 2, k); this.kAttr.setX(i * 2 + 1, k);
    }
    this.mesh.geometry.setDrawRange(0, Math.max(0, (n - 1) * 6));
    this.posAttr.needsUpdate = true; this.alphaAttr.needsUpdate = true; this.sAttr.needsUpdate = true; this.kAttr.needsUpdate = true;
    this.mesh.visible = n > 1;
  }
}

export interface WreckOpts {
  /** modelo 3D adotado pelo destroço (some no impacto; onDone devolve ao dono/pool). null = carcaça genérica escurecida. */
  obj?: THREE.Object3D | null;
  /** posição inicial — usada por referência (o destroço a atualiza); passe clone se não quiser compartilhar */
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  quat?: THREE.Quaternion;
  span: number;
  /** explosão de impacto já disparada pelo FX; aqui entra dano em área etc. */
  onImpact?: (at: THREE.Vector3, groundY: number, water: boolean, speed: number) => void;
  onDone?: () => void;
  /** peça desprendida: cai girando SEM fogo/explosão (só splash/poeira no impacto) */
  quiet?: boolean;
  /** tamanho da explosão ao bater no solo, pela velocidade de impacto e
   *  pelo combustível (damageModel.explosionSize); 0 = NÃO explode —
   *  despedaça com fogo/fumaça (ou splash, na água). Omitido = legado. */
  impactBlast?: (speed: number, water: boolean) => number;
  /** intensidade do incêndio do destroço 0..1 quando não explode */
  fire?: number;
}

interface WreckBody {
  id: number;
  obj: THREE.Object3D; own: boolean; pos: THREE.Vector3; vel: THREE.Vector3;
  quat: THREE.Quaternion; axis: THREE.Vector3; spin: number; span: number;
  acc: number; age: number; minor: boolean; quiet?: boolean;
  onImpact?: WreckOpts["onImpact"]; onDone?: () => void;
  /** já bateu e está deslizando/rolando morro abaixo (plano inclinado) */
  sliding?: boolean; slideT?: number;
  impactBlast?: WreckOpts["impactBlast"]; fire?: number;
}

const MAX_WRECKS = 6; // destroços principais simultâneos (performance)
const wreckMat = new THREE.MeshStandardMaterial({ color: 0x1a1714, roughness: 0.95, metalness: 0.3 });
const chunkGeo = new THREE.BoxGeometry(1, 0.45, 1.6);

/** carcaça genérica escurecida (fuselagem + asa) quando não dá para adotar o modelo */
function genericWreck(span: number): THREE.Group {
  const g = new THREE.Group();
  const fus = new THREE.Mesh(new THREE.CapsuleGeometry(span * 0.07, span * 0.62, 4, 8).rotateX(Math.PI / 2), wreckMat);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(span, span * 0.02, span * 0.16), wreckMat);
  wing.position.z = span * 0.05;
  const tail = new THREE.Mesh(new THREE.BoxGeometry(span * 0.34, span * 0.02, span * 0.1), wreckMat);
  tail.position.z = span * 0.38;
  g.add(fus, wing, tail);
  g.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  return g;
}

export class FX {
  readonly fire: ParticleLayer;
  readonly smoke: ParticleLayer;
  private scene: THREE.Scene;
  private lights: { l: THREE.PointLight; t: number; max: number; peak: number }[] = [];
  private decals: THREE.Mesh[] = [];
  private decalIdx = 0;
  private decalGeo = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);
  private decalMat: THREE.MeshBasicMaterial;
  private ringGeo = new THREE.RingGeometry(0.82, 1, 48).rotateX(-Math.PI / 2);
  private rings: { m: THREE.Mesh; t: number; max: number; size: number }[] = [];
  private emitters: Emitter[] = [];
  private emitterSeq = 0;
  private wreckSeq = 0;
  private ribbons: CondensationRibbon[] = [];
  private exhaustRibbons: CondensationRibbon[] = [];
  private damageRibbons = new Map<string, [CondensationRibbon, CondensationRibbon]>();
  private windAt: ((y: number) => WindXZ) | undefined;
  /** vento do modelo de voo (advecção unificada de tudo que fica p/ trás) */
  setWindAt(fn: (y: number) => WindXZ) { this.windAt = fn; }
  private wrecks: WreckBody[] = [];
  private maxDecals: number;

  constructor(scene: THREE.Scene, quality: Quality) {
    this.scene = scene;
    const lo = quality === "low";
    this.fire = new ParticleLayer(lo ? 700 : 1600, glowTexture(), true, false);
    this.smoke = new ParticleLayer(lo ? 1000 : 2600, smokeTexture(), false, true);
    scene.add(this.fire.mesh, this.smoke.mesh);
    this.decalMat = new THREE.MeshBasicMaterial({
      map: craterTexture(), transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: pullOffset(4), polygonOffsetUnits: pullOffset(4),
    });
    this.maxDecals = lo ? 30 : 70;
    // pool fixo de luzes (evita recompilar shaders)
    for (let i = 0; i < 4; i++) {
      const l = new THREE.PointLight(0xffa04a, 0, 600, 2);
      scene.add(l);
      this.lights.push({ l, t: 0, max: 1, peak: 0 });
    }
  }

  flash(p: THREE.Vector3, size: number, dur = 0.35) {
    const slot = this.lights.reduce((a, b) => (a.t < b.t ? a : b));
    slot.l.position.copy(p);
    slot.l.distance = size * 18;
    slot.peak = 2.5 * (size * 4) ** 2;
    slot.t = dur;
    slot.max = dur;
  }

  /** cicatrizes permanentes (crateras/chamuscados) ficam a cargo de Scars */
  scars: Scars | null = null;

  decal(x: number, y: number, z: number, r: number) {
    this.scars?.blast(x, y, z, r / 0.7);
  }

  explosion(p: THREE.Vector3, size: number, o: { groundY?: number; water?: boolean } = {}) {
    this.flash(p, size);
    const nS = size > 70 ? 1.9 : size > 42 ? 1.45 : 1; // explosãozona: mais partículas, não só maiores
    // núcleo
    this.fire.spawn({ x: p.x, y: p.y, z: p.z, life: 0.2, s0: size * 1.1, s1: size * 2.4, c0: [9, 7, 5, 1], c1: [3, 1.5, 0.6, 0] });
    // bola de fogo
    for (let i = 0; i < 32 * nS; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(R(0.2, 1.0) * size);
      this.fire.spawn({
        x: p.x, y: p.y, z: p.z, vx: v.x, vy: Math.abs(v.y) * 0.8 + size * 0.15, vz: v.z,
        life: R(0.7, 1.6), s0: size * R(0.4, 0.75), s1: size * R(1.3, 2.3),
        c0: [5, 2.4, 0.7, 1], c1: [1.4, 0.25, 0.05, 0], drag: 2.2,
      });
    }
    // brasas
    for (let i = 0; i < 34 * nS; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(R(0.6, 1.6) * size);
      this.fire.spawn({
        x: p.x, y: p.y, z: p.z, vx: v.x, vy: Math.abs(v.y) + size * 0.4, vz: v.z, life: R(0.9, 2.0),
        s0: R(0.6, 1.4), s1: 0.2, c0: [6, 3, 1, 1], c1: [2, 0.4, 0.1, 0], grav: 9.8, drag: 0.4,
      });
    }
    // fumaça
    for (let i = 0; i < 32 * nS; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(R(0.1, 0.5) * size);
      const g = R(0.08, 0.16);
      this.smoke.spawn({
        x: p.x + v.x * 0.5, y: p.y + v.y * 0.5, z: p.z + v.z * 0.5, vx: v.x, vy: Math.abs(v.y) * 0.5 + size * 0.12, vz: v.z,
        life: R(4, 9), s0: size * R(0.6, 1.0), s1: size * R(2.8, 4.4), c0: [g, g * 0.95, g * 0.9, 0.85], c1: [0.42, 0.4, 0.38, 0],
        drag: 0.7, grav: -1.2,
      });
    }
    // destroços
    for (let i = 0; i < 40 * nS; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(R(0.5, 1.7) * size);
      this.smoke.spawn({
        x: p.x, y: p.y, z: p.z, vx: v.x, vy: Math.abs(v.y) + size * 0.5, vz: v.z, life: R(1.4, 2.6),
        s0: R(0.5, 1.6), s1: R(0.4, 1.2), c0: [0.05, 0.045, 0.04, 1], c1: [0.05, 0.045, 0.04, 0.9], grav: 9.8, drag: 0.15, rotV: R(-6, 6),
      });
    }
    if (o.water) {
      for (let i = 0; i < 26; i++) {
        this.smoke.spawn({
          x: p.x + R(-1, 1) * size * 0.3, y: p.y, z: p.z + R(-1, 1) * size * 0.3,
          vx: R(-1, 1) * size * 0.2, vy: R(0.8, 1.9) * size, vz: R(-1, 1) * size * 0.2,
          life: R(1.5, 2.8), s0: size * 0.3, s1: size * R(0.9, 1.4), c0: [2.2, 2.3, 2.4, 0.9], c1: [1.6, 1.7, 1.8, 0], grav: 9.8, drag: 0.3,
        });
      }
    } else if (o.groundY !== undefined && p.y - o.groundY < size * 0.8) {
      this.decal(p.x, o.groundY, p.z, size * 0.7);
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        this.smoke.spawn({
          x: p.x, y: o.groundY + 1, z: p.z, vx: Math.cos(a) * size * 1.6, vy: R(1, 4), vz: Math.sin(a) * size * 1.6,
          life: R(1.8, 3), s0: size * 0.4, s1: size * 1.5, c0: [0.5, 0.42, 0.32, 0.7], c1: [0.6, 0.52, 0.42, 0], drag: 1.6,
        });
      }
      const ring = new THREE.Mesh(
        this.ringGeo,
        new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.0, 1.8), transparent: true, opacity: 0.55, depthWrite: false })
      );
      ring.position.set(p.x, o.groundY + 0.8, p.z);
      this.scene.add(ring);
      this.rings.push({ m: ring, t: 0, max: 0.6, size });
    }
  }

  spark(p: THREE.Vector3) {
    this.fire.spawn({ x: p.x, y: p.y, z: p.z, life: 0.12, s0: 2.2, s1: 4, c0: [8, 6, 3, 1], c1: [3, 1, 0.2, 0] });
    for (let i = 0; i < 3; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(R(15, 40));
      this.fire.spawn({ x: p.x, y: p.y, z: p.z, vx: v.x, vy: v.y, vz: v.z, life: R(0.2, 0.45), s0: 0.6, s1: 0.1, c0: [8, 5, 2, 1], c1: [3, 1, 0.2, 0], grav: 9.8 });
    }
  }

  dust(p: THREE.Vector3, water: boolean) {
    for (let i = 0; i < 4; i++) {
      this.smoke.spawn({
        x: p.x, y: p.y + 0.5, z: p.z, vx: R(-3, 3), vy: water ? R(8, 16) : R(3, 9), vz: R(-3, 3), life: R(0.8, 1.6),
        s0: 1.5, s1: R(4, 7), c0: water ? [2.1, 2.2, 2.3, 0.8] : [0.55, 0.47, 0.36, 0.75], c1: water ? [1.6, 1.7, 1.8, 0] : [0.6, 0.53, 0.43, 0],
        drag: 1.2, grav: water ? 9.8 : 0,
      });
    }
  }

  /**
   * SPLASH de água (queda/amerissagem): coluna branca enorme proporcional
   * à intensidade (0..1), sem fogo — cair na água não explode.
   */
  splash(p: THREE.Vector3, size: number, intensity: number) {
    const n = Math.round(18 + intensity * 46);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, rr = Math.random() * size * 0.45;
      this.smoke.spawn({
        x: p.x + Math.cos(a) * rr, y: p.y, z: p.z + Math.sin(a) * rr,
        vx: Math.cos(a) * R(1, 6) * (0.4 + intensity) + R(-2, 2),
        vy: R(6, 15) * (0.45 + intensity * 1.15),
        vz: Math.sin(a) * R(1, 6) * (0.4 + intensity) + R(-2, 2),
        life: R(1.2, 2.6), s0: size * R(0.16, 0.34), s1: size * R(0.55, 1.05),
        c0: [2.3, 2.4, 2.5, 0.92], c1: [1.65, 1.75, 1.85, 0], grav: 9.8, drag: 0.32,
      });
    }
    // névoa baixa espalhando
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      this.smoke.spawn({
        x: p.x, y: p.y + 0.6, z: p.z,
        vx: Math.cos(a) * size * (0.7 + intensity), vy: R(0.5, 2), vz: Math.sin(a) * size * (0.7 + intensity),
        life: R(1.6, 2.8), s0: size * 0.35, s1: size * 1.25,
        c0: [1.9, 2.0, 2.1, 0.55], c1: [1.6, 1.7, 1.8, 0], drag: 1.5,
      });
    }
  }

  /** estilhaços/fragmentos de quebra estrutural (sem fogo) */
  breakBurst(p: THREE.Vector3, size: number, vel: THREE.Vector3) {
    for (let i = 0; i < 14; i++) {
      this.smoke.spawn({
        x: p.x, y: p.y, z: p.z,
        vx: vel.x * 0.7 + R(-9, 9), vy: vel.y * 0.5 + R(-2, 7), vz: vel.z * 0.7 + R(-9, 9),
        life: R(0.9, 2.0), s0: R(0.35, 1.1) * size * 0.14, s1: R(0.3, 0.8),
        c0: [0.32, 0.33, 0.35, 1], c1: [0.2, 0.2, 0.2, 0.85], grav: 9.8, drag: 0.25, rotV: R(-9, 9),
      });
    }
    this.spark(p);
  }

  /** rastro de míssil */
  trail(p: THREE.Vector3) {
    this.smoke.spawn({ x: p.x, y: p.y, z: p.z, vx: R(-0.5, 0.5), vy: R(0, 1), vz: R(-0.5, 0.5), life: R(2.2, 3.4), s0: 1.4, s1: R(6, 9), c0: [2.0, 2.0, 2.0, 0.55], c1: [1.4, 1.4, 1.45, 0], drag: 0.5 });
    this.fire.spawn({ x: p.x, y: p.y, z: p.z, life: 0.07, s0: 1.8, s1: 0.8, c0: [9, 5, 2, 1], c1: [4, 1, 0.2, 0] });
  }

  /** condensação em linha numa ponta de asa (idx 0/1); head=null apaga suave */
  condensation(idx: number, head: THREE.Vector3 | null, side: THREE.Vector3, strength: number) {
    while (this.ribbons.length <= idx) { const r = new CondensationRibbon(); this.ribbons.push(r); this.scene.add(r.mesh); }
    this.ribbons[idx].push(head, side, strength);
  }

  /**
   * Rastro contínuo e suave de fumaça marrom de queima de combustível atrás
   * da exaustão (fita cruzada: duas fitas por exaustão, sem bolotinhas).
   * Fica no caminho percorrido e dissipa em ~8 s. strength ~0..1.6 conforme
   * empuxo/potência; widthScale acompanha o porte da turbina.
   */
  exhaustTrail(idx: number, head: THREE.Vector3 | null, side: THREE.Vector3, strength: number, spacing: number, widthScale = 1, initVel?: THREE.Vector3) {
    while (this.exhaustRibbons.length <= idx) {
      const r = new CondensationRibbon({ color: [0.32, 0.24, 0.16], life: 8, width0: 0.35 * widthScale, width1: 5.5 * widthScale, alpha: 0.16, spacing: 2.5, max: 240, tauS: ADVECT_TAU.exhaust, noise01: 0.6 });
      this.exhaustRibbons.push(r);
      this.scene.add(r.mesh);
    }
    this.exhaustRibbons[idx].push(head, side, strength, spacing, initVel);
  }

  /**
   * Fumaça de dano CONTÍNUA (fita cruzada com ruído, sem bolotinhas —
   * Chris, 31/12/2026: "não existe fumaça em bolotinhas"). Chamar a
   * cada quadro com a cabeça na peça; head=null só envelhece a cauda.
   * Nasce com a velocidade do jato p/ trás e relaxa p/ o mesmo vento
   * da esteira/contrail (advecção unificada).
   */
  damageTrail(
    key: string, head: THREE.Vector3 | null,
    sideA: THREE.Vector3, sideB: THREE.Vector3, strength: number,
    o: { color: [number, number, number]; alpha: number; width0: number; width1: number; lifeS?: number; tauS?: number;
      spacing?: number; colorTail?: [number, number, number]; additive?: boolean; headBright?: boolean; noise01?: number },
    initVel?: THREE.Vector3,
  ) {
    let pair = this.damageRibbons.get(key);
    if (!pair) {
      const mk = () => new CondensationRibbon({
        color: o.color, colorTail: o.colorTail, additive: o.additive, headBright: o.headBright,
        life: o.lifeS ?? 5, width0: o.width0, width1: o.width1,
        alpha: o.alpha, spacing: o.spacing ?? 1.1, max: 320,
        tauS: o.tauS ?? ADVECT_TAU.damageSmoke, noise01: o.noise01 ?? 0.85,
      });
      pair = [mk(), mk()];
      this.damageRibbons.set(key, pair);
      this.scene.add(pair[0].mesh, pair[1].mesh);
    }
    pair[0].configure({ width0: o.width0, width1: o.width1, alpha: o.alpha, color: o.color, colorTail: o.colorTail });
    pair[1].configure({ width0: o.width0, width1: o.width1, alpha: o.alpha, color: o.color, colorTail: o.colorTail });
    pair[0].push(head, sideA, strength, o.spacing ?? 1.1, initVel);
    pair[1].push(head, sideB, strength, o.spacing ?? 1.1, initVel);
  }

  /**
   * Chama de dano CONTÍNUA (Chris, 31/12/2026): fita cruzada aditiva
   * com gradiente amarelo-branco na base -> laranja-vermelho na ponta,
   * afinando até sumir em poucos metros — sem bolotinhas/esferas.
   * Depois da chama, só a fumaça contínua (damageTrail) continua.
   * Chamar a cada quadro; head=null só envelhece a cauda.
   */
  damageFlame(
    key: string, head: THREE.Vector3 | null,
    sideA: THREE.Vector3, sideB: THREE.Vector3, strength: number,
    size: number, initVel?: THREE.Vector3,
  ) {
    this.damageTrail(key, head, sideA, sideB, strength, {
      color: [3.4, 2.0, 0.6], colorTail: [1.7, 0.38, 0.05],
      alpha: 0.8, width0: Math.max(0.12, size * 0.5), width1: Math.max(0.02, size * 0.05),
      lifeS: 0.3, tauS: 0.35, spacing: 0.3, additive: true, headBright: true, noise01: 0.9,
    }, initVel);
  }

  /** vaporzinho branco leve do pneu no toque do pouso (intensity 0..1) */
  tireSmoke(p: THREE.Vector3, intensity: number, back: THREE.Vector3) {
    const n = Math.round(2 + intensity * 6);
    for (let i = 0; i < n; i++) {
      this.smoke.spawn({
        x: p.x + R(-0.5, 0.5), y: p.y + R(0, 0.35), z: p.z + R(-0.5, 0.5),
        vx: back.x * R(2, 7) + R(-1.5, 1.5), vy: R(0.6, 2.2), vz: back.z * R(2, 7) + R(-1.5, 1.5),
        life: R(0.55, 1.1), s0: R(0.5, 0.9), s1: R(1.6, 2.8) * (0.6 + intensity * 0.6),
        c0: [1.6, 1.6, 1.6, 0.2 + intensity * 0.3], c1: [1.35, 1.35, 1.35, 0], drag: 1.1,
      });
    }
  }

  /**
   * Poeira marrom levantada do solo pelo jato/pressão das asas.
   * Vida LONGA (4–8 s) e arrasto baixo: a nuvem fica suspensa onde foi
   * levantada e dissipa devagar, como poeira de verdade — não some rápido.
   */
  groundDust(p: THREE.Vector3, vel: THREE.Vector3, intensity: number) {
    const g = R(0.8, 1.15);
    this.smoke.spawn({
      x: p.x, y: p.y, z: p.z,
      vx: vel.x + R(-2, 2), vy: R(0.25, 1.3) * (0.5 + intensity), vz: vel.z + R(-2, 2),
      life: R(4, 8), s0: R(1.8, 3.2), s1: R(8, 14) * (0.7 + intensity * 0.55),
      c0: [0.36 * g, 0.27 * g, 0.17 * g, 0.15 + intensity * 0.3], c1: [0.42 * g, 0.34 * g, 0.23 * g, 0],
      drag: 0.42,
    });
  }

  /** fumaça genérica (motor danificado, vórtices, etc.) */
  puff(p: THREE.Vector3, rgb: [number, number, number], alpha: number, s0: number, s1: number, life: number, v?: THREE.Vector3) {
    this.smoke.spawn({ x: p.x, y: p.y, z: p.z, vx: v?.x ?? 0, vy: v?.y ?? 0, vz: v?.z ?? 0, life, s0, s1, c0: [rgb[0], rgb[1], rgb[2], alpha], c1: [rgb[0], rgb[1], rgb[2], 0], drag: 0.8 });
  }

  flame(p: THREE.Vector3, s: number) {
    this.fire.spawn({ x: p.x + R(-0.3, 0.3) * s, y: p.y, z: p.z + R(-0.3, 0.3) * s, vy: R(2, 6), life: R(0.3, 0.7), s0: s * R(0.6, 1), s1: s * 0.2, c0: [5, 2.2, 0.6, 1], c1: [1.5, 0.3, 0.05, 0] });
  }

  /** foco de incêndio persistente */
  burn(p: THREE.Vector3, size: number, ms: number, follow?: () => THREE.Vector3 | null, smokeOnly = false) {
    this.emitters.push({ id: ++this.emitterSeq, pos: p.clone(), until: performance.now() + ms, size, acc: 0, smokeOnly, follow });
  }

  /** coluna de fumaça densa e persistente (impacto no solo) */
  smokeColumn(p: THREE.Vector3, size: number, burnMs = 45000) {
    this.burn(p.clone(), Math.max(3, size * 0.55), burnMs);
    for (let i = 0; i < 26; i++) {
      const g = R(0.05, 0.13);
      this.smoke.spawn({
        x: p.x + R(-0.25, 0.25) * size, y: p.y + R(0, 0.4) * size, z: p.z + R(-0.25, 0.25) * size,
        vx: R(-2, 2) + 1.5, vy: R(7, 17), vz: R(-2, 2),
        life: R(8, 15), s0: size * R(0.5, 0.9), s1: size * R(2.6, 4.2),
        c0: [g, g, g, 0.9], c1: [0.36, 0.35, 0.34, 0], drag: 0.22, grav: -0.55,
      });
    }
  }

  /**
   * Destroço em queda: aeronave destruída no céu não some — explode, cai
   * pegando fogo com rastro de fumaça bem longo, tombando, e ao bater no
   * chão explode de novo (bem grande) com coluna de fumaça persistente.
   * Vale para jogador, IA, ADS-B, remoto e drone (modelo adotado ou genérico).
   */
  dropWreck(o: WreckOpts) {
    const mains = this.wrecks.filter((w) => !w.minor);
    if (mains.length >= MAX_WRECKS) this.finishWreck(mains[0], false);
    const own = !o.obj;
    const obj = o.obj ?? genericWreck(o.span);
    if (own) this.scene.add(obj);
    obj.visible = true;
    obj.position.copy(o.pos);
    const quat = o.quat?.clone() ?? obj.quaternion.clone();
    obj.quaternion.copy(quat);
    this.wrecks.push({
      id: ++this.wreckSeq,
      obj, own, pos: o.pos, vel: o.vel.clone(), quat,
      axis: new THREE.Vector3().randomDirection(),
      spin: R(0.7, 1.9) * (Math.random() < 0.5 ? -1 : 1),
      span: o.span, acc: 0, age: 0, minor: !!o.quiet, quiet: o.quiet, onImpact: o.onImpact, onDone: o.onDone,
      impactBlast: o.impactBlast, fire: o.fire,
    });
    if (o.quiet) return; // peça solta: sem pedaços extras nem rastro de fogo
    // pedaços menores se soltando (asa/motor) com rastro próprio
    for (let i = 0; i < 4; i++) {
      const chunk = new THREE.Mesh(chunkGeo, wreckMat);
      const cs = o.span * R(0.1, 0.22);
      chunk.scale.setScalar(cs);
      chunk.castShadow = true;
      const cp = o.pos.clone().add(new THREE.Vector3().randomDirection().multiplyScalar(o.span * 0.25));
      chunk.position.copy(cp);
      this.scene.add(chunk);
      this.wrecks.push({
        id: ++this.wreckSeq,
        obj: chunk, own: true, pos: cp,
        vel: o.vel.clone().multiplyScalar(R(0.75, 1.02)).add(new THREE.Vector3().randomDirection().multiplyScalar(R(4, 14))),
        quat: new THREE.Quaternion().random(), axis: new THREE.Vector3().randomDirection(),
        spin: R(2, 5), span: cs * 2, acc: Math.random() * 4, age: 0, minor: true,
      });
    }
  }

  /** cancela o destroço desse objeto sem explosão (ex.: dono renasceu antes do impacto) */
  cancelWreck(obj: THREE.Object3D) {
    const w = this.wrecks.find((x) => x.obj === obj);
    if (w) this.finishWreck(w, false);
  }

  private finishWreck(w: WreckBody, impact: boolean) {
    const i = this.wrecks.indexOf(w);
    if (i >= 0) this.wrecks.splice(i, 1);
    if (impact) this.impactEffects(w);
    if (w.own) this.scene.remove(w.obj);
    else w.obj.visible = false;
    w.onDone?.();
  }

  /** explosão/fogo/splash/poeira do impacto (sem remover o corpo: em
   *  encosta ele ainda desliza morro abaixo depois disto) */
  private impactEffects(w: WreckBody) {
      const gy = groundHeight(w.pos.x, w.pos.z);
      const water = isWater(w.pos.x, w.pos.z);
      const at = w.pos.clone().setY(gy + Math.max(1.5, w.span * 0.1));
      if (w.quiet) {
        // peça que caiu: splash se for água, poeira se for terra — sem explosão
        if (water) this.splash(at, Math.max(3, w.span * 0.8), 0.4);
        else this.dust(at, false);
      } else if (w.minor) {
        this.explosion(at, Math.max(4, w.span * 0.7), water ? { water: true } : { groundY: gy });
      } else if (w.impactBlast) {
        // desfecho proporcional a velocidade × combustível (damageModel):
        // explosãozona quando condizente; senão despedaça com fogo/fumaça;
        // na água, splash — nunca explode
        const blast = water ? 0 : w.impactBlast(w.vel.length(), water);
        if (blast > 0) {
          this.explosion(at, blast, { groundY: gy });
          this.explosion(at.clone().add(new THREE.Vector3(R(-6, 6), w.span * 0.25, R(-6, 6))), blast * 0.55, { groundY: gy });
          this.smokeColumn(at, Math.max(12, blast * 0.7), 65000);
          this.burn(at, Math.max(4, w.span * 0.35), 55000);
        } else if (water) {
          this.splash(at, Math.max(10, w.span * 0.9), 0.85);
        } else {
          const fire = w.fire ?? 0.7;
          this.dust(at, false);
          this.breakBurst(at, w.span * 1.2, w.vel);
          if (fire > 0.08) this.burn(at, Math.max(2.5, w.span * (0.14 + fire * 0.3)), 30000 + fire * 35000);
          this.smokeColumn(at, Math.max(7, w.span * (0.4 + fire * 0.7)), 30000 + fire * 35000);
        }
      } else {
        // legado (sem classificação): explosão bem grande + muita fumaça
        this.explosion(at, Math.max(20, w.span * 1.5), water ? { water: true } : { groundY: gy });
        this.explosion(at.clone().add(new THREE.Vector3(R(-6, 6), w.span * 0.25, R(-6, 6))), Math.max(14, w.span * 1.0), water ? { water: true } : { groundY: gy });
        if (!water) this.smokeColumn(at, Math.max(10, w.span * 0.8), 55000);
        else this.burn(at, 5, 25000);
      }
      w.onImpact?.(at, gy, water, w.vel.length());
  }

  /** destroço/peça apoiado em encosta: g·sinθ morro abaixo − atrito,
   *  rolando, seguindo o terreno, até o atrito segurar (ou sair da encosta) */
  private slideWreck(w: WreckBody, dt: number) {
    w.slideT = (w.slideT ?? 0) + dt;
    const { gx, gz } = terrainGradient(groundHeight, w.pos.x, w.pos.z, 3);
    const mu = w.quiet ? 0.38 : 0.45; // peça solta desliza um pouco mais
    const acc = slopeSlideAccel(gx, gz, w.vel.x, w.vel.z, mu);
    const sp0 = Math.hypot(w.vel.x, w.vel.z);
    if ((!acc.sliding && sp0 < 0.4) || (w.slideT ?? 0) > 14 || isWater(w.pos.x, w.pos.z)) {
      this.finishWreck(w, false); // assentou: some como antes (fogo fica no impacto)
      return;
    }
    w.vel.x += acc.ax * dt;
    w.vel.z += acc.az * dt;
    w.vel.y = 0;
    const sp = Math.hypot(w.vel.x, w.vel.z);
    if (sp > 20) { w.vel.x *= 20 / sp; w.vel.z *= 20 / sp; } // tombamento não vira trenó
    w.pos.x += w.vel.x * dt;
    w.pos.z += w.vel.z * dt;
    w.pos.y = groundHeight(w.pos.x, w.pos.z) + Math.max(0.6, w.span * 0.07);
    if (sp > 0.1) {
      // rola em torno do eixo horizontal perpendicular ao movimento
      const axis = new THREE.Vector3(w.vel.z / sp, 0, -w.vel.x / sp);
      const radius = Math.max(0.6, w.span * 0.12);
      w.quat.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, (sp * dt) / radius));
    }
    w.obj.position.copy(w.pos);
    w.obj.quaternion.copy(w.quat);
    if (!w.quiet && sp > 1) this.damageFlame(`wreck-flame-${w.id}`, w.pos, new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1),
      0.9, Math.max(1.2, w.span * 0.3), new THREE.Vector3(-w.vel.x * 0.25, 2.5, -w.vel.z * 0.25));
    if (sp > 2.5 && Math.random() < dt * 8) this.dust(w.pos, false);
  }

  private updateWrecks(dt: number) {
    for (const w of [...this.wrecks]) {
      if (!this.wrecks.includes(w)) continue; // já finalizado por callback/cap
      w.age += dt;
      if (w.sliding) { this.slideWreck(w, dt); continue; }
      // gravidade + arrasto (velocidade terminal ~75 m/s, horizontal sangra)
      w.vel.y = Math.max(-78, w.vel.y - 9.81 * dt);
      const damp = Math.exp(-(w.minor ? 0.22 : 0.1) * dt);
      w.vel.x *= damp; w.vel.z *= damp;
      w.pos.addScaledVector(w.vel, dt);
      w.quat.multiply(new THREE.Quaternion().setFromAxisAngle(w.axis, w.spin * dt));
      w.obj.position.copy(w.pos);
      w.obj.quaternion.copy(w.quat);
      // chama CONTÍNUA de poucos metros + fumaça em fita bem longa
      // atrás (sem bolotinhas — Chris, 31/12/2026)
      if (!w.quiet) {
        const sideA = new THREE.Vector3(1, 0, 0), sideB = new THREE.Vector3(0, 0, 1);
        const back = w.vel.clone().multiplyScalar(-0.16); back.y += 2;
        this.damageFlame(`wreck-flame-${w.id}`, w.pos, sideA, sideB, 1,
          Math.max(1.6, w.span * 0.34), back);
        this.damageTrail(`wreck-smoke-${w.id}`, w.pos, sideA, sideB, 0.95,
          { color: [0.08, 0.08, 0.08], alpha: 0.6, width0: Math.max(0.8, w.span * 0.16), width1: Math.max(4, w.span * 0.9), lifeS: 10, spacing: 2.2 },
          w.vel.clone().multiplyScalar(0.06).add(new THREE.Vector3(0, 1, 0)));
      }
      const gy = groundHeight(w.pos.x, w.pos.z);
      if (w.pos.y <= gy + Math.max(0.6, w.span * 0.07) || w.age > 180) {
        // PLANO INCLINADO: em encosta (não água, inclinação de verdade) o
        // destroço/peça não fica grudado no ponto do impacto — dispara os
        // efeitos do impacto e desliza/rola morro abaixo até assentar.
        const { gx, gz } = terrainGradient(groundHeight, w.pos.x, w.pos.z, 3);
        if (w.age <= 180 && !isWater(w.pos.x, w.pos.z) && Math.hypot(gx, gz) > 0.12) {
          this.impactEffects(w);
          w.sliding = true;
          w.slideT = 0;
          w.vel.y = 0;
          w.vel.x *= 0.35; w.vel.z *= 0.35; // impacto come a maior parte
          w.pos.y = gy + Math.max(0.6, w.span * 0.07);
          w.obj.position.copy(w.pos);
        } else this.finishWreck(w, true);
      }
    }
  }

  update(dt: number) {
    const now = performance.now();
    for (let i = this.emitters.length - 1; i >= 0; i--) {
      const e = this.emitters[i];
      if (now > e.until) {
        this.emitters.splice(i, 1);
        continue;
      }
      if (e.follow) {
        const f = e.follow();
        if (!f) {
          this.emitters.splice(i, 1);
          continue;
        }
        e.pos.copy(f);
      }
      const fade = Math.min(1, (e.until - now) / 4000);
      // chama contínua subindo + coluna de fumaça em fita (sem bolotinhas)
      const sideA = new THREE.Vector3(1, 0, 0), sideB = new THREE.Vector3(0, 0, 1);
      if (!e.smokeOnly) {
        this.damageFlame(`burn-flame-${e.id}`, e.pos, sideA, sideB, fade,
          e.size * 1.5 + 0.6, new THREE.Vector3(0, 3.5 + e.size * 0.7, 0));
      }
      this.damageTrail(`burn-smoke-${e.id}`,
        e.pos.clone().add(new THREE.Vector3(0, e.size * 0.5, 0)), sideA, sideB, fade,
        { color: [0.09, 0.09, 0.09], alpha: 0.55, width0: e.size * 0.55, width1: e.size * 2.4, lifeS: 7, spacing: 1.4 },
        new THREE.Vector3(1.2, 4.5, 0));
    }
    for (const s of this.lights) {
      if (s.t <= 0) {
        s.l.intensity = 0;
        continue;
      }
      s.t -= dt;
      s.l.intensity = Math.max(0, s.peak * (s.t / s.max) ** 2);
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.t += dt;
      const k = r.t / r.max;
      r.m.scale.setScalar(r.size * (0.6 + k * 5));
      (r.m.material as THREE.MeshBasicMaterial).opacity = 0.55 * (1 - k);
      if (k >= 1) {
        this.scene.remove(r.m);
        (r.m.material as THREE.Material).dispose();
        this.rings.splice(i, 1);
      }
    }
    for (const r of this.ribbons) r.update(dt, this.windAt);
    for (const r of this.exhaustRibbons) r.update(dt, this.windAt);
    for (const [key, pair] of this.damageRibbons) {
      pair[0].update(dt, this.windAt);
      pair[1].update(dt, this.windAt);
      if (pair[0].empty && pair[1].empty) {
        this.scene.remove(pair[0].mesh, pair[1].mesh);
        this.damageRibbons.delete(key);
      }
    }
    this.updateWrecks(dt);
    this.fire.update(dt, this.windAt);
    this.smoke.update(dt, this.windAt);
  }
}
// ------------------------------------------------- furos na aeronave
// Frente 7: furo/rasgo ONDE o tiro pegou, preso ao modelo (acompanha
// a aeronave — decalque de mundo ficaria flutuando atrás). Plano
// escuro irregular orientado p/ fora da superfície, pool circular por
// aeronave; some no respawn/reparo. Textura compartilhada.
let holeTexCache: THREE.CanvasTexture | null = null;
function holeTexture(): THREE.CanvasTexture {
  if (!holeTexCache) {
    holeTexCache = canvasTex(128, (c, s) => {
      const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, "rgba(4,3,3,0.95)");
      g.addColorStop(0.45, "rgba(12,9,7,0.88)");
      g.addColorStop(0.75, "rgba(60,48,36,0.35)");
      g.addColorStop(1, "rgba(60,48,36,0)");
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
      // rasgos radiais (chapa rasgada)
      c.strokeStyle = "rgba(8,6,5,0.8)";
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * 6.283 + Math.random() * 0.5;
        c.lineWidth = 1.5 + Math.random() * 2.5;
        c.beginPath();
        c.moveTo(s / 2, s / 2);
        c.lineTo(s / 2 + Math.cos(a) * s * (0.28 + Math.random() * 0.2), s / 2 + Math.sin(a) * s * (0.28 + Math.random() * 0.2));
        c.stroke();
      }
    });
  }
  return holeTexCache;
}

export interface HolePool { meshes: THREE.Mesh[]; idx: number }

export function makeHolePool(): HolePool {
  return { meshes: [], idx: 0 };
}

/** cola um furo no modelo, no ponto local do impacto, virado p/ a
 *  normal local (p/ fora). `size` em metros (calibre/energia). */
export function attachHole(
  pool: HolePool, parent: THREE.Object3D,
  localPos: THREE.Vector3, localNormal: THREE.Vector3, size: number, max = 36,
) {
  let mesh: THREE.Mesh;
  if (pool.meshes.length < max) {
    mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: holeTexture(), transparent: true, depthWrite: false,
        side: THREE.DoubleSide, polygonOffset: true,
        polygonOffsetFactor: pullOffset(6), polygonOffsetUnits: pullOffset(12),
      }),
    );
    mesh.name = "__hole";
    mesh.renderOrder = 5;
    pool.meshes.push(mesh);
  } else {
    mesh = pool.meshes[pool.idx % max];
    pool.idx++;
    mesh.parent?.remove(mesh);
  }
  const n = localNormal.lengthSq() > 1e-6 ? localNormal.clone().normalize() : new THREE.Vector3(0, 1, 0);
  mesh.position.copy(localPos).addScaledVector(n, 0.05);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  mesh.rotateZ(Math.random() * 6.283);
  mesh.scale.set(size, size, 1);
  mesh.visible = true;
  parent.add(mesh);
}

export function clearHoles(pool: HolePool) {
  for (const m of pool.meshes) { m.parent?.remove(m); m.visible = false; }
  pool.idx = 0;
}
