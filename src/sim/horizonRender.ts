// Render da etapa 8 (Frente 2, fases 5+6): curvatura visual do
// horizonte + ótica da precipitação. A matemática pura (queda d²/2R,
// ângulos do arco, intensidades) mora em horizonOptics.ts e é testada
// isolada; aqui só o encaixe no three.js, barato por construção:
// - curvatura = deslocamento no VERTEX shader dos materiais do solo/
//   água/prédios/nuvens (algumas operações por vértice, zero por pixel);
// - horizonte distante = disco em anéis logarítmicos centrado na câmera
//   que fecha a cena até ~420 km com a mesma queda — é ele que mostra
//   o mergulho (dip) real a 10 km (horizonte a 357 km, 3,2° abaixo);
// - ótica = domo angular ao redor da câmera cuja cor é função do
//   ângulo p/ o ponto antissolar/Sol (sem raymarching).
// A física local continua plana: nada aqui toca colisão/pouso/dano.

import * as THREE from "three";
import { EARTH_RADIUS_M, type PrecipOpticsIntensity } from "./horizonOptics";

/** Uniforms compartilhados da curvatura (um objeto só p/ todos os
 *  materiais: o toggle e a câmera atualizam num lugar). */
export const curvatureUniforms = {
  uCurvatureK: { value: 1 },
  uCurvatureCamXZ: { value: new THREE.Vector2(0, 0) },
};

/** Liga/desliga a curvatura (1/0) e ancora a queda na câmera atual. */
export function setCurvature(on: boolean, camX: number, camZ: number) {
  curvatureUniforms.uCurvatureK.value = on ? 1 : 0;
  curvatureUniforms.uCurvatureCamXZ.value.set(camX, camZ);
}

const CURVATURE_GLSL_HEAD = /* glsl */ `
uniform float uCurvatureK;
uniform vec2 uCurvatureCamXZ;
`;
// Deslocamento depois do project_vertex padrão: a posição de mundo do
// vértice (com instancing, quando houver) decide a queda d²/2R, aplicada
// na vertical do mundo convertida p/ espaço de vista. Normais/luz/fog
// seguem os valores clássicos (a inclinação da superfície a 50 km é
// 0,45° — desprezível p/ iluminação; sombras só existem a <700 m, onde
// a queda é <4 cm).
const CURVATURE_GLSL_BODY = /* glsl */ `
#include <project_vertex>
{
  vec4 curvWp = modelMatrix *
    #ifdef USE_INSTANCING
      instanceMatrix *
    #endif
    vec4(transformed, 1.0);
  vec2 curvD = curvWp.xz - uCurvatureCamXZ;
  float curvDrop = uCurvatureK * dot(curvD, curvD) / ${(2 * EARTH_RADIUS_M).toFixed(1)};
  mvPosition.xyz -= (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz * curvDrop;
  gl_Position = projectionMatrix * mvPosition;
}
`;

/**
 * Aplica a queda por curvatura a um material padrão (Standard/Basic/
 * Points/Lines — qualquer um com project_vertex). Encadeia um
 * onBeforeCompile anterior (ex.: fachada dos prédios OSM) em vez de
 * substituí-lo. Idempotente por material.
 */
