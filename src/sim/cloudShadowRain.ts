// Sombra de nuvem no solo + cortina de precipitação localizada —
// render da etapa 9 (a matemática pura mora em wxField.ts).
//
// - Sombra: uma malha só (grade 9×9 por célula, drapada no
//   groundHeight a 2 Hz — a sombra anda com a deriva, sem custo por
//   quadro), mancha elíptica suave com borda erodida pelo ruído da
//   MESMA semente da célula. Pegada projetada ao longo do Sol
//   (cloudShadowOf): Sol baixo = sombra longa/difusa, noite some.
// - Cortina: 2 quads verticais cruzados por célula precipitante
//   (instanced, 1 draw call), da base ao solo ou até a altura da
//   virga, inclinada pelo cisalhamento, estrias descendentes
//   animadas em shader (chuva rápida, neve lenta, granizo mais),
//   bordas erodidas por ruído. Lado do Sol prateado, contra o Sol
//   escurece (silhueta) — e é olhando p/ longe do Sol, com a cortina
//   iluminada atrás, que o arco-íris da etapa 8 aparece.
// - Sem partículas distantes: perto da aeronave quem manda é o
//   Precip (partículas locais, ligadas pela mesma cortina no motor).
// Raios crepusculares entre células ficaram fora desta etapa
// (fullscreen shader a mais); a prata/silhueta da cortina já dá a
// leitura de luz atravessando a chuva.

import * as THREE from "three";
import { groundHeight } from "./terrain";
import { curvatureUniforms } from "./horizonRender";
import {
  cloudShadowOf, precipCurtainOf,
  type WxCell, type WxPrecipInput,
} from "./wxField";

const MAX_SHADOW = 84;
const GRID = 9; // vértices por lado da mancha
const MAX_CURTAIN = 64;

const NOISE_GLSL = /* glsl */ `
  float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1, 0)), u.x),
               mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm3(vec2 p) {
    float v = 0.0, a = 0.55;
    for (int o = 0; o < 3; o++) { v += a * vnoise(p); p *= 2.07; a *= 0.55; }
    return v;
  }
`;

export class CloudShadowRain {
  readonly group = new THREE.Group();
  shadowCount = 0;
  curtainCount = 0;
  private enabled = true;
  private shadowMesh: THREE.Mesh;
  private shadowPos: THREE.BufferAttribute;
  private shadowData: THREE.BufferAttribute;
  private shadowUniforms: Record<string, THREE.IUniform>;
  private curtainMesh: THREE.Mesh;
  private cCenter: THREE.InstancedBufferAttribute;
  private cSize: THREE.InstancedBufferAttribute;
  private cData: THREE.InstancedBufferAttribute;
  private cShear: THREE.InstancedBufferAttribute;
  private curtainUniforms: Record<string, THREE.IUniform>;
  private shadowT = 0;

