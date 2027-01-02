// Esteira de turbulência + contrail no three.js (etapa 10): guarda os
// segmentos emitidos por cada aeronave (jogador, NPC, multiplayer,
// ADS-B), evolui cada trecho (descida do par, deriva com o vento,
// afastamento perto do solo, decaimento da circulação; contrail
// derivando com cisalhamento, alargando e virando cirrus se a camada
// supersaturar) e desenha as cordas dos vórtices / a fita do contrail
// em UMA malha cada (quads entre segmentos consecutivos da mesma
// aeronave, alpha por vértice, curvatura do horizonte da etapa 8 no
// vertex shader). A matemática pura mora em wake.ts.
//
// Performance: teto de segmentos por qualidade (o mais velho sai),
// emissão por distância percorrida (não por quadro), LOD no engine
// (esteira só de aeronave próxima; contrail até longe, espaçado),
// amostragem da velocidade induzida só p/ quem está perto de um
// segmento (rejeição por distância no módulo puro).

import * as THREE from "three";
import {
  contrailAlpha, coreRadiusAt, gammaAtAge, inducedVelocityAt,
  type Vec3Like, type WakeSegment,
} from "./wake";
import { relaxVel, ADVECT_TAU, type WindXZ } from "./advection";
import { curvatureUniforms } from "./horizonRender";
import { EARTH_RADIUS_M } from "./horizonOptics";
import type { Quality } from "./terrain";

interface WakeSeg extends WakeSegment {
  src: string;
  seq: number;
  age: number;
  gamma0: number;
  tauS: number;
  coreR0: number;
  vis01: number;
  sink0: number;
  /** velocidade do material (advecção unificada: nasce parado na
   *  trajetória, entrainment gradual p/ o vento) */
  vx: number; vz: number;
  /** onde o groundY foi medido (re-mede se derivar p/ longe) */
  gx: number; gz: number;
}

interface ContrailSeg {
  src: string;
  seq: number;
  x: number; y: number; z: number;
  age: number;
  lifeS: number;
  width: number;
  width0: number;
  growthMs: number;
  strength01: number;
  sink0: number;
  vx: number; vz: number;
}

export interface WakeEmitParams {
  gamma: number;
  b0: number;
  coreRadius0: number;
  tauS: number;
  vis01: number;
  sinkMs: number;
  groundY: number;
}

export interface ContrailEmitParams {
  lifeS: number;
  width0M: number;
  growthMs: number;
  strength01: number;
  sinkMs: number;
}

interface EmitState {
  wakeX: number; wakeY: number; wakeZ: number; wakeSeq: number; wakeInit: boolean;
  contrailX: number; contrailY: number; contrailZ: number; contrailSeq: number; contrailInit: boolean;
  /** cabeça viva do contrail: posição ATUAL da aeronave (atualizada a
   *  cada chamada) p/ a fita nascer contínua até ela, sem degrau */
  headX: number; headY: number; headZ: number; headOn: boolean;
  /** últimos pontos emitidos (nascimento inercial, como a fumaça) */
  lastX: number; lastY: number; lastZ: number; lastInit: boolean;
  prevX: number; prevY: number; prevZ: number; prevInit: boolean;
}

/** Fita de quads com alpha por vértice + queda por curvatura (etapa 8). */
class SegmentRibbon {
  readonly mesh: THREE.Mesh;
  private baseColor: [number, number, number];
  private posAttr: THREE.BufferAttribute;
  private alphaAttr: THREE.BufferAttribute;
  private edgeAttr: THREE.BufferAttribute;
  readonly maxQuads: number;
  quads = 0;

