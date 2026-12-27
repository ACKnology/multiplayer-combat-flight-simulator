import * as THREE from "three";
import { loadImage, tileUrls } from "./geo";
import type { Terrain, Quality } from "./terrain";

/**
 * Luzes noturnas reais (NASA Black Marble / VIIRS, via GIBS).
 *
 * O Black Marble tem ~500 m por pixel (nível 8): borrado demais como mapa de
 * base, então ele entra de dois jeitos por cima das imagens de satélite:
 *  1. brilho emissivo nos tiles do terreno (o "tapete" laranja das cidades);
 *  2. pontos de luz procedurais espalhados onde o Black Marble indica cidade,
 *     com densidade proporcional ao brilho (postes, ruas, bairros).
 * Tudo some de dia e acende conforme o escuro.
 */

const BM_Z = 8;
const GRID = 3; // 3x3 tiles nível 8 (~430 km de lado)
const PT_RADIUS = 30000; // pontos procedurais até 30 km do jogador
const PT_REGEN_DIST = 8000;

// uniforms compartilhados por todos os materiais de tile
const shared = {
  nlMap: { value: null as THREE.Texture | null },
  nlBounds: { value: new THREE.Vector4(0, 0, 1, 0) }, // x0, z0, 1/tamanho
  nlIntensity: { value: 0 },
};