export function applyCurvature<T extends THREE.Material>(mat: T): T {
  if (mat.userData.curvatureApplied) return mat;
  // ShaderMaterial próprio e Sprite não têm project_vertex p/ patchar
  // (nuvens/disco/domo tratam a queda no shader deles; rótulo é sprite)
  if ((mat as { isShaderMaterial?: boolean }).isShaderMaterial) return mat;
  if ((mat as { isSpriteMaterial?: boolean }).isSpriteMaterial) return mat;
  mat.userData.curvatureApplied = true;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.uniforms.uCurvatureK = curvatureUniforms.uCurvatureK;
    shader.uniforms.uCurvatureCamXZ = curvatureUniforms.uCurvatureCamXZ;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${CURVATURE_GLSL_HEAD}`)
      .replace("#include <project_vertex>", CURVATURE_GLSL_BODY);
  };
  mat.customProgramCacheKey = () => `curvatura8|${prevKey ? prevKey() : ""}`;
  mat.needsUpdate = true; // material já renderizado recompila com a queda
  return mat;
}


// ------------------------------------------- degradê do solo p/ o horizonte
/** O quadrado que o Chris viu a 23 mil pés NÃO era o plano do mar (esse
 *  já é disco com fade): era a BORDA QUADRADA da área de tiles do
 *  terreno. Em altitude o fog afina (airlight da camada baixa) e o
 *  satélite opaco terminava de repente contra o disco do horizonte,
 *  que usa um piso de haze por visibilidade — duas cores, uma reta.
 *  Correção: o solo (tiles + procedural) desvanece RADIALMENTE p/ a
 *  cor EXATA do disco na mesma distância (mesma base, mesmo fog, mesma
 *  curva, mesmo glint, mesmo tonemap), terminando ANTES da menor
 *  distância possível até a borda quadrada dos tiles. Não existe
 *  borda p/ ver: o terreno vira horizonte em degradê, em qualquer
 *  altitude, com ou sem curvatura (desligada, a base vira a cor do
 *  fog/fundo e o quadrado some do mesmo jeito). */
export function groundHorizonFade(distM: number, startM: number, endM: number): number {
  const t = Math.min(1, Math.max(0, (distM - startM) / Math.max(1, endM - startM)));
  return t * t * (3 - 2 * t);
}

/** Faixa do degradê do solo. No mapa, o fim fica a 92% da menor
 *  distância da aeronave até a borda da área de tiles (anel z10:
 *  2 tiles z10 = S/512; S encolhe com a latitude, a faixa acompanha),
 *  com teto de 66 km p/ não lavar o detalhe perto do equador. No
 *  procedural o plano tem 60 km (borda a 30 km do centro). */
export function horizonFadeRange(scaleM: number, procedural: boolean): { startM: number; endM: number } {
  if (procedural) return { startM: 15000, endM: 28500 };
  const endM = Math.min(66000, Math.max(16000, (scaleM / 512) * 0.92));
  return { startM: endM * 0.55, endM };
}

export const horizonFadeUniforms = {
  uHorizonBase: { value: new THREE.Color(0x1d4a63) },
  uHorizonFog: { value: new THREE.Color(0xa9c1d9) },
  uHorizonSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uHorizonGlint: { value: 0 },
  uHorizonHazeDist: { value: 65000 },
  uHorizonFogDensity: { value: 0.00003 },
  uHorizonCamXZ: { value: new THREE.Vector2(0, 0) },
  uHorizonCamY: { value: 0 },
  uHorizonFadeStart: { value: 36000 },
  uHorizonFadeEnd: { value: 66000 },
};

/** Aparência compartilhada disco+degradê do solo (world.ts chama a
 *  cada quadro DEPOIS de fechar fog/cor do quadro — mesma cor nos
 *  dois, sem atraso de um quadro). */
export function setHorizonFadeAppearance(o: {
  base: THREE.Color; fog: THREE.Color; sunDir: THREE.Vector3;
  glint: number; hazeDistM: number; fogDensity: number;
  camX: number; camZ: number; camY?: number; fadeStartM: number; fadeEndM: number;
}) {
  (horizonFadeUniforms.uHorizonBase.value as THREE.Color).copy(o.base);
  (horizonFadeUniforms.uHorizonFog.value as THREE.Color).copy(o.fog);
  (horizonFadeUniforms.uHorizonSunDir.value as THREE.Vector3).copy(o.sunDir);
  horizonFadeUniforms.uHorizonGlint.value = o.glint;
  horizonFadeUniforms.uHorizonHazeDist.value = Math.max(8000, o.hazeDistM);
  horizonFadeUniforms.uHorizonFogDensity.value = Math.max(0, o.fogDensity);
  horizonFadeUniforms.uHorizonCamXZ.value.set(o.camX, o.camZ);
  horizonFadeUniforms.uHorizonCamY.value = o.camY ?? 0;
  horizonFadeUniforms.uHorizonFadeStart.value = o.fadeStartM;
  horizonFadeUniforms.uHorizonFadeEnd.value = Math.max(o.fadeStartM + 1000, o.fadeEndM);
}

/** Aplica o degradê radial do solo a um material padrão (tiles do
 *  terreno, plano procedural, decks). Encadeia onBeforeCompile
 *  anterior; combine com applyCurvature por fora:
 *  applyCurvature(applyHorizonFade(mat)). Idempotente. */
export function applyHorizonFade<T extends THREE.Material>(mat: T): T {
  if (mat.userData.horizonFadeApplied) return mat;
  if ((mat as { isShaderMaterial?: boolean }).isShaderMaterial) return mat;
  if ((mat as { isSpriteMaterial?: boolean }).isSpriteMaterial) return mat;
  mat.userData.horizonFadeApplied = true;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    Object.assign(shader.uniforms, horizonFadeUniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHorizonWorld;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vHorizonWorld = (modelMatrix *
          #ifdef USE_INSTANCING
            instanceMatrix *
          #endif
          vec4(transformed, 1.0)).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec3 vHorizonWorld;
        uniform vec3 uHorizonBase;
        uniform vec3 uHorizonFog;
        uniform vec3 uHorizonSunDir;
        uniform float uHorizonGlint;
        uniform float uHorizonHazeDist;
        uniform float uHorizonFogDensity;
        uniform vec2 uHorizonCamXZ;
        uniform float uHorizonCamY;
        uniform float uHorizonFadeStart;
        uniform float uHorizonFadeEnd;`)
      .replace("#include <fog_fragment>", `#include <fog_fragment>
        {
          float horizonDist = length(vHorizonWorld.xz - uHorizonCamXZ);
          float horizonFade = smoothstep(uHorizonFadeStart, uHorizonFadeEnd, horizonDist);
          // PERSPECTIVA AÉREA do chão: tile é detalhe, nunca geometria
          // aparente — com altitude/distância o contraste dos tiles
          // (placeholder, emenda de LOD, linha de montagem, quadradão)
          // dissolve p/ a cor contínua do horizonte. Perto/baixo o
          // detalhe fica intacto.
          float aerialAlt = smoothstep(1200.0, 9000.0, uHorizonCamY);
          float aerialDist = smoothstep(5000.0, 42000.0, horizonDist);
          float aerial = max(aerialAlt * aerialDist * 0.72, aerialDist * 0.22);
          if (horizonFade > 0.001 || aerial > 0.001) {
            // cor EXATA do disco do horizonte nesta distância
            float fogF = 1.0 - exp(-pow(uHorizonFogDensity * horizonDist, 2.0));
            float haze = max(fogF, 1.0 - exp(-horizonDist / uHorizonHazeDist));
            vec3 discCol = mix(uHorizonBase, uHorizonFog, clamp(haze, 0.0, 1.0));
            if (uHorizonGlint > 0.003) {
              vec3 viewDir = normalize(cameraPosition - vHorizonWorld);
              vec3 hv = normalize(viewDir + uHorizonSunDir);
              float spec = pow(max(hv.y, 0.0), 90.0);
              discCol += vec3(1.0, 0.9, 0.75) * spec * uHorizonGlint * (1.0 - haze);
            }
            #ifdef TONE_MAPPING
              discCol = toneMapping(discCol);
            #endif
            discCol = linearToOutputTexel(vec4(discCol, 1.0)).rgb;
            gl_FragColor.rgb = mix(gl_FragColor.rgb, discCol, max(horizonFade, aerial));
          }
        }`);
  };
  mat.customProgramCacheKey = () => `horizonte-fade|${prevKey ? prevKey() : ""}`;
  mat.needsUpdate = true;
  return mat;
}