  constructor(maxQuads: number, color: [number, number, number], renderOrder: number, vapor = false) {
    this.maxQuads = maxQuads;
    this.baseColor = color;
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(new Float32Array(maxQuads * 4 * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr = new THREE.BufferAttribute(new Float32Array(maxQuads * 4), 1).setUsage(THREE.DynamicDrawUsage);
    this.edgeAttr = new THREE.BufferAttribute(new Float32Array(maxQuads * 4), 1);
    for (let i = 0; i < maxQuads; i++) {
      this.edgeAttr.setX(i * 4, -1); this.edgeAttr.setX(i * 4 + 1, 1);
      this.edgeAttr.setX(i * 4 + 2, -1); this.edgeAttr.setX(i * 4 + 3, 1);
    }
    const idx = new Uint32Array(maxQuads * 6);
    for (let i = 0; i < maxQuads; i++) {
      const a = i * 4;
      idx.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6);
    }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.setAttribute("position", this.posAttr);
    geo.setAttribute("aAlpha", this.alphaAttr);
    geo.setAttribute("aEdge", this.edgeAttr);
    geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      // saída PREMULTIPLICADA (rgb já × alpha): com NormalBlending o
      // canal alpha do RT do composer/canvas escurecia a borda da
      // fita — as linhas pretas fininhas ao longo da esteira
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      uniforms: {
        uColor: { value: new THREE.Vector3(...color) },
        uVapor: { value: vapor ? 1 : 0 },
        uCurvatureK: curvatureUniforms.uCurvatureK,
        uCurvatureCamXZ: curvatureUniforms.uCurvatureCamXZ,
      },
      vertexShader: `
        attribute float aAlpha; attribute float aEdge;
        varying float vA; varying float vE; varying vec3 vW;
        uniform float uCurvatureK; uniform vec2 uCurvatureCamXZ;
        #include <logdepthbuf_pars_vertex>
        void main(){
          vA = aAlpha; vE = aEdge;
          vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
          vW = p;
          vec2 d = p.xz - uCurvatureCamXZ;
          p.y -= uCurvatureK * dot(d, d) / ${(2 * EARTH_RADIUS_M).toFixed(1)};
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: `
        uniform vec3 uColor; uniform float uVapor;
        varying float vA; varying float vE; varying vec3 vW;
        #include <logdepthbuf_pars_fragment>
        void main(){
          #include <logdepthbuf_fragment>
          float edge = 1.0 - abs(vE);
          // perfil que DISSOLVE: alpha e derivada zero na borda
          // (smoothstep) — sem degrau que vire linha de contorno
          float prof = edge * edge * (3.0 - 2.0 * edge);
          float a = vA * prof;
          if (uVapor > 0.5) {
            // vapor gasoso: perfil macio + ondulação contínua no
            // ESPAÇO DO MUNDO (sem costura entre trechos/segmentos)
            float billow = 0.84
              + 0.10 * sin(vW.x * 0.021 + vW.y * 0.013)
              + 0.06 * sin(vW.z * 0.017 - vW.x * 0.009 + vW.y * 0.021);
            a = vA * pow(prof, 1.15) * billow;
          }
          if (a < 0.003) discard;
          gl_FragColor = vec4(uColor * a, a);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
  }

  begin() { this.quads = 0; }

  /** Cor HDR conforme a luz do dia: a cena é HDR (ACES, exposição
   *  ~0,45) e o céu diurno tem luminância >> 1 — fita com cor ~1,0
   *  misturava P/ BAIXO e a borda de alpha baixo virava linha
   *  escura sobre o céu. De dia o vapor iluminado pelo Sol fica
   *  acima do céu; à noite quase apaga (só luar). */
  setLight(daylight01: number) {
    const gain = 0.05 + 2.85 * Math.max(0, Math.min(1, daylight01));
    const u = (this.mesh.material as THREE.ShaderMaterial).uniforms;
    (u.uColor.value as THREE.Vector3).set(
      this.baseColor[0] * gain, this.baseColor[1] * gain, this.baseColor[2] * gain);
  }

  /** Quad entre dois centros (a→b) com largura/alpha nas pontas, virado p/ a câmera. */
  quad(
    ax: number, ay: number, az: number, bx: number, by: number, bz: number,
    widthA: number, widthB: number, alphaA: number, alphaB: number,
    camX: number, camY: number, camZ: number,
  ) {
    if (this.quads >= this.maxQuads) return;
    if (alphaA < 0.004 && alphaB < 0.004) return;
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const dl = Math.hypot(dx, dy, dz);
    if (dl < 0.5) return;
    dx /= dl; dy /= dl; dz /= dl;
    // lateral = dir × p/ câmera (fita sempre de frente, como as do fx.ts)
    const mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
    let tx = camX - mx, ty = camY - my, tz = camZ - mz;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    let sx = dy * tz - dz * ty, sy = dz * tx - dx * tz, sz = dx * ty - dy * tx;
    const sl = Math.hypot(sx, sy, sz);
    if (sl < 1e-4) { sx = 0; sy = 1; sz = 0; } else { sx /= sl; sy /= sl; sz /= sl; }
    const i = this.quads * 4;
    this.posAttr.setXYZ(i, ax - sx * widthA, ay - sy * widthA, az - sz * widthA);
    this.posAttr.setXYZ(i + 1, ax + sx * widthA, ay + sy * widthA, az + sz * widthA);
    this.posAttr.setXYZ(i + 2, bx - sx * widthB, by - sy * widthB, bz - sz * widthB);
    this.posAttr.setXYZ(i + 3, bx + sx * widthB, by + sy * widthB, bz + sz * widthB);
    this.alphaAttr.setX(i, alphaA); this.alphaAttr.setX(i + 1, alphaA);
    this.alphaAttr.setX(i + 2, alphaB); this.alphaAttr.setX(i + 3, alphaB);
    this.quads++;
  }

  end() {
    this.mesh.geometry.setDrawRange(0, this.quads * 6);
    this.posAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.mesh.visible = this.quads > 0;
  }

  dispose(scene: THREE.Scene) {
    scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}


/**
 * Fita de vapor do contrail na MESMA lógica do rastro de fumaça do
 * motor (fx.ts CondensationRibbon), sem tocar na fumaça: vértices
 * COMPARTILHADOS numa tira contínua (não quads independentes — era
 * isso que desenhava quadros/espículas em curva, com a lateral de
 * cada quad recalculada e virando de um trecho p/ outro), centro
 * suavizado por Catmull-Rom, lateral com transporte paralelo
 * suavizado ao longo da tira, ruído de vapor pela coordenada de
 * arco (aS, como na fumaça) e UMA camada só — sem bordas de
 * halo/núcleo que virem linhas. Perfil dissolve (alpha e derivada
 * zero na borda) e o ruído corrói a borda: vapor, não geometria.
 */
interface StripPoint { x: number; y: number; z: number; w: number; a: number; s: number }

class ContrailStrip {
  readonly mesh: THREE.Mesh;
  private baseColor: [number, number, number];
  private posAttr: THREE.BufferAttribute;
  private alphaAttr: THREE.BufferAttribute;
  private edgeAttr: THREE.BufferAttribute;
  private sAttr: THREE.BufferAttribute;
  private idxAttr: THREE.BufferAttribute;
  readonly maxPoints: number;
  points = 0;
  private indices = 0;
  private prevSide: [number, number, number] | null = null;

  constructor(maxPoints: number, color: [number, number, number], renderOrder: number) {
    this.maxPoints = maxPoints;
    this.baseColor = color;
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(new Float32Array(maxPoints * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr = new THREE.BufferAttribute(new Float32Array(maxPoints * 2), 1).setUsage(THREE.DynamicDrawUsage);
    this.sAttr = new THREE.BufferAttribute(new Float32Array(maxPoints * 2), 1).setUsage(THREE.DynamicDrawUsage);
    this.edgeAttr = new THREE.BufferAttribute(new Float32Array(maxPoints * 2), 1);
    for (let i = 0; i < maxPoints; i++) {
      this.edgeAttr.setX(i * 2, -1); this.edgeAttr.setX(i * 2 + 1, 1);
    }
    this.idxAttr = new THREE.BufferAttribute(new Uint32Array(maxPoints * 6), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setIndex(this.idxAttr);
    geo.setAttribute("position", this.posAttr);
    geo.setAttribute("aAlpha", this.alphaAttr);
    geo.setAttribute("aEdge", this.edgeAttr);
    geo.setAttribute("aS", this.sAttr);
    geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      // premultiplicado, igual à fumaça e à correção das linhas
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      uniforms: {
        uColor: { value: new THREE.Vector3(...color) },
        uCurvatureK: curvatureUniforms.uCurvatureK,
        uCurvatureCamXZ: curvatureUniforms.uCurvatureCamXZ,
      },
      vertexShader: `
        attribute float aAlpha; attribute float aEdge; attribute float aS;
        varying float vA; varying float vE; varying float vS;
        uniform float uCurvatureK; uniform vec2 uCurvatureCamXZ;
        #include <logdepthbuf_pars_vertex>
        void main(){
          vA = aAlpha; vE = aEdge; vS = aS;
          vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
          vec2 d = p.xz - uCurvatureCamXZ;
          p.y -= uCurvatureK * dot(d, d) / ${(2 * EARTH_RADIUS_M).toFixed(1)};
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: `
        uniform vec3 uColor;
        varying float vA; varying float vE; varying float vS;
        #include <logdepthbuf_pars_fragment>
        float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vnoise(vec2 p){
          vec2 i = floor(p); vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
                     mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        void main(){
          #include <logdepthbuf_fragment>
          float edge = 1.0 - abs(vE);
          // vapor pela coordenada de arco, como no rastro de fumaça:
          // ondulação contínua ao longo da esteira, sem costura
          float n = vnoise(vec2(vS, vE * 1.6)) * 0.65
                  + vnoise(vec2(vS * 2.7, vE * 3.4)) * 0.35;
          // perfil que dissolve + borda corroída pelo ruído:
          // nenhuma linha, nenhum quadro, nenhuma espícula
          float prof = edge * edge * (3.0 - 2.0 * edge);
          float a = vA * pow(prof, 0.9) * (0.62 + 0.55 * n);
          if (a < 0.003) discard;
          gl_FragColor = vec4(uColor * a, a);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
  }

  /** Cor HDR conforme a luz do dia (mesma conta da fita antiga). */
  setLight(daylight01: number) {
    const gain = 0.05 + 2.85 * Math.max(0, Math.min(1, daylight01));
    const u = (this.mesh.material as THREE.ShaderMaterial).uniforms;
    (u.uColor.value as THREE.Vector3).set(
      this.baseColor[0] * gain, this.baseColor[1] * gain, this.baseColor[2] * gain);
  }

  begin() { this.points = 0; this.indices = 0; this.prevSide = null; }

  /** Quebra a tira (salto/teleporte/buraco): próximo ponto não liga. */
  breakStrip() { this.prevSide = null; }

  /**
   * Acrescenta um ponto do centro já suavizado. A lateral é
   * dir × p/ câmera, mas com transporte paralelo: projetada no
   * plano perpendicular à direção e misturada com a anterior —
   * nunca vira de repente (era a virada que fazia espícula).
   */
  point(
    x: number, y: number, z: number,
    dirX: number, dirY: number, dirZ: number,
    halfWidth: number, alpha: number, sCoord: number,
    camX: number, camY: number, camZ: number,
  ) {
    if (this.points >= this.maxPoints) return;
    let tx = camX - x, ty = camY - y, tz = camZ - z;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    let sx = dirY * tz - dirZ * ty, sy = dirZ * tx - dirX * tz, sz = dirX * ty - dirY * tx;
    let sl = Math.hypot(sx, sy, sz);
    if (sl < 1e-4) {
      // olhando ao longo da esteira: mantém a lateral anterior
      if (this.prevSide) { [sx, sy, sz] = this.prevSide; sl = 1; }
      else { sx = 0; sy = 1; sz = 0; sl = 1; }
    }
    sx /= sl; sy /= sl; sz /= sl;
    if (this.prevSide) {
      let [px, py, pz] = this.prevSide;
      if (px * sx + py * sy + pz * sz < 0) { px = -px; py = -py; pz = -pz; }
      // transporte paralelo: tira a componente ao longo da direção
      const d = px * dirX + py * dirY + pz * dirZ;
      px -= dirX * d; py -= dirY * d; pz -= dirZ * d;
      const pl = Math.hypot(px, py, pz);
      if (pl > 1e-4) {
        px /= pl; py /= pl; pz /= pl;
        sx = px + (sx - px) * 0.55; sy = py + (sy - py) * 0.55; sz = pz + (sz - pz) * 0.55;
        const ml = Math.hypot(sx, sy, sz) || 1;
        sx /= ml; sy /= ml; sz /= ml;
      }
    }
    const i = this.points * 2;
    this.posAttr.setXYZ(i, x - sx * halfWidth, y - sy * halfWidth, z - sz * halfWidth);
    this.posAttr.setXYZ(i + 1, x + sx * halfWidth, y + sy * halfWidth, z + sz * halfWidth);
    this.alphaAttr.setX(i, alpha); this.alphaAttr.setX(i + 1, alpha);
    this.sAttr.setX(i, sCoord); this.sAttr.setX(i + 1, sCoord);
    if (this.prevSide && this.points > 0) {
      const a = i - 2;
      this.idxAttr.setXYZ(this.indices / 3, a, a + 1, i);
      this.idxAttr.setXYZ(this.indices / 3 + 1, a + 1, i + 1, i);
      this.indices += 6;
    }
    this.prevSide = [sx, sy, sz];
    this.points++;
  }

  end() {
    this.mesh.geometry.setDrawRange(0, this.indices);
    this.posAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.sAttr.needsUpdate = true;
    this.idxAttr.needsUpdate = true;
    this.mesh.visible = this.indices > 0;
  }

  dispose(scene: THREE.Scene) {
    scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}


/**
 * Desenha uma tira de contrail: subdivide o centro com Catmull-Rom
 * (curva lisa mesmo com emissão espaçada e no desbaste dos trechos
 * velhos — nada de quadro quebrado em curva) e entrega pontos com
 * direção dos vizinhos p/ a lateral suavizada da ContrailStrip.
 */
function drawStrip(rib: ContrailStrip, ctrl: StripPoint[], cameraPos: Vec3Like) {
  if (ctrl.length < 2) return;
  const pts: StripPoint[] = [];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)], p1 = ctrl[i];
    const p2 = ctrl[i + 1], p3 = ctrl[Math.min(ctrl.length - 1, i + 2)];
    const span = Math.hypot(p2.x - p1.x, p2.y - p1.y, p2.z - p1.z);
    // passo de subdivisão ~ largura da esteira E distância da câmera:
    // perto (inclusive olhando ao longo, bem alto) bem fino p/ nenhuma
    // triangulação aparecer; longe (largo e diluído) grosso
    const distCam = Math.hypot((p1.x + p2.x) / 2 - cameraPos.x,
      (p1.y + p2.y) / 2 - cameraPos.y, (p1.z + p2.z) / 2 - cameraPos.z);
    const wMin = Math.min(p1.w, p2.w);
    const step = distCam < 3000 ? Math.max(5, wMin * 0.5)
      : distCam < 15000 ? Math.max(10, wMin * 0.8)
      : Math.max(24, wMin * 1.4);
    const subCap = distCam < 3000 ? 28 : distCam < 15000 ? 14 : 6;
    const sub = Math.max(1, Math.min(subCap, Math.ceil(span / step)));
    for (let j = 0; j < sub; j++) {
      const t = j / sub, t2 = t * t, t3 = t2 * t;
      const cr = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      pts.push({
        x: cr(p0.x, p1.x, p2.x, p3.x),
        y: cr(p0.y, p1.y, p2.y, p3.y),
        z: cr(p0.z, p1.z, p2.z, p3.z),
        w: Math.max(0.4, cr(p0.w, p1.w, p2.w, p3.w)),
        a: Math.max(0, cr(p0.a, p1.a, p2.a, p3.a)),
        s: p1.s + (p2.s - p1.s) * t,
      });
    }
  }
  pts.push(ctrl[ctrl.length - 1]);
  rib.breakStrip();
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i];
    const qa = pts[Math.max(0, i - 1)], qb = pts[Math.min(pts.length - 1, i + 1)];
    let dx = qb.x - qa.x, dy = qb.y - qa.y, dz = qb.z - qa.z;
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl; dy /= dl; dz /= dl;
    rib.point(q.x, q.y, q.z, dx, dy, dz, q.w, q.a, q.s,
      cameraPos.x, cameraPos.y, cameraPos.z);
  }
  rib.breakStrip();
}

export class WakeSystem {
  private scene: THREE.Scene;
  private wakeSegs: WakeSeg[] = [];
  private contrailSegs: ContrailSeg[] = [];
  private emitters = new Map<string, EmitState>();
  private wakeRibbon: SegmentRibbon;
  private contrailRibbon: ContrailStrip;
  private readonly wakeCap: number;
  private readonly contrailCap: number;
  wakeEnabled = true;
  contrailEnabled = true;

  constructor(scene: THREE.Scene, quality: Quality) {
    this.scene = scene;
    this.wakeCap = quality === "low" ? 450 : quality === "medium" ? 750 : 1050;
    this.contrailCap = quality === "low" ? 650 : quality === "medium" ? 1050 : 1450;
    this.wakeRibbon = new SegmentRibbon(this.wakeCap * 2, [1.04, 1.05, 1.07], 5);
    this.contrailRibbon = new ContrailStrip(this.contrailCap * 16 + 1024, [0.98, 1.0, 1.05], 4);
    scene.add(this.wakeRibbon.mesh);
    scene.add(this.contrailRibbon.mesh);
    this.setDaylight(1); // até o primeiro setEnvironment do motor
  }

  get wakeCount() { return this.wakeSegs.length; }
  get contrailCount() { return this.contrailSegs.length; }

  setWakeEnabled(on: boolean) {
    this.wakeEnabled = on;
    if (!on) { this.wakeSegs.length = 0; this.wakeRibbon.begin(); this.wakeRibbon.end(); }
  }

  /** Luz do dia 0..1 (world.state.daylight) p/ cor HDR das fitas. */
  setDaylight(daylight01: number) {
    this.wakeRibbon.setLight(daylight01);
    this.contrailRibbon.setLight(daylight01);
  }

  setContrailEnabled(on: boolean) {
    this.contrailEnabled = on;
    if (!on) { this.contrailSegs.length = 0; this.contrailRibbon.begin(); this.contrailRibbon.end(); }
  }

  private emitter(src: string): EmitState {
    if (this.emitters.size > 500) this.emitters.clear(); // hexes ADS-B antigos
    let e = this.emitters.get(src);
    if (!e) {
      e = {
        wakeX: 0, wakeY: 0, wakeZ: 0, wakeSeq: 0, wakeInit: false,
        contrailX: 0, contrailY: 0, contrailZ: 0, contrailSeq: 0, contrailInit: false,
        headX: 0, headY: 0, headZ: 0, headOn: false,
        lastX: 0, lastY: 0, lastZ: 0, lastInit: false,
        prevX: 0, prevY: 0, prevZ: 0, prevInit: false,
      };
      this.emitters.set(src, e);
    }
    return e;
  }

  /**
   * Emite um trecho de esteira se a aeronave andou `spacingM` desde o
   * último. `make` só é chamado na hora de emitir (a conta de
   * circulação/visibilidade não roda por quadro); devolver null =
   * sem sustentação p/ esteira agora (solo, parado) — só avança a
   * referência, sem deixar buraco que vire salto depois.
   */
  emitWake(
    src: string, pos: Vec3Like, right: Vec3Like, fwd: Vec3Like,
    spacingM: number, make: () => WakeEmitParams | null,
  ) {
    if (!this.wakeEnabled) return;
    const e = this.emitter(src);
    if (!e.wakeInit) {
      e.wakeInit = true; e.wakeX = pos.x; e.wakeY = pos.y; e.wakeZ = pos.z;
      return;
    }
    const dx = pos.x - e.wakeX, dy = pos.y - e.wakeY, dz = pos.z - e.wakeZ;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < spacingM) return;
    // teleporte/respawn: reancora sem emitir trecho gigante
    e.wakeX = pos.x; e.wakeY = pos.y; e.wakeZ = pos.z;
    if (dist > spacingM * 9) return;
    const p = make();
    if (!p || p.gamma < 4) return;
    this.wakeSegs.push({
      src, seq: e.wakeSeq++,
      cx: pos.x, cy: pos.y, cz: pos.z,
      rx: right.x, ry: right.y, rz: right.z,
      ax: fwd.x, ay: fwd.y, az: fwd.z,
      halfSep: p.b0 / 2, halfLen: spacingM / 2,
      gamma: p.gamma, gamma0: p.gamma, tauS: p.tauS,
      coreR: p.coreRadius0, coreR0: p.coreRadius0,
      vis01: p.vis01, sink0: p.sinkMs, vx: 0, vz: 0,
      groundY: p.groundY, gx: pos.x, gz: pos.z, age: 0,
    });
    if (this.wakeSegs.length > this.wakeCap) {
      this.wakeSegs.splice(0, this.wakeSegs.length - this.wakeCap);
    }
  }

  /** Idem p/ contrail: `make` devolve null quando Schmidt–Appleman barra. */
  emitContrail(
    src: string, pos: Vec3Like, spacingM: number,
    make: () => ContrailEmitParams | null,
  ) {
    if (!this.contrailEnabled) return;
    const e = this.emitter(src);
    // cabeça viva acompanha a aeronave a cada quadro (nascimento
    // contínuo), amortecida como a cabeça do rastro de fumaça: a
    // sacudida de alta frequência não entra na esteira; curva
    // sustentada entra, porque o desvio persiste quadro a quadro
    if (!e.headOn) { e.headX = pos.x; e.headY = pos.y; e.headZ = pos.z; }
    else {
      e.headX += (pos.x - e.headX) * 0.4;
      e.headY += (pos.y - e.headY) * 0.4;
      e.headZ += (pos.z - e.headZ) * 0.4;
    }
    if (!e.contrailInit) {
      e.contrailInit = true; e.contrailX = pos.x; e.contrailY = pos.y; e.contrailZ = pos.z;
      return;
    }
    const dx = pos.x - e.contrailX, dy = pos.y - e.contrailY, dz = pos.z - e.contrailZ;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < spacingM) return;
    e.contrailX = pos.x; e.contrailY = pos.y; e.contrailZ = pos.z;
    if (dist > spacingM * 9) { // teleporte/respawn
      e.headOn = false; e.lastInit = false; e.prevInit = false; return;
    }
    const p = make();
    if (!p) { e.headOn = false; return; } // Schmidt–Appleman barrou: solta a cabeça
    e.headOn = true;
    // INERCIAL, igual ao rastro de fumaça do motor: o ponto novo
    // nasce amortecido em direção à trajetória prevista pelos dois
    // pontos anteriores (só 45% do desvio instantâneo); depois de
    // emitido fica no ar e só advecta com o vento (update)
    let ex = pos.x, ey = pos.y, ez = pos.z;
    if (e.lastInit && e.prevInit) {
      const px = e.lastX + (e.lastX - e.prevX);
      const py = e.lastY + (e.lastY - e.prevY);
      const pz = e.lastZ + (e.lastZ - e.prevZ);
      ex = px + (pos.x - px) * 0.45;
      ey = py + (pos.y - py) * 0.45;
      ez = pz + (pos.z - pz) * 0.45;
    }
    e.prevX = e.lastX; e.prevY = e.lastY; e.prevZ = e.lastZ; e.prevInit = e.lastInit;
    e.lastX = ex; e.lastY = ey; e.lastZ = ez; e.lastInit = true;
    this.contrailSegs.push({
      src, seq: e.contrailSeq++,
      x: ex, y: ey, z: ez, age: 0,
      lifeS: p.lifeS, width: p.width0M, width0: p.width0M,
      growthMs: p.growthMs, strength01: p.strength01, sink0: p.sinkMs, vx: 0, vz: 0,
    });
    if (this.contrailSegs.length > this.contrailCap) {
      this.contrailSegs.splice(0, this.contrailSegs.length - this.contrailCap);
    }
  }

  /** Velocidade induzida da esteira no ponto (excluindo a própria aeronave). */
  sampleInduced(p: Vec3Like, excludeSrc?: string) {
    if (!this.wakeEnabled || this.wakeSegs.length === 0) {
      return { x: 0, y: 0, z: 0, strengthMs: 0 };
    }
    return inducedVelocityAt(p.x, p.y, p.z, this.wakeSegs, excludeSrc);
  }

  /**
   * Evolui os segmentos e reconstrói as fitas. Advecção UNIFICADA
   * (advection.ts): o segmento nasce parado no ponto da trajetória
   * e é entrainado gradualmente p/ o MESMO vento que o modelo de
   * voo sente (`windAt`, por altura acima do solo) — perto da
   * aeronave a esteira segue a trajetória sem curvar; lá para trás
   * o vento desloca. Fumaça/condensação usam a mesma física.
   */
  update(
    dt: number,
    windAt: (aglM: number) => WindXZ,
    cameraPos: Vec3Like,
    groundHeightAt: (x: number, z: number) => number,
  ) {
    // ---- esteira: descida do par, deriva, efeito solo, decaimento
    if (this.wakeEnabled) {
      const segs = this.wakeSegs;
      for (let i = segs.length - 1; i >= 0; i--) {
        const s = segs[i];
        s.age += dt;
        s.gamma = gammaAtAge(s.gamma0, s.age, s.tauS);
        if (s.age > 170 || s.gamma < Math.max(3, s.gamma0 * 0.06)) {
          segs.splice(i, 1);
          continue;
        }
        s.coreR = coreRadiusAt(s.coreR0, s.age);
        const groundY = s.groundY ?? 0;
        const hAbove = s.cy - groundY;
        // descida induzida pelo par, freada perto do solo (imagem)
        const sinkK = Math.max(0, Math.min(1, hAbove / (hAbove + s.halfSep * 1.1)));
        const sink = (s.gamma / (2 * Math.PI * Math.max(2, s.halfSep * 2))) * sinkK;
        s.cy -= sink * dt;
        if (s.cy < groundY + s.coreR * 0.8) s.cy = groundY + s.coreR * 0.8;
        // efeito solo: núcleos se afastam lateralmente quando baixos
        const groundK = Math.max(0, Math.min(1, 1 - hAbove / Math.max(4, s.halfSep * 2.4)));
        if (groundK > 0) s.halfSep += s.sink0 * 0.85 * groundK * dt;
        // deriva: entrainment gradual p/ o vento na altura do segmento
        const rv = relaxVel(s.vx, s.vz, windAt(Math.max(0, hAbove)), dt, ADVECT_TAU.wake);
        s.vx = rv.x; s.vz = rv.z;
        s.cx += s.vx * dt;
        s.cz += s.vz * dt;
        // re-mede o solo se derivou p/ longe de onde foi medido
        if (Math.hypot(s.cx - s.gx, s.cz - s.gz) > 260) {
          s.gx = s.cx; s.gz = s.cz;
          s.groundY = groundHeightAt(s.cx, s.cz);
        }
      }
      // cordas brancas dos dois núcleos (só onde condensou: vis01)
      const rib = this.wakeRibbon;
      rib.begin();
      const lastBySrc = new Map<string, WakeSeg>();
      for (const s of segs) {
        const prev = lastBySrc.get(s.src);
        lastBySrc.set(s.src, s);
        if (!prev || s.seq !== prev.seq + 1) continue;
        const distCam = Math.hypot(s.cx - cameraPos.x, s.cy - cameraPos.y, s.cz - cameraPos.z);
        if (distCam > 15000) continue;
        const fadeDist = Math.max(0, Math.min(1, (15000 - distCam) / 5000));
        for (const side of [-1, 1]) {
          const alphaOf = (q: WakeSeg) =>
            q.vis01 * 0.5 * Math.exp(-q.age / 26) *
            Math.sqrt(Math.max(0, q.gamma / Math.max(1, q.gamma0))) * fadeDist;
          rib.quad(
            prev.cx + prev.rx * prev.halfSep * side,
            prev.cy + prev.ry * prev.halfSep * side,
            prev.cz + prev.rz * prev.halfSep * side,
            s.cx + s.rx * s.halfSep * side,
            s.cy + s.ry * s.halfSep * side,
            s.cz + s.rz * s.halfSep * side,
            prev.coreR * 1.7 + 0.25, s.coreR * 1.7 + 0.25,
            alphaOf(prev), alphaOf(s),
            cameraPos.x, cameraPos.y, cameraPos.z,
          );
        }
      }
      rib.end();
    }

    // ---- contrail: deriva c/ cisalhamento, desce um pouco (esteira),
    // alarga e dilui; supersaturado vira cirrus, seco sublima
    if (this.contrailEnabled) {
      const segs = this.contrailSegs;
      for (let i = segs.length - 1; i >= 0; i--) {
        const s = segs[i];
        s.age += dt;
        if (s.age > s.lifeS) { segs.splice(i, 1); continue; }
        // desbaste longe da aeronave: trecho velho (atrás, largo e
        // diluído) vira segmento espaçado sem transição visível —
        // é o que paga a emissão fina do nascimento contínuo
        if (s.age > 110 && s.seq % 16 !== 0) { segs.splice(i, 1); continue; }
        if (s.age > 45 && s.seq % 4 !== 0) { segs.splice(i, 1); continue; }
        const rv = relaxVel(s.vx, s.vz, windAt(Math.max(0, s.y)), dt, ADVECT_TAU.contrail);
        s.vx = rv.x; s.vz = rv.z;
        s.x += s.vx * dt;
        s.z += s.vz * dt;
        // a esteira arrasta a pluma p/ baixo no início, depois estratifica
        s.y -= s.sink0 * Math.exp(-s.age / 60) * dt; // ~80–160 m até estratificar
        s.width = Math.min(460, s.width + s.growthMs * dt);
      }
      const rib = this.contrailRibbon;
      rib.begin();
      const alphaOf = (q: ContrailSeg, fadeDist: number) => contrailAlpha({
        ageS: q.age, lifeS: q.lifeS, widthM: q.width,
        width0M: q.width0, strength01: q.strength01,
      }) * fadeDist;
      // agrupa por aeronave, na ordem de emissão (velho -> novo)
      const bySrc = new Map<string, ContrailSeg[]>();
      for (const s of segs) {
        const arr = bySrc.get(s.src);
        if (arr) arr.push(s); else bySrc.set(s.src, [s]);
      }
      for (const [src, arr] of bySrc) {
        // pontos de controle: segmentos + cabeça viva até a aeronave
        const ctrl: StripPoint[] = [];
        let sCoord = 0;
        let px = 0, py = 0, pz = 0, hasPrev = false;
        const pushCtrl = (x: number, y: number, z: number, w: number, a: number) => {
          if (hasPrev) {
            const d = Math.hypot(x - px, y - py, z - pz);
            // coordenada de arco em unidades de largura, como o aS
            // da fumaça: o ruído de vapor tem escala da esteira
            sCoord += d / Math.max(6, w * 2) * 0.22;
          }
          ctrl.push({ x, y, z, w, a, s: sCoord });
          px = x; py = y; pz = z; hasPrev = true;
        };
        for (const q of arr) {
          const distCam = Math.hypot(q.x - cameraPos.x, q.y - cameraPos.y, q.z - cameraPos.z);
          if (distCam > 120000) { hasPrev = false; continue; }
          const fadeDist = Math.max(0, Math.min(1, (120000 - distCam) / 40000));
          if (hasPrev && Math.hypot(q.x - px, q.y - py, q.z - pz) > 2600) {
            // salto/teleporte: fecha esta tira e começa outra
            drawStrip(rib, ctrl, cameraPos);
            ctrl.length = 0; hasPrev = false;
          }
          // camada única um pouco mais larga/forte que o núcleo
          // antigo (o halo somava ~20% por cima dele)
          pushCtrl(q.x, q.y, q.z, q.width * 0.72, alphaOf(q, fadeDist) * 1.12);
        }
        const e = this.emitters.get(src);
        const last = arr[arr.length - 1];
        if (e?.headOn && last) {
          const gap = Math.hypot(e.headX - last.x, e.headY - last.y, e.headZ - last.z);
          const distCam = Math.hypot(e.headX - cameraPos.x, e.headY - cameraPos.y, e.headZ - cameraPos.z);
          if (gap >= 2 && gap <= 900 && distCam <= 120000) {
            const fadeDist = Math.max(0, Math.min(1, (120000 - distCam) / 40000));
            const aHead = last.strength01 * 0.22 * fadeDist; // vapor recém-nascido, tênue
            pushCtrl(e.headX, e.headY, e.headZ, last.width * 0.55, aHead);
          }
        }
        drawStrip(rib, ctrl, cameraPos);
      }
      rib.end();
    }
  }

  dispose() {
    this.wakeRibbon.dispose(this.scene);
    this.contrailRibbon.dispose(this.scene);
    this.wakeSegs.length = 0;
    this.contrailSegs.length = 0;
    this.emitters.clear();
  }
}
