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

export class WakeSystem {
  private scene: THREE.Scene;
  private wakeSegs: WakeSeg[] = [];
  private contrailSegs: ContrailSeg[] = [];
  private emitters = new Map<string, EmitState>();
  private wakeRibbon: SegmentRibbon;
  private contrailRibbon: SegmentRibbon;
  private readonly wakeCap: number;
  private readonly contrailCap: number;
  wakeEnabled = true;
  contrailEnabled = true;

  constructor(scene: THREE.Scene, quality: Quality) {
    this.scene = scene;
    this.wakeCap = quality === "low" ? 450 : quality === "medium" ? 750 : 1050;
    this.contrailCap = quality === "low" ? 650 : quality === "medium" ? 1050 : 1450;
    this.wakeRibbon = new SegmentRibbon(this.wakeCap * 2, [1.04, 1.05, 1.07], 5);
    this.contrailRibbon = new SegmentRibbon(this.contrailCap * 2 + 128, [0.98, 1.0, 1.05], 4, true);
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
    // cabeça viva acompanha a aeronave a cada quadro (nascimento contínuo)
    e.headX = pos.x; e.headY = pos.y; e.headZ = pos.z;
    if (!e.contrailInit) {
      e.contrailInit = true; e.contrailX = pos.x; e.contrailY = pos.y; e.contrailZ = pos.z;
      return;
    }
    const dx = pos.x - e.contrailX, dy = pos.y - e.contrailY, dz = pos.z - e.contrailZ;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < spacingM) return;
    e.contrailX = pos.x; e.contrailY = pos.y; e.contrailZ = pos.z;
    if (dist > spacingM * 9) { e.headOn = false; return; } // teleporte/respawn
    const p = make();
    if (!p) { e.headOn = false; return; } // Schmidt–Appleman barrou: solta a cabeça
    e.headOn = true;
    this.contrailSegs.push({
      src, seq: e.contrailSeq++,
      x: pos.x, y: pos.y, z: pos.z, age: 0,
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
      const lastBySrc = new Map<string, ContrailSeg>();
      const alphaOf = (q: ContrailSeg, fadeDist: number) => contrailAlpha({
        ageS: q.age, lifeS: q.lifeS, widthM: q.width,
        width0M: q.width0, strength01: q.strength01,
      }) * fadeDist;
      // fita de vapor em duas camadas: halo largo e tênue + miolo
      const vaporQuad = (
        ax: number, ay: number, az: number, bx: number, by: number, bz: number,
        wA: number, wB: number, aA: number, aB: number,
      ) => {
        // halo estreito e tênue + núcleo: as duas bordas dissolvem
        // (perfil smoothstep no shader), sem as 4 linhas de contorno
        rib.quad(ax, ay, az, bx, by, bz, wA * 1.55, wB * 1.55, aA * 0.2, aB * 0.2,
          cameraPos.x, cameraPos.y, cameraPos.z);
        rib.quad(ax, ay, az, bx, by, bz, wA * 0.72, wB * 0.72, aA, aB,
          cameraPos.x, cameraPos.y, cameraPos.z);
      };
      for (const s of segs) {
        const prev = lastBySrc.get(s.src);
        lastBySrc.set(s.src, s);
        if (!prev) continue;
        // continuidade por distância (não por seq): o desbaste dos
        // trechos velhos não abre buraco; salto/teleporte, sim
        const gap = Math.hypot(s.x - prev.x, s.y - prev.y, s.z - prev.z);
        if (gap > 2600) continue;
        const distCam = Math.hypot(s.x - cameraPos.x, s.y - cameraPos.y, s.z - cameraPos.z);
        if (distCam > 120000) continue;
        const fadeDist = Math.max(0, Math.min(1, (120000 - distCam) / 40000));
        vaporQuad(
          prev.x, prev.y, prev.z, s.x, s.y, s.z,
          prev.width / 2, s.width / 2,
          alphaOf(prev, fadeDist), alphaOf(s, fadeDist),
        );
      }
      // cabeça viva: fita contínua do trecho mais novo ATÉ a aeronave
      // agora — nasce vapor perceptível junto a ela, sem degrau/jump
      for (const [src, s] of lastBySrc) {
        const e = this.emitters.get(src);
        if (!e?.headOn) continue;
        const gap = Math.hypot(e.headX - s.x, e.headY - s.y, e.headZ - s.z);
        if (gap < 2 || gap > 900) continue;
        const distCam = Math.hypot(e.headX - cameraPos.x, e.headY - cameraPos.y, e.headZ - cameraPos.z);
        if (distCam > 120000) continue;
        const fadeDist = Math.max(0, Math.min(1, (120000 - distCam) / 40000));
        const aSeg = Math.max(alphaOf(s, fadeDist), s.strength01 * 0.3 * fadeDist);
        const aHead = s.strength01 * 0.16 * fadeDist; // vapor recém-nascido, tênue
        vaporQuad(
          s.x, s.y, s.z, e.headX, e.headY, e.headZ,
          s.width / 2, s.width0 * 0.24,
          aSeg, aHead,
        );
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
