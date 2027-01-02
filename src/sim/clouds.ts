import * as THREE from "three";
import type { Quality } from "./terrain";
import type { Weather } from "./weather";
import {
  deriveCloudState, targetCellCount, puffsPerCell, maxPuffs, pickKind,
  recyclePoint, seededRng, CloudStateBlend, layerFogDensity, cloudCeilingM,
  type CloudKind, type CloudState,
} from "./cloudModel";
import { curvatureUniforms } from "./horizonRender";
import {
  cellPrecipRateMmH, precipKindOf, reflectivityDbz,
  type WxCell, type WxPrecipInput,
} from "./wxField";

export interface CloudPuff {
  ox: number; oy: number; oz: number;
  w: number; h: number; // tamanho do billboard elíptico (m)
  shade: number; // 0.4 base escura .. 1.12 topo iluminado
  alpha: number;
  tilt: number;
  variant: number; // 0..3 (tile do atlas)
  phase: number;
}

export interface CloudCell {
  id: number;
  x: number;
  y: number; // centro vertical
  z: number;
  rx: number;
  ry: number;
  rz: number;
  kind: CloudKind;
  intensity: number; // 0..1 (reflete precipitação / eco de radar WX)
  puffs: CloudPuff[];
  seed: number;
  fade: number; // 0..1 nascimento/morte suaves
  dying: boolean;
  baseJitter: number; // deslocamento da base vs. base meteorológica
  driftK: number; // variação individual da deriva
}

export interface CloudSample {
  density: number; // 0 = céu aberto, 1 = dentro de nuvem espessa
  isCB: boolean;
  turb: number; // 0..1 intensidade de turbulência na nuvem
}

export interface WeatherRadarCell {
  x: number;
  z: number;
  radius: number;
  intensity: number; // 0..1 normalizado da taxa (clássico + arco-íris)
  isCB: boolean;
  // etapa 9: a célula inteira p/ o radar orgânico amostrar o MESMO
  // campo que gera nuvem/cortina/sombra (wxField.ts)
  rx: number;
  rz: number;
  baseM: number;
  topM: number;
  kind: CloudKind;
  fade: number;
  seed: number;
  rateMmH: number; // taxa de precipitação do núcleo
  dbz: number; // refletividade do núcleo
}

const clamp = THREE.MathUtils.clamp;

// ---------------------------------------------------------------- textura
// Atlas 2x2 de variantes procedurais: densidade + sombreamento interno via
// fbm (value noise). RGB = sombreamento (topo claro, base azul-acinzentada
// escura, variação interna), A = densidade com bordas erodidas pelo ruído.
// É aproximação de volumetria (billboards fundidos), não raymarching — custo
// de 1 draw call e leitura de massa/top/base convincente de longe e de perto.
function hash2(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 974634211) | 0;
  h = Math.imul(h ^ (h >> 13), 1274126177);
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}
function vnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
function fbm(x: number, y: number, seed: number): number {
  let v = 0, amp = 0.55, f = 1;
  for (let o = 0; o < 4; o++) {
    v += amp * vnoise(x * f, y * f, seed + o * 131);
    f *= 2.03; amp *= 0.55;
  }
  return v; // ~0..1.1
}

