import * as THREE from "three";
import { pullOffset } from "../lib/depthMode";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { AIRPORTS, NEARBY_AIRPORT_RADIUS_M, type Airport } from "./airports";
import type { GeoFrame } from "./geo";
import { groundHeight, type FlatZone, type Terrain, type Quality } from "./terrain";
import { NightLights } from "./nightLights";
import { apronFloodlights } from "./apronFloodlights";
import type { DamageRegistry, Damageable, Team } from "./damage";
import { type FX } from "./fx";
import { CloudField } from "./clouds";
import { CloudShadowRain } from "./cloudShadowRain";
import { aboveCloudK } from "./cloudModel";
import { byId } from "./aircraft";
import { buildAircraft } from "./models";
import type { Scars } from "./scars";
import { solarPosition, sunVec, type Weather } from "./weather";
import { MeteorLayer, NightSky, SatelliteLayer, SkyDome } from "./skyRender";
import {
  moonBrightLimbAngle, moonlightFactor, moonPhaseName, moonPosition, sunPosition,
} from "./astro";
import {
  atmosphereParamsFromWeather, celestialTransmittance, fogExp2Density,
  linkeTurbidity, mieBetaSurface, relativeDensity, skyRadiance, sunColorLut,
  type AtmosphereParams, type Rgb,
} from "./atmosphere";
import {
  applyCurvature, HorizonDisc, PrecipOpticsDome, horizonFadeRange,
  setCurvature as setCurvatureUniform, setHorizonFadeAppearance,
} from "./horizonRender";
import {
  horizonDipDeg, horizonDistanceM, precipOpticsIntensity, rainAhead01,
} from "./horizonOptics";
import {
  DEFAULT_OCEAN_MODE, OCEAN_EDGE_FADE_END_M, OCEAN_EDGE_FADE_START_M,
  OCEAN_NORMAL_REPEAT, OCEAN_PLANE_RADIUS_M, OCEAN_SNAP_M,
  oceanMaterialParams, sanitizeOceanMode, type OceanMode,
} from "./ocean";

export type TimeOfDay = "day" | "sunset" | "night";

export interface RunwayW {
  leId: string; heId: string; lx: number; lz: number; hx: number; hz: number;
  cx: number; cz: number; len: number; wid: number; ux: number; uz: number; rotY: number;
}

export interface Layout {
  runways: RunwayW[];
  active: RunwayW;
  activeIdent: string;
  thr: THREE.Vector3;
  dir: THREE.Vector3; // sentido de pouso/decolagem
  right: THREE.Vector3;
  spawn: THREE.Vector3;
  spawnRotY: number;
  apron: THREE.Vector3;
  out: THREE.Vector3; // da pista para o pátio
  tower: THREE.Vector3; // olho do controlador
  papi: THREE.Vector3;
}

export function computeLayout(ap: Airport, ident: string, frame: GeoFrame): Layout {
  const runways: RunwayW[] = ap.runways.map((r) => {
    const a = frame.toWorld(r.le.lat, r.le.lon), b = frame.toWorld(r.he.lat, r.he.lon);
    const dx = b.x - a.x, dz = b.z - a.z, lenC = Math.hypot(dx, dz);
    const ux = dx / lenC, uz = dz / lenC;
    const cx = (a.x + b.x) / 2, cz = (a.z + b.z) / 2;
    // algumas bases marcam cabeceiras deslocadas: usa o comprimento publicado do pavimento
    const len = Math.max(lenC, r.lengthM);
    return {
      leId: r.le.ident, heId: r.he.ident, lx: cx - (ux * len) / 2, lz: cz - (uz * len) / 2, hx: cx + (ux * len) / 2, hz: cz + (uz * len) / 2,
      cx, cz, len, wid: r.widthM, ux, uz, rotY: Math.atan2(-uz, ux),
    };
  });
  const active = runways.find((r) => r.leId === ident || r.heId === ident) ?? runways[0];
  const fromHe = active.heId === ident;
  const dir = fromHe ? new THREE.Vector3(-active.ux, 0, -active.uz) : new THREE.Vector3(active.ux, 0, active.uz);
  const thr = fromHe ? new THREE.Vector3(active.hx, 0, active.hz) : new THREE.Vector3(active.lx, 0, active.lz);
  const right = new THREE.Vector3(-dir.z, 0, dir.x);
  const out = right.clone().multiplyScalar(ap.terminalSide);
  const center = new THREE.Vector3(active.cx, 0, active.cz);
  return {
    runways, active, activeIdent: fromHe ? active.heId : active.leId, thr, dir, right,
    spawn: thr.clone().addScaledVector(dir, 140), spawnRotY: Math.atan2(-dir.x, -dir.z),
    apron: center.clone().addScaledVector(out, active.wid / 2 + 300), out, tower: center.clone(),
    papi: thr.clone().addScaledVector(dir, 300).addScaledVector(right, -(active.wid / 2 + 15)),
  };
}

export function flatZones(l: Layout): FlatZone[] {
  return l.runways.map((r) => ({ cx: r.cx, cz: r.cz, ux: r.ux, uz: r.uz, halfLen: r.len / 2 + 300, halfWid: r.wid / 2 + 480 }));
}

export function insideRunway(l: Layout, x: number, z: number, margin: number): RunwayW | null {
  for (const r of l.runways) {
    const dx = x - r.cx, dz = z - r.cz;
    if (Math.abs(dx * r.ux + dz * r.uz) < r.len / 2 + margin && Math.abs(-dx * r.uz + dz * r.ux) < r.wid / 2 + margin) return r;
  }
  return null;
}

/** pátio/torre em área livre (fora de pistas e da água) */
export function placeFacilities(l: Layout, terrain: Terrain, side: 1 | -1) {
  const center = new THREE.Vector3(l.active.cx, 0, l.active.cz);
  for (const s of [side, -side]) {
    const out = l.right.clone().multiplyScalar(s);
    for (const d of [300, 420, 560, 720, 900, 1100]) {
      for (const along of [0, -0.18, 0.18, -0.32, 0.32]) {
        const p = center.clone().addScaledVector(out, l.active.wid / 2 + d).addScaledVector(l.dir, along * l.active.len);
        let ok = true;
        for (const [a, o] of [[0, 0], [-260, 0], [260, 0], [0, 190], [-220, 190], [330, 150], [0, -50]]) {
          const q = p.clone().addScaledVector(l.dir, a).addScaledVector(out, o);
          if (insideRunway(l, q.x, q.z, 80) || terrain.isWaterRaw(q.x, q.z)) {
            ok = false;
            break;
          }
        }
        if (ok) {
          l.apron.copy(p);
          l.out.copy(out);
          l.tower.copy(p).addScaledVector(l.dir, 120).addScaledVector(out, 130);
          return;
        }
      }
    }
  }
  l.tower.copy(l.apron).addScaledVector(l.dir, 120).addScaledVector(l.out, 130);
}

export interface World {
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  lightDir: THREE.Vector3;
  layout: Layout;
  clouds: CloudField;
  state: { elev: number; dark: number; daylight: number; over: number; baseFogDensity: number; baseFogColor: THREE.Color };
  towerAlive: () => boolean;
  /** terminal/hangares procedurais de reserva (Santos Dumont): visíveis
   *  desde o primeiro quadro; escondem quando o OSM detalhado chega */
  setAirportFallbackVisible(on: boolean): void;
  setEnvironment(date: Date, wx: Weather): void;
  setGlare(k: number): void;
  /** Atmosfera física (etapa 4): Sol/céu/airlight/extinção calculados;
   *  desligado volta exatamente ao céu/fog clássicos (A/B de FPS). */
  setPhysicalAtmosphere(on: boolean): void;
  /** Céu vivo (etapa 7): relógio astronômico (UTC da simulação) +
   *  observador como âncora única de Sol/Lua/planetas/estrelas e Lua
   *  física (posição/fase/terminador/luar). Desligado volta ao céu
   *  clássico exato (ancorado no aeroporto, Lua cheia fictícia oposta
   *  ao Sol) p/ A/B. */
  setLivingSky(on: boolean): void;
  /** Satélites reais (etapa 7): TLE do CelesTrak via /api/satellites,
   *  propagação Kepler+J2, sombra da Terra e extinção. Busca preguiçosa
   *  só à noite/crepúsculo. Desligado = sem busca e sem pontos. */
  setRealSatellites(on: boolean): void;
  /** Meteoros (efemérides): chuvas anuais nas datas reais (Perseidas,
   *  Geminídeas...) pelo radiante/altura, esporádicos e bólido
   *  ocasional verde-azulado c/ rastro persistente; taxa visível por
   *  escuridão/nuvens/Lua/poluíção luminosa estimada. intensity
   *  multiplica a taxa real (1 = efeméride). Desligado = sem pontos. */
  setMeteors(on: boolean, intensity: number): void;
  /** Intensidade configurável do arco-íris (0–2; 1 = cálculo físico
   *  da dispersão: vermelho fora, violeta dentro, secundário
   *  invertido e fraco). */
  setRainbowGain(gain: number): void;
  /** Curvatura real do horizonte (etapa 8): terreno/oceano/nuvens/
   *  prédios descem d²/2R no render (física local plana) + disco do
   *  horizonte distante até ~420 km. Desligado = plano clássico. */
  setHorizonCurvature(on: boolean): void;
  /** Ótica da precipitação (etapa 8): arco primário/secundário, banda
   *  de Alexandre, glória, fogbow e halo de gelo como função angular
   *  da meteorologia/células. Desligado = sem domo (A/B de FPS). */
  setPrecipOptics(on: boolean): void;
  /** Sombra de nuvem + chuva localizada (etapa 9): sombra projetada
   *  no solo ao longo do Sol e cortina de precipitação por célula
   *  (virga/cisalhamento/tipo), do mesmo campo das nuvens/radar.
   *  Desligado = sem sombra/cortina e chuva regional clássica. */
  setCloudShadowRain(on: boolean): void;
  /** Contagens p/ Opções/snapshot (sombras e cortinas ativas). */
  shadowRainState(): { shadows: number; curtains: number };
  /** Estado p/ Opções/snapshot: dip/distância do horizonte e ótica. */
  horizonState(): {
    dipDeg: number; distanceKm: number;
    primary: number; glory: number; fogbow: number; halo: number;
  };
  /** Posição do observador (aeronave/ADS-B acompanhado/torre): âncora
   *  do céu vivo e dos satélites, como já é da meteorologia (etapa 4). */
  setObserver(lat: number, lon: number, altMslM: number): void;
  /** Escala dinâmica de resolução (fração do teto do preset): tamanho
      dos pontos de estrelas/satélites/meteoros acompanha o buffer. */
  setRenderScale(fraction: number): void;
  /** Estado do céu p/ Opções/snapshot: fase da Lua e satélites visíveis. */
  skyState(): { moonIllum: number; moonAltDeg: number; moonPhase: string; satellitesVisible: number; satellitesLoaded: number; meteorSummary: string; meteorsPerHour: number };
  /** Estado p/ extinção de aeronaves/luzes no motor (params + altitude do observador). */
  atmosphereState(): { on: boolean; params: AtmosphereParams; observerAltMslM: number };
  /** Ajusta a altura do plano do oceano acima de seaY (metros). */
  setOceanOffset(m: number): void;
  setWaterPolygonOffset(on: boolean): void;
  /** Oceano A/B (proposta 27/12): realista (padrão, fosco + cor por
   *  costa + glint espalhado) / fosco (etapa 8) / espelho (clássico) /
   *  satelite (sem plano). Trocável em voo, sem reiniciar. */
  setOceanMode(mode: OceanMode): void;
  oceanState(): { mode: OceanMode };
  /** Reposiciona a luz solar ancorada no jogador com SNAP à grade de texels da
   *  shadow map — elimina o "crawling" (sombras que tremulam no solo a cada fração
   *  de texel de movimento), segunda fonte real do flickering. */
  updateShadow(anchor: THREE.Vector3): void;
  update(dt: number, t: number, camera: THREE.Camera, eye: THREE.Vector3, wind: THREE.Vector3, playerPos?: THREE.Vector3, inCloud?: number, isCB?: boolean, simMs?: number): void;
}