// ------------------------------------------------------- horizonte distante
/**
 * Disco do horizonte distante: anéis logarítmicos de 3 km a 900 km
 * centrados na câmera (segue o XZ, altura fixa no nível do mar/solo),
 * curvado pela mesma queda d²/2R. Sem ele, os tiles acabam a ~40 km e
 * o horizonte "real" (357 km a 10 km de altitude) não existe na tela.
 * A cor mistura a superfície (oceano fosco ou planície) com o airlight
 * do horizonte pela distância e recebe o glint do Sol espalhado quando
 * é mar. Desenhado logo depois do domo do céu, sem escrever
 * profundidade: terreno/prédios/nuvens desenham por cima onde existem.
 */
export class HorizonDisc {
  readonly mesh: THREE.Mesh;
  private uniforms: Record<string, THREE.IUniform>;

  constructor() {
    const SEG = 64;
    const RINGS = 34;
    const R0 = 3000;
    const R1 = 900000; // além do horizonte geométrico mesmo a 60 mil pés (~483 km): a borda do disco nunca entra na tela
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= RINGS; i++) {
      const r = R0 * (R1 / R0) ** (i / RINGS);
      for (let j = 0; j < SEG; j++) {
        const a = (j / SEG) * Math.PI * 2;
        pos.push(Math.cos(a) * r, 0, Math.sin(a) * r);
      }
    }
    for (let i = 0; i < RINGS; i++) {
      for (let j = 0; j < SEG; j++) {
        const a = i * SEG + j;
        const b = i * SEG + ((j + 1) % SEG);
        const c = (i + 1) * SEG + j;
        const d = (i + 1) * SEG + ((j + 1) % SEG);
        idx.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    this.uniforms = {
      uCurvatureK: curvatureUniforms.uCurvatureK,
      uBase: { value: new THREE.Color(0x1d4a63) },
      uFog: { value: new THREE.Color(0xa9c1d9) },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uGlint: { value: 0 },
      uHazeDist: { value: 65000 },
      uFogDensity: { value: 0.00003 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      vertexShader: /* glsl */ `
        uniform float uCurvatureK;
        varying vec3 vWorld;
        varying float vDist;
        #include <logdepthbuf_pars_vertex>
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vec2 d = wp.xz - cameraPosition.xz;
          vDist = length(d);
          wp.y -= uCurvatureK * dot(d, d) / ${(2 * EARTH_RADIUS_M).toFixed(1)};
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uBase;
        uniform vec3 uFog;
        uniform vec3 uSunDir;
        uniform float uGlint;
        uniform float uHazeDist;
        uniform float uFogDensity;
        varying vec3 vWorld;
        varying float vDist;
        #include <logdepthbuf_pars_fragment>
        void main() {
          #include <logdepthbuf_fragment>
          // airlight: a superfície distante vira a cor do horizonte.
          // MESMA curva FogExp2 da cena (1-exp(-(densidade*d)^2)): o
          // plano do mar/terreno e este disco convergem p/ a mesma cor
          // de fog na mesma distância, então não existe limite visível
          // entre eles — o fog só acaba no horizonte, em degradê. A
          // curva por visibilidade entra como piso p/ o disco sempre
          // fechar na cor do horizonte mesmo com fog ralo em altitude.
          float fogF = 1.0 - exp(-pow(uFogDensity * vDist, 2.0));
          float haze = max(fogF, 1.0 - exp(-vDist / uHazeDist));
          vec3 col = mix(uBase, uFog, clamp(haze, 0.0, 1.0));
          // glint do Sol espalhado pela ondulação (só mar): lóbulo largo,
          // sem espelho de céu — o princípio do oceano fosco do Chris
          if (uGlint > 0.003) {
            vec3 viewDir = normalize(cameraPosition - vWorld);
            vec3 n = vec3(0.0, 1.0, 0.0);
            vec3 hv = normalize(viewDir + uSunDir);
            float spec = pow(max(dot(n, hv), 0.0), 90.0);
            col += vec3(1.0, 0.9, 0.75) * spec * uGlint * (1.0 - haze);
          }
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -2;
  }

  /** Segue a câmera no XZ; `baseY` = nível do mar (costa) ou do solo. */
  update(camX: number, camZ: number, baseY: number) {
    this.mesh.position.set(camX, baseY, camZ);
  }

  setAppearance(o: {
    base: THREE.Color; fog: THREE.Color; sunDir: THREE.Vector3;
    glint: number; hazeDistM: number; fogDensity?: number;
  }) {
    (this.uniforms.uBase.value as THREE.Color).copy(o.base);
    (this.uniforms.uFog.value as THREE.Color).copy(o.fog);
    (this.uniforms.uSunDir.value as THREE.Vector3).copy(o.sunDir);
    this.uniforms.uGlint.value = o.glint;
    this.uniforms.uHazeDist.value = Math.max(8000, o.hazeDistM);
    if (o.fogDensity !== undefined) this.uniforms.uFogDensity.value = Math.max(0, o.fogDensity);
  }
}

// ----------------------------------------------------- ótica da precipitação
/**
 * Domo angular da ótica da precipitação: esfera de 1,2 km ao redor da
 * câmera (perto o bastante p/ o terreno/prédios próximos ocluírem pela
 * profundidade, longe o bastante p/ o arco fechar em círculo olhando
 * p/ baixo sobre nuvem/chuva). A cor de cada fragmento é função SÓ do
 * ângulo p/ o ponto antissolar (arco primário/secundário, banda de
 * Alexandre, fogbow, glória) e p/ o Sol (halo de 22°/46°) — espelho em
 * GLSL de horizonOptics.ts. Intensidades vêm da meteorologia/células.
 */
export class PrecipOpticsDome {
  readonly mesh: THREE.Mesh;
  private uniforms: Record<string, THREE.IUniform>;
  /** intensidades vigentes (p/ Opções/snapshot) */
  intensity: PrecipOpticsIntensity = {
    primary: 0, secondary: 0, darkBand: 0, fogbow: 0, glory: 0, halo: 0,
  };

  constructor() {
    this.uniforms = {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uPrimary: { value: 0 },
      uSecondary: { value: 0 },
      uDarkBand: { value: 0 },
      uFogbow: { value: 0 },
      uGlory: { value: 0 },
      uHalo: { value: 0 },
      uBowGain: { value: 1 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      fog: false,
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        #include <logdepthbuf_pars_vertex>
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform float uPrimary;
        uniform float uSecondary;
        uniform float uDarkBand;
        uniform float uFogbow;
        uniform float uGlory;
        uniform float uHalo;
        uniform float uBowGain;
        varying vec3 vWorld;
        #include <logdepthbuf_pars_fragment>
        // espelho de spectrumRgb (horizonOptics.ts): gradiente contínuo
        // violeta→anil→azul→verde→amarelo→laranja→vermelho (0→1)
        vec3 spectrum(float t) {
          float x = clamp(t, 0.0, 1.0);
          vec3 c0; vec3 c1; float x0; float x1;
          if (x < 0.14)      { x0 = 0.00; x1 = 0.14; c0 = vec3(0.42, 0.10, 0.85); c1 = vec3(0.25, 0.12, 0.90); }
          else if (x < 0.30) { x0 = 0.14; x1 = 0.30; c0 = vec3(0.25, 0.12, 0.90); c1 = vec3(0.05, 0.35, 1.00); }
          else if (x < 0.48) { x0 = 0.30; x1 = 0.48; c0 = vec3(0.05, 0.35, 1.00); c1 = vec3(0.05, 0.85, 0.35); }
          else if (x < 0.64) { x0 = 0.48; x1 = 0.64; c0 = vec3(0.05, 0.85, 0.35); c1 = vec3(0.95, 0.90, 0.10); }
          else if (x < 0.80) { x0 = 0.64; x1 = 0.80; c0 = vec3(0.95, 0.90, 0.10); c1 = vec3(1.00, 0.48, 0.05); }
          else               { x0 = 0.80; x1 = 1.00; c0 = vec3(1.00, 0.48, 0.05); c1 = vec3(1.00, 0.06, 0.03); }
          float u = (x - x0) / max(x1 - x0, 1e-5);
          float k = u * u * (3.0 - 2.0 * u);
          return mix(c0, c1, k);
        }
        void main() {
          #include <logdepthbuf_fragment>
          vec3 dir = normalize(vWorld - cameraPosition);
          float anti = degrees(acos(clamp(dot(dir, -uSunDir), -1.0, 1.0)));
          float sunAng = degrees(acos(clamp(dot(dir, uSunDir), -1.0, 1.0)));
          vec3 col = vec3(0.0);
          float alpha = 0.0;

          // banda escura de Alexandre (42,4–50,4°): céu mais escuro entre
          // os arcos — desenhada primeiro, os arcos pintam por cima
          if (uDarkBand > 0.003) {
            float band = smoothstep(42.4, 43.6, anti) * (1.0 - smoothstep(49.2, 50.4, anti));
            float a = band * uDarkBand * 0.16 * min(uBowGain, 1.0);
            col = mix(col, vec3(0.10, 0.13, 0.18), a / max(alpha + a, 1e-4));
            alpha += a;
          }
          // arco primário 40,6–42,4° (violeta dentro, vermelho fora) +
          // franjas supranumerárias pastel logo por dentro
          if (uPrimary > 0.003 && anti > 38.0 && anti < 43.2) {
            float t = (anti - 40.6) / 1.8;
            float prof = (anti >= 40.6 && anti <= 42.4)
              ? pow(sin(3.14159 * clamp(t, 0.0, 1.0)), 0.75)
              : 0.22 * exp(-(40.6 - anti) / 0.9) * (0.5 + 0.5 * cos((40.6 - anti) * 9.0));
            vec3 c = spectrum(anti >= 40.6 ? t : 0.25 + 0.2 * sin((40.6 - anti) * 4.5));
            float a = prof * uPrimary * 0.42 * uBowGain;
            col = mix(col, c, a / max(alpha + a, 1e-4));
            alpha += a;
          }
          // arco secundário 50,4–53,6°: cores invertidas, ~1/3 da força
          if (uSecondary > 0.003 && anti > 50.0 && anti < 54.0) {
            float t = (anti - 50.4) / 3.2;
            float prof = (anti >= 50.4 && anti <= 53.6)
              ? 0.30 * pow(sin(3.14159 * clamp(t, 0.0, 1.0)), 0.8)
              : 0.0;
            float a = prof * uSecondary * 0.42 * uBowGain;
            col = mix(col, spectrum(1.0 - t), a / max(alpha + a, 1e-4));
            alpha += a;
          }
          // fogbow: arco branco e largo (~40° ± 5°) da névoa
          if (uFogbow > 0.003) {
            float prof = exp(-pow((anti - 40.0) / 5.0, 2.0));
            float a = prof * uFogbow * 0.30;
            col = mix(col, vec3(0.96, 0.97, 1.0), a / max(alpha + a, 1e-4));
            alpha += a;
          }
          // glória: anéis coloridos ao redor da sombra da aeronave no
          // ponto antissolar (vermelho por fora de cada anel) + miolo escuro
          if (uGlory > 0.003 && anti < 9.0) {
            float rings = 0.5 + 0.5 * cos(anti * 4.2);
            float fall = exp(-anti / 3.6);
            vec3 c = spectrum(fract(anti / 1.5));
            float a = (0.25 + 0.75 * rings) * fall * uGlory * 0.38;
            col = mix(col, c, a / max(alpha + a, 1e-4));
            alpha += a;
            float spot = exp(-pow(anti / 0.55, 2.0)) * uGlory * 0.30;
            col = mix(col, vec3(0.05, 0.06, 0.08), spot / max(alpha + spot, 1e-4));
            alpha += spot;
          }
          // halo de cristal de gelo: anel de 22° (borda interna vermelha)
          // e o de 46°, bem mais fraco
          if (uHalo > 0.003) {
            float prof22 = exp(-pow((sunAng - 22.0) / 0.85, 2.0));
            vec3 c22 = mix(vec3(1.0, 0.45, 0.30), vec3(0.95, 0.97, 1.0),
                           clamp((sunAng - 21.2) / 1.4, 0.0, 1.0));
            float a22 = prof22 * uHalo * 0.30;
            col = mix(col, c22, a22 / max(alpha + a22, 1e-4));
            alpha += a22;
            float prof46 = exp(-pow((sunAng - 46.0) / 1.6, 2.0));
            float a46 = prof46 * uHalo * 0.09;
            col = mix(col, vec3(0.95, 0.96, 1.0), a46 / max(alpha + a46, 1e-4));
            alpha += a46;
          }
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.85));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1200, 48, 24), mat);
    this.mesh.frustumCulled = false;
    // depois do oceano (1) e antes das nuvens (7/8): a nuvem na frente
    // cobre o arco, o arco cobre o terreno distante e fecha o círculo
    // sobre a nuvem/chuva abaixo
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
  }

  /** Intensidade configurável do arco (Opções, 0–2; 1 = cálculo). */
  setBowGain(gain: number) {
    this.uniforms.uBowGain.value = Math.max(0, Math.min(2, gain));
  }

  /** Atualiza Sol + intensidades; some de vez quando tudo é ~0. */
  setState(sunDir: THREE.Vector3, inten: PrecipOpticsIntensity, enabled: boolean) {
    this.intensity = inten;
    (this.uniforms.uSunDir.value as THREE.Vector3).copy(sunDir);
    this.uniforms.uPrimary.value = inten.primary;
    this.uniforms.uSecondary.value = inten.secondary;
    this.uniforms.uDarkBand.value = inten.darkBand;
    this.uniforms.uFogbow.value = inten.fogbow;
    this.uniforms.uGlory.value = inten.glory;
    this.uniforms.uHalo.value = inten.halo;
    const any = Math.max(
      inten.primary, inten.fogbow, inten.glory, inten.halo,
    ) > 0.01;
    this.mesh.visible = enabled && any;
  }

  followCamera(cam: THREE.Vector3) {
    this.mesh.position.copy(cam);
  }
}