function cloudAtlasTexture(quality: Quality): THREE.CanvasTexture {
  const tile = quality === "low" ? 256 : quality === "medium" ? 384 : 512;
  const size = tile * 2;
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const ctx = cv.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  const data = img.data;
  for (let v = 0; v < 4; v++) {
    const ox = (v % 2) * tile, oy = Math.floor(v / 2) * tile;
    const seed = 1000 + v * 7919;
    for (let py = 0; py < tile; py++) {
      const ny = py / tile; // 0 topo, 1 base
      for (let px = 0; px < tile; px++) {
        const nx = px / tile;
        // domínio elíptico: base mais chata (queda rápida embaixo), topo domado
        const dx = (nx - 0.5) * 2;
        const dy = ny < 0.58 ? (ny - 0.58) / 0.58 : (ny - 0.58) / 0.36;
        const r = Math.sqrt(dx * dx + dy * dy);
        const n = fbm(nx * 5.2 + v * 17.3, ny * 3.4 + v * 9.1, seed);
        const detail = fbm(nx * 13 + v * 31.7, ny * 9 + v * 5.3, seed + 555);
        // densidade: massa cheia no miolo, bordas erodidas pelo ruído
        let dens = clamp((1.05 - r) * 2.6 + (n - 0.52) * 1.0, 0, 1);
        dens = dens * dens * (3 - 2 * dens);
        dens *= 0.72 + 0.38 * detail;
        // sombreamento interno: gradiente vertical + relevo do ruído
        const grad = 1.14 - ny * 0.34; // topo ~1.14 branquinho, base ~0.80
        const relief = 0.88 + 0.34 * n + 0.14 * (detail - 0.5);
        const shade = clamp(grad * relief, 0.42, 1.22);
        const i = ((oy + py) * size + (ox + px)) * 4;
        data[i] = Math.round(255 * clamp(shade * 0.96, 0, 1)); // R levemente frio na base
        data[i + 1] = Math.round(255 * clamp(shade * 0.99, 0, 1));
        data[i + 2] = Math.round(255 * clamp(shade * 1.07, 0, 1)); // B azulado
        data[i + 3] = Math.round(255 * clamp(dens, 0, 1));
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false; // uv do quad já nasce com v=0 no topo
  tex.anisotropy = 4;
  return tex;
}

// ---------------------------------------------------------------- campo
interface RenderPuff {
  x: number; y: number; z: number; w: number; h: number;
  r: number; g: number; b: number; a: number;
  tilt: number; variant: number; d2: number;
}

/**
 * Campo dinâmico de nuvens volumétricas aproximadas:
 * - Massa de verdade: cada célula é dezenas de billboards elípticos grandes
 *   (centenas de m a km) fundidos, base chata/escura, topo domado/iluminado,
 *   sombreamento interno fbm, ordenação back-to-front, 1 draw call.
 * - Tipos por meteorologia: cumulus, stratus, cirrus e cumulonimbus (cb),
 *   cobertura controla quantidade/opacidade, base estimada (LCL/código).
 * - Deriva contínua pelo vento meteorológico no nível da nuvem; leituras
 *   novas (a cada ~10 min) só mudam o ALVO — vento/cobertura/base são
 *   interpolados (tau ~2 min), células nascem/morrem com fade nas bordas.
 *   Nenhuma nuvem existente teleporta.
 * - Reciclagem upwind ao sair do raio, com fade-in longe (névoa ajuda).
 */
export class CloudField {
  readonly mesh: THREE.Mesh;
  private cells: CloudCell[] = [];
  private radius = 18000;
  private nextId = 1;
  private wx: Weather;
  private quality: Quality;
  private blend: CloudStateBlend;
  private spawnAcc = 0;
  private lastPx = 0;
  private lastPz = 0;
  private hasLast = false;

  private geo: THREE.InstancedBufferGeometry;
  private aPos: THREE.InstancedBufferAttribute;
  private aSize: THREE.InstancedBufferAttribute;
  private aCol: THREE.InstancedBufferAttribute;
  private aMisc: THREE.InstancedBufferAttribute;
  private uniforms: Record<string, THREE.IUniform>;
  private deckMeshes: THREE.Mesh[] = [];
  private deckUniforms: Record<string, THREE.IUniform>;
  private deckDrift = { x: 0, z: 0 }; // deslocamento integrado do vento (sem teleporte)
  private items: RenderPuff[] = [];
  private sortScratch: RenderPuff[] = [];
  private fieldCellsCache: { at: number; value: WxCell[] } | null = null;
  private flashPos = new THREE.Vector3();
  private flashK = 0; // 0 = sem raio; >0 acende nuvens perto da descarga
  private itemCount = 0;

  constructor(quality: Quality, wx: Weather) {
    this.quality = quality;
    this.wx = wx;
    this.blend = new CloudStateBlend(deriveCloudState(wx));
    const max = maxPuffs(quality);
    for (let i = 0; i < max; i++) {
      this.items.push({ x: 0, y: 0, z: 0, w: 0, h: 0, r: 1, g: 1, b: 1, a: 0, tilt: 0, variant: 0, d2: 0 });
    }
    const g = new THREE.InstancedBufferGeometry();
    // v=0 no topo (flipY=false): topo do quad amostra o topo da textura
    g.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aMisc = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("iPos", this.aPos);
    g.setAttribute("iSize", this.aSize);
    g.setAttribute("iCol", this.aCol);
    g.setAttribute("iMisc", this.aMisc);
    g.instanceCount = 0;
    this.geo = g;

    const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
    uniforms.map = { value: cloudAtlasTexture(quality) };
    uniforms.tint = { value: new THREE.Color(1, 1, 1) };
    uniforms.opacity = { value: 0.85 };
    uniforms.uSunDir = { value: new THREE.Vector3(0, 1, 0) };
    uniforms.uSunGlow = { value: 0 };
    uniforms.uCurvatureK = curvatureUniforms.uCurvatureK; // etapa 8
    uniforms.uCurvatureCamXZ = curvatureUniforms.uCurvatureCamXZ;
    this.uniforms = uniforms;
    const mat = new THREE.ShaderMaterial({
      uniforms,
      fog: true,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      vertexShader: /* glsl */ `
        attribute vec3 iPos; attribute vec2 iSize; attribute vec4 iCol; attribute vec2 iMisc;
        uniform vec3 uSunDir; uniform float uSunGlow;
        uniform float uCurvatureK; uniform vec2 uCurvatureCamXZ;
        varying vec2 vUv; varying vec4 vCol; varying float vFogDepth; varying float vGlow;
        #include <logdepthbuf_pars_vertex>
        void main() {
          float variant = iMisc.y;
          vec2 tile = vec2(mod(variant, 2.0), floor(variant / 2.0));
          vUv = (tile + mix(vec2(0.02), vec2(0.98), uv)) / 2.0;
          vCol = iCol;
          // curvatura visual (etapa 8): a nuvem distante desce junto
          // com o terreno (queda d²/2R pelo XZ), senão flutua no horizonte
          vec3 puffPos = (modelMatrix * vec4(iPos, 1.0)).xyz;
          vec2 curvD = puffPos.xz - uCurvatureCamXZ;
          puffPos.y -= uCurvatureK * dot(curvD, curvD) / 12742000.0;
          vec4 mvPosition = viewMatrix * vec4(puffPos, 1.0);
          float c = cos(iMisc.x), s = sin(iMisc.x);
          vec2 p = vec2(c * position.x - s * position.y, s * position.x + c * position.y);
          mvPosition.xy += p * iSize;
          vFogDepth = -mvPosition.z;
          vec3 toPuff = normalize(puffPos - cameraPosition);
          vGlow = pow(max(dot(toPuff, uSunDir), 0.0), 5.0) * uSunGlow;
          gl_Position = projectionMatrix * mvPosition;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D map; uniform vec3 tint; uniform float opacity;
        uniform vec3 fogColor; uniform float fogDensity;
        varying vec2 vUv; varying vec4 vCol; varying float vFogDepth; varying float vGlow;
        #include <logdepthbuf_pars_fragment>
        void main() {
          #include <logdepthbuf_fragment>
          vec4 t = texture2D(map, vUv);
          float a = vCol.a * t.a * opacity;
          if (a < 0.004) discard;
          vec3 col = vCol.rgb * t.rgb * tint;
          col += vec3(1.0, 0.82, 0.62) * vGlow * 0.55; // borda prateada rumo ao sol
          // névoa atenuada (0.55x): nuvem distante embacia sem sumir na névoa
          float fogK = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth * 0.38);
          col = mix(col, fogColor, clamp(fogK, 0.0, 1.0));
          gl_FragColor = vec4(col, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;

    // ---- camada stratus dinâmica (item 12): 2 planos fbm na altitude
    // base..topo, atravessáveis, topo = mar de nuvens, base escura.
    // Ruído ancorado no mundo + deriva integrada do vento: padrão se move
    // com o vento sem teleporte e sem textura fixa de céu. Transparente
    // (depthWrite off, renderOrder 7): degradê do céu/estrelas atrás só
    // somem onde a cobertura manda; encoberto fecha o céu de verdade.
    const deckUniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
    deckUniforms.tint = { value: new THREE.Color(1, 1, 1) };
    deckUniforms.opacity = { value: 0.85 };
    deckUniforms.uCoverage = { value: 0 };
    deckUniforms.uAlpha = { value: 0 };
    deckUniforms.uDrift = { value: new THREE.Vector2(0, 0) };
    deckUniforms.uSunDir = { value: new THREE.Vector3(0, 1, 0) };
    deckUniforms.uSunGlow = { value: 0 };
    deckUniforms.uFlash = { value: 0 };
    deckUniforms.uCurvatureK = curvatureUniforms.uCurvatureK; // etapa 8
    deckUniforms.uCurvatureCamXZ = curvatureUniforms.uCurvatureCamXZ;
    this.deckUniforms = deckUniforms;
    const deckMat = new THREE.ShaderMaterial({
      uniforms: deckUniforms,
      fog: true,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      defines: { OCTAVES: quality === "low" ? 3 : quality === "medium" ? 4 : 5 },
      vertexShader: /* glsl */ `
        uniform float uCurvatureK; uniform vec2 uCurvatureCamXZ;
        varying vec3 vWorld;
        #include <logdepthbuf_pars_vertex>
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          // curvatura visual (etapa 8): o mar de nuvens curva junto
          vec2 curvD = wp.xz - uCurvatureCamXZ;
          wp.y -= uCurvatureK * dot(curvD, curvD) / 12742000.0;
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 tint; uniform float opacity;
        uniform float uCoverage; uniform float uAlpha; uniform vec2 uDrift;
        uniform vec3 uSunDir; uniform float uSunGlow; uniform float uFlash;
        uniform vec3 fogColor; uniform float fogDensity;
        varying vec3 vWorld;
        #include <logdepthbuf_pars_fragment>
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vnoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
                     mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
        }
        float fbm(vec2 p) {
          float v = 0.0, a = 0.55;
          for (int o = 0; o < OCTAVES; o++) { v += a * vnoise(p); p *= 2.03; a *= 0.55; }
          return v;
        }
        void main() {
          #include <logdepthbuf_fragment>
          vec2 xz = vWorld.xz - uDrift;
          float n = fbm(xz / 6500.0);
          float detail = fbm(xz / 1700.0 + 31.7);
          // limiar de cobertura (espelho de deckAlphaAt): >=0.97 fecha tudo
          float a;
          if (uCoverage >= 0.97) a = 1.0; // overcast: fecha o céu, sem azul
          else {
            a = smoothstep(1.0 - uCoverage - 0.18, 1.0 - uCoverage + 0.18, n);
            a *= 0.82 + 0.3 * detail;
          }
          // some na borda do plano e ao atravessar o plano (sem corte duro);
          // a imersão dentro da camada é a névoa interna (sample/world)
          float distXZ = length(vWorld.xz - cameraPosition.xz);
          a *= 1.0 - smoothstep(24000.0, 34000.0, distXZ);
          a *= smoothstep(25.0, 150.0, abs(cameraPosition.y - vWorld.y));
          a *= uCoverage >= 0.97 ? 1.0 : uAlpha * opacity;
          if (a < 0.004) discard;
          float top = gl_FrontFacing ? 1.0 : 0.0; // de cima branquinho, de baixo cinza claro
          // relevo de algodão amontoado visto de cima: montinhos de ruído em
          // duas escalas + encosta voltada ao sol clareando (não tapete reto)
          float mound = fbm(xz / 950.0 + 7.3);
          float moundFine = fbm(xz / 300.0 + 3.1);
          vec2 sunXZ = normalize(uSunDir.xz + vec2(0.001));
          float moundSun = fbm((xz + sunXZ * 700.0) / 950.0 + 7.3);
          float relief = 0.82 + 0.42 * mound + 0.16 * moundFine + 0.35 * (moundSun - mound);
          float shade = mix(0.8 * (0.9 + 0.2 * detail), 1.14 * relief, top) * (0.92 + 0.16 * n);
          vec3 col = vec3(shade * 0.97, shade, shade * 1.05) * tint;
          vec3 toFrag = normalize(vWorld - cameraPosition);
          col += vec3(1.0, 0.82, 0.62) * pow(max(dot(toFrag, uSunDir), 0.0), 5.0) * uSunGlow * 0.5;
          col += vec3(0.72, 0.8, 1.15) * uFlash; // luz interna do raio (branco-azulada)
          float fogDepth = length(vWorld - cameraPosition);
          float fogK = 1.0 - exp(-fogDensity * fogDensity * fogDepth * fogDepth * 0.38);
          col = mix(col, fogColor, clamp(fogK, 0.0, 1.0));
          gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const deckGeo = new THREE.PlaneGeometry(70000, 70000, 48, 48); // segmentado p/ curvatura (etapa 8)
    deckGeo.rotateX(-Math.PI / 2); // normal +y: frente = vista de cima
    for (let i = 0; i < 2; i++) {
      const m = new THREE.Mesh(deckGeo, deckMat);
      m.frustumCulled = false;
      m.renderOrder = 7;
      m.visible = false;
      this.deckMeshes.push(m);
      this.mesh.add(m);
    }
    this.rebuild(0, 0, wx);
  }

  /** Reconstrói o campo inicial ao redor de (cx, cz) — só na largada/teleporte. */
  rebuild(cx: number, cz: number, wx: Weather) {
    this.wx = wx;
    this.blend = new CloudStateBlend(deriveCloudState(wx));
    const st = this.blend.current;
    const n = targetCellCount(this.quality, st.cover);
    this.cells = [];
    const rng = seededRng((Math.random() * 1e9) | 0);
    for (let i = 0; i < n; i++) {
      const ang = rng() * Math.PI * 2;
      const dist = 900 + Math.sqrt(rng()) * (this.radius - 900);
      const cell = this.makeCell(cx + Math.cos(ang) * dist, cz + Math.sin(ang) * dist, st, rng);
      cell.fade = 1;
      this.cells.push(cell);
    }
    this.lastPx = cx; this.lastPz = cz; this.hasLast = true;
    this.syncParticles(0, cx, 0, cz);
  }

  /** Leitura nova: só muda o alvo. Nada é reconstruído nem teleportado. */
  setWeather(wx: Weather) {
    this.wx = wx;
    this.blend.setTarget(deriveCloudState(wx));
  }

  /** Flash de raio: origem da descarga + intensidade (envelope do motor).
      As nuvens acendem em sequência conforme a origem se dispersa. */
  setLightning(pos: THREE.Vector3 | null, strength: number) {
    if (pos) this.flashPos.copy(pos);
    this.flashK = Math.max(0, Math.min(1.4, strength));
    this.deckUniforms.uFlash.value = this.flashK * 0.55;
  }

  /** Teto das nuvens (m AGL): acima dele o céu abre (ver cloudCeilingM). */
  ceilingM(): number {
    return cloudCeilingM(this.blend.current, this.wx.cloudTopM);
  }

  /** Base das nuvens baixas/médias (m AGL) — glória/ótica (etapa 8). */
  baseM(): number {
    return this.blend.current.baseM;
  }

  /** Brilho do sol nas nuvens (volta ao furar o teto da camada). */
  setSunGlow(k: number) {
    this.uniforms.uSunGlow.value = clamp(k, 0, 1);
    this.deckUniforms.uSunGlow.value = clamp(k, 0, 1);
  }

  /** Posições das células CB (p/ o raio nascer dentro da tempestade). */
  stormCells(): { x: number; y: number; z: number }[] {
    return this.cells.filter((c) => c.kind === "cb" && c.fade > 0.3).map((c) => ({ x: c.x, y: c.y, z: c.z }));
  }

  setAppearance(tint: THREE.Color, opacity: number, sunDir?: THREE.Vector3, sunGlow = 0) {
    (this.uniforms.tint.value as THREE.Color).copy(tint);
    this.uniforms.opacity.value = opacity;
    if (sunDir) (this.uniforms.uSunDir.value as THREE.Vector3).copy(sunDir);
    this.uniforms.uSunGlow.value = clamp(sunGlow, 0, 1);
    // deck acompanha dia/noite/crepúsculo pelo mesmo tint (noite escurece e
    // a opacidade da cobertura esconde as estrelas atrás)
    (this.deckUniforms.tint.value as THREE.Color).copy(tint);
    this.deckUniforms.opacity.value = Math.max(opacity, 0.9);
    if (sunDir) (this.deckUniforms.uSunDir.value as THREE.Vector3).copy(sunDir);
    this.deckUniforms.uSunGlow.value = clamp(sunGlow, 0, 1);
  }

  private makeCell(x: number, z: number, st: CloudState, rng: () => number): CloudCell {
    const kind = pickKind(st.weights, rng());
    const R = (a: number, b: number) => a + rng() * (b - a);
    const gauss = () => (rng() + rng() + rng()) / 1.5 - 1; // -1..1 concentrado
    const count = puffsPerCell(this.quality, kind);
    const puffs: CloudPuff[] = [];
    let rx = 1000, ry = 450, rz = 1000, y = st.baseM + 450, intensity = 0.08;
    const baseJitter = R(-160, 260);

    if (kind === "cb") {
      const base = Math.max(350, st.baseM + baseJitter);
      const top = base + R(3200, 5200);
      y = (base + top) / 2; ry = (top - base) / 2;
      rx = R(950, 1650); rz = R(950, 1650);
      intensity = clamp(0.55 + this.wx.precip / 10 + (this.wx.thunder ? 0.35 : 0.15), 0.5, 1);
      for (let i = 0; i < count; i++) {
        const hFrac = Math.pow(rng(), 0.8); // 0 base .. 1 topo
        const anvil = hFrac > 0.8;
        const spread = anvil ? 1.5 : 0.42 + 0.5 * Math.sin(hFrac * Math.PI);
        const w = R(850, 1500) * (anvil ? 1.5 : 0.8 + 0.45 * Math.sin(hFrac * Math.PI));
        puffs.push({
          ox: gauss() * rx * spread, oy: (hFrac - 0.5) * ry * 1.75, oz: gauss() * rz * spread,
          w, h: w * (anvil ? R(0.3, 0.42) : R(0.55, 0.8)),
          shade: hFrac < 0.25 ? R(0.38, 0.52) : hFrac < 0.6 ? R(0.6, 0.82) : R(0.92, 1.08),
          alpha: R(0.55, 0.78), tilt: R(-0.05, 0.05), variant: (rng() * 4) | 0, phase: rng() * 6.28,
        });
      }
    } else if (kind === "stratus") {
      const base = Math.max(140, st.baseM + baseJitter * 0.6);
      ry = R(150, 280); y = base + ry;
      rx = R(1900, 3300); rz = R(1600, 2800);
      intensity = clamp(0.2 + this.wx.precip / 6 + st.cover * 0.25, 0.18, 0.72);
      for (let i = 0; i < count; i++) {
        const w = R(1700, 3200);
        puffs.push({
          ox: gauss() * rx * 0.95, oy: gauss() * ry * 0.85, oz: gauss() * rz * 0.95,
          w, h: w * R(0.16, 0.26),
          shade: R(0.86, 1.02), alpha: R(0.4, 0.58),
          tilt: R(-0.03, 0.03), variant: (rng() * 4) | 0, phase: rng() * 6.28,
        });
      }
    } else if (kind === "cirrus") {
      y = R(6200, 8800); ry = R(130, 240);
      rx = R(2400, 4400); rz = R(1400, 2400);
      intensity = 0.03;
      for (let i = 0; i < count; i++) {
        const w = R(2000, 3800);
        puffs.push({
          ox: gauss() * rx, oy: gauss() * ry, oz: gauss() * rz * 0.7,
          w, h: w * R(0.07, 0.13),
          shade: R(1.0, 1.12), alpha: R(0.16, 0.3),
          tilt: R(-0.07, 0.07), variant: (rng() * 4) | 0, phase: rng() * 6.28,
        });
      }
    } else {
      // cumulus: base chata na altura meteorológica, domo/torres acima
      const base = Math.max(300, st.baseM + baseJitter);
      ry = R(340, 680); y = base + ry;
      rx = R(800, 1550); rz = R(750, 1400);
      intensity = clamp(st.cover * 0.25 + this.wx.precip * 0.12, 0.05, 0.45);
      for (let i = 0; i < count; i++) {
        const layer = rng();
        let oy: number, w: number, shade: number, spread: number;
        if (layer < 0.38) { // fileira da base: larga, chata, escura
          oy = -ry * R(0.45, 0.8); w = R(950, 1600); shade = R(0.74, 0.88); spread = 0.95;
        } else if (layer < 0.78) { // massa do meio
          oy = gauss() * ry * 0.55; w = R(800, 1350); shade = R(0.94, 1.08); spread = 0.8;
        } else { // torres do topo: menores, claras
          oy = ry * R(0.45, 0.95); w = R(550, 950); shade = R(1.06, 1.2); spread = 0.5;
        }
        puffs.push({
          ox: gauss() * rx * spread, oy, oz: gauss() * rz * spread,
          w, h: w * R(0.48, 0.68), shade, alpha: R(0.5, 0.72),
          tilt: R(-0.06, 0.06), variant: (rng() * 4) | 0, phase: rng() * 6.28,
        });
      }
    }
    return {
      id: this.nextId++, x, y, z, rx, ry, rz, kind, intensity, puffs,
      seed: rng() * 100, fade: 0, dying: false, baseJitter, driftK: R(0.9, 1.1),
    };
  }

  /** Altura-alvo do centro da célula conforme a base corrente (cirrus ignora). */
  private targetY(c: CloudCell, st: CloudState): number {
    if (c.kind === "cirrus") return c.y;
    if (c.kind === "cb") return Math.max(350, st.baseM + c.baseJitter) + c.ry;
    return Math.max(c.kind === "stratus" ? 140 : 300, st.baseM + c.baseJitter) + c.ry;
  }

  /**
   * Atualiza deriva (vento interpolado), população (fade in/out nas bordas),
   * reciclagem upwind e partículas ordenadas back-to-front.
   * `wind` (vento da simulação no avião) só modula rajada ±12%; a deriva em si
   * é o vento meteorológico no nível da nuvem, interpolado entre leituras.
   */
  update(dt: number, nowSec: number, px: number, pz: number, wind: THREE.Vector3, cam?: THREE.Vector3) {
    dt = clamp(dt, 0, 0.25);
    // teleporte do jogador (respawn/troca de aeroporto): campo novo ao redor
    if (this.hasLast && Math.hypot(px - this.lastPx, pz - this.lastPz) > 8000) {
      this.rebuild(px, pz, this.wx);
      return;
    }
    this.lastPx = px; this.lastPz = pz; this.hasLast = true;

    const st = this.blend.step(dt, 120);
    const gustK = clamp(1 + (Math.hypot(wind.x, wind.z) - Math.hypot(st.wind.x, st.wind.z)) * 0.012, 0.88, 1.12);
    const rng = Math.random;

    // população persegue o alvo devagar: nasce na borda upwind, morre longe
    const target = targetCellCount(this.quality, st.cover);
    let alive = 0;
    for (const c of this.cells) if (!c.dying) alive++;
    if (alive < target) {
      this.spawnAcc += dt * 0.5; // ~1 célula a cada 2 s
      while (this.spawnAcc >= 1 && alive < target) {
        this.spawnAcc -= 1;
        alive++;
        const p = recyclePoint(px, pz, this.radius, st.wind, (rng() - 0.5) * 2.4, 0.86 + rng() * 0.12);
        this.cells.push(this.makeCell(p.x, p.z, st, rng));
      }
    } else if (alive > target) {
      const excess = alive - target;
      const sorted = this.cells.filter((c) => !c.dying)
        .sort((a, b) => Math.hypot(b.x - px, b.z - pz) - Math.hypot(a.x - px, a.z - pz));
      for (let i = 0; i < Math.min(excess, sorted.length); i++) sorted[i].dying = true;
    }

    const rMax = this.radius * 1.06;
    for (let i = this.cells.length - 1; i >= 0; i--) {
      const c = this.cells[i];
      const kindK = c.kind === "cirrus" ? 1.7 : c.kind === "cb" ? 1.1 : 1;
      c.x += st.wind.x * kindK * c.driftK * gustK * dt;
      c.z += st.wind.z * kindK * c.driftK * gustK * dt;
      // base acompanha a meteorologia devagar (sem salto) + respiração mínima
      const ty = this.targetY(c, st);
      c.y += (ty - c.y) * (1 - Math.exp(-dt / 180)) + Math.sin(nowSec * 0.05 + c.seed) * 1.2 * dt;
      c.fade = clamp(c.fade + (c.dying ? -dt / 26 : dt / 20), 0, 1);
      if (c.dying && c.fade <= 0) { this.cells.splice(i, 1); continue; }
      const d = Math.hypot(c.x - px, c.z - pz);
      if (d > rMax && !c.dying) {
        const p = recyclePoint(px, pz, this.radius, st.wind, (rng() - 0.5) * 2.2, 0.88 + rng() * 0.1);
        const fresh = this.makeCell(p.x, p.z, st, rng);
        fresh.fade = 0.15; // longe + névoa + fade-in: sem salto visível
        this.cells[i] = fresh;
      }
    }
    const camX = cam?.x ?? px, camY = cam?.y ?? 0, camZ = cam?.z ?? pz;
    // deck: segue a câmera em XZ (ruído ancorado no mundo), altura/cobertura
    // do estado interpolado, padrão deriva com o vento integrado
    this.deckDrift.x += st.wind.x * dt;
    this.deckDrift.z += st.wind.z * dt;
    const deck = st.deck;
    const showDeck = deck.alpha > 0.02;
    (this.deckUniforms.uDrift.value as THREE.Vector2).set(this.deckDrift.x, this.deckDrift.z);
    this.deckUniforms.uCoverage.value = deck.coverage;
    this.deckUniforms.uAlpha.value = deck.alpha;
    const thick = Math.max(1, deck.topM - deck.baseM);
    this.deckMeshes.forEach((m, i) => {
      m.visible = showDeck;
      m.position.set(camX, deck.baseM + thick * (i === 0 ? 0.22 : 0.82), camZ);
    });
    this.syncParticles(nowSec, camX, camY, camZ);
  }

  private syncParticles(nowSec: number, camX: number, camY: number, camZ: number) {
    const st = this.blend.current;
    const coverK = 0.55 + 0.45 * st.cover;
    let n = 0;
    const max = this.items.length;
    for (const c of this.cells) {
      if (c.fade <= 0.01) continue;
      const sway = Math.sin(nowSec * 0.02 + c.seed) * 14; // evolução lenta das bordas
      for (const p of c.puffs) {
        if (n >= max) break;
        const it = this.items[n++];
        it.x = c.x + p.ox + sway * Math.sin(p.phase);
        it.y = c.y + p.oy;
        it.z = c.z + p.oz + sway * 0.6 * Math.cos(p.phase);
        const pulse = 1 + 0.03 * Math.sin(nowSec * 0.05 + p.phase);
        it.w = p.w * pulse; it.h = p.h * pulse;
        // lado voltado ao sol clareia um pouco (volume), base segue escura
        const sun = this.uniforms.uSunDir.value as THREE.Vector3;
        const sunSide = clamp((p.ox * sun.x + p.oz * sun.z) / Math.max(1, c.rx), -1, 1) * 0.12;
        // autosombra: puff baixo (coberto pelos de cima) escurece; topo recebe
        // a luz cheia do sol/hemisfério (tint). CB escurece mais na base.
        const vFrac = clamp(p.oy / Math.max(1, c.ry) * 0.5 + 0.5, 0, 1);
        const selfShadow = c.kind === "cb" ? 0.72 + 0.34 * vFrac : 0.88 + 0.18 * vFrac;
        const shade = clamp((p.shade + sunSide) * selfShadow, 0.3, 1.28);
        it.r = shade * 0.97; it.g = shade; it.b = shade * 1.04;
        if (this.flashK > 0.003) {
          // luz interna do raio: forte perto da descarga, cai com a distância
          const fd = Math.hypot(it.x - this.flashPos.x, it.y - this.flashPos.y, it.z - this.flashPos.z);
          const fk = this.flashK * Math.exp(-fd / 2600) * (c.kind === "cb" ? 1.25 : 0.8);
          it.r += fk * 0.72; it.g += fk * 0.8; it.b += fk * 1.2;
        }
        // fade de proximidade: atravessar o puff não corta num plano duro
        const dx = it.x - camX, dy = it.y - camY, dz = it.z - camZ;
        it.d2 = dx * dx + dy * dy + dz * dz;
        const nearK = clamp(Math.sqrt(it.d2) / (p.w * 0.55), 0.12, 1);
        it.a = p.alpha * c.fade * coverK * nearK;
        it.tilt = p.tilt;
        it.variant = p.variant;
      }
    }
    this.itemCount = n;
    // back-to-front p/ transparência correta (só os ativos), em array
    // scratch reutilizado — slice() alocava até 1.900 refs por quadro
    const active = this.sortScratch;
    active.length = n;
    for (let i = 0; i < n; i++) active[i] = this.items[i];
    active.sort((a, b) => b.d2 - a.d2);
    const pos = this.aPos.array as Float32Array;
    const size = this.aSize.array as Float32Array;
    const col = this.aCol.array as Float32Array;
    const misc = this.aMisc.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const it = active[i];
      pos[i * 3] = it.x; pos[i * 3 + 1] = it.y; pos[i * 3 + 2] = it.z;
      size[i * 2] = it.w; size[i * 2 + 1] = it.h;
      col[i * 4] = it.r; col[i * 4 + 1] = it.g; col[i * 4 + 2] = it.b; col[i * 4 + 3] = it.a;
      misc[i * 2] = it.tilt; misc[i * 2 + 1] = it.variant;
    }
    this.geo.instanceCount = n;
    this.aPos.needsUpdate = true;
    this.aSize.needsUpdate = true;
    this.aCol.needsUpdate = true;
    this.aMisc.needsUpdate = true;
  }

  /** Verifica se o ponto `pos` está dentro de alguma nuvem e retorna densidade/turbulência */
  sample(pos: THREE.Vector3): CloudSample {
    let bestD = 0;
    let isCB = false;
    let turb = 0;
    for (const c of this.cells) {
      if (c.kind === "cirrus" || c.fade < 0.3) continue;
      const dx = (pos.x - c.x) / (c.rx * 0.9);
      const dy = (pos.y - c.y) / (c.ry * 0.95);
      const dz = (pos.z - c.z) / (c.rz * 0.9);
      const q2 = dx * dx + dy * dy + dz * dz;
      if (q2 >= 1.3) continue;
      const d = clamp(1 - Math.sqrt(q2) / 1.14, 0, 1);
      const dPow = Math.pow(d, 0.7) * (c.kind === "cb" ? 1 : c.kind === "stratus" ? 0.9 : 0.78) * c.fade;
      if (dPow > bestD) {
        bestD = dPow;
        if (c.kind === "cb") isCB = true;
        turb = Math.max(turb, dPow * (c.kind === "cb" ? 1 : c.kind === "stratus" ? 0.45 : 0.35));
      } else if (c.kind === "cb" && d > 0.1) {
        isCB = true;
        turb = Math.max(turb, d * c.fade);
      }
    }
    // dentro da camada stratus: névoa interna densa (world fecha a
    // visibilidade -> voo por instrumento), saindo por cima volta a zero
    const deckFog = layerFogDensity(pos.y, this.blend.current.deck);
    if (deckFog > 0) {
      bestD = Math.max(bestD, deckFog * 0.98);
      turb = Math.max(turb, deckFog * 0.22);
    }
    return { density: clamp(bestD, 0, 1), isCB, turb: clamp(turb, 0, 1) };
  }

  /** Entrada meteorológica do campo único (wxField) a partir do wx atual. */
  precipInput(windX = 0, windZ = 0): WxPrecipInput {
    const w = this.wx;
    return {
      precipMmH: w.precip, snowCmH: w.snow, hail01: w.hail ?? 0,
      thunder: w.thunder, code: w.code, humidity01: w.humidity / 100,
      tempC: w.tempC, windX, windZ,
    };
  }

  /** Todas as células do campo (inclusive cirrus, p/ sombra véu). */
  fieldCells(): WxCell[] {
    // cache de 200 ms: sombra/cortina pede por quadro e as células
    // derivam devagar — reconstruir array+objetos a 60×/s era lixo de GC
    const now = performance.now();
    if (this.fieldCellsCache && now - this.fieldCellsCache.at < 200) {
      return this.fieldCellsCache.value;
    }
    const value = this.cells
      .filter((c) => c.fade > 0.02)
      .map((c) => ({
        x: c.x, z: c.z, rx: c.rx, rz: c.rz,
        baseM: Math.max(40, c.y - c.ry), topM: c.y + c.ry,
        kind: c.kind, intensity: c.intensity, fade: c.fade, seed: c.seed,
      }));
    this.fieldCellsCache = { at: now, value };
    return value;
  }

  /** Camada stratus corrente (deck) p/ precipitação stratiforme ampla. */
  deckParams(): { coverage: number; alpha: number; baseM: number; topM: number } {
    const d = this.blend.current.deck;
    return { coverage: d.coverage, alpha: d.alpha, baseM: d.baseM, topM: d.topM };
  }

  /**
   * Células que PRECIPITAM (etapa 9): radar vê precipitação, não
   * nuvem — cumulus de tempo bom e cirrus ficam fora, e a intensidade
   * nasce da taxa real da célula (a mesma da cortina na cena). Serve
   * ao radar WX (orgânico e clássico) e à chuva direcional do arco.
   */
  weatherCells(): WeatherRadarCell[] {
    const wxIn = this.precipInput();
    const out: WeatherRadarCell[] = [];
    for (const c of this.fieldCells()) {
      const rate = cellPrecipRateMmH(c, wxIn);
      if (rate <= 0.04) continue;
      out.push({
        x: c.x,
        z: c.z,
        radius: Math.max(c.rx, c.rz) * 0.9,
        intensity: Math.min(1, rate / 26),
        isCB: c.kind === "cb",
        rx: c.rx, rz: c.rz, baseM: c.baseM, topM: c.topM,
        kind: c.kind, fade: c.fade, seed: c.seed,
        rateMmH: rate,
        dbz: reflectivityDbz(rate, precipKindOf(c, wxIn), wxIn.hail01),
      });
    }
    return out;
  }
}
