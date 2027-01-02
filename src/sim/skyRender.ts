// Renderização do céu noturno realista (three.js): estrelas do catálogo real
// + fundo procedural discreto + planetas, num único ShaderMaterial de Points.
// Etapa 7: + camada de satélites reais (SatelliteLayer, no fim do arquivo).
//
// Eficiência: as posições ficam guardadas em coordenadas EQUATORIAIS (fixas);
// a rotação para o céu local (data/hora + lat/lon) é um único uniform mat3
// atualizado em setEnvironment (a cada poucos segundos, nunca por quadro).
// Por quadro só mudam uniforms baratos (uTime da cintilação, altitude e
// direção do Sol p/ magnitude limite). Planetas: 5 pontos, recalculados no
// máximo a cada 2 min de tempo de simulação. O domo SkyDome (degradê
// dinâmico por direção do olhar/Sol/altitude da câmera) substitui o céu
// físico fixo do three; a fórmula espelha skyColorAt/limitingMagnitude.

import * as THREE from "three";
import { STAR_CATALOG } from "./skyCatalog";
import {
  bvToRgb, cloudVisibility, equatorialToWorldMatrix, equatorialVec, lstHours,
  magnitudeToIntensity, magnitudeToSizePx, planetStates,
} from "./sky";
import type { Quality } from "./terrain";
import type { Rgb } from "./atmosphere";
import {
  curateSatellites, parseTle, satelliteBrightness, satelliteView,
  type TleElements,
} from "./satellites";
import {
  BOLIDE_PROBABILITY, meteorColor, meteorKinematics, meteorMagnitude,
  meteorRates, type MeteorRates, type MeteorSkyInput,
} from "./meteors";


const RADIUS = 30000;
const BACKGROUND_COUNT: Record<Quality, number> = { low: 1400, medium: 3000, high: 5200 };