// ---------------------------------------------------------------- texturas
function runwayTexture(len: number, wid: number, leId: string, heId: string): THREE.CanvasTexture {
  const cw = 4096, ch = Math.max(64, Math.min(256, Math.round((cw * wid) / len) * 2));
  const cv = document.createElement("canvas");
  cv.width = cw;
  cv.height = ch;
  const c = cv.getContext("2d")!;
  c.fillStyle = "#33363b";
  c.fillRect(0, 0, cw, ch);
  for (let i = 0; i < 9000; i++) {
    const v = 40 + Math.random() * 40;
    c.fillStyle = `rgba(${v},${v},${v + 4},0.35)`;
    c.fillRect(Math.random() * cw, Math.random() * ch, 2, 2);
  }
  for (const base of [0, cw]) {
    for (let i = 0; i < 70; i++) {
      c.fillStyle = `rgba(12,12,12,${0.05 + Math.random() * 0.1})`;
      const x = base === 0 ? (300 + Math.random() * 700) * (cw / len) : cw - (300 + Math.random() * 700) * (cw / len);
      c.fillRect(x, ch * (0.36 + Math.random() * 0.28), (20 + Math.random() * 90) * (cw / len), ch * 0.03);
    }
  }
  const sx = cw / len, sy = ch / wid;
  c.save();
  c.scale(sx, sy);
  c.fillStyle = "#e9e9e4";
  c.fillRect(0, 1.2, len, 0.9);
  c.fillRect(0, wid - 2.1, len, 0.9);
  for (let a = 80; a < len - 100; a += 50) c.fillRect(a, wid / 2 - 0.45, 30, 0.9);
  const stripes = wid >= 55 ? 16 : wid >= 44 ? 12 : wid >= 29 ? 8 : 6;
  const span = stripes * 3.6;
  for (const end of [0, 1]) {
    for (let i = 0; i < stripes; i++) {
      const cpos = wid / 2 - span / 2 + i * 3.6 + (i >= stripes / 2 ? 1.8 : 0) - 0.9;
      const a0 = end === 0 ? 6 : len - 36;
      c.fillRect(a0, cpos, 30, 1.8);
    }
    for (const dist of [150, 450, 600]) {
      const a0 = end === 0 ? dist : len - dist - 22.5;
      for (const sd of [-1, 1]) for (let k = 0; k < (dist === 150 ? 3 : 2); k++) c.fillRect(a0, wid / 2 + sd * (6 + k * 3.2) - 0.9, 22.5, 1.8);
    }
    const aimA = end === 0 ? 300 : len - 345;
    for (const sd of [-1, 1]) c.fillRect(aimA, wid / 2 + sd * Math.min(wid * 0.24, 11) - 3, 45, 6);
  }
  const drawId = (id: string, a: number, rot: number) => {
    const num = id.replace(/[LCRG]/g, "").padStart(2, "0");
    const letter = id.replace(/[0-9]/g, "");
    c.save();
    c.translate(a, wid / 2);
    c.rotate(rot);
    c.scale(0.62, 1);
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.font = "bold 18px sans-serif";
    c.fillText(num, 0, letter ? -10 : 0);
    if (letter) c.fillText(letter, 0, 11);
    c.restore();
  };
  drawId(leId, 64, Math.PI / 2);
  drawId(heId, len - 64, -Math.PI / 2);
  c.restore();
  const tex = new THREE.CanvasTexture(cv);
  tex.anisotropy = 16;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function waterNormalTexture(): THREE.CanvasTexture {
  const s = 256, cv = document.createElement("canvas");
  cv.width = cv.height = s;
  const c = cv.getContext("2d")!;
  const img = c.createImageData(s, s);
  const h = (x: number, y: number) => {
    const u = (x / s) * Math.PI * 2, v = (y / s) * Math.PI * 2;
    return Math.sin(u * 3 + v * 2) * 0.5 + Math.sin(u * 7 - v * 5) * 0.25 + Math.sin(u * 13 + v * 11) * 0.12 + Math.sin(-u * 5 + v * 9) * 0.2;
  };
  for (let y = 0; y < s; y++)
    for (let x = 0; x < s; x++) {
      const dx = h(x + 1, y) - h(x - 1, y), dy = h(x, y + 1) - h(x, y - 1);
      const n = new THREE.Vector3(-dx * 2, -dy * 2, 1).normalize();
      const i = (y * s + x) * 4;
      img.data[i] = (n.x * 0.5 + 0.5) * 255;
      img.data[i + 1] = (n.y * 0.5 + 0.5) * 255;
      img.data[i + 2] = (n.z * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  c.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mixC = (a: number, b: number, t: number) => new THREE.Color(a).lerp(new THREE.Color(b), t);

// ---------------------------------------------------------------- construção
export function buildWorld(c: {
  scene: THREE.Scene; renderer: THREE.WebGLRenderer; airport: Airport; layout: Layout; terrain: Terrain;
  quality: Quality; registry: DamageRegistry; fx: FX; scars: Scars; wx: Weather;
}): World {
  const { scene, renderer, layout: L, terrain, quality, registry, fx, scars, wx: wx0 } = c;
  const ap = c.airport;
  const gy = (x: number, z: number) => groundHeight(x, z);
  const lightDir = new THREE.Vector3(0.3, 1, 0.2).normalize();
  const sunDir = new THREE.Vector3(0, 1, 0), moonDir = new THREE.Vector3(0, 1, 0);
  const st = { elev: 30, dark: 0, daylight: 1, over: 0, baseFogDensity: 0.00003, baseFogColor: new THREE.Color(0xa9c1d9) };

  // ---- domo de céu dinâmico (shader por direção/Sol/altitude, sem textura
  // fixa) + céu físico só p/ reflexos PMREM (não aparece na tela)
  const skyDome = new SkyDome();
  scene.add(skyDome.mesh);
  const sky2 = new Sky();
  sky2.scale.setScalar(1000);
  const envScene = new THREE.Scene();
  envScene.add(sky2);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT: THREE.WebGLRenderTarget | null = null;
  scene.fog = new THREE.FogExp2(0xa9c1d9, 0.00003);
  scene.background = new THREE.Color(0xa9c1d9);

  const hemi = new THREE.HemisphereLight(0xbcd6f2, 0x5a5640, 0.4);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1db, 2);
  sun.castShadow = quality !== "low";
  const sm = quality === "high" ? 4096 : 2048;
  sun.shadow.mapSize.set(sm, sm);
  const sc = sun.shadow.camera;
  sc.left = -700; sc.right = 700; sc.top = 700; sc.bottom = -700; sc.near = 10; sc.far = 7000;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.8;
  scene.add(sun, sun.target);

  // Domo de céu encoberto (cinza) p/ dias nublados/chuvosos. Shader com
  // fade vertical perto do horizonte: o hemisfério chapado cortava
  // abruptamente contra a faixa azul do horizonte (bug do Chris acima
  // da tempestade: faixa azul -> domo cinza, com lua/estrelas visíveis).
  const overMat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0x9aa3ab) },
      uOpacity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec3 vDir;
      void main() {
        float up = clamp(normalize(vDir).y, 0.0, 1.0);
        // some no horizonte, cheio só bem acima dele: transição longa
        float fade = smoothstep(0.0, 0.38, up);
        // leve clareamento perto do horizonte, como nuvem real iluminada
        vec3 col = uColor * (0.92 + 0.16 * (1.0 - up));
        gl_FragColor = vec4(col, uOpacity * fade);
      }`,
    side: THREE.BackSide, transparent: true, depthWrite: false, fog: false,
  });
  const overDome = new THREE.Mesh(
    new THREE.SphereGeometry(36000, 24, 12, 0, Math.PI * 2, 0, Math.PI),
    overMat,
  );
  overDome.renderOrder = -1;
  scene.add(overDome);

  // estrelas reais + planetas (céu da data/hora/local da simulação) e lua
  const nightGroup = new THREE.Group();
  const nightSky = new NightSky(quality);
  nightGroup.add(nightSky.points, nightSky.planetPoints);
  // Lua (etapa 7): disco desenhado em canvas pela FASE — terminador é a
  // elipse da geometria Sol–Terra–Lua (semicírculo do limbo claro +
  // semielipse do terminador, raio x = R·|2k−1|); o sprite gira p/ o
  // limbo claro apontar p/ o Sol (moonBrightLimbAngle), então crescente
  // no hemisfério sul deita ao contrário do norte sem caso especial.
  // illum=null desenha a Lua cheia clássica (céu clássico, A/B exato).
  // Redesenha só quando a fração iluminada muda de verdade.
  const moonCanvas = document.createElement("canvas");
  moonCanvas.width = moonCanvas.height = 256;
  const moonTex = new THREE.CanvasTexture(moonCanvas);
  let moonDrawnIllum = -2; // -1 = clássica; 0..1 = fase física
  function drawMoonDisc(illum: number | null) {
    const key = illum === null ? -1 : illum;
    if (Math.abs(key - moonDrawnIllum) < 0.003) return;
    moonDrawnIllum = key;
    const cx = moonCanvas.getContext("2d")!;
    const C = 128, R = 76;
    cx.clearRect(0, 0, 256, 256);
    // halo atmosférico suave, proporcional à luz da fase
    const haloK = illum === null ? 1 : 0.25 + 0.75 * illum;
    const halo = cx.createRadialGradient(C, C, R * 0.8, C, C, 128);
    halo.addColorStop(0, `rgba(205,215,245,${0.34 * haloK})`);
    halo.addColorStop(0.55, `rgba(170,190,235,${0.13 * haloK})`);
    halo.addColorStop(1, "rgba(160,180,255,0)");
    cx.fillStyle = halo;
    cx.fillRect(0, 0, 256, 256);
    // lado escuro: luz da Terra (earthshine) bem fraca, só p/ ler o disco
    cx.beginPath();
    cx.arc(C, C, R, 0, Math.PI * 2);
    cx.fillStyle = "rgba(150,168,200,0.14)";
    cx.fill();
    // lado iluminado: limbo claro p/ +x do canvas (sprite gira p/ o Sol)
    const k = illum === null ? 1 : Math.max(0, Math.min(1, illum));
    const rx = R * Math.abs(2 * k - 1);
    cx.beginPath();
    cx.arc(C, C, R, -Math.PI / 2, Math.PI / 2, false); // semicírculo direito
    // terminador de volta: gibosa (k>½) bulge p/ a esquerda, crescente
    // (k<½) p/ a direita; k=½ é a reta do quarto, k=0/1 fecham o disco
    cx.ellipse(C, C, rx, R, 0, Math.PI / 2, k > 0.5 ? Math.PI * 1.5 : -Math.PI / 2, k <= 0.5);
    cx.closePath();
    const grad = cx.createRadialGradient(C + R * 0.35, C - R * 0.2, R * 0.15, C, C, R * 1.05);
    grad.addColorStop(0, "rgba(255,252,240,1)");
    grad.addColorStop(0.7, "rgba(242,240,228,1)");
    grad.addColorStop(1, "rgba(214,218,228,1)");
    cx.fillStyle = grad;
    cx.fill();
    // mares lunares discretos, recortados pelo terminador
    cx.save();
    cx.clip();
    cx.fillStyle = "rgba(120,128,145,0.16)";
    for (const [mx, my, mr] of [[-18, -22, 26], [22, -34, 18], [8, 14, 30], [-34, 22, 15], [38, 26, 13]] as const) {
      cx.beginPath();
      cx.ellipse(C + mx, C + my, mr, mr * 0.78, 0.4, 0, Math.PI * 2);
      cx.fill();
    }
    cx.restore();
    moonTex.needsUpdate = true;
  }
  drawMoonDisc(null);
  const moonMat = new THREE.SpriteMaterial({
    map: moonTex, fog: false, color: new THREE.Color(2.4, 2.4, 2.4),
    transparent: true, opacity: 0, depthWrite: false,
  });
  const moon = new THREE.Sprite(moonMat);
  moon.scale.setScalar(1400);
  nightGroup.add(moon);
  // satélites reais (etapa 7): pontos propagados dos TLE do CelesTrak
  const satellites = new SatelliteLayer();
  nightGroup.add(satellites.points);
  // meteoros (efemérides): chuvas/esporádicos/bólido, pool de pontos
  const meteors = new MeteorLayer();
  nightGroup.add(meteors.points);
  scene.add(nightGroup);

  // nuvens dinâmicas em múltiplas camadas + cumulonimbus
  const clouds = new CloudField(quality, wx0);
  scene.add(clouds.mesh);
  // sombra de nuvem + cortina localizada (etapa 9), mesmo campo
  const shadowRain = new CloudShadowRain();
  scene.add(shadowRain.group);

  // horizonte distante + ótica da precipitação (etapa 8)
  const horizonDisc = new HorizonDisc();
  scene.add(horizonDisc.mesh);
  const opticsDome = new PrecipOpticsDome();
  scene.add(opticsDome.mesh);

  // água
  // Oceano A/B (proposta de 27/12/2026, pedido do Chris): de aeronave o
  // mar NÃO reflete o céu como espelho — é superfície fosca que espalha
  // a luz, cor da água por profundidade/distância da costa e, no
  // máximo, brilho do Sol espalhado pelas ondulações. Quatro modos nas
  // Opções, trocáveis em voo (src/sim/ocean.ts tem os parâmetros/curvas
  // puros que o GLSL abaixo espelha):
  //  - realista (padrão): shader sobre o MeshStandardMaterial — alfa/cor
  //    pela máscara de oceano do terreno (raso transparente mostrando a
  //    areia/satélite, fundo escuro quase opaco, some sobre terra sem
  //    invadir a praia), espuma fina na linha de contato, ondulações
  //    procedurais em duas escalas rolando em sentidos opostos
  //    quebrando o glint, Fresnel de céu só de raspão, detalhe some com
  //    a distância (de altitude é variação ampla de tom);
  //  - fosco: plano da etapa 8 (roughness 0,45, opacity 0,42);
  //  - espelho: clássico pré-etapa 8 (roughness 0,07 — a placa polida);
  //  - satelite: sem plano, a água é a textura dos tiles (o disco do
  //    horizonte distante continua fechando o fundo).
  // Lagos mantêm o material clássico. Curvatura do horizonte (etapa 8)
  // vale p/ todos os modos (applyCurvature encadeia o shader realista).
  const waterMats: THREE.MeshStandardMaterial[] = [];
  const waterNormals: THREE.Texture[] = [];
  const waterMat = (opacity: number, repeat: number, matte = false, edgeFade = false) => {
    // textura própria por material: o repeat é da textura, e compartilhar
    // fazia o último material (lagos) mandar no período do oceano
    const normal = waterNormalTexture();
    normal.repeat.set(repeat, repeat);
    waterNormals.push(normal);
    const m = new THREE.MeshStandardMaterial({
      color: 0x1d4a63,
      roughness: matte ? 0.45 : 0.07,
      metalness: matte ? 0 : 0.1,
      envMapIntensity: matte ? 0.2 : 1,
      normalMap: normal,
      normalScale: new THREE.Vector2(matte ? 0.55 : 0.35, matte ? 0.55 : 0.35),
      transparent: opacity < 1 || edgeFade, opacity, depthWrite: opacity >= 1 && !edgeFade,
      // sem polygonOffset por padrão: a separação agora é geométrica (fundo do
      // mar em rampa a partir de -3 m e terra >= +1,5 m); o offset negativo
      // fazia a água "invadir" praias. Continua disponível nas Opções.
      polygonOffset: false, polygonOffsetFactor: pullOffset(4), polygonOffsetUnits: pullOffset(4),
    });
    if (edgeFade) {
      // alfa some em degradê radial longo antes da borda do disco do
      // plano (espelho de oceanEdgeFade em ocean.ts): nenhuma borda
      // reta/visível contra o disco do horizonte, em nenhum modo
      m.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec2 vOceanEdgeLocal;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvOceanEdgeLocal = position.xz;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nvarying vec2 vOceanEdgeLocal;")
          .replace("#include <color_fragment>", `#include <color_fragment>
            diffuseColor.a *= 1.0 - smoothstep(${OCEAN_EDGE_FADE_START_M.toFixed(1)}, ${OCEAN_EDGE_FADE_END_M.toFixed(1)}, length(vOceanEdgeLocal));`);
      };
      m.customProgramCacheKey = () => "oceano-borda-fade";
    }
    waterMats.push(m);
    return applyCurvature(m);
  };

  // ---- shader do oceano realista (uniforms compartilhados, 1 material)
  const oceanMaskTex = new THREE.DataTexture(
    new Uint8Array([255, 255, 0, 255]), 1, 1, THREE.RGBAFormat,
  );
  oceanMaskTex.magFilter = THREE.LinearFilter;
  oceanMaskTex.minFilter = THREE.LinearFilter;
  oceanMaskTex.wrapS = oceanMaskTex.wrapT = THREE.ClampToEdgeWrapping;
  oceanMaskTex.needsUpdate = true;
  const oceanUniforms = {
    uOceanTime: { value: 0 },
    uOceanMeshXZ: { value: new THREE.Vector2(0, 0) },
    uOceanCamXZ: { value: new THREE.Vector2(0, 0) },
    uOceanCamY: { value: 1000 },
    uOceanMask: { value: oceanMaskTex as THREE.Texture },
    uOceanMaskCenter: { value: new THREE.Vector2(0, 0) },
    uOceanMaskHalf: { value: 50000 },
    uOceanMaskOn: { value: 0 },
    uOceanSky: { value: new THREE.Color(0xa9c1d9) },
    uOceanUpView: { value: new THREE.Vector3(0, 1, 0) },
    uOceanViewRot: { value: new THREE.Matrix3() },
  };
  let oceanMaskKey = "";
  let oceanMaskCheckT = 0;
  /** Sobe a máscara de oceano do terreno (já calculada p/ a rampa da
   *  costa) como textura: R = peso de oceano, G = distância da costa
   *  (cap 4 km). Só quando ela muda — custo zero por quadro. */
  const refreshOceanMaskTexture = () => {
    const d = terrain.oceanMaskData();
    if (!d) return;
    const key = `${d.cx}|${d.cz}|${d.version}|${d.n}`;
    if (key === oceanMaskKey) return;
    oceanMaskKey = key;
    const data = new Uint8Array(d.n * d.n * 4);
    for (let k = 0; k < d.n * d.n; k++) {
      data[k * 4] = d.mask[k] * 255;
      data[k * 4 + 1] = Math.round(Math.min(4000, Math.max(0, d.shoreDist[k])) / 4000 * 255);
      data[k * 4 + 3] = 255;
    }
    const tex = new THREE.DataTexture(data, d.n, d.n, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    const prev = oceanUniforms.uOceanMask.value;
    oceanUniforms.uOceanMask.value = tex;
    if (prev !== oceanMaskTex) prev.dispose();
    oceanUniforms.uOceanMaskCenter.value.set(d.cx, d.cz);
    oceanUniforms.uOceanMaskHalf.value = d.half;
    oceanUniforms.uOceanMaskOn.value = 1;
  };
  const oceanRealMat = (() => {
    const prm = oceanMaterialParams("realista");
    const m = new THREE.MeshStandardMaterial({
      color: 0x1d4a63,
      roughness: prm.roughness,
      metalness: prm.metalness,
      envMapIntensity: prm.envMapIntensity,
      transparent: true, opacity: 1, depthWrite: false,
      polygonOffset: false, polygonOffsetFactor: pullOffset(4), polygonOffsetUnits: pullOffset(4),
    });
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, oceanUniforms);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\nvarying vec2 vOceanLocal;`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\nvOceanLocal = position.xz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
          varying vec2 vOceanLocal;
          uniform float uOceanTime;
          uniform vec2 uOceanMeshXZ;
          uniform vec2 uOceanCamXZ;
          uniform float uOceanCamY;
          uniform sampler2D uOceanMask;
          uniform vec2 uOceanMaskCenter;
          uniform float uOceanMaskHalf;
          uniform float uOceanMaskOn;
          uniform vec3 uOceanSky;
          uniform vec3 uOceanUpView;
          uniform mat3 uOceanViewRot;
          float oceanHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float oceanNoise(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(oceanHash(i), oceanHash(i + vec2(1.0, 0.0)), f.x),
                       mix(oceanHash(i + vec2(0.0, 1.0)), oceanHash(i + vec2(1.0, 1.0)), f.x), f.y);
          }
          // gradiente das ondulações: vetores de onda INTEIROS sobre a
          // grade de 1024 m do snap do plano — a fase é invariante ao
          // reposicionamento (padrão não nada em voo longo) e usa só a
          // coordenada local do plano (precisão float32 folgada).
          vec2 oceanRippleGrad(vec2 p, float t, float detail) {
            vec2 g = vec2(0.0);
            // ondulação ampla (lambda ~458 m): espalha o glint de longe
            vec2 k0 = 6.28318 * vec2(2.0, 1.0) / 1024.0;
            g += normalize(k0) * 0.020 * cos(mod(dot(p, k0) - t * 0.55, 6.28318));
            vec2 k1 = 6.28318 * vec2(-3.0, 2.0) / 1024.0;
            g += normalize(k1) * 0.014 * cos(mod(dot(p, k1) + t * 0.42, 6.28318));
            if (detail > 0.001) {
              // duas escalas rolando em sentidos opostos (lambda ~60 m
              // e ~25 m) + miúda de ~8 m: glitter espalhado, sem padrão
              vec2 ka = 6.28318 * vec2(16.0, 5.0) / 1024.0;
              g += normalize(ka) * 0.055 * detail * cos(mod(dot(p, ka) - t * 1.15, 6.28318));
              vec2 kb = 6.28318 * vec2(-38.0, 17.0) / 1024.0;
              g += normalize(kb) * 0.045 * detail * cos(mod(dot(p, kb) + t * 1.6, 6.28318));
              vec2 kc = 6.28318 * vec2(110.0, -53.0) / 1024.0;
              g += normalize(kc) * 0.028 * detail * cos(mod(dot(p, kc) - t * 2.3, 6.28318));
            }
            return g;
          }`)
        .replace("#include <color_fragment>", `#include <color_fragment>
          {
            vec2 worldXZ = vOceanLocal + uOceanMeshXZ;
            vec2 muv = (worldXZ - uOceanMaskCenter) / (2.0 * uOceanMaskHalf) + 0.5;
            float inMask = step(0.0, muv.x) * step(muv.x, 1.0) * step(0.0, muv.y) * step(muv.y, 1.0);
            vec2 shore = texture2D(uOceanMask, clamp(muv, 0.001, 0.999)).rg;
            float useMask = inMask * uOceanMaskOn;
            float weight = mix(1.0, shore.r, useMask);
            float shoreM = mix(4000.0, shore.g * 4000.0, useMask);
            float camDist = length(worldXZ - uOceanCamXZ);
            // fora da máscara / longe: mar aberto uniforme (o disco do
            // horizonte fecha o resto, sem faixa da borda da máscara)
            float farK = smoothstep(30000.0, 48000.0, camDist);
            shoreM = mix(shoreM, 4000.0, farK);
            weight = mix(weight, 1.0, farK);
            float depthK = smoothstep(0.0, 900.0, shoreM);
            float dayK = clamp(dot(diffuseColor.rgb, vec3(0.333)) * 5.0, 0.06, 1.0);
            vec3 deep = diffuseColor.rgb * vec3(0.72, 0.95, 1.08);
            vec3 shallow = mix(deep, vec3(0.10, 0.42, 0.44) * dayK, 0.75);
            vec3 col = mix(shallow, deep, depthK);
            // variação ampla de tom (vento/corrente), escala de km
            float patch = oceanNoise(mod(worldXZ, 8192.0) / 2600.0 + uOceanTime * 0.004);
            col *= 0.92 + 0.16 * patch;
            // espuma fina só na linha de contato, animada, some de longe
            float dist3 = length(vec3(worldXZ - uOceanCamXZ, uOceanCamY));
            float foamBand = (1.0 - smoothstep(0.0, 90.0, shoreM))
              * smoothstep(0.35, 0.75, weight)
              * (1.0 - smoothstep(4000.0, 12000.0, dist3));
            float foamN = oceanNoise(mod(worldXZ, 8192.0) / 38.0 + vec2(uOceanTime * 0.05, -uOceanTime * 0.03));
            float foam = foamBand * smoothstep(0.45, 0.8, foamN);
            col = mix(col, vec3(0.92) * dayK, foam * 0.55);
            // céu só de raspão (Fresnel): olhando p/ baixo é cor da água
            vec3 viewDir = normalize(vViewPosition);
            float cosV = clamp(dot(viewDir, normalize(uOceanUpView)), 0.0, 1.0);
            float fres = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
            col = mix(col, uOceanSky, fres * 0.38 * dayK);
            // mar fundo/aberto é OPACO (Chris, 02/01/2027, Mar do Japão
            // a 9 mil pés): com alfa 0,90 os tiles de oceano azul-claro
            // vazavam por baixo como RETÂNGULOS gigantes, embaixo e à
            // distância. Sem tile ou com tile, em mar aberto aparece MAR
            // contínuo — retângulo nunca. Só o raso junto à costa segue
            // translúcido p/ a areia/satélite aparecer.
            float alpha = mix(0.34, 1.0, depthK);
            alpha = mix(alpha, 1.0, farK);
            // degradê radial longo até sumir antes da borda do disco
            // (oceanEdgeFade): o mar vira o disco do horizonte, que já
            // está na mesma cor de fog — sem retângulo, sem limite
            alpha *= 1.0 - smoothstep(52000.0, 68500.0, camDist);
            alpha *= smoothstep(0.08, 0.55, weight);
            alpha = max(alpha, foam * 0.8);
            diffuseColor.rgb = col;
            diffuseColor.a = alpha;
          }`)
        .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
          {
            vec2 worldXZr = vOceanLocal + uOceanMeshXZ;
            float roughN = oceanNoise(mod(worldXZr, 8192.0) / 900.0);
            roughnessFactor = clamp(roughnessFactor + (roughN - 0.5) * 0.18, 0.28, 0.55);
          }`)
        .replace("#include <normal_fragment_maps>", `
          {
            vec2 worldXZn = vOceanLocal + uOceanMeshXZ;
            float dist3n = length(vec3(worldXZn - uOceanCamXZ, uOceanCamY));
            float detail = 1.0 - smoothstep(1200.0, 9000.0, dist3n);
            vec2 g = oceanRippleGrad(vOceanLocal, uOceanTime, detail);
            vec3 nWorld = normalize(vec3(-g.x, 1.0, -g.y));
            normal = normalize(mix(normal, normalize(uOceanViewRot * nWorld), 0.85));
          }`);
    };
    m.customProgramCacheKey = () => "oceano-realista2";
    waterMats.push(m);
    return applyCurvature(m);
  })();
  const oceanMatteMat = waterMat(0.42, OCEAN_NORMAL_REPEAT, true, true);
  const oceanMirrorMat = waterMat(0.5, OCEAN_NORMAL_REPEAT, false, true);
  let oceanMode: OceanMode = DEFAULT_OCEAN_MODE;
  let ocean: THREE.Mesh | null = null;
  // voo longo: o plano do mar existe em todo modo mapa, não só com partida
  // costeira — quem decola do interior e cruza o Pacífico também precisa
  // dele (segue a câmera). Sobre terra ele fica abaixo do terreno visual
  // (terra >= +1,5 m MSL, plano em seaY), então não alaga o interior.
  if (terrain.mode === "map") {
    // DISCO circular em anéis (não quadrado): a queda por curvatura
    // interpola por vértice e não existe canto/borda reta p/ desenhar
    // retângulo no mar; o alfa some em degradê radial antes do raio
    ocean = new THREE.Mesh(
      new THREE.RingGeometry(0, OCEAN_PLANE_RADIUS_M, 128, 24).rotateX(-Math.PI / 2),
      oceanRealMat,
    );
    ocean.position.y = terrain.seaY + 0.3;
    ocean.renderOrder = 1;
    scene.add(ocean);
  }
  const applyOceanMode = () => {
    if (!ocean) return;
    const prm = oceanMaterialParams(oceanMode);
    ocean.visible = prm.planeVisible;
    ocean.material = oceanMode === "realista" ? oceanRealMat
      : oceanMode === "espelho" ? oceanMirrorMat : oceanMatteMat;
  };
  // luzes noturnas reais (Black Marble) + pontos procedurais nas cidades
  const nightLights = terrain.mode === "map" ? new NightLights(scene, terrain, quality) : null;
  for (const lk of terrain.lakes) {
    const w = new THREE.Mesh(new THREE.CircleGeometry(lk.r * 1.02, 48).rotateX(-Math.PI / 2), waterMat(0.95, 120));
    w.position.set(lk.x, -3, lk.z);
    w.renderOrder = 1;
    scene.add(w);
  }

  // ---------------------------------------------------------- pistas
  const procedural = terrain.mode === "procedural";
  const drawRunway = (r: RunwayW, level: number) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(r.len, r.wid).rotateX(-Math.PI / 2),
      applyCurvature(new THREE.MeshStandardMaterial({ map: runwayTexture(r.len, r.wid, r.leId, r.heId), roughness: 0.9, polygonOffset: true, polygonOffsetFactor: pullOffset(2), polygonOffsetUnits: pullOffset(6) }))
    );
    m.position.set(r.cx, level + 0.132, r.cz);
    m.rotation.y = r.rotY;
    m.receiveShadow = true;
    m.renderOrder = 1;
    scene.add(m);
  };
  for (const r of L.runways) drawRunway(r, 0);
  // pistas dos aeroportos vizinhos do catálogo (mesmo raio dos platôs do
  // terreno): pavimento + luzes de borda/cabeceira, para pousar neles também
  const nearby: { layout: Layout; level: number }[] = [];
  for (const a of AIRPORTS) {
    if (a.icao === ap.icao) continue;
    const c = terrain.frame.toWorld(a.lat, a.lon);
    if (Math.hypot(c.x, c.z) > NEARBY_AIRPORT_RADIUS_M) continue;
    const layout = computeLayout(a, a.active, terrain.frame);
    const level = a.elevM - ap.elevM;
    nearby.push({ layout, level });
    for (const r of layout.runways) drawRunway(r, level);
  }
  const rotY = Math.atan2(-L.dir.z, L.dir.x);
  const at = (a: number, o: number) => L.apron.clone().addScaledVector(L.dir, a).addScaledVector(L.out, o);
  const pave = applyCurvature(new THREE.MeshStandardMaterial({ color: 0x45484d, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: pullOffset(1), polygonOffsetUnits: pullOffset(3) }));
  if (procedural) {
    const apr = new THREE.Mesh(new THREE.PlaneGeometry(560, 170).rotateX(-Math.PI / 2), pave);
    const p = at(30, 55);
    apr.position.set(p.x, 0.135, p.z);
    apr.rotation.y = rotY;
    apr.receiveShadow = true;
    scene.add(apr);
    const distOut = L.apron.clone().sub(new THREE.Vector3(L.active.cx, 0, L.active.cz)).dot(L.out);
    const tw = new THREE.Mesh(new THREE.PlaneGeometry(L.active.len, 23).rotateX(-Math.PI / 2), pave);
    const tp = new THREE.Vector3(L.active.cx, 0, L.active.cz).addScaledVector(L.out, L.active.wid / 2 + 110);
    tw.position.set(tp.x, 0.134, tp.z);
    tw.rotation.y = rotY;
    scene.add(tw);
    for (const a of [-0.45, 0, 0.45]) {
      const conn = new THREE.Mesh(new THREE.PlaneGeometry(23, distOut - L.active.wid / 2).rotateX(-Math.PI / 2), pave);
      const cp = new THREE.Vector3(L.active.cx, 0, L.active.cz).addScaledVector(L.dir, a * L.active.len).addScaledVector(L.out, (L.active.wid / 2 + distOut) / 2);
      conn.position.set(cp.x, 0.133, cp.z);
      conn.rotation.y = rotY;
      scene.add(conn);
    }
  }

  // ---------------------------------------------------------- luzes de pista
  const lights: { p: THREE.Vector3; c: THREE.Color; edge?: boolean }[] = [];
  const W = new THREE.Color(1, 0.95, 0.82), G = new THREE.Color(0.25, 1, 0.45), Rd = new THREE.Color(1, 0.12, 0.08);
  // luzes que delimitam a pista: azul quase roxo, quase ultravioleta —
  // o azul característico da luz de aeroporto no chão (Chris, 31/12/2026)
  const BV = new THREE.Color(0.10, 0.03, 1.0); // saturado: intensidade alta dessatura p/ branco no ACES
  for (const r of L.runways) {
    const isActive = r === L.active;
    const n = Math.floor(r.len / 60);
    for (let i = 0; i <= n; i++) {
      const a = -r.len / 2 + (i * r.len) / n;
      const fromThr = isActive ? (L.activeIdent === r.leId ? a + r.len / 2 : r.len / 2 - a) : 0;
      const col = BV; void fromThr;
      for (const sd of [-1, 1]) {
        const x = r.cx + r.ux * a - r.uz * sd * (r.wid / 2 + 1.5), z = r.cz + r.uz * a + r.ux * sd * (r.wid / 2 + 1.5);
        lights.push({ p: new THREE.Vector3(x, 0.52, z), c: col, edge: true });
      }
    }
    for (const end of [-1, 1]) {
      const isThr = isActive && ((end === -1) === (L.activeIdent === r.leId));
      for (let k = -r.wid / 2; k <= r.wid / 2; k += 3) {
        const a = (end * r.len) / 2;
        lights.push({ p: new THREE.Vector3(r.cx + r.ux * a - r.uz * k, 0.45, r.cz + r.uz * a + r.ux * k), c: isActive ? (isThr ? G : Rd) : G });
      }
    }
  }
  for (const nb of nearby) {
    for (const r of nb.layout.runways) {
      const n = Math.floor(r.len / 60);
      for (let i = 0; i <= n; i++) {
        const a = -r.len / 2 + (i * r.len) / n;
        for (const sd of [-1, 1]) {
          const x = r.cx + r.ux * a - r.uz * sd * (r.wid / 2 + 1.5), z = r.cz + r.uz * a + r.ux * sd * (r.wid / 2 + 1.5);
          lights.push({ p: new THREE.Vector3(x, nb.level + 0.52, z), c: BV, edge: true });
        }
      }
      for (const end of [-1, 1]) {
        for (let k = -r.wid / 2; k <= r.wid / 2; k += 3) {
          const a = (end * r.len) / 2;
          lights.push({ p: new THREE.Vector3(r.cx + r.ux * a - r.uz * k, nb.level + 0.45, r.cz + r.uz * a + r.ux * k), c: G });
        }
      }
    }
  }
  for (let d = 30; d <= 900; d += 30) {
    for (let k = -2; k <= 2; k++) {
      const p = L.thr.clone().addScaledVector(L.dir, -d).addScaledVector(L.right, k * 1.1);
      p.y = Math.max(gy(p.x, p.z), terrain.seaY + 1) + 0.6;
      lights.push({ p, c: W });
    }
  }
  for (let k = -15; k <= 15; k += 1.5) {
    const p = L.thr.clone().addScaledVector(L.dir, -300).addScaledVector(L.right, k);
    p.y = Math.max(gy(p.x, p.z), terrain.seaY + 1) + 0.6;
    lights.push({ p, c: W });
  }
  // duas malhas: borda azul-violeta com intensidade contida (senão o
  // tone mapping lava a cor p/ branco) e demais luzes bem fortes
  const lightMat = applyCurvature(new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(2.2) }));
  const edgeMat = applyCurvature(new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1) }));
  const edgeLights = lights.filter((l) => l.edge);
  const otherLights = lights.filter((l) => !l.edge);
  const lmesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.34, 10, 8), lightMat, otherLights.length);
  const emesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.30, 12, 10), edgeMat, edgeLights.length);
  // base escura de cada luminária de borda (bem-feitinha, alinhada em pares)
  const baseMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.30, 0.38, 0.42, 10),
    applyCurvature(new THREE.MeshStandardMaterial({ color: 0x22262b, roughness: 0.7, metalness: 0.4 })),
    edgeLights.length,
  );
  lmesh.visible = false; // luz de aeroporto só acende à noite (Chris)
  emesh.visible = false;
  baseMesh.visible = false;
  const m4 = new THREE.Matrix4();
  otherLights.forEach((l, i) => {
    m4.makeTranslation(l.p.x, l.p.y, l.p.z);
    lmesh.setMatrixAt(i, m4);
    lmesh.setColorAt(i, l.c);
  });
  edgeLights.forEach((l, i) => {
    m4.makeTranslation(l.p.x, l.p.y, l.p.z);
    emesh.setMatrixAt(i, m4);
    emesh.setColorAt(i, l.c);
    m4.makeTranslation(l.p.x, l.p.y - 0.31, l.p.z);
    baseMesh.setMatrixAt(i, m4);
  });
  scene.add(lmesh, emesh, baseMesh);
  const rabbit: THREE.Mesh[] = [];
  const rabbitMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 14, 14) });
  for (let d = 900; d >= 330; d -= 30) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.9, 8, 8), rabbitMat);
    const p = L.thr.clone().addScaledVector(L.dir, -d);
    s.position.set(p.x, Math.max(gy(p.x, p.z), terrain.seaY + 1) + 1.4, p.z);
    s.visible = false;
    scene.add(s);
    rabbit.push(s);
  }
  const papi: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.0, 1.0), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const p = L.papi.clone().addScaledVector(L.right, -i * 9);
    m.position.set(p.x, 0.9, p.z);
    m.rotation.y = rotY;
    scene.add(m);
    papi.push(m);
  }
  const papiAngles = [3.5, 3.17, 2.83, 2.5];
  const papiRed = new THREE.Color(10, 0.5, 0.3), papiWhite = new THREE.Color(10, 10, 9);

  // biruta — gira conforme o vento real
  const sockMat = applyCurvature(new THREE.MeshStandardMaterial({ color: 0xff6a10, side: THREE.DoubleSide, emissive: 0x663010, emissiveIntensity: 0 }));
  const sockG = new THREE.Group();
  {
    // fora da pista (Chris): lado oposto ao pátio primeiro; se cair em
    // outra pista do aeroporto, tenta o outro lado / mais longe
    const clearOfRunways = (q: THREE.Vector3) => L.runways.every((r) => {
      const dx = q.x - r.cx, dz = q.z - r.cz;
      const a = dx * r.ux + dz * r.uz, lat = -dx * r.uz + dz * r.ux;
      return Math.abs(a) > r.len / 2 + 40 || Math.abs(lat) > r.wid / 2 + 40;
    });
    // mesmo lado de sempre (right+), só mais p/ fora até sair de
    // qualquer pista — sem trocar de lado (Chris)
    const p = [90, 130, 180, 240, 320].map((d) => L.active.wid / 2 + d)
      .map((off) => L.thr.clone().addScaledVector(L.dir, 350).addScaledVector(L.right, off))
      .find(clearOfRunways) ?? L.thr.clone().addScaledVector(L.dir, 350).addScaledVector(L.right, L.active.wid / 2 + 320);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.2, 9, 8), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
    pole.position.set(p.x, 4.5, p.z);
    const sock = new THREE.Mesh(new THREE.ConeGeometry(1.1, 4.5, 12, 1, true).rotateZ(-Math.PI / 2), sockMat);
    sock.position.set(2.2, 0, 0);
    sockG.add(sock);
    sockG.position.set(p.x, 8.6, p.z);
    scene.add(pole, sockG);
  }

  // ---------------------------------------------------------- edificações destrutíveis
  let towerAlive = true;
  const rubbleMat = applyCurvature(new THREE.MeshStandardMaterial({ color: 0x2a2724, roughness: 1 }));
  const winMat = applyCurvature(new THREE.MeshStandardMaterial({ color: 0x1b2836, roughness: 0.1, metalness: 0.85, emissive: 0xffcf8a, emissiveIntensity: 0 }));
  const towerGlass = applyCurvature(new THREE.MeshStandardMaterial({ color: 0x23455e, roughness: 0.06, metalness: 0.9, emissive: 0x3a5a70, emissiveIntensity: 0 }));
  const UPV = new THREE.Vector3(0, 1, 0);

  const fallbackBuildings: { g: THREE.Group; rubble: THREE.Group; d: Damageable; wasAlive: boolean }[] = [];
  let fallbackVisible = true;
  function building(o: {
    name: string; a: number; o: number; w: number; h: number; d: number; color: number; hp: number; points: number;
    team?: Team; arch?: boolean; glass?: boolean; fallback?: boolean;
    extra?: (g: THREE.Group) => void; onDie?: () => void; onLive?: () => void;
  }): Damageable {
    const p = at(o.a, o.o);
    const y0 = gy(p.x, p.z);
    const g = new THREE.Group();
    g.position.set(p.x, y0, p.z);
    g.rotation.y = rotY;
    const base = new THREE.Color(o.color);
    const mat = applyCurvature(new THREE.MeshStandardMaterial({ color: o.color, roughness: 0.78, metalness: 0.18 }));
    const box = new THREE.Mesh(new THREE.BoxGeometry(o.w, o.h, o.d), mat);
    box.position.y = o.h / 2;
    g.add(box);
    if (o.arch) {
      const roof = new THREE.Mesh(new THREE.CylinderGeometry(o.d / 2, o.d / 2, o.w, 22, 1, false, 0, Math.PI), mat);
      roof.rotation.z = Math.PI / 2;
      roof.position.y = o.h;
      g.add(roof);
      const doorMat = new THREE.MeshStandardMaterial({ color: 0x3b4148, metalness: 0.6, roughness: 0.4 });
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.4, o.h * 0.85, o.d * 0.8), doorMat);
      door.position.set(-o.w / 2, o.h * 0.43, 0);
      g.add(door);
      // painéis do portão + faixa de janelas discreta nas laterais
      // (acesa à noite pelo winMat, sem excesso de janela)
      for (let i = -3; i <= 3; i++) {
        const seam = new THREE.Mesh(new THREE.BoxGeometry(0.5, o.h * 0.85, 0.35), mat);
        seam.position.set(-o.w / 2, o.h * 0.43, i * o.d * 0.11);
        g.add(seam);
      }
      for (const side of [-1, 1]) {
        const strip = new THREE.Mesh(new THREE.BoxGeometry(o.w * 0.82, 1.6, 0.3), winMat);
        strip.position.set(0, o.h * 0.72, side * (o.d / 2 + 0.1));
        g.add(strip);
      }
    }
    if (o.glass) {
      // saguão elegante: faixa de vidro única com montantes, platibanda
      // e marquise — acesa à noite (winMat emissivo), sem grade de
      // janelinhas (versão que o Chris preferiu)
      const band = new THREE.Mesh(new THREE.BoxGeometry(o.w + 0.3, o.h * 0.34, o.d + 0.3), winMat);
      band.position.y = o.h * 0.58;
      g.add(band);
      const trimMat = new THREE.MeshStandardMaterial({ color: 0x596068, roughness: 0.55, metalness: 0.35 });
      const parapet = new THREE.Mesh(new THREE.BoxGeometry(o.w + 1.6, 1.1, o.d + 1.6), trimMat);
      parapet.position.y = o.h + 0.4;
      g.add(parapet);
      for (const side of [-1, 1]) {
        const canopy = new THREE.Mesh(new THREE.BoxGeometry(o.w * 0.72, 0.5, 5.5), trimMat);
        canopy.position.set(0, o.h * 0.34, side * (o.d / 2 + 2.6));
        g.add(canopy);
        for (let i = -4; i <= 4; i++) {
          const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.45, o.h * 0.34, 0.4), trimMat);
          mullion.position.set(i * o.w * 0.11, o.h * 0.58, side * (o.d / 2 + 0.25));
          g.add(mullion);
        }
      }
    }
    o.extra?.(g);
    g.traverse((ob) => {
      const m = ob as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = true;
      }
    });
    scene.add(g);
    const rubble = new THREE.Group();
    rubble.position.copy(g.position);
    rubble.rotation.y = rotY;
    const rb = new THREE.Mesh(new THREE.BoxGeometry(o.w * 0.95, Math.max(2, o.h * 0.13), o.d * 0.95), rubbleMat);
    rb.position.y = Math.max(1, o.h * 0.065);
    rubble.add(rb);
    for (let i = 0; i < 6; i++) {
      const slab = new THREE.Mesh(new THREE.BoxGeometry(o.w * 0.25, o.h * 0.08 + 1, o.d * 0.3), rubbleMat);
      slab.position.set((Math.random() - 0.5) * o.w * 0.7, o.h * 0.12, (Math.random() - 0.5) * o.d * 0.7);
      slab.rotation.set(Math.random() - 0.5, Math.random() * 3, Math.random() - 0.5);
      rubble.add(slab);
    }
    rubble.visible = false;
    scene.add(rubble);
    const top = new THREE.Vector3(p.x, y0 + o.h * 0.7, p.z);
    let smoking = false;
    const hTot = o.h + (o.arch ? o.d / 2 : 0);
    const d = registry.add({
      id: `bld-${o.name}-${o.a}-${o.o}`, name: o.name, kind: "building", team: o.team ?? "friendly",
      center: new THREE.Vector3(p.x, y0 + hTot / 2, p.z), half: new THREE.Vector3(o.w / 2, hTot / 2, o.d / 2), rotY,
      radius: Math.hypot(o.w, hTot, o.d) / 2, hp: o.hp, points: o.points, heat: 0.12, respawnMs: 150000,
      onDestroyed: () => {
        g.visible = false;
        rubble.visible = true;
        fx.explosion(top, Math.max(o.w, o.d) * 0.3, { groundY: y0 });
        scars.scorch(new THREE.Vector3(p.x, y0, p.z), UPV, Math.max(o.w, o.d) * 1.5);
        fx.burn(new THREE.Vector3(p.x, y0 + 2, p.z), Math.max(6, Math.min(o.w, o.d) * 0.28), 55000);
        o.onDie?.();
      },
      onRespawn: () => {
        g.visible = true;
        rubble.visible = false;
        smoking = false;
        mat.color.copy(base);
        o.onLive?.();
      },
    });
    if (o.fallback) fallbackBuildings.push({ g, rubble, d, wasAlive: true });
    d.onHit = () => {
      // fachada enegrece conforme o dano acumulado
      mat.color.copy(base).multiplyScalar(0.3 + 0.7 * Math.max(0, d.hp / d.maxHp));
      if (!smoking && d.hp < d.maxHp * 0.55) {
        smoking = true;
        fx.burn(top, 5, 30000, undefined, true);
      }
    };
    return d;
  }

  building({
    name: "TORRE DE CONTROLE", a: 120, o: 130, w: 12, h: 40, d: 12, color: 0xc4c9cf, hp: 420, points: -600,
    extra: (g) => {
      const cab = new THREE.Mesh(new THREE.CylinderGeometry(9.5, 7.5, 7, 10), towerGlass);
      cab.position.y = 43.5;
      const roof = new THREE.Mesh(new THREE.CylinderGeometry(10.5, 10.5, 1, 10), new THREE.MeshStandardMaterial({ color: 0x9aa1a8 }));
      roof.position.y = 47.5;
      const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.25, 9, 6), new THREE.MeshStandardMaterial({ color: 0xd8d8d8 }));
      ant.position.y = 52.5;
      const dome = new THREE.Mesh(new THREE.SphereGeometry(2.4, 16, 12), new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.5 }));
      dome.position.set(4, 49.5, 0);
      g.add(cab, roof, ant, dome);
    },
    onDie: () => { towerAlive = false; },
    onLive: () => { towerAlive = true; },
  });
  const towerBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.7, 8, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(10, 0.3, 0.2) }));
  {
    const p = at(120, 130);
    towerBeacon.position.set(p.x, gy(p.x, p.z) + 57.5, p.z);
    scene.add(towerBeacon);
  }
  L.tower.copy(at(120, 130)).setY(gy(L.tower.x, L.tower.z) + 45);
  // Terminal/hangares procedurais SEMPRE desde o primeiro quadro —
  // inclusive no Santos Dumont, como reserva: o OSM detalhado chega
  // async (Overpass) e, quando chega, o engine esconde esta reserva
  // (setAirportFallbackVisible). Sem reserva, o aeroporto ficava sem
  // saguão/hangar até o OSM responder — ou p/ sempre se falhasse.
  const fb = ap.icao === "SBRJ";
  building({ name: "TERMINAL DE PASSAGEIROS", a: -90, o: 160, w: 230, h: 17, d: 52, color: 0xa7adb5, hp: 900, points: -800, glass: true, fallback: fb });
  building({ name: "HANGAR 1", a: 240, o: 115, w: 70, h: 14, d: 60, color: 0x7b8088, hp: 520, points: -300, arch: true, fallback: fb });
  building({ name: "HANGAR 2", a: 325, o: 115, w: 70, h: 14, d: 60, color: 0x6b7a6e, hp: 520, points: -300, arch: true, fallback: fb });
  building({ name: "CORPO DE BOMBEIROS", a: -250, o: 110, w: 40, h: 9, d: 26, color: 0xb04a3a, hp: 260, points: -250, fallback: fb });

  // Refletores altos do pátio (Chris): quatro mastros sobre o saguão,
  // apontados para o PÁTIO (nunca p/ a pista — não ofuscar pouso),
  // acesos à noite: SpotLight real + cone volumétrico suave + poça
  // de luz no concreto. Sem sombra (performance); intensidade segue
  // o `dark` em setEnvironment, como as demais luzes do aeroporto.
  const floodSpots: THREE.SpotLight[] = [];
  const floodLampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0, 0, 0) });
  const floodConeMat = new THREE.MeshBasicMaterial({
    color: 0xffe6b8, transparent: true, opacity: 0, depthWrite: false,
    blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  });
  const floodPoolMat = new THREE.MeshBasicMaterial({
    color: 0xffdfae, transparent: true, opacity: 0, depthWrite: false,
    blending: THREE.AdditiveBlending, fog: false,
  });
  {
    const mastMat = new THREE.MeshStandardMaterial({ color: 0x3a4046, roughness: 0.6, metalness: 0.6 });
    for (const f of apronFloodlights()) {
      const hp = at(f.head.a, f.head.o);
      const y0 = gy(hp.x, hp.z);
      const headPos = new THREE.Vector3(hp.x, y0 + f.head.h, hp.z);
      const tp = at(f.target.a, f.target.o);
      const targetPos = new THREE.Vector3(tp.x, gy(tp.x, tp.z) + 0.2, tp.z);
      // mastro do teto do saguão até a cabeça
      const mastH = f.mastM + 2;
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.34, mastH, 8), mastMat);
      mast.position.set(hp.x, headPos.y - mastH / 2, hp.z);
      mast.castShadow = true;
      scene.add(mast);
      // cabeça com três lâmpadas voltadas p/ o pátio
      const headG = new THREE.Group();
      headG.position.copy(headPos);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.5, 0.5), mastMat);
      headG.add(bar);
      for (let i = -1; i <= 1; i++) {
        const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.42, 14), floodLampMat);
        lamp.position.set(i * 1.15, -0.1, 0.3);
        headG.add(lamp);
        const hood = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.8, 0.55), mastMat);
        hood.position.set(i * 1.15, 0, 0);
        headG.add(hood);
      }
      headG.lookAt(targetPos);
      scene.add(headG);
      const spot = new THREE.SpotLight(0xffe2b0, 0, 520, f.angleRad, 0.65, 1.55);
      spot.position.copy(headPos);
      spot.target.position.copy(targetPos);
      scene.add(spot, spot.target);
      floodSpots.push(spot);
      // cone volumétrico: ápice na cabeça, base na poça do pátio
      const dist = headPos.distanceTo(targetPos);
      const radius = Math.tan(f.angleRad) * dist;
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(radius, dist, 28, 1, true),
        floodConeMat,
      );
      cone.position.copy(headPos).lerp(targetPos, 0.5);
      cone.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        headPos.clone().sub(targetPos).normalize(),
      );
      cone.renderOrder = 6;
      scene.add(cone);
      const pool = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.92, 36).rotateX(-Math.PI / 2), floodPoolMat);
      pool.position.set(targetPos.x, targetPos.y + 0.06, targetPos.z);
      pool.rotation.y = rotY;
      pool.scale.set(1, 1, 0.82);
      pool.renderOrder = 2;
      scene.add(pool);
    }
  }

  // tanques de combustível (explodem em cadeia)
  const tankMat = applyCurvature(new THREE.MeshStandardMaterial({ color: 0xd9d6cc, roughness: 0.45, metalness: 0.5 }));
  for (let i = 0; i < 3; i++) {
    const p = at(210 + i * 32, 215);
    const y0 = gy(p.x, p.z);
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 13, 22), tankMat);
    tank.position.set(p.x, y0 + 6.5, p.z);
    tank.castShadow = tank.receiveShadow = true;
    scene.add(tank);
    const burnt = new THREE.Mesh(new THREE.CylinderGeometry(11.5, 11, 3, 16, 1, true), rubbleMat);
    burnt.position.set(p.x, y0 + 1.5, p.z);
    burnt.visible = false;
    scene.add(burnt);
    const center = new THREE.Vector3(p.x, y0 + 6.5, p.z);
    registry.add({
      id: `fuel-${i}`, name: "TANQUE DE COMBUSTÍVEL", kind: "structure", team: "friendly", center, radius: 12, hp: 180, points: -200, heat: 0.4, respawnMs: 150000,
      onDestroyed: () => {
        tank.visible = false;
        burnt.visible = true;
        fx.explosion(center, 46, { groundY: y0 });
        scars.scorch(new THREE.Vector3(p.x, y0, p.z), UPV, 46);
        fx.burn(center.clone().setY(y0 + 3), 14, 70000);
        setTimeout(() => registry.explode(center, 55, 260, "blast", true, performance.now()), 260);
      },
      onRespawn: () => { tank.visible = true; burnt.visible = false; },
    });
  }

  // aeronaves estacionadas
  const parked: [string, number][] = ap.military ? [["f16", -150], ["f16", -95], ["a10", -30], ["fa18", 40]] : [["b737", -170], ["b737", -95], ["c172", -30], ["c172", -10]];
  for (const [id, a] of parked) {
    const spec = byId(id);
    const model = buildAircraft(spec);
    const p = at(a, 45);
    const y0 = gy(p.x, p.z);
    model.group.position.set(p.x, y0 + spec.gearHeight, p.z);
    model.group.rotation.y = Math.atan2(L.out.x, L.out.z);
    for (const s of model.strobes) s.visible = false;
    scene.add(model.group);
    const center = model.group.position.clone();
    registry.add({
      id: `parked-${a}`, name: `${spec.short} ESTACIONADO`, kind: "aircraft", team: "friendly", center, radius: spec.span * 0.42,
      hp: spec.hp, points: -350, heat: 0.25, respawnMs: 160000,
      onDestroyed: () => {
        model.group.visible = false;
        fx.explosion(center, spec.span * 0.6, { groundY: y0 });
        scars.scorch(new THREE.Vector3(center.x, y0, center.z), UPV, spec.span * 1.6);
        fx.smokeColumn(center.clone().setY(y0 + 1), Math.max(10, spec.span * 0.7), 60000);
      },
      onRespawn: () => { model.group.visible = true; },
    });
  }
  for (let i = 0; i < 2; i++) {
    const p = at(60 + i * 25, 95);
    const y0 = gy(p.x, p.z);
    const g = new THREE.Group();
    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.4, 2.2), new THREE.MeshStandardMaterial({ color: 0xd8c22a }));
    cab.position.set(0, 1.5, -3.2);
    const tk = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 6, 14).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xe8e8e8, metalness: 0.5, roughness: 0.35 }));
    tk.position.set(0, 1.7, 0.8);
    g.add(cab, tk);
    g.position.set(p.x, y0, p.z);
    g.rotation.y = rotY;
    g.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
    scene.add(g);
    const center = new THREE.Vector3(p.x, y0 + 1.6, p.z);
    registry.add({
      id: `truck-${i}`, name: "CAMINHÃO-TANQUE", kind: "vehicle", team: "friendly", center, half: new THREE.Vector3(4.5, 1.6, 1.4), rotY,
      radius: 5, hp: 45, points: -80, heat: 0.4, respawnMs: 120000,
      onDestroyed: () => {
        g.visible = false;
        fx.explosion(center, 14, { groundY: y0 });
        scars.scorch(new THREE.Vector3(p.x, y0, p.z), UPV, 16);
        fx.burn(center, 4, 40000);
      },
      onRespawn: () => { g.visible = true; },
    });
  }

  // ---------------------------------------------------------- cidade e floresta (procedural)
  const treeAlive: boolean[] = [];
  const treePos: THREE.Vector3[] = [];
  if (procedural) {
    const nB = quality === "low" ? 220 : quality === "medium" ? 360 : 480;
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const city = new THREE.InstancedMesh(geo, applyCurvature(new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.15 })), nB);
    city.castShadow = city.receiveShadow = true;
    const base = new THREE.Vector3(L.active.cx, 0, L.active.cz).addScaledVector(L.out, -4600).addScaledVector(L.dir, 1200);
    const palette = [0x8f9aa5, 0x7d8894, 0xa5a89b, 0x6e7a88, 0x99917f, 0xb7b1a3, 0x5d6672];
    const col = new THREE.Color(), rubbleCol = new THREE.Color(0x2c2926), q = new THREE.Quaternion();
    let k = 0;
    for (let tries = 0; tries < nB * 5 && k < nB; tries++) {
      const x = base.x + (Math.random() - 0.5) * 5200, z = base.z + (Math.random() - 0.5) * 4200;
      if (terrain.flatWeight(x, z) > 0.12 || terrain.isWaterRaw(x, z) || insideRunway(L, x, z, 500)) continue;
      const tall = Math.random() < 0.12;
      const h = tall ? 60 + Math.random() * 120 : 10 + Math.random() * 35;
      const w = 14 + Math.random() * 26, dd = 14 + Math.random() * 26;
      const y = gy(x, z) - 1;
      const pos = new THREE.Vector3(x, y, z), full = new THREE.Vector3(w, h, dd), low = new THREE.Vector3(w * 0.92, Math.max(3, h * 0.12), dd * 0.92);
      m4.compose(pos, q, full);
      city.setMatrixAt(k, m4);
      const baseCol = palette[k % palette.length];
      city.setColorAt(k, col.setHex(baseCol));
      const idx = k;
      const dmg = registry.add({
        id: `city-${k}`, name: tall ? "ARRANHA-CÉU" : "EDIFÍCIO", kind: "building", team: "neutral",
        center: new THREE.Vector3(x, y + h / 2, z), half: new THREE.Vector3(w / 2, h / 2, dd / 2), radius: Math.hypot(w, h, dd) / 2,
        hp: tall ? 420 : 170, points: -25, heat: 0.08, respawnMs: 200000,
        onDestroyed: () => {
          m4.compose(pos, q, low);
          city.setMatrixAt(idx, m4);
          city.setColorAt(idx, rubbleCol);
          city.instanceMatrix.needsUpdate = true;
          if (city.instanceColor) city.instanceColor.needsUpdate = true;
          fx.explosion(new THREE.Vector3(x, y + h * 0.5, z), Math.max(w, dd) * 0.45, { groundY: y });
          scars.scorch(new THREE.Vector3(x, y + 1, z), UPV, Math.max(w, dd) * 1.6);
          fx.burn(new THREE.Vector3(x, y + 3, z), Math.max(5, w * 0.3), 50000);
        },
        onRespawn: () => {
          m4.compose(pos, q, full);
          city.setMatrixAt(idx, m4);
          city.setColorAt(idx, col.setHex(baseCol));
          city.instanceMatrix.needsUpdate = true;
          if (city.instanceColor) city.instanceColor.needsUpdate = true;
        },
      });
      dmg.onHit = () => {
        const f = 0.3 + 0.7 * Math.max(0, dmg.hp / dmg.maxHp);
        city.setColorAt(idx, col.setHex(baseCol).multiplyScalar(f));
        if (city.instanceColor) city.instanceColor.needsUpdate = true;
      };
      k++;
    }
    city.count = k;
    scene.add(city);

    const nT = quality === "low" ? 700 : quality === "medium" ? 1300 : 2000;
    const trees = new THREE.InstancedMesh(
      new THREE.ConeGeometry(1, 1, 7).translate(0, 0.5, 0),
      applyCurvature(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true })),
      nT
    );
    trees.castShadow = true;
    const tc = new THREE.Color();
    let t = 0;
    for (let tries = 0; tries < nT * 4 && t < nT; tries++) {
      const ang = Math.random() * Math.PI * 2, rad = 1500 + Math.random() * 10500;
      const x = Math.cos(ang) * rad, z = Math.sin(ang) * rad;
      if (terrain.flatWeight(x, z) > 0.3 || terrain.isWaterRaw(x, z) || insideRunway(L, x, z, 300)) continue;
      const y = gy(x, z);
      if (y > 1000) continue;
      const th = 9 + Math.random() * 14;
      m4.compose(new THREE.Vector3(x, y - 0.5, z), q, new THREE.Vector3(th * 0.42, th, th * 0.42));
      trees.setMatrixAt(t, m4);
      trees.setColorAt(t, tc.setHSL(0.27 + Math.random() * 0.06, 0.45, 0.17 + Math.random() * 0.08));
      treePos.push(new THREE.Vector3(x, y, z));
      treeAlive.push(true);
      t++;
    }
    trees.count = t;
    scene.add(trees);
    registry.explosionListeners.push((center, r) => {
      const rr = (r * 1.3) ** 2;
      let changed = false;
      for (let i = 0; i < treePos.length; i++) {
        if (!treeAlive[i] || treePos[i].distanceToSquared(center) > rr) continue;
        treeAlive[i] = false;
        m4.compose(treePos[i], q, new THREE.Vector3(0.001, 0.001, 0.001));
        trees.setMatrixAt(i, m4);
        changed = true;
        if (Math.random() < 0.3) fx.burn(treePos[i].clone().setY(treePos[i].y + 2), 3, 15000);
      }
      if (changed) trees.instanceMatrix.needsUpdate = true;
    });
  }

  // ---------------------------------------------------------- ambiente dinâmico (hora + clima)
  let lastElev = 999, lastOver = -1, lastRegen = 0;
  const skyUniforms = [sky2.material.uniforms];
  const cloudTintC = new THREE.Color();
  /** regulagem do brilho do sol (glare) — 0.15 (suave) a 1.85 (forte) */
  let glare = 1.0;
  const _shC = new THREE.Vector3();
  const _shX = new THREE.Vector3();
  const _shY = new THREE.Vector3();

  let lastDate = new Date();
  let lastWx: Weather = wx0;
  // valores "embaixo das nuvens" e "céu aberto" p/ interpolar ao furar o
  // teto das nuvens (acima dele o cinza da tempestade não pode seguir)
  let baseOverOpacity = 0, baseSunI = 0, clearSunI = 0;
  let baseExposure = 0.5, clearExposure = 0.5, baseMoonOpacity = 0, clearMoonOpacity = 0;
  let baseSunGlow = 0, clearSunGlow = 0, lastAboveK = -1;
  const clearFogColor = new THREE.Color(0xa9c1d9);
  let lastCloudCover = 0; // cobertura efetiva p/ céu/estrelas (item 12)
  // ---- atmosfera física (etapa 4): nasce LIGADA nesta branch de teste
  let physicalOn = true;
  let lastAltitudeMslM = ap.elevM;
  let lastParams: AtmosphereParams = atmosphereParamsFromWeather(wx0);
  let classicBaseSunI = 0, classicClearSunI = 0, sunIsMoon = false;
  // ---- céu vivo + satélites reais (etapa 7): nascem LIGADOS nesta branch
  let livingSkyOn = true;
  let realSatellitesOn = true;
  let meteorsOn = true;
  let meteorIntensity = 1;
  let lastMeteorCover = -1;
  let meteorEnvBase: Parameters<MeteorLayer["setEnvironment"]>[0] | null = null;
  // ---- curvatura do horizonte + ótica da precipitação (etapa 8):
  // nascem LIGADAS nesta branch; desligar volta ao plano/sem domo
  let horizonCurvatureOn = true;
  let precipOpticsOn = true;
  // sombra de nuvem + chuva localizada (etapa 9): nasce LIGADA
  let cloudShadowRainOn = true;
  let opticsRefreshT = 0;
  const _discBase = new THREE.Color();
  const _discFog = new THREE.Color();
  // observador = âncora do céu (motor atualiza: aeronave/ADS-B/torre);
  // até a primeira atualização, o aeroporto — mesmo ponto de partida
  // do céu clássico, sem salto na abertura
  let observer = { lat: ap.lat, lon: ap.lon, altM: ap.elevM };
  let skyInfo = { moonIllum: 1, moonAltDeg: 40, moonPhase: "Lua cheia" };
  let physRefreshT = 0, physRefreshAlt = -1e9;
  const _sunNorm = new THREE.Color();
  /** Recalcula céu/Sol/airlight do modelo na altitude atual do observador
   *  (LUT + analítico: custo desprezível; chamado no setEnvironment e,
   *  com throttle, quando a altitude muda — subir escurece o zênite). */
  function refreshPhysical() {
    if (!physicalOn) return;
    const alt = lastAltitudeMslM;
    const sunCol = sunColorLut(st.elev, alt, lastParams);
    // acima do teto das nuvens o cinza NÃO acompanha o observador:
    // a 45–60 mil pés o céu é limpo/escuro, a camada fica embaixo
    const effParams = { ...lastParams, cloud01: lastParams.cloud01 * (1 - Math.max(0, lastAboveK)) };
    const sky = skyRadiance(0.02, 0, st.elev, alt, effParams);
    const skyClear = skyRadiance(0.02, 0, st.elev, alt, { ...lastParams, cloud01: 0 });
    const mx = Math.max(0.02, sunCol.rgb[0], sunCol.rgb[1], sunCol.rgb[2]);
    const discGain = 2.6 * Math.pow(Math.max(0.004, sunCol.intensity), 0.32);
    const disc: Rgb = [sunCol.rgb[0] / mx * discGain, sunCol.rgb[1] / mx * discGain, sunCol.rgb[2] / mx * discGain];
    skyDome.setPhysicalAtmosphere({ zenith: sky.zenith, horizon: sky.horizon, sunDisc: disc });
    const cel = celestialTransmittance(1, alt, lastParams);
    nightSky.setPhysicalAtmosphere([-Math.log(Math.max(1e-4, cel[0])), -Math.log(Math.max(1e-4, cel[1])), -Math.log(Math.max(1e-4, cel[2]))]);
    clearFogColor.setRGB(skyClear.horizon[0], skyClear.horizon[1], skyClear.horizon[2]);
    if (!sunIsMoon && st.elev > -2) {
      _sunNorm.setRGB(sunCol.rgb[0] / mx, sunCol.rgb[1] / mx, sunCol.rgb[2] / mx);
      sun.color.copy(_sunNorm);
      const k = THREE.MathUtils.clamp(Math.pow(Math.max(0.004, sunCol.intensity), 0.4) / 0.86, 0.15, 1.15);
      sun.intensity = THREE.MathUtils.lerp(classicBaseSunI, classicClearSunI, Math.max(0, lastAboveK)) * k;
    }
    physRefreshAlt = alt;
  }

  // Aplica o fator "acima do teto" sobre os valores base/céu-aberto.
  // setEnvironment roda a cada ~3 s e recalcula os valores base; sem
  // reaplicar aqui, ele restaurava o domo cinza cheio (e sol/exposição/
  // lua/glow de embaixo das nuvens) e o update não corrigia, porque acima
  // do teto o aboveK fica constante em 1 e o teste de mudança não disparava
  // — o céu azul abria ao furar as nuvens e o cinza voltava segundos depois.
  function applyAboveCloud(aboveK: number) {
    overMat.uniforms.uOpacity.value = baseOverOpacity * (1 - aboveK);
    overDome.visible = overMat.uniforms.uOpacity.value > 0.003;
    sun.intensity = THREE.MathUtils.lerp(baseSunI, clearSunI, aboveK);
    renderer.toneMappingExposure = THREE.MathUtils.lerp(baseExposure, clearExposure, aboveK);
    moonMat.opacity = THREE.MathUtils.lerp(baseMoonOpacity, clearMoonOpacity, aboveK);
    clouds.setSunGlow(THREE.MathUtils.lerp(baseSunGlow, clearSunGlow, aboveK));
  }

  function setEnvironment(date: Date, wx: Weather) {
    lastDate = date;
    lastWx = wx;
    // céu vivo (etapa 7): Sol e Lua calculados p/ o OBSERVADOR na data/
    // hora UTC da simulação (relógio único: mudar a hora muda a data
    // junto, fase e passes acompanham). Desligado: clássico exato —
    // Sol ancorado no aeroporto e Lua cheia fictícia oposta ao Sol.
    const obs = livingSkyOn ? observer : { lat: ap.lat, lon: ap.lon, altM: ap.elevM };
    let elev: number;
    let moonAltDeg: number;
    let moonIllum = 1;
    if (livingSkyOn) {
      const ms = date.getTime();
      const sunSt = sunPosition(ms, obs.lat, obs.lon, obs.altM);
      elev = sunSt.altDeg; // geométrica manda em dia/noite, como antes
      sunDir.set(sunSt.vec[0], sunSt.vec[1], sunSt.vec[2]); // disco com refração
      const moonSt = moonPosition(ms, obs.lat, obs.lon, obs.altM);
      moonDir.set(moonSt.vec[0], moonSt.vec[1], moonSt.vec[2]);
      moonAltDeg = moonSt.altDeg;
      moonIllum = moonSt.illum;
      skyInfo = {
        moonIllum, moonAltDeg,
        moonPhase: moonPhaseName(moonSt.elongationDeg),
      };
      drawMoonDisc(moonIllum);
      moonMat.rotation = moonBrightLimbAngle(
        [moonDir.x, moonDir.y, moonDir.z], [sunDir.x, sunDir.y, sunDir.z],
      );
    } else {
      const sp = solarPosition(date, ap.lat, ap.lon);
      elev = sp.elev;
      const sv = sunVec(elev, sp.az);
      sunDir.set(sv[0], sv[1], sv[2]);
      moonAltDeg = THREE.MathUtils.clamp(38 + Math.max(0, -elev) * 0.25, 20, 62);
      const mv = sunVec(moonAltDeg, sp.az + 180);
      moonDir.set(mv[0], mv[1], mv[2]);
      skyInfo = { moonIllum: 1, moonAltDeg, moonPhase: "Lua cheia" };
      drawMoonDisc(null);
      moonMat.rotation = 0;
    }
    const daylight = smooth(-6, 6, elev);
    const dark = 1 - smooth(-9, 2, elev);
    const warm = (1 - smooth(2, 28, elev)) * smooth(-5, 3, elev);
    const over = wx.cloud >= 0.97 ? 1 : THREE.MathUtils.clamp(wx.cloud * 0.8 + Math.min(1, wx.precip / 3 + wx.snow) * 0.5, 0, 1);
    st.elev = elev; st.dark = dark; st.daylight = daylight; st.over = over;
    // atmosfera física: parâmetros da meteorologia do OBSERVADOR (wx já
    // vem ancorado nele pelo motor); cobertura efetiva inclui precipitação
    lastParams = { ...atmosphereParamsFromWeather(wx), cloud01: Math.max(wx.cloud, over * 0.85) };
    const physSun = physicalOn ? sunColorLut(elev, lastAltitudeMslM, lastParams) : null;
    const physSky = physicalOn ? skyRadiance(0.02, 0, elev, lastAltitudeMslM, lastParams) : null;

    for (const u of skyUniforms) {
      // reflexos PMREM coerentes: turbidez/Mie reais quando físico
      u.turbidity.value = physicalOn ? THREE.MathUtils.clamp(linkeTurbidity(lastParams), 1.5, 30) : 2 + warm * 4 + over * 6;
      u.rayleigh.value = physicalOn ? 1.0 : Math.max(0.35, 0.9 + warm * 1.3 - over * 0.5);
      u.mieCoefficient.value = physicalOn ? THREE.MathUtils.clamp(mieBetaSurface(lastParams) * 60, 0.001, 0.03) : 0.003 + over * 0.008;
      u.mieDirectionalG.value = 0.75;
      u.sunPosition.value.copy(sunDir);
    }
    // overcast fecha o céu por completo (opacidade 1); parcial só embacia
    baseOverOpacity = wx.cloud >= 0.97 ? 1 : over * 0.55 * (0.25 + 0.75 * daylight);
    overMat.uniforms.uOpacity.value = baseOverOpacity;
    (overMat.uniforms.uColor.value as THREE.Color).copy(mixC(0x0d1119, 0xc3ccd4, daylight)).lerp(new THREE.Color(0xb98d72), warm * 0.4);

    // luz direcional: Sol ou Lua
    const sunClearI = 2.1 * smooth(-1, 14, elev);
    const sunI = sunClearI * (1 - 0.82 * over);
    // luar físico: fase × altura (Lua nova/baixa não ilumina; cheia alta
    // ilumina como o clássico). Clássico: 0,5·dark fixo, como antes.
    const moonClearI = livingSkyOn
      ? 0.55 * dark * moonlightFactor(moonIllum, moonAltDeg)
      : 0.5 * dark;
    const moonI = moonClearI * (1 - 0.5 * over);
    clearSunI = Math.max(sunClearI, moonClearI) * (0.55 + 0.45 * glare);
    sunIsMoon = sunI < moonI;
    classicClearSunI = clearSunI;
    if (sunI >= moonI) {
      sun.color.copy(mixC(0xfff3e4, 0xff9c55, warm));
      sun.intensity = sunI * (0.55 + 0.45 * glare);
      baseSunI = sun.intensity;
      classicBaseSunI = baseSunI;
      lightDir.copy(sunDir);
    } else {
      sun.color.set(0x9db4e0);
      sun.intensity = moonI;
      baseSunI = moonI;
      classicBaseSunI = moonI;
      lightDir.copy(moonDir);
    }
    hemi.color.copy(mixC(0x20304f, 0xa7c3e6, daylight));
    hemi.groundColor.copy(mixC(0x0b0b0e, 0x4a4a3a, daylight));
    if (physSky) {
      // luz ambiente coerente com o céu calculado (zênite+horizonte / solo)
      hemi.color.setRGB(
        Math.min(1.15, physSky.ambientSky[0] * 1.7),
        Math.min(1.15, physSky.ambientSky[1] * 1.7),
        Math.min(1.15, physSky.ambientSky[2] * 1.7));
      hemi.groundColor.setRGB(
        Math.min(0.8, physSky.ambientGround[0] * 1.6 + 0.03),
        Math.min(0.8, physSky.ambientGround[1] * 1.6 + 0.03),
        Math.min(0.8, physSky.ambientGround[2] * 1.6 + 0.02));
    }
    hemi.intensity = (0.2 + 0.18 * daylight) * (1 + 0.35 * over);
    scene.environmentIntensity = (0.1 + 0.2 * daylight) * (1 - 0.25 * over);

    // névoa: cor do horizonte + visibilidade real
    const dayFog = mixC(0x8fb8dd, 0xd1a283, warm);
    const fogC = mixC(0x070b18, 0x070b18, 0).lerp(dayFog, daylight);
    clearFogColor.copy(fogC); // horizonte de céu aberto (sem o cinza do overcast)
    fogC.lerp(mixC(0x05070c, 0xaebac4, daylight), over * 0.45);
    (scene.fog as THREE.FogExp2).color.copy(fogC);
    (scene.background as THREE.Color).copy(fogC);
    const vis = Math.max(500, Math.min(wx.visM, 45000));
    // físico: fog vira AIRLIGHT — cor do ar no horizonte + densidade da
    // extinção real (β de Rayleigh/Mie na superfície); o update afina
    // com a densidade na altitude do observador
    if (physSky) fogC.setRGB(physSky.horizon[0], physSky.horizon[1], physSky.horizon[2]);
    const baseDens = physicalOn
      ? fogExp2Density(lastParams, 0)
      : THREE.MathUtils.clamp(1.2 / vis, 2.6e-5, 2.4e-3);
    st.baseFogDensity = baseDens;
    st.baseFogColor.copy(fogC);
    (scene.fog as THREE.FogExp2).color.copy(fogC);
    (scene.background as THREE.Color).copy(fogC);
    (scene.fog as THREE.FogExp2).density = baseDens;
    clearExposure = THREE.MathUtils.lerp(0.72, 0.4, daylight) * (0.78 + 0.22 * glare);
    baseExposure = clearExposure * (1 + 0.25 * over);
    renderer.toneMappingExposure = baseExposure;

    // nuvens dinâmicas: a cor é a LUZ que bate nelas (sol/hemisfério pela
    // hora) — branco de dia, quente no crepúsculo, escura à noite (sem luz
    // própria). Cobertura NÃO acinzenta: sombra só na base/autosombra e no
    // CB (shade por puff em clouds.ts); raio acende por dentro à parte.
    cloudTintC.copy(mixC(0x11182a, 0xffffff, daylight)).lerp(new THREE.Color(0xffb892), warm * 0.55);
    if (physSun && !sunIsMoon) {
      // nuvem iluminada pela cor calculada do Sol (crepúsculo avermelha)
      const mx = Math.max(0.02, physSun.rgb[0], physSun.rgb[1], physSun.rgb[2]);
      cloudTintC.lerp(_sunNorm.setRGB(physSun.rgb[0] / mx, physSun.rgb[1] / mx, physSun.rgb[2] / mx), 0.5);
    }
    clouds.setWeather(wx);
    baseSunGlow = daylight * (1 - over * 0.7);
    clearSunGlow = daylight;
    clouds.setAppearance(cloudTintC, 0.58 + 0.38 * Math.max(wx.cloud, over), lightDir, baseSunGlow);

    // noite: estrelas/planetas reais (posição pela data/hora e lat/lon do
    // OBSERVADOR no céu vivo, do aeroporto no clássico; cobertura de
    // nuvens esconde proporcionalmente, overcast zera), lua, luzes
    lastCloudCover = Math.max(wx.cloud, over);
    nightSky.setEnvironment(date, obs.lat, obs.lon, dark, lastCloudCover);
    skyDome.setEnvironment(sunDir, dark, elev, lastCloudCover);
    // sempre visível: em altitude alta as brilhantes aparecem mesmo de dia
    // (o shader decide pela magnitude limite)
    nightGroup.visible = true;
    if (livingSkyOn) {
      // Lua física também de dia (pálida) e no crepúsculo; some abaixo do
      // horizonte e na fase nova sobra só o earthshine do desenho
      const moonVis = (1 - 0.55 * daylight) *
        (0.10 + 0.90 * Math.pow(moonIllum, 0.65)) *
        smooth(-2, 2, moonAltDeg);
      baseMoonOpacity = moonVis * (1 - 0.75 * over);
      clearMoonOpacity = moonVis;
    } else {
      baseMoonOpacity = dark * (1 - 0.75 * over);
      clearMoonOpacity = dark;
    }
    if (physicalOn) {
      // Lua esmaece E avermelha pela transmitância da coluna na direção
      // dela (extinção da etapa 4, por canal — Lua baixa fica laranja)
      const mt = celestialTransmittance(moonDir.y, lastAltitudeMslM, lastParams);
      baseMoonOpacity *= mt[1];
      clearMoonOpacity *= mt[1];
      moonMat.color.setRGB(2.4 * mt[0], 2.4 * mt[1], 2.4 * mt[2]);
    } else {
      moonMat.color.setRGB(2.4, 2.4, 2.4);
    }
    moonMat.opacity = baseMoonOpacity;
    // satélites reais: ambiente p/ visibilidade/extinção + busca
    // preguiçosa só no crepúsculo/noite (de dia não gasta rede)
    const celSat = physicalOn ? celestialTransmittance(1, lastAltitudeMslM, lastParams) : null;
    satellites.setEnvironment({
      lat: obs.lat, lon: obs.lon, altM: obs.altM,
      dark01: dark, cloud01: lastCloudCover,
      celTau: celSat
        ? [-Math.log(Math.max(1e-4, celSat[0])), -Math.log(Math.max(1e-4, celSat[1])), -Math.log(Math.max(1e-4, celSat[2]))]
        : null,
    });
    if (realSatellitesOn && elev < 8) satellites.ensureLoaded();
    // meteoros: efemérides p/ data/local do observador; poluição
    // luminosa ESTIMADA (sem mapa de brilho do céu): aeroporto/cidade
    // perto do solo + visibilidade baixa = céu lavado; subir recupera
    // (meteors.ts aplica a altitude). Lua entra fase × altura.
    meteorEnvBase = {
      ms: date.getTime(), latDeg: obs.lat, lonDeg: obs.lon,
      observerAltM: obs.altM, dark01: dark, cloud01: lastCloudCover,
      moonIllum, moonAltDeg,
      lightPollution01: THREE.MathUtils.clamp(
        0.62 + (12000 - Math.min(12000, wx.visM)) / 30000, 0.15, 0.95),
    };
    lastMeteorCover = lastCloudCover;
    meteors.setEnvironment(meteorEnvBase);
    // reaplica o fator acima-do-teto vigente sobre os valores recém-
    // calculados (senão o domo cinza volta a cada recálculo de ambiente)
    // e invalida o cache p/ o próximo update conferir com a câmera atual
    applyAboveCloud(lastAboveK < 0 ? 0 : lastAboveK);
    lastAboveK = -1;
    if (physicalOn) refreshPhysical();
    else { skyDome.setPhysicalAtmosphere(null); nightSky.setPhysicalAtmosphere(null); }
    moon.position.copy(moonDir).multiplyScalar(28000);
    // só à noite: de dia apagadas, acendem no crepúsculo (dark sobe)
    lmesh.visible = dark > 0.03;
    emesh.visible = dark > 0.03;
    baseMesh.visible = dark > 0.03;
    lightMat.color.setScalar(THREE.MathUtils.lerp(0, 7, Math.min(1, dark * 1.6)));
    // azul quase roxo sem lavar: teto baixo de intensidade mantém a cor
    edgeMat.color.setScalar(THREE.MathUtils.lerp(0, 2.6, Math.min(1, dark * 1.6)));
    winMat.emissiveIntensity = dark * 1.15;
    towerGlass.emissiveIntensity = dark * 0.6;
    sockMat.emissiveIntensity = dark * 0.6;
    nightLights?.setDark(dark * (1 - 0.35 * over));
    // refletores do pátio: acendem no crepúsculo, cheios à noite
    for (const spot of floodSpots) spot.intensity = dark * 9500;
    floodLampMat.color.setRGB(dark * 9, dark * 7.6, dark * 5.2);
    floodConeMat.opacity = dark * 0.045;
    floodPoolMat.opacity = dark * 0.16;
    for (const m of waterMats) m.color.copy(mixC(0x08141f, 0x1d4a63, daylight));
    scars.setBrightness(0.3 + 0.7 * daylight);

    // reflexos (PMREM) só quando o céu mudou o bastante
    const now = performance.now();
    if (Math.abs(elev - lastElev) > 1.2 || Math.abs(over - lastOver) > 0.1) {
      if (now - lastRegen > 2000 || lastElev === 999) {
        lastElev = elev;
        lastOver = over;
        lastRegen = now;
        envRT?.dispose();
        envRT = pmrem.fromScene(envScene, 0, 0.1, 5000);
        scene.environment = envRT.texture;
      }
    }
  }
  setEnvironment(new Date(), wx0);

  const cloudFogC = new THREE.Color();
  return {
    sun, hemi, lightDir, layout: L, clouds, state: st,
    towerAlive: () => towerAlive,
    setAirportFallbackVisible(on: boolean) {
      if (on === fallbackVisible) return;
      fallbackVisible = on;
      for (const f of fallbackBuildings) {
        if (on) {
          f.d.alive = f.wasAlive;
          f.d.deadUntil = 0;
          f.g.visible = f.wasAlive;
          f.rubble.visible = !f.wasAlive;
        } else {
          f.wasAlive = f.d.alive;
          f.d.alive = false; // sem colisão/dano invisível duplicando o OSM
          f.d.deadUntil = Number.MAX_SAFE_INTEGER;
          f.g.visible = false;
          f.rubble.visible = false;
        }
      }
    },
    setEnvironment,
    setWaterPolygonOffset(on: boolean) {
      for (const m of waterMats) { m.polygonOffset = on; m.needsUpdate = true; }
    },
    setOceanOffset(m: number) {
      if (ocean) ocean.position.y = terrain.seaY + THREE.MathUtils.clamp(m, -100, 100);
    },
    setOceanMode(mode: OceanMode) {
      oceanMode = sanitizeOceanMode(mode);
      applyOceanMode();
    },
    oceanState() {
      return { mode: oceanMode };
    },
    setGlare(k: number) {
      glare = THREE.MathUtils.clamp(k, 0.15, 1.85);
      lastElev = 999; // força recálculo imediato na próxima chamada
      lastOver = -1;
      setEnvironment(lastDate, lastWx);
    },
    setPhysicalAtmosphere(on: boolean) {
      if (on === physicalOn) { if (on) refreshPhysical(); return; }
      physicalOn = on;
      lastElev = 999; // PMREM também volta ao clássico/físico
      lastOver = -1;
      setEnvironment(lastDate, lastWx); // recalcula tudo: desligado = clássico exato
    },
    setLivingSky(on: boolean) {
      if (on === livingSkyOn) return;
      livingSkyOn = on;
      lastElev = 999;
      lastOver = -1;
      setEnvironment(lastDate, lastWx); // desligado = céu clássico exato
    },
    setRealSatellites(on: boolean) {
      realSatellitesOn = on;
      if (on && st.elev < 8) satellites.ensureLoaded();
    },
    setMeteors(on: boolean, intensity: number) {
      meteorsOn = on;
      meteorIntensity = THREE.MathUtils.clamp(intensity, 0, 4);
    },
    setRainbowGain(gain: number) {
      opticsDome.setBowGain(gain);
    },
    setHorizonCurvature(on: boolean) {
      horizonCurvatureOn = on;
      horizonDisc.mesh.visible = on;
    },
    setPrecipOptics(on: boolean) {
      precipOpticsOn = on;
      if (!on) opticsDome.mesh.visible = false;
      opticsRefreshT = 0; // recalcula já no próximo quadro
    },
    setCloudShadowRain(on: boolean) {
      cloudShadowRainOn = on;
      shadowRain.setEnabled(on);
    },
    shadowRainState() {
      return { shadows: shadowRain.shadowCount, curtains: shadowRain.curtainCount };
    },
    horizonState() {
      const altAgl = Math.max(0, lastAltitudeMslM - (terrain.coastal ? 0 : ap.elevM));
      return {
        dipDeg: horizonDipDeg(altAgl),
        distanceKm: horizonDistanceM(altAgl) / 1000,
        primary: opticsDome.intensity.primary,
        glory: opticsDome.intensity.glory,
        fogbow: opticsDome.intensity.fogbow,
        halo: opticsDome.intensity.halo,
      };
    },
    setObserver(lat: number, lon: number, altMslM: number) {
      observer = { lat, lon, altM: altMslM };
    },
    setRenderScale(fraction: number) {
      nightSky.setPointScale(fraction);
      satellites.setPointScale(fraction);
      meteors.setPointScale(fraction);
    },
    skyState() {
      return {
        ...skyInfo,
        satellitesVisible: satellites.visibleCount,
        satellitesLoaded: satellites.loadedCount,
        meteorSummary: meteors.summary(),
        meteorsPerHour: meteors.rates?.totalPerHour ?? 0,
      };
    },
    atmosphereState() {
      return { on: physicalOn, params: lastParams, observerAltMslM: lastAltitudeMslM };
    },
    updateShadow(anchor: THREE.Vector3) {
      const texel = (sc.right - sc.left) / sun.shadow.mapSize.x;
      const d = lightDir;
      const rx = _shX.set(0, 1, 0).cross(d).normalize();
      const ry = _shY.crossVectors(d, rx).normalize();
      // projeta o jogador no plano da luz e QUANTIZA o centro da shadow camera à
      // grade de texels: o mapa de sombras só se move em saltos de 1 texel inteiros,
      // mantendo os padrões de filtro PCF idênticos entre quadros → sem tremulação.
      const ax = anchor.dot(rx), ay = anchor.dot(ry);
      const qx = Math.round(ax / texel) * texel;
      const qy = Math.round(ay / texel) * texel;
      _shC.copy(anchor).addScaledVector(rx, qx - ax).addScaledVector(ry, qy - ay);
      sun.target.position.copy(_shC);
      sun.target.updateMatrixWorld();
      sun.position.copy(_shC).addScaledVector(d, 3000);
      sun.updateMatrixWorld();
    },
    update(dt, t, camera, eye, wind, playerPos, inCloud = 0, isCB = false, simMs?: number) {
      skyDome.mesh.position.copy(camera.position);
      overDome.position.copy(camera.position);
      nightGroup.position.copy(camera.position);
      nightSky.update(t / 1000); // relógio da cintilação das estrelas
      // satélites reais: interpolação por quadro entre propagações a 2 Hz
      satellites.update(simMs ?? lastDate.getTime(), realSatellitesOn);
      // meteoros: dt REAL (acelerar o relógio muda a data/taxa, não
      // despeja meteoro); cobertura efetiva recalculada ao furar teto
      if (meteorEnvBase) {
        const coverNow = Math.max(lastCloudCover * (1 - Math.max(0, lastAboveK)), inCloud);
        if (Math.abs(coverNow - lastMeteorCover) > 0.08) {
          lastMeteorCover = coverNow;
          meteors.setEnvironment({ ...meteorEnvBase, cloud01: coverNow, observerAltM: ap.elevM + camera.position.y });
        }
      }
      meteors.update(dt, meteorsOn, meteorIntensity);
      // altitude da câmera: degradê do céu + magnitude limite das estrelas;
      // dentro de nuvem (inCloud) a cobertura efetiva fecha o céu
      const altitudeM = ap.elevM + camera.position.y;
      lastAltitudeMslM = altitudeM;
      skyDome.setAltitude(altitudeM);
      nightSky.setAtmosphere(sunDir, altitudeM);
      // atmosfera física acompanha a altitude do observador (throttle:
      // ~2 Hz ou 150 m de mudança — LUT/analítico, custo desprezível)
      physRefreshT -= dt;
      if (physicalOn && (physRefreshT <= 0 || Math.abs(altitudeM - physRefreshAlt) > 150)) {
        physRefreshT = 0.5;
        refreshPhysical();
      }
      // teto das nuvens: acima dele o cinza/névoa da tempestade acaba e o
      // céu azul abre (nem o maior CB passa do teto — ver cloudCeilingM)
      const aboveK = aboveCloudK(camera.position.y, clouds.ceilingM());
      if (Math.abs(aboveK - lastAboveK) > 0.005) {
        lastAboveK = aboveK;
        if (physicalOn) refreshPhysical(); // cinza físico sai ao furar o teto
      }
      applyAboveCloud(aboveK); // todo quadro: setEnvironment não ressuscita o cinza
      const effectiveCover = Math.max(lastCloudCover * (1 - aboveK), inCloud);
      nightSky.setCloudCover(effectiveCover);
      skyDome.setCloudCover(effectiveCover);
      if (nightLights) {
        const p = playerPos ?? eye;
        const fov = (camera as THREE.PerspectiveCamera).fov ?? 60;
        nightLights.update(p.x, p.z, performance.now(), renderer.domElement.height / (2 * Math.tan((fov * Math.PI) / 360)));
      }
      clouds.update(dt, t / 1000, (playerPos ?? camera.position).x, (playerPos ?? camera.position).z, wind, camera.position);
      // etapa 9: sombra projetada + cortina por célula, do mesmo campo.
      // Vento baixo p/ o cisalhamento da cortina = vento da simulação.
      if (cloudShadowRainOn) {
        shadowRain.update(
          dt, t / 1000, clouds.fieldCells(),
          clouds.precipInput(wind.x, wind.z),
          sunDir, st.daylight, camera.position,
        );
      }
      // ---- etapa 8: curvatura ancorada na câmera + horizonte distante
      setCurvatureUniform(horizonCurvatureOn, camera.position.x, camera.position.z);
      horizonDisc.mesh.visible = horizonCurvatureOn;
      if (horizonCurvatureOn) {
        const baseY = ocean ? ocean.position.y : terrain.coastal ? terrain.seaY + 0.3 : -15;
        horizonDisc.update(camera.position.x, camera.position.z, baseY);
      }
      // aparência disco+degradê do solo é fechada DEPOIS do fog do
      // quadro (abaixo): mesma cor nos dois, sem atraso — era uma das
      // frestas por onde o quadrado dos tiles aparecia em altitude
      // oceano acompanha a câmera SEMPRE (voo longo: com ou sem
      // curvatura, a borda do plano fica a ~70 km e o disco fecha o
      // resto). Snap em múltiplos de 1024 m: período exato das
      // ondulações procedurais e do normal map (16 m) — o padrão não
      // nada nem salta ao reposicionar, longe da origem inclusive.
      if (ocean) {
        ocean.position.x = Math.round(camera.position.x / OCEAN_SNAP_M) * OCEAN_SNAP_M;
        ocean.position.z = Math.round(camera.position.z / OCEAN_SNAP_M) * OCEAN_SNAP_M;
        oceanUniforms.uOceanTime.value = t / 1000;
        oceanUniforms.uOceanMeshXZ.value.set(ocean.position.x, ocean.position.z);
        oceanUniforms.uOceanCamXZ.value.set(camera.position.x, camera.position.z);
        oceanUniforms.uOceanCamY.value = camera.position.y - ocean.position.y;
        oceanUniforms.uOceanSky.value.copy((scene.fog as THREE.FogExp2).color);
        oceanUniforms.uOceanUpView.value.set(0, 1, 0).transformDirection(camera.matrixWorldInverse);
        oceanUniforms.uOceanViewRot.value.setFromMatrix4(camera.matrixWorldInverse);
        oceanMaskCheckT -= dt;
        if (oceanMaskCheckT <= 0) {
          oceanMaskCheckT = 0.5;
          if (oceanMode === "realista") refreshOceanMaskTexture();
        }
      }
      // ---- etapa 8: ótica da precipitação (intensidade a ~4 Hz; o
      // domo segue a câmera todo quadro p/ o ângulo ser exato)
      opticsDome.followCamera(camera.position);
      opticsRefreshT -= dt;
      if (opticsRefreshT <= 0) {
        opticsRefreshT = 0.25;
        const inten = precipOpticsIntensity({
          sunElevDeg: st.elev,
          precipMmH: lastWx.precip,
          rainAhead01: rainAhead01(
            clouds.weatherCells(), camera.position.x, camera.position.z, sunDir.x, sunDir.z,
          ),
          cloudCover01: Math.max(lastWx.cloud, st.over),
          humidity01: lastWx.humidity / 100,
          visM: lastWx.visM,
          cirrus01: lastWx.cloudHigh ?? (lastWx.cloudKind === "cirrus" ? lastWx.cloud : 0),
          aboveCloud01: aboveK,
          inCloud01: inCloud,
        });
        opticsDome.setState(sunDir, inten, precipOpticsOn);
      }
      // imersão dentro de nuvens densas / cumulonimbus: visibilidade cai abruptamente
      const fog = scene.fog as THREE.FogExp2;
      if (inCloud > 0.02) {
        const dense = (isCB ? 0.0085 : 0.0045) * inCloud;
        fog.density = Math.max(st.baseFogDensity, dense);
        cloudFogC.copy(st.baseFogColor).lerp(new THREE.Color(isCB ? 0x3b424d : 0xdbe3ec).multiplyScalar(0.18 + 0.82 * st.daylight), inCloud * 0.85);
        fog.color.copy(cloudFogC);
        (scene.background as THREE.Color).copy(cloudFogC);
      } else {
        // névoa/haze é da camada baixa: afina com a altitude e some acima
        // do teto das nuvens; a cor volta ao horizonte azul de céu aberto
        // físico: airlight afina com a densidade REAL na altitude do
        // observador (aerossóis somem rápido, moléculas devagar)
        const thinK = physicalOn
          ? Math.pow(relativeDensity(altitudeM, lastParams), 0.85)
          : Math.exp(-Math.max(0, camera.position.y) / 6500);
        fog.density = st.baseFogDensity * thinK * (1 - aboveK * 0.92);
        fog.color.copy(st.baseFogColor).lerp(clearFogColor, aboveK);
        (scene.background as THREE.Color).copy(fog.color);
      }
      // disco do horizonte + degradê radial do solo com o fog FINAL do
      // quadro: o terreno vira exatamente a cor do disco antes da
      // borda quadrada dos tiles — nenhum quadrado, em nenhuma
      // altitude (23 mil pés inclusive), com ou sem curvatura
      {
        const glint = horizonCurvatureOn && terrain.coastal
          ? st.daylight * smooth(1, 10, st.elev) * (1 - st.over * 0.85) * 0.55 : 0;
        // visibilidade inclinada cresce com a altitude: o haze do
        // disco acompanha (senão a 42k o chão distante lava p/ o
        // cinza do fog de superfície mesmo com atmosfera física off)
        const hazeDistM = THREE.MathUtils.clamp(
          lastWx.visM * 2.4 * (1 + Math.max(0, camera.position.y) / 2200), 26000, 420000);
        _discBase.copy(mixC(0x0a1622, terrain.coastal ? 0x1d4a63 : 0x4a5548, st.daylight));
        if (!horizonCurvatureOn) _discBase.copy(fog.color); // sem disco: solo some no fundo/fog
        _discFog.copy(fog.color);
        if (horizonCurvatureOn) {
          horizonDisc.setAppearance({
            base: _discBase, fog: _discFog, sunDir, glint, hazeDistM,
            fogDensity: fog.density,
          });
        }
        const range = horizonFadeRange(terrain.frame.S, terrain.mode === "procedural");
        setHorizonFadeAppearance({
          base: _discBase, fog: _discFog, sunDir, glint, hazeDistM,
          fogDensity: fog.density,
          camX: camera.position.x, camZ: camera.position.z, camY: camera.position.y,
          fadeStartM: range.startM, fadeEndM: range.endM,
        });
      }
      for (const n of waterNormals) {
        n.offset.x += dt * 0.012;
        n.offset.y += dt * 0.006;
      }
      // biruta aponta para onde o vento sopra e se levanta com a intensidade
      const ws = Math.hypot(wind.x, wind.z);
      if (ws > 0.2) sockG.rotation.y = Math.atan2(-wind.z, wind.x);
      sockG.rotation.z = -THREE.MathUtils.clamp(1 - ws / 7, 0, 1) * 1.1;
      const phase = (t % 500) / 500;
      const k = Math.floor(phase * (rabbit.length + 6));
      rabbit.forEach((s, i) => (s.visible = st.dark > 0.03 && i === k));
      towerBeacon.visible = Math.sin(t * 0.004) > 0;
      const rel = eye.clone().sub(L.papi);
      const along = -rel.dot(L.dir);
      const horiz = Math.max(1, Math.hypot(rel.x, rel.z));
      const ang = along > 0 ? THREE.MathUtils.radToDeg(Math.atan2(eye.y - 1, horiz)) : -1;
      papi.forEach((m, i) => (m.material as THREE.MeshBasicMaterial).color.copy(ang > papiAngles[i] ? papiWhite : papiRed));
    },
  };
}