/** injeta o brilho das cidades no material de um tile do terreno */
export function patchNightMaterial(mat: THREE.MeshStandardMaterial) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.nlMap = shared.nlMap;
    sh.uniforms.nlBounds = shared.nlBounds;
    sh.uniforms.nlIntensity = shared.nlIntensity;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vNlXZ;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvNlXZ = (modelMatrix * vec4(transformed, 1.0)).xz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vNlXZ;\nuniform sampler2D nlMap;\nuniform vec4 nlBounds;\nuniform float nlIntensity;")
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        if (nlIntensity > 0.001) {
          vec2 nlUv = (vNlXZ - nlBounds.xy) * nlBounds.z;
          if (nlUv.x > 0.0 && nlUv.y > 0.0 && nlUv.x < 1.0 && nlUv.y < 1.0)
            totalEmissiveRadiance += texture2D(nlMap, vec2(nlUv.x, 1.0 - nlUv.y)).rgb * nlIntensity;
        }`
      );
  };
  mat.customProgramCacheKey = () => "night-lights-v1";
}

function glowSprite(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const g = c.getContext("2d")!;
  const gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  gr.addColorStop(0, "rgba(255,255,255,1)");
  gr.addColorStop(0.25, "rgba(255,255,255,0.75)");
  gr.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 32, 32);
  const t = new THREE.CanvasTexture(c);
  return t;
}

export class NightLights {
  private terrain: Terrain;
  private scene: THREE.Scene;
  private maxPts: number;
  private tileKey = "";
  private lum: Float32Array | null = null; // brilho 0..1, (GRID*256)^2
  private lumX0 = 0; private lumZ0 = 0; private lumSize = 1;
  private points: THREE.Points | null = null;
  private ptMat: THREE.ShaderMaterial;
  private ptCx = Infinity; private ptCz = Infinity;
  private ptElevVersion = -1;
  private ptAt = 0;
  private dark = 0;
  private loading = false;
  private disposed = false;

  constructor(scene: THREE.Scene, terrain: Terrain, quality: Quality) {
    this.scene = scene;
    this.terrain = terrain;
    // estado global de um voo anterior (outro lugar) não vale aqui
    shared.nlIntensity.value = 0;
    shared.nlMap.value = null;
    this.maxPts = quality === "low" ? 12000 : quality === "medium" ? 25000 : 40000;
    this.ptMat = new THREE.ShaderMaterial({
      uniforms: { map: { value: glowSprite() }, opacity: { value: 0 }, scale: { value: 600 } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 color; attribute float size;
        uniform float scale;
        varying vec3 vCol; varying float vFade;
        void main() {
          vCol = color;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float d = -mv.z;
          vFade = 1.0 - smoothstep(${(PT_RADIUS * 0.7).toFixed(1)}, ${PT_RADIUS.toFixed(1)}, d);
          gl_PointSize = clamp(size * scale / max(d, 1.0), 1.4, 9.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D map; uniform float opacity;
        varying vec3 vCol; varying float vFade;
        void main() {
          float a = texture2D(map, gl_PointCoord).a * opacity * vFade;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vCol * a, a);
        }`,
    });
  }

  /** 0 = dia, 1 = noite fechada */
  setDark(d: number) {
    this.dark = d;
    shared.nlIntensity.value = d * 1.35;
    this.ptMat.uniforms.opacity.value = d;
    if (this.points) this.points.visible = d > 0.03;
  }

  update(px: number, pz: number, now: number, pixelScale = 600) {
    if (this.disposed) return;
    this.ptMat.uniforms.scale.value = pixelScale;
    const [mx, my] = this.terrain.frame.toMerc(px, pz);
    const n = 2 ** BM_Z;
    const tx = Math.floor(mx * n), ty = Math.floor(my * n);
    const key = `${tx}/${ty}`;
    if (key !== this.tileKey && !this.loading) void this.loadLights(tx, ty, key);
    if (!this.lum || this.dark < 0.03) return;
    const moved = Math.hypot(px - this.ptCx, pz - this.ptCz) > PT_REGEN_DIST;
    const elevChanged = this.terrain.elev.version !== this.ptElevVersion && now - this.ptAt > 5000;
    if (moved || elevChanged) this.buildPoints(px, pz, now);
  }

  private async loadLights(tx: number, ty: number, key: string) {
    this.loading = true;
    try {
      const n = 2 ** BM_Z, half = Math.floor(GRID / 2), W = GRID * 256;
      const cv = document.createElement("canvas");
      cv.width = cv.height = W;
      const ctx = cv.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, W, W);
      await Promise.all(
        Array.from({ length: GRID * GRID }, (_, k) => {
          const i = (k % GRID) - half, j = Math.floor(k / GRID) - half;
          const x = (((tx + i) % n) + n) % n, y = ty + j;
          if (y < 0 || y >= n) return Promise.resolve();
          return loadImage(tileUrls("blackmarble", BM_Z, x, y))
            .then((img) => ctx.drawImage(img, (i + half) * 256, (j + half) * 256, 256, 256))
            .catch(() => undefined);
        })
      );
      if (this.disposed) return;
      const src = ctx.getImageData(0, 0, W, W);
      const d = src.data;
      const lum = new Float32Array(W * W);
      for (let p = 0; p < W * W; p++) {
        const L = (0.3 * d[p * 4] + 0.59 * d[p * 4 + 1] + 0.11 * d[p * 4 + 2]) / 255;
        // fundo do Black Marble (terra/mar escuros azulados) fica abaixo de ~0,2
        const l = Math.pow(Math.min(1, Math.max(0, (L - 0.2) / 0.7)), 1.5);
        lum[p] = l;
        // laranja de vapor de sódio, puxando a branco nos centros mais fortes
        d[p * 4] = Math.round(255 * l);
        d[p * 4 + 1] = Math.round(255 * l * (0.55 + 0.3 * l));
        d[p * 4 + 2] = Math.round(255 * l * (0.22 + 0.45 * l * l));
        d[p * 4 + 3] = 255;
      }
      ctx.putImageData(src, 0, 0);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = true;
      const old = shared.nlMap.value;
      shared.nlMap.value = tex;
      old?.dispose();
      // limites em coordenadas do mundo (x leste, z sul)
      const f = this.terrain.frame;
      const o = f.tileOrigin(BM_Z, tx - half, ty - half);
      const size = f.tileSize(BM_Z) * GRID;
      // a textura é amostrada com v invertido (1 - v): linha 0 do canvas = norte = z menor
      shared.nlBounds.value.set(o.x, o.z, 1 / size, 0);
      this.lum = lum;
      this.lumX0 = o.x; this.lumZ0 = o.z; this.lumSize = size;
      this.tileKey = key;
      this.ptCx = Infinity; // refaz os pontos com o novo mapa
    } finally {
      this.loading = false;
    }
  }

  private buildPoints(px: number, pz: number, now: number) {
    const lum = this.lum;
    if (!lum) return;
    this.ptCx = px; this.ptCz = pz;
    this.ptElevVersion = this.terrain.elev.version;
    this.ptAt = now;
    const W = GRID * 256, cell = this.lumSize / W;
    const i0 = Math.max(0, Math.floor((px - PT_RADIUS - this.lumX0) / cell));
    const i1 = Math.min(W - 1, Math.floor((px + PT_RADIUS - this.lumX0) / cell));
    const j0 = Math.max(0, Math.floor((pz - PT_RADIUS - this.lumZ0) / cell));
    const j1 = Math.min(W - 1, Math.floor((pz + PT_RADIUS - this.lumZ0) / cell));
    const pos: number[] = [], col: number[] = [], size: number[] = [];
    // semente determinística por célula: as luzes não "pulam" ao regenerar
    const rnd = (a: number) => { const s = Math.sin(a * 12.9898) * 43758.5453; return s - Math.floor(s); };
    // densidade: até ~10 pontos por pixel (~560 m) nos centros mais claros
    const perPx = this.maxPts >= 40000 ? 10 : this.maxPts >= 25000 ? 7 : 4;
    // escala a densidade para caber no orçamento sem cortar uma região inteira
    let expected = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const l = lum[j * W + i];
      if (l >= 0.04) expected += l * perPx + 0.5;
    }
    const k0 = Math.min(1, (this.maxPts * 0.95) / Math.max(1, expected));
    outer: for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const l = lum[j * W + i];
        if (l < 0.04) continue;
        const cnt = Math.floor((l * perPx + 0.5) * k0 + rnd(i * 7919 + j * 104729) - 0.5 * k0);
        for (let k = 0; k < cnt; k++) {
          const seed = i * 92821 + j * 68917 + k * 31;
          const x = this.lumX0 + (i + rnd(seed)) * cell;
          const z = this.lumZ0 + (j + rnd(seed + 1)) * cell;
          if (Math.hypot(x - px, z - pz) > PT_RADIUS) continue;
          if (this.terrain.isWater(x, z)) continue;
          const y = this.terrain.height(x, z) + 4;
          pos.push(x, y, z);
          const white = rnd(seed + 2) < 0.22 + 0.3 * l;
          const b = 0.7 + 0.6 * rnd(seed + 3);
          if (white) col.push(b, b * 0.95, b * 0.85);
          else col.push(b, b * 0.6, b * 0.25);
          size.push(10 + 14 * rnd(seed + 4) + 10 * l);
          if (pos.length / 3 >= this.maxPts) break outer;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute("size", new THREE.Float32BufferAttribute(size, 1));
    if (this.points) {
      this.points.geometry.dispose();
      this.points.geometry = g;
    } else {
      this.points = new THREE.Points(g, this.ptMat);
      this.points.frustumCulled = false;
      this.points.renderOrder = 11;
      this.scene.add(this.points);
    }
    this.points.visible = this.dark > 0.03;
  }

  dispose() {
    this.disposed = true;
    if (this.points) {
      this.scene.remove(this.points);
      this.points.geometry.dispose();
    }
    this.ptMat.dispose();
    shared.nlIntensity.value = 0;
  }
}