// RNG determinístico (fundo procedural igual a cada sessão)
function mulberry32(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VERT = /* glsl */ `
attribute float aMag;
attribute float aSize;
attribute float aIntensity;
attribute vec3 aColor;
attribute float aSeed;
attribute float aPlanet;
uniform mat3 uRot;
uniform float uTime;
uniform float uDark;
uniform float uVisibility;
uniform float uScale;
uniform vec3 uSunDir;
uniform float uAltitudeM;
uniform float uPhysical;
uniform vec3 uCelTau; // profundidade óptica vertical acima do observador (RGB)
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec3 dir = uRot * normalize(position);
  float sinAlt = dir.y;
  // cintilação: forte no horizonte, quase nula no zênite; planeta ~sem cintilar
  float amp = 0.012 + 0.20 * pow(1.0 - max(sinAlt, 0.0), 1.6);
  amp *= mix(1.0, 0.03, aPlanet);
  float f1 = 5.0 + fract(aSeed * 0.137) * 7.0;
  float f2 = 11.0 + fract(aSeed * 0.311) * 9.0;
  float osc = 0.62 * sin(uTime * f1 + aSeed * 17.0) + 0.38 * sin(uTime * f2 + aSeed * 41.0);
  float twinkle = 1.0 + amp * osc;
  // extinção atmosférica + avermelhamento sutil perto do horizonte
  float ext = mix(0.16, 1.0, smoothstep(0.0, 0.30, sinAlt));
  vec3 col = mix(aColor, vec3(1.0, 0.76, 0.56), (1.0 - smoothstep(0.0, 0.25, sinAlt)) * 0.32);
  if (uPhysical > 0.5) {
    // atmosfera física (etapa 4): transmitância da coluna inclinada por
    // canal — perto do horizonte o astro some e avermelha pela mesma
    // conta do Sol (Rayleigh/Mie/ozônio integrados em atmosphere.ts)
    float m = clamp(1.04 / (max(sinAlt, 0.008) + 0.04), 1.0, 30.0);
    col = aColor * exp(-uCelTau * m);
    ext = 1.0;
  }
  // cintilação cromática mínima (só perceptível no horizonte)
  col *= vec3(
    1.0 + amp * 0.30 * sin(uTime * f1 + aSeed * 17.0),
    1.0 + amp * 0.18 * sin(uTime * f1 + aSeed * 17.0 + 2.1),
    1.0 - amp * 0.30 * sin(uTime * f1 + aSeed * 17.0 + 4.2));
  // magnitude limite por escuridão + altitude da câmera + direção (altura
  // sobre o horizonte e afastamento do Sol): de dia no solo nada; subindo,
  // as brilhantes surgem primeiro (~19,8 km/teto de caça: limite ~2,1 no
  // zênite longe do Sol); noite fechada ~6,3. Espelha limitingMagnitude.
  float up = clamp(sinAlt, 0.0, 1.0);
  float altM = max(uAltitudeM, 0.0);
  float dayLimit = -5.6 + 10.5 * (1.0 - exp(-altM / 15000.0))
    - 3.2 * pow(1.0 - up, 1.25)
    - 4.5 * pow(max(dot(dir, uSunDir), 0.0), 6.0);
  float nightLimit = 6.3 + 0.9 * (1.0 - exp(-altM / 18000.0))
    - 2.4 * pow(1.0 - up, 1.5);
  float magLimit = mix(dayLimit, nightLimit, pow(uDark, 0.75));
  float vis = 1.0 - smoothstep(magLimit - 0.85, magLimit + 0.55, aMag);
  float horizon = smoothstep(-0.035, 0.012, sinAlt);
  vColor = col * aIntensity * twinkle;
  vAlpha = vis * horizon * ext * uVisibility;
  vec4 mv = modelViewMatrix * vec4(dir * ${RADIUS}.0, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uScale * (1.0 + 0.15 * amp * osc);
}
`;

const FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float d2 = dot(p, p) * 4.0;
  if (d2 > 1.0) discard;
  float falloff = exp(-d2 * 3.2) + 0.18 * exp(-d2 * 10.0);
  gl_FragColor = vec4(vColor * falloff * vAlpha, 1.0);
}
`;

interface PointBuffers {
  position: Float32Array; aMag: Float32Array; aSize: Float32Array;
  aIntensity: Float32Array; aColor: Float32Array; aSeed: Float32Array; aPlanet: Float32Array;
}

function makeGeometry(n: number): { geo: THREE.BufferGeometry; buf: PointBuffers } {
  const buf: PointBuffers = {
    position: new Float32Array(n * 3), aMag: new Float32Array(n), aSize: new Float32Array(n),
    aIntensity: new Float32Array(n), aColor: new Float32Array(n * 3),
    aSeed: new Float32Array(n), aPlanet: new Float32Array(n),
  };
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(buf.position, 3));
  geo.setAttribute("aMag", new THREE.BufferAttribute(buf.aMag, 1));
  geo.setAttribute("aSize", new THREE.BufferAttribute(buf.aSize, 1));
  geo.setAttribute("aIntensity", new THREE.BufferAttribute(buf.aIntensity, 1));
  geo.setAttribute("aColor", new THREE.BufferAttribute(buf.aColor, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(buf.aSeed, 1));
  geo.setAttribute("aPlanet", new THREE.BufferAttribute(buf.aPlanet, 1));
  return { geo, buf };
}

function writePoint(
  buf: PointBuffers, i: number, raH: number, decDeg: number, mag: number,
  rgb: [number, number, number], seed: number, isPlanet: boolean,
) {
  const v = equatorialVec(raH, decDeg);
  buf.position.set([v[0] * RADIUS, v[1] * RADIUS, v[2] * RADIUS], i * 3);
  buf.aMag[i] = mag;
  buf.aSize[i] = magnitudeToSizePx(mag) * (isPlanet ? 1.3 : 1);
  buf.aIntensity[i] = magnitudeToIntensity(mag);
  buf.aColor.set(rgb, i * 3);
  buf.aSeed[i] = seed;
  buf.aPlanet[i] = isPlanet ? 1 : 0;
}

export class NightSky {
  readonly points: THREE.Points;
  readonly planetPoints: THREE.Points;
  readonly catalogCount = STAR_CATALOG.length;
  readonly backgroundCount: number;
  private material: THREE.ShaderMaterial;
  private planetGeo: THREE.BufferGeometry;
  private planetBuf: PointBuffers;
  private lastPlanetMs = Number.NEGATIVE_INFINITY;

  constructor(quality: Quality) {
    this.backgroundCount = BACKGROUND_COUNT[quality];
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uRot: { value: new THREE.Matrix3() },
        uTime: { value: 0 },
        uDark: { value: 0 },
        uVisibility: { value: 1 },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uAltitudeM: { value: 0 },
        uPhysical: { value: 0 },
        uCelTau: { value: new THREE.Vector3(0.05, 0.1, 0.2) },
        uScale: { value: Math.min(2, window.devicePixelRatio || 1) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    // estrelas reais do catálogo + fundo procedural discreto (mag ~5,3–7,8,
    // posições fictícias mas girando junto com o céu real)
    const n = STAR_CATALOG.length + this.backgroundCount;
    const { geo, buf } = makeGeometry(n);
    STAR_CATALOG.forEach(([, raH, dec, mag, bv], i) => {
      writePoint(buf, i, raH, dec, mag, bvToRgb(bv), i * 0.618 + 0.37, false);
    });
    const rand = mulberry32(20261228);
    for (let k = 0; k < this.backgroundCount; k++) {
      const i = STAR_CATALOG.length + k;
      const z = rand() * 2 - 1;
      const raH = rand() * 24;
      const dec = Math.asin(z) * 180 / Math.PI;
      const mag = 5.3 + Math.pow(rand(), 1.7) * 2.5;
      const bv = -0.1 + ((rand() + rand() + rand()) / 3) * 1.4;
      writePoint(buf, i, raH, dec, mag, bvToRgb(bv), 100 + k * 0.754, false);
    }
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = -1;

    const planets = makeGeometry(5);
    this.planetGeo = planets.geo;
    this.planetBuf = planets.buf;
    this.planetPoints = new THREE.Points(this.planetGeo, this.material);
    this.planetPoints.frustumCulled = false;
    this.planetPoints.renderOrder = -1;
  }

  /**
   * Cobertura de nuvens (0 = céu limpo, 1 = overcast): esconde estrelas e
   * planetas proporcionalmente; overcast = nada visível. API simples para
   * integração com o sistema de nuvens — pode ser chamada a qualquer
   * momento, independente de setEnvironment.
   */
  /** Escala dinâmica de resolução: tamanho do ponto acompanha a
      fração do render p/ a estrela não engordar quando o buffer cai. */
  setPointScale(fraction: number) {
    this.material.uniforms.uScale.value = Math.min(2, window.devicePixelRatio || 1) * fraction;
  }

  setCloudCover(cloudCover01: number) {
    this.material.uniforms.uVisibility.value = cloudVisibility(cloudCover01);
  }

  /**
   * Atualiza rotação do céu e planetas para a data/hora da simulação e o
   * local (lat/lon do aeroporto). dark01: 0 = dia, 1 = noite fechada
   * (crepúsculo revela primeiro as brilhantes). cloudCover01 opcional:
   * cobertura de nuvens 0..1 (ver setCloudCover).
   */
  setEnvironment(date: Date, latDeg: number, lonDeg: number, dark01: number, cloudCover01?: number) {
    if (cloudCover01 !== undefined) this.setCloudCover(cloudCover01);
    const m = equatorialToWorldMatrix(latDeg, lstHours(date, lonDeg));
    (this.material.uniforms.uRot.value as THREE.Matrix3).set(
      m[0][0], m[0][1], m[0][2], m[1][0], m[1][1], m[1][2], m[2][0], m[2][1], m[2][2],
    );
    this.material.uniforms.uDark.value = Math.max(0, Math.min(1, dark01));
    if (Math.abs(date.getTime() - this.lastPlanetMs) > 120000) {
      this.lastPlanetMs = date.getTime();
      planetStates(date).forEach((p, i) => {
        writePoint(this.planetBuf, i, p.raH, p.decDeg, p.mag, p.rgb, 500 + i * 1.37, true);
      });
      for (const key of Object.keys(this.planetBuf) as (keyof PointBuffers)[]) {
        const attr = this.planetGeo.getAttribute(key === "position" ? "position" : key);
        if (attr) attr.needsUpdate = true;
      }
    }
  }

  /** Por quadro: só o relógio da cintilação. */
  update(tSec: number) {
    this.material.uniforms.uTime.value = tSec;
  }

  /**
   * Por quadro (uniforms baratos): direção do Sol e altitude da câmera
   * (m MSL aprox.) para a magnitude limite — estrelas/planetas surgem de
   * dia conforme se sobe, primeiro os brilhantes e longe do Sol.
   */
  setAtmosphere(sunDir: THREE.Vector3, altitudeM: number) {
    (this.material.uniforms.uSunDir.value as THREE.Vector3).copy(sunDir);
    this.material.uniforms.uAltitudeM.value = altitudeM;
  }

  /** Atmosfera física (etapa 4): τ vertical RGB acima do observador, ou
   *  null = extinção clássica do shader. */
  setPhysicalAtmosphere(celTau: Rgb | null) {
    this.material.uniforms.uPhysical.value = celTau ? 1 : 0;
    if (celTau) (this.material.uniforms.uCelTau.value as THREE.Vector3).set(celTau[0], celTau[1], celTau[2]);
  }
}

// ---------------------------------------------------------- domo de céu dinâmico

const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// Espelha skyColorAt (sky.ts) + disco/brilho do Sol. Sem textura fixa: a cor
// sai da direção do olhar, do Sol, da escuridão, da altitude da câmera e da
// cobertura de nuvens.
const DOME_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform float uSunElevDeg;
uniform float uDark;
uniform float uAltitudeM;
uniform float uCloudCover;
uniform float uPhysical;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDisc; // cor do disco solar calculada (RGB, já com ganho)
varying vec3 vDir;
void main() {
  vec3 dir = normalize(vDir);
  float sinAlt = clamp(dir.y, -1.0, 1.0);
  float up = max(sinAlt, 0.0);
  float density = exp(-max(uAltitudeM, 0.0) / 8500.0);
  float daylight = 1.0 - uDark;
  float zenithScatter = pow(density, 0.38);
  // horizonte clássico: caminho desce p/ o ar denso — a faixa azul
  // clara persiste em altitude (não some a 42 mil pés)
  float horizonDensity = exp(-max(uAltitudeM, 0.0) * 0.28 / 8500.0);
  float horizonScatter = 1.0 - exp(-horizonDensity * 7.0);
  float horizonBand = pow(1.0 - up, 2.4);
  float scatter = mix(zenithScatter, horizonScatter, horizonBand);
  vec3 col = vec3(0.012, 0.16, 0.72) + vec3(0.30, 0.42, 0.42) * horizonBand; // azul anil
  col *= scatter * daylight;
  float sunCos = dot(dir, uSunDir);
  float sunCosP = max(sunCos, 0.0);
  float lowSun = clamp(1.0 - abs(uSunElevDeg) / 22.0, 0.0, 1.0);
  float halo = pow(sunCosP, 7.0) * (0.10 + 0.55 * lowSun) * daylight;
  col += halo * vec3(1.0, 0.72 - 0.25 * lowSun, 0.48 - 0.30 * lowSun);
  float dusk = horizonBand * sunCosP * sunCosP * lowSun * daylight;
  col += dusk * vec3(0.85, 0.34, 0.10);
  float nightGlow = uDark * (0.010 + 0.045 * horizonBand) * (0.35 + 0.65 * horizonScatter);
  col += nightGlow * vec3(0.55, 0.75, 1.15);
  if (sinAlt < 0.0) {
    float f = min(1.0, -sinAlt * 3.0);
    float haze = daylight * (0.30 + 0.25 * horizonScatter);
    col = mix(col, haze * vec3(0.92, 0.98, 1.05), f);
  }
  float cover = clamp(uCloudCover, 0.0, 1.0);
  if (cover > 0.0) {
    float gray = (0.045 + 0.52 * daylight * (0.45 + 0.55 * scatter)) * (0.75 + 0.25 * horizonBand);
    col = mix(col, gray * vec3(0.96, 1.0, 1.02), cover >= 0.97 ? 1.0 : cover * 0.93); // overcast fecha tudo
  }
  // disco e brilho próximo do Sol (some sob nuvem fechada e à noite)
  float sunVis = daylight * (1.0 - cover * 0.92);
  col += sunVis * (pow(sunCosP, 350.0) * 2.2 + smoothstep(0.99925, 0.99965, sunCos) * 14.0);
  if (uPhysical > 0.5) {
    // atmosfera física (etapa 4): gradiente e disco saem do modelo
    // (atmosphere.ts) — zênite/horizonte por espalhamento Rayleigh/Mie
    // na altitude do observador, disco com a cor extinta calculada.
    vec3 pcol = mix(uZenith, uHorizon, pow(1.0 - up, 1.55));
    pcol += uSunDisc * (pow(sunCosP, 9.0) * 0.16 + pow(sunCosP, 90.0) * 0.45) * (1.0 - cover * 0.85);
    pcol += nightGlow * vec3(0.55, 0.75, 1.15);
    if (sinAlt < 0.0) {
      float f2 = min(1.0, -sinAlt * 3.0);
      pcol = mix(pcol, uHorizon * 0.82, f2);
    }
    if (cover > 0.0) {
      float gray2 = (0.045 + 0.52 * daylight * (0.45 + 0.55 * scatter)) * (0.75 + 0.25 * horizonBand);
      pcol = mix(pcol, gray2 * vec3(0.96, 1.0, 1.02), cover >= 0.97 ? 1.0 : cover * 0.93);
    }
    pcol += (1.0 - cover * 0.92) * uSunDisc *
      (pow(sunCosP, 350.0) * 0.55 + smoothstep(0.99925, 0.99965, sunCos) * 3.2);
    col = pcol;
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * Domo de céu dinâmico (shader, sem textura): degradê por direção do olhar,
 * Sol, escuridão, altitude da câmera e cobertura de nuvens. Voando alto o
 * zênite escurece tendendo ao preto e o horizonte segue azulado/claro.
 * Segue a câmera (world.ts posiciona o mesh a cada quadro).
 */
export class SkyDome {
  readonly mesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;

  constructor() {
    this.material = new THREE.ShaderMaterial({
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunElevDeg: { value: 30 },
        uDark: { value: 0 },
        uAltitudeM: { value: 0 },
        uCloudCover: { value: 0 },
        uPhysical: { value: 0 },
        uZenith: { value: new THREE.Vector3(0.02, 0.15, 0.6) },
        uHorizon: { value: new THREE.Vector3(0.5, 0.65, 0.85) },
        uSunDisc: { value: new THREE.Vector3(1, 0.95, 0.85) },
      },
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(38000, 36, 18), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -3;
  }

  /** Estado do ambiente (chamar junto do setEnvironment do mundo). */
  setEnvironment(sunDir: THREE.Vector3, dark01: number, sunElevDeg: number, cloudCover01: number) {
    (this.material.uniforms.uSunDir.value as THREE.Vector3).copy(sunDir);
    this.material.uniforms.uDark.value = Math.max(0, Math.min(1, dark01));
    this.material.uniforms.uSunElevDeg.value = sunElevDeg;
    this.setCloudCover(cloudCover01);
  }

  /** Cobertura de nuvens 0..1: puxa o degradê para o cinza (item 12). */
  /** Escala dinâmica de resolução: tamanho do ponto acompanha a
      fração do render p/ a estrela não engordar quando o buffer cai. */
  setPointScale(fraction: number) {
    this.material.uniforms.uScale.value = Math.min(2, window.devicePixelRatio || 1) * fraction;
  }

  setCloudCover(cloudCover01: number) {
    this.material.uniforms.uCloudCover.value = Math.max(0, Math.min(1, cloudCover01));
  }

  /** Por quadro: altitude da câmera (m MSL aprox.) p/ o degradê. */
  setAltitude(altitudeM: number) {
    this.material.uniforms.uAltitudeM.value = altitudeM;
  }

  /** Atmosfera física (etapa 4): cores do modelo, ou null = degradê clássico. */
  setPhysicalAtmosphere(v: { zenith: Rgb; horizon: Rgb; sunDisc: Rgb } | null) {
    this.material.uniforms.uPhysical.value = v ? 1 : 0;
    if (!v) return;
    (this.material.uniforms.uZenith.value as THREE.Vector3).set(v.zenith[0], v.zenith[1], v.zenith[2]);
    (this.material.uniforms.uHorizon.value as THREE.Vector3).set(v.horizon[0], v.horizon[1], v.horizon[2]);
    (this.material.uniforms.uSunDisc.value as THREE.Vector3).set(v.sunDisc[0], v.sunDisc[1], v.sunDisc[2]);
  }
}

// ------------------------------------------------- satélites reais (etapa 7)
//
// Pontos aditivos (mesmo espírito das estrelas) nas direções calculadas
// por satellites.ts a partir dos TLE do CelesTrak (rota /api/satellites,
// cache no servidor). Propagação a 2 Hz de tempo de SIMULAÇÃO com
// interpolação por quadro (140 objetos: custo desprezível); em
// aceleração alta (600×) o estado é recalculado no máximo a 10 Hz
// reais. Busca preguiçosa: só quando o mundo pede (noite/crepúsculo +
// toggle ligado), refetch a cada 3 h reais. Sem rede = camada vazia,
// simulador igual.

const SAT_RADIUS = 29500;
const SAT_MAX = 160;
const SAT_STEP_MS = 500; // propagação a 2 Hz de tempo simulado
const SAT_REFETCH_MS = 3 * 60 * 60 * 1000;

const SAT_VERT = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
attribute vec3 aColor;
uniform float uScale;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uScale;
}
`;