  constructor() {
    // ------------------------------------------------ sombra no solo
    const vertsPer = GRID * GRID;
    const pos = new Float32Array(MAX_SHADOW * vertsPer * 3);
    const uv = new Float32Array(MAX_SHADOW * vertsPer * 2);
    const data = new Float32Array(MAX_SHADOW * vertsPer * 2);
    const index: number[] = [];
    for (let c = 0; c < MAX_SHADOW; c++) {
      const base = c * vertsPer;
      for (let j = 0; j < GRID; j++) {
        for (let i = 0; i < GRID; i++) {
          const v = base + j * GRID + i;
          uv[v * 2] = (i / (GRID - 1)) * 2 - 1;
          uv[v * 2 + 1] = (j / (GRID - 1)) * 2 - 1;
          if (i < GRID - 1 && j < GRID - 1) {
            const a = v, b = v + 1, d = v + GRID, e = d + 1;
            index.push(a, d, b, b, d, e);
          }
        }
      }
    }
    const sg = new THREE.BufferGeometry();
    this.shadowPos = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.shadowData = new THREE.BufferAttribute(data, 2).setUsage(THREE.DynamicDrawUsage);
    sg.setAttribute("position", this.shadowPos);
    sg.setAttribute("aUv", new THREE.BufferAttribute(uv, 2));
    sg.setAttribute("aData", this.shadowData);
    sg.setIndex(index);
    sg.setDrawRange(0, 0);
    this.shadowUniforms = {
      uDaylight: { value: 1 },
      uCurvatureK: curvatureUniforms.uCurvatureK,
      uCurvatureCamXZ: curvatureUniforms.uCurvatureCamXZ,
    };
    const shadowMat = new THREE.ShaderMaterial({
      uniforms: this.shadowUniforms,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      vertexShader: /* glsl */ `
        attribute vec2 aUv; attribute vec2 aData;
        uniform float uCurvatureK; uniform vec2 uCurvatureCamXZ;
        varying vec2 vUv; varying vec2 vData; varying float vDist;
        #include <logdepthbuf_pars_vertex>
        void main() {
          vUv = aUv; vData = aData;
          vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
          vec2 curvD = p.xz - uCurvatureCamXZ;
          p.y -= uCurvatureK * dot(curvD, curvD) / 12742000.0;
          vDist = length(p - cameraPosition);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform float uDaylight;
        varying vec2 vUv; varying vec2 vData; varying float vDist;
        #include <logdepthbuf_pars_fragment>
        ${NOISE_GLSL}
        void main() {
          #include <logdepthbuf_fragment>
          float seed = vData.y;
          float n = fbm3(vUv * 2.3 + seed * 13.7);
          float r = length(vUv) + (n - 0.5) * 0.62; // borda erodida
          float a = vData.x * smoothstep(1.02, 0.32, r);
          a *= 0.75 + 0.45 * n;
          a *= exp(-vDist / 30000.0) * uDaylight;
          if (a < 0.004) discard;
          // sombra de nuvem é azul-acinzentada, não preto puro
          gl_FragColor = vec4(vec3(0.03, 0.045, 0.075), clamp(a, 0.0, 0.82));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.shadowMesh = new THREE.Mesh(sg, shadowMat);
    this.shadowMesh.frustumCulled = false;
    this.shadowMesh.renderOrder = 2; // sobre terreno/oceano/pistas (1)
    this.group.add(this.shadowMesh);

    // ------------------------------------------------ cortina de chuva
    const cg = new THREE.InstancedBufferGeometry();
    cg.setAttribute("position", new THREE.Float32BufferAttribute(
      [-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    cg.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    cg.setIndex([0, 1, 2, 0, 2, 3]);
    const maxInst = MAX_CURTAIN * 2; // 2 quads cruzados por célula
    this.cCenter = new THREE.InstancedBufferAttribute(new Float32Array(maxInst * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.cSize = new THREE.InstancedBufferAttribute(new Float32Array(maxInst * 2), 2).setUsage(THREE.DynamicDrawUsage);
    this.cData = new THREE.InstancedBufferAttribute(new Float32Array(maxInst * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.cShear = new THREE.InstancedBufferAttribute(new Float32Array(maxInst * 3), 3).setUsage(THREE.DynamicDrawUsage);
    cg.setAttribute("iCenter", this.cCenter); // x, yDoPé, z
    cg.setAttribute("iSize", this.cSize); // largura, altura
    cg.setAttribute("iData", this.cData); // alpha, seed, tipo(0 chuva 1 neve 2 granizo 3 congelante), virga01
    cg.setAttribute("iShear", this.cShear); // cisalhamento x, z, orientação do quad
    cg.instanceCount = 0;
    this.curtainUniforms = {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uDaylight: { value: 1 },
      uCurvatureK: curvatureUniforms.uCurvatureK,
      uCurvatureCamXZ: curvatureUniforms.uCurvatureCamXZ,
    };
    const curtainMat = new THREE.ShaderMaterial({
      uniforms: this.curtainUniforms,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute vec3 iCenter; attribute vec2 iSize;
        attribute vec4 iData; attribute vec3 iShear;
        uniform float uCurvatureK; uniform vec2 uCurvatureCamXZ;
        varying vec2 vUv; varying vec4 vData;
        varying vec3 vWorld; varying vec3 vCenter;
        #include <logdepthbuf_pars_vertex>
        void main() {
          vUv = uv; vData = iData; vCenter = iCenter;
          vec2 dir = vec2(cos(iShear.z), sin(iShear.z));
          vec2 xz = iCenter.xz + dir * (position.x * iSize.x)
                  + iShear.xy * position.y; // topo na base, pé arrastado
          vec3 p = (modelMatrix * vec4(xz.x, iCenter.y + position.y * iSize.y, xz.y, 1.0)).xyz;
          vec2 curvD = p.xz - uCurvatureCamXZ;
          p.y -= uCurvatureK * dot(curvD, curvD) / 12742000.0;
          vWorld = p;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform vec3 uSunDir; uniform float uDaylight;
        varying vec2 vUv; varying vec4 vData;
        varying vec3 vWorld; varying vec3 vCenter;
        #include <logdepthbuf_pars_fragment>
        ${NOISE_GLSL}
        void main() {
          #include <logdepthbuf_fragment>
          float seed = vData.y;
          float kind = vData.z;
          float virga = vData.w;
          // bordas erodidas pelo ruído da semente da célula
          float edgeN = fbm3(vec2(vUv.x * 3.1 + seed * 7.3, vUv.y * 1.7 + seed * 3.1));
          float side = smoothstep(0.52, 0.16, abs(vUv.x - 0.5) + (edgeN - 0.5) * 0.34);
          float top = smoothstep(1.0, 0.8, vUv.y);
          // virga: o pé dissolve no ar; chuva que chega mantém o pé
          float bottom = mix(smoothstep(0.0, 0.1, vUv.y), smoothstep(0.0, 0.55, vUv.y), virga);
          // estrias descendentes: neve lenta e fofa, granizo rápido
          float speed = kind < 0.5 ? 0.55 : kind < 1.5 ? 0.07 : kind < 2.5 ? 0.95 : 0.5;
          float streakN = fbm3(vec2(vUv.x * 16.0 + seed * 29.0,
                                    vUv.y * 2.4 + uTime * speed + seed * 11.0));
          float streak = 0.5 + 0.75 * pow(streakN, 1.6);
          float dist = length(vWorld - cameraPosition);
          float nearFade = smoothstep(70.0, 480.0, dist); // dentro: partículas mandam
          float farFade = exp(-dist / 34000.0);
          float a = vData.x * side * top * bottom * streak * nearFade * farFade;
          if (a < 0.004) discard;
          // luz: contra o Sol a cortina escurece (silhueta); Sol atrás
          // do observador prateia a chuva — é aí que o arco aparece
          vec3 viewDir = normalize(vWorld - cameraPosition);
          float towardSun = max(dot(viewDir, uSunDir), 0.0);
          float silver = pow(max(dot(-viewDir, uSunDir), 0.0), 2.0);
          vec2 sunXZ = normalize(uSunDir.xz + vec2(0.001));
          vec2 relXZ = vWorld.xz - vCenter.xz;
          float sunSide = clamp(dot(relXZ / max(300.0, length(relXZ)), sunXZ), -1.0, 1.0);
          vec3 dark = vec3(0.16, 0.19, 0.24);
          vec3 lit = kind > 0.5 && kind < 1.5 ? vec3(0.92, 0.95, 1.0)
                   : kind > 1.5 && kind < 2.5 ? vec3(0.8, 0.9, 0.98)
                   : vec3(0.72, 0.79, 0.88);
          vec3 col = mix(lit, dark, pow(towardSun, 1.6) * 0.85);
          col += vec3(0.9, 0.93, 1.0) * silver * 0.35; // prata
          col *= 0.82 + 0.3 * max(sunSide, 0.0) * uDaylight; // lado do Sol
          col *= 0.25 + 0.75 * uDaylight;
          a *= 0.55 + 0.45 * pow(towardSun, 1.5); // silhueta mais densa
          gl_FragColor = vec4(col, clamp(a, 0.0, 0.62));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.curtainMesh = new THREE.Mesh(cg, curtainMat);
    this.curtainMesh.frustumCulled = false;
    this.curtainMesh.renderOrder = 6; // antes do deck (7) e dos puffs (8)
    this.group.add(this.curtainMesh);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.group.visible = on;
    if (!on) { this.shadowCount = 0; this.curtainCount = 0; }
  }

  /**
   * Atualiza sombra (2 Hz, drapada) e cortinas (por quadro, barato)
   * a partir do MESMO campo de células da cena.
   */
  update(
    dt: number, timeSec: number,
    cells: readonly WxCell[], wx: WxPrecipInput,
    sunDir: THREE.Vector3, daylight: number, camPos: THREE.Vector3,
  ) {
    if (!this.enabled) return;
    this.shadowUniforms.uDaylight.value = daylight;
    this.curtainUniforms.uTime.value = timeSec;
    (this.curtainUniforms.uSunDir.value as THREE.Vector3).copy(sunDir);
    this.curtainUniforms.uDaylight.value = daylight;

    // ---- cortinas (toda célula que precipita, perto o bastante)
    const center = this.cCenter.array as Float32Array;
    const size = this.cSize.array as Float32Array;
    const data = this.cData.array as Float32Array;
    const shear = this.cShear.array as Float32Array;
    let inst = 0;
    let curtains = 0;
    // ordena por distância² pré-calculada (hypot dentro do comparador
    // era O(n·log n) raízes por quadro)
    const sorted = cells
      .map((c) => ({ c, d2: (c.x - camPos.x) ** 2 + (c.z - camPos.z) ** 2 }))
      .sort((a, b) => a.d2 - b.d2)
      .map((e) => e.c);
    for (const c of sorted) {
      if (curtains >= MAX_CURTAIN) break;
      if (Math.hypot(c.x - camPos.x, c.z - camPos.z) > 34000) continue;
      const curtain = precipCurtainOf(c, wx);
      if (!curtain) continue;
      const footX = c.x + curtain.shearX;
      const footZ = c.z + curtain.shearZ;
      const groundY = groundHeight(footX, footZ);
      const bottomY = Math.max(groundY, curtain.bottomM);
      const height = curtain.baseM - bottomY;
      if (height < 70) continue;
      const kindCode = curtain.kind === "snow" ? 1 : curtain.kind === "hail" ? 2 : curtain.kind === "freezing" ? 3 : 0;
      const width = Math.max(c.rx, c.rz) * 1.72;
      const orient = (c.seed * 2.399) % Math.PI;
      for (let q = 0; q < 2; q++) {
        const i = inst++;
        // centro do quad no pé; o cisalhamento leva o topo de volta
        center[i * 3] = footX;
        center[i * 3 + 1] = bottomY;
        center[i * 3 + 2] = footZ;
        size[i * 2] = width * (q === 0 ? 1 : 0.86);
        size[i * 2 + 1] = height;
        data[i * 4] = curtain.alpha * 0.62;
        data[i * 4 + 1] = c.seed + q * 17.31;
        data[i * 4 + 2] = kindCode;
        data[i * 4 + 3] = curtain.reachesGround ? 0 : 1;
        shear[i * 3] = -curtain.shearX;
        shear[i * 3 + 1] = -curtain.shearZ;
        shear[i * 3 + 2] = orient + q * (Math.PI / 2);
      }
      curtains++;
    }
    this.curtainCount = curtains;
    (this.curtainMesh.geometry as THREE.InstancedBufferGeometry).instanceCount = inst;
    this.cCenter.needsUpdate = true;
    this.cSize.needsUpdate = true;
    this.cData.needsUpdate = true;
    this.cShear.needsUpdate = true;

    // ---- sombras (2 Hz: derivam devagar; draping custa groundHeight)
    this.shadowT -= dt;
    if (this.shadowT > 0) return;
    this.shadowT = 0.5;
    const pos = this.shadowPos.array as Float32Array;
    const sdata = this.shadowData.array as Float32Array;
    let n = 0;
    for (const c of sorted) {
      if (n >= MAX_SHADOW) break;
      const curtain = precipCurtainOf(c, wx);
      const sh = cloudShadowOf(c, sunDir, curtain?.groundRateMmH ?? 0);
      if (!sh) continue;
      if (Math.hypot(sh.x - camPos.x, sh.z - camPos.z) > 30000) continue;
      const cos = Math.cos(sh.angleRad), sin = Math.sin(sh.angleRad);
      const vertsPer = GRID * GRID;
      for (let j = 0; j < GRID; j++) {
        for (let i = 0; i < GRID; i++) {
          const u = (i / (GRID - 1)) * 2 - 1;
          const v = (j / (GRID - 1)) * 2 - 1;
          // eixo maior (rx) ao longo da direção da sombra
          const lx = u * sh.rx, lz = v * sh.rz;
          const x = sh.x + lx * cos - lz * sin;
          const z = sh.z + lx * sin + lz * cos;
          const idx = n * vertsPer + j * GRID + i;
          pos[idx * 3] = x;
          pos[idx * 3 + 1] = groundHeight(x, z) + 0.8;
          pos[idx * 3 + 2] = z;
          sdata[idx * 2] = sh.alpha;
          sdata[idx * 2 + 1] = c.seed;
        }
      }
      n++;
    }
    this.shadowCount = n;
    const seg = (GRID - 1) * (GRID - 1) * 6;
    this.shadowMesh.geometry.setDrawRange(0, n * seg);
    this.shadowPos.needsUpdate = true;
    this.shadowData.needsUpdate = true;
  }
}
