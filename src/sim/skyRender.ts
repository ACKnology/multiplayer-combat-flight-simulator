// Renderização do céu noturno realista (three.js): estrelas do catálogo real
// + fundo procedural discreto + planetas, num único ShaderMaterial de Points.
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
  float zenithScatter = pow(density, 0.55);
  float horizonScatter = 1.0 - exp(-density * 7.0);
  float horizonBand = pow(1.0 - up, 2.4);
  float scatter = mix(zenithScatter, horizonScatter, horizonBand);
  vec3 col = vec3(0.018, 0.145, 0.62) + vec3(0.34, 0.40, 0.36) * horizonBand; // azul anil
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