const SAT_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float d2 = dot(p, p) * 4.0;
  if (d2 > 1.0) discard;
  float falloff = exp(-d2 * 2.6) + 0.25 * exp(-d2 * 9.0);
  gl_FragColor = vec4(vColor * falloff * vAlpha, 1.0);
}
`;

interface SatState {
  tMs: number;
  dir: Float32Array; // 3 por objeto (unitário, mundo x leste/y cima/z sul)
  alpha: Float32Array;
  size: Float32Array;
  color: Float32Array; // 3 por objeto (extinção RGB já aplicada)
}

export class SatelliteLayer {
  readonly points: THREE.Points;
  /** objetos com brilho visível no estado atual (p/ Opções/snapshot) */
  visibleCount = 0;
  loadedCount = 0;
  private els: TleElements[] = [];
  private loading = false;
  private lastFetchRealMs = 0;
  private geo: THREE.BufferGeometry;
  private posAttr: THREE.BufferAttribute;
  private alphaAttr: THREE.BufferAttribute;
  private sizeAttr: THREE.BufferAttribute;
  private colorAttr: THREE.BufferAttribute;
  private prev: SatState | null = null;
  private next: SatState | null = null;
  private lastPropRealMs = 0;
  // ambiente vigente (atualizado pelo mundo a cada setEnvironment)
  private obsLat = 0;
  private obsLon = 0;
  private obsAltM = 0;
  private dark01 = 1;
  private cloud01 = 0;
  private celTau: Rgb | null = null;

  constructor() {
    this.geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(new Float32Array(SAT_MAX * 3), 3);
    this.alphaAttr = new THREE.BufferAttribute(new Float32Array(SAT_MAX), 1);
    this.sizeAttr = new THREE.BufferAttribute(new Float32Array(SAT_MAX), 1);
    this.colorAttr = new THREE.BufferAttribute(new Float32Array(SAT_MAX * 3), 3);
    this.geo.setAttribute("position", this.posAttr);
    this.geo.setAttribute("aAlpha", this.alphaAttr);
    this.geo.setAttribute("aSize", this.sizeAttr);
    this.geo.setAttribute("aColor", this.colorAttr);
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      vertexShader: SAT_VERT,
      fragmentShader: SAT_FRAG,
      uniforms: { uScale: { value: Math.min(2, window.devicePixelRatio || 1) } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = -1;
    this.points.visible = false;
  }

  /** Escala dinâmica de resolução: ponto acompanha a fração do render. */
  setPointScale(fraction: number) {
    (this.points.material as THREE.ShaderMaterial).uniforms.uScale.value =
      Math.min(2, window.devicePixelRatio || 1) * fraction;
  }

  /** Ambiente p/ visibilidade: observador, escuridão, nuvens e τ
   *  vertical RGB da atmosfera física (null = sem extinção calculada,
   *  cai p/ um esmaecimento simples perto do horizonte). */
  setEnvironment(o: {
    lat: number; lon: number; altM: number;
    dark01: number; cloud01: number; celTau: Rgb | null;
  }) {
    this.obsLat = o.lat; this.obsLon = o.lon; this.obsAltM = o.altM;
    this.dark01 = o.dark01; this.cloud01 = o.cloud01; this.celTau = o.celTau;
  }

  /** Busca os TLE na rota própria (preguiçosa; ver cabeçalho). Falha de
   *  rede mantém o que houver (ou nada) e tenta de novo no próximo
   *  crepúsculo — nunca quebra o simulador. */
  ensureLoaded() {
    const now = Date.now();
    if (this.loading) return;
    if (this.els.length > 0 && now - this.lastFetchRealMs < SAT_REFETCH_MS) return;
    if (this.els.length === 0 && now - this.lastFetchRealMs < 60000) return; // anti-martelo
    this.loading = true;
    this.lastFetchRealMs = now;
    fetch("/api/satellites")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: { objects?: { name: string; line1: string; line2: string }[] }) => {
        const text = (body.objects ?? [])
          .map((o) => `${o.name}\n${o.line1}\n${o.line2}`)
          .join("\n");
        const els = curateSatellites(parseTle(text), SAT_MAX);
        if (els.length > 0) {
          this.els = els;
          this.loadedCount = els.length;
          this.prev = null;
          this.next = null;
        }
      })
      .catch(() => { /* sem rede/sem dados: camada vazia, sim igual */ })
      .finally(() => { this.loading = false; });
  }

  private propagateState(tMs: number): SatState {
    const n = this.els.length;
    const st: SatState = {
      tMs,
      dir: new Float32Array(n * 3),
      alpha: new Float32Array(n),
      size: new Float32Array(n),
      color: new Float32Array(n * 3),
    };
    let visible = 0;
    for (let i = 0; i < n; i++) {
      const v = satelliteView(this.els[i], tMs, this.obsLat, this.obsLon, this.obsAltM);
      st.dir.set(v.vec, i * 3);
      let alpha = satelliteBrightness({
        mag: v.mag, altDeg: v.altDeg, sunlight: v.sunlight,
        dark01: this.dark01, cloudCover01: this.cloud01,
        observerAltM: this.obsAltM,
      });
      // extinção atmosférica do caminho (etapa 4): mesma massa de ar do
      // shader das estrelas; satélite baixo avermelha e esmaece
      const sinAlt = Math.max(0.008, v.vec[1]);
      const m = Math.min(30, Math.max(1, 1.04 / (sinAlt + 0.04)));
      let r = 1, g = 0.98, b = 0.94;
      if (this.celTau) {
        r = Math.exp(-this.celTau[0] * m);
        g = Math.exp(-this.celTau[1] * m);
        b = Math.exp(-this.celTau[2] * m);
        alpha *= Math.max(r, g, b);
      } else {
        alpha *= 0.25 + 0.75 * Math.min(1, sinAlt / 0.3);
      }
      st.alpha[i] = alpha * 1.6; // ganho HDR pré-tonemapping, como estrelas
      st.size[i] = Math.max(1.4, Math.min(5.2, 5.4 - 0.55 * v.mag));
      st.color.set([r, g, b], i * 3);
      if (alpha > 0.03) visible++;
    }
    this.visibleCount = visible;
    return st;
  }

  /**
   * Por quadro: interpola entre os dois estados propagados (2 Hz de
   * tempo simulado). Salto de relógio (mudar hora, 600×) recalcula na
   * hora, no máximo a 10 Hz reais.
   */
  update(simMs: number, enabled: boolean) {
    if (!enabled || this.els.length === 0) {
      this.points.visible = false;
      if (!enabled) this.visibleCount = 0;
      return;
    }
    const realNow = performance.now();
    const stale = !this.prev || !this.next ||
      simMs < this.prev.tMs - 1000 || simMs > this.next.tMs + 2000;
    if (stale) {
      if (this.prev && realNow - this.lastPropRealMs < 100) {
        // aceleração alta: segura o último estado até o próximo cálculo
      } else {
        this.prev = this.propagateState(simMs);
        this.next = this.propagateState(simMs + SAT_STEP_MS);
        this.lastPropRealMs = realNow;
      }
    } else if (this.prev && this.next && simMs >= this.next.tMs) {
      this.prev = this.next;
      this.next = this.propagateState(this.next.tMs + SAT_STEP_MS);
      this.lastPropRealMs = realNow;
    }
    if (!this.prev || !this.next) return;
    const span = Math.max(1, this.next.tMs - this.prev.tMs);
    const k = Math.max(0, Math.min(1, (simMs - this.prev.tMs) / span));
    const n = this.els.length;
    const pos = this.posAttr.array as Float32Array;
    const alpha = this.alphaAttr.array as Float32Array;
    const size = this.sizeAttr.array as Float32Array;
    const color = this.colorAttr.array as Float32Array;
    for (let i = 0; i < n; i++) {
      let x = this.prev.dir[i * 3] + (this.next.dir[i * 3] - this.prev.dir[i * 3]) * k;
      let y = this.prev.dir[i * 3 + 1] + (this.next.dir[i * 3 + 1] - this.prev.dir[i * 3 + 1]) * k;
      let z = this.prev.dir[i * 3 + 2] + (this.next.dir[i * 3 + 2] - this.prev.dir[i * 3 + 2]) * k;
      const l = Math.hypot(x, y, z) || 1;
      x /= l; y /= l; z /= l;
      pos[i * 3] = x * SAT_RADIUS;
      pos[i * 3 + 1] = y * SAT_RADIUS;
      pos[i * 3 + 2] = z * SAT_RADIUS;
      alpha[i] = this.prev.alpha[i] + (this.next.alpha[i] - this.prev.alpha[i]) * k;
      size[i] = this.prev.size[i] + (this.next.size[i] - this.prev.size[i]) * k;
      color[i * 3] = this.prev.color[i * 3] + (this.next.color[i * 3] - this.prev.color[i * 3]) * k;
      color[i * 3 + 1] = this.prev.color[i * 3 + 1] + (this.next.color[i * 3 + 1] - this.prev.color[i * 3 + 1]) * k;
      color[i * 3 + 2] = this.prev.color[i * 3 + 2] + (this.next.color[i * 3 + 2] - this.prev.color[i * 3 + 2]) * k;
    }
    this.geo.setDrawRange(0, n);
    this.posAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
    this.points.visible = true;
  }
}

// ------------------------------------------------- meteoros (efemérides)
//
// Chuvas anuais nas datas reais + esporádicos + bólido ocasional
// (meteors.ts calcula taxa/cor; aqui só o desenho). Um único Points
// aditivo: cabeça + pontos do rastro por meteoro, pool fixo de 28 —
// custo desprezível e zero alocação por quadro. Eventos sorteados
// por processo de Poisson com a taxa visível/hora das condições
// (data, radiante, escuridão, nuvens, Lua, poluição luminosa).
// Cor verde-azulada característica por composição/velocidade;
// bólido deixa rastro persistente (train) derivando por segundos.

const MET_MAX = 28;
const MET_TRAIL = 22;
const MET_RADIUS = 29200;

interface ActiveMeteor {
  age: number;
  duration: number;
  trainSec: number;
  start: [number, number, number];
  tangent: [number, number, number];
  arcRad: number;
  mag: number;
  bolide: boolean;
  trailColor: [number, number, number];
  headColor: [number, number, number];
  alphaBase: number;
  flickerSeed: number;
}

const MET_VERT = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
attribute vec3 aColor;
uniform float uScale;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uScale;
}
`;

const MET_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float d2 = dot(p, p) * 4.0;
  if (d2 > 1.0) discard;
  float falloff = exp(-d2 * 2.2) + 0.35 * exp(-d2 * 8.0);
  gl_FragColor = vec4(vColor * falloff * vAlpha, 1.0);
}
`;

export class MeteorLayer {
  readonly points: THREE.Points;
  /** taxa visível vigente (p/ Opções/snapshot) */
  rates: MeteorRates | null = null;
  activeCount = 0;
  private geo: THREE.BufferGeometry;
  private posAttr: THREE.BufferAttribute;
  private alphaAttr: THREE.BufferAttribute;
  private sizeAttr: THREE.BufferAttribute;
  private colorAttr: THREE.BufferAttribute;
  private active: ActiveMeteor[] = [];
  private nextInSec = 2;
  private env: MeteorSkyInput | null = null;

  constructor() {
    const n = MET_MAX * MET_TRAIL;
    this.geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
    this.alphaAttr = new THREE.BufferAttribute(new Float32Array(n), 1);
    this.sizeAttr = new THREE.BufferAttribute(new Float32Array(n), 1);
    this.colorAttr = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
    this.geo.setAttribute("position", this.posAttr);
    this.geo.setAttribute("aAlpha", this.alphaAttr);
    this.geo.setAttribute("aSize", this.sizeAttr);
    this.geo.setAttribute("aColor", this.colorAttr);
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      vertexShader: MET_VERT,
      fragmentShader: MET_FRAG,
      uniforms: { uScale: { value: Math.min(2, window.devicePixelRatio || 1) } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = -1;
    this.points.visible = false;
  }

  /** Escala dinâmica de resolução: ponto acompanha a fração do render. */
  setPointScale(fraction: number) {
    (this.points.material as THREE.ShaderMaterial).uniforms.uScale.value =
      Math.min(2, window.devicePixelRatio || 1) * fraction;
  }

  /** Ambiente vigente (mundo chama no setEnvironment, ~3 s): recalcula
   *  as taxas das efemérides p/ data/local/condições do observador. */
  setEnvironment(env: MeteorSkyInput) {
    this.env = env;
    this.rates = meteorRates(env);
  }

  private spawn() {
    if (!this.rates || this.active.length >= MET_MAX) return;
    const rates = this.rates;
    // sorteia a fonte ponderada pela taxa visível
    let pick = Math.random() * Math.max(1e-9, rates.totalPerHour);
    let radiant: [number, number, number] | null = null;
    let velocity = 35 + Math.random() * 30;
    let popIndex = 3.0;
    for (const s of rates.showers) {
      pick -= s.ratePerHour;
      if (pick <= 0) {
        radiant = s.radiantVec;
        velocity = s.shower.velocityKmS;
        popIndex = s.shower.popIndex;
        break;
      }
    }
    const bolide = Math.random() < BOLIDE_PROBABILITY;
    // direção inicial: a 12–55° do radiante (meteoro nasce afastado e
    // voa p/ longe dele, ao longo do círculo máximo); esporádico nasce
    // em qualquer ponto alto do céu. Tenta amostras c/ altura > 8°.
    let start: [number, number, number] | null = null;
    let tangent: [number, number, number] | null = null;
    for (let attempt = 0; attempt < 10 && !start; attempt++) {
      let cand: [number, number, number];
      let tan: [number, number, number];
      if (radiant) {
        const dist = (12 + Math.random() * 43) * Math.PI / 180;
        const az = Math.random() * Math.PI * 2;
        // base ortonormal ao redor do radiante
        const up: [number, number, number] = Math.abs(radiant[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
        let e1: [number, number, number] = [
          radiant[1] * up[2] - radiant[2] * up[1],
          radiant[2] * up[0] - radiant[0] * up[2],
          radiant[0] * up[1] - radiant[1] * up[0],
        ];
        const l1 = Math.hypot(...e1) || 1;
        e1 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
        const e2: [number, number, number] = [
          radiant[1] * e1[2] - radiant[2] * e1[1],
          radiant[2] * e1[0] - radiant[0] * e1[2],
          radiant[0] * e1[1] - radiant[1] * e1[0],
        ];
        const side: [number, number, number] = [
          e1[0] * Math.cos(az) + e2[0] * Math.sin(az),
          e1[1] * Math.cos(az) + e2[1] * Math.sin(az),
          e1[2] * Math.cos(az) + e2[2] * Math.sin(az),
        ];
        cand = [
          radiant[0] * Math.cos(dist) + side[0] * Math.sin(dist),
          radiant[1] * Math.cos(dist) + side[1] * Math.sin(dist),
          radiant[2] * Math.cos(dist) + side[2] * Math.sin(dist),
        ];
        // tangente p/ longe do radiante (derivada do círculo máximo)
        tan = [
          -radiant[0] * Math.sin(dist) + side[0] * Math.cos(dist),
          -radiant[1] * Math.sin(dist) + side[1] * Math.cos(dist),
          -radiant[2] * Math.sin(dist) + side[2] * Math.cos(dist),
        ];
      } else {
        const alt = (25 + Math.random() * 55) * Math.PI / 180;
        const az = Math.random() * Math.PI * 2;
        cand = [Math.sin(az) * Math.cos(alt), Math.sin(alt), -Math.cos(az) * Math.cos(alt)];
        const th = Math.random() * Math.PI * 2;
        const up: [number, number, number] = [0, 1, 0];
        let e1: [number, number, number] = [
          cand[1] * up[2] - cand[2] * up[1],
          cand[2] * up[0] - cand[0] * up[2],
          cand[0] * up[1] - cand[1] * up[0],
        ];
        const l1 = Math.hypot(...e1) || 1;
        e1 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
        const e2: [number, number, number] = [
          cand[1] * e1[2] - cand[2] * e1[1],
          cand[2] * e1[0] - cand[0] * e1[2],
          cand[0] * e1[1] - cand[1] * e1[0],
        ];
        tan = [
          e1[0] * Math.cos(th) + e2[0] * Math.sin(th),
          e1[1] * Math.cos(th) + e2[1] * Math.sin(th),
          e1[2] * Math.cos(th) + e2[2] * Math.sin(th),
        ];
      }
      if (cand[1] > 0.14 || attempt === 9) { start = cand; tangent = tan; }
    }
    if (!start || !tangent) return;
    const kin = meteorKinematics(velocity, bolide);
    const color = meteorColor(velocity, Math.random(), bolide);
    const mag = meteorMagnitude(popIndex, Math.random(), bolide);
    // brilho: magnitude manda; bólido atravessa Lua/poluição (alpha
    // já embutido na taxa p/ os comuns — aqui só o envelope visual)
    const bright = Math.min(2.6, Math.pow(10, -0.20 * (mag - 0.5)));
    this.active.push({
      age: 0,
      duration: kin.durationSec * (0.75 + Math.random() * 0.6),
      trainSec: kin.trainSec,
      start, tangent,
      arcRad: kin.arcDeg * (0.7 + Math.random() * 0.7) * Math.PI / 180,
      mag, bolide,
      trailColor: color.trail, headColor: color.head,
      alphaBase: bolide ? 2.4 : 0.35 + 0.65 * bright,
      flickerSeed: Math.random() * 100,
    });
  }

  /**
   * Por quadro: avança o relógio de Poisson (dt real, teto p/ troca
   * de aba não despejar meteoros) e escreve cabeça+rastro no buffer.
   * intensity: multiplicador das Opções (1 = taxa real das efemérides).
   */
  update(dtSec: number, enabled: boolean, intensity = 1) {
    const dt = Math.min(0.1, Math.max(0, dtSec));
    if (!enabled) {
      this.active.length = 0;
      this.activeCount = 0;
      this.points.visible = false;
      return;
    }
    const lambda = (this.rates?.totalPerHour ?? 0) / 3600 *
      Math.max(0, Math.min(4, intensity));
    if (lambda > 0) {
      this.nextInSec -= dt;
      let guard = 0;
      while (this.nextInSec <= 0 && guard++ < 4) {
        this.spawn();
        this.nextInSec += -Math.log(Math.max(1e-9, 1 - Math.random())) / lambda;
      }
      if (this.nextInSec <= 0) this.nextInSec = 0.05;
    }
    const pos = this.posAttr.array as Float32Array;
    const alpha = this.alphaAttr.array as Float32Array;
    const size = this.sizeAttr.array as Float32Array;
    const color = this.colorAttr.array as Float32Array;
    let w = 0;
    for (let i = this.active.length - 1; i >= 0; i--) {
      const m = this.active[i];
      m.age += dt;
      if (m.age > m.duration + m.trainSec) this.active.splice(i, 1);
    }
    this.activeCount = this.active.length;
    for (const m of this.active) {
      const headK = Math.min(1, m.age / m.duration);
      const headAngle = m.arcRad * headK;
      const inTrain = m.age > m.duration;
      const envelope = inTrain
        ? Math.exp(-(m.age - m.duration) / Math.max(0.6, m.trainSec * 0.45))
        : Math.pow(Math.sin(Math.PI * Math.min(1, headK)), 0.65);
      // tremulação/fragmentação do bólido
      const flicker = m.bolide && !inTrain
        ? 0.82 + 0.28 * Math.sin(m.age * 47 + m.flickerSeed) *
          Math.sin(m.age * 13.7 + m.flickerSeed * 2)
        : 1;
      const headSize = Math.max(2.2, Math.min(m.bolide ? 24 : 13, 8.5 - m.mag * 1.15));
      const trailArc = m.arcRad * (m.bolide ? 0.55 : 0.38);
      for (let j = 0; j < MET_TRAIL && w < MET_MAX * MET_TRAIL; j++, w++) {
        const back = j / (MET_TRAIL - 1);
        const ang = headAngle - back * trailArc;
        if (ang < 0 || (inTrain && j === 0)) { alpha[w] = 0; size[w] = 0; continue; }
        const ca = Math.cos(ang), sa = Math.sin(ang);
        pos[w * 3] = (m.start[0] * ca + m.tangent[0] * sa) * MET_RADIUS;
        pos[w * 3 + 1] = (m.start[1] * ca + m.tangent[1] * sa) * MET_RADIUS;
        pos[w * 3 + 2] = (m.start[2] * ca + m.tangent[2] * sa) * MET_RADIUS;
        const taper = Math.exp(-back * (m.bolide ? 2.2 : 3.4));
        alpha[w] = m.alphaBase * envelope * flicker * taper * (j === 0 ? 1.5 : 0.85);
        size[w] = headSize * (j === 0 ? 1 : 0.55 + 0.45 * taper) *
          (inTrain ? 1 + back * 1.6 : 1);
        const c = j === 0 ? m.headColor : m.trailColor;
        color[w * 3] = c[0]; color[w * 3 + 1] = c[1]; color[w * 3 + 2] = c[2];
      }
    }
    this.geo.setDrawRange(0, w);
    this.posAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
    this.points.visible = w > 0;
  }

  /** Resumo p/ Opções/snapshot: chuva dominante + taxa visível. */
  summary(): string {
    if (!this.rates) return "sem dados";
    const r = this.rates;
    const dom = r.dominant
      ? `${r.dominant.shower.name} (radiante a ${Math.round(r.dominant.radiantAltDeg)}°)`
      : "só esporádicos";
    return `${dom} · ~${r.totalPerHour.toFixed(r.totalPerHour < 10 ? 1 : 0)}/hora visíveis agora`;
  }
}
