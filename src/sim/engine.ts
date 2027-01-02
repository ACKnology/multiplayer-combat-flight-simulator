import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { AIRCRAFT, byId, computeMassKg, fuelFlowKgPerSec, type AircraftSpec, type WeaponKind } from "./aircraft";
import { applyLightBrightness, attachSingleLabel, beaconOnAt, buildAircraft, gearGatedLightOn, labelOpacity, labelWorldHeight, makeLabel, strobeOnAt, stripAircraftLabels, type AircraftLightKind, type AircraftModel } from "./models";
import { buildWorld, computeLayout, flatZones, placeFacilities, insideRunway, type World, type Layout } from "./world";
import { DEFAULT_OCEAN_MODE, sanitizeOceanMode, type OceanMode } from "./ocean";
import { setPolygonOffsetSign } from "../lib/depthMode";
import { Terrain, groundHeight, isWater, setActiveTerrain, type Quality } from "./terrain";
import { GeoFrame, normalizeLon, type MapProvider } from "./geo";
import { renderShiftFor, shouldReanchor, greatCircleM, longFlightSummary } from "./longFlight";
import { AIRPORTS } from "./airports";
import { FX, attachHole, clearHoles, makeHolePool, type HolePool } from "./fx";
import { Scars } from "./scars";
import { DamageRegistry, segSphere, type Damageable, type WeaponType } from "./damage";
import { WeaponSystem, type PlayerState, type Warning } from "./weapons";
import { TrafficSystem, type TrafficPlane, type TrafficWP } from "./traffic";
import {
  normalizeAtcLanguageMode, resolveAtcLanguage, translateRadioText,
  type AtcLanguage, type AtcLanguageMode,
} from "../lib/atc/language";
import { LiveTraffic, type LiveFollowState, type LiveInfo } from "./liveTraffic";
import type { FollowMode } from "./adsbRupture";
import { Precip } from "./precip";
import { FlightAudio, type EmitterParams, type RollSurface } from "./sound";
import { loadAudioLab, profileForAircraft } from "./audioProfiles";
import { orbitDrag, pinchZoom, touchDist } from "./touchCam";
import { allowContextMenu, classifyPointerTarget, decideRightClick } from "./rightClick";
import { DynamicResolution, dynResPixelRatio, qualityPixelRatioCap } from "./dynamicResolution";
import { normalizeLabelMode, planeLabelsOn, shipLabelsOn, type LabelMode } from "./labelMode";
import { classifyCameraDragTarget, decideCameraDrag } from "./cameraDrag";
import {
  wreckCamStart, wreckOrbit, wreckWheelZoom, wreckPinchZoom, wreckPan,
  wreckCamOffset, type WreckCam,
} from "./wreckCam";
import { inferEngine01, phaseEngine01, reverseEnvelope, shouldBoom } from "./soundField";
import { deriveParams, stepFlight, collisionDamage, jetThrustFactor, type FlightParams, type FlightState } from "./flightModel";
import {
  createGearLegs, resetGearLegs, stepGearLegs, damageGearLeg, applyLegLoad,
  gearPosAverage, gearIndicators, GEAR_LEG_IDS, GEAR_LEG_LABEL,
  type GearLegs, type GearLegId, type GearIndicator,
} from "./gearLegs";
import { geometryFromTriangles, type AircraftGeometry } from "./aircraftGeometry";
import {
  classifyImpact, aeroDamage, stepOverspeed, PART_LABEL, BREAKUP_PARTS,
  explosionSize, explosionThreshold, fireIntensity,
  type PartId, type ImpactResult, type ContactKind, type OverspeedState,
} from "./damageModel";
import type { WeatherRadarCell } from "./clouds";
import { createAircraftVisual, defaultMaxTextureSize, type VisualDiagnostics } from "@/lib/aircraft/factory";
import type { ImportedVisual } from "@/lib/aircraft/importedVisual";
import type { ImportedModelRef } from "@/lib/aircraft/catalog/client";
import { tzOf, type Airport } from "./airports";
import { headLookTarget, stepHeadLook, HEAD_LEAN_MAX_M, HEAD_PITCH_DOWN_MAX, HEAD_PITCH_UP_MAX, HEAD_YAW_MAX, type HeadLookState } from "./headLook";
import { HEAD_TRACKING_CENTER, type HeadTrackingTarget } from "./headTracking";
import { DEFAULT_WX, airDensity, fetchWeather, startEpoch, windKt, windText, type Weather } from "./weather";
import {
  boomDelaySec, clampQnhSet, indicatedAltFt, lightningEnvelope, machConeAudible,
  clampFlybySeconds, flybyAheadM, normalizeSimWeather, simWeatherToWeather, speedMarksKt, vaporConeStrength,
  applySimPreset, parseMcpWeather, weatherToSimSettings, describeWeatherDetailed,
  type SimWeatherSettings, type SimPresetId,
} from "./climate";
import { aboveCloudK } from "./cloudModel";
import { ambientAtAltitude, condensationStrengths } from "./condensation";
import { exhaustClassFor, exhaustPlume } from "./exhaust";
import {
  circulation, contrailPersistence, engineEfficiency, estimateUpperAir,
  schmidtAppleman, vortexDecayTauS, wakeVisibility,
} from "./wake";
import { WakeSystem } from "./wakeFx";
import { ShipSystem } from "./ships";
import {
  blendWeather, segmentExtinction, shouldRefetchObserverWeather, weatherCellKey,
  OBSERVER_WX_CHECK_MS, type ObserverFix,
} from "./atmosphere";
import { CityBuildings } from "./cityBuildings";
import {
  createMcpArbitration, decideMcpCommand, localOverride, mcpCommandMode,
  pauseMcp, releaseMcp, spawnBarrier, type McpChannel, type McpCommandMode,
} from "./mcpArbitration";
import { horizonDistanceM } from "./horizonOptics";
import {
  clearFailures, describeFailures, failureFactors, injectFailure, parseFailureKind,
  parseInjectFailure, FAILURE_LABEL, type FailureState,
} from "./failures";
import { localPrecipAt, type LocalPrecip } from "./wxField";
import { applyCurvature, curvatureUniforms } from "./horizonRender";
import {
  boundingRadius, buildAircraftVolumes, contactKindForVolume, contactKinematics,
  dimsForSpec, partIdsForVolume, rotateVec, sweptContactVolumes, worldToLocal,
  VOLUME_PART_LABEL, type CapsuleVolume, type Pose, type VolumeContact,
} from "./collisionVolumes";
import {
  createPartDamage, resetPartDamage, applyLocalizedHit, stepPartDamage,
  aeroFromHealth, thrustFactor, controlFactor, hydraulics, systems,
  hpScaleForVolume, damageSummary, encodeHitWeapon, parseHitWeapon,
  HEALTH_LABEL, type PartDamageState, type HealthPartId,
} from "./partDamage";
import type { VolumePart } from "./collisionVolumes";
import {
  createEnvDamage, resetEnvDamage, envHazardAt, stepEnvDamage,
  envSummary, regionalTurbFactor, groundTurbFactor,
  NO_HAZARD, type EnvHazard, type EnvDamageState, type EnvStepEvent,
} from "./envDamage";
import type { WxCell } from "./wxField";
import type { StreamedAirport } from "@/lib/airportData";
import { slewExitState, type SlewRequest } from "./slew";

export type CameraMode = "chase" | "cockpit" | "tower" | "orbit" | "flyby";

/** seguir objeto clicado no mapa (Chris, 02/01/2027): navio real/
 *  sintético, NPC, ADS-B (perto ou só-dado longe), multiplayer e
 *  aeroporto. A câmera orbita o alvo; o CONTROLE continua na aeronave
 *  do jogador. Alvo persistente enquanto existir; se sumir, avisa e
 *  volta p/ a própria aeronave. */
export type FollowKind = "adsb" | "ship" | "npc" | "player" | "airport";
export interface FollowObjectInfo {
  kind: FollowKind; id: string; name: string;
  /** true = real (AIS/ADS-B), false = simulação, null = n/a (aeroporto) */
  real: boolean | null;
  typeLabel: string;
  lat: number; lon: number;
  altFt: number | null; speedKt: number | null; headingDeg: number | null;
  /** linhas extras da fichinha conforme a fonte (MMSI, origem/destino...) */
  extra: [string, string][];
}

export interface Snapshot {
  speedKt: number; ias: number; mach: number;
  /** altFt = altitude INDICADA (altímetro c/ QNH ajustado); trueAltFt = verdadeira */
  altFt: number; trueAltFt: number; aglFt: number; vsFpm: number;
  /** QNH ajustado no altímetro (F3/F4) e marcas da fita de velocidade (kt IAS) */
  qnhSet: number; vsKt: number; vrKt: number; vneKt: number;
  headingDeg: number; pitchDeg: number; rollDeg: number;
  throttle: number; afterburner: boolean; gForce: number;
  engineOn: boolean; rpm: number;
  fuelPct: number; gear: boolean; gearPos: number; flaps: number; brake: boolean; brakeProg: number;
  /** trem por perna (etapa 2): três verdes — indicação, posição, trava e saúde de cada perna */
  gearLegsOn: boolean;
  gearLegs: Record<GearLegId, { pos: number; locked: boolean; health: number; collapsed: boolean; ind: GearIndicator }>;
  stall: boolean; overspeed: boolean; onGround: boolean; crashed: boolean;
  /** respawn automático ao morrer (padrão ligado); desligado, fica
      nos destroços com câmera livre até respawnar manualmente */
  autoRespawn: boolean;
  /** compensador de arfagem do piloto −100..100 (+ = nariz p/ cima) */
  trimPct: number;
  /** peças desprendidas (asa/flap/profundor/leme) e esforço de overspeed 0..1 */
  lostParts: string[]; overspeedStress: number;
  score: number; kills: number; callsign: string;
  weapon: WeaponKind;
  ammo: { cannon: number; bomb: number; missileIR: number; missileRAD: number };
  cm: { flare: number; chaff: number };
  threat: Warning | null;
  lock: { name: string; dist: number } | null;
  camera: CameraMode;
  airspaceWarning: boolean;
  radar: { x: number; y: number; kind: "traffic" | "hostile" | "player" }[];
  time: number;
  hp: number; hpMax: number; hitFlash: number; engineFire: boolean;
  repair: number; towerAlive: boolean; runway: string;
  mouse: { on: boolean; x: number; y: number };
  spoiler: number;
  speedBrake: number;
  lights: { nav: boolean; beacon: boolean; strobe: boolean; landing: boolean; cockpit: boolean };
  /** guerra declarada (tecla *); false = paz, SAMs não rastreiam nem disparam */
  warDeclared: boolean;
  /** física pelo formato da malha (branch fisica-formato) + valores derivados */
  shapePhysics: boolean;
  /** efeitos calculados (exaustão dinâmica + condensação pelo orvalho) ligados */
  calculatedEffects: boolean;
  /** atmosfera física (Sol/céu/airlight/extinção calculados) ligada */
  physicalAtmosphere: boolean;
  /** colisão pela geometria (volumes por peça) ligada */
  geometryCollision: boolean;
  /** prédios destrutíveis do OpenStreetMap ligados + ativos no LOD */
  osmBuildings: boolean;
  osmBuildingsActive: number;
  /** arbitragem local × MCP: quem comanda agora (indicador + botão F8) */
  mcpControl: {
    bridgeActive: boolean; paused: boolean; mode: McpCommandMode;
    latched: McpChannel[]; autopilotOn: boolean;
  };
  /** céu vivo (relógio astronômico + Lua física) ligado + fase atual */
  livingSky: boolean;
  moonIllumPct: number;
  moonPhase: string;
  /** satélites reais (CelesTrak) ligados + visíveis agora */
  realSatellites: boolean;
  satellitesVisible: number;
  /** meteoros (efemérides) ligados + chuva dominante/taxa visível */
  meteors: boolean;
  meteorSummary: string;
  meteorsPerHour: number;
  /** curvatura real do horizonte (etapa 8) + dip/distância atuais */
  horizonCurvature: boolean;
  horizonDipDeg: number;
  horizonDistanceKm: number;
  /** ótica da precipitação (etapa 8) + intensidades vigentes 0..1 */
  precipOptics: boolean;
  /** radar WX orgânico (etapa 9) ligado */
  wxRadarOrganic: boolean;
  /** sombra de nuvem + chuva localizada (etapa 9) + estado atual */
  cloudShadowRain: boolean;
  /** esteira de turbulência (etapa 10) + segmentos vivos e força atual em você */
  wakeTurbulence: boolean;
  wakeSegments: number;
  wakeInducedMs: number;
  /** esteira de condensação (etapa 10) + critério/persistência no seu nível */
  contrail: boolean;
  contrailSegments: number;
  contrailForms: boolean;
  contrailMarginC: number;
  contrailRhIcePct: number;
  contrailPersistent: boolean;
  /** som das outras aeronaves (Frente 5) + emissores ativos no pool */
  otherAircraftSound: boolean;
  /** NPC com física e inteligência (Frente 6) + LOD atual dos NPC */
  npcPhysics: boolean;
  npcPhysicsLabel: string;
  /** NPCs do circuito ligados (Opções; padrão ligado) */
  npcsOn: boolean;
  emittersActive: number;
  emittersLabel: string;
  /** som de impacto/crack (Frente 5/7) ligado */
  impactSound: boolean;
  /** dano localizado completo (Frente 7) + resumo da pior peça */
  localizedDamage: boolean;
  damageSummary: string;
  /** ruptura ADS-B (Frente 8) + cópias rompidas agora */
  adsbRupture: boolean;
  adsbRuptureLabel: string;
  /** navios AIS real + sintético de porto: ligado + resumo da área */
  ships?: boolean;
  shipsLabel?: string;
  /** oceano A/B (realista/fosco/espelho/satelite) + FPS médio p/ comparar
   *  o custo de cada modo na mesma cena */
  oceanMode: OceanMode;
  fps: number;
  /** escala dinâmica de resolução ligada + fração atual do teto do
      preset (1 = cheia) e pixelRatio efetivo, p/ indicador nas Opções */
  dynamicResolution: boolean;
  renderScalePct: number;
  renderPixelRatio: number;
  /** etiquetas 3D: desligadas (padrão) / navios / aviões / ambos */
  labelMode: LabelMode;
  /** danos ambientais (Frente 9) + estado local agora */
  envDamage: boolean;
  envSummary: string;
  /** voo longo (Frente 10) + estado geográfico agora */
  longFlight: boolean;
  longFlightSummary: string;
  icePct: number;
  antiIce: boolean;
  hail01: number;
  shear01: number;
  radioOut: boolean;
  /** checkbox de acompanhamento: simulado avariado × fantasma real */
  followMode: FollowMode;
  /** som híbrido (amostras por regime + procedural) + estado do banco */
  hybridSound: boolean;
  sampleBankStatus: string;
  cloudShadows: number;
  precipCurtains: number;
  localPrecip01: number;
  localPrecipKind: string;
  opticsPrimary: number;
  opticsGlory: number;
  opticsFogbow: number;
  opticsHalo: number;
  shapeGeo: { source: string; cgStationPct: number; wingArea: number; tailArea: number; wingArmM: number; tailArmM: number; thrustYM: number } | null;
  rudderCoupled: boolean;
  massKg: number; fuelKg: number; weaponsKg: number;
  gearCompression: number;
  inCloud: number; inCB: boolean;
  paused: boolean; muted: boolean;
  /** audio de ambiente/aeronave bloqueado pelo navegador (autoplay):
   *  indicador discreto ate a primeira interacao desbloquear */
  audioLocked?: boolean;
  followHex: string | null;
  /** objeto seguido pela câmera (fichinha ao vivo); null = própria aeronave */
  followObject: FollowObjectInfo | null;
  /** modo SLEW (F9/botão no mapa): posicionar no mapa/altitude e sair voando */
  slew?: { on: boolean; altFt: number; speedKt: number; headingDeg: number };
  followed: LiveFollowState["info"] | null;
  simMs: number; timeScale: number; sunEl: number;
  wx: { summary: string; tempC: number; wind: string; windKt: number; windDir: number; visKm: number; cloud: number; qnh: number; precip: number; live: boolean; simulated: boolean; mode: "live" | "manual"; preset: string | null };
  /** defeitos injetados via MCP ativos (camada separada do dano real) */
  failures: { kind: string; label: string; intensity: number; activeForSec: number }[];
  adsb: LiveInfo;
}

export interface RadarContact {
  id: string; hex?: string; x: number; z: number; altFt: number; gsKt: number; hdg: number; vx: number; vz: number;
  callsign: string; type: string; kind: "traffic" | "player" | "hostile" | "missile";
}

export interface RadarData {
  self: { x: number; z: number; hdg: number; altFt: number; gsKt: number; callsign: string };
  contacts: RadarContact[];
  weatherCells: WeatherRadarCell[];
  /** etapa 9: radar WX orgânico ligado + contexto p/ amostrar o campo
      (tilt/eco de solo/atenuação) sem o RadarView conhecer o motor */
  wxOrganic: boolean;
  wxMeta: {
    altAglM: number; precipMmH: number; snowCmH: number; hail01: number;
    thunder: boolean; code: number; humidity01: number; tempC: number;
  };
  windDir: number;
  windKt: number;
  selectedHex: string | null;
  runways: { x1: number; z1: number; x2: number; z2: number; id1: string; id2: string; active: boolean }[];
  thr: { x: number; z: number; dx: number; dz: number };
  tower: { x: number; z: number };
  icao: string;
}

export interface MapData {
  self: { lat: number; lon: number; hdg: number; altFt: number; gsKt: number; callsign: string };
  trail: [number, number, number][]; // lat, lon, altFt (cor do trajeto por altitude)
  adsb: { hex: string; cs: string; type: string; lat: number; lon: number; altFt: number; gsKt: number; trackDeg: number; onGround: boolean }[];
  traffic: { id: string; cs: string; lat: number; lon: number; hdg: number }[];
  players: { id: string; cs: string; lat: number; lon: number; hdg: number }[];
  selfId?: string;
  runways: { lat1: number; lon1: number; lat2: number; lon2: number; id1: string; id2: string; active: boolean }[];
  selectedHex: string | null;
  followHex: string | null;
  /** objeto seguido (anel no mapa) */
  followTarget?: { kind: FollowKind; id: string } | null;
  icao: string;
  /** aeroportos do mundo próximos (OurAirports, streaming): marcador
   *  longe, pista pousável perto — opcional p/ não quebrar consumidores */
  airports?: { ident: string; name: string; lat: number; lon: number; distKm: number; longestM: number }[];
  /** navios (AIS real identificado / sintético de porto): marcador no mapa */
  ships?: { id: string; name: string; lat: number; lon: number; hdg: number; sogKt: number; real: boolean; kind: string }[];
  /** modo SLEW: estado p/ o painel do mapa (controles só com slew ativo) */
  slew?: { on: boolean; altFt: number; speedKt: number; headingDeg: number };
}

export interface RemoteState {
  id: string; callsign: string; aircraft: string;
  x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number;
  vx: number; vy: number; vz: number; speed: number; gear: boolean; hp: number; alive: boolean;
  flares: number; chaff: number;
}

export interface EngineOpts {
  aircraftId: string;
  callsign: string;
  airport: Airport;
  runway: string;
  mapProvider: MapProvider;
  quality: Quality;
  timeMode: "real" | "custom";
  startHour: number;
  liveWeather: boolean;
  /** clima simulado do hangar (preset/manual); null/ausente = real ou padrão */
  simWeather?: SimWeatherSettings | null;
  /** 0 = brilho mínimo, 1 = máximo (slider de vídeo do hangar) */
  glare?: number;
  rudderCoupled?: boolean;
  /** local de nascimento: "apron" (pátio, padrão) ou "runway" (pista) */
  spawnLocation?: "apron" | "runway";
  /** modelo visual importado (PRD 03); ausente = geometria procedural. A física não muda. */
  importedVisual?: ImportedModelRef | null;
  arcade: boolean;
  onSnapshot: (s: Snapshot) => void;
  onRadio: (callsign: string, text: string, kind: "pilot" | "atc" | "system", lang?: AtcLanguage, voiceGender?: "male" | "female") => void;
  onLoading: (text: string, pct: number) => void;
  onReady: () => void;
  onRemoteHit: (targetId: string, dmg: number, weapon: string) => void;
  onKilled: (by: string | null, cause: string) => void;
  /** log/dashboard (banco): tiro, explosão, crash, splash, kill, morte */
  onEvent?: (kind: string, detail: Record<string, unknown>) => void;
}

interface Remote {
  model: AircraftModel; label: THREE.Sprite; st: RemoteState; t: number; dmg: Damageable;
  alive: boolean; lastHitByMe: number; spec: AircraftSpec; fl: number; ch: number;
  holes: HolePool;
}

const KTS = 1.94384, FT = 3.28084;
const UP = new THREE.Vector3(0, 1, 0);
const ZERO_VEL = new THREE.Vector3();
const WEAPON_DMG: Record<string, number> = { f16: 16, a10: 30, su35: 26, fa18: 16 };
const clamp = THREE.MathUtils.clamp;
/**
 * HEAT HAZE (refração do ar quente atrás da turbina) — calibração num lugar só.
 * amp: amplitude da distorção em UV (0,011 parecia água; 0,0028 sumiu;
 * 0,0056 = meio-termo visível). Tremulação RÁPIDA e pequena (calor real),
 * perfil zero colado na saída, pico alguns metros atrás, some no fim.
 */
const HEAT_HAZE = { amp: 0.0056, noiseScale: 230, speedA: 26, speedB: 19, speedC: 38 };
const smooth01 = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export class FlightEngine {
  spec: AircraftSpec;
  opts: EngineOpts;
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  frame: GeoFrame;
  layout: Layout;
  terrain: Terrain;
  registry = new DamageRegistry();
  fx: FX;
  scars: Scars;
  precip: Precip;
  model: AircraftModel;
  /** GLB importado em uso (null = procedural) e diagnóstico do último carregamento */
  private imported: ImportedVisual | null = null;
  visualDiagnostics: VisualDiagnostics | null = null;
  world!: World;
  weapons!: WeaponSystem;
  traffic!: TrafficSystem;
  live!: LiveTraffic;
  ready = false;
  /** aeroportos transmitidos por proximidade (OurAirports) */
  private streamedAirports: (StreamedAirport & { distKm: number })[] = [];
  private airportsFetchAt = 0;
  private airportsFetchLat = 999;
  private airportsFetchLon = 999;
  private airportsFetching = false;

  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  quat = new THREE.Quaternion();
  throttle = 0;
  eng = 0;
  /** motor ligado/desligado (F2 ou Ç) — nasce ligado em marcha lenta */
  engineOn = true;
  /** rotação do motor 0..1 (0 desligado, ~0,18 marcha lenta, 1 potência máxima) */
  rpm = 0.18;
  gear = true;
  gearPos = 1;
  /** canopy aberto/fechado (tecla K): som + vento na cabine */
  canopyOpen = false;
  private canopyPos = 0;
  flaps = 0;
  brake = true;
  /** freio progressivo (tecla ; segurada): 0..1, sobe/desce paulatinamente */
  brakeProg = 0;
  private brakeKeyCode: string | null = null;
  crashed = false;
  crashTimer = 0;
  /** respawn automático (Chris, 02/01/2027): nasce LIGADO
      (comportamento atual — renasce sozinho após a espera). Desligado
      nas Opções, ao morrer/explodir a aeronave fica onde caiu, sem
      timer forçando, com câmera livre orbit/zoom/pan em torno dos
      destroços, até ele respawnar manualmente (ENTER/botão). */
  private autoRespawn = true;
  /** estado da câmera livre dos destroços (respawn manual) */
  private wreckCam: WreckCam | null = null;
  private wreckPanDrag = false;
  /** 0..1: zoom-out da câmera após colisão/explosão (sobe suave, volta ao renascer) */
  private crashZoomK = 0;
  /** modelo do jogador caindo como destroço em chamas após a destruição no céu */
  private wreckFalling = false;
  fuel = 1;
  hp: number;
  hpMax: number;
  cameraMode: CameraMode = "chase";
  weapon: WeaponKind = "cannon";
  ammo: { cannon: number; bomb: number; missileIR: number; missileRAD: number };
  cm: { flare: number; chaff: number };
  clearance = { taxi: false, takeoff: false, landing: false, airspace: false };
  airspaceWarning = false;
  score = 0;
  kills = 0;
  /** etiquetas 3D por categoria (Chris, 02/01/2027): padrão DESLIGADO,
      opção persistente navios/aviões/ambos; mapa/radar não mudam */
  labelMode: LabelMode = "off";
  get planeLabelsOn(): boolean { return planeLabelsOn(this.labelMode); }
  get shipLabelsOn(): boolean { return shipLabelsOn(this.labelMode); }
  /** escala dinâmica de resolução (Chris, 02/01/2027): nasce LIGADA;
      só o canvas 3D escala, UI DOM fica nítida na resolução nativa */
  dynamicResolutionOn = true;
  private dynRes = new DynamicResolution();
  private renderCap = 1; // teto de pixelRatio do preset de qualidade
  /** etiqueta da PRÓPRIA aeronave (vistas externas; cockpit não polui) */
  private playerLabel: THREE.Sprite | null = null;
  wx: Weather = { ...DEFAULT_WX };
  simMs = Date.now();
  timeScale = 1;
  mouseMode = false;
  /** leme acoplado aos ailerons (false = independente nas teclas < / > e Q / E) */
  rudderCoupled = false;
  /** luzes — 5 nav · 6 beacon · 7 strobe · 8 pouso/táxi · L luz do cockpit */
  lights = { nav: true, beacon: true, strobe: false, landing: false, cockpit: false };
  /** QNH ajustado no altímetro (F3 − / F4 +, Shift = ±10); nasce no ambiente */
  altimeterQnh = 1013;
  /** guerra declarada pelo jogador (tecla *) — nasce/renasce em paz (false) */
  warDeclared = false;
  /** spoiler (derruba sustentação) — tecla / ou 9 */
  spoiler = false;
  spoilerPos = 0;
  /** freio aerodinâmico de verdade (speed brake, arrasto forte) — tecla N liga/desliga */
  speedBrake = false;
  speedBrakePos = 0;
  /** 0 = sem brilho, 1 = máximo (regulagem do hangar) */
  glare = 0.5;
  // O oceano parte no nível físico do mar; o offset continua disponível para diagnóstico.
  oceanOffset = 0;
  oceanMode: OceanMode = DEFAULT_OCEAN_MODE;
  /** FPS médio (EMA do loop) p/ o A/B de performance nas Opções */
  fpsAvg = 0;
  waterPolygonOffset = true;
  dynamicNearFar = false;
  /** pausa da simulação (mantém render e HUD vivos) */
  paused = false;
  /** mute global de todos os áudios */
  muted = false;
  /** local de nascimento escolhido no hangar */
  spawnLocation: "apron" | "runway" = "apron";
  /** vagas de nascimento espaçadas (multiplayer sem sobreposição) */
  private spawnSlots: THREE.Vector3[] = [];
  /** proteção breve após nascer: ignora colisão com outros jogadores */
  private spawnProtectUntil = 0;
  /** hex do voo ADS-B selecionado no radar/mapa e hex sendo acompanhado em câmera 3D */
  selectedHex: string | null = null;
  followHex: string | null = null;
  /** alvo genérico da câmera (clique no mapa); followHex espelha o ADS-B */
  followTarget: { kind: FollowKind; id: string; name: string } | null = null;
  /** modo SLEW: física do jogador suspensa, posição/altitude/velocidade/
   *  rumo editáveis (mapa + teclas); sair aplica o estado consistente */
  slewOn = false;
  private slewReq: SlewRequest = { speedKt: 250, altFt: 5000, headingDeg: 0 };

  // ---- controles virtuais (mobile): mesmas entradas que teclado/mouse ----
  /** pitch positivo = nariz para cima; roll positivo = asa direita para baixo */
  private virtualStick = { pitch: 0, roll: 0, active: false };
  /** potência definida diretamente pela manete virtual (null = usa teclado) */
  private virtualThrottle: number | null = null;
  private virtualReverse = 0; // reverso da manete de tela (abaixo do idle)
  private virtualFire = false;
  private virtualFlares = false;
  private virtualChaff = false;
  /** MCP: manche/manete PRÓPRIOS (separados do mobile — input local
   *  cancela estes sem tocar nos controles de tela) + arbitragem */
  private mcpStick = { pitch: 0, roll: 0, yaw: 0, active: false };
  private mcpThrottle: number | null = null;
  readonly mcpArb = createMcpArbitration();
  /** OSM do aeroporto já provou cobertura (terminal+hangares): a
   *  reserva procedural não volta a aparecer por LOD/distância */
  private airportDetailReady = false;
  mcpAuto: { on: boolean; headingDeg: number | null; altitudeFt: number | null; speedKt: number | null; waypoint: { lat: number; lon: number } | null } =
    { on: false, headingDeg: null, altitudeFt: null, speedKt: null, waypoint: null };
  private mcpLog: { at: string; from: string; text: string; kind: string }[] = [];

  private mouse = { x: 0, y: 0 };
  private mouseFire = false;
  /** posição do cursor na tela e zero do manche (onde o mouse-controle foi acionado) */
  private cursor = { x: 0, y: 0 };
  private mouseZero = { x: 0, y: 0 };
  /** cabeça do piloto no cockpit (W cima · S lean p/ frente · A/D lados) */
  private head: HeadLookState = { yaw: 0, pitch: 0, lean: 0 };
  /** alvo do head tracking local (câmera frontal); só vista cockpit */
  private trackedHead: HeadTrackingTarget = { ...HEAD_TRACKING_CENTER };
  /** estado do heat haze das exaustões p/ o passe de pós-processamento */
  private heat = { strength: 0, length: 8, radius: 0.5, radiusEnd: 1.1, peakFrac: -1, decay: 1.6, speedScale: 1 };
  /** efeitos calculados (Frente 3, itens 1–2 — etapa 3): exaustão dinâmica
   *  + condensação pelo ponto de orvalho. Nasce LIGADO nesta branch de
   *  teste; desligar nas Opções volta às constantes clássicas (A/B de FPS). */
  calculatedEffectsOn = true;
  /** atmosfera física (Frente 2, fase 1 — etapa 4): Sol/céu/airlight/
   *  extinção calculados + meteorologia seguindo o observador. Nasce
   *  LIGADA nesta branch de teste; desligar volta ao céu/fog clássicos. */
  physicalAtmosphereOn = true;
  /** colisão pela GEOMETRIA (Frente 1 item 4 — etapa 5): cápsulas por
   *  peça, esfera só como filtro; asa sobre asa com folga não é toque,
   *  impulso/torque e dano nascem do ponto/peça reais. Nasce LIGADA
   *  nesta branch de teste; desligar volta à esfera clássica exata. */
  geometryCollisionOn = true;
  /** prédios destrutíveis do OSM (Frente 4 item 1 — etapa 6): pegadas
   *  reais extrudadas em voo baixo, saúde/entulho próprios, dano como
   *  evento no multiplayer. Nasce LIGADO nesta branch de teste;
   *  desligar volta ao mundo atual exato (A/B de FPS). Só em modo mapa
   *  (procedural já tem a cidade própria). */
  osmBuildingsOn = true;
  /** céu vivo (Frente 2, fases 2–3 — etapa 7): relógio astronômico UTC
   *  + observador como âncora de Sol/Lua/planetas/estrelas e Lua física
   *  (posição/fase/terminador/luar). Nasce LIGADO nesta branch de
   *  teste; desligar volta ao céu clássico exato (aeroporto + Lua
   *  cheia fictícia) p/ A/B de FPS. */
  livingSkyOn = true;
  /** satélites reais (Frente 2, fase 4 — etapa 7): TLE do CelesTrak via
   *  /api/satellites (cache no servidor), propagação Kepler+J2 própria,
   *  sombra da Terra/extinção/fase. Busca preguiçosa só à noite/
   *  crepúsculo. Nasce LIGADO nesta branch; desligar = sem busca. */
  realSatellitesOn = true;
  /** meteoros (efemérides): chuvas nas datas reais + esporádicos +
   *  bólido verde-azulado. Nasce LIGADO; intensidade 1 = taxa real. */
  meteorsOn = true;
  meteorIntensity = 1;
  rainbowGain = 1;
  /** curvatura real do horizonte (Frente 2, fase 5 — etapa 8): render
   *  curvado d²/2R + horizonte distante; física local plana. Nasce
   *  LIGADA nesta branch; desligar volta ao plano clássico (A/B). */
  horizonCurvatureOn = true;
  /** ótica da precipitação (Frente 2, fase 6 — etapa 8): arco-íris,
   *  glória, fogbow e halo pela geometria Sol/antissolar e pela
   *  meteorologia/células. Nasce LIGADA nesta branch. */
  precipOpticsOn = true;
  /** radar WX orgânico (etapa 9): mancha contínua em dBZ amostrada do
   *  mesmo campo de células (varredura em leque, tilt/ganho, atenuação
   *  atrás de célula forte, eco de solo). Nasce LIGADO; desligado
   *  volta às bolotinhas clássicas no RadarView (A/B). */
  wxRadarOrganicOn = true;
  /** sombra de nuvem + chuva localizada (etapa 9): sombra projetada
   *  no solo e cortina por célula; dentro da cortina a precipitação
   *  em partículas liga forte, fora é zero mesmo com tempo regional
   *  chuvoso. Nasce LIGADO; desligado = chuva regional clássica. */
  cloudShadowRainOn = true;
  /** esteira de turbulência (Frente 3 item 3 — etapa 10): vórtices de
   *  ponta pela sustentação real de cada aeronave (jogador/NPC/
   *  multiplayer/ADS-B), descendo/derivando/decaindo; quem cruza
   *  amostra a velocidade induzida nos pontos da asa e recebe o
   *  tranco. Cordas brancas só quando o núcleo condensa (orvalho).
   *  Nasce LIGADA nesta branch; desligada = sem segmentos nem tranco. */
  wakeTurbulenceOn = true;
  /** esteira de condensação (Frente 8 — etapa 10): Schmidt–Appleman
   *  decide a formação, supersaturação de gelo da camada decide
   *  persistência/espalhamento (perfil vertical estimado da
   *  meteorologia do observador — ver wake.ts). Nasce LIGADA. */
  contrailOn = true;
  /** som das outras aeronaves (Frente 5): pool das mais audíveis
   *  (NPC/multiplayer/ADS-B) com Doppler/distância/diretividade/
   *  absorção por umidade; parado na torre ouve quem passa/pousa/decola.
   *  Nasce LIGADO nesta branch; desligado = só a própria aeronave. */
  otherAircraftSoundOn = true;
  /** NPC com física e inteligência (Frente 6): o tráfego do circuito voa
   *  pelo MESMO flightModel do jogador, pilotado por piloto automático
   *  (circuito, separação, arremetida, táxi por física, LOD por
   *  distância). Nasce LIGADO; desligado = NPC cinemático clássico. */
  npcPhysicsOn = true;
  /** NPCs do circuito ligados (Opções, Chris 02/01/2027; padrão ligado).
      Desligado some modelo/física/som/radar/mapa/colisão/rádio do
      circuito; ADS-B, multiplayer, navios e NPC via MCP intactos. */
  npcsOn = true;

  /** NPC ativo agora (circuito só ligado; MCP sempre). */
  private npcActive(p: TrafficPlane): boolean {
    return this.npcsOn || !!p.mcpCreated;
  }
  /** som de impacto (Frente 5/7): tiro no casco (cockpit), estalo na
   *  outra aeronave e crack do projétil que passa perto. Nasce LIGADO. */
  impactSoundOn = true;
  /** dano localizado completo (Frente 7): saúde contínua por peça,
   *  eficiência interpolada, fogo/vazamento/sistemas, explosão só no
   *  fim da cadeia. Nasce LIGADO; desligado = estágios clássicos. */
  localizedDamageOn = true;
  /** ruptura ADS-B com Mayday/fantasma (Frente 8): tráfego real
      atingido em guerra vira cópia local com física + piloto NPC,
      divergindo do fantasma translúcido que segue o feed. Em paz o
      tráfego real é protegido. Nasce LIGADA; desligada = clássico. */
  adsbRuptureOn = true;
  /** permanência do voo ADS-B após parar de acompanhar (min, Opções) */
  adsbKeepMinutes = 3;
  private adsbPinned = new Set<string>();
  /** danos ambientais (Frente 9): granizo/turbulência CB/gelo/raio/
      wind shear localizados na célula, cobrando por peça. Nasce
      LIGADO; desligado = clima só visual/clássico p/ A/B. */
  envDamageOn = true;
  /** anti-gelo do jogador (F6): corta formação e derrete o gelo */
  antiIceOn = false;
  /** voo longo (Frente 10): reancoragem geográfica por escala + origem
   *  flutuante de render + destino do catálogo utilizável. Nasce LIGADO
   *  nesta branch; desligado = escala fixa da partida e render clássico
   *  (o wrap do antimeridiano fica sempre: é correção, não experimento). */
  longFlightOn = true;
  private reanchorCheckT = 0;
  followMode: FollowMode = "simulated";
  /** som híbrido (Frente 5): amostras reais em loop por regime com
   *  crossfade/pitch + procedural por cima. Sem amostras de licença
   *  livre no repo, o procedural melhorado assume (status nas Opções).
   *  Desligado = procedural puro. Nasce LIGADO (armado). */
  hybridSoundOn = true;
  /** estado anterior por aeronave alheia (toque/reverso/aceleração) */
  private emitterPrev = new Map<string, { speed: number; onGround: boolean; phase: string; t: number; tdT: number }>();
  private wakeSys!: WakeSystem;
  /** navios: AIS real (Open Waters) + sintético de porto sem cobertura */
  shipsOn = true;
  /** idioma do ATC (Opções): pt/en/es/mixed */
  private atcLanguageMode: AtcLanguageMode = "pt";
  private shipSys: ShipSystem | null = null;
  /** sustentação do último passo (p/ circulação da própria esteira) */
  private liftNNow = 0;
  /** velocidade induzida da esteira alheia nos pontos aerodinâmicos
   *  (filtrada; entra no flightModel como vento local por ponto) */
  private wakeInduced = {
    wingL: { x: 0, y: 0, z: 0 }, wingR: { x: 0, y: 0, z: 0 },
    tail: { x: 0, y: 0, z: 0 }, fin: { x: 0, y: 0, z: 0 },
  };
  private wakeInducedMs = 0;
  private wakeBuffet = 0;
  /** nível de turbulência atmosférica suavizado (p/ sacudida da câmera) */
  private turbLevel = 0;
  private contrailPlayer = { forms: false, marginC: 0, rhIce01: 0, persistent: false };
  private contrailStateT = 0;
  /** tranco visual do NPC (banco extra amortecido por aeronave) */
  private npcWakeOff = new Map<string, number>();
  private localPrecipT = 0;
  private localPrecip: LocalPrecip = { intensity01: 0, rateMmH: 0, kind: "rain", hail01: 0, turb01: 0, inCurtain: false };
  /** Frente 9: perigo ambiental amostrado (10 Hz) + estado do jogador */
  private envHazard: EnvHazard = NO_HAZARD;
  private envState: EnvDamageState = createEnvDamage(7);
  private envFx: EnvStepEvent | null = null;
  private envCellsCache: WxCell[] = [];
  private envDeckCache: { coverage: number; alpha: number; baseM: number; topM: number } | undefined;
  private cityBuildings: CityBuildings | null = null;
  private lastOsmRadioAt = 0;
  private playerVolumesCache: { key: string; vols: CapsuleVolume[] } | null = null;
  /** último dano de impacto por aeronave (evita triturar em contato contínuo) */
  private collisionDamageAt = new Map<string, number>();
  private scrapeSparkAt = 0;
  private scrapeRadioAt = 0;
  private peaceTouchRadioAt = 0;
  private scrapeDmgAcc = 0;
  /** meteorologia do aeroporto de partida (QNH/pista/decolagem) — a do
   *  observador (this.wx) segue a aeronave/câmera/ADS-B acompanhada */
  private wxAirport: Weather = { ...DEFAULT_WX };
  private wxObserverFix: ObserverFix | null = null;
  private wxCellCache = new Map<string, { t: number; wx: Weather }>();
  private wxTarget: Weather | null = null;
  private wxBlendApplyT = 0;
  private wxAirportFetchT = 0;
  /** clima: real (live) ou manual (hangar/MCP/Opções) — MCP set_weather */
  private wxMode: "live" | "manual" = "live";
  private wxSettings: SimWeatherSettings | null = null;
  private wxBlendTau = 6;
  /** defeitos injetados via MCP (separados do dano por colisão/guerra) */
  private failures: FailureState = {};
  private failIce01 = 0;
  private extinctionT = 0;
  private lightMatsCache = new WeakMap<THREE.Object3D, { mats: THREE.Material[]; children: number }>();
  private labelExtinction = new WeakMap<THREE.Sprite, number>();
  /** grupos de aeronave já varridos p/ curvatura (etapa 8) */
  private curvatureSwept = new WeakMap<THREE.Object3D, number>();
  private heatPass: ShaderPass | null = null;
  private dustAcc = 0;
  private camOrbit = { yaw: 0, pitch: 0.2, distMul: 1, dragging: false, lx: 0, ly: 0 };
  private gearCompression = 0;
  private gearCompVel = 0;
  private gearPrevMoving = false;
  /** trem POR PERNA + apoio em qualquer atitude (Frente 1 itens 1–3).
   *  Nasce LIGADO nesta branch de teste (é o comportamento novo a validar);
   *  desligar nas Opções volta ao clássico exato (gearPos único). */
  gearLegsOn = true;
  private gearLegs: GearLegs = createGearLegs(true);
  /** carga filtrada por perna (fração do peso) p/ colapso sob peso */
  private legLoadFilt = { nose: 0, left: 0, right: 0 };
  private gearWarned = new Set<GearLegId>();
  private scrapeSparkT = 0;
  private inCloud = 0;
  private inCB = false;
  private cloudThunderT = 0;
  private trailGeo: [number, number, number][] = [];
  private trailGeoT = 0;
  private composer: EffectComposer | null = null;
  private ctl = { pitch: 0, roll: 0, yaw: 0 };
  private keys = new Set<string>();
  private raf = 0;
  private lastT = 0;
  private snapT = 0;
  private cannonT = 0;
  private fireT = 0;
  private cmT = 0;
  private chaffT = 0;
  private netFl = 0;
  private netCh = 0;
  private lastWarn = 0;
  private lastLockTone = 0;
  private lastThreatBeep = 0;
  private lastViolation = 0;
  private lastFriendly = 0;
  private lastHit = -1e9;
  private lastCrater = -1e9;
  private repairT = 0;
  private orbitAng = 0;
  private gForce = 1;
  private flybyPos = new THREE.Vector3();
  /** tempo de flyby (Opções, 2–10 s, padrão 3): vê vir e espera ir igual */
  flybySeconds = 3;
  private flybyPassedAt: number | null = null;
  setFlybySeconds(v: number) { this.flybySeconds = clampFlybySeconds(v); }
  private lockTarget: Damageable | null = null;
  private remotes = new Map<string, Remote>();
  private abLight: THREE.PointLight;
  private landLights: (THREE.SpotLight | THREE.PointLight)[] = [];
  private cockpitPointLights: THREE.PointLight[] = [];
  /** cone de vapor Prandtl–Glauert (asas/fuselagem + bico), procedural */
  private vaporCones: THREE.Mesh[] = [];
  // Sem acúmulo visual de neve/gelo nas asas (removido a pedido do
  // Chris); o gelo físico, avisos e anti-gelo continuam valendo.
  // Chuva: só spray sutil no AMBIENTE — sem gotas no para-brisa/
  // vidro do cockpit, nem por fora nem dentro (Chris, 31/12/2026).
  /** rastreio de passagem supersônica p/ o boom (por fonte) */
  private boomTrack = new Map<string, { ahead: boolean; aheadSince: number; lastBoomAt: number; seenAt: number }>();
  private lastBoomGlobalAt = -1e9;
  private lightning = { nextIn: 4, t: -1, pos: new THREE.Vector3(), drift: new THREE.Vector3() };
  private labelTmp = new THREE.Vector3();
  private labelScaleTmp = new THREE.Vector3();
  /** scratch do loop de remotos (sem alocação por quadro) */
  private remoteTmpA = new THREE.Vector3();
  private remoteTmpB = new THREE.Vector3();
  private remoteTmpC = new THREE.Vector3();
  private remoteTmpQ = new THREE.Quaternion();
  /** última coleta do som externo: o pool de emissores já limita a
   *  ~11 Hz (0,09 s) — montar a lista a 60×/s era trabalho jogado fora */
  private otherSoundLastAt = -1e9;
  private audio: FlightAudio | null = null;
  private currentMassKg = 0;
  private currentFuelKg = 0;
  private currentWeaponsKg = 0;
  private disposed = false;
  private prevPos = new THREE.Vector3();
  private wasTouching = true;
  /** só arma o toque (vapor+som) após voo de verdade (>0,6 m acima do solo);
   *  evita disparar em oscilações da corrida de decolagem/táxi/rebote. */
  private touchdownArmed = false;
  private onGroundNow = true;
  /** Proteção contra mísseis no solo/decolagem (rearmada a cada respawn). */
  private missileGrace = true;
  private leftGroundAt: number | null = null;
  private stallFlag = false;
  // ---- dano realista (damageModel.ts): peças perdidas, overspeed, destroço
  private lostParts = new Set<PartId>();
  private detachedNodes: { node: THREE.Object3D; parent: THREE.Object3D; pos: THREE.Vector3; quat: THREE.Quaternion; scale: THREE.Vector3 }[] = [];
  private overspeedSt: OverspeedState = { stress: 0, warning: 0 };
  private lastOverspeedWarn = 0;
  private crashKind: "explosion" | "wreck" | "water" = "explosion";
  private sinkT = 0;
  private weaponShedStage = 0;
  /** Frente 7: saúde contínua por peça do jogador + furos no modelo */
  private partDmg: PartDamageState = createPartDamage();
  private holes: HolePool = makeHolePool();
  private flapPos = 0;
  private leakAnnounced = false;
  /** modelo de voo por pontos aerodinâmicos (flightModel.ts) */
  private flightParams: FlightParams;
  /** física pelo formato: parâmetros da ficha x derivados da malha 3D */
  shapePhysics = true;
  private shapeParams: FlightParams | null = null;
  private baseParams: FlightParams | null = null;
  private shapeGeometry: AircraftGeometry | null = null;
  private omega = { x: 0, y: 0, z: 0 }; // velocidade angular no corpo (rad/s)
  private steerAngle = 0; // ângulo amortecido da bequilha (-1..1)
  private trimState = -0.085; // incidência do estabilizador (compensador automático)
  /** compensador de arfagem do piloto −1..1 (Insert/Home, PgUp/PgDn) */
  private trimPilot = 0;
  private windVec = new THREE.Vector3();
  private turb = new THREE.Vector3();
  private envT = 0;
  private envDirty = true;
  private hemiBase = 0.4;
  private flash = 0;
  private thunderT = 6;
  private wxTimer = 0;
  private camVel = new THREE.Vector3();
  private lastCam = new THREE.Vector3();

  constructor(container: HTMLElement, opts: EngineOpts) {
    const origRadio = opts.onRadio;
    this.opts = { ...opts, onRadio: (c, t, k, lang, voiceGender) => {
      // idioma do ATC: fala de controlador/piloto sai no idioma de quem
      // fala (no misturado, consistente por estação/aeronave); SISTEMA
      // é interface e fica em português. Texto livre sem fragmento
      // conhecido (ex.: mensagem MCP escrita por IA) sai como veio,
      // só com a voz no idioma da estação.
      let callsign = c, text = t, speakLang = lang;
      if (k === "atc" || k === "pilot") {
        speakLang = lang ?? resolveAtcLanguage(this.atcLanguageMode, c);
        if (!lang) {
          text = translateRadioText(t, speakLang);
          callsign = translateRadioText(c, speakLang);
        }
      }
      this.mcpLog.push({ at: new Date(this.simMs).toISOString(), from: callsign, text, kind: k });
      if (this.mcpLog.length > 200) this.mcpLog.splice(0, this.mcpLog.length - 200);
      origRadio(callsign, text, k, speakLang, voiceGender);
    } };
    this.spec = byId(opts.aircraftId);
    this.ammo = { ...this.spec.loadout };
    this.cm = { ...this.spec.cm };
    this.hpMax = this.spec.hp;
    this.hp = this.hpMax;
    this.rudderCoupled = Boolean(opts.rudderCoupled);
    this.spawnLocation = opts.spawnLocation === "runway" ? "runway" : "apron";
    const m0 = computeMassKg(this.spec, 1, this.ammo);
    this.currentMassKg = m0.totalKg;
    this.currentFuelKg = m0.fuelKg;
    this.currentWeaponsKg = m0.weaponsKg;
    this.flightParams = deriveParams(this.spec);
    const q = opts.quality;
    let logDepth = false;
    try {
      const saved = JSON.parse(localStorage.getItem("sbvs-options") ?? "null");
      logDepth = Boolean(saved?.logDepthBuffer);
      // escala dinâmica nasce LIGADA; etiquetas 3D nascem DESLIGADAS
      // (antes não eram persistidas: ninguém tem escolha salva)
      this.dynamicResolutionOn = saved?.dynamicResolution !== false;
      this.labelMode = normalizeLabelMode(saved?.labels3dMode);
    } catch { /* storage bloqueado */ }
    // Flickering do oceano (z-fighting plano×terreno a km de distância
    // com near de cabine): reverse-Z é a solução dos simuladores/mapas
    // modernos — precisão de profundidade quase uniforme até o
    // horizonte SEM o custo do log depth (que escreve gl_FragDepth e
    // mata o early-Z). Sem EXT_clip_control o three volta sozinho ao
    // clássico. Log depth continua como opção explícita (A/B).
    this.renderer = new THREE.WebGLRenderer({
      antialias: q !== "low", powerPreference: "high-performance",
      logarithmicDepthBuffer: logDepth,
      reversedDepthBuffer: !logDepth,
    });
    // sinal do polygonOffset segue o modo REAL de profundidade
    // (reverse-Z inverte; sem EXT_clip_control o three cai p/ clássico)
    setPolygonOffsetSign(Boolean((this.renderer.capabilities as { reversedDepthBuffer?: boolean }).reversedDepthBuffer));
    this.renderCap = qualityPixelRatioCap(q, window.devicePixelRatio);
    this.renderer.setPixelRatio(this.renderCap);
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = q !== "low";
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.45;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(62, container.clientWidth / container.clientHeight, 0.8, 46000);
    this.frame = new GeoFrame(opts.airport.lat, opts.airport.lon);
    this.layout = computeLayout(opts.airport, opts.runway, this.frame);
    this.terrain = new Terrain({
      frame: this.frame, elevM: opts.airport.elevM, zones: flatZones(this.layout), provider: opts.mapProvider,
      quality: q, anisotropy: this.renderer.capabilities.getMaxAnisotropy(),
    });
    setActiveTerrain(this.terrain);
    this.scene.add(this.terrain.group);
    this.fx = new FX(this.scene, q);
    // advecção unificada: fumaça/condensação/exaustão derivam com o
    // MESMO vento do modelo de voo (altura aprox. = y do mundo)
    this.fx.setWindAt((y) => {
      const w = this.windVectorAt(Math.max(0, y), performance.now(), new THREE.Vector3());
      return { x: w.x, z: w.z };
    });
    this.wakeSys = new WakeSystem(this.scene, q);
    this.shipSys = new ShipSystem(this.scene, this.frame, this.terrain.seaY);
    this.shipSys.setEnabled(this.shipsOn);
    this.scars = new Scars(this.scene, q);
    // crateras sobre pista se recompõem no prazo dos prédios (150 s);
    // fora da pista ficam no cenário (pedido do Chris, 28/12/2026)
    this.scars.runwayTest = (x, z) => !!insideRunway(this.layout, x, z, 6);
    // recuperação do cenário num relógio só: guerra pausa prédios E crateras
    this.scars.recovery = this.registry.recovery;
    this.fx.scars = this.scars;
    this.precip = new Precip(this.scene);
    this.model = buildAircraft(this.spec, opts.callsign);
    this.scene.add(this.model.group);
    // etiqueta do jogador: mesma das outras aeronaves, UMA só, visível
    // de fora (chase/orbit/torre/flyby); no cockpit some (updateLabelScales)
    this.playerLabel = makeLabel(opts.callsign, "#e0f2fe", this.spec.short);
    this.playerLabel.position.y = this.spec.span * 0.28 + 5;
    attachSingleLabel(this.model.group, this.playerLabel);
    this.abLight = new THREE.PointLight(0xff9a40, 0, 120, 2);
    this.abLight.position.copy(this.model.exhausts[0] ?? new THREE.Vector3(0, 0, 8)).add(new THREE.Vector3(0, 0, 4));
    this.model.group.add(this.abLight);
    this.aimLandLights(this.model);
    this.buildVaporCones();
    this.aimCockpitLights(this.model);
    this.baseParams = this.flightParams;
    this.refreshShapeGeometry("procedural");
    // PRD 03: o procedural já está na cena (nunca bloqueia); o GLB importado troca
    // apenas a representação visual quando termina de carregar.
    if (opts.importedVisual) void this.loadImportedVisual(opts.importedVisual);

    this.simMs = startEpoch(tzOf(opts.airport), opts.timeMode, opts.startHour);

    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    window.addEventListener("resize", this.onResize);
    window.addEventListener("mousemove", this.onMouseMove);
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
    // botão direito E arrasto de câmera em QUALQUER lugar da tela de voo
    // (Chris, 02/01/2027): global, porque painel/gavetas/menu/janelas por
    // cima do canvas capturavam o clique e só funcionava perto do HUD
    // (pointer-events-none, o clique atravessava até o canvas)
    window.addEventListener("pointerdown", this.onWindowPointerDown);
    window.addEventListener("contextmenu", this.onContext);
    // unlock do audio na PRIMEIRA interacao qualquer (Chris, 02/01/2027):
    // tecla, clique (qualquer botao, inclusive sobre painel/gavetas/menu),
    // toque e controles de tela — em captura, antes de qualquer overlay
    // consumir o gesto. Sem isso o simulador abria sem som de
    // ambiente/aeronave (o FlightAudio so nascia em acoes especificas e o
    // AudioContext ficava suspenso pela politica de autoplay; o ATC, em
    // outro caminho, funcionava).
    window.addEventListener("pointerdown", this.onAnyInteraction, true);
    window.addEventListener("keydown", this.onAnyInteraction, true);
    window.addEventListener("touchstart", this.onAnyInteraction, { capture: true, passive: true });
    const cvs = this.renderer.domElement;
    cvs.style.touchAction = "none"; // dedo no canvas = gesto da câmera, sem scroll/zoom do navegador
    cvs.addEventListener("pointerdown", this.onPointerDown);
    cvs.addEventListener("dblclick", this.onDblClick);
    cvs.addEventListener("wheel", this.onWheel, { passive: false });
    // cria o audio ja na abertura (amostras/ambiente prontos) e tenta
    // desbloquear: se o navegador segurar (autoplay), o indicador avisa e
    // a primeira interacao qualquer retoma dentro do gesto.
    this.unlockAudio();
    void this.init();
  }

  /**
   * Feixes de pouso/táxi: um spotlight por ponto configurado no Inspector
   * (posição + direção do manifesto), até 4. Sem pontos (procedural), o
   * feixe padrão de sempre: nariz, frente e levemente para baixo.
   */
  private aimLandLights(model: AircraftModel) {
    for (const sp of this.landLights) {
      sp.removeFromParent();
      if ((sp as THREE.SpotLight).isSpotLight) (sp as THREE.SpotLight).target.removeFromParent();
    }
    this.landLights = [];
    const aims = model.landingAim?.length
      ? model.landingAim.slice(0, 6)
      : [{ position: new THREE.Vector3(0, -0.6, -this.spec.length * 0.35), direction: new THREE.Vector3(0, -0.12, -1).normalize() }];
    for (const a of aims) {
      const color = a.color ?? 0xfff4e0;
      // direcional = feixe (spot) com foco configurado; omni de fonte
      // invisível = iluminação (point) sem lente/halo
      const sp: THREE.SpotLight | THREE.PointLight = a.mode === "omni"
        ? new THREE.PointLight(color, 0, 260, 1.6)
        : new THREE.SpotLight(color, 0, 1400, Math.min(75, Math.max(3, a.coneAngle ?? 18)) * Math.PI / 180, 0.5, 1.2);
      sp.userData.lightIntensity = Math.min(3, Math.max(0, a.intensity ?? 1));
      sp.userData.aim = a; // segue posição/direção do ponto (nó do trem etc.) a cada quadro
      sp.position.copy(a.position);
      model.group.add(sp);
      if ((sp as THREE.SpotLight).isSpotLight) {
        (sp as THREE.SpotLight).target.position.copy(a.position).addScaledVector(a.direction, 500);
        model.group.add((sp as THREE.SpotLight).target);
      }
      this.landLights.push(sp);
    }
  }

  /**
   * Luz do cockpit (tecla L): PointLight(s) no(s) ponto(s) configurado(s) no
   * Inspector (kind "cockpit", com vínculo a nó/offset) ou, sem configuração,
   * ponto padrão discreto junto ao olho do piloto. Distância curta/decay p/
   * iluminar painel/interior sem vazar p/ fora nem custar performance.
   */
  private aimCockpitLights(model: AircraftModel) {
    for (const pl of this.cockpitPointLights) pl.removeFromParent();
    this.cockpitPointLights = [];
    const configured = model.cockpitLights?.length ? model.cockpitLights.slice(0, 4) : null;
    const eye = this.imported?.cockpitEye;
    const points = configured ?? [{
      position: eye ? eye.clone().add(new THREE.Vector3(0, 0.32, -0.35))
        : new THREE.Vector3(0, this.spec.cockpit[0] + 0.32, this.spec.cockpit[1] - 0.35),
      color: "#ffd2a1", intensity: 1,
    }];
    for (const pt of points) {
      const pl = new THREE.PointLight(pt.color ?? "#ffd2a1", 0, 7, 1.8);
      pl.position.copy(pt.position);
      pl.userData.cockpitIntensity = Math.max(0, Math.min(3, pt.intensity ?? 1));
      pl.userData.cockpitPoint = pt; // segue o ponto (vínculo a nó atualiza pt.position)
      model.group.add(pl);
      this.cockpitPointLights.push(pl);
    }
  }

  /** Cone de vapor de compressão (Prandtl–Glauert) procedural: véu branco
      translúcido sobre asas/fuselagem + cone menor no bico. Opacidade pela
      proximidade de Mach 1 e umidade (vaporConeStrength). */
  private buildVaporCones() {
    const cv = document.createElement("canvas");
    cv.width = 128; cv.height = 128;
    const cx = cv.getContext("2d")!;
    const gr = cx.createRadialGradient(64, 64, 4, 64, 64, 64);
    gr.addColorStop(0, "rgba(255,255,255,0.85)");
    gr.addColorStop(0.55, "rgba(240,248,255,0.38)");
    gr.addColorStop(1, "rgba(235,245,255,0)");
    cx.fillStyle = gr;
    cx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(cv);
    const mk = (radius: number, len: number, y: number, z: number) => {
      const geo = new THREE.ConeGeometry(radius, len, 28, 1, true);
      geo.rotateX(-Math.PI / 2); // ápice p/ frente (−Z), véu abrindo p/ trás
      const mat = new THREE.MeshBasicMaterial({
        map: tex, transparent: true, opacity: 0, depthWrite: false,
        side: THREE.DoubleSide, fog: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(0, y, z);
      mesh.renderOrder = 9;
      mesh.visible = false;
      mesh.name = "__vapor_cone";
      this.model.group.add(mesh);
      this.vaporCones.push(mesh);
      return mesh;
    };
    const L = this.spec.length, S = this.spec.span;
    mk(S * 0.34, L * 0.52, 0.1, L * 0.05); // véu principal sobre asas/fuselagem
    mk(S * 0.13, L * 0.3, 0.15, -L * 0.34); // cone do bico/canopy
  }

  /** Carrega o modelo importado pelo AircraftFactory e troca SOMENTE o visual. */
  private async loadImportedVisual(ref: ImportedModelRef) {
    const res = await createAircraftVisual({
      specId: this.spec.id, registration: this.opts.callsign, imported: ref,
      maxTextureSize: defaultMaxTextureSize(this.opts.quality),
    });
    this.visualDiagnostics = res.diagnostics;
    if (this.disposed) {
      res.dispose();
      return;
    }
    if (!res.imported) {
      this.opts.onRadio("SISTEMA", `⚠ Modelo 3D importado indisponível (${res.diagnostics.error ?? "erro"}). Usando o modelo procedural.`, "system");
      return;
    }
    const old = this.model;
    const nm = res.engineModel;
    nm.group.position.copy(old.group.position);
    nm.group.quaternion.copy(old.group.quaternion);
    nm.group.visible = old.group.visible;
    old.group.remove(this.abLight);
    nm.group.add(this.abLight);
    if (this.playerLabel) {
      this.playerLabel.removeFromParent();
      stripAircraftLabels(old.group);
      attachSingleLabel(nm.group, this.playerLabel);
    }
    for (const vc of this.vaporCones) { vc.removeFromParent(); nm.group.add(vc); }
    this.aimLandLights(nm);
    this.aimCockpitLights(nm);
    this.abLight.position.copy(nm.exhausts[0] ?? new THREE.Vector3(0, 0, 8)).add(new THREE.Vector3(0, 0, 4));
    this.scene.remove(old.group);
    old.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry?.dispose();
        (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => x?.dispose());
      }
    });
    this.scene.add(nm.group);
    this.model = nm;
    this.imported = res.imported;
    this.refreshShapeGeometry("glb");
    const i = res.imported.info;
    this.opts.onRadio("SISTEMA", `✈ Modelo 3D importado v${ref.version} em uso (${i.boundArticulations}/${i.articulations} articulações). Física pelo formato ${this.shapePhysics && this.shapeGeometry ? "recalculada da malha do GLB" : "desligada/sem geometria: ficha do " + this.spec.short}.`, "system");
  }

  /** Estado visual atual (diagnóstico/testes). */
  get visualInfo() {
    return {
      source: this.imported ? ("imported" as const) : ("procedural" as const),
      version: this.imported?.manifest.version ?? null,
      error: this.visualDiagnostics?.error ?? null,
      info: this.imported?.info ?? null,
    };
  }

  /** ponto de montagem (mundo) do GLB importado; null = usa o deslocamento atual */
  private mountWorld(kind: "missileIR" | "missileRAD" | "bomb" | "cannon" | "countermeasure", n: number): THREE.Vector3 | null {
    const p = this.imported?.mounts.hardpoint(kind, n);
    if (!p) return null;
    this.model.group.updateMatrixWorld(true);
    return this.model.group.localToWorld(p);
  }

  get windString() {
    return windText(this.wx);
  }

  private async init() {
    const ap = this.opts.airport;
    this.wxMode = this.opts.liveWeather ? "live" : "manual";
    this.wxSettings = this.opts.simWeather ? normalizeSimWeather(this.opts.simWeather) : null;
    // clima escolhido pelo Chris no hangar prevalece sobre o MCP até F8
    if (this.wxMode === "manual") this.localTakeover(["weather"]);
    this.opts.onLoading("Consultando meteorologia ao vivo…", 0.02);
    const wxP: Promise<Weather> = this.opts.liveWeather
      ? fetchWeather(ap.lat, ap.lon, 6000)
      : Promise.resolve(this.opts.simWeather
        ? simWeatherToWeather(normalizeSimWeather(this.opts.simWeather))
        : { ...DEFAULT_WX, summary: "Céu limpo (clima fixo)" });
    try {
      await this.terrain.init((t, p) => this.opts.onLoading(t, p * 0.9));
    } catch {
      this.opts.onLoading("Relevo indisponível — usando terreno plano", 0.9);
    }
    this.wx = await wxP;
    this.wxAirport = this.wx;
    this.wxObserverFix = { lat: ap.lat, lon: ap.lon, atMs: Date.now() };
    this.wxCellCache.set(weatherCellKey(ap.lat, ap.lon), { t: Date.now(), wx: this.wx });
    this.altimeterQnh = clampQnhSet(this.wx.pressureHpa);
    if (this.disposed) return;
    this.opts.onLoading("Montando aeroporto, tráfego e alvos…", 0.95);
    placeFacilities(this.layout, this.terrain, ap.terminalSide);
    this.world = buildWorld({
      scene: this.scene, renderer: this.renderer, airport: ap, layout: this.layout, terrain: this.terrain,
      quality: this.opts.quality, registry: this.registry, fx: this.fx, scars: this.scars, wx: this.wx,
    });
    if (this.terrain.mode === "map") {
      this.cityBuildings = new CityBuildings({
        scene: this.scene, frame: this.frame, quality: this.opts.quality,
        registry: this.registry, fx: this.fx, scars: this.scars,
        // terminal/torre/hangares procedurais já ocupam o aeroporto:
        // pegada do OSM ali duplicaria os prédios do world.ts. EXCEÇÃO
        // Santos Dumont detalhado (Chris): o OSM É o terminal/hangares
        // (procedural desligado no world.ts) — só a pista continua fora,
        // e a torre procedural fica sem duplicata por perto.
        exclude: (x, z) => {
          // corredor operacional livre SÓ nas superfícies que o NPC usa:
          // faixa da pista, faixa da taxiway paralela e conectores.
          // (A faixa larga pista→taxiway+55 excluía o terminal e os
          // hangares REAIS do Santos Dumont, que ficam logo além da
          // taxiway — regressão do saguão/hangares sumidos, 31/12.)
          const L = this.layout;
          const relX = x - L.thr.x, relZ = z - L.thr.z;
          const along = relX * L.dir.x + relZ * L.dir.z;
          const lat = relX * L.right.x + relZ * L.right.z;
          const outSign = Math.sign(L.out.dot(L.right)) || 1;
          const latOut = lat * outSign; // + p/ o lado do terminal
          const taxiLat = L.active.wid / 2 + 110;
          const inRunwayStrip = along > -140 && along < L.active.len + 140
            && Math.abs(lat) < L.active.wid / 2 + 38;
          const inTaxiwayStrip = along > -90 && along < L.active.len + 90
            && Math.abs(latOut - taxiLat) < 27;
          const connectorAlong = [0.05, 0.5, 0.95].some(
            (f) => Math.abs(along - L.active.len * f) < 27);
          const inConnector = connectorAlong
            && latOut > L.active.wid / 2 - 6 && latOut < taxiLat + 27;
          if (inRunwayStrip || inTaxiwayStrip || inConnector) return true;
          if (ap.icao === "SBRJ") {
            return !!insideRunway(L, x, z, 25)
              || Math.hypot(x - L.tower.x, z - L.tower.z) < 45;
          }
          return !!insideRunway(L, x, z, 300)
            || Math.hypot(x - L.apron.x, z - L.apron.z) < 460;
        },
        detailCenter: ap.icao === "SBRJ"
          ? { x: this.layout.apron.x, z: this.layout.apron.z, radiusM: 700 }
          : undefined,
        isWater: (x, z) => isWater(x, z),
        // dano local agregado vira evento no sync (alvo osm-<id>):
        // todos os jogadores veem o mesmo prédio avariado/entulho
        onLocalDamage: (osmId, dmg, w) => this.opts.onRemoteHit(`osm-${osmId}`, dmg, w),
      });
      this.cityBuildings.setEnabled(this.osmBuildingsOn);
    }
    this.weapons = new WeaponSystem(this.scene, this.registry, this.fx, this.scars, {
      onEvent: (t) => this.opts.onRadio("SISTEMA", t, "system"),
      onSound: (_k, d, s) => this.boomSound(d, s),
      onThreat: (t) => {
        this.opts.onRadio("SISTEMA", t, "system");
        this.blip(1500, 0.25, 0.12, "square");
      },
      onPlayerHit: (dmg, by) => this.applyDamage(dmg, by, `atingido por míssil de ${by}`),
      onImpactSound: (o) => {
        if (!this.impactSoundOn || !this.audio) return;
        const dist = this.camera.position.distanceTo(o.at);
        this.audio.playHullHit({
          part: o.part, pan: this.panFor(o.at),
          intensity: o.weapon === "bullet" ? 0.75 : 1,
          cockpit: false, distM: dist,
        });
      },
      onCrack: (o) => {
        if (!this.impactSoundOn || !this.audio) return;
        this.audio.playBulletCrack({ pan: this.panFor(o.at), intensity: o.intensity });
      },
    });
    this.weapons.buildTargets(this.layout, this.terrain);
    this.traffic = new TrafficSystem(this.scene, this.layout, this.registry, this.fx, { atcName: ap.atcName, gnd: ap.freqs.gnd, wind: this.windString }, ap.traffic, (c, t, k) => {
      // rádio perdido (Frente 7): o jogador não ouve o tráfego — só os
      // avisos do próprio cockpit (SISTEMA) continuam
      if (this.localizedDamageOn && !systems(this.partDmg).radio) return;
      if (this.envDamageOn && this.envState.radioOutT > 0) return; // raio derrubou o rádio
      if (failureFactors(this.failures).radioOut) return; // pane de rádio/elétrica injetada
      this.opts.onRadio(c, t, k);
    });
    this.traffic.setEnabled(this.npcsOn);
    this.traffic.setLabels(this.planeLabelsOn); // etiquetas 3D: padrão desligado
    this.traffic.localizedDamageOn = this.localizedDamageOn;
    this.traffic.envDamageOn = this.envDamageOn;
    this.live = new LiveTraffic(this.scene, this.frame, this.registry, this.fx, ap.elevM, ap.lat, ap.lon, (t) => this.opts.onRadio("SISTEMA", t, "system"), this.layout, {
      isWarDeclared: () => this.warDeclared,
      playerCallsign: () => this.opts.callsign,
      towerName: () => ap.atcName,
      onRadio: (c, t, k) => {
        // rádio perdido (Frente 7): Mayday alheio também some do fone
        if (this.localizedDamageOn && !systems(this.partDmg).radio) return;
        if (this.envDamageOn && this.envState.radioOutT > 0) return;
        if (failureFactors(this.failures).radioOut) return;
        this.opts.onRadio(c, t, k);
      },
      onEmergencyYield: (destIcao, cs) => {
        // NPC do circuito ouve o Mayday e abre caminho p/ a pista
        if (destIcao === ap.icao) this.traffic?.yieldForEmergency(cs);
      },
    });
    this.live.ruptureOn = this.adsbRuptureOn;
    this.live.localizedDamageOn = this.localizedDamageOn;
    this.live.envDamageOn = this.envDamageOn;
    this.live.setFollowMode(this.followMode);
    this.live.setKeepAfterFollowMs(this.adsbKeepMinutes * 60000);
    for (const hex of this.adsbPinned) this.live.setPinned(hex, true);
    this.registry.remoteHit = (owner, dmg, w, part) => {
      // a peça viaja no weapon ("bullet:fin") — sem migração de banco
      this.opts.onRemoteHit(owner, dmg, this.localizedDamageOn ? encodeHitWeapon(w, part) : w);
      const r = this.remotes.get(owner);
      if (r) r.lastHitByMe = performance.now();
    };
    this.registry.destroyListeners.push((d, w, byPlayer) => this.onDestroyed(d, w, byPlayer));
    this.registry.explosionListeners.push((c, r, dmg) => this.nearExplosion(c, r, dmg));

    {
      // Composer em todas as qualidades: o passe de heat haze (refração do ar
      // quente atrás da turbina) distorce a imagem já renderizada. Bloom só no high.
      const el = this.renderer.domElement;
      const rt = new THREE.WebGLRenderTarget(el.clientWidth, el.clientHeight, {
        type: THREE.HalfFloatType,
        samples: this.opts.quality === "low" ? 0 : 4,
      });
      this.composer = new EffectComposer(this.renderer, rt);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      if (this.opts.quality === "high") {
        this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(el.clientWidth, el.clientHeight), 0.55, 0.5, 3.4));
      }
      this.heatPass = new ShaderPass({
        uniforms: {
          tDiffuse: { value: null },
          uTime: { value: 0 },
          uAspect: { value: 1 },
          uCount: { value: 0 },
          uCones: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
          uParams: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
          uPlume: { value: [new THREE.Vector4(-1, 1.6, 1, 0), new THREE.Vector4(-1, 1.6, 1, 0), new THREE.Vector4(-1, 1.6, 1, 0), new THREE.Vector4(-1, 1.6, 1, 0)] },
        },
        vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: /* glsl */ `
          uniform sampler2D tDiffuse; uniform float uTime; uniform float uAspect; uniform int uCount;
          uniform vec4 uCones[4];   // xy = início (uv), zw = fim (uv)
          uniform vec4 uParams[4];  // raio inicial, raio final (uv vertical), força, semente
          uniform vec4 uPlume[4];   // pico (fração do comprimento; <0 = perfil clássico), decaimento, velocidade da tremulação, —
          varying vec2 vUv;
          float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float noise(vec2 p){
            vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
          }
          void main(){
            vec2 uv = vUv;
            vec2 p = vec2(uv.x * uAspect, uv.y);
            vec2 off = vec2(0.0);
            for (int i = 0; i < 4; i++) {
              if (i >= uCount) break;
              vec2 a = vec2(uCones[i].x * uAspect, uCones[i].y);
              vec2 b = vec2(uCones[i].z * uAspect, uCones[i].w);
              vec2 ab = b - a;
              float len2 = max(dot(ab, ab), 1e-6);
              float t = clamp(dot(p - a, ab) / len2, 0.0, 1.0);
              float d = length(p - (a + ab * t));
              float radius = mix(uParams[i].x, uParams[i].y, t);
              float peak = uPlume[i].x;
              float along = peak < 0.0
                ? smoothstep(0.0, 0.38, t) * pow(1.0 - t, 1.6) * 1.9 // perfil clássico: zero colado na saída, pico discreto alguns metros atrás, some no fim
                : smoothstep(0.0, peak, t) * pow(1.0 - t, uPlume[i].y) / pow(1.0 - peak, uPlume[i].y) * 0.95; // calculado: pico perto do bocal, decaimento da mistura da pluma
              float spd = peak < 0.0 ? 1.0 : uPlume[i].z; // tremulação mais rápida no regime forte/pós-combustão
              float fall = smoothstep(radius, radius * 0.2, d) * along;
              if (fall <= 0.001) continue;
              float seed = uParams[i].w;
              vec2 np = p * ${HEAT_HAZE.noiseScale.toFixed(1)} + seed * 17.0;
              float n1 = noise(np + vec2(0.0, -uTime * spd * ${HEAT_HAZE.speedA.toFixed(1)})) - 0.5;
              float n2 = noise(np * 1.7 + vec2(uTime * spd * ${HEAT_HAZE.speedB.toFixed(1)}, -uTime * spd * ${HEAT_HAZE.speedC.toFixed(1)})) - 0.5;
              off += vec2(n1, n2) * fall * uParams[i].z * ${HEAT_HAZE.amp}; // tremulação rápida e pequena de calor
            }
            gl_FragColor = texture2D(tDiffuse, clamp(uv + off, 0.001, 0.999));
          }`,
      });
      this.composer.addPass(this.heatPass);
      this.composer.addPass(new OutputPass());
    }
    this.buildSpawnSlots();
    this.onResize();
    this.glare = this.opts.glare ?? 0.5;
    this.world.setGlare(0.15 + 1.7 * this.glare);
    this.world.setPhysicalAtmosphere(this.physicalAtmosphereOn);
    this.world.setLivingSky(this.livingSkyOn);
    this.world.setRealSatellites(this.realSatellitesOn);
    this.world.setMeteors(this.meteorsOn, this.meteorIntensity);
    this.world.setRainbowGain(this.rainbowGain);
    this.world.setHorizonCurvature(this.horizonCurvatureOn);
    this.world.setPrecipOptics(this.precipOpticsOn);
    this.world.setCloudShadowRain(this.cloudShadowRainOn);
    this.world.setOceanOffset(this.oceanOffset);
    this.world.setOceanMode(this.oceanMode);
    this.world.setWaterPolygonOffset(this.waterPolygonOffset);
    this.applyWeather();
    this.respawn();
    const qnh = Math.round(this.wx.pressureHpa);
    this.opts.onRadio(
      `TORRE ${ap.atcName.toUpperCase()}`,
      `${this.opts.callsign}, bem-vindo a ${ap.name} (${ap.icao}). Pista em uso ${this.layout.activeIdent}, vento ${this.windString}, QNH ${qnh}, ${this.wx.summary.toLowerCase()}. Solicite táxi no Solo ${ap.freqs.gnd}. Segure V para falar ou Enter para o chat. Ajuste o altímetro com F3/F4.`,
      "atc"
    );
    this.opts.onRadio("SISTEMA", "Solte o freio (B) · ↑/↓ profundor · ←/→ aileron · Q/E ou ,/. leme (TAB acopla) · * declara guerra/cessar-fogo · / ou 9 spoiler · N freio aerodinâmico · SHIFT/CTRL potência · F2/Ç motor · G trem · F flaps · Z/X flares/chaff · L luz do cockpit · T tags/rótulos · Enter chat do rádio · F3/F4 QNH do altímetro · botão direito/O mouse-controle · W/S/A/D cabeça na cabine · Insert/Home trim · R radar · M mapa · U ADS-B · Y Live ATC · P painel · J rádio · H ajuda", "system");
    this.opts.onLoading("Pronto", 1);
    this.ready = true;
    this.opts.onReady();
    // meteorologia seguindo o OBSERVADOR (etapa 4): verifica a cada ~45 s,
    // busca só após ~20 km ou ~10 min, cache por célula geográfica e
    // interpolação suave entre leituras (sem salto visual). Sem dado real
    // mantém a leitura atual/preset simulado. O aeroporto segue sendo
    // atualizado à parte (QNH/pista), sem trocar a do observador.
    this.wxTimer = window.setInterval(async () => {
      if (this.wxMode !== "live" || this.disposed) return;
      const now = Date.now();
      if (now - this.wxAirportFetchT > 600000) {
        this.wxAirportFetchT = now;
        const wa = await fetchWeather(ap.lat, ap.lon, 6000);
        if (wa.source === "live") this.wxAirport = wa;
      }
      const followed = this.followTarget ? this.resolveFollowView()?.pos : null;
      const obs = followed ?? (this.cameraMode === "tower" ? this.camera.position : this.pos);
      const [lat, lon] = this.frame.toLatLon(obs.x, obs.z);
      if (!shouldRefetchObserverWeather(this.wxObserverFix, lat, lon, now)) return;
      const cell = weatherCellKey(lat, lon);
      const hit = this.wxCellCache.get(cell);
      const w = hit && now - hit.t < 600000 ? hit.wx : await fetchWeather(lat, lon, 6000);
      if (w.source !== "live") return; // fallback: mantém a leitura atual
      this.wxCellCache.set(cell, { t: now, wx: w });
      this.wxObserverFix = { lat, lon, atMs: now };
      this.wxTarget = w;
      this.wxBlendApplyT = 0;
    }, OBSERVER_WX_CHECK_MS);
    this.lastT = performance.now();
    this.loop(this.lastT);
  }

  private applyWeather() {
    const w = this.wx;
    const snow = w.snow > 0.05 || (w.tempC < 0.5 && w.precip > 0.05);
    const k = clamp(snow ? Math.max(w.snow / 2.2, w.precip / 4) : w.precip / 14, 0, 1);
    this.precipBase = { mode: snow ? "snow" : "rain", intensity: k, hail: w.hail ?? 0 };
    this.precipK = -1; // força reaplicar (já escalado pela altitude)
    this.applyPrecipAltitude();
    this.envDirty = true;
  }

  // ------------------------------------------------------------ relógio
  getSimDate() {
    return new Date(this.simMs);
  }
  shiftTime(hours: number) {
    this.simMs += hours * 3600000;
    this.envDirty = true;
  }
  setTimeScale(n: number) {
    this.timeScale = n;
  }
  syncRealTime() {
    this.simMs = Date.now();
    this.timeScale = 1;
    this.envDirty = true;
  }

  // ------------------------------------------------------------ input
  private onKeyDown = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement;
    const tag = el?.tagName;
    // digitando no chat/inputs (incl. contentEditable) nenhuma tecla voa nem vira a cabeça
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) return;
    this.initAudio();
    const c = e.code;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab", "Backspace", "Insert", "Home", "PageUp", "PageDown"].includes(c)) e.preventDefault();
    if (e.key === ";") this.brakeKeyCode = c; // freio progressivo (Ç continua motor)
    // QNH do altímetro: F3 −1 hPa · F4 +1 hPa (Shift = ±10); segurar repete
    if ((c === "F3" || c === "F4") && this.ready) {
      e.preventDefault();
      this.localTakeover(["qnh"]);
      const step = (c === "F4" ? 1 : -1) * (e.shiftKey ? 10 : 1);
      const next = clampQnhSet(this.altimeterQnh + step);
      if (next !== this.altimeterQnh) {
        this.altimeterQnh = next;
        const amb = Math.round(this.wx.pressureHpa);
        this.opts.onRadio("SISTEMA", `Altímetro QNH ${next} hPa${next === amb ? " (= ambiente, indicação correta)" : ` (ambiente ${amb}: erro de ${(next - amb) * 28 > 0 ? "+" : ""}${(next - amb) * 28} ft)`} — F3/F4 ajusta`, "system");
      }
      return;
    }
    if (this.keys.has(c)) return;
    this.keys.add(c);
    if (!this.ready) return;
    // F8: retomar controle / liberar MCP (telemetria nunca desconecta)
    if (c === "F8") { e.preventDefault(); this.toggleMcpControl(); return; }
    // F9: modo SLEW (posicionar no mapa/altitude; sair voando)
    if (c === "F9") { e.preventDefault(); this.setSlew(!this.slewOn); return; }
    // prioridade absoluta do jogador: tecla local trava o canal do MCP
    {
      const stickKeys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "KeyQ", "KeyE", "Comma", "Period"];
      if (stickKeys.includes(c)) this.localTakeover(["stick", "autopilot"]);
      else if (c === "ShiftLeft" || c === "ShiftRight" || c === "ControlLeft" || c === "ControlRight") this.localTakeover(["throttle", "autopilot"]);
      else if (c === "Backspace" || e.key === ";") this.localTakeover(["brake"]);
      else if (c === "Insert" || c === "Home" || c === "PageUp" || c === "PageDown") this.localTakeover(["trim", "autopilot"]);
      else if (c === "Space") this.localTakeover(["fire"]);
      else if (c === "KeyZ" || c === "KeyX") this.localTakeover(["countermeasure"]);
    }
    const say = (t: string) => this.opts.onRadio("SISTEMA", t, "system");
    // spoiler: suporta '/' em qualquer layout (ABNT2 IntlRo, US Slash, NumPad) ou tecla 9
    if (e.key === "/" || c === "Slash" || c === "IntlRo" || c === "NumpadDivide" || c === "Digit9") {
      this.localTakeover(["spoiler"]);
      this.toggleSpoiler();
      return;
    }
    // declarar guerra / cessar-fogo: asterisco (teclado numérico ou Shift+8)
    if (e.key === "*" || c === "NumpadMultiply") { e.preventDefault(); this.localTakeover(["war"]); this.toggleWar(); return; }
    switch (c) {
      case "KeyG":
        this.localTakeover(["gear"]);
        if (this.spec.fixedGear) say("O Cessna 172 tem trem de pouso fixo.");
        else if (this.onGroundNow && this.gear) say("Trem travado: peso sobre as rodas (WOW). Decole para recolher.");
        else {
          this.gear = !this.gear;
          this.gearPrevMoving = true;
          this.gearWarned.clear();
          this.audio?.playGearMove(this.gear);
          say(this.gear ? "Baixando trem de pouso…" : "Recolhendo trem de pouso…");
        }
        break;
      case "KeyF":
        this.localTakeover(["flaps"]);
        this.flaps = this.flaps >= 1 ? 0 : this.flaps + 0.5;
        this.audio?.playActuator(this.flaps > 0);
        break;
      case "KeyK":
        this.canopyOpen = !this.canopyOpen;
        this.initAudio();
        this.audio?.playCanopy(this.canopyOpen);
        say(this.canopyOpen ? "Canopy ABERTO (K fecha) — vento na cabine." : "Canopy FECHADO e travado (K abre).");
        break;
      case "F2":
      case "Semicolon": {
        e.preventDefault();
        if (this.crashed) break;
        if (!this.engineOn && this.fuel <= 0) { say("⚠ Sem combustível — motor não parte. Reabasteça no pátio."); break; }
        // corte/partida local trava motor+manete+autopilot do MCP:
        // desligado pelo jogador nunca reacende por comando MCP
        this.localTakeover(["engine", "throttle", "autopilot"]);
        this.engineOn = !this.engineOn;
        if (!this.engineOn) this.throttle = 0;
        say(this.engineOn
          ? "🔑 Partida do motor… aguardando spool até a marcha lenta. (F2/Ç corta)"
          : "🔑 Corte do motor — rotação caindo, sem empuxo. (F2/Ç dá partida)");
        break;
      }
      case "KeyB": this.localTakeover(["brake"]); this.brake = !this.brake; break;
      case "KeyC": {
        this.localTakeover(["camera"]);
        if (this.followTarget) {
          this.clearFollowObject();
          break;
        }
        const modes: CameraMode[] = ["chase", "cockpit", "tower", "orbit", "flyby"];
        this.cameraMode = modes[(modes.indexOf(this.cameraMode) + 1) % modes.length];
        if (this.cameraMode === "flyby") this.placeFlyby();
        break;
      }
      case "Enter":
      case "NumpadEnter":
        if (this.crashed) this.respawn();
        break;
      case "Escape":
        if (this.followTarget) this.clearFollowObject();
        break;
      case "Tab":
        this.toggleRudderCoupled();
        break;
      case "Digit1": this.localTakeover(["weapon"]); this.weapon = "cannon"; break;
      case "Digit2": this.localTakeover(["weapon"]); if (this.spec.loadout.bomb) this.weapon = "bomb"; break;
      case "Digit3": this.localTakeover(["weapon"]); if (this.spec.loadout.missileIR) this.weapon = "missileIR"; break;
      case "Digit4": this.localTakeover(["weapon"]); if (this.spec.loadout.missileRAD) this.weapon = "missileRAD"; break;
      case "KeyN": this.localTakeover(["speedBrake"]); this.toggleSpeedBrake(); break;
      case "F6": e.preventDefault(); this.toggleAntiIce(); break;
      case "KeyO":
        this.setMouseMode(!this.mouseMode);
        break;
      case "KeyU": this.toggleLiveTraffic(); break;
      case "Digit5": this.localTakeover(["lights"]); this.toggleLight("nav"); break;
      case "Digit6": this.localTakeover(["lights"]); this.toggleLight("beacon"); break;
      case "Digit7": this.localTakeover(["lights"]); this.toggleLight("strobe"); break;
      case "Digit8": this.localTakeover(["lights"]); this.toggleLight("landing"); break;
      case "KeyL": this.localTakeover(["lights"]); this.toggleLight("cockpit"); break;
    }
  };
  /**
   * Alterna mouse-controle / mouse normal (tecla O ou botão direito).
   * Ao acionar, a posição ATUAL do cursor vira o zero dos eixos do manche —
   * onde quer que ele esteja, sem guinada/tranco. Contramedidas seguem nas
   * teclas Z (flares) e X (chaff).
   */
  private setMouseMode(on: boolean) {
    this.mouseMode = on;
    this.mouse.x = 0;
    this.mouse.y = 0;
    this.mouseFire = false;
    this.camOrbit.dragging = false;
    if (on) this.mouseZero = { ...this.cursor };
    // pilotando com o mouse, a setinha some (volta ao sair do modo)
    document.documentElement.classList.toggle("sbvs-mouse-pilot", on);
    this.opts.onRadio("SISTEMA", on
      ? "🖱 Mouse como CONTROLE ativado (zero do manche onde o cursor está) — mova para profundor/aileron; roda = potência; esquerdo = disparar; botão direito ou O volta ao mouse normal. Flares/chaff: Z/X."
      : "🖱 Mouse normal — clique nos painéis, arraste no fundo para orbitar a câmera externa, roda = zoom. Botão direito ou O reativa o mouse-controle.", "system");
  }
  private onKeyUp = (e: KeyboardEvent) => { this.keys.delete(e.code); if (e.code === this.brakeKeyCode) this.brakeKeyCode = null; };
  /** perder o foco da janela solta tudo (senão W/A/D etc. ficam "presos" sem keyup) */
  private onBlur = () => { this.keys.clear(); this.brakeKeyCode = null; };
  private onMouseMove = (e: MouseEvent) => {
    this.cursor = { x: e.clientX, y: e.clientY };
    if (this.mouseMode) {
      const sc = window.innerHeight * 0.4;
      const curve = (v: number) => {
        const a = Math.abs(v);
        const d = a < 0.05 ? 0 : (a - 0.05) / 0.95;
        return Math.sign(v) * Math.min(1, Math.pow(d, 1.25));
      };
      // eixos relativos ao zero capturado ao acionar (não ao centro da tela)
      this.mouse.x = curve(clamp((e.clientX - this.mouseZero.x) / sc, -1, 1));
      this.mouse.y = curve(clamp((e.clientY - this.mouseZero.y) / sc, -1, 1));
      if (Math.abs(this.mouse.x) > 0.08 || Math.abs(this.mouse.y) > 0.08) {
        this.localTakeover(["stick", "autopilot"]);
      }
      return;
    }
  };
  /** toques/mouse ativos no canvas p/ gesto da câmera externa */
  private camPointers = new Map<number, { x: number; y: number }>();
  private pinchPrev = 0;
  private onPointerMove = (e: PointerEvent) => {
    if (!this.camPointers.has(e.pointerId)) return;
    const prev = this.camPointers.get(e.pointerId)!;
    this.camPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...this.camPointers.values()];
    if (this.wreckCamActive() && this.wreckCam) {
      // câmera livre dos destroços: 1 dedo/mouse orbita (ou pan com
      // botão direito/meio/Shift), 2 dedos pinch zoom + órbita
      const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
      if (pts.length >= 2) {
        const d = touchDist(pts[0], pts[1]);
        if (this.pinchPrev > 0) this.wreckCam = wreckPinchZoom(this.wreckCam!, this.pinchPrev, d);
        this.pinchPrev = d;
        this.wreckCam = wreckOrbit(this.wreckCam!, dx / 2, dy / 2);
      } else if (this.wreckPanDrag) {
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
        const upv = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
        this.wreckCam = wreckPan(this.wreckCam!, dx, dy, right, upv);
      } else {
        this.wreckCam = wreckOrbit(this.wreckCam!, dx, dy);
      }
      this.camOrbit.lx = e.clientX;
      this.camOrbit.ly = e.clientY;
      return;
    }
    if (pts.length >= 2) {
      // pinch: aproxima/afasta; ponto médio também orbita
      const d = touchDist(pts[0], pts[1]);
      if (this.pinchPrev > 0) Object.assign(this.camOrbit, pinchZoom(this.camOrbit, this.pinchPrev, d));
      this.pinchPrev = d;
      Object.assign(this.camOrbit, orbitDrag(this.camOrbit, (e.clientX - prev.x) / 2, (e.clientY - prev.y) / 2));
    } else {
      Object.assign(this.camOrbit, orbitDrag(this.camOrbit, e.clientX - prev.x, e.clientY - prev.y));
    }
    this.camOrbit.lx = e.clientX;
    this.camOrbit.ly = e.clientY;
  };
  /**
   * Botão direito global na tela de voo: alterna mouse-controle ⇄ cursor
   * livre em qualquer ponto (painel, gavetas, menu, janelas incluídos).
   * Exceções em rightClick.ts: campo editável/link mantém o menu do
   * navegador, destroços mantém o pan, SLEW não alterna. O Inspector e
   * o hangar não têm engine vivo, então lá nada muda.
   */
  private onWindowPointerDown = (e: PointerEvent) => {
    if (e.button !== 2) {
      // arrasto da câmera do objeto observado em qualquer ponto da tela
      // de voo (fundo de painel/gaveta/menu/janela incluído), sem roubar
      // clique de botão/campo/slider/alça, gesto do mapa/radar (canvas),
      // rolagem por toque, controles de tela nem seleção de objetos —
      // exceções em cameraDrag.ts
      const t = classifyCameraDragTarget(e.target);
      const drag = decideCameraDrag({
        button: e.button, shiftKey: e.shiftKey, pointerType: e.pointerType,
        ...t,
        mouseMode: this.mouseMode,
        wreckCam: this.wreckCamActive(),
        followOrExternal: !!this.followTarget || this.cameraMode === "chase" || this.cameraMode === "orbit",
        slew: this.slewOn,
      });
      if (drag === "ignore") return;
      e.preventDefault();
      this.initAudio();
      this.cursor = { x: e.clientX, y: e.clientY };
      if (drag !== "orbit" && !this.wreckCam) this.wreckCam = wreckCamStart(this.spec.span, 0.6);
      this.wreckPanDrag = drag === "wreck-pan";
      this.camOrbit.dragging = true;
      this.camOrbit.lx = e.clientX;
      this.camOrbit.ly = e.clientY;
      this.camPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.camPointers.size === 2) {
        const pts = [...this.camPointers.values()];
        this.pinchPrev = touchDist(pts[0], pts[1]);
      }
      return;
    }
    const { editable, link } = classifyPointerTarget(e.target);
    const action = decideRightClick({
      button: e.button, editable, link,
      wreckCam: this.wreckCamActive(), slew: this.slewOn,
    });
    if (action === "browser-menu") return;
    e.preventDefault();
    this.cursor = { x: e.clientX, y: e.clientY };
    if (action === "toggle-mouse") {
      this.initAudio();
      this.setMouseMode(!this.mouseMode);
    } else if (action === "wreck-pan") {
      // pan da câmera dos destroços também sobre os overlays
      if (!this.wreckCam) this.wreckCam = wreckCamStart(this.spec.span, 0.6);
      this.wreckPanDrag = true;
      this.camOrbit.dragging = true;
      this.camOrbit.lx = e.clientX;
      this.camOrbit.ly = e.clientY;
      this.camPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.camPointers.size === 2) {
        const pts = [...this.camPointers.values()];
        this.pinchPrev = touchDist(pts[0], pts[1]);
      }
    }
    // SLEW ("ignore"): só o preventDefault acima — sem menu, sem alternar
  };
  private onPointerDown = (e: PointerEvent) => {
    this.initAudio();
    this.cursor = { x: e.clientX, y: e.clientY };
    if (this.wreckCamActive() && (e.button === 0 || e.button === 1)) {
      // destroços: esquerdo orbita; meio/Shift+esquerdo = pan
      // (botão direito = pan global em onWindowPointerDown)
      e.preventDefault();
      if (!this.wreckCam) this.wreckCam = wreckCamStart(this.spec.span, 0.6);
      this.wreckPanDrag = e.button !== 0 || e.shiftKey;
      this.camOrbit.dragging = true;
      this.camOrbit.lx = e.clientX;
      this.camOrbit.ly = e.clientY;
      this.camPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.camPointers.size === 2) {
        const pts = [...this.camPointers.values()];
        this.pinchPrev = touchDist(pts[0], pts[1]);
      }
      try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* mouse sem captura */ }
      return;
    }
    // botão direito é global (onWindowPointerDown) — aqui só esquerdo/meio
    if (e.button === 2) return;
    if (this.mouseMode) {
      if (e.button === 0) { this.mouseFire = true; this.localTakeover(["fire"]); }
      e.preventDefault();
      return;
    }
    // câmera externa livre: mouse OU dedo (chase, orbit ou ADS-B).
    // 1 dedo arrasta = orbita ao redor; 2 dedos = pinch zoom.
    if (e.button === 0 && (this.followTarget || this.cameraMode === "chase" || this.cameraMode === "orbit")) {
      this.camOrbit.dragging = true;
      this.camOrbit.lx = e.clientX;
      this.camOrbit.ly = e.clientY;
      this.camPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.camPointers.size === 2) {
        const pts = [...this.camPointers.values()];
        this.pinchPrev = touchDist(pts[0], pts[1]);
      }
      try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* mouse sem captura */ }
    }
  };
  private onPointerUp = (e: PointerEvent) => {
    if (e.button === 0) this.mouseFire = false;
    this.camPointers.delete(e.pointerId);
    if (this.camPointers.size < 2) this.pinchPrev = 0;
    if (this.camPointers.size === 0) this.camOrbit.dragging = false;
  };
  private onDblClick = () => {
    if (this.wreckCamActive() && this.wreckCam) {
      // volta ao enquadramento inicial dos destroços
      this.wreckCam = wreckCamStart(this.spec.span, this.wreckCam!.yaw);
      return;
    }
    if (!this.mouseMode && (this.followTarget || this.cameraMode === "chase" || this.cameraMode === "orbit")) {
      this.camOrbit.yaw = 0;
      this.camOrbit.pitch = 0.2;
      this.camOrbit.distMul = 1;
    }
  };
  private onWheel = (e: WheelEvent) => {
    if (this.wreckCamActive() && this.wreckCam) {
      e.preventDefault();
      this.wreckCam = wreckWheelZoom(this.wreckCam!, e.deltaY);
      return;
    }
    if (this.mouseMode) {
      e.preventDefault();
      this.localTakeover(["throttle", "autopilot"]);
      this.virtualThrottle = null;
      this.throttle = clamp(this.throttle - Math.sign(e.deltaY) * 0.05, 0, 1);
      return;
    }
    if (this.followTarget || this.cameraMode === "chase" || this.cameraMode === "orbit") {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.12 : 0.89;
      this.camOrbit.distMul = clamp(this.camOrbit.distMul * factor, 0.3, 5.5);
    }
  };
  /** Menu de contexto suprimido na tela de voo inteira, exceto onde ele
   *  faz sentido: campo editável (colar) e link (abrir em nova guia). */
  private onContext = (e: Event) => {
    if (!allowContextMenu(classifyPointerTarget(e.target))) e.preventDefault();
  };
  private onResize = () => {
    const el = this.renderer.domElement.parentElement;
    if (!el) return;
    this.renderer.setSize(el.clientWidth, el.clientHeight);
    this.composer?.setSize(el.clientWidth, el.clientHeight);
    this.camera.aspect = el.clientWidth / el.clientHeight;
    this.camera.updateProjectionMatrix();
  };

  setClearance(c: Partial<FlightEngine["clearance"]>) {
    Object.assign(this.clearance, c);
  }

  // ---- arbitragem local × MCP (prioridade absoluta do jogador) ----
  /** Ponte MCP ligada/desligada no hangar (indicador na tela). */
  setMcpBridgeActive(on: boolean) { this.mcpArb.bridgeActive = on; }
  get mcpControlEpoch() { return this.mcpArb.epoch; }
  /** Input local num canal: trava o MCP nele e cancela o comando
   *  MCP vigente (manche/manete/autopilot) na hora. */
  private localTakeover(channels: McpChannel[]) {
    localOverride(this.mcpArb, channels, Date.now());
    if (channels.includes("stick") || channels.includes("autopilot")) {
      this.mcpStick.active = false; this.mcpStick.pitch = 0; this.mcpStick.roll = 0; this.mcpStick.yaw = 0;
      this.mcpAuto.on = false;
    }
    if (channels.includes("throttle") || channels.includes("engine") || channels.includes("autopilot")) {
      this.virtualReverse = 0;
      this.mcpThrottle = null;
      if (this.mcpAuto.on) this.mcpAuto.speedKt = null;
    }
    if (channels.includes("fire")) this.virtualFire = false;
    if (channels.includes("countermeasure")) { this.virtualFlares = false; this.virtualChaff = false; }
  }
  /** Botão/tecla F8: se o MCP comanda, retoma (pausa o controle MCP,
   *  telemetria continua); se travado/pausado, libera o MCP. */
  toggleMcpControl() {
    const a = this.mcpArb;
    if (a.paused || a.latched.size) {
      releaseMcp(a, Date.now());
      this.opts.onRadio("SISTEMA", "🤖 MCP LIBERADO pelo jogador — comandos novos do MCP voltam a valer (pendentes velhos continuam descartados). F8 retoma o controle.", "system");
    } else {
      pauseMcp(a, Date.now());
      this.mcpStick.active = false; this.mcpThrottle = null; this.mcpAuto.on = false;
      this.virtualFire = false; this.virtualFlares = false; this.virtualChaff = false;
      this.opts.onRadio("SISTEMA", "✋ VOCÊ RETOMOU O CONTROLE — controle MCP pausado (telemetria continua). F8 libera o MCP.", "system");
    }
  }

  /** Pausa/retoma a simulação (física, tráfego, relógio e áudio) mantendo o render ativo */
  setPaused(p: boolean, fromMcp = false) {
    if (!fromMcp) this.localTakeover(["pause"]);
    if (this.paused === p) return;
    this.paused = p;
    if (this.audio) {
      const ctx = (this.audio as unknown as { ctx?: AudioContext }).ctx;
      if (ctx) {
        if (p) void ctx.suspend().catch(() => undefined);
        else void ctx.resume().catch(() => undefined);
      }
    }
    this.opts.onRadio(
      "SISTEMA",
      p ? "⏸ SIMULAÇÃO PAUSADA — o mundo continua congelado (tecla Pause para retomar)." : "▶ SIMULAÇÃO RETOMADA.",
      "system"
    );
  }

  /** Mute global: motor da aeronave, rádio e TTS */
  setMuted(m: boolean) {
    this.muted = m;
    this.audio?.setMuted(m);
    if (!m) this.initAudio();
  }

  /** Clique de PTT (abertura/fechamento do canal) */
  pttClick(open: boolean) {
    this.initAudio();
    if (open) this.blip(1180, 0.07, 0.07, "square");
    else this.blip(760, 0.06, 0.05, "square");
    this.noiseBurst(0.1, 0.05, 2400, "bandpass");
  }

  /** dados p/ a torre do simulador controlar o ADS-B em aproximação (item 16) */
  adsbTowerData() {
    const r = this.layout.active;
    const dx = this.pos.x - r.cx, dz = this.pos.z - r.cz;
    const along = dx * r.ux + dz * r.uz;
    const across = -dx * r.uz + dz * r.ux;
    return {
      contacts: this.live.approachContacts(),
      playerOnRunway: this.onGroundNow && Math.abs(across) <= r.wid / 2 + 25 && Math.abs(along) <= r.len / 2,
    };
  }

  /** tráfego real ADS-B — tecla U */
  toggleLiveTraffic(): boolean {
    if (!this.ready) return true;
    const on = this.live.toggle();
    this.opts.onRadio(
      "SISTEMA",
      on
        ? "📡 Tráfego real ADS-B ATIVADO — aeronaves reais nas posições transmitidas agora (adsb.fi/OpenSky)."
        : "Tráfego ADS-B desativado — apenas o tráfego IA do aeroporto permanece.",
      "system"
    );
    return on;
  }

  // ---------- API dos controles virtuais (mobile) ----------
  /** Comando do manche virtual. pitch > 0 = puxar (nariz sobe); roll > 0 = rolar à direita. */
  setVirtualStick(pitch: number, roll: number) {
    if (Math.abs(pitch) > 0.05 || Math.abs(roll) > 0.05) this.localTakeover(["stick", "autopilot"]);
    this.virtualStick.pitch = clamp(pitch, -1, 1);
    this.virtualStick.roll = clamp(roll, -1, 1);
    this.virtualStick.active = true;
  }
  releaseVirtualStick() {
    this.virtualStick.pitch = 0;
    this.virtualStick.roll = 0;
    this.virtualStick.active = false;
  }
  /** Manete: 0 = mínimo, 1 = máximo (aplicada no próximo quadro). */
  setVirtualThrottle(v: number | null) {
    if (v !== null) this.localTakeover(["throttle", "autopilot"]);
    this.virtualThrottle = v === null ? null : clamp(v, 0, 1);
  }
  /** Reverso da manete de tela: arrastar p/ trás abaixo do idle.
   *  0 = recolhido, 1 = reverso máximo (só jato, no solo). */
  setVirtualReverse(v: number) {
    if (v > 0) this.localTakeover(["throttle", "autopilot"]);
    this.virtualReverse = clamp(v, 0, 1);
    if (this.virtualReverse > 0) this.throttle = 0;
  }
  setVirtualFire(on: boolean) {
    if (on) this.localTakeover(["fire"]);
    this.virtualFire = on;
    if (on) this.initAudio();
  }
  setVirtualCountermeasure(kind: "flare" | "chaff", on: boolean) {
    if (on) this.localTakeover(["countermeasure"]);
    if (kind === "flare") this.virtualFlares = on;
    else this.virtualChaff = on;
    if (on) this.initAudio();
  }
  /** Seleção de armamento por botão (valida a disponibilidade na aeronave). */
  setWeapon(w: WeaponKind) {
    this.localTakeover(["weapon"]);
    if (w === "cannon" && this.spec.loadout.cannon === 0) return;
    if (w === "bomb" && this.spec.loadout.bomb === 0) return;
    if (w === "missileIR" && this.spec.loadout.missileIR === 0) return;
    if (w === "missileRAD" && this.spec.loadout.missileRAD === 0) return;
    this.weapon = w;
  }
  /** Disparo único (toque no botão de tiro). */
  fireVirtualOnce() {
    this.localTakeover(["fire", "weapon"]);
    if (this.weapon === "cannon") return; // canhão é contínuo
    this.fireOnce();
  }
  toggleGearVirtual() {
    this.localTakeover(["gear"]);
    if (this.spec.fixedGear) return;
    if (this.onGroundNow && this.gear) return;
    this.gear = !this.gear;
    this.gearPrevMoving = true;
    this.gearWarned.clear();
    this.audio?.playGearMove(this.gear);
  }
  cycleFlapsVirtual() {
    this.localTakeover(["flaps"]);
    this.flaps = this.flaps >= 1 ? 0 : this.flaps + 0.5;
    this.audio?.playActuator(this.flaps > 0);
  }
  toggleBrakeVirtual() {
    this.localTakeover(["brake"]);
    this.brake = !this.brake;
  }

  /** Ciclo de câmera exposto aos botões virtuais (mobile). */
  cycleCamera() {
    this.localTakeover(["camera"]);
    if (this.followTarget) {
      this.clearFollowObject();
      return;
    }
    const modes: CameraMode[] = ["chase", "cockpit", "tower", "orbit", "flyby"];
    this.cameraMode = modes[(modes.indexOf(this.cameraMode) + 1) % modes.length];
    if (this.cameraMode === "flyby") this.placeFlyby();
  }

  /** Luzes externas pelo painel ou pelas teclas 5-8 (mesmo estado). */
  toggleLight(key: keyof FlightEngine["lights"], fromMcp = false) {
    if (!fromMcp) this.localTakeover(["lights"]);
    this.lights[key] = !this.lights[key];
    const on = this.lights[key];
    const msg = {
      nav: `Luzes de navegação ${on ? "ACESAS" : "APAGADAS"} (5)`,
      beacon: `Beacon (anti-colisão vermelho) ${on ? "LIGADO" : "DESLIGADO"} (6)`,
      strobe: `Strobes (flash branco) ${on ? "LIGADOS" : "DESLIGADOS"} (7)`,
      landing: `Luzes de pouso/táxi ${on ? "ACESAS" : "APAGADAS"} (8)`,
      cockpit: `Luz do cockpit ${on ? "ACESA" : "APAGADA"} (L)`,
    }[key];
    this.opts.onRadio("SISTEMA", msg, "system");
  }

  toggleSpeedBrake(fromMcp = false) {
    if (!fromMcp) this.localTakeover(["speedBrake"]);
    this.speedBrake = !this.speedBrake;
    this.initAudio();
    this.audio?.playSpoiler(this.speedBrake);
    this.opts.onRadio("SISTEMA",
      this.speedBrake ? "FREIO AERODINÂMICO ABERTO — arrasto forte (N fecha)" : "Freio aerodinâmico fechado",
      "system");
  }

  toggleSpoiler(fromMcp = false) {
    if (!fromMcp) this.localTakeover(["spoiler"]);
    this.spoiler = !this.spoiler;
    this.initAudio();
    this.audio?.playSpoiler(this.spoiler);
    this.opts.onRadio(
      "SISTEMA",
      this.spoiler
        ? "SPOILER ESTENDIDO — sustentação reduzida (9 ou /); freio aerodinâmico é o N"
        : "Spoiler recolhido",
      "system"
    );
  }

  toggleRudderCoupled() {
    this.rudderCoupled = !this.rudderCoupled;
    this.opts.onRadio(
      "SISTEMA",
      this.rudderCoupled
        ? "Leme ACOPLADO aos ailerons (coordenação automática ativada — TAB alterna)"
        : "Leme INDEPENDENTE dos ailerons — use Q / E ou < / > (TAB alterna)",
      "system"
    );
  }

  /** Declarar guerra / cessar-fogo (tecla * ou clique no indicador do HUD).
   *  Em paz os SAMs não rastreiam nem disparam; em guerra, engajam normalmente
   *  (ainda sem atirar com o jogador no solo). Renascer volta à paz. */
  toggleWar(fromMcp = false) {
    if (!fromMcp) this.localTakeover(["war"]);
    if (this.crashed) return;
    this.warDeclared = !this.warDeclared;
    this.opts.onEvent?.(this.warDeclared ? "war" : "peace", { fromMcp });
    // em guerra NENHUM dano do cenário se recupera (prédios, pista,
    // crateras, SAMs, reparo no pátio): o relógio de recuperação pausa
    // e, no cessar-fogo, retoma de onde parou
    this.registry.recovery.setWar(this.warDeclared, performance.now());
    if (!this.warDeclared) this.weapons?.standDown();
    this.opts.onRadio(
      "SISTEMA",
      this.warDeclared
        ? "⚔ GUERRA DECLARADA — sítios SAM liberados para rastrear e disparar contra você. Nada do cenário se recupera enquanto durar a guerra. (* = cessar-fogo)"
        : "🕊 CESSAR-FOGO — paz restabelecida: SAMs param de rastrear/disparar, mísseis em voo perdem a guiagem e a recuperação do cenário retoma de onde parou. (* declara guerra de novo)",
      "system"
    );
  }

  setSelectedAdsb(hex: string | null) {
    this.selectedHex = hex;
  }

  setFollowAdsb(hex: string | null) {
    if (hex) {
      this.selectedHex = hex;
      const f = this.live?.getFlight(hex);
      this.setFollowObject("adsb", hex, f ? `${f.cs} (${f.type})` : hex, true);
    } else if (this.followTarget) {
      this.clearFollowObject();
    }
  }

  /** Seguir objeto clicado no mapa: câmera externa orbital ao redor
   *  dele (arrastar gira, roda zoom), controle continua no jogador.
   *  Persiste enquanto o objeto existir, mesmo fora do LOD visual. */
  setFollowObject(kind: FollowKind, id: string, name: string, quiet = false) {
    this.followTarget = { kind, id, name };
    this.followHex = kind === "adsb" ? id : null;
    if (kind === "adsb") this.selectedHex = id;
    this.camOrbit.yaw = 0.55;
    this.camOrbit.pitch = 0.22;
    this.camOrbit.distMul = 1;
    if (!quiet || kind !== "adsb") {
      this.opts.onRadio("SISTEMA",
        `🎥 Seguindo ${name} em câmera externa — arraste p/ girar ao redor, roda p/ zoom, ESC (ou clique na sua aeronave no mapa) p/ voltar. O controle continua na sua aeronave (${this.opts.callsign}).`,
        "system");
    } else {
      this.opts.onRadio("SISTEMA", `🎥 Acompanhando ${name} em câmera 3D livre — arraste o mouse para girar, roda para zoom, ESC para voltar. O controle continua na sua aeronave (${this.opts.callsign}).`, "system");
    }
  }

  clearFollowObject(lostName?: string) {
    if (!this.followTarget && !this.followHex) return;
    this.followTarget = null;
    this.followHex = null;
    this.camOrbit.yaw = 0;
    this.camOrbit.pitch = 0.2;
    this.camOrbit.distMul = 1;
    this.opts.onRadio("SISTEMA", lostName
      ? `⚠ ${lostName} saiu do alcance/sumiu — retornando à sua aeronave (${this.opts.callsign}).`
      : `Retornando à sua aeronave (${this.opts.callsign}).`, "system");
  }

  /** posição/rumo/tamanho do alvo seguido agora; null = sumiu */
  private resolveFollowView(): { pos: THREE.Vector3; headingRad: number; span: number } | null {
    const t = this.followTarget;
    if (!t) return null;
    const elev = this.opts.airport.elevM;
    switch (t.kind) {
      case "adsb": {
        const fv = this.live?.getFollowView(t.id);
        if (fv) {
          const f = new THREE.Vector3(0, 0, -1).applyQuaternion(fv.quat);
          return { pos: fv.pos, headingRad: Math.atan2(f.x, f.z), span: fv.span };
        }
        // contato distante só-dado (LOD longe): câmera vai até ele mesmo
        // sem modelo; quando aproximar, o modelo nasce pelo LOD normal
        const far = this.live?.farContacts().find((c) => c.hex === t.id);
        if (!far) return null;
        const w = this.frame.toWorld(far.lat, far.lon);
        return {
          pos: new THREE.Vector3(w.x, far.altFt / FT - elev, w.z),
          headingRad: Math.PI - (far.trackDeg * Math.PI) / 180, span: 40,
        };
      }
      case "ship": {
        const sh = this.shipSys?.followView(t.id);
        if (!sh) return null;
        return { pos: sh.pos, headingRad: Math.PI - (sh.headingDeg * Math.PI) / 180, span: Math.max(20, sh.lengthM) };
      }
      case "npc": {
        const pl = this.traffic.planes.find((x) => x.id === t.id && x.state === "ok" && this.npcActive(x));
        if (!pl) return null;
        const f = new THREE.Vector3(0, 0, -1).applyQuaternion(pl.quat);
        return { pos: pl.pos.clone(), headingRad: Math.atan2(f.x, f.z), span: pl.spec.span };
      }
      case "player": {
        const r = this.remotes.get(t.id);
        if (!r || !r.alive) return null;
        return {
          pos: r.model.group.position.clone(),
          headingRad: Math.atan2(r.st.vx, r.st.vz), span: r.spec.span,
        };
      }
      case "airport": {
        const a = this.streamedAirports.find((x) => (x.icao || x.ident) === t.id);
        if (a) {
          const w = this.frame.toWorld(a.lat, a.lon);
          const longest = a.runways.reduce((m, r) => Math.max(m, r.lengthM), 0);
          return {
            pos: new THREE.Vector3(w.x, a.elevFt / FT - elev, w.z),
            headingRad: 0, span: Math.max(300, longest),
          };
        }
        if (t.id === this.opts.airport.icao) {
          return { pos: new THREE.Vector3(0, 0, 0), headingRad: 0, span: 1200 };
        }
        return null;
      }
    }
  }

  /** fichinha ao vivo do objeto seguido (null = seguindo a si mesmo) */
  followObjectInfo(): FollowObjectInfo | null {
    const t = this.followTarget;
    if (!t) return null;
    const elev = this.opts.airport.elevM;
    const hdgOf = (vx: number, vz: number) => ((Math.atan2(vx, -vz) * 180) / Math.PI + 360) % 360;
    switch (t.kind) {
      case "adsb": {
        const f = this.live?.getFlight(t.id);
        if (f) return {
          kind: t.kind, id: t.id, name: f.cs, real: !f.ruptured,
          typeLabel: f.desc || f.type, lat: f.lat, lon: f.lon,
          altFt: Math.round(f.altFt), speedKt: Math.round(f.gsKt),
          headingDeg: Math.round(f.trackDeg),
          extra: [
            ["HEX", f.hex.toUpperCase()],
            ...(f.reg ? [["MATRÍCULA", f.reg] as [string, string]] : []),
            ...(f.squawk ? [["SQUAWK", f.squawk] as [string, string]] : []),
            ["VERTICAL", `${f.vsFpm > 0 ? "+" : ""}${f.vsFpm} ft/min`],
            ["SITUAÇÃO", f.onGround ? "no solo" : "em voo"],
            ...(f.ruptured ? [["FONTE", "cópia simulada (ruptura ADS-B)"] as [string, string]] : []),
          ],
        };
        const far = this.live?.farContacts().find((c) => c.hex === t.id);
        if (!far) return null;
        return {
          kind: t.kind, id: t.id, name: far.cs, real: true,
          typeLabel: far.type, lat: far.lat, lon: far.lon,
          altFt: Math.round(far.altFt), speedKt: Math.round(far.gsKt),
          headingDeg: Math.round(far.trackDeg),
          extra: [["HEX", far.hex.toUpperCase()], ["SINAL", `há ${Math.round(far.ageSec)} s (contato distante)`],
            ["SITUAÇÃO", far.onGround ? "no solo" : "em voo"]],
        };
      }
      case "ship": {
        const sh = this.shipSys?.followInfo(t.id);
        if (!sh) return null;
        return {
          kind: t.kind, id: t.id, name: sh.name, real: sh.real,
          typeLabel: sh.kindLabel, lat: sh.lat, lon: sh.lon,
          altFt: null, speedKt: Math.round(sh.sogKt * 10) / 10,
          headingDeg: Math.round(sh.headingDeg),
          extra: [
            ...(sh.mmsi ? [["MMSI", String(sh.mmsi)] as [string, string]] : []),
            ["DIMENSÕES", `${Math.round(sh.lengthM)} m × ${Math.round(sh.beamM)} m`],
            ["NAVEGAÇÃO", sh.navLabel],
            ["FONTE", sh.real ? "AIS real" : "tráfego sintético de porto"],
          ],
        };
      }
      case "npc": {
        const pl = this.traffic.planes.find((x) => x.id === t.id && x.state === "ok" && this.npcActive(x));
        if (!pl) return null;
        const [lat, lon] = this.frame.toLatLon(pl.pos.x, pl.pos.z);
        return {
          kind: t.kind, id: t.id, name: pl.callsign, real: false,
          typeLabel: pl.spec.name, lat, lon,
          altFt: Math.round((pl.pos.y + elev) * FT),
          speedKt: Math.round(pl.vel.length() * KTS),
          headingDeg: Math.round(hdgOf(pl.vel.x, pl.vel.z)),
          extra: [["FONTE", "tráfego IA do cenário"]],
        };
      }
      case "player": {
        const r = this.remotes.get(t.id);
        if (!r || !r.alive) return null;
        const pos = r.model.group.position;
        const [lat, lon] = this.frame.toLatLon(pos.x, pos.z);
        return {
          kind: t.kind, id: t.id, name: r.st.callsign, real: false,
          typeLabel: r.spec.name, lat, lon,
          altFt: Math.round((pos.y + elev) * FT),
          speedKt: Math.round(r.st.speed * KTS),
          headingDeg: Math.round(hdgOf(r.st.vx, r.st.vz)),
          extra: [["FONTE", "jogador multiplayer"]],
        };
      }
      case "airport": {
        const a = this.streamedAirports.find((x) => (x.icao || x.ident) === t.id);
        if (a) return {
          kind: t.kind, id: t.id, name: `${a.icao || a.ident} — ${a.name}`, real: null,
          typeLabel: a.type.replace("_airport", "").replace("small", "pequeno").replace("medium", "médio").replace("large", "grande") + " (OurAirports)",
          lat: a.lat, lon: a.lon, altFt: Math.round(a.elevFt),
          speedKt: null, headingDeg: null,
          extra: [
            ...(a.city ? [["CIDADE", a.city] as [string, string]] : []),
            ...(a.iata ? [["IATA", a.iata] as [string, string]] : []),
            ["PISTAS", a.runways.map((r) => `${r.le}/${r.he} ${Math.round(r.lengthM)} m`).join(" · ") || "—"],
          ],
        };
        if (t.id === this.opts.airport.icao) {
          const ap = this.opts.airport;
          return {
            kind: t.kind, id: t.id, name: `${ap.icao} — ${ap.name}`, real: null,
            typeLabel: "aeroporto base", lat: ap.lat, lon: ap.lon,
            altFt: Math.round(ap.elevM * FT), speedKt: null, headingDeg: null,
            extra: [["PISTA EM USO", this.layout.activeIdent]],
          };
        }
        return null;
      }
    }
  }

  /** 0 = sem brilho do sol, 1 = máximo (slider de vídeo do hangar) */
  setGlare(v: number) {
    this.glare = Math.min(1, Math.max(0, v));
    if (this.ready) this.world.setGlare(0.15 + 1.7 * this.glare);
  }

  /** Altura do plano do oceano acima de seaY, em metros (slider nas Opções). */
  setOceanOffset(m: number) {
    this.oceanOffset = Math.min(100, Math.max(-100, m));
    if (this.ready) this.world.setOceanOffset(this.oceanOffset);
  }

  /** Oceano A/B nas Opções: realista (padrão) / fosco / espelho /
   *  satelite (sem plano). Trocável em voo p/ comparar na mesma cena. */
  setOceanMode(mode: OceanMode) {
    this.oceanMode = sanitizeOceanMode(mode);
    if (this.ready) this.world.setOceanMode(this.oceanMode);
  }

  /** brilho das luzes das aeronaves (Opções): 1 = forte atual; vale p/ jogador
      (procedural/GLB/custom), NPCs, tráfego ao vivo e remotos, atuais e futuros */
  lightBrightness = 1;
  setLightBrightness(v: number) {
    this.lightBrightness = applyLightBrightness(this.scene, v);
  }

  setDepthOptions(o: { waterPolygonOffset: boolean; dynamicNearFar: boolean }) {
    this.waterPolygonOffset = o.waterPolygonOffset;
    this.dynamicNearFar = o.dynamicNearFar;
    if (!this.dynamicNearFar) { this.camera.near = 0.8; this.camera.far = 46000; this.camera.updateProjectionMatrix(); }
    if (this.ready) this.world.setWaterPolygonOffset(this.waterPolygonOffset);
  }

  /** Liga/desliga a física pelo formato no mesmo voo (comparação A/B). */
  setShapePhysics(on: boolean) {
    this.shapePhysics = on;
    this.flightParams = on && this.shapeParams ? this.shapeParams : (this.baseParams ?? deriveParams(this.spec));
  }

  /** Liga/desliga trem por perna + apoio em qualquer atitude (Opções).
   *  Ao ligar, sincroniza as pernas com a posição clássica atual; ao
   *  desligar, gearPos vira a média das pernas. Saúde/colapso preservados. */
  setGearLegsOn(on: boolean) {
    if (on === this.gearLegsOn) return;
    this.gearLegsOn = on;
    if (on) {
      for (const id of GEAR_LEG_IDS) {
        const l = this.gearLegs[id];
        if (!l.collapsed) {
          l.pos = this.spec.fixedGear ? 1 : this.gearPos;
          l.locked = l.pos > 0.98 && this.gear;
        }
      }
    } else {
      this.gearPos = this.spec.fixedGear ? 1 : gearPosAverage(this.gearLegs);
    }
    this.gearWarned.clear();
  }

  /** Liga/desliga os efeitos calculados no mesmo voo (comparação A/B). */
  setCalculatedEffects(on: boolean) {
    this.calculatedEffectsOn = on;
  }

  /** Liga/desliga a atmosfera física no mesmo voo (comparação A/B de FPS).
   *  Desligado: céu/fog clássicos exatos e luzes sem extinção. */
  setPhysicalAtmosphere(on: boolean) {
    this.physicalAtmosphereOn = on;
    if (this.ready && this.world) this.world.setPhysicalAtmosphere(on);
    if (!on) applyLightBrightness(this.scene, this.lightBrightness); // restaura luzes
    this.envDirty = true;
  }

  /** Liga/desliga a colisão pela geometria no mesmo voo (A/B de FPS).
   *  Desligada: esfera clássica exata (aeronave×aeronave e projéteis). */
  setGeometryCollision(on: boolean) {
    this.geometryCollisionOn = on;
    if (this.registry) this.registry.geometryCollisionOn = on;
    this.collisionDamageAt.clear();
  }

  /** Liga/desliga os prédios destrutíveis do OSM no mesmo voo (A/B de
   *  FPS). Desligado: sem fetch, sem malha, sem Damageables — mundo
   *  atual exato. Em modo procedural não há pegada real (cidade própria). */
  setOsmBuildings(on: boolean) {
    this.osmBuildingsOn = on;
    if (!on) this.airportDetailReady = false; // reserva procedural volta
    this.cityBuildings?.setEnabled(on);
  }

  /** Liga/desliga o céu vivo no mesmo voo (A/B de FPS). Desligado:
   *  céu clássico exato ancorado no aeroporto, Lua cheia fictícia. */
  setLivingSky(on: boolean) {
    this.livingSkyOn = on;
    if (this.ready && this.world) this.world.setLivingSky(on);
    this.envDirty = true;
  }

  /** Liga/desliga os satélites reais no mesmo voo (A/B de FPS).
   *  Desligado: sem busca de TLE e sem pontos no céu. */
  setRealSatellites(on: boolean) {
    this.realSatellitesOn = on;
    if (this.ready && this.world) this.world.setRealSatellites(on);
  }

  /** Meteoros (efemérides) no mesmo voo; intensidade multiplica a
   *  taxa real das chuvas/esporádicos (1 = efeméride). */
  setMeteors(on: boolean, intensity: number) {
    this.meteorsOn = on;
    this.meteorIntensity = Math.max(0, Math.min(4, intensity));
    if (this.ready && this.world) this.world.setMeteors(on, this.meteorIntensity);
  }

  /** Intensidade do arco-íris (0–2; 1 = cálculo da dispersão). */
  setRainbowGain(gain: number) {
    this.rainbowGain = Math.max(0, Math.min(2, gain));
    if (this.ready && this.world) this.world.setRainbowGain(this.rainbowGain);
  }

  /** Liga/desliga a curvatura do horizonte no mesmo voo (A/B de FPS).
   *  Desligada: plano clássico exato e far de volta aos 46 km. */
  setHorizonCurvature(on: boolean) {
    this.horizonCurvatureOn = on;
    if (this.ready && this.world) this.world.setHorizonCurvature(on);
  }

  /** Liga/desliga a ótica da precipitação no mesmo voo (A/B de FPS). */
  setPrecipOptics(on: boolean) {
    this.precipOpticsOn = on;
    if (this.ready && this.world) this.world.setPrecipOptics(on);
  }

  /** Liga/desliga o radar WX orgânico (etapa 9). Desligado: o
   *  RadarView volta às bolotinhas clássicas (A/B na mesma cena). */
  setWxRadarOrganic(on: boolean) {
    this.wxRadarOrganicOn = on;
  }

  /** Liga/desliga sombra de nuvem + chuva localizada (etapa 9).
   *  Desligado: sem sombra/cortina e precipitação regional clássica
   *  em todo lugar (A/B de FPS na mesma cena). */
  setCloudShadowRain(on: boolean) {
    this.cloudShadowRainOn = on;
    if (this.ready && this.world) this.world.setCloudShadowRain(on);
    this.precipK = -1; // reaplica partículas já no modo novo
  }

  /** Liga/desliga a esteira de turbulência (etapa 10). Desligada:
   *  sem segmentos, sem cordas e sem tranco (A/B na mesma cena). */
  setWakeTurbulence(on: boolean) {
    this.wakeTurbulenceOn = on;
    this.wakeSys?.setWakeEnabled(on);
    if (!on) {
      this.wakeInduced = {
        wingL: { x: 0, y: 0, z: 0 }, wingR: { x: 0, y: 0, z: 0 },
        tail: { x: 0, y: 0, z: 0 }, fin: { x: 0, y: 0, z: 0 },
      };
      this.wakeInducedMs = 0;
      this.wakeBuffet = 0;
      this.npcWakeOff.clear();
    }
  }

  /** Liga/desliga a esteira de condensação (etapa 10). Desligada:
   *  sem emissão nem fitas (A/B na mesma cena/altitude). */
  setContrail(on: boolean) {
    this.contrailOn = on;
    this.wakeSys?.setContrailEnabled(on);
  }

  /** Idioma do ATC (Opções): pt/en/es/mixed. Vale p/ as próximas
   *  falas do tráfego/torre do motor; quem já falou não muda. */
  setAtcLanguageMode(mode: AtcLanguageMode) {
    this.atcLanguageMode = normalizeAtcLanguageMode(mode);
  }

  /** Liga/desliga navios (AIS real + sintético de porto). Desligado:
   *  sem busca nem modelos, p/ comparar FPS na mesma cena. */
  setAutoRespawn(on: boolean) { this.autoRespawn = on; }
  /** Head tracking local: recebe só pose anônima já calibrada/limitada.
   *  Não guarda imagem nem identidade; inativo volta ao centro suave. */
  setHeadTrackingPose(target: HeadTrackingTarget) {
    this.trackedHead = target.active
      ? {
          active: true,
          yaw: clamp(target.yaw, -HEAD_YAW_MAX, HEAD_YAW_MAX),
          pitch: clamp(target.pitch, -HEAD_PITCH_DOWN_MAX, HEAD_PITCH_UP_MAX),
          lean: clamp(target.lean, 0, 1),
          x: clamp(target.x, -1, 1),
          y: clamp(target.y, -1, 1),
        }
      : { ...HEAD_TRACKING_CENTER };
  }
  setShips(on: boolean) {
    this.shipsOn = on;
    this.shipSys?.setEnabled(on);
  }

  /** Liga/desliga o som das outras aeronaves (Frente 5). */
  setOtherAircraftSound(on: boolean) {
    this.otherAircraftSoundOn = on;
    if (!on) this.audio?.silenceEmitters();
  }

  /** Liga/desliga a física do NPC do circuito (Frente 6, A/B). */
  setNpcPhysics(on: boolean) {
    this.npcPhysicsOn = on;
    this.traffic?.setPhysics(on);
  }

  /** Liga/desliga os NPCs do circuito (Opções; padrão ligado).
      Desligado: somem modelo/etiqueta/física/som/radar/mapa/colisão/
      armas/rádio/esteira do circuito e param de custar performance;
      ADS-B real, multiplayer, navios e NPC criado via MCP intactos.
      Guerra declarada não quebra: lock some, míssil em voo perde o alvo
      (alive falso), seguir um NPC do circuito é encerrado; religar
      retoma cada um de onde parou, com o dano que tinha. */
  setNpcs(on: boolean) {
    this.npcsOn = on;
    this.traffic?.setEnabled(on);
    if (!on && this.traffic) {
      if (this.followTarget?.kind === "npc") {
        const pl = this.traffic.planes.find((x) => x.id === this.followTarget!.id);
        if (pl && !pl.mcpCreated) this.clearFollowObject();
      }
      if (this.lockTarget && this.traffic.planes.some((p) => !p.mcpCreated && p.dmg === this.lockTarget)) {
        this.lockTarget = null;
      }
      for (const p of this.traffic.planes) {
        if (p.mcpCreated) continue;
        this.emitterPrev.delete(p.id);
        this.boomTrack.delete(p.id);
        this.npcWakeOff.delete(p.id);
      }
    }
  }

  /** Liga/desliga som de impacto/crack (Frente 5/7). */
  setImpactSound(on: boolean) {
    this.impactSoundOn = on;
  }

  /** Liga/desliga o dano localizado completo (Frente 7, A/B). */
  setLocalizedDamage(on: boolean) {
    this.localizedDamageOn = on;
    if (this.traffic) this.traffic.localizedDamageOn = on;
    if (this.live) this.live.localizedDamageOn = on;
  }

  /** Liga/desliga novas rupturas ADS-B (Frente 8, A/B). Quem já
      rompeu continua até pousar — nada teleporta de volta ao feed. */
  setAdsbRupture(on: boolean) {
    this.adsbRuptureOn = on;
    this.live?.setRuptureOn(on);
  }

  /** Permanência (min) do voo depois de parar de acompanhar. */
  setAdsbKeepMinutes(min: number) {
    this.adsbKeepMinutes = Math.max(0, Math.min(60, Number.isFinite(min) ? min : 3));
    this.live?.setKeepAfterFollowMs(this.adsbKeepMinutes * 60000);
  }

  /** Raio (km) da lista "tráfego real próximo"; mapa segue 500 km. */
  setAdsbListRadiusKm(km: number) {
    const v = Math.max(10, Math.min(500, Number.isFinite(km) ? km : 56));
    this.live?.setListRadiusKm(v);
  }

  /** Marca voo p/ permanecer (janela de tráfego): nunca expira. */
  setAdsbPinned(hex: string, on: boolean) {
    if (on) this.adsbPinned.add(hex); else this.adsbPinned.delete(hex);
    this.live?.setPinned(hex, on);
  }

  /** Liga/desliga os danos ambientais (Frente 9, A/B). Desligado, o
      gelo acumulado derrete e nenhum dano novo entra. */
  setLongFlight(on: boolean) {
    this.longFlightOn = on;
  }

  setEnvDamage(on: boolean) {
    this.envDamageOn = on;
    if (this.traffic) this.traffic.envDamageOn = on;
    if (this.live) this.live.envDamageOn = on;
  }

  /** Anti-gelo (F6): bordos aquecidos — corta a formação e derrete. */
  toggleAntiIce() {
    this.antiIceOn = !this.antiIceOn;
    this.opts.onRadio("SISTEMA", this.antiIceOn
      ? "♨ Anti-gelo LIGADO (F6 desliga) — bordos de ataque aquecidos: formação cortada e gelo acumulado derretendo."
      : "Anti-gelo DESLIGADO (F6 liga) — em nuvem úmida perto do nível de congelamento o gelo volta a acumular.",
      "system");
  }

  /** Checkbox ao acompanhar voo rompido: simulado avariado × fantasma. */
  setFollowMode(mode: FollowMode) {
    this.followMode = mode;
    this.live?.setFollowMode(mode);
    if (this.followHex) {
      const f = this.live?.getFlight(this.followHex);
      if (f?.ruptured) {
        this.opts.onRadio("SISTEMA",
          mode === "ghost"
            ? `👻 Acompanhando o FANTASMA de ${f.cs}: onde o avião real está agora (translúcido). A cópia avariada segue divergindo${f.divergenceKm !== undefined ? `, já a ${f.divergenceKm.toFixed(1)} km` : ""}.`
            : `⚠ Acompanhando a cópia SIMULADA avariada de ${f.cs} (${f.damageSummary ?? ""}) rumo a ${f.destIcao ?? ""} pista ${f.destIdent ?? ""}. O fantasma real segue translúcido.`,
          "system");
      }
    }
  }

  /** Híbrido × procedural puro (Frente 5). */
  setHybridSound(on: boolean) {
    this.hybridSoundOn = on;
    this.audio?.setHybrid(on);
  }

  /**
   * Esteira + contrail de TODAS as aeronaves (etapa 10): jogador, NPC
   * do circuito, multiplayer e ADS-B emitem segmentos pela própria
   * sustentação/velocidade/configuração; os segmentos descem, derivam
   * e decaem no WakeSystem. LOD: esteira só de quem está perto do
   * jogador (é onde o tranco importa), contrail até longe (é o risco
   * no céu que se vê de longe), emissão espaçada pela velocidade.
   */
  private updateWakeContrail(dt: number) {
    if (!this.wakeSys || (!this.wakeTurbulenceOn && !this.contrailOn)) return;
    const elev = this.opts.airport.elevM;
    const wx = this.wx;

    // ---- jogador: sustentação e flap reais do modelo de voo
    {
      const agl = this.pos.y - groundHeight(this.pos.x, this.pos.z);
      const tas = this.vel.clone().sub(this.windVec).length();
      this.emitWakeFor({
        src: "player", pos: this.pos, quat: this.quat, speedMs: tas,
        spanM: this.spec.span, lengthM: this.spec.length,
        liftN: this.liftNNow, flaps01: this.flaps,
        airborne: !this.crashed && !this.onGroundNow && agl > this.spec.gearHeight + 0.8,
      });
      this.emitContrailFor({
        src: "player", pos: this.pos, speedMs: tas, spanM: this.spec.span,
        massKg: this.currentMassKg, spec: this.spec, scale: 1,
        engineOn: this.engineOn && this.rpm > 0.3,
        afterburnerActive: this.spec.afterburner && this.eng > 0.9,
      });
      // estado do critério no nível do jogador p/ Opções (2 Hz)
      this.contrailStateT -= dt;
      if (this.contrailStateT <= 0) {
        this.contrailStateT = 0.5;
        const upper = estimateUpperAir({
          altMslM: this.pos.y + elev, surfaceTempC: wx.tempC,
          surfaceRh01: wx.humidity / 100, cloud01: wx.cloud,
          cloudHigh01: wx.cloudHigh,
          cirrus01: wx.cloudKind === "cirrus" ? 1 : wx.cloudKind === "mixed" ? 0.6 : undefined,
          qnhHpa: wx.pressureHpa,
        });
        const cls = exhaustClassFor({
          propeller: this.spec.propeller, afterburner: this.spec.afterburner,
          spanM: this.spec.span, thrustN: this.spec.thrust,
        });
        const sa = schmidtAppleman({
          tempC: upper.tempC, pressureHpa: upper.pressureHpa,
          rhWater01: upper.rhWater01,
          efficiency: engineEfficiency(cls, this.spec.afterburner && this.eng > 0.9),
        });
        this.contrailPlayer = {
          forms: sa.forms && tas > 95, marginC: sa.marginC,
          rhIce01: upper.rhIce01, persistent: upper.rhIce01 >= 1,
        };
      }
    }

    // ---- NPC do circuito: sustentação = peso/cos(banco), flap pela fase
    if (this.traffic) {
      for (const p of this.traffic.planes) {
        if (p.state !== "ok" || !this.npcActive(p)) continue;
        const phase = p.wps[p.wpIndex].phase;
        const flaps01 = this.npcPhysicsOn ? p.flapsPos
          : phase === "final" || phase === "flare" ? 1
          : phase === "base" || phase === "downwind" ? 0.5 : 0;
        const agl = p.pos.y - groundHeight(p.pos.x, p.pos.z);
        this.emitWakeFor({
          src: p.id, pos: p.pos, quat: p.quat, speedMs: p.vel.length(),
          spanM: p.spec.span, lengthM: p.spec.length,
          liftN: this.npcPhysicsOn && p.liftN > 0 ? p.liftN
            : (p.spec.mass * 9.81) / Math.max(0.55, Math.cos(p.bank)),
          flaps01, airborne: agl > p.spec.gearHeight + 2,
        });
        this.emitContrailFor({
          src: p.id, pos: p.pos, speedMs: p.vel.length(), spanM: p.spec.span,
          massKg: p.spec.mass, spec: p.spec, scale: 1,
          engineOn: true, afterburnerActive: false,
        });
      }
    }

    // ---- multiplayer: pose/velocidade do estado remoto
    for (const r of this.remotes.values()) {
      if (!r.alive) continue;
      const pos = r.model.group.position;
      const quat = r.model.group.quaternion;
      const upY = new THREE.Vector3(0, 1, 0).applyQuaternion(quat).y;
      this.emitWakeFor({
        src: `mp-${r.st.id}`, pos, quat, speedMs: r.st.speed,
        spanM: r.spec.span, lengthM: r.spec.length,
        liftN: (r.spec.mass * 9.81) / clamp(upY, 0.45, 1),
        flaps01: r.st.gear && r.st.speed < 115 ? 0.7 : 0,
        airborne: pos.y - groundHeight(pos.x, pos.z) > 3,
      });
      this.emitContrailFor({
        src: `mp-${r.st.id}`, pos, speedMs: r.st.speed, spanM: r.spec.span,
        massKg: r.spec.mass, spec: r.spec, scale: 1,
        engineOn: true, afterburnerActive: r.spec.afterburner && r.st.speed > 320,
      });
    }

    // ---- ADS-B: massa/envergadura da identidade resolvida (spec × escala)
    if (this.live) {
      for (const c of this.live.contacts()) {
        if (c.onGround) continue;
        const spec = byId(c.specId);
        const massKg = spec.mass * Math.pow(c.specScale, 3);
        const distPlayer = c.pos.distanceTo(this.pos);
        if (distPlayer < 7500) {
          this.emitWakeFor({
            src: `adsb-${c.hex}`, pos: c.pos, quat: c.quat,
            speedMs: c.vel.length(), spanM: c.span,
            lengthM: spec.length * c.specScale,
            liftN: massKg * 9.81,
            flaps01: c.altFt < 6000 && c.gsKt < 190 ? 0.8 : 0,
            airborne: c.pos.y - groundHeight(c.pos.x, c.pos.z) > 6,
          });
        }
        if (c.pos.distanceTo(this.camera.position) < 80000) {
          this.emitContrailFor({
            src: `adsb-${c.hex}`, pos: c.pos, speedMs: c.vel.length(),
            spanM: c.span, massKg, spec, scale: c.specScale,
            engineOn: true, afterburnerActive: false,
          });
        }
      }
    }

    // ---- evolui segmentos (descida/deriva/decaimento/cordas/fitas)
    this.wakeSys.update(
      dt,
      (agl) => {
        const w = this.windVectorAt(agl, performance.now(), new THREE.Vector3());
        return { x: w.x, z: w.z };
      },
      this.camera.position,
      (x, z) => groundHeight(x, z),
    );

    // ---- NPC sente a esteira alheia: banco extra + afundamento
    // (só no modo cinemático clássico; com a Frente 6 ligada a esteira
    // entra no flightModel do NPC como velocidade induzida por ponto)
    if (this.wakeTurbulenceOn && this.traffic && !this.npcPhysicsOn) {
      for (const p of this.traffic.planes) {
        if (p.state !== "ok" || !this.npcActive(p)) continue;
        const agl = p.pos.y - groundHeight(p.pos.x, p.pos.z);
        if (agl < p.spec.gearHeight + 2 || p.vel.length() < 18) continue;
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(p.quat);
        const off = p.spec.span * 0.3;
        const vL = this.wakeSys.sampleInduced(p.pos.clone().addScaledVector(right, -off), p.id);
        const vR = this.wakeSys.sampleInduced(p.pos.clone().addScaledVector(right, off), p.id);
        // upwash maior na asa direita levanta ela → banco p/ esquerda
        const target = clamp(-((vR.y - vL.y) / Math.max(20, p.vel.length())) * 2.4, -0.65, 0.65);
        const cur = this.npcWakeOff.get(p.id) ?? 0;
        const next = cur + (target - cur) * (1 - Math.exp(-dt / 0.35));
        this.npcWakeOff.set(p.id, next);
        if (Math.abs(next) > 0.002) {
          p.model.group.quaternion.multiply(
            new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -next),
          );
        }
        const meanUp = (vL.y + vR.y) / 2;
        p.vel.y += clamp(meanUp * 0.4, -3.2, 3.2) * dt;
      }
    }
  }

  /** Emite trecho de esteira de uma aeronave (conta só na emissão). */
  private emitWakeFor(o: {
    src: string; pos: THREE.Vector3; quat: THREE.Quaternion;
    speedMs: number; spanM: number; lengthM: number;
    liftN: number; flaps01: number; airborne: boolean;
  }) {
    if (!this.wakeTurbulenceOn) return;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(o.quat);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(o.quat);
    // nasce no bordo de fuga, não no CG
    const emitPos = o.pos.clone().addScaledVector(fwd, -o.lengthM * 0.25);
    const spacing = clamp(o.speedMs * 0.42, 10, 55);
    this.wakeSys.emitWake(o.src, emitPos, right, fwd, spacing, () => {
      if (!o.airborne || o.speedMs < 16 || o.liftN < 2000) return null;
      const elev = this.opts.airport.elevM;
      const atm = airDensity(o.pos.y + elev, elev, this.wx);
      const circ = circulation({
        liftN: o.liftN, rhoKgM3: atm.rho, speedMs: o.speedMs,
        spanM: o.spanM, flaps01: o.flaps01,
      });
      const groundY = groundHeight(o.pos.x, o.pos.z);
      // corda só se o núcleo condensar no ar real do nível (orvalho)
      const ambient = ambientAtAltitude({
        surfaceTempC: this.wx.tempC, surfaceRh01: this.wx.humidity / 100,
        heightAboveSurfaceM: Math.max(0, o.pos.y - groundY),
        ambientTempC: atm.tK - 273.15,
        ambientPressureHpa: (atm.rho * 287.05 * atm.tK) / 100,
      });
      const vis = wakeVisibility({
        gamma: circ.gamma, coreRadiusM: circ.coreRadius0, spreadC: ambient.spreadC,
      });
      const turb01 = clamp(this.wx.gustMs / 25 + (this.wx.turbulence ?? 0), 0, 1);
      return {
        gamma: circ.gamma, b0: circ.b0, coreRadius0: circ.coreRadius0,
        tauS: vortexDecayTauS(circ.gamma, turb01),
        vis01: vis.visibility01, sinkMs: circ.sinkMs, groundY,
      };
    });
  }

  /** Emite trecho de contrail se Schmidt–Appleman permitir (conta só na emissão). */
  private emitContrailFor(o: {
    src: string; pos: THREE.Vector3; speedMs: number; spanM: number;
    massKg: number; spec: AircraftSpec; scale: number;
    engineOn: boolean; afterburnerActive: boolean;
  }) {
    if (!this.contrailOn) return;
    // nascimento CONTÍNUO perto da câmera (fita de vapor, sem segmentos
    // visíveis): emissão fina; longe, espaça (o WakeSystem desbasta os
    // trechos velhos/longe, onde a transição é imperceptível)
    const distCam = o.pos.distanceTo(this.camera.position);
    const spacingS = distCam < 6000 ? 0.3 : distCam < 20000 ? 0.7 : 1.4;
    const spacing = clamp(o.speedMs * spacingS, 26, 380);
    this.wakeSys.emitContrail(o.src, o.pos, spacing, () => {
      if (!o.engineOn || o.speedMs < 95) return null;
      // contrail é fenômeno de altitude: no solo/táxi/rollout e em
      // baixa altitude não forma, mesmo que o perfil estimado de
      // temperatura engane o Schmidt–Appleman (AZU4007 soltando
      // contrail no chão, 02/01/2027). A fumaça do motor não muda.
      if (o.pos.y - groundHeight(o.pos.x, o.pos.z) < 1200) return null;
      const elev = this.opts.airport.elevM;
      const upper = estimateUpperAir({
        altMslM: o.pos.y + elev, surfaceTempC: this.wx.tempC,
        surfaceRh01: this.wx.humidity / 100, cloud01: this.wx.cloud,
        cloudHigh01: this.wx.cloudHigh,
        cirrus01: this.wx.cloudKind === "cirrus" ? 1 : this.wx.cloudKind === "mixed" ? 0.6 : undefined,
        qnhHpa: this.wx.pressureHpa,
      });
      const cls = exhaustClassFor({
        propeller: o.spec.propeller, afterburner: o.spec.afterburner,
        spanM: o.spanM, thrustN: o.spec.thrust,
      });
      const sa = schmidtAppleman({
        tempC: upper.tempC, pressureHpa: upper.pressureHpa,
        rhWater01: upper.rhWater01,
        efficiency: engineEfficiency(cls, o.afterburnerActive),
      });
      if (!sa.forms) return null;
      const pers = contrailPersistence(upper.rhIce01);
      const atm = airDensity(o.pos.y + elev, elev, this.wx);
      const circ = circulation({
        liftN: o.massKg * 9.81, rhoKgM3: atm.rho,
        speedMs: o.speedMs, spanM: o.spanM, flaps01: 0,
      });
      return {
        lifeS: pers.lifeS,
        width0M: o.spanM * 0.62,
        growthMs: pers.widthGrowthMs,
        strength01: clamp(0.35 + sa.marginC / 9, 0.25, 1) * (cls === "piston" ? 0.4 : 1),
        sinkMs: circ.sinkMs,
      };
    });
  }

  /** Dano a prédio do OSM causado por outro jogador (evento do sync):
   *  aplica no prédio local de mesmo id (ou guarda p/ quando spawnar).
   *  `replay` = histórico recebido ao entrar (sem explosão retroativa). */
  applyBuildingEvent(targetId: string, dmg: number, weapon: string, replay = false) {
    const id = Number(targetId.replace(/^osm-/, ""));
    if (!Number.isFinite(id)) return;
    this.cityBuildings?.applyRemoteDamage(id, dmg, weapon, replay);
  }

  /**
   * Curvatura (etapa 8) nas aeronaves: NPC/multiplayer/ADS-B longe
   * descem junto com o terreno (a 20 km são ~31 m; a 40 km, ~125 m) em
   * vez de flutuar sobre o horizonte. A queda é por distância da
   * câmera, então material compartilhado com a própria aeronave não
   * muda nada perto. Varredura a 4 Hz com cache por grupo; material
   * novo (aeronave que acabou de spawnar) entra na próxima passada.
   */
  private applyCurvatureToAircraft() {
    if (!this.world) return;
    const sweep = (group: THREE.Object3D) => {
      if (this.curvatureSwept.get(group) === group.children.length) return;
      this.curvatureSwept.set(group, group.children.length);
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh && !(o as THREE.Points).isPoints && !(o as THREE.Line).isLine) return;
        const list = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of list as THREE.Material[]) if (mat) applyCurvature(mat);
      });
    };
    for (const pl of this.traffic.planes) if (this.npcActive(pl)) sweep(pl.model.group);
    for (const r of this.remotes.values()) sweep(r.model.group);
    if (this.live) for (const e of this.live.aircraftGroups()) sweep(e.group);
  }

  /** Extinção atmosférica por aeronave (ADS-B/multiplayer/NPC): as luzes
   *  pontuais (halos fog:false) são multiplicadas pela transmitância do
   *  caminho observador->aeronave; o corpo já mistura com o airlight pelo
   *  fog físico. Rótulos esmaecem junto. ~4 Hz, dezenas de objetos. */
  private applyAtmosphericExtinction() {
    if (!this.physicalAtmosphereOn || !this.world) return;
    const st = this.world.atmosphereState();
    if (!st.on) return;
    const elevM = this.opts.airport.elevM;
    const cam = this.camera.position;
    const visit = (group: THREE.Object3D, pos: THREE.Vector3, label: THREE.Sprite | null) => {
      const dist = cam.distanceTo(pos);
      const ext = segmentExtinction(st.observerAltMslM, elevM + pos.y, dist, st.params);
      if (label) this.labelExtinction.set(label, ext.luminance);
      let cached = this.lightMatsCache.get(group);
      if (!cached || cached.children !== group.children.length) {
        const mats: THREE.Material[] = [];
        group.traverse((o) => {
          const m = o as THREE.Mesh;
          const list = m.isMesh || (o as THREE.Sprite).isSprite
            ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
          for (const mat of list as THREE.Material[]) {
            if (mat?.userData?.lightBase && !mats.includes(mat)) mats.push(mat);
          }
        });
        cached = { mats, children: group.children.length };
        this.lightMatsCache.set(group, cached);
      }
      for (const mat of cached.mats) {
        const base = mat.userData.lightBase as [number, number, number];
        const inten = typeof mat.userData.lightIntensity === "number" ? mat.userData.lightIntensity : 1;
        const k = this.lightBrightness * inten;
        (mat as THREE.MeshBasicMaterial).color.setRGB(
          base[0] * k * ext.transmittance[0],
          base[1] * k * ext.transmittance[1],
          base[2] * k * ext.transmittance[2]);
      }
    };
    for (const pl of this.traffic.planes) if (pl.state === "ok" && this.npcActive(pl)) visit(pl.model.group, pl.pos, pl.label);
    for (const r of this.remotes.values()) if (r.alive) visit(r.model.group, r.model.group.position, r.label);
    if (this.live) for (const e of this.live.aircraftGroups()) visit(e.group, e.pos, e.label);
  }

  /** Dano a uma perna do trem (combate/pouso duro/lateral/cratera):
   *  avisa quando a saúde cruza o limiar da trava e quando colapsa. */
  private hurtGearLeg(id: GearLegId, amount: number, cause: string) {
    if (!this.gearLegsOn || amount <= 0) return;
    const before = this.gearLegs[id].health;
    const collapsedNow = damageGearLeg(this.gearLegs, id, amount);
    const after = this.gearLegs[id].health;
    if (collapsedNow) {
      this.audio?.playBreak();
      this.opts.onRadio("SISTEMA", `⚠ ${GEAR_LEG_LABEL[id].toUpperCase()} COLAPSOU — ${cause}!`, "system");
    } else if (before >= 0.35 && after < 0.35) {
      this.opts.onRadio("SISTEMA", `⚠ ${GEAR_LEG_LABEL[id]} danificado (${cause}) — pode não travar ao baixar. Confira os três verdes.`, "system");
    }
  }

  /**
   * Extrai a geometria grosseira das malhas do modelo atual (procedural ou
   * GLB) e deriva os parâmetros físicos dela. Lojas/armamento, trem, luzes
   * e efeitos ficam fora; o resto da malha é o formato da aeronave.
   */
  private refreshShapeGeometry(source: "glb" | "procedural") {
    try {
      const skip = new Set<THREE.Object3D>();
      const addSkip = (o: THREE.Object3D | null | undefined) => { if (o) o.traverse((c) => skip.add(c)); };
      addSkip(this.model.gear);
      for (const arr of [this.model.stores.bomb, this.model.stores.missileIR, this.model.stores.missileRAD, this.model.ab, this.model.spoilers]) arr.forEach(addSkip);
      this.model.group.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(this.model.group.matrixWorld).invert();
      const m = new THREE.Matrix4(), v = new THREE.Vector3();
      const chunks: number[] = [];
      const skipName = /^__|gear|wheel|tire|tyre|strut|light|beacon|strobe|nav_|afterburner|nozzle|propeller|store|missile|bomb|label|halo|vapor/i;
      let triCount = 0;
      this.model.group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || skip.has(o) || skipName.test(o.name || "")) return;
        const pos = mesh.geometry?.getAttribute("position");
        if (!pos) return;
        const idx = mesh.geometry.getIndex();
        const total = idx ? idx.count / 3 : pos.count / 3;
        const stride = Math.max(1, Math.floor(total / 40000));
        m.multiplyMatrices(inv, mesh.matrixWorld);
        for (let t = 0; t < total; t += stride) {
          for (let k = 0; k < 3; k++) {
            const vi = idx ? idx.getX(t * 3 + k) : t * 3 + k;
            v.fromBufferAttribute(pos, vi).applyMatrix4(m);
            chunks.push(v.x, v.y, v.z);
          }
          triCount++;
          if (triCount > 160000) return;
        }
      });
      const geo = geometryFromTriangles(chunks, this.spec, this.model.exhausts, source);
      this.shapeGeometry = geo;
      this.shapeParams = geo ? deriveParams(this.spec, geo) : null;
      if (this.shapePhysics && this.shapeParams) this.flightParams = this.shapeParams;
      if (geo) {
        this.opts.onRadio("SISTEMA", `📐 Física pelo formato (${source === "glb" ? "GLB" : "procedural"}): CG a ${Math.round(geo.cgStation * 100)}% do comprimento, asa ${geo.wingArea.toFixed(1)} m², empenagem ${geo.tailArea.toFixed(1)} m² a ${geo.tailZ.toFixed(1)} m do CG, centro de sustentação ${geo.wingZ.toFixed(2)} m atrás do CG. Desligue em Opções p/ comparar com a ficha.`, "system");
      }
    } catch {
      this.shapeGeometry = null;
      this.shapeParams = null;
      if (!this.shapePhysics || !this.baseParams) return;
      this.flightParams = this.baseParams;
    }
  }

  /** Etiquetas 3D por categoria: desligado (padrão) / navios / aviões /
      ambos. Mapa e radar têm toggles próprios e não mudam. */
  setLabelMode(mode: LabelMode) {
    this.labelMode = normalizeLabelMode(mode);
    if (!this.ready) return;
    this.traffic.setLabels(this.planeLabelsOn);
    for (const r of this.remotes.values()) r.label.visible = this.planeLabelsOn && r.alive;
    if (this.playerLabel) this.playerLabel.visible = this.planeLabelsOn && this.cameraMode !== "cockpit";
    // ADS-B e navios leem o modo a cada update (live/shipSys): some já
  }

  /** Escala dinâmica de resolução: ligado (padrão) o controlador desce/
      sobe a resolução do canvas 3D pelo tempo de quadro, entre o piso
      de qualidade (50% do teto do preset) e o teto; desligado volta
      na hora à resolução fixa do preset. UI DOM nunca escala. */
  setDynamicResolution(on: boolean) {
    if (on === this.dynamicResolutionOn && this.dynRes.fraction === 1) return;
    this.dynamicResolutionOn = on;
    this.dynRes.reset();
    this.applyRenderScale();
  }

  private applyRenderScale() {
    const pr = dynResPixelRatio(this.renderCap, this.dynamicResolutionOn ? this.dynRes.fraction : 1);
    if (Math.abs(this.renderer.getPixelRatio() - pr) < 0.001) return;
    this.renderer.setPixelRatio(pr);
    this.composer?.setPixelRatio(pr);
    this.onResize(); // realoca canvas/composer no tamanho novo
    this.world?.setRenderScale(this.dynamicResolutionOn ? this.dynRes.fraction : 1);
  }

  // ------------------------------------------------------------ áudio
  private onAnyInteraction = () => {
    this.unlockAudio();
  };

  /** Cria (se preciso) e desbloqueia o audio de ambiente/aeronave. */
  unlockAudio() {
    this.initAudio();
    this.audio?.unlock();
  }

  private initAudio() {
    if (this.audio || this.disposed) return;
    try {
      this.audio = new FlightAudio(this.spec);
      this.audio.setEmitterMax(this.opts.quality === "high" ? 6 : this.opts.quality === "medium" ? 4 : 3);
      this.audio.setHybrid(this.hybridSoundOn);
      this.audio.setMuted(this.muted);
    } catch {
      /* sem áudio */
    }
  }

  private blip(freq: number, dur: number, vol = 0.12, type: OscillatorType = "square") {
    this.audio?.blip(freq, dur, vol, type);
  }

  private noiseBurst(dur: number, vol: number, freq: number, type: BiquadFilterType, delay = 0) {
    this.audio?.noiseBurst(dur, vol, freq, type, delay);
  }

  private boomSound(dist: number, size: number) {
    this.audio?.boom(dist, size);
  }

  squelch() {
    this.initAudio();
    this.audio?.squelch();
  }

  // ------------------------------------------------------------ util
  private forward() { return new THREE.Vector3(0, 0, -1).applyQuaternion(this.quat); }
  private up() { return new THREE.Vector3(0, 1, 0).applyQuaternion(this.quat); }
  private gearDown() { return this.spec.fixedGear || this.gearPos > 0.5; }

  /** vento de superfície real, com cisalhamento, rajadas e curva com a altura */
  private windAt(agl: number, now: number): THREE.Vector3 {
    return this.windVectorAt(agl, now, this.windVec);
  }

  /** Mesmo vento, escrito em `out` (NPC não muta o vetor do jogador). */
  private windVectorAt(agl: number, now: number, out: THREE.Vector3): THREE.Vector3 {
    const w = this.wx;
    const alt = clamp(agl / 1200, 0, 1);
    const sp = w.windMs * (1 + 0.7 * alt);
    const gustAmp = clamp((w.gustMs - w.windMs) / Math.max(w.windMs, 3), 0, 0.7);
    const g = 1 + gustAmp * (0.5 * Math.sin(now * 0.0011) + 0.3 * Math.sin(now * 0.0037 + 1.3) + 0.2 * Math.sin(now * 0.0091 + 2.1));
    const dir = ((w.windDir + 20 * alt) * Math.PI) / 180;
    return out.set(-Math.sin(dir) * sp * g, 0, Math.cos(dir) * sp * g);
  }

  // ------------------------------------------------------------ armas e contramedidas
  private fireOnce() {
    if (this.crashed || this.fireT > 0) return;
    const fwd = this.forward();
    const nose = this.pos.clone().addScaledVector(fwd, this.spec.length * 0.4);
    if (this.weapon === "bomb" && this.ammo.bomb > 0) {
      this.ammo.bomb--;
      this.fireT = 0.45;
      this.opts.onEvent?.("shot", { weapon: "bomb" });
      this.weapons.fireBomb(this.mountWorld("bomb", this.ammo.bomb) ?? this.pos.clone().addScaledVector(this.up(), -1.6), this.vel);
      this.blip(160, 0.15, 0.1, "sine");
    } else if (this.weapon === "missileIR" && this.ammo.missileIR > 0) {
      if (this.lockTarget) {
        this.ammo.missileIR--;
        this.fireT = 1.0;
      this.opts.onEvent?.("shot", { weapon: "missileIR" });
        this.weapons.fireIR(this.mountWorld("missileIR", this.ammo.missileIR) ?? nose.addScaledVector(this.up(), -1), fwd, this.vel, this.lockTarget);
        this.noiseBurst(1.2, 0.35, 900, "lowpass");
      } else {
        this.opts.onRadio("SISTEMA", "Sem trava IR. Aponte o nariz para um alvo quente (blindados, drones, aeronaves) até ouvir o tom.", "system");
      }
    } else if (this.weapon === "missileRAD" && this.ammo.missileRAD > 0) {
      this.ammo.missileRAD--;
      this.fireT = 1.0;
      this.opts.onEvent?.("shot", { weapon: "missileRAD" });
      this.weapons.fireRadio(this.mountWorld("missileRAD", this.ammo.missileRAD) ?? nose.addScaledVector(this.up(), -1), fwd, this.vel);
      this.noiseBurst(1.2, 0.35, 800, "lowpass");
    }
  }

  private dispenseCM(dt: number) {
    this.cmT -= dt;
    this.chaffT -= dt;
    const k = this.keys;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    if ((k.has("KeyZ") || this.virtualFlares) && this.cm.flare > 0 && this.cmT <= 0) {
      this.cmT = 0.3;
      const n = Math.min(2, this.cm.flare);
      this.cm.flare -= n;
      this.netFl += n;
      this.weapons.dispenseFlares(this.mountWorld("countermeasure", 0) ?? this.pos, this.vel, this.up(), right, n);
      this.noiseBurst(0.18, 0.2, 1800, "bandpass");
    }
    if ((k.has("KeyX") || this.virtualChaff) && this.cm.chaff > 0 && this.chaffT <= 0) {
      this.chaffT = 0.45;
      this.cm.chaff -= 1;
      this.netCh += 1;
      this.weapons.dispenseChaff(this.mountWorld("countermeasure", 1) ?? this.pos, this.vel, this.up());
      this.noiseBurst(0.12, 0.14, 2600, "highpass");
    }
  }

  private onDestroyed(d: Damageable, _w: WeaponType, byPlayer: boolean) {
    if (!byPlayer) return;
    this.opts.onEvent?.("kill", { target: d.name, team: d.team, points: d.points, weapon: _w });
    this.score += d.points;
    const now = performance.now();
    if (d.team === "hostile") {
      this.kills++;
      this.opts.onRadio("SISTEMA", `SPLASH! ${d.name} destruído (+${d.points} pts)`, "system");
    } else if (d.team === "friendly") {
      this.opts.onRadio("SISTEMA", `FOGO AMIGO! ${d.name} destruído (${d.points} pts)`, "system");
      if (now - this.lastFriendly > 15000) {
        this.lastFriendly = now;
        this.opts.onRadio(`TORRE ${this.opts.airport.atcName.toUpperCase()}`, `${this.opts.callsign}, CESSAR FOGO IMEDIATAMENTE! Você atingiu ${d.name}. Isto será reportado ao comando.`, "atc");
      }
    } else if (d.id.startsWith("osm-")) {
      // prédio da cidade: rádio com throttle (bomba derruba vários)
      if (now - this.lastOsmRadioAt > 4000) {
        this.lastOsmRadioAt = now;
        this.opts.onRadio("SISTEMA", `Dano colateral: ${d.name} desabou (${d.points} pts)`, "system");
      }
    } else {
      this.opts.onRadio("SISTEMA", `Dano colateral: ${d.name} (${d.points} pts)`, "system");
    }
  }

  private nearExplosion(c: THREE.Vector3, r: number, dmg: number) {
    if (this.crashed) return;
    const dist = this.pos.distanceTo(c) - this.spec.span * 0.3;
    if (dist < r) this.applyDamage(dmg * 0.6 * (1 - Math.max(0, dist) / r), null, "atingido por estilhaços de explosão");
  }

  /**
   * Dano ao jogador. No modo localizado (Frente 7) a peça atingida
   * manda: saúde contínua dela cai, eficiência interpola, furo fica
   * onde pegou, peça desprende no fim da saúde, fogo/vazamento/
   * sistemas emergem — e hp zerado por tiros vira queda despedaçando,
   * explosão só se a cadeia de fogo em tanque completou. Desligado =
   * estágios clássicos (55%/30% arrancam peça da lista fixa).
   */
  applyDamage(dmg: number, by: string | null, cause: string, part?: VolumePart, at?: THREE.Vector3) {
    if (this.crashed || !this.ready || dmg <= 0) return;
    const combat = by !== null || cause.includes("estilhaços") || cause.includes("colisão");
    const localized = this.localizedDamageOn && combat;
    this.hp -= dmg * (localized ? hpScaleForVolume(part) : 1);
    if (localized) {
      const ev = applyLocalizedHit(this.partDmg, {
        part, dmg, maxHp: this.hpMax, fuelFrac: this.fuel,
      });
      // furo onde pegou (ponto real quando há; senão, posição da peça)
      const local = at
        ? this.model.group.worldToLocal(at.clone())
        : this.partLocalPos(ev.main === "tank" || ev.main === "engine" || ev.main === "fuselage" || ev.main === "gear"
          ? "fuselage" : ev.main === "canopy" ? "cockpit" : ev.main);
      const nrm = local.clone(); nrm.z *= 0.3;
      attachHole(this.holes, this.model.group, local,
        nrm.lengthSq() > 0.01 ? nrm : new THREE.Vector3(0, 1, 0),
        Math.min(2.4, 0.5 + dmg / 24));
      for (const det of ev.detached) this.detachPart(det, cause);
      for (const crit of ev.becameCritical) {
        this.opts.onRadio("SISTEMA", `⚠ ${HEALTH_LABEL[crit].toUpperCase()} CRÍTICO (${Math.round(this.partDmg.health[crit] * 100)}%) — ${cause}`, "system");
      }
      for (const ig of ev.ignited) {
        this.opts.onRadio("SISTEMA", `🔥 FOGO NO ${HEALTH_LABEL[ig].toUpperCase()}! Pouse o quanto antes!`, "system");
      }
      if (!this.leakAnnounced && this.partDmg.health.tank < 0.82 && this.fuel > 0.02) {
        this.leakAnnounced = true;
        this.opts.onRadio("SISTEMA", "⚠ VAZAMENTO DE COMBUSTÍVEL — tanque furado, autonomia caindo!", "system");
      }
      const sys = systems(this.partDmg);
      if (!sys.radio && !this.partDmg.announced.has("radio")) {
        this.partDmg.announced.add("radio");
        this.opts.onRadio("SISTEMA", "⚠ RÁDIO PERDIDO — sem comunicação com a torre.", "system");
      }
      if (sys.hydraulics < 0.45 && !this.partDmg.announced.has("hyd")) {
        this.partDmg.announced.add("hyd");
        this.opts.onRadio("SISTEMA", "⚠ HIDRÁULICA BAIXA — comandos pesados, trem/flap lentos.", "system");
      }
      // trem fora: a perna atingida é a do LADO do impacto (sem sorteio)
      if (this.gearLegsOn && this.gearPos > 0.05) {
        const leg: GearLegId | null =
          part === "wingL" || part === "nacelleL" || part === "stabL" ? "left"
          : part === "wingR" || part === "nacelleR" || part === "stabR" ? "right"
          : part === "fuselage" || part === undefined ? (local.x < 0 ? "left" : "right")
          : null;
        if (leg) this.hurtGearLeg(leg, clamp((dmg / this.hpMax) * 1.2, 0.03, 0.5), "dano de combate");
      }
    } else if (this.gearLegsOn && combat && this.gearPos > 0.05) {
      // clássico: perna sorteada com peso p/ os principais
      const r = Math.random();
      const id: GearLegId = r < 0.25 ? "nose" : r < 0.625 ? "left" : "right";
      this.hurtGearLeg(id, clamp((dmg / this.hpMax) * 1.5, 0.04, 0.55), "dano de combate");
    }
    this.lastHit = performance.now();
    if (this.impactSoundOn && combat && this.audio) {
      // tiro batendo na estrutura, ouvido por dentro — material/direção
      // pela peça quando o acerto é localizado (som da v2.17)
      this.audio.playHullHit({
        part, pan: at ? this.panFor(at) : 0, intensity: clamp(dmg / 38, 0.25, 1),
        cockpit: this.cameraMode === "cockpit",
        distM: this.camera.position.distanceTo(this.pos),
      });
    } else {
      this.noiseBurst(0.12, 0.25, 1200, "bandpass");
    }
    if (!localized) {
      // clássico: estágios de dano desprendem superfície de comando
      const frac = this.hp / this.hpMax;
      const stage = frac < 0.3 ? 2 : frac < 0.55 ? 1 : 0;
      if (stage > this.weaponShedStage && this.hp > 0) {
        this.weaponShedStage = stage;
        const cand: PartId[] = stage === 1 ? ["flapR", "rudder", "flapL"] : ["elevator", "wingR", "wingL"];
        const shed = cand.find((x) => !this.lostParts.has(x));
        if (shed) this.detachPart(shed, cause);
      }
    }
    if (this.hp <= 0) {
      // no solo ou na água, dano fatal amassa/afunda — não vira bola de fogo
      if (this.onGroundNow || isWater(this.pos.x, this.pos.z)) {
        this.crashWreck(cause, by, isWater(this.pos.x, this.pos.z), 0.6);
      } else if (this.localizedDamageOn && !this.partDmg.exploded) {
        // hp zerado por tiros: estrutura falha e cai despedaçando —
        // explosão só no fim da cadeia de fogo ou no impacto final
        this.crash(cause, by, undefined, false);
      } else this.crash(cause, by);
    }
    else if (!localized && this.hp < this.hpMax * 0.3) this.opts.onRadio("SISTEMA", "⚠ DANO CRÍTICO — fogo no motor, perda de potência!", "system");
  }

  applyExternalDamage(dmg: number, from: string, weapon: string) {
    // multiplayer: a peça vem codificada no weapon ("bullet:fin")
    const { weapon: w, part } = parseHitWeapon(weapon);
    this.applyDamage(dmg, from,
      w === "collision" ? `colisão em voo com ${from}` : `atingido por ${from}${part ? ` (${VOLUME_PART_LABEL[part]})` : ""}`,
      part);
  }

  private guide(): { origin: THREE.Vector3; dir: THREE.Vector3 } {
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    return { origin: this.camera.position.clone(), dir };
  }

  private playerState(): PlayerState {
    const gnd = groundHeight(this.pos.x, this.pos.z);
    const agl = this.pos.y - gnd;
    // SAMs só engajam com guerra declarada (tecla *): em paz, protegido sempre.
    // Mesmo em guerra vale a graça inicial: protegido no solo e, após sair do
    // solo, até cumprir os DOIS critérios (25 s de voo E 150 m sobre o solo).
    // Pousar de novo não rearma a graça (só o respawn, que também volta à paz).
    if (this.onGroundNow) this.leftGroundAt = null;
    else if (this.leftGroundAt === null) this.leftGroundAt = performance.now();
    const airborneMs = this.leftGroundAt === null ? 0 : performance.now() - this.leftGroundAt;
    const graceProtected = this.missileGrace && (this.onGroundNow || airborneMs < 25000 || agl < 150);
    if (this.missileGrace && !graceProtected) this.missileGrace = false;
    const missileProtected = !this.warDeclared || graceProtected;
    return {
      pos: this.pos, vel: this.vel, alive: !this.crashed,
      heat: 0.15 + this.rpm * 0.85 + (this.spec.afterburner && this.eng > 0.9 && this.engineOn ? 0.5 : 0),
      onGround: this.onGroundNow, agl, g: this.gForce, radius: this.spec.span * 0.4,
      protected: missileProtected,
    };
  }

  // ------------------------------------------------------------ queda / renascimento

  // ------------------------------------------------ dano realista
  /** combustível atual a bordo (kg) — qualquer aeronave, não só caça */
  private fuelKgNow(): number {
    return Math.max(0, this.fuel) * this.spec.fuelKg;
  }

  /** explosão ao bater no solo caindo como destroço: velocidade de
   *  impacto × combustível atual; 0 = despedaça com fogo, sem bola */
  private wreckBlastSize(speed: number): number {
    const fuelKg = this.fuelKgNow();
    return speed >= explosionThreshold(fuelKg, "nose")
      ? explosionSize(this.spec.span, fuelKg, speed) : 0;
  }

  /** posição aproximada da peça no referencial da aeronave (p/ efeito/origem do destroço) */
  private partLocalPos(part: PartId): THREE.Vector3 {
    const s = this.spec;
    switch (part) {
      case "wingL": return new THREE.Vector3(-s.span * 0.34, 0, s.length * 0.02);
      case "wingR": return new THREE.Vector3(s.span * 0.34, 0, s.length * 0.02);
      case "flapL": return new THREE.Vector3(-s.span * 0.18, 0, s.length * 0.1);
      case "flapR": return new THREE.Vector3(s.span * 0.18, 0, s.length * 0.1);
      case "elevator": return new THREE.Vector3(0, s.length * 0.02, s.length * 0.42);
      case "rudder": return new THREE.Vector3(0, s.length * 0.14, s.length * 0.42);
      case "cockpit": return new THREE.Vector3(0, s.cockpit[0] * 0.8, s.cockpit[1]);
      case "gearL": return new THREE.Vector3(-s.span * 0.11, -s.gearHeight * 0.8, s.length * 0.04);
      case "gearR": return new THREE.Vector3(s.span * 0.11, -s.gearHeight * 0.8, s.length * 0.04);
      case "gearNose": return new THREE.Vector3(0, -s.gearHeight * 0.8, -s.length * 0.3);
      case "fuselage": return new THREE.Vector3(0, 0, s.length * 0.18);
    }
  }

  /**
   * Acha o nó/malha da peça no modelo: 1º por nome (GLB articulado:
   * aileron/flap/elevator/rudder/wing + lado); flap procedural usa o painel
   * de spoiler daquele lado; senão, pela caixa envolvente (procedural:
   * semiasa larga fora do centro, estabilizador atrás, deriva alta atrás).
   * Sem nó identificável devolve null e o chamador gera fragmento genérico
   * (a perda aerodinâmica vale do mesmo jeito).
   */
  private findPartNode(part: PartId): THREE.Object3D | null {
    const side = part.endsWith("L") ? -1 : part.endsWith("R") ? 1 : 0;
    if (part === "flapL" || part === "flapR") {
      const piv = this.model.spoilers[side < 0 ? 0 : 1];
      if (piv && piv.parent === this.model.group) return piv;
    }
    // trem/fuselagem: sem nó único separável no procedural/GLB típico —
    // o chamador gera fragmento independente e esconde o trem inteiro
    if (part === "gearL" || part === "gearR" || part === "gearNose" || part === "fuselage") return null;
    const nameRe: Record<PartId, RegExp> = {
      wingL: /(wing|asa|aileron).*(left|_l\b|-l\b|esq)/i,
      wingR: /(wing|asa|aileron).*(right|_r\b|-r\b|dir)/i,
      flapL: /flap.*(left|_l\b|-l\b|esq)/i,
      flapR: /flap.*(right|_r\b|-r\b|dir)/i,
      elevator: /(elevator|profundor|stabil|hstab|tailplane)/i,
      rudder: /(rudder|leme|vstab|fin\b|deriva)/i,
      cockpit: /(canopy|cockpit|cabine)/i,
      gearL: /$^/, gearR: /$^/, gearNose: /$^/, fuselage: /$^/,
    };
    let named: THREE.Object3D | null = null;
    this.model.group.traverse((o) => {
      if (named || o === this.model.group || !o.name || o.name.startsWith("__")) return;
      if (nameRe[part].test(o.name)) named = o;
    });
    if (named) return named;
    // procedural: pontua malhas pela caixa envolvente no referencial da aeronave
    const s = this.spec;
    const inv = this.model.group.quaternion.clone().invert();
    const gp = this.model.group.position;
    let best: THREE.Object3D | null = null, bestScore = 0;
    this.model.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || o.name.startsWith("__")) return;
      const box = new THREE.Box3().setFromObject(o);
      if (box.isEmpty()) return;
      const c = box.getCenter(new THREE.Vector3()).sub(gp).applyQuaternion(inv);
      const sz = box.getSize(new THREE.Vector3());
      let score = 0;
      if (part === "wingL" || part === "wingR") {
        if (Math.sign(c.x) !== side || Math.abs(c.x) < s.span * 0.16) return;
        if (sz.x < s.span * 0.18 || sz.x > s.span * 0.62 || Math.abs(c.z) > s.length * 0.3) return;
        score = sz.x;
      } else if (part === "elevator") {
        if (c.z < s.length * 0.26 || sz.x < s.span * 0.08 || sz.x > s.span * 0.55 || sz.y > sz.x * 0.6) return;
        score = sz.x;
      } else if (part === "rudder") {
        if (c.z < s.length * 0.24 || sz.y < s.length * 0.08 || sz.y < sz.x) return;
        score = sz.y;
      } else if (part === "cockpit") {
        // canopy procedural: bolha de vidro sobre a cabine, à frente do CG
        if (Math.abs(c.x) > s.span * 0.12 || c.y < 0.1 || Math.abs(c.z - s.cockpit[1]) > s.length * 0.22) return;
        if (sz.x > s.span * 0.3 || sz.z > s.length * 0.4) return;
        score = sz.z;
      } else return;
      if (score > bestScore) { bestScore = score; best = o; }
    });
    return best;
  }

  /** Desprende a peça: ela sai voando e cai independente (gravidade+rotação,
   *  sem fogo), e a aeronave perde aquela superfície no modelo por pontos. */
  private detachPart(part: PartId, cause: string, quiet = false) {
    if (this.lostParts.has(part) || this.crashed) return;
    this.lostParts.add(part);
    // sincroniza a saúde contínua (overspeed/colisão também zeram a peça)
    const healthId = (part === "cockpit" ? "canopy" : part) as HealthPartId;
    if (healthId in this.partDmg.health) this.partDmg.health[healthId] = 0;
    const at = this.model.group.localToWorld(this.partLocalPos(part));
    this.fx.breakBurst(at, this.spec.span, this.vel);
    if (!quiet) {
      this.audio?.playBreak();
      this.opts.onRadio("SISTEMA", `⚠ ${PART_LABEL[part].toUpperCase()} SE DESPRENDEU — ${cause}!`, "system");
    }
    // trem arrancado some do modelo (fragmentos voam p/ os lados abaixo)
    // e a perna correspondente perde o apoio na física (sem roda invisível)
    if (part === "gearL" || part === "gearR" || part === "gearNose") {
      this.model.gear.visible = false;
      const id: GearLegId = part === "gearL" ? "left" : part === "gearR" ? "right" : "nose";
      damageGearLeg(this.gearLegs, id, 1);
    }
    const node = this.findPartNode(part);
    const sepLocal =
      part === "gearL" ? new THREE.Vector3(-9, 3.5, 1)
      : part === "gearR" ? new THREE.Vector3(9, 3.5, 1)
      : part === "gearNose" ? new THREE.Vector3(2, 3, -6)
      : part === "cockpit" ? new THREE.Vector3(1.5, 6, -5)
      : part === "fuselage" ? new THREE.Vector3(-5, 4, 6)
      : new THREE.Vector3(part.endsWith("L") ? -5 : part.endsWith("R") ? 5 : 0, 3, 3.5);
    const sep = sepLocal.applyQuaternion(this.quat);
    if (node && node.parent) {
      this.detachedNodes.push({
        node, parent: node.parent, pos: node.position.clone(),
        quat: node.quaternion.clone(), scale: node.scale.clone(),
      });
      this.scene.attach(node); // mantém transformada mundial; vira destroço independente
      const wp = node.getWorldPosition(new THREE.Vector3());
      this.fx.dropWreck({
        obj: node, pos: wp, vel: this.vel.clone().multiplyScalar(0.92).add(sep),
        quat: node.quaternion.clone(), span: this.spec.span * 0.3, quiet: true,
      });
    } else {
      // sem nó identificável: fragmento genérico (perda aerodinâmica igual)
      this.fx.dropWreck({
        obj: null, pos: at, vel: this.vel.clone().multiplyScalar(0.88).add(sep),
        quat: this.quat.clone(),
        span: this.spec.span * (part === "fuselage" ? 0.4 : part === "cockpit" ? 0.18 : 0.22),
        quiet: true,
      });
    }
  }

  /** devolve as peças ao modelo (respawn/reparo da equipe de solo) */
  private restoreParts() {
    for (const d of this.detachedNodes) {
      this.fx.cancelWreck(d.node);
      d.parent.add(d.node);
      d.node.position.copy(d.pos);
      d.node.quaternion.copy(d.quat);
      d.node.scale.copy(d.scale);
      d.node.visible = true;
    }
    this.detachedNodes = [];
    this.lostParts.clear();
    resetPartDamage(this.partDmg);
    resetEnvDamage(this.envState);
    clearFailures(this.failures); this.failIce01 = 0;
    this.envFx = null;
    clearHoles(this.holes);
    this.leakAnnounced = false;
    resetGearLegs(this.gearLegs, true);
    this.legLoadFilt = { nose: 0, left: 0, right: 0 };
    this.gearWarned.clear();
    this.model.gear.visible = true;
    this.overspeedSt = { stress: 0, warning: 0 };
    this.weaponShedStage = 0;
  }

  /** desmontagem completa silenciosa (impacto duro/explosão/dano fatal):
   *  asa cai, cabine sai, trem voa p/ os lados — peças independentes */
  private breakup(cause: string) {
    for (const part of BREAKUP_PARTS) this.detachPart(part, cause, true);
  }

  /**
   * Aplica o resultado classificado de um impacto (damageModel): quebra as
   * peças, cobra o hp e decide o desfecho — continua voando danificado,
   * destroço inutilizável sem explodir, amerissagem com splash, ou (só no
   * catastrófico em terra) explosão. Devolve true se a aeronave acabou.
   */
  private applyImpact(r: ImpactResult, cause: string, by: string | null = null): boolean {
    // despedaçamento em lote é silencioso (um aviso só, no desfecho)
    for (const p of r.parts) this.detachPart(p, cause, r.wrecked);
    if (r.explode) { this.crash(cause, by, r); return true; }
    if (r.wrecked) {
      const water = r.splash > 0;
      this.crashWreck(cause, by, water, Math.max(r.severity, r.splash), r);
      return true;
    }
    this.hp -= r.hpFrac * this.hpMax;
    this.lastHit = performance.now();
    this.audio?.playImpact(r.severity);
    if (this.hp <= 0) {
      // morreu do dano já no solo/água: amassa e fica inutilizável, sem explodir
      if (this.onGroundNow || isWater(this.pos.x, this.pos.z)) {
        this.crashWreck(cause, by, isWater(this.pos.x, this.pos.z), r.severity, r);
      } else this.crash(cause, by);
      return true;
    }
    return false;
  }

  /** Destroço sem explosão: amassou/despedaçou e ficou inutilizável (ou
   *  amerissou: splash enorme, boia um pouco e afunda devagar, sem fogo). */
  private crashWreck(cause: string, by: string | null, water: boolean, severity: number, impact?: ImpactResult) {
    if (this.crashed) return;
    // dano fatal sem classificação (tiro no solo etc.) também despedaça
    if (!water && !impact) this.breakup(cause);
    this.crashed = true;
    this.crashKind = water ? "water" : "wreck";
    this.crashTimer = 10;
    this.sinkT = 0;
    this.hp = 0;
    this.engineOn = false;
    this.throttle = 0;
    this.rpm = 0;
    this.audio?.setEngineDead(true); // colidiu: turbina acabou
    const gy = groundHeight(this.pos.x, this.pos.z);
    this.model.group.visible = true;
    if (water) {
      const at = this.pos.clone().setY(gy + 0.4);
      const broke = (impact?.breakup.length ?? 0) > 0;
      this.fx.splash(at, Math.max(10, this.spec.span * (broke ? 1.5 : 0.9)), clamp(0.3 + severity, 0, 1));
      if (broke) this.fx.breakBurst(this.pos.clone(), this.spec.span * 1.3, this.vel);
      this.audio?.playSplash(clamp(0.3 + severity, 0, 1));
      // inércia respeitada: NÃO bate e para. A água agarra (arrasto forte
      // no physics do destroço), mas a aeronave segue deslizando, com
      // flash/spray, desacelerando e afundando. Quebrada perde mais embalo.
      this.vel.x *= broke ? 0.45 : 0.78;
      this.vel.z *= broke ? 0.45 : 0.78;
      this.vel.y = Math.min(0, this.vel.y * 0.25);
    } else {
      this.audio?.playImpact(Math.max(0.5, severity));
      this.fx.dust(this.pos.clone().setY(gy + 1), false);
      this.fx.breakBurst(this.pos.clone(), this.spec.span * 1.3, this.vel);
      // MUITO fogo e fumaça proporcionais a combustível × impacto,
      // sem bola de fogo: caça cheio arde enorme, Cessna seco bem menos
      const fire = impact?.fire ?? fireIntensity(this.fuelKgNow(), 30 + severity * 40);
      const burnMs = 30000 + fire * 40000;
      const base = this.pos.clone().setY(gy + 1);
      if (fire > 0.08) {
        this.fx.burn(base, this.spec.span * (0.16 + fire * 0.34), burnMs);
        const side = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
        this.fx.burn(base.clone().addScaledVector(side, this.spec.span * 0.22), this.spec.span * (0.1 + fire * 0.2), burnMs * 0.8);
        this.fx.burn(base.clone().addScaledVector(side, -this.spec.span * 0.22), this.spec.span * (0.1 + fire * 0.2), burnMs * 0.8);
      }
      this.fx.smokeColumn(base, Math.max(8, this.spec.span * (0.5 + fire * 0.9)), burnMs);
      this.vel.set(0, 0, 0);
    }
    this.opts.onRadio("SISTEMA",
      water
        ? `🌊 ${this.opts.callsign}: ${cause}. Aeronave na água, sem explosão. ${this.respawnHint()}`
        : `🛩 ${this.opts.callsign}: ${cause}. Aeronave despedaçada no solo, sem explosão. ${this.respawnHint()}`,
      "system");
    this.opts.onEvent?.(water ? "splash" : "crash", { cause, by, severity: Math.round(severity * 100) / 100 });
    this.opts.onKilled(by, cause);
  }

  private crash(cause: string, by: string | null = null, impact?: ImpactResult, explode = true) {
    if (this.crashed) return;
    // Explosão de verdade DESPEDEÇA por completo: asa, cabine, trem e
    // cauda saem voando e caem independentes (nunca só uma bolinha).
    this.breakup(cause);
    this.crashed = true;
    this.crashKind = "explosion";
    this.crashTimer = 8; // 3 s vendo a explosão + splash semitransparente (ENTER renasce antes)
    this.hp = 0;
    this.engineOn = false;
    this.throttle = 0;
    this.rpm = 0;
    this.audio?.setEngineDead(true); // explodiu: sem turbina depois
    const gy = groundHeight(this.pos.x, this.pos.z);
    const boomLocal = this.imported?.mounts.emitter("explosion");
    const boomAt = boomLocal ? this.model.group.localToWorld(boomLocal) : this.pos.clone();
    const water = isWater(this.pos.x, this.pos.z);
    if (water && this.pos.y - gy <= 25) {
      // cair na água não explode, nem por dano fatal: splash + afundar
      this.crashed = false;
      this.crashWreck(cause, by, true, 0.7);
      return;
    }
    // bola de fogo proporcional a combustível × velocidade, em qualquer
    // aeronave: impacto classificado traz o tamanho; míssil/arma usa o
    // combustível atual e a velocidade do momento (caça cheio rápido =
    // explosãozona; Cessna seco lento = bem menor)
    const blast = impact?.blastSize
      || explosionSize(this.spec.span, this.fuelKgNow(), Math.max(38, this.vel.length()));
    if (explode) {
      this.fx.explosion(boomAt, blast, { groundY: gy, water });
      if (blast > 42) {
        this.fx.explosion(boomAt.clone().add(new THREE.Vector3(0, this.spec.span * 0.4, 0)), blast * 0.6, { groundY: gy, water });
      }
      this.boomSound(0, 40);
    } else {
      // Frente 7: falha estrutural sem explosão — cai despedaçando com
      // fogo/fumaça proporcionais; explode no solo só se velocidade ×
      // combustível forem condizentes (wreckBlastSize no dropWreck)
      this.audio?.playBreak();
      this.fx.breakBurst(boomAt, this.spec.span * 1.2, this.vel);
    }
    if (this.pos.y - gy > 25) {
      // destruído no céu: o modelo cai pegando fogo com rastro longo e
      // explode de novo no chão (se renascer antes, o destroço é cancelado)
      this.wreckFalling = true;
      this.model.group.visible = true;
      this.fx.dropWreck({
        obj: this.model.group, pos: this.pos.clone(), vel: this.vel, quat: this.quat, span: this.spec.span,
        // ao bater no solo: explode só se velocidade × combustível
        // condizentes; senão despedaça com fogo/fumaça (água: splash)
        impactBlast: (speed) => this.wreckBlastSize(speed),
        fire: fireIntensity(this.fuelKgNow(), 55),
        onImpact: (at, _gy, _water, speed) => {
          const b = this.wreckBlastSize(speed);
          if (b > 0) {
            this.registry.explode(at, Math.max(35, b * 0.9), 180, "blast", false, performance.now());
            this.boomSound(this.camera.position.distanceTo(at), 40);
          }
        },
        onDone: () => { this.wreckFalling = false; },
      });
    } else {
      this.fx.burn(this.pos.clone().setY(gy + 1), this.spec.span * 0.42, 60000);
      if (!water) this.fx.smokeColumn(this.pos.clone().setY(gy + 1), Math.max(18, this.spec.span * 1.5), 75000);
      this.fx.breakBurst(this.pos.clone(), this.spec.span * 1.4, this.vel);
      // destroço VISÍVEL no solo queimando — nunca some virando só fogo
      this.model.group.visible = true;
      this.vel.set(0, 0, 0);
    }
    this.opts.onRadio("SISTEMA", explode
      ? `💥 ${this.opts.callsign}: ${cause}. ${this.respawnHint()}`
      : `🛩 ${this.opts.callsign}: ${cause} — estrutura falhou, caindo despedaçado sem explodir. ${this.respawnHint()}`, "system");
    this.opts.onEvent?.(explode ? "explosion" : "crash", { cause, by });
    this.opts.onKilled(by, cause);
  }

  /**
   * Gera as vagas de nascimento: próximas umas das outras, porém espaçadas o
   * suficiente para que duas aeronaves não se sobreponham (e não colidam).
   * - pista: fila ao longo do eixo da pista ativa, a partir do ponto de decolagem
   * - pátio: malha em torno do pátio, afastada das aeronaves estacionadas
   */
  private buildSpawnSlots() {
    const L = this.layout;
    const slots: THREE.Vector3[] = [];
    // folga lateral/longitudinal com base na maior envergadura possível do catálogo
    const span = Math.max(this.spec.span, 36);
    if (this.spawnLocation === "runway") {
      // Fila de decolagem a partir da cabeceira: espaçadas entre si, sempre sobre o
      // pavimento e ocupando no máximo 40% da pista — assim todo piloto mantém
      // pelo menos 60% do comprimento disponível para a corrida de decolagem.
      const step = Math.max(60, span * 1.8);
      const maxSlots = clamp(Math.floor((L.active.len * 0.4) / step), 1, 8);
      for (let i = 0; i < maxSlots; i++) {
        const p = L.spawn.clone().addScaledVector(L.dir, i * step);
        if (!insideRunway(L, p.x, p.z, -2)) break;
        slots.push(p);
      }
      if (!slots.length) slots.push(L.spawn.clone());
    } else {
      // malha no pátio: linhas ao longo do eixo da pista, colunas na direção do pátio
      const along = Math.max(90, span * 2.5);
      const across = Math.max(52, span * 1.5);
      // deslocado para fora do pátio, longe das aeronaves estacionadas
      const base = L.apron.clone().addScaledVector(L.out, 78).addScaledVector(L.dir, 30);
      for (let r = -2; r <= 3; r++) {
        for (let c = 0; c < 4; c++) {
          slots.push(base.clone().addScaledVector(L.dir, r * along).addScaledVector(L.out, c * across));
        }
      }
    }
    // descarta vagas sobre água (modo mapa real)
    const filtered = slots.filter((p) => !isWater(p.x, p.z));
    if (filtered.length) slots.length = 0, slots.push(...filtered);

    if (this.spawnLocation === "runway") {
      // fila: da cabeceira para dentro (quem chega primeiro pega a vaga mais próxima)
      const thr = L.thr;
      slots.sort((a, b) => a.distanceToSquared(thr) - b.distanceToSquared(thr));
    } else {
      // pátio: distribuição determinística por jogador (cada um tende a usar a mesma vaga)
      let h = 0;
      const id = this.opts.callsign || "PILOTO";
      for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      slots.sort((a, b) => {
        const ka = (Math.round(a.x * 7 + a.z * 13) + h) % 97;
        const kb = (Math.round(b.x * 7 + b.z * 13) + h) % 97;
        return ka - kb;
      });
    }
    this.spawnSlots = slots;
  }

  /**
   * Escolhe uma vaga livre: nenhuma outra aeronave (jogador remoto ou estacionada)
   * dentro da folga. Se todas estiverem ocupadas, usa a mais distante.
   */
  private pickSpawnSlot(): THREE.Vector3 {
    const L = this.layout;
    if (!this.spawnSlots.length) return L.spawn.clone();
    const span = Math.max(this.spec.span, 24);
    const clearance = Math.max(45, span * 1.35);
    const busy: { x: number; z: number; r: number }[] = [];
    for (const r of this.remotes.values()) {
      if (!r.alive) continue;
      const g = r.model.group.position;
      busy.push({ x: g.x, z: g.z, r: clearance });
    }
    // tudo que está no chão ocupa espaço: prédios, estruturas, veículos e
    // aeronaves estacionadas — nascer sobre qualquer um deles explode os dois
    for (const d of this.registry.items) {
      if (!d.alive) continue;
      if (d.kind === "aircraft" && d.center.y > 40) continue; // só o que está no chão
      const foot = d.half ? Math.hypot(d.half.x, d.half.z) : Math.min(d.radius, 30);
      busy.push({ x: d.center.x, z: d.center.z, r: foot + span / 2 + 6 });
    }
    for (const p of this.traffic.planes) {
      if (p.state !== "ok" || !this.npcActive(p)) continue;
      busy.push({ x: p.pos.x, z: p.pos.z, r: clearance });
    }
    let best: THREE.Vector3 | null = null;
    let bestMin = -1;
    for (const slot of this.spawnSlots) {
      let min = Infinity;
      let clear = true;
      for (const b of busy) {
        const dist = Math.hypot(slot.x - b.x, slot.z - b.z);
        min = Math.min(min, dist - b.r);
        if (dist < b.r) clear = false;
      }
      if (!busy.length) return slot.clone();
      if (clear) return slot.clone();
      if (min > bestMin) {
        bestMin = min;
        best = slot;
      }
    }
    if (best && bestMin > -span) return best.clone();
    return (this.spawnLocation === "runway" ? L.spawn : L.apron).clone();
  }


  // ------------------------------------------------------------ modo SLEW
  /** Estado p/ a UI (controles só aparecem com o slew ATIVADO). */
  getSlewState() {
    const fwd = this.forward();
    const hdg = ((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360;
    return {
      on: this.slewOn,
      speedKt: Math.round(this.slewReq.speedKt),
      altFt: Math.round((this.pos.y + this.opts.airport.elevM) * FT),
      headingDeg: Math.round(this.slewOn ? this.slewReq.headingDeg : hdg),
      minSpeedKt: Math.round(this.spec.stallSpeed * 1.3 * KTS),
      maxSpeedKt: Math.round(this.spec.maxSpeed * 0.95 * KTS),
      ceilingFt: this.spec.ceilingFt,
    };
  }

  /** Entra/sai do slew. Entrar congela a física do jogador no estado
   *  atual; sair aplica velocidade/altitude/rumo consistentes (motor
   *  ligado, trem/flaps/manete coerentes, sem estol instantâneo). */
  setSlew(on: boolean) {
    if (on === this.slewOn || this.crashed) return;
    const say = (t: string) => this.opts.onRadio("SISTEMA", t, "system");
    if (on) {
      if (this.followTarget) this.clearFollowObject();
      const fwd = this.forward();
      this.slewReq = {
        speedKt: Math.max(0, Math.round(this.vel.length() * KTS)),
        altFt: Math.round((this.pos.y + this.opts.airport.elevM) * FT),
        headingDeg: ((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360,
      };
      this.slewOn = true;
      this.mcpAuto.on = false;
      this.keys.clear(); this.brakeKeyCode = null;
      say("🧭 SLEW ativado — abra o mapa (M) e clique na posição; PgUp/PgDn sobe/desce, setas deslocam, Q/E gira o rumo, Shift acelera. Ajuste velocidade/altitude/rumo no mapa e saia com F9 voando nesse estado.");
    } else {
      this.slewOn = false;
      const st = this.applySlewExit();
      say(`🧭 SLEW desligado — voando a ${Math.round(st.speedKt)} kt, ${Math.round(st.altFt).toLocaleString("pt-BR")} ft, rumo ${String(Math.round(st.headingDeg)).padStart(3, "0")}°${st.speedAdjusted ? " (velocidade ajustada p/ não sair estolando)" : ""}.`);
    }
  }

  /** Clique no mapa com o slew ativo: posiciona lá (teleporte limpo —
   *  rastro apagado, proteção breve, tiles/clima/navios recarregam pela
   *  proximidade como em qualquer voo longo). */
  slewTo(lat: number, lon: number) {
    if (!this.slewOn) return;
    const w = this.frame.toWorld(lat, lon);
    this.pos.x = w.x;
    this.pos.z = w.z;
    this.clampSlewAltitude();
    this.prevPos.copy(this.pos);
    this.trailGeo = [];
    this.spawnProtectUntil = performance.now() + 4000;
    this.model.group.position.copy(this.pos);
  }

  /** Ajustes dos controles do mapa (só com slew ativo). */
  slewAdjust(patch: Partial<SlewRequest>) {
    if (!this.slewOn) return;
    if (typeof patch.speedKt === "number" && Number.isFinite(patch.speedKt)) this.slewReq.speedKt = patch.speedKt;
    if (typeof patch.headingDeg === "number" && Number.isFinite(patch.headingDeg)) {
      this.slewReq.headingDeg = ((patch.headingDeg % 360) + 360) % 360;
      this.quat.setFromAxisAngle(UP, -(this.slewReq.headingDeg * Math.PI) / 180);
    }
    if (typeof patch.altFt === "number" && Number.isFinite(patch.altFt)) {
      this.slewReq.altFt = patch.altFt;
      this.pos.y = patch.altFt / FT - this.opts.airport.elevM;
      this.clampSlewAltitude();
      this.prevPos.copy(this.pos);
      this.model.group.position.copy(this.pos);
    }
    this.syncSlewVelocity();
  }

  private clampSlewAltitude() {
    const groundY = groundHeight(this.pos.x, this.pos.z) + this.spec.gearHeight;
    const ceilY = this.spec.ceilingFt / FT - this.opts.airport.elevM;
    this.pos.y = clamp(this.pos.y, groundY, Math.max(groundY, ceilY));
  }

  /** Durante o slew a velocidade reportada (multiplayer/snapshot) já é a
   *  de saída: quem vê de fora vê a aeronave no estado escolhido. */
  private syncSlewVelocity() {
    const st = slewExitState(
      { ...this.slewReq, altFt: (this.pos.y + this.opts.airport.elevM) * FT },
      this.slewLimits(),
    );
    this.vel.set(st.vx, 0, st.vz);
  }

  private slewLimits() {
    return {
      stallSpeedMs: this.spec.stallSpeed,
      maxSpeedMs: this.spec.maxSpeed,
      ceilingFt: this.spec.ceilingFt,
      groundAltFt: (groundHeight(this.pos.x, this.pos.z) + this.spec.gearHeight + this.opts.airport.elevM) * FT,
      fixedGear: this.spec.fixedGear,
    };
  }

  private applySlewExit() {
    const st = slewExitState(
      { ...this.slewReq, altFt: (this.pos.y + this.opts.airport.elevM) * FT },
      this.slewLimits(),
    );
    this.pos.y = st.altFt / FT - this.opts.airport.elevM;
    this.prevPos.copy(this.pos);
    this.vel.set(st.vx, 0, st.vz);
    this.omega = { x: 0, y: 0, z: 0 };
    this.quat.setFromAxisAngle(UP, st.yawRad);
    this.engineOn = true;
    this.throttle = st.throttle;
    this.eng = st.throttle;
    this.rpm = Math.max(0.18, st.throttle);
    this.audio?.setEngineDead(false);
    this.gear = st.gearDown;
    this.gearPos = st.gearDown ? 1 : 0;
    resetGearLegs(this.gearLegs, st.gearDown);
    this.flaps = st.flaps;
    this.brake = st.onGround && st.speedKt < 5;
    this.spoiler = false; this.spoilerPos = 0;
    this.speedBrake = false; this.speedBrakePos = 0;
    this.trimState = -0.085;
    this.onGroundNow = st.onGround;
    this.wasTouching = st.onGround;
    this.leftGroundAt = st.onGround ? null : performance.now();
    // como no respawn: pendentes MCP limpos, proteção breve contra
    // colisão/míssil ao materializar; guerra NÃO é resetada (sem trava
    // anti-teleporte — decisão registrada no relatório)
    spawnBarrier(this.mcpArb, Date.now());
    this.mcpStick.active = false; this.mcpThrottle = null; this.mcpAuto.on = false;
    this.keys.clear(); this.brakeKeyCode = null;
    this.spawnProtectUntil = performance.now() + 4000;
    this.missileGrace = true;
    this.trailGeo = [];
    this.model.group.position.copy(this.pos);
    this.model.group.quaternion.copy(this.quat);
    return st;
  }

  /** Física suspensa no slew: só deslocamento fino pelas teclas.
   *  Setas = frente/trás/lados no rumo · PgUp/PgDn = sobe/desce ·
   *  Q/E = gira o rumo · Shift = rápido. O resto do mundo segue. */
  private slewStep(dt: number) {
    const k = this.keys;
    const fast = k.has("ShiftLeft") || k.has("ShiftRight") ? 10 : 1;
    const h = (this.slewReq.headingDeg * Math.PI) / 180;
    const fwdX = Math.sin(h), fwdZ = -Math.cos(h);
    const rightX = Math.cos(h), rightZ = Math.sin(h);
    const move = 60 * fast * dt;
    const f = ((k.has("ArrowUp") ? 1 : 0) - (k.has("ArrowDown") ? 1 : 0)) * move;
    const r = ((k.has("ArrowRight") ? 1 : 0) - (k.has("ArrowLeft") ? 1 : 0)) * move;
    this.pos.x += fwdX * f + rightX * r;
    this.pos.z += fwdZ * f + rightZ * r;
    const vert = ((k.has("PageUp") ? 1 : 0) - (k.has("PageDown") ? 1 : 0)) * 30 * fast * dt;
    if (vert !== 0) this.pos.y += vert;
    const turn = ((k.has("KeyE") ? 1 : 0) - (k.has("KeyQ") ? 1 : 0)) * 30 * (fast > 1 ? 3 : 1) * dt;
    if (turn !== 0) {
      this.slewReq.headingDeg = ((this.slewReq.headingDeg + turn) % 360 + 360) % 360;
      this.quat.setFromAxisAngle(UP, -(this.slewReq.headingDeg * Math.PI) / 180);
    }
    this.clampSlewAltitude();
    this.slewReq.altFt = (this.pos.y + this.opts.airport.elevM) * FT;
    this.prevPos.copy(this.pos);
    this.omega = { x: 0, y: 0, z: 0 };
    this.syncSlewVelocity();
    this.model.group.position.copy(this.pos);
    this.model.group.quaternion.copy(this.quat);
  }

  private respawnHint(): string {
    return this.autoRespawn
      ? `Renascendo na pista ${this.layout.activeIdent}… (ENTER renasce antes)`
      : "Respawn automático desligado: câmera livre nos destroços (arrastar orbita, roda zoom, botão direito pan). ENTER renasce quando quiser.";
  }

  respawn() {
    this.slewOn = false;
    this.wreckCam = null;
    if (this.wreckFalling) { this.fx.cancelWreck(this.model.group); this.wreckFalling = false; }
    // voo longo: renascer é voltar ao aeroporto de partida — o mapeamento
    // geográfico volta ao original exato (âncora/escala da partida) e os
    // tiles/platôs dinâmicos são refeitos nele, senão o pátio nasceria
    // geograficamente em outro lugar do planeta
    if (this.frame.reanchored) {
      this.frame.resetToOrigin();
      const home = this.layout.spawn;
      this.terrain.onFrameReanchored(home.x, home.z);
      this.live?.setObserver(this.opts.airport.lat, this.opts.airport.lon);
      this.wxObserverFix = null; // meteorologia do observador rebusca em casa
    }
    const slot = this.pickSpawnSlot();
    this.pos.copy(slot).setY(groundHeight(slot.x, slot.z) + this.spec.gearHeight);
    // alinha à pista (nascimento) ou ao eixo do pátio
    const yaw = this.spawnLocation === "runway"
      ? this.layout.spawnRotY
      : Math.atan2(-this.layout.dir.x, -this.layout.dir.z);
    this.prevPos.copy(this.pos);
    this.vel.set(0, 0, 0);
    this.omega = { x: 0, y: 0, z: 0 };
    this.steerAngle = 0;
    this.trimState = -0.085;
    this.trimPilot = 0;
    this.quat.setFromAxisAngle(UP, yaw);
    this.throttle = 0;
    this.eng = 0;
    // spawn limpa pendentes MCP e não reaplica comando velho; se o
    // jogador desligou o motor (canal travado), nasce desligado —
    // nunca reacende por comando pendente (relato do Chris)
    spawnBarrier(this.mcpArb, Date.now());
    this.mcpStick.active = false; this.mcpStick.pitch = 0; this.mcpStick.roll = 0; this.mcpStick.yaw = 0;
    this.mcpThrottle = null;
    this.mcpAuto.on = false; this.mcpAuto.speedKt = null;
    this.virtualFire = false; this.virtualFlares = false; this.virtualChaff = false;
    this.keys.clear(); this.brakeKeyCode = null;
    const engineLatchedOff = this.mcpArb.latched.has("engine") && !this.engineOn;
    this.engineOn = !engineLatchedOff;
    this.rpm = this.engineOn ? 0.18 : 0;
    this.crashed = false;
    this.audio?.setEngineDead(!this.engineOn); // renasceu: idle, salvo corte do jogador
    // proteção curta: evita colisão imediata caso outra aeronave chegue perto
    this.spawnProtectUntil = performance.now() + 4000;
    this.missileGrace = true;
    this.leftGroundAt = null;
    this.warDeclared = false; // renasce em paz: declarar guerra de novo com *
    this.registry.recovery.setWar(false, performance.now()); // recuperação retoma
    this.gear = true;
    this.gearPos = 1;
    resetGearLegs(this.gearLegs, true);
    this.brake = true;
    this.flaps = 0; // sempre inicia sem flap: o jogador escolhe
    this.fuel = 1;
    this.hp = this.hpMax;
    this.restoreParts();
    this.wasTouching = true;
    this.ammo = { ...this.spec.loadout };
    this.cm = { ...this.spec.cm };
    this.model.group.visible = true;
  }

  private placeFlyby() {
    const dir = this.vel.lengthSq() > 4 ? this.vel.clone().normalize() : this.forward();
    const side = new THREE.Vector3().crossVectors(dir, UP).normalize();
    // distância pela velocidade × tempo de flyby (Opções): vê vir por esse
    // tempo e espera ir pelo mesmo tempo antes de reposicionar
    this.flybyPassedAt = null;
    this.flybyPos.copy(this.pos).addScaledVector(dir, flybyAheadM(this.vel.length(), this.flybySeconds)).addScaledVector(side, 25 + this.spec.span).addScaledVector(UP, 6);
    const gy = groundHeight(this.flybyPos.x, this.flybyPos.z) + 2;
    if (this.flybyPos.y < gy) this.flybyPos.y = gy;
  }

  // ------------------------------------------------------------ multiplayer
  updateRemotes(list: RemoteState[], myId: string) {
    if (!this.ready) return;
    const now = performance.now();
    const seen = new Set<string>();
    for (const r of list) {
      if (r.id === myId) continue;
      seen.add(r.id);
      let e = this.remotes.get(r.id);
      if (!e) {
        const spec = byId(r.aircraft);
        const model = buildAircraft(spec);
        const label = makeLabel(r.callsign, "#7dd3fc", spec.short);
        label.visible = this.planeLabelsOn;
        attachSingleLabel(model.group, label);
        model.group.position.set(r.x, r.y, r.z);
        model.group.quaternion.set(r.qx, r.qy, r.qz, r.qw);
        this.scene.add(model.group);
        const volumes = buildAircraftVolumes(dimsForSpec(spec));
        const dmg = this.registry.add({
          id: `remote-${r.id}`, name: r.callsign, kind: "remote", team: "neutral", owner: r.id,
          center: new THREE.Vector3(r.x, r.y, r.z), radius: spec.span * 0.42, hp: 100, points: 0, heat: 0.9, respawnMs: 0,
          volumes, poseQuat: model.group.quaternion,
          boundingRadius: boundingRadius(volumes), massKg: spec.mass,
        });
        e = { model, label, st: r, t: now, dmg, alive: r.alive, lastHitByMe: -1e9, spec, fl: r.flares ?? 0, ch: r.chaff ?? 0, holes: makeHolePool() };
        // visual local do acerto no remoto (o dono simula o dano de
        // verdade): furo onde pegou + fumaça se foi motor/tanque
        dmg.onHit = (amount, at, _w, part) => {
          if (!this.localizedDamageOn) return;
          const local = model.group.worldToLocal(at.clone());
          const nrm = local.clone(); nrm.z *= 0.3;
          attachHole(e!.holes, model.group, local,
            nrm.lengthSq() > 0.01 ? nrm : new THREE.Vector3(0, 1, 0),
            Math.min(2.4, 0.5 + amount / 24));
          if (part === "engine" || part === "fuselage" || part?.startsWith("nacelle") || part?.startsWith("wing")) {
            this.fx.burn(at.clone(), spec.span * 0.06, 5000,
              () => (e!.alive ? model.group.position.clone() : null), true);
          }
        };
        this.remotes.set(r.id, e);
        this.opts.onRadio("SISTEMA", `✈ ${r.callsign} (${spec.short}) entrou no espaço aéreo.`, "system");
      }
      // contramedidas dos outros jogadores (visíveis para todos e capazes de enganar mísseis)
      const g = e.model.group;
      const rt = new THREE.Vector3(1, 0, 0).applyQuaternion(g.quaternion), ut = new THREE.Vector3(0, 1, 0).applyQuaternion(g.quaternion);
      const vel = new THREE.Vector3(r.vx, r.vy, r.vz);
      if ((r.flares ?? 0) > e.fl) this.weapons.dispenseFlares(g.position, vel, ut, rt, Math.min(8, r.flares - e.fl), r.id);
      if ((r.chaff ?? 0) > e.ch) this.weapons.dispenseChaff(g.position, vel, ut, r.id);
      e.fl = r.flares ?? 0;
      e.ch = r.chaff ?? 0;
      if (e.alive && !r.alive) {
        const gyR = groundHeight(g.position.x, g.position.z);
        if (isWater(g.position.x, g.position.z) && g.position.y - gyR <= 25) {
          this.fx.splash(g.position.clone().setY(gyR + 0.4), Math.max(10, e.spec.span * 0.9), 0.8);
          g.visible = false;
        } else {
          // remoto despedaça igual: explosão pelo combustível da spec
          const spd = Math.hypot(r.vx, r.vy, r.vz);
          this.fx.explosion(g.position.clone(), Math.max(12, explosionSize(e.spec.span, e.spec.fuelKg, Math.max(38, spd)) * 0.6));
          this.fx.breakBurst(g.position.clone(), e.spec.span * 1.2, new THREE.Vector3(r.vx, r.vy, r.vz));
        }
        if (g.position.y - groundHeight(g.position.x, g.position.z) > 25) {
          this.fx.dropWreck({
            obj: g, pos: g.position.clone(), vel: new THREE.Vector3(r.vx, r.vy, r.vz),
            quat: g.quaternion, span: e.spec.span,
            impactBlast: (speed) => speed >= explosionThreshold(e.spec.fuelKg, "nose")
              ? explosionSize(e.spec.span, e.spec.fuelKg, speed) : 0,
            fire: fireIntensity(e.spec.fuelKg, 55),
            onImpact: (at, _gy, _water, speed) => {
              if (speed >= explosionThreshold(e.spec.fuelKg, "nose")) {
                this.registry.explode(at, Math.max(35, explosionSize(e.spec.span, e.spec.fuelKg, speed) * 0.9), 180, "blast", false, performance.now());
              }
            },
          });
        } else g.visible = false;
        if (now - e.lastHitByMe < 15000) {
          this.score += 1000;
          this.kills++;
          this.opts.onRadio("SISTEMA", `🎯 ABATE CONFIRMADO: ${r.callsign} (+1000 pts)`, "system");
        }
      }
      if (!e.alive && r.alive) {
        clearHoles(e.holes);
        this.fx.cancelWreck(g);
        g.visible = true;
        g.position.set(r.x, r.y, r.z);
      }
      e.alive = r.alive;
      e.dmg.alive = r.alive;
      e.label.visible = this.planeLabelsOn && r.alive;
      e.st = r;
      e.t = now;
    }
    for (const [id, e] of this.remotes) {
      if (seen.has(id)) continue;
      this.fx.cancelWreck(e.model.group);
      stripAircraftLabels(e.model.group);
      this.scene.remove(e.model.group);
      this.registry.remove(e.dmg);
      this.remotes.delete(id);
      this.opts.onRadio("SISTEMA", `${e.st.callsign} deixou o espaço aéreo.`, "system");
    }
  }

  getNetState() {
    return {
      x: this.pos.x, y: this.pos.y, z: this.pos.z,
      qx: this.quat.x, qy: this.quat.y, qz: this.quat.z, qw: this.quat.w,
      vx: this.vel.x, vy: this.vel.y, vz: this.vel.z,
      speed: this.vel.length(), gear: this.gearDown(), hp: Math.max(0, this.hp), alive: !this.crashed,
      fl: this.netFl, ch: this.netCh,
    };
  }

  getRadarData(): RadarData | null {
    if (!this.ready) return null;
    const hdgOf = (vx: number, vz: number) => ((Math.atan2(vx, -vz) * 180) / Math.PI + 360) % 360;
    const fwd = this.forward();
    const elev = this.opts.airport.elevM;
    const contacts: RadarContact[] = [];
    for (const p of this.traffic.planes) {
      if (p.state !== "ok" || !this.npcActive(p)) continue;
      contacts.push({ id: p.id, x: p.pos.x, z: p.pos.z, altFt: (p.pos.y + elev) * FT, gsKt: p.vel.length() * KTS, hdg: hdgOf(p.vel.x, p.vel.z), vx: p.vel.x, vz: p.vel.z, callsign: p.callsign, type: p.spec.short, kind: "traffic" });
    }
    for (const c of this.live.contacts()) {
      contacts.push({
        id: `adsb-${c.hex}`, hex: c.hex, x: c.pos.x, z: c.pos.z, altFt: (c.pos.y + elev) * FT, gsKt: c.vel.length() * KTS,
        hdg: hdgOf(c.vel.x, c.vel.z), vx: c.vel.x, vz: c.vel.z,
        callsign: c.ruptured ? `${c.cs} ⚠` : c.cs, type: c.type, kind: "traffic",
      });
      // fantasma do voo real no radar: ver a divergência crescendo
      if (c.ghostPos) {
        contacts.push({
          id: `adsb-ghost-${c.hex}`, hex: c.hex, x: c.ghostPos.x, z: c.ghostPos.z,
          altFt: (c.ghostPos.y + elev) * FT, gsKt: 0, hdg: c.trackDeg, vx: 0, vz: 0,
          callsign: `${c.cs} (fantasma)`, type: c.type, kind: "traffic",
        });
      }
    }
    for (const [id, r] of this.remotes) {
      if (!r.alive) continue;
      const g = r.model.group.position;
      contacts.push({ id, x: g.x, z: g.z, altFt: (g.y + elev) * FT, gsKt: r.st.speed * KTS, hdg: hdgOf(r.st.vx, r.st.vz), vx: r.st.vx, vz: r.st.vz, callsign: r.st.callsign, type: r.spec.short, kind: "player" });
    }
    for (const d of this.registry.items) {
      if (!d.alive || d.team !== "hostile") continue;
      contacts.push({ id: d.id, x: d.center.x, z: d.center.z, altFt: (d.center.y + elev) * FT, gsKt: 0, hdg: 0, vx: 0, vz: 0, callsign: d.name, type: d.kind, kind: "hostile" });
    }
    this.weapons.missiles().forEach((m, i) => contacts.push({ id: `m${i}`, x: m.x, z: m.z, altFt: (m.y + elev) * FT, gsKt: 0, hdg: 0, vx: 0, vz: 0, callsign: "MSL", type: "", kind: "missile" }));
    return {
      self: { x: this.pos.x, z: this.pos.z, hdg: hdgOf(fwd.x, fwd.z), altFt: (this.pos.y + elev) * FT, gsKt: this.vel.length() * KTS, callsign: this.opts.callsign },
      contacts,
      weatherCells: this.world.clouds.weatherCells(),
      wxOrganic: this.wxRadarOrganicOn,
      wxMeta: {
        altAglM: Math.max(0, this.pos.y - groundHeight(this.pos.x, this.pos.z)),
        precipMmH: this.wx.precip, snowCmH: this.wx.snow, hail01: this.wx.hail ?? 0,
        thunder: this.wx.thunder, code: this.wx.code,
        humidity01: this.wx.humidity / 100, tempC: this.wx.tempC,
      },
      windDir: this.wx.windDir,
      windKt: windKt(this.wx),
      selectedHex: this.selectedHex,
      runways: this.layout.runways.map((r) => ({ x1: r.lx, z1: r.lz, x2: r.hx, z2: r.hz, id1: r.leId, id2: r.heId, active: r === this.layout.active })),
      thr: { x: this.layout.thr.x, z: this.layout.thr.z, dx: this.layout.dir.x, dz: this.layout.dir.z },
      tower: { x: this.layout.tower.x, z: this.layout.tower.z },
      icao: this.opts.airport.icao,
    };
  }

  /**
   * Aeroportos/pistas do mundo por proximidade (OurAirports via
   * /api/airports): busca raio 350 km ao nascer, ao se afastar >60 km
   * do último centro ou a cada 5 min. Perto (<=150 km) o terreno dá
   * platô+pista pousável; longe fica marcador no mapa.
   */
  private maybeFetchAirports(lat: number, lon: number) {
    const now = performance.now();
    const movedKm = Math.hypot(
      (lat - this.airportsFetchLat) * 111.32,
      (lon - this.airportsFetchLon) * 111.32 * Math.cos((lat * Math.PI) / 180),
    );
    if (this.airportsFetching) return;
    if (now - this.airportsFetchAt < 300000 && movedKm < 60) return;
    this.airportsFetching = true;
    this.airportsFetchAt = now;
    this.airportsFetchLat = lat;
    this.airportsFetchLon = lon;
    void fetch(`/api/airports?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&distKm=350`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j || !Array.isArray(j.airports)) return;
        this.streamedAirports = j.airports;
        this.terrain.setStreamedAirports(j.airports, this.pos.x, this.pos.z);
      })
      .catch(() => { /* sem rede: segue só com o catálogo curado */ })
      .finally(() => { this.airportsFetching = false; });
  }

  getMapData(): MapData | null {
    if (!this.ready) return null;
    const hdgOf = (vx: number, vz: number) => ((Math.atan2(vx, -vz) * 180) / Math.PI + 360) % 360;
    const fwd = this.forward();
    const [sLat, sLon] = this.frame.toLatLon(this.pos.x, this.pos.z);
    const elev = this.opts.airport.elevM;
    return {
      self: { lat: sLat, lon: sLon, hdg: hdgOf(fwd.x, fwd.z), altFt: (this.pos.y + elev) * FT, gsKt: this.vel.length() * KTS, callsign: this.opts.callsign },
      trail: this.trailGeo,
      adsb: this.live.contacts().flatMap((c) => {
        const [lat, lon] = this.frame.toLatLon(c.pos.x, c.pos.z);
        const main = { hex: c.hex, cs: c.ruptured ? `${c.cs} ⚠ simulado` : c.cs, type: c.type, lat, lon, altFt: c.altFt, gsKt: Math.round(c.gsKt), trackDeg: c.trackDeg, onGround: c.onGround };
        if (!c.ghostPos) return [main];
        const [gLat, gLon] = this.frame.toLatLon(c.ghostPos.x, c.ghostPos.z);
        return [main, { hex: `${c.hex}-ghost`, cs: `${c.cs} fantasma`, type: c.type, lat: gLat, lon: gLon, altFt: (c.ghostPos.y + elev) * FT, gsKt: 0, trackDeg: c.trackDeg, onGround: false }];
      }).concat(this.live.farContacts().map((c) => ({
        // LOD distante (até ~583 km, aeronave+base): só dado no mapa,
        // sem modelo/etiqueta — contato p/ desvio/planejamento
        hex: c.hex, cs: c.cs, type: c.type, lat: c.lat, lon: c.lon,
        altFt: c.altFt, gsKt: Math.round(c.gsKt), trackDeg: c.trackDeg,
        onGround: c.onGround,
      }))),
      traffic: this.traffic.planes.filter((p) => p.state === "ok" && this.npcActive(p)).map((p) => {
        const [lat, lon] = this.frame.toLatLon(p.pos.x, p.pos.z);
        return { id: p.id, cs: p.callsign, lat, lon, hdg: hdgOf(p.vel.x, p.vel.z) };
      }),
      players: [...this.remotes.entries()].filter(([, r]) => r.alive).map(([id, r]) => {
        const [lat, lon] = this.frame.toLatLon(r.model.group.position.x, r.model.group.position.z);
        return { id, cs: r.st.callsign, lat, lon, hdg: hdgOf(r.st.vx, r.st.vz) };
      }),
      runways: this.layout.runways.map((r) => {
        const [lat1, lon1] = this.frame.toLatLon(r.lx, r.lz);
        const [lat2, lon2] = this.frame.toLatLon(r.hx, r.hz);
        return { lat1, lon1, lat2, lon2, id1: r.leId, id2: r.heId, active: r === this.layout.active };
      }),
      selectedHex: this.selectedHex,
      slew: { on: this.slewOn, altFt: Math.round((this.pos.y + elev) * FT), speedKt: Math.round(this.slewReq.speedKt), headingDeg: Math.round(this.slewReq.headingDeg) },
      followHex: this.followHex,
      followTarget: this.followTarget ? { kind: this.followTarget.kind, id: this.followTarget.id } : null,
      icao: this.opts.airport.icao,
      ships: this.shipSys?.contacts(Date.now()) ?? [],
      airports: this.streamedAirports.map((a) => ({
        ident: a.icao || a.ident, name: a.name, lat: a.lat, lon: a.lon,
        distKm: a.distKm,
        longestM: a.runways.reduce((m, r) => Math.max(m, r.lengthM), 0),
      })),
    };
  }

  // ------------------------------------------------------------ física
  private physics(dt: number, now: number) {
    if (this.slewOn && !this.crashed) { this.slewStep(dt); return; }
    if (this.crashed) {
      // respawn manual: o timer nem anda — fica nos destroços o
      // tempo que quiser (religar a opção retoma a espera de onde parou)
      if (this.autoRespawn) this.crashTimer -= dt;
      if (this.crashKind === "water") {
        // física da água pós-impacto: segue pela inércia deslizando, com
        // arrasto hidrodinâmico (cresce com a velocidade), spray enquanto
        // tem embalo, boia um pouco e afunda devagar adernando — sem fogo,
        // e sem nunca bater e parar de repente.
        this.sinkT += dt;
        const gy = groundHeight(this.pos.x, this.pos.z);
        const gsW = Math.hypot(this.vel.x, this.vel.z);
        const dragK = 0.45 + gsW * 0.022; // arrasto da água ~ v²
        const keep = Math.exp(-dragK * dt);
        this.vel.x *= keep;
        this.vel.z *= keep;
        this.pos.x += this.vel.x * dt;
        this.pos.z += this.vel.z * dt;
        // vertical: mergulha com o embalo, empuxo traz de volta à linha de
        // flutuação e, enchendo de água, afunda cada vez mais fundo
        const sinkDepth = Math.min(6, Math.max(0, this.sinkT - 2.2) * 0.4);
        const floatY = gy + this.spec.gearHeight * 0.35 - sinkDepth;
        this.vel.y += ((floatY - this.pos.y) * 2.4 - this.vel.y * 2.2) * dt;
        this.pos.y += this.vel.y * dt;
        this.model.group.position.copy(this.pos);
        this.model.group.quaternion.copy(this.quat);
        this.model.group.rotateZ(Math.min(0.5, this.sinkT * 0.05));
        this.model.group.rotateX(Math.min(0.35, this.sinkT * 0.035));
        // flash/spray proporcional ao embalo + borbulha do afundamento
        if (gsW > 2.5 && Math.random() < dt * Math.min(40, 6 + gsW)) {
          this.fx.puff(this.pos.clone().setY(gy + 0.5), [1.9, 2.0, 2.1], clamp(gsW / 45, 0.25, 1), 2, 7, 1.6);
        } else if (Math.random() < dt * 6) {
          this.fx.puff(this.pos.clone().setY(gy + 0.5), [1.8, 1.9, 2.0], 0.5, 2, 7, 1.6);
        }
      } else if (this.crashKind === "wreck") {
        this.model.group.position.copy(this.pos);
        this.model.group.quaternion.copy(this.quat);
      }
      if (this.autoRespawn && this.crashTimer <= 0) this.respawn();
      return;
    }
    const s = this.spec, k = this.keys, arcade = this.opts.arcade;
    const key = (c: string) => (k.has(c) ? 1 : 0);

    // ---- comandos (teclado + mouse). Profundor SEMPRE no modo normal de
    // avião, sem opção de inversão (pedido do Chris): ↓ profundor levanta
    // e a aeronave sobe; ↑ profundor p/ baixo e a aeronave desce.
    // W/S/A/D não voam: são a cabeça do piloto na cabine.
    // compensador de arfagem: Insert/PgUp cabra, Home/PgDn pica (segurar
    // ajusta ~50%/s; Shift+Insert/Home zera). Delete/End são das janelas,
    // ,/. são do leme — por isso Insert/Home.
    if ((k.has("ShiftLeft") || k.has("ShiftRight")) && (k.has("Insert") || k.has("Home"))) this.trimPilot = 0;
    else this.trimPilot = clamp(this.trimPilot
      + ((key("Insert") + key("PageUp")) - (key("Home") + key("PageDown"))) * 0.5 * dt, -1, 1);
    let pitchIn = key("ArrowDown") - key("ArrowUp");
    let rollIn = key("ArrowRight") - key("ArrowLeft");
    // leme: Q/E e < / > (Comma / Period) — acoplado aos ailerons se rudderCoupled estiver ligado
    const rawYaw = key("KeyE") + key("Period") - key("KeyQ") - key("Comma");
    if (this.mouseMode) {
      pitchIn += this.mouse.y;
      rollIn += this.mouse.x;
    }
    // manche virtual (mobile) — mesmas variáveis de comando do teclado/mouse
    if (this.virtualStick.active) {
      pitchIn += this.virtualStick.pitch;
      rollIn += this.virtualStick.roll;
    }
    const localStickActive = Math.abs(pitchIn) > 0.02 || Math.abs(rollIn) > 0.02 || rawYaw !== 0;
    const mcpCanFly = !this.mcpArb.paused && !this.mcpArb.latched.has("stick")
      && !this.mcpArb.latched.has("autopilot") && !localStickActive;
    if (mcpCanFly && this.mcpStick.active) {
      pitchIn = this.mcpStick.pitch;
      rollIn = this.mcpStick.roll;
    }
    // MCP piloto automático: alvos de proa/altitude/velocidade/waypoint
    // viram manche+manete (a IA externa navega; a física continua a mesma)
    if (this.mcpAuto.on && mcpCanFly && !this.crashed) {
      const fwdA = this.forward();
      let hdgA = (Math.atan2(fwdA.x, -fwdA.z) * 180) / Math.PI; if (hdgA < 0) hdgA += 360;
      let targetHdg = this.mcpAuto.headingDeg;
      if (this.mcpAuto.waypoint) {
        const [la, lo] = this.frame.toLatLon(this.pos.x, this.pos.z);
        const dLa = this.mcpAuto.waypoint.lat - la;
        const dLo = (this.mcpAuto.waypoint.lon - lo) * Math.cos((la * Math.PI) / 180);
        targetHdg = ((Math.atan2(dLo, dLa) * 180) / Math.PI + 360) % 360;
      }
      const euA = new THREE.Euler().setFromQuaternion(this.quat, "YXZ");
      const rollDegA = (-euA.z * 180) / Math.PI;
      if (targetHdg !== null && !this.onGroundNow) {
        let err = ((targetHdg - hdgA + 540) % 360) - 180;
        const desiredBank = clamp(err * 1.2, -30, 30);
        rollIn = clamp((desiredBank - rollDegA) / 25, -1, 1);
      }
      if (this.mcpAuto.altitudeFt !== null && !this.onGroundNow) {
        const altFtA = (this.pos.y + this.opts.airport.elevM) * FT;
        const desiredVs = clamp((this.mcpAuto.altitudeFt - altFtA) * 4, -1800, 1800);
        pitchIn = clamp((desiredVs - this.vel.y * 196.85) / 2200, -0.7, 0.7);
      }
      if (this.mcpAuto.speedKt !== null && !this.mcpArb.latched.has("throttle")) {
        const gsKtA = this.vel.length() * KTS;
        this.mcpThrottle = clamp(this.throttle + (this.mcpAuto.speedKt - gsKtA) / 220, 0, 1);
      }
    }
    pitchIn = clamp(pitchIn, -1, 1);
    rollIn = clamp(rollIn, -1, 1);
    const yawIn = clamp(rawYaw + (mcpCanFly && this.mcpStick.active ? this.mcpStick.yaw : 0)
      + (this.rudderCoupled ? rollIn * 0.45 : 0), -1, 1);
    const rate = Math.min(1, 7 * dt);
    this.ctl.pitch += (pitchIn - this.ctl.pitch) * rate;
    this.ctl.roll += (rollIn - this.ctl.roll) * rate;
    this.ctl.yaw += (yawIn - this.ctl.yaw) * rate;
    const ctrl = k.has("ControlLeft") || k.has("ControlRight");
    const localThrottleActive = k.has("ShiftLeft") || k.has("ShiftRight") || ctrl;
    if (!localThrottleActive && !this.mcpArb.paused && !this.mcpArb.latched.has("throttle")
      && this.mcpThrottle !== null) {
      this.throttle = this.mcpThrottle; // manete MCP (só sem input local)
    } else if (!localThrottleActive && this.virtualThrottle !== null) {
      this.throttle = this.virtualThrottle; // manete de tela (mobile)
    }
    // manete local por último: vence MCP/mobile no mesmo quadro
    if (k.has("ShiftLeft") || k.has("ShiftRight")) {
      this.virtualThrottle = null;
      this.throttle = Math.min(1, this.throttle + 0.45 * dt);
    }
    if (ctrl) {
      this.virtualThrottle = null;
      this.throttle = Math.max(0, this.throttle - 0.45 * dt);
    }
    const brakeHeld = k.has("Backspace") || (ctrl && this.throttle < 0.08);
    // freio progressivo: segurar ; aperta paulatinamente (~1,8 s até o máximo),
    // soltar alivia paulatinamente (~1,2 s)
    this.brakeProg = this.brakeKeyCode
      ? Math.min(1, this.brakeProg + dt / 1.8)
      : Math.max(0, this.brakeProg - dt / 1.2);

    // defeitos injetados via MCP (camada separada do dano real)
    const ff = failureFactors(this.failures);
    if (ff.trimRunaway > 0 && !this.crashed) {
      this.trimPilot = clamp(this.trimPilot + ff.trimRunaway * 0.22 * dt, -1, 1);
    }
    // ---- trem de pouso (animação + som de trava mecânica)
    if (ff.gearJammed) {
      // trem travado: não move do estado atual, comando ignorado
    } else if (this.gearLegsOn) {
      // por perna: comando move as três; saúde decide ritmo/trava/emperro
      const gev = stepGearLegs(this.gearLegs, this.gear,
        (this.localizedDamageOn ? dt * Math.max(0.15, hydraulics(this.partDmg)) : dt) * ff.actuatorRate, !!s.fixedGear);
      this.gearPos = s.fixedGear ? 1 : gearPosAverage(this.gearLegs);
      if (gev.justLocked.length > 0) this.audio?.playGearLock();
      for (const id of gev.justFailedToLock) {
        if (!this.gearWarned.has(id)) {
          this.gearWarned.add(id);
          this.opts.onRadio("SISTEMA", `⚠ ${GEAR_LEG_LABEL[id].toUpperCase()} NÃO TRAVOU — sem três verdes! Pouso assim embica/tomba p/ esse lado.`, "system");
        }
      }
      if (this.gear && GEAR_LEG_IDS.every((id) => this.gearLegs[id].locked) && this.gearPrevMoving) {
        this.gearPrevMoving = false;
        this.opts.onRadio("SISTEMA", "Trem baixado e travado — três verdes.", "system");
      }
    } else if (!s.fixedGear) {
      const tgt = this.gear ? 1 : 0;
      const prevGP = this.gearPos;
      this.gearPos += Math.sign(tgt - this.gearPos) * Math.min(Math.abs(tgt - this.gearPos), (dt / 3.2) * ff.actuatorRate);
      if (this.gearPrevMoving && this.gearPos === tgt && prevGP !== tgt) {
        this.gearPrevMoving = false;
        this.audio?.playGearLock();
      }
    } else this.gearPos = 1;

    const fwd = this.forward(), up = this.up();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    const groundY = groundHeight(this.pos.x, this.pos.z);
    const agl = this.pos.y - groundY;
    const msl = this.pos.y + this.opts.airport.elevM;
    const gh = s.gearHeight * (0.42 + 0.58 * this.gearPos);
    const contactNow = this.pos.y <= groundY + gh + 0.08;
    this.onGroundNow = contactNow;
    const hpFrac = Math.max(0, this.hp / this.hpMax);

    // ---- dados do ar (vento real, densidade por temperatura/QNH/altitude) e entrada em nuvem densa
    const wind = this.windAt(agl, now);
    const va = this.vel.clone().sub(wind);
    const V = va.length();
    const atm = airDensity(msl, this.opts.airport.elevM, this.wx);
    const rho = atm.rho, sigma = atm.sigma;
    const q = 0.5 * rho * V * V;
    const vhat = V > 1 ? va.clone().divideScalar(V) : fwd.clone();
    const vfw = Math.max(1, va.dot(fwd));
    const alpha = Math.atan2(-va.dot(up), vfw);
    const beta = Math.atan2(va.dot(right), vfw);
    const mach = V / atm.a;

    // ---- peso real = massa seca + combustível atual + armamentos carregados
    const massInfo = computeMassKg(s, this.fuel, this.ammo);
    this.currentMassKg = massInfo.totalKg;
    this.currentFuelKg = massInfo.fuelKg;
    this.currentWeaponsKg = massInfo.weaponsKg;
    const m = massInfo.totalKg;
    const S = s.wingArea;

    // ---- amostragem de nuvens densas / CB
    const cloudSample = this.world.clouds.sample(this.pos);
    this.inCloud = cloudSample.density;
    this.inCB = cloudSample.isCB;
    // precipitação LOCALIZADA (etapa 9): dentro da cortina da célula
    // chove/neva/graniza forte (+turbulência); fora, zero — mesmo com
    // tempo regional chuvoso. Desligado, volta o regional clássico.
    this.localPrecipT -= dt;
    if (this.localPrecipT <= 0) {
      this.localPrecipT = 0.1; // ~10 Hz basta p/ borda da cortina
      this.envCellsCache = this.world.clouds.fieldCells();
      this.envDeckCache = this.world.clouds.deckParams();
      this.localPrecip = this.cloudShadowRainOn
        ? localPrecipAt(
            this.envCellsCache,
            this.world.clouds.precipInput(wind.x, wind.z),
            this.pos.x, this.pos.y, this.pos.z,
            this.envDeckCache,
          )
        : { intensity01: 0, rateMmH: 0, kind: "rain", hail01: 0, turb01: 0, inCurtain: false };
      // perigo ambiental LOCALIZADO (Frente 9): mesma célula do radar/
      // cortina — fora dela não há granizo/gelo de nuvem
      this.envHazard = this.envDamageOn
        ? envHazardAt(this.envCellsCache, this.wx, this.pos, {
            elevM: this.opts.airport.elevM, windX: wind.x, windZ: wind.z,
            deck: this.envDeckCache,
            cloudOverride: { density: cloudSample.density, isCB: cloudSample.isCB },
          })
        : { ...NO_HAZARD, tempC: 20 };
    }
    // passo contínuo do dano ambiental (granizo por peça, estresse CB,
    // gelo, raio, shear) — exposição cobra por tempo dentro da célula
    {
      const evEnv = stepEnvDamage(this.envState, this.partDmg, this.envHazard, dt, {
        airspeedMs: V, stallSpeedMs: s.stallSpeed,
        antiIce: this.antiIceOn, onGround: contactNow,
      });
      this.envFx = evEnv;
      if (this.envDamageOn && evEnv.hpDrainFrac > 0) {
        this.hp -= evEnv.hpDrainFrac * this.hpMax;
        this.lastHit = performance.now();
      }
      for (const det of evEnv.detached) this.detachPart(det, "dano ambiental (granizo/turbulência)");
      if (evEnv.lightningStrike) {
        this.flash = Math.max(this.flash, 1.2);
        this.initAudio();
        this.audio?.thunder(120, 0.05);
        this.opts.onRadio("SISTEMA", "⚡ RAIO NA AERONAVE! Rádio e sistemas fora por alguns segundos — voe a aeronave, o rádio volta.", "system");
      }
      for (const w of evEnv.warnings) {
        if (w === "hail") this.opts.onRadio("SISTEMA", "🧊 GRANIZO! Bordos de ataque e canopy apanhando — desacelere e saia da célula (o dano cresce com a velocidade²).", "system");
        else if (w === "icing") this.opts.onRadio("SISTEMA", `❄ GELO FORMANDO (${Math.round(this.envHazard.tempC)} °C em nuvem úmida) — ligue o anti-gelo (F6), desça p/ ar quente ou saia da nuvem.`, "system");
        else if (w === "iceSevere") this.opts.onRadio("SISTEMA", `❄ GELO SEVERO (${Math.round(this.envState.ice01 * 100)}%) — sustentação caindo, arrasto e velocidade de estol subindo! Anti-gelo (F6) e ar quente, já.`, "system");
        else if (w === "cb") this.opts.onRadio("SISTEMA", "⛈ DENTRO DE CUMULONIMBUS — turbulência severa cobrando da estrutura. Reduza p/ velocidade de penetração e saia da célula.", "system");
        else if (w === "shear") this.opts.onRadio("SISTEMA", "⚠ WIND SHEAR / MICROBURST perto do solo — ganho de proa seguido de perda e downdraft. Arremeta se estiver na final!", "system");
        else if (w === "radioBack") this.opts.onRadio("SISTEMA", "📻 Rádio de volta após o raio.", "system");
      }
      if (this.envDamageOn && this.hp <= 0 && evEnv.hpDrainFrac > 0 && !this.crashed) {
        if (contactNow || isWater(this.pos.x, this.pos.z)) {
          this.crashWreck("dano ambiental (granizo/estrutura)", null, isWater(this.pos.x, this.pos.z), 0.6);
        } else this.crash("estrutura cedendo ao tempo severo", null, undefined, false);
        return;
      }
    }
    // raios/trovão: sistema único no loop (flash nas nuvens + atraso dist/343)

    // ---- spoiler (freio aerodinâmico): anima, mata sustentação e aumenta fortemente o arrasto
    this.spoilerPos += ((this.spoiler ? 1 : 0) - this.spoilerPos) * Math.min(1, 3.6 * dt);
    this.speedBrakePos += ((this.speedBrake ? 1 : 0) - this.speedBrakePos) * Math.min(1, 4.5 * dt);
    const sp = this.spoilerPos * clamp(V / (s.stallSpeed * 0.7), 0, 1);

    // aerodinâmica por pontos (asa E/D, estabilizador, deriva, fuselagem)
    // roda em flightModel.stepFlight, depois do empuxo — ver abaixo.
    // flap obedece à hidráulica no modo localizado (lento/preso se furada)
    if (this.localizedDamageOn) {
      const rate = (dt / (2.4 / Math.max(0.15, hydraulics(this.partDmg)))) * ff.actuatorRate;
      this.flapPos += clamp(this.flaps - this.flapPos, -rate, rate);
    } else this.flapPos = this.flaps;
    const flaps = this.flapPos;
    const wave = s.supersonic ? 0.012 * smooth01(0.88, 1.15, mach) : 0.02 * smooth01(0.72, 0.88, mach);

    // ---- motor ligado/desligado (F2/Ç) + empuxo (spool realista)
    const IDLE_RPM = 0.18;
    const running = this.engineOn && this.fuel > 0;
    const ab = running && s.afterburner && this.eng > 0.9;
    // só responde à manete depois do spool de partida passar da ignição
    const cmd = running && this.rpm > 0.1 ? this.throttle * Math.max(0, 1 - (this.failures.engine?.intensity ?? 0)) : 0;
    const spool = s.propeller ? 2.4 : s.id === "b737" ? (cmd > this.eng ? 0.35 : 0.65) : cmd > this.eng ? 0.85 : 1.4;
    this.eng += Math.sign(cmd - this.eng) * Math.min(Math.abs(cmd - this.eng), spool * dt);
    // RPM: partida sobe devagar até a marcha lenta; corte decai gradualmente
    const rpmTgt = running ? IDLE_RPM + 0.82 * Math.max(this.eng, 0) : 0;
    if (rpmTgt > this.rpm) {
      const rate = this.rpm < IDLE_RPM ? (s.propeller ? 0.35 : 0.035) : s.propeller ? 2.2 : 0.9;
      this.rpm = Math.min(rpmTgt, this.rpm + rate * dt);
    } else if (running) {
      this.rpm = Math.max(rpmTgt, this.rpm - (s.propeller ? 2.2 : 0.9) * dt);
    } else {
      this.rpm *= Math.exp(-dt / (s.propeller ? 1.8 : 5));
      if (this.rpm < 0.004) this.rpm = 0;
    }
    const e = this.eng;
    let T = s.thrust * (0.02 + (0.98 * Math.min(e, 0.9)) / 0.9) + (ab ? ((s.abThrust - s.thrust) * (e - 0.9)) / 0.1 : 0);
    if (s.propeller) T *= Math.max(0.22, 1 - V / (1.35 * s.maxSpeed)) * Math.pow(sigma, 0.9);
    else T *= jetThrustFactor(sigma, mach); // rarefação + ram do Mach (teto de serviço atingível)
    if (this.localizedDamageOn) T *= thrustFactor(this.partDmg);
    else if (hpFrac < 0.3) T *= 0.55;
    T *= ff.thrust; // falha de motor/fogo injetados
    // sem empuxo com motor desligado/parando (some conforme o RPM cai)
    T *= clamp((this.rpm - 0.07) / 0.09, 0, 1);
    // reverso (manete de tela abaixo do idle): empuxo contrário no solo
    if (this.virtualReverse > 0 && !s.propeller && this.onGroundNow) {
      T = -0.45 * s.thrust * this.virtualReverse * clamp((this.rpm - 0.07) / 0.09, 0, 1);
    }
    if (this.fuel <= 0) T = 0;
    // consumo: arcade = ritmo rápido de gameplay; realista = fluxo pelo
    // empuxo (TSFC) — autonomia de horas em cruzeiro, minutos em PC.
    if (this.rpm > 0.03 && s.fuelKg > 0) {
      const flow = fuelFlowKgPerSec(s, { thrustN: T, afterburner: ab, throttle: this.throttle, rpmFrac: clamp(this.rpm / IDLE_RPM, 0, 1), arcade });
      this.fuel = Math.max(0, this.fuel - (dt * flow) / s.fuelKg);
    }
    if (ff.fuelLeakFracPerSec > 0 && this.fuel > 0) {
      this.fuel = Math.max(0, this.fuel - ff.fuelLeakFracPerSec * dt);
    }

    // ---- MODELO DE VOO POR PONTOS + contato com o solo por pontos
    // (flightModel.ts: blade element simplificado, corpo rígido com massa
    // e inércia reais, trem/batida por pontos de contato — no solo não
    // rola, colisão com o chão existe, peso de verdade.)
    const onRunwayNow = !!insideRunway(this.layout, this.pos.x, this.pos.z, 12);
    const onFieldNow = this.terrain.flatWeight(this.pos.x, this.pos.z) > 0.9;
    const grip = 1 - 0.4 * clamp(this.wx.precip / 3 + this.wx.snow, 0, 1);
    // turbulência atmosférica + nuvens densas/CB como aceleração extra.
    // Regional (preset/METAR) decai com a altitude até ~zero acima das
    // nuvens — sem piso eterno a 35–40 mil pés em céu azul; o termo
    // localizado da célula já decai com distância/altura da célula.
    // No solo parada = zero: estacionada não treme.
    const wxTurb = (clamp(this.wx.gustMs / 25, 0, 1) * (this.wx.thunder ? 1.8 : 1) + (this.wx.turbulence ?? 0) * 0.9) * regionalTurbFactor(agl);
    const cloudTurb = Math.max(
      cloudSample.turb * (cloudSample.isCB ? 2.6 : 0.9),
      this.localPrecip.turb01 * 1.7, // dentro da cortina sacode junto
      this.envDamageOn ? this.envHazard.turb01 * 2.2 : 0, // CB localizado
    );
    const turbK = Math.max(wxTurb, cloudTurb) *
      groundTurbFactor(contactNow, Math.hypot(this.vel.x, this.vel.z));
    // sobe suave, desce rápido: saiu da célula/subiu, o sacolejo acaba
    const turbTarget = clamp(turbK, 0, 2);
    this.turbLevel += (turbTarget - this.turbLevel) *
      Math.min(1, (turbTarget < this.turbLevel ? 4.5 : 2.5) * dt);
    const extraAccel = { x: 0, y: 0, z: 0 };
    if (turbK > 0.02) {
      this.turb.x += (Math.sin(now * 0.0037) * 5 + Math.cos(now * 0.011) * 3 - this.turb.x) * Math.min(1, 3 * dt);
      this.turb.y += (Math.sin(now * 0.0053 + 2) * 6.5 - this.turb.y) * Math.min(1, 3.5 * dt);
      this.turb.z += (Math.sin(now * 0.0029 + 4) * 5 - this.turb.z) * Math.min(1, 3 * dt);
      // turbulência forte sacode a AERONAVE de verdade (vista externa
      // mostra o tranco); teto p/ não virar catapulta
      const tk = Math.min(2.4, turbK * (0.55 + 0.55 * Math.min(1, V / 80)) * (1 + 0.55 * clamp(turbK - 0.7, 0, 1.3)));
      extraAccel.x = this.turb.x * tk; extraAccel.y = this.turb.y * tk; extraAccel.z = this.turb.z * tk;
    }
    const gsNow = Math.hypot(this.vel.x, this.vel.z);
    // bequilha direcionável SUAVE: ângulo proporcional, amortecido e com
    // autoridade que cai com a velocidade (curva fechada devagar, só
    // alinhamento fino na corrida) — sem travar nem dar saltos p/ os lados.
    const steerCmd = this.rudderCoupled ? clamp(this.ctl.yaw + this.ctl.roll * 0.7, -1, 1) : this.ctl.yaw;
    const steerAuthority = clamp(1.7 / (1 + gsNow / 7), 0.16, 1);
    const steerTarget = gsNow > 0.35 ? steerCmd * steerAuthority : 0;
    const steerRate = 2.4; // rad/s equivalentes do atuador da bequilha
    this.steerAngle += clamp(steerTarget - this.steerAngle, -steerRate * dt, steerRate * dt);
    this.steerAngle += (steerTarget - this.steerAngle) * Math.min(1, 6 * dt);
    const steerSrc = this.steerAngle;
    const flight: FlightState = {
      pos: { x: this.pos.x, y: this.pos.y, z: this.pos.z },
      vel: { x: this.vel.x, y: this.vel.y, z: this.vel.z },
      quat: { x: this.quat.x, y: this.quat.y, z: this.quat.z, w: this.quat.w },
      omega: this.omega, trim: this.trimState,
    };
    this.prevPos.copy(this.pos);
    // ---- esteira de turbulência alheia (etapa 10): velocidade induzida
    // amostrada nos pontos aerodinâmicos (semiasas/empenagem/deriva) e
    // filtrada; entra no flightModel como vento local por ponto — o
    // Δα diferencial é o tranco de rolagem/arfagem, e o FBW compensa
    // com a autoridade que tem (atrás de pesado em Cessna, não basta).
    if (this.wakeTurbulenceOn && !contactNow && V > 12) {
      const fp = this.flightParams;
      const sample = (bx: number, by: number, bz: number) => {
        const wp = new THREE.Vector3(bx, by, bz).applyQuaternion(this.quat).add(this.pos);
        return this.wakeSys.sampleInduced(wp, "player");
      };
      const raw = {
        wingL: sample(-fp.wingX, fp.wingY, fp.wingZ),
        wingR: sample(fp.wingX, fp.wingY, fp.wingZ),
        tail: sample(0, fp.tailY, fp.tailZ),
        fin: sample(0, fp.finY, fp.finZ),
      };
      const k = 1 - Math.exp(-dt / 0.09);
      for (const key of ["wingL", "wingR", "tail", "fin"] as const) {
        const cur = this.wakeInduced[key], tgt = raw[key];
        cur.x += (tgt.x - cur.x) * k;
        cur.y += (tgt.y - cur.y) * k;
        cur.z += (tgt.z - cur.z) * k;
      }
      this.wakeInducedMs = Math.max(raw.wingL.strengthMs, raw.wingR.strengthMs);
      const grad = Math.abs(raw.wingR.y - raw.wingL.y);
      this.wakeBuffet += (clamp(grad / 7, 0, 1) - this.wakeBuffet) * Math.min(1, 6 * dt);
    } else {
      const decay = Math.exp(-dt / 0.2);
      for (const key of ["wingL", "wingR", "tail", "fin"] as const) {
        const cur = this.wakeInduced[key];
        cur.x *= decay; cur.y *= decay; cur.z *= decay;
      }
      this.wakeInducedMs *= decay;
      this.wakeBuffet *= Math.exp(-dt / 0.25);
    }
    // wind shear/microburst: outflow + downdraft da célula como vento
    const windEff = this.envDamageOn && this.envHazard.shear01 > 0.02
      ? { x: wind.x + this.envHazard.shearWind.x, y: wind.y + this.envHazard.shearWind.y, z: wind.z + this.envHazard.shearWind.z }
      : { x: wind.x, y: wind.y, z: wind.z };
    const ev = stepFlight(flight, s, this.flightParams, m, {
      pitch: this.ctl.pitch, roll: this.ctl.roll, yaw: this.ctl.yaw,
      thrustN: T, flaps, spoiler: sp, speedBrake: this.speedBrakePos, gearPos: this.gearPos,
      gearLegs: this.gearLegsOn ? this.gearLegs : null,
      allAttitudeContact: this.gearLegsOn,
      brake: this.brake, brakeForce: (brakeHeld ? 1 : this.brakeProg) * ff.brake, trimPilot: this.trimPilot, steer: steerSrc, grip,
      offroad: !onRunwayNow && !onFieldNow,
      controlEff: (this.localizedDamageOn ? controlFactor(this.partDmg)
        : hpFrac < 0.5 ? 0.6 + hpFrac * 0.8 : 1) * (this.envFx?.controlFactorMul ?? 1) * ff.control,
      arcade,
      // eficiência interpolada pela saúde de cada peça (Frente 7)
      dmg: (() => {
        const d = this.localizedDamageOn ? aeroFromHealth(this.partDmg) : aeroDamage(this.lostParts);
        // flap assimétrico injetado: o esquerdo não acompanha o direito
        if (ff.flapAsym > 0) return { ...d, flapL: d.flapL * (1 - ff.flapAsym) };
        return d;
      })(),
    }, {
      rho, wind: windEff,
      groundHeight: (x, z) => groundHeight(x, z),
      extraAccel,
      inducedVel: this.wakeTurbulenceOn && !contactNow ? this.wakeInduced : undefined,
      liftFactor: (cloudSample.isCB && cloudSample.density > 0.4 ? 1 - 0.12 * cloudSample.density : 1)
        * (this.envFx?.liftFactor ?? 1),
      icing01: this.envState.ice01,
      waveDrag: wave,
      gearDrag: s.fixedGear ? 0 : 0.02 * this.gearPos,
      flapDrag: flaps * 0.018,
      damageDrag: (this.localizedDamageOn ? aeroFromHealth(this.partDmg).dragAdd
        : (hpFrac < 0.5 ? 0.012 : 0) + aeroDamage(this.lostParts).dragAdd)
        + (this.envFx?.dragAdd ?? 0),
    }, dt);
    this.pos.set(flight.pos.x, flight.pos.y, flight.pos.z);
    this.vel.set(flight.vel.x, flight.vel.y, flight.vel.z);
    this.quat.set(flight.quat.x, flight.quat.y, flight.quat.z, flight.quat.w);
    this.omega = flight.omega;
    this.trimState = flight.trim;
    if (this.vel.length() > s.maxSpeed) this.vel.multiplyScalar(1 - 0.5 * dt);

    // ---- Frente 7: passo contínuo do dano localizado — vazamento
    // drena o tanque real, fogo espalha/consome, estrutura enfraquecida
    // cede sob G, explosão só no fim da cadeia do tanque
    if (this.localizedDamageOn && !this.crashed) {
      const dev = stepPartDamage(this.partDmg, dt, {
        fuelFrac: this.fuel,
        gForce: this.gForce + (this.envDamageOn ? (this.envFx?.gustG ?? 0) : 0),
        gLimit: s.gLimit, airspeed: V,
      });
      if (dev.fuelLeakFrac > 0) this.fuel = Math.max(0, this.fuel - dev.fuelLeakFrac);
      if (dev.hpDrainFrac > 0) this.hp -= dev.hpDrainFrac * this.hpMax;
      for (const det of dev.detached) this.detachPart(det, "fogo/esforço estrutural");
      for (const sp of dev.spreadTo) {
        this.opts.onRadio("SISTEMA", `🔥 Fogo se espalhando p/ o ${HEALTH_LABEL[sp]}!`, "system");
      }
      if (dev.exploded) { this.crash("tanque em chamas explodiu", null); return; }
      if (this.hp <= 0 && dev.hpDrainFrac > 0) {
        if (this.onGroundNow || isWater(this.pos.x, this.pos.z)) {
          this.crashWreck("consumido pelo fogo", null, isWater(this.pos.x, this.pos.z), 0.7);
        } else this.crash("consumido pelo fogo", null, undefined, false);
        return;
      }
      // visual conta o estado: fumaça/vazamento em FITA CONTÍNUA a
      // cada quadro (sem bolotinhas — Chris: "não existe fumaça em
      // bolotinhas"), nascendo com o jato p/ trás e relaxando p/ o
      // mesmo vento da esteira; chama contínua em fita (sem bolotinhas).
      {
        const back = new THREE.Vector3(0, 0, 1).applyQuaternion(this.quat);
        const upS = new THREE.Vector3(0, 1, 0).applyQuaternion(this.quat);
        const rightS = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
        const jetVel = back.clone().multiplyScalar(Math.min(55, V * 0.32)).add(new THREE.Vector3(0, -2, 0));
        const partWorld = (id: HealthPartId) => {
          const lp = id === "tank" || id === "fuselage" ? new THREE.Vector3(0, -s.length * 0.02, s.length * 0.08)
            : id === "engine" ? new THREE.Vector3(0, 0, s.propeller ? -s.length * 0.42 : s.length * 0.3)
            : id === "gear" ? new THREE.Vector3(0, -s.gearHeight * 0.7, s.length * 0.05)
            : this.partLocalPos(id === "canopy" ? "cockpit" : id);
          return lp.applyQuaternion(this.quat).add(this.pos);
        };
        const leakStr = Math.max(dev.leakRate > 0 ? Math.min(1, dev.leakRate / 0.002) : 0,
          ff.fuelLeakFracPerSec > 0 && this.fuel > 0 ? Math.min(1, ff.fuelLeakFracPerSec / 0.002) : 0);
        this.fx.damageTrail("leak", leakStr > 0 ? partWorld("tank") : null, upS, rightS, leakStr,
          { color: [0.75, 0.78, 0.8], alpha: 0.34, width0: 0.35, width1: 2.6, lifeS: 2.2, tauS: 3.5 },
          jetVel.clone().multiplyScalar(0.55));
        const engH = this.partDmg.health.engine;
        const engStr = Math.max(
          engH < 0.72 && this.fuel > 0 && this.rpm > 0.03
            ? Math.min(1, 0.3 + (0.72 - engH) * 1.1) : 0,
          ff.engineFire > 0 && this.fuel > 0 ? 0.4 + 0.6 * ff.engineFire : 0,
          (this.failures.engine?.intensity ?? 0) > 0.4 && this.rpm > 0.03 ? 0.35 : 0);
        this.fx.damageTrail("engine-smoke", engStr > 0 ? partWorld("engine") : null, upS, rightS, engStr,
          { color: [0.1, 0.1, 0.1], alpha: 0.62, width0: 0.55, width1: 5.5, lifeS: 4.5 },
          jetVel.clone().multiplyScalar(0.75));
        for (const id of Object.keys(this.partDmg.fire) as HealthPartId[]) {
          const f = id === "engine" ? Math.max(this.partDmg.fire[id], ff.engineFire) : this.partDmg.fire[id];
          const at = f > 0.03 ? partWorld(id) : null;
          // chama CONTÍNUA de poucos metros p/ trás (fita, sem
          // bolotinhas); depois dela, só a fumaça contínua abaixo
          const flameVel = jetVel.clone();
          const fl = flameVel.length();
          if (fl > 14) flameVel.multiplyScalar(14 / fl);
          flameVel.y += 1.6;
          this.fx.damageFlame(`flame-${id}`, at, upS, rightS, Math.min(1, f * 1.3),
            s.span * 0.09 * (0.4 + f), flameVel);
          this.fx.damageTrail(`fire-${id}`, at, upS, rightS, Math.min(1, f * 1.2),
            { color: [0.07, 0.07, 0.07], alpha: 0.72, width0: 0.8, width1: 8, lifeS: 5 },
            jetVel.clone().multiplyScalar(0.85));
        }
      }
    }

    // ---- overspeed: esforço estrutural acumula, trepida/avisa e arranca peça
    const touching = ev.contact;
    const Ln = ev.liftN;
    this.liftNNow = Ln;
    this.onGroundNow = ev.gearContact || ev.bellyContact || ev.topContact;
    this.gearCompression += (ev.compression - this.gearCompression) * Math.min(1, 14 * dt);
    // colapso sob peso: carga filtrada (o pico do toque não derruba;
    // carga sustentada acima da capacidade da perna danificada, sim)
    if (this.gearLegsOn && !this.crashed) {
      for (const id of GEAR_LEG_IDS) {
        this.legLoadFilt[id] += (ev.legLoads[id] - this.legLoadFilt[id]) * Math.min(1, dt / 0.12);
        if (applyLegLoad(this.gearLegs, id, this.legLoadFilt[id], dt)) {
          this.audio?.playBreak();
          this.hp -= this.hpMax * 0.04;
          this.fx.dust(this.pos.clone().setY(groundHeight(this.pos.x, this.pos.z) + 0.4), false);
          this.opts.onRadio("SISTEMA", `⚠ ${GEAR_LEG_LABEL[id].toUpperCase()} COLAPSOU SOB O PESO!`, "system");
          if (this.hp <= 0) { this.crashWreck(`${GEAR_LEG_LABEL[id]} colapsou`, null, false, 0.5); return; }
        }
      }
    }
    this.gForce = ev.gForce;
    this.failIce01 += clamp(ff.icingFloor - this.failIce01, -dt * 0.03, dt * 0.05);
    if (this.failIce01 > this.envState.ice01) this.envState.ice01 = this.failIce01;
    const iceStallK = 1 - 0.35 * this.envState.ice01;
    this.stallFlag = !touching && (ev.stalled || (alpha > s.aStall * 0.92 * iceStallK && V > Math.max(8, s.stallSpeed * 0.35) && V < s.stallSpeed * (this.envFx?.stallSpeedFactor ?? 1) * Math.sqrt(m / s.mass) * 1.4)); // sem estol parado no solo/táxi lento
    if (!arcade && !touching && this.gForce > s.gLimit * 1.2) {
      this.applyDamage((this.gForce - s.gLimit * 1.2) * 6 * dt, null, "falha estrutural por excesso de G");
      if (this.crashed) return;
    }

    // ---- consequências do contato: toque, batida, arrasto no solo
    const gNow = groundHeight(this.pos.x, this.pos.z);
    const gs = Math.hypot(this.vel.x, this.vel.z);
    if (ev.touchdown) {
      // velocidades PRÉ-contato (flightModel captura antes dos subpassos
      // amortecerem): é isto que classifica a queda — nariz/cauda/barriga
      // e queda vertical com gs baixo entram igual, sem "fincar" inteiro
      const td = ev.touchdown;
      const { vy: vyImpact, lat } = td;
      const tdGs = td.gs;
      const surf = onRunwayNow || onFieldNow ? "paved" as const : "dirt" as const;
      const fuelKg = this.fuelKgNow();
      const soften = arcade ? 0.72 : 1; // arcade perdoa mais o toque
      if (isWater(this.pos.x, this.pos.z) && !onRunwayNow) {
        // água: splash enorme, sem explosão — suave boia e afunda devagar
        const r = classifyImpact({ normalSpeed: -vyImpact, tangentialSpeed: tdGs, surface: "water", contact: this.gearPos > 0.7 ? "gear" : "belly", belly: this.gearPos <= 0.7, fuelKg, span: s.span });
        this.applyImpact(r, r.cls === "leve" || r.cls === "moderado" ? "amerissagem forçada" : "queda na água");
        return;
      }
      const bellyLanding = this.gearLegsOn
        ? !GEAR_LEG_IDS.some((id) => this.gearLegs[id].locked && !this.gearLegs[id].collapsed)
        : !s.fixedGear && this.gearPos < 0.7;
      if (td.kind === "top") {
        // pouso de dorso: canopy/deriva cedem (flightModel), a classificação
        // decide o estrago — suave amassa e apoia de dorso, forte despedaça;
        // explosão continua só no catastrófico velocidade × combustível.
        const r = classifyImpact({
          normalSpeed: Math.max(-vyImpact, td.speed * 0.35) * soften, tangentialSpeed: tdGs,
          surface: surf, contact: "top", fuelKg, span: s.span,
        });
        if (r.cls !== "leve" && this.applyImpact(r, "pouso de dorso")) return;
        if (r.cls === "leve") {
          this.applyDamage(6 + td.speed * 1.1, null, "pouso de dorso");
          this.opts.onRadio("SISTEMA", "⚠ Pouso de dorso! Canopy/deriva amassados.", "system");
        }
        if (this.crashed) return;
      } else if (td.kind === "nose" || td.kind === "tail") {
        // queda de nariz/cauda (inclusive vertical, gs~0): a velocidade
        // total é o impacto frontal — despedaça/explode conforme energia
        const contact: ContactKind = td.kind;
        const r = classifyImpact({
          normalSpeed: td.speed * 0.92 * soften, tangentialSpeed: tdGs * 0.3,
          surface: surf, contact, fuelKg, span: s.span,
        });
        if (r.cls !== "leve" && this.applyImpact(r, td.kind === "nose" ? "impacto de nariz no solo" : "impacto de cauda no solo")) return;
        if (r.cls === "leve") this.applyDamage(4 + td.speed * 1.2, null, "toque de nariz/cauda no solo");
        if (this.crashed) return;
      } else if (bellyLanding || td.kind === "belly") {
        // barriga: vale em qualquer gs (queda vertical de barriga também)
        const r = classifyImpact({
          normalSpeed: Math.max(-vyImpact, tdGs > 12 ? 2 : 0) * soften, tangentialSpeed: tdGs,
          surface: surf, contact: "belly", belly: true, fuelKg, span: s.span,
        });
        if (this.applyImpact(r, bellyLanding ? "pouso de barriga — trem recolhido" : "impacto de barriga no solo")) return;
        if (bellyLanding && tdGs > 12) this.opts.onRadio("SISTEMA", "⚠ Pouso de barriga! Estrutura danificada.", "system");
      } else if (td.kind === "wingtip") {
        const side: ContactKind = td.side < 0 ? "wingtipL" : "wingtipR";
        const r = classifyImpact({
          normalSpeed: (-vyImpact + tdGs * 0.12) * soften, tangentialSpeed: tdGs,
          surface: surf, contact: side, fuelKg, span: s.span,
        });
        if (r.cls !== "leve" && this.applyImpact(r, "asa tocou o solo")) return;
        if (this.crashed) return;
      } else if (vyImpact < -(arcade ? 12 : 8.5) || lat > (arcade ? 18 : 13)) {
        // carga lateral extrema arranca o principal do lado da derrapagem
        const contact: ContactKind = lat > 13 ? (td.latSigned >= 0 ? "sideR" : "sideL") : "gear";
        if (this.gearLegsOn) {
          const hard = Math.max(0, -vyImpact - 4.2) * 0.09;
          this.hurtGearLeg("left", hard + (td.latSigned < 0 ? lat * 0.03 : 0), "pouso duro");
          this.hurtGearLeg("right", hard + (td.latSigned >= 0 ? lat * 0.03 : 0), "pouso duro");
          this.hurtGearLeg("nose", hard * 0.6, "pouso duro");
        }
        const r = classifyImpact({
          normalSpeed: Math.max(-vyImpact, lat * 0.7) * soften, tangentialSpeed: tdGs * 0.4,
          surface: surf, contact, fuelKg, span: s.span,
        });
        if (this.applyImpact(r, vyImpact < -(arcade ? 12 : 8.5)
          ? `pouso duro (${Math.round(-vyImpact * 196.85)} fpm)`
          : "trem de pouso arrancado por derrapagem lateral")) return;
      } else {
        if (vyImpact < -4.2) {
          this.applyDamage((-vyImpact - 4.2) * 9, null, "trem de pouso colapsou no toque");
          if (this.crashed) return;
          // saúde das pernas cai com o toque: pode colapsar sob o peso na
          // corrida/frenagem mesmo tendo travado (capacidade reduzida)
          const hard = (-vyImpact - 4.2) * 0.09;
          this.hurtGearLeg("left", hard, "pouso duro");
          this.hurtGearLeg("right", hard, "pouso duro");
          this.hurtGearLeg("nose", hard * 0.6, "pouso duro");
          this.opts.onRadio("SISTEMA", `Toque forte: ${Math.round(-vyImpact * 196.85)} fpm — trem danificado.`, "system");
        }
        if (lat > 7) {
          this.applyDamage((lat - 7) * 4, null, "carga lateral no trem");
          // o principal do lado da derrapagem leva a carga lateral
          this.hurtGearLeg(td.latSigned >= 0 ? "right" : "left", (lat - 7) * 0.05, "carga lateral no toque");
        }
        if (this.crashed) return;
      }
      // vapor e som SÓ no toque de um pouso de verdade (armado em voo)
      const realTouchdown = this.touchdownArmed && gs > 16;
      this.touchdownArmed = false;
      if (realTouchdown) this.audio?.playTouchdown(vyImpact, m, gs, this.cameraMode === "cockpit");
      if (realTouchdown) {
        const inten = clamp((-vyImpact) / 5.5, 0.12, 1) * clamp(gs / 55, 0.15, 1);
        const back = new THREE.Vector3(-fwd.x, 0, -fwd.z).normalize();
        const rgt = new THREE.Vector3(-back.z, 0, back.x);
        for (const gx of [-1, 1]) {
          const tp = this.pos.clone().addScaledVector(rgt, gx * Math.max(0.9, s.span * 0.09));
          tp.y = gNow + 0.25;
          this.fx.tireSmoke(tp, inten, back);
        }
      }
    }
    if (touching) {
      if ((!s.fixedGear && this.gearPos < 0.7 && !this.gearLegsOn) && gs > 12 && Math.abs(this.vel.y) > 1.5) {
        const r = classifyImpact({ normalSpeed: Math.abs(this.vel.y), tangentialSpeed: gs, surface: onRunwayNow || onFieldNow ? "paved" : "dirt", contact: "belly", belly: true, fuelKg: this.fuelKgNow(), span: s.span });
        if (this.applyImpact(r, "pouso de barriga — trem recolhido")) return;
      }
      if (!onFieldNow && !onRunwayNow && gs > 45) {
        // rolando no mato despedaça; voando contra o terreno (gs muito
        // alto) o termo frontal entra e pode explodir conforme combustível
        const r = classifyImpact({ normalSpeed: Math.abs(this.vel.y) + gs * 0.12 + Math.max(0, gs - 90) * 0.5, tangentialSpeed: gs, surface: "dirt", contact: "belly", belly: true, fuelKg: this.fuelKgNow(), span: s.span });
        if (this.applyImpact(r, "colisão com o terreno")) return;
      }
      // arrastar barriga/ponta de asa/cauda/nariz/dorso no solo: faísca +
      // dano progressivo (embicada sem bequilha e tombada sem principal
      // arrastam assim até parar — sem explodir por isso)
      if (ev.scrapeSpeed > 3) {
        this.scrapeSparkT -= dt;
        if (this.scrapeSparkT <= 0) {
          this.scrapeSparkT = 0.06;
          const at = this.pos.clone();
          at.y = gNow + 0.25;
          if (ev.noseContact) at.addScaledVector(fwd, s.length * 0.38);
          else if (ev.wingtipContact) at.addScaledVector(right, (this.omega.z >= 0 ? -1 : 1) * s.span * 0.42);
          this.fx.spark(at);
        }
      }
      if (ev.scrapeSpeed > 5) {
        this.applyDamage((ev.scrapeSpeed - 5) * 1.0 * dt, null,
          ev.topContact ? "dorso/canopy arrastando no solo"
          : ev.wingtipContact ? "ponta de asa arrastando no solo" : ev.tailContact ? "cauda arrastando no solo (tail strike)" : "fuselagem arrastando no solo");
        if (this.crashed) return;
      }
      if (ev.wingtipContact && gs > 26) {
        const euS = new THREE.Euler().setFromQuaternion(this.quat, "YXZ");
        const r = classifyImpact({ normalSpeed: gs * 0.18, tangentialSpeed: gs, surface: onRunwayNow || onFieldNow ? "paved" : "dirt", contact: euS.z > 0 ? "wingtipL" : "wingtipR", fuelKg: this.fuelKgNow(), span: s.span });
        if (this.applyImpact(r, "asa tocou o solo")) return;
      }
      // crateras de bomba na pista são obstáculos reais
      const cr = onRunwayNow && gs > 12 ? this.scars.craterNear(this.pos.x, this.pos.z, 3) : null;
      if (cr && now - this.lastCrater > 2500) {
        this.lastCrater = now;
        // Cratera/buraco na pista NÃO explode avião: quebra o trem, arrasta
        // nariz/barriga e, em velocidade muito alta, amassa até inutilizar.
        // (Antes: gs>75 classificava catastrófico e virava bola de fogo —
        // inclusive renascendo sobre cratera antiga e tentando decolar.)
        // a perna mais perto da cratera (no referencial do corpo) leva o golpe
        const craterLocal = new THREE.Vector3(cr.x - this.pos.x, 0, cr.z - this.pos.z)
          .applyQuaternion(this.quat.clone().invert());
        const craterLeg: GearLegId = craterLocal.z < -s.length * 0.12 ? "nose"
          : craterLocal.x < 0 ? "left" : "right";
        if (gs > 55) {
          const r = classifyImpact({ normalSpeed: Math.min(gs * 0.16, 16), tangentialSpeed: gs, surface: "paved", contact: "gear", fuelKg: this.fuelKgNow(), span: s.span });
          if (this.applyImpact(r, "trem destruído em cratera na pista")) return;
          if (this.gearLegsOn) this.hurtGearLeg(craterLeg, 1, "cratera na pista");
          else this.gearPos = Math.min(this.gearPos, 0.35); // trem colapsado: arrasta
        } else {
          this.applyDamage(6 + gs * 0.22, null, "rodas destruídas em cratera na pista");
          this.hurtGearLeg(craterLeg, 0.3 + gs * 0.008, "cratera na pista");
        }
        this.vel.y = Math.min(1.6, gs * 0.02);
        this.opts.onRadio("SISTEMA", "💥 Cratera na pista! Trem de pouso danificado.", "system");
        if (this.crashed) return;
      }
      if (this.brake && this.throttle < 0.05 && gs < 0.35) { this.vel.x = 0; this.vel.z = 0; }
    }
    this.wasTouching = touching;
    if (this.pos.y > gNow + gh + 0.6) this.touchdownArmed = true;
    if (!touching && !arcade) {
      const shed = stepOverspeed(this.overspeedSt, V / (s.maxSpeed * 0.98), dt, this.lostParts);
      if (this.overspeedSt.warning > 0.55 && now - this.lastOverspeedWarn > 4000) {
        this.lastOverspeedWarn = now;
        this.opts.onRadio("SISTEMA", "⚠ OVERSPEED — esforço estrutural crítico, reduza a velocidade!", "system");
      }
      if (shed) {
        this.detachPart(shed, "overspeed");
        this.hp -= this.hpMax * 0.12;
        if (this.hp <= 0) { this.crash("desintegração estrutural por overspeed"); return; }
      }
    } else if (touching) {
      this.overspeedSt.stress = Math.max(0, this.overspeedSt.stress - dt * 0.05);
      this.overspeedSt.warning = 0;
    }

    // ---- colisões com aeronaves, prédios e veículos
    this.collisions(now, dt);
    if (this.crashed) return;

    // ---- avisos
    if (this.stallFlag && now - this.lastWarn > 700) {
      this.lastWarn = now;
      this.blip(620, 0.18, 0.1);
    }
    this.lockTarget = s.loadout.missileIR > 0 ? this.weapons.findIRLock(this.pos, fwd) : null;
    if (this.lockTarget && this.weapon === "missileIR" && now - this.lastLockTone > 420) {
      this.lastLockTone = now;
      this.blip(1150, 0.09, 0.06, "sine");
    }
    const tw = this.weapons.warning;
    if (tw) {
      const iv = tw.kind === "lock" ? 1100 : Math.max(110, Math.min(800, tw.dist / 6));
      if (now - this.lastThreatBeep > iv) {
        this.lastThreatBeep = now;
        this.blip(tw.kind === "radar" ? 1300 : tw.kind === "ir" ? 1750 : 900, 0.08, 0.1, "square");
      }
    }

    // ---- canhão, armas e contramedidas
    this.cannonT -= dt;
    this.fireT -= dt;
    if (k.has("Space") || this.mouseFire || this.virtualFire) {
      if (this.weapon === "cannon" && this.ammo.cannon > 0 && this.cannonT <= 0) {
        const a10 = s.id === "a10";
        this.cannonT = 1 / (a10 ? 32 : 16);
        for (let i = 0; i < (a10 ? 2 : 1) && this.ammo.cannon > 0; i++) {
          this.ammo.cannon--;
          this.opts.onEvent?.("shot", { weapon: "cannon" });
          this.weapons.fireCannon(this.mountWorld("cannon", 0) ?? this.pos.clone().addScaledVector(fwd, s.length * 0.48), fwd, this.vel, a10 ? 0.011 : 0.005, WEAPON_DMG[s.id] ?? 16);
        }
        this.audio?.playCannon(a10);
      } else if (this.weapon !== "cannon") this.fireOnce();
    }
    this.dispenseCM(dt);

    // ---- zona de controle
    const distField = Math.hypot(this.pos.x - this.layout.active.cx, this.pos.z - this.layout.active.cz);
    this.airspaceWarning = !contactNow && distField < 9000 && !this.clearance.airspace && !this.clearance.takeoff;
    if (this.airspaceWarning && now - this.lastViolation > 25000) {
      this.lastViolation = now;
      this.opts.onRadio(`TORRE ${this.opts.airport.atcName.toUpperCase()}`, `${this.opts.callsign}, aeronave sem autorização na zona de controle! Identifique-se e solicite decolagem ou entrada na zona.`, "atc");
    }

    // ---- reabastecer / rearmar / reparar no pátio
    // em guerra declarada nem a equipe de solo recompõe a aeronave:
    // nenhum dano se recupera até o cessar-fogo (*)
    if (!this.warDeclared && contactNow && this.vel.length() < 1 && this.brake && this.pos.distanceTo(this.layout.apron) < 420) {
      this.repairT += dt;
      if (this.repairT >= 4) {
        this.repairT = 0;
        if (this.hp < this.hpMax || this.fuel < 0.99 || JSON.stringify(this.ammo) !== JSON.stringify(s.loadout) || this.cm.flare < s.cm.flare || this.cm.chaff < s.cm.chaff) {
          this.hp = this.hpMax;
          this.restoreParts();
          this.fuel = 1;
          this.ammo = { ...s.loadout };
          this.cm = { ...s.cm };
          this.opts.onRadio("SISTEMA", "🔧 Equipe de solo: aeronave reabastecida, rearmada (flares/chaff incluídos) e reparada.", "system");
        }
      }
    } else this.repairT = 0;

    // ---- efeitos visuais da aeronave (compressão real do amortecedor e painéis de spoiler)
    const mdl = this.model;
    mdl.group.position.copy(this.pos); // compressão já está na física (CG afunda)
    mdl.group.quaternion.copy(this.quat);
    if (this.gearLegsOn && mdl.gearLegs) {
      // visual por perna: cada uma na sua posição (colapsada dobra/some,
      // sem trava fica quase embaixo, emperrada fica onde parou)
      mdl.gear.visible = true;
      mdl.gear.scale.y = 1;
      const lostByLeg: Record<GearLegId, PartId> = { nose: "gearNose", left: "gearL", right: "gearR" };
      for (const id of GEAR_LEG_IDS) {
        const g = mdl.gearLegs[id];
        const l = this.gearLegs[id];
        g.visible = l.pos > 0.03 && !this.lostParts.has(lostByLeg[id]);
        g.scale.y = Math.max(0.01, l.pos * (1 - this.gearCompression * 0.35));
      }
    } else {
      mdl.gear.visible = this.gearPos > 0.03
        && !this.lostParts.has("gearL") && !this.lostParts.has("gearR") && !this.lostParts.has("gearNose");
      mdl.gear.scale.y = Math.max(0.01, this.gearPos * (1 - this.gearCompression * 0.35));
    }
    for (const spPanel of mdl.spoilers) spPanel.rotation.x = this.spoilerPos * 1.02;
    for (const sp of this.landLights) {
      const aim = sp.userData.aim as { position: THREE.Vector3; direction: THREE.Vector3; kind?: string; mode?: string } | undefined;
      if (aim) {
        // feixe/iluminação acompanha o ponto vinculado (ex.: trem recolhendo)
        sp.position.copy(aim.position);
        if ((sp as THREE.SpotLight).isSpotLight) {
          (sp as THREE.SpotLight).target.position.copy(aim.position).addScaledVector(aim.direction, 500);
        }
      }
      const kind = (aim?.kind ?? "landing") as AircraftLightKind;
      const gate = kind === "nav" ? this.lights.nav
        : kind === "beacon" ? this.lights.beacon && beaconOnAt(now)
        : kind === "strobe" ? this.lights.strobe && strobeOnAt(now)
        : kind === "cockpit" ? this.lights.cockpit
        // pouso/táxi: apaga com o trem recolhido, volta ao baixar (se o interruptor estiver ligado)
        : gearGatedLightOn(kind, this.lights.landing, this.gearPos, s.fixedGear);
      const base = aim?.mode === "omni" ? 420 : 2600;
      sp.intensity = gate ? base * this.lightBrightness * ((sp.userData.lightIntensity as number | undefined) ?? 1) : 0;
    }
    for (const g of mdl.ab) {
      g.visible = ab;
      if (ab) g.scale.set(1, 1, 0.75 + Math.random() * 0.45);
    }
    for (const n of mdl.nozzleGlow) (n.material as THREE.MeshBasicMaterial).opacity = (0.1 + this.eng * 0.55) * clamp(this.rpm / 0.18, 0, 1);
    this.abLight.intensity = ab ? 900 + Math.random() * 300 : 0;
    if (mdl.prop) mdl.prop.rotation.z += dt * this.rpm * 78; // hélice para com o motor desligado
    if (mdl.propDisc) (mdl.propDisc.material as THREE.MeshBasicMaterial).opacity = this.rpm > 0.3 ? 0.13 : 0;
    // ---- luzes externas (nav / beacon / strobe / pouso-táxi)
    for (const n of mdl.nav) n.visible = this.lights.nav;
    for (const b of mdl.beacons) b.visible = this.lights.beacon && beaconOnAt(now);
    const strobeOn = this.lights.strobe && strobeOnAt(now);
    for (const st of mdl.strobes) st.visible = strobeOn;
    for (const l of mdl.landing) {
      const kind = (l.userData.lightKind ?? "landing") as AircraftLightKind;
      l.visible = gearGatedLightOn(kind, this.lights.landing, this.gearPos, s.fixedGear);
    }
    // luz do cockpit (L): ponto(s) configurado(s) ou padrão; lente acompanha
    for (const pl of this.cockpitPointLights) {
      const pt = pl.userData.cockpitPoint as { position: THREE.Vector3 } | undefined;
      if (pt) pl.position.copy(pt.position);
      pl.intensity = this.lights.cockpit ? 14 * this.lightBrightness * ((pl.userData.cockpitIntensity as number | undefined) ?? 1) : 0;
    }
    if (mdl.cockpitLens) for (const lens of mdl.cockpitLens) lens.visible = this.lights.cockpit;
    // ---- efeitos calculados (etapa 3): ambiente real no nível do voo —
    // temperatura/umidade/pressão da meteorologia transportadas p/ a
    // altitude — alimenta a condensação pelo ponto de orvalho (abaixo) e
    // a exaustão dinâmica (mais abaixo). Conta barata, poucos parâmetros
    // por quadro; toggle desligado = constantes clássicas nos dois.
    const condAmbient = ambientAtAltitude({
      surfaceTempC: this.wx.tempC, surfaceRh01: this.wx.humidity / 100,
      heightAboveSurfaceM: Math.max(0, agl), ambientTempC: atm.tK - 273.15,
      ambientPressureHpa: (rho * 287.05 * atm.tK) / 100,
    });
    const condFx = this.calculatedEffectsOn
      ? condensationStrengths({ gForce: this.gForce, alphaRad: alpha, mach, speedMs: V, ambient: condAmbient })
      : null;
    // cone de vapor de compressão perto de Mach 1 + névoa sobre a asa/
    // fuselagem em curva forte (novo): os dois pelo ponto de orvalho —
    // dia seco não aparece nenhum; desligado, volta ao vaporConeStrength
    // clássico (umidade manda na força) e sem névoa.
    {
      const vk = (condFx ? condFx.vaporCone : vaporConeStrength(mach, this.wx.humidity / 100)) * (contactNow ? 0 : 1);
      const mist = condFx && !contactNow ? condFx.wingMist : 0;
      for (let i = 0; i < this.vaporCones.length; i++) {
        const vc = this.vaporCones[i];
        const veil = i === 0 ? Math.max(vk, mist * 0.8) : vk; // névoa só no véu principal (asa/fuselagem)
        vc.visible = veil > 0.03;
        if (vc.visible) {
          (vc.material as THREE.MeshBasicMaterial).opacity = i === 0 ? Math.max(vk * 0.5, mist * 0.34) : vk * 0.62;
          const sc = 0.75 + veil * 0.55;
          vc.scale.set(sc, sc, 0.8 + veil * 0.7);
        }
      }
    }
    mdl.stores.bomb.forEach((o, j) => (o.visible = j < this.ammo.bomb));
    mdl.stores.missileIR.forEach((o, j) => (o.visible = j < this.ammo.missileIR));
    mdl.stores.missileRAD.forEach((o, j) => (o.visible = j < this.ammo.missileRAD));
    // GLB importado: superfícies/trem/motor seguem os MESMOS estados do motor de voo
    this.imported?.update(dt, {
      rollIn: this.ctl.roll, pitchIn: this.ctl.pitch, yawIn: this.ctl.yaw, flaps: this.flaps,
      spoilerPos: this.spoilerPos, gearPos: this.gearPos, gearDown: this.gearDown(), eng: ab ? 1 : Math.min(this.eng, 0.89),
      gearLegPos: this.gearLegsOn
        ? { nose: this.gearLegs.nose.pos, left: this.gearLegs.left.pos, right: this.gearLegs.right.pos }
        : undefined,
      // métricas p/ vínculos elemento↔métrica do Inspector (manche/manete/
      // instrumentos); mistura/afogador/passo ainda sem fonte = repouso
      metrics: {
        throttleLever: this.throttle, n1: this.rpm, propRpm: this.rpm,
        airspeedKt: V * 1.94384, altitudeFt: this.pos.y * 3.28084,
        headingDeg: ((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360,
        verticalSpeedFpm: this.vel.y * 196.85, gForce: this.gForce,
        fuelFrac: this.fuel, aoaDeg: (alpha * 180) / Math.PI,
      },
    });

    // condensação nas pontas das asas: linha branca contínua (sem bolotinhas).
    // Calculada: sucção por G/alfa/Mach esfria o ar; cruzou o orvalho,
    // condensa (dia seco = nada, nem a 7G). Desligado: clássico G>3,2/alfa.
    {
      const gStr = THREE.MathUtils.clamp((this.gForce - 3.2) / 4.5, 0, 1);
      const aStr = Math.abs(alpha) > 0.2 && V > 90 ? 0.7 : 0;
      const str = contactNow ? 0 : condFx ? condFx.wingtip : Math.max(gStr, aStr);
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(mdl.group.quaternion);
      mdl.wingtips.forEach((wt, i) => {
        this.fx.condensation(i, str > 0 ? mdl.group.localToWorld(wt.clone()) : null, up, str);
      });
    }
    // ---- exaustão: rastro marrom contínuo de queima + estado do heat haze.
    // Potência 0..~1.3 (marcha lenta já tremula/deixa rastro leve; pós-combustão reforça).
    {
      const power = clamp((this.rpm - 0.04) / 0.96, 0, 1) * (0.3 + 0.7 * Math.max(this.eng, this.rpm > 0.1 ? 0.12 : 0)) + (ab ? 0.35 : 0);
      const thrustF = clamp(s.thrust / 110000, 0.2, 1.7); // turbina maior = rastro maior/mais denso
      const exList = (mdl.exhausts.length ? mdl.exhausts : [new THREE.Vector3(0, 0, s.length * 0.5)]).slice(0, 4);
      const upV = new THREE.Vector3(0, 1, 0).applyQuaternion(mdl.group.quaternion);
      const rightV = new THREE.Vector3(1, 0, 0).applyQuaternion(mdl.group.quaternion);
      const spacing = clamp(V * 0.07, 1.6, 16);
      const str = this.engineOn && this.rpm > 0.05 ? clamp(power, 0, 1.25) * thrustF : 0;
      exList.forEach((ex, i) => {
        const head = str > 0.02 ? mdl.group.localToWorld(ex.clone()) : null;
        const jetVel = fwd.clone().multiplyScalar(-Math.min(55, V * 0.3)).add(new THREE.Vector3(0, -1, 0));
        this.fx.exhaustTrail(i * 2, head, upV, str * 0.62, spacing, 0.7 + thrustF * 0.45, jetVel);
        this.fx.exhaustTrail(i * 2 + 1, head, rightV, str * 0.62, spacing, 0.7 + thrustF * 0.45, jetVel);
      });
      if (this.calculatedEffectsOn) {
        // exaustão dinâmica: temperatura por classe/regime, pluma misturando
        // com o ar ambiente real, refração pelo contraste de densidade —
        // poucos parâmetros por quadro p/ o mesmo passe de heat haze.
        const plume = exhaustPlume({
          engineOn: this.engineOn, rpm: this.rpm, eng: this.eng, afterburnerActive: ab,
          propeller: s.propeller, afterburner: s.afterburner, spanM: s.span,
          thrustN: s.thrust, exhaustCount: exList.length,
          ambient: condAmbient, rhoKgM3: rho,
        });
        this.heat.strength = plume.strength;
        this.heat.length = plume.lengthM;
        this.heat.radius = plume.radiusM;
        this.heat.radiusEnd = plume.radiusEndM;
        this.heat.peakFrac = plume.peakFrac;
        this.heat.decay = plume.decay;
        this.heat.speedScale = plume.speedScale;
      } else {
        // constantes clássicas (A/B): força/comprimento/raio só pela potência
        this.heat.strength = this.engineOn && this.rpm > 0.05 ? clamp(0.22 + power * 0.75, 0, 1.05) : 0;
        this.heat.length = (3.2 + 3.4 * clamp(power, 0, 1) + (ab ? 2.4 : 0)) * (0.85 + thrustF * 0.2);
        this.heat.radius = 0.22 + s.span * 0.011 + thrustF * 0.07;
        this.heat.radiusEnd = this.heat.radius * 2.2;
        this.heat.peakFrac = -1; // perfil clássico no shader
        this.heat.decay = 1.6;
        this.heat.speedScale = 1;
      }

      // ---- poeira do solo: o JATO da exaustão batendo no chão (direção do
      // empuxo x altura — nariz p/ cima/guinando perto do solo aponta o jato
      // p/ baixo e levanta MUITA poeira) + pressão aerodinâmica das asas.
      // Nuvem marrom que fica suspensa e dissipa devagar (vida longa no fx).
      // Terra/grama/areia: muita; asfalto: menos, mas perceptível na corrida
      // (antes surfF=0,03 na pista + taxa baixa = invisível, reclamação dele).
      const aglGear = this.pos.y - gh - groundY;
      if (aglGear < 42 && this.rpm > 0.05 && !isWater(this.pos.x, this.pos.z)) {
        const surf = this.surfaceAt(this.pos.x, this.pos.z);
        const surfF = surf === "asphalt" ? 0.38 : surf === "sand" ? 1.7 : surf === "grass" ? 1.15 : 1.45;
        const liftF = clamp(Ln / Math.max(1, m * 9.81), 0, 1.4);
        const wingF = liftF * clamp(V / 60, 0, 1);
        // jato: potência x proximidade; exaustão apontando p/ baixo reforça
        const jetDown = clamp(-fwd.y, 0, 0.8); // nariz p/ cima => jato p/ baixo
        const jetF = clamp(power, 0, 1.35) * Math.exp(-Math.max(0, aglGear) / 15) * (1 + jetDown * 2.2);
        const prox = Math.pow(clamp(1 - Math.max(0, aglGear) / 42, 0, 1), 1.1);
        const inten = surfF * prox * clamp(jetF * 1.15 + wingF * 0.8, 0, 1.9);
        if (inten > 0.03) {
          this.dustAcc += dt * inten * 85;
          const back = fwd.clone().multiplyScalar(-1);
          const backFlat = new THREE.Vector3(back.x, 0, back.z).normalize();
          while (this.dustAcc >= 1) {
            this.dustAcc -= 1;
            const lat = (Math.random() - 0.5) * s.span * 0.95;
            // nasce atrás, onde o jato/pressão atinge o solo
            const px = this.pos.x + right.x * lat + backFlat.x * (s.length * 0.32 + Math.random() * 9);
            const pz = this.pos.z + right.z * lat + backFlat.z * (s.length * 0.32 + Math.random() * 9);
            const gy = groundHeight(px, pz);
            const jet = 7 + 26 * clamp(power, 0, 1.25) * (1 + jetDown);
            this.fx.groundDust(
              new THREE.Vector3(px, gy + 0.35 + Math.random() * 1.1, pz),
              new THREE.Vector3(
                backFlat.x * jet + right.x * Math.sign(lat || 1) * (2.5 + wingF * 6),
                0,
                backFlat.z * jet + right.z * Math.sign(lat || 1) * (2.5 + wingF * 6)),
              clamp(inten, 0, 1.6)
            );
          }
        } else this.dustAcc = 0;
      } else this.dustAcc = 0;
    }
    // fumaça de dano geral: fita contínua atrás da turbina (sem
    // bolotinhas), mesma advecção da esteira
    {
      const upS = new THREE.Vector3(0, 1, 0).applyQuaternion(mdl.group.quaternion);
      const rightS = new THREE.Vector3(1, 0, 0).applyQuaternion(mdl.group.quaternion);
      const jetVel = fwd.clone().multiplyScalar(-Math.min(55, V * 0.32)).add(new THREE.Vector3(0, -2, 0));
      (mdl.exhausts.length ? mdl.exhausts : [new THREE.Vector3(0, 0, s.length * 0.5)])
        .slice(0, 4).forEach((ex, i) => {
          const p = hpFrac < 0.6 ? mdl.group.localToWorld(ex.clone()) : null;
          this.fx.damageTrail(`hp-smoke-${i}`, p, upS, rightS,
            hpFrac < 0.6 ? Math.min(1, 0.45 + (0.6 - hpFrac)) : 0,
            { color: [0.12, 0.11, 0.1], alpha: 0.78, width0: 0.7, width1: 8.5, lifeS: 5 },
            jetVel);
        });
      // chama contínua atrás da turbina quando o dano é grave;
      // depois de poucos metros, só a fumaça contínua acima
      (mdl.exhausts.length ? mdl.exhausts : [new THREE.Vector3(0, 0, s.length * 0.5)])
        .slice(0, 4).forEach((ex, i) => {
          const flameVel = jetVel.clone();
          const fl = flameVel.length();
          if (fl > 14) flameVel.multiplyScalar(14 / fl);
          flameVel.y += 1.6;
          this.fx.damageFlame(`hp-flame-${i}`,
            hpFrac < 0.3 ? mdl.group.localToWorld(ex.clone()) : null,
            upS, rightS, hpFrac < 0.3 ? Math.min(1, 0.5 + (0.3 - hpFrac) * 1.6) : 0,
            1.7, flameVel);
        });
    }

    // ---- áudio realista (atualizado também quando acompanhando voo ADS-B)
    if (this.audio) {
      const followed = this.followHex ? this.live?.getFollowView(this.followHex) : null;
      if (followed) {
        const fFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(followed.quat);
        const fAgl = Math.max(0, followed.pos.y - groundHeight(followed.pos.x, followed.pos.z));
        this.audio.update({
          eng: followed.info.onGround ? 0.25 : 0.72,
          ab: false,
          speed: followed.vel.length(),
          alpha: 0.04,
          agl: fAgl,
          gearPos: followed.info.onGround ? 1 : 0,
          spoilerPos: 0,
          gForce: 1,
          inCloud: 0,
          cockpit: false,
          srcPos: followed.pos,
          srcVel: followed.vel,
          srcFwd: fFwd,
          camPos: this.camera.position,
          camVel: this.camVel,
          followingExternal: true,
          coneGain: this.coneGainFor(followed.pos, followed.vel),
          rainMmH: this.wx.precip, hail: this.wx.hail ?? 0,
          humidity01: this.wx.humidity / 100, tempC: this.wx.tempC,
          ambientWindMs: this.wx.windMs, turbulence: this.wx.turbulence ?? 0,
          isJetOverride: followed.isJet,
          engineDead: false, // fonte é o voo acompanhado, vivo
          rollSpeed: followed.info.onGround ? Math.hypot(followed.vel.x, followed.vel.z) : 0,
          rollSurface: this.surfaceAt(followed.pos.x, followed.pos.z),
        });
      } else {
        this.audio.update({
          eng: this.rpm,
          ab,
          speed: V,
          alpha,
          agl,
          gearPos: this.gearPos,
          spoilerPos: this.spoilerPos,
          gForce: contactNow ? 1 : this.gForce,
          inCloud: this.inCloud,
          cockpit: this.cameraMode === "cockpit",
          srcPos: this.pos,
          srcVel: this.vel,
          srcFwd: fwd,
          camPos: this.camera.position,
          camVel: this.camVel,
          // rolagem do pneu: só apoiado no solo com trem baixado; pavimento
          // pela mesma heurística da poeira (pista/pátio x terra/grama)
          coneGain: this.cameraMode === "cockpit" ? 1 : this.coneGainFor(this.pos, this.vel),
          rainMmH: this.wx.precip, hail: this.wx.hail ?? 0,
          humidity01: this.wx.humidity / 100, tempC: this.wx.tempC,
          ambientWindMs: this.wx.windMs, turbulence: this.wx.turbulence ?? 0,
          canopyOpen01: this.canopyPos = Math.max(0, Math.min(1,
            this.canopyPos + ((this.canopyOpen ? 1 : 0) - this.canopyPos) * 0.04)),
          towerView: this.cameraMode === "tower",
          engineDead: this.crashed,
          rollSpeed: contactNow && this.gearPos > 0.5 && !this.crashed ? Math.hypot(this.vel.x, this.vel.z) : 0,
          rollSurface: this.surfaceAt(this.pos.x, this.pos.z),
        });
      }
    }
  }

  /**
   * Superfície sob um ponto, p/ som de rolagem e poeira. O cenário não tem
   * mapa de cobertura do solo (satélite/procedural sem landcover), então é
   * heurística com o que ele sabe: pista/pátio = asfalto; platô do
   * aeródromo = gramado; margem de água/praia baixa = areia; resto = terra.
   */
  private surfaceAt(x: number, z: number): RollSurface {
    if (insideRunway(this.layout, x, z, 14)) return "asphalt";
    const apron = this.layout.apron;
    if (Math.hypot(x - apron.x, z - apron.z) < 260) return "asphalt"; // pátio de concreto
    const fw = this.terrain.flatWeight(x, z);
    if (fw > 0.55) return "grass"; // gramado do aeródromo ao redor da pista
    // areia: perto da água (praia/margem de lago) e baixo
    const h = groundHeight(x, z);
    if (h < 14) {
      for (const [ox, oz] of [[90, 0], [-90, 0], [0, 90], [0, -90], [64, 64], [-64, -64]] as const) {
        if (this.terrain.isWaterRaw(x + ox, z + oz)) return "sand";
      }
    }
    if (fw > 0.18) return "grass";
    return "dirt";
  }

  /** Audibilidade 0..1 de uma fonte pelo cone de Mach até a câmera. */
  private coneGainFor(srcPos: THREE.Vector3, srcVel: THREE.Vector3): number {
    const speed = srcVel.length();
    const atm = airDensity(srcPos.y + this.opts.airport.elevM, this.opts.airport.elevM, this.wx);
    const mach = speed / atm.a;
    if (mach <= 1) return 1;
    const rel = this.labelTmp.copy(this.camera.position).sub(srcPos);
    return machConeAudible(mach, rel, srcVel) ? 1 : 0;
  }

  /**
   * Boom sônico: fonte supersônica passando pelo ouvinte (câmera) dispara o
   * pá-pá com atraso distância/343. Vale p/ o jogador (torre/flyby/externa),
   * remotos, tráfego IA e ADS-B — quem estiver supersônico.
   */
  private trackBoom(key: string, srcPos: THREE.Vector3, srcVel: THREE.Vector3, nowMs: number) {
    const speed = srcVel.length();
    if (speed < 300) { this.boomTrack.delete(key); return; }
    const atm = airDensity(srcPos.y + this.opts.airport.elevM, this.opts.airport.elevM, this.wx);
    const mach = speed / atm.a;
    if (mach <= 1.04) { this.boomTrack.delete(key); return; }
    const rel = this.labelTmp.copy(this.camera.position).sub(srcPos);
    const dist = rel.length();
    if (dist > 9000) { this.boomTrack.delete(key); return; }
    const ahead = rel.dot(srcVel) > 0; // ouvinte à frente da aeronave
    const tr = this.boomTrack.get(key);
    // anti-pipoco (bug 31/12, ADS-B): exige aproximação sustentada e
    // cooldown longo por contato + global — jitter de track/velocidade
    // do feed não vira salva de pá-pá (shouldBoom, soundField.ts)
    if (tr && shouldBoom({
      wasAhead: tr.ahead, ahead, aheadForMs: nowMs - tr.aheadSince,
      nowMs, lastBoomAtMs: tr.lastBoomAt, lastGlobalBoomAtMs: this.lastBoomGlobalAt,
      mach, distM: dist,
    }) && this.cameraMode !== "cockpit") {
      this.initAudio();
      this.audio?.sonicBoom(dist, mach, boomDelaySec(dist));
      tr.lastBoomAt = nowMs;
      this.lastBoomGlobalAt = nowMs;
    }
    this.boomTrack.set(key, {
      ahead,
      aheadSince: ahead && tr?.ahead ? tr.aheadSince : nowMs,
      lastBoomAt: tr?.lastBoomAt ?? 0,
      seenAt: nowMs,
    });
  }

  private updateBooms(nowMs: number) {
    if (!this.audio) return;
    this.trackBoom("self", this.pos, this.vel, nowMs);
    for (const [id, r] of this.remotes) {
      if (r.alive) this.trackBoom(`remote-${id}`, r.model.group.position, new THREE.Vector3(r.st.vx, r.st.vy, r.st.vz), nowMs);
    }
    for (const p of this.traffic.planes) if (p.state === "ok" && this.npcActive(p)) this.trackBoom(p.id, p.pos, p.vel, nowMs);
    for (const c of this.live.contacts()) this.trackBoom(`adsb-${c.hex}`, c.pos, c.vel, nowMs);
    if (this.boomTrack.size > 100) {
      for (const [k, v] of this.boomTrack) if (nowMs - v.seenAt > 30000) this.boomTrack.delete(k);
    }
  }

  /** Pan estéreo de um ponto do mundo em relação à câmera. */
  private panFor(point: THREE.Vector3): number {
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const dir = point.clone().sub(this.camera.position);
    if (dir.lengthSq() < 1) return 0;
    return clamp(dir.normalize().dot(right) * 1.15, -0.92, 0.92);
  }

  private classKeyFor(spec: AircraftSpec): string {
    // perfil de som por modelo/turbina (Laboratório de Áudio pode trocar)
    return profileForAircraft(loadAudioLab(), spec).classKey;
  }

  /**
   * Som das outras aeronaves (Frente 5): coleta NPC do circuito,
   * multiplayer e ADS-B (menos o acompanhado, que já é a fonte
   * principal) e entrega ao pool de emissores do FlightAudio, que
   * escolhe as mais audíveis. Toque (flare→rollout, ADS-B
   * voo→solo) soa de fora com atraso distância/343; reverso e regime
   * vêm da fase (NPC) ou da leitura física (velocidade vertical /
   * aceleração) de quem não reporta manete.
   */
  private updateOtherAircraftSound(nowMs: number) {
    if (!this.audio) return;
    if (!this.otherAircraftSoundOn) return;
    // mesma cadência do pool de emissores (0,09 s): toque/reverso são
    // detectados na coleta seguinte, no máximo 90 ms depois
    if (nowMs - this.otherSoundLastAt < 90) return;
    this.otherSoundLastAt = nowMs;
    const list: EmitterParams[] = [];
    const groundPhases = ["hold", "lineup", "takeoff", "rollout", "exit", "taxiback"];
    const accelOf = (id: string, speed: number) => {
      const prev = this.emitterPrev.get(id);
      if (!prev) return 0;
      const dt = Math.max(0.05, (nowMs - prev.t) / 1000);
      return clamp((speed - prev.speed) / dt, -6, 6);
    };
    const touchdown = (id: string, pos: THREE.Vector3, intensity: number) => {
      this.audio?.playExternalTouchdown({
        pan: this.panFor(pos),
        distM: this.camera.position.distanceTo(pos),
        intensity,
      });
      void id;
    };
    // reverso por envelope desde o toque: bem alto 5–10 s e para
    const revEnv = (id: string, massKg: number, speed: number, fallback: number) => {
      const tdT = this.emitterPrev.get(id)?.tdT ?? 0;
      if (!tdT) return fallback;
      const large01 = clamp((massKg - 12000) / 70000, 0, 1);
      return Math.max(fallback * 0.4, reverseEnvelope((nowMs - tdT) / 1000, speed, large01));
    };

    if (this.traffic) {
      for (const p of this.traffic.planes) {
        if (p.state !== "ok" || !this.npcActive(p)) continue;
        const phase = p.wps[p.wpIndex].phase;
        const { eng01, reverse01 } = this.npcPhysicsOn
          ? { eng01: p.eng, reverse01: phase === "rollout" && p.vel.length() > 20 ? 0.7 : 0 }
          : phaseEngine01(phase);
        const prev = this.emitterPrev.get(p.id);
        let tdT = prev?.tdT ?? 0;
        if (prev && (prev.phase === "flare" || prev.phase === "final") && phase === "rollout") {
          touchdown(p.id, p.pos, clamp(p.spec.mass / 30000, 0.35, 1));
          tdT = nowMs;
        }
        if (phase === "takeoff" || phase === "climb") tdT = 0;
        const speed = p.vel.length();
        this.emitterPrev.set(p.id, { speed, onGround: groundPhases.includes(phase), phase, t: nowMs, tdT });
        list.push({
          id: p.id, label: p.callsign, pos: p.pos, vel: p.vel,
          fwd: new THREE.Vector3(0, 0, -1).applyQuaternion(p.quat),
          eng01: Math.max(eng01, revEnv(p.id, p.spec.mass, speed, reverse01) * 0.9),
          reverse01: p.spec.propeller ? 0 : revEnv(p.id, p.spec.mass, speed, reverse01), propeller: p.spec.propeller,
          thrustN: p.spec.thrust, onGround: groundPhases.includes(phase),
          coneGain: this.coneGainFor(p.pos, p.vel),
          classKey: this.classKeyFor(p.spec),
        });
      }
    }

    for (const r of this.remotes.values()) {
      if (!r.alive) continue;
      const pos = r.model.group.position;
      const vel = new THREE.Vector3(r.st.vx, r.st.vy, r.st.vz);
      const agl = pos.y - groundHeight(pos.x, pos.z);
      const onGround = agl < r.spec.gearHeight + 2.5;
      const id = `mp-${r.st.id}`;
      const prev = this.emitterPrev.get(id);
      let tdT = prev?.tdT ?? 0;
      if (prev && !prev.onGround && onGround && r.st.speed > 22) {
        touchdown(id, pos, clamp(r.spec.mass / 30000, 0.35, 1));
        tdT = nowMs;
      }
      if (!onGround) tdT = 0;
      const inferred = inferEngine01({
        onGround, speedMs: r.st.speed, vsMs: vel.y,
        accelMs2: accelOf(id, r.st.speed), propeller: r.spec.propeller,
      });
      this.emitterPrev.set(id, { speed: r.st.speed, onGround, phase: "", t: nowMs, tdT });
      list.push({
        id, label: r.st.callsign, pos, vel,
        fwd: new THREE.Vector3(0, 0, -1).applyQuaternion(r.model.group.quaternion),
        eng01: onGround ? inferred.eng01 : Math.max(inferred.eng01, r.st.speed > 240 ? 0.85 : 0.55),
        afterburner: r.spec.afterburner && r.st.speed > 320,
        reverse01: r.spec.propeller ? 0 : revEnv(id, r.spec.mass, r.st.speed, inferred.reverse01), propeller: r.spec.propeller,
        thrustN: r.spec.thrust, onGround,
        coneGain: this.coneGainFor(pos, vel),
        classKey: this.classKeyFor(r.spec),
      });
    }

    if (this.live) {
      for (const c of this.live.contacts()) {
        if (c.hex === this.followHex) continue; // acompanhado já é a fonte principal
        const spec = byId(c.specId);
        const id = `adsb-${c.hex}`;
        const speed = c.vel.length();
        const prev = this.emitterPrev.get(id);
        let tdT = prev?.tdT ?? 0;
        if (prev && !prev.onGround && c.onGround && speed > 22) {
          touchdown(id, c.pos, clamp((spec.mass * Math.pow(c.specScale, 3)) / 60000, 0.35, 1));
          tdT = nowMs;
        }
        if (!c.onGround) tdT = 0;
        const inferred = inferEngine01({
          onGround: c.onGround, speedMs: speed, vsMs: 0,
          accelMs2: accelOf(id, speed), propeller: spec.propeller,
        });
        this.emitterPrev.set(id, { speed, onGround: c.onGround, phase: "", t: nowMs, tdT });
        list.push({
          id, label: c.cs, pos: c.pos, vel: c.vel,
          fwd: new THREE.Vector3(0, 0, -1).applyQuaternion(c.quat),
          eng01: Math.max(inferred.eng01, revEnv(id, spec.mass * Math.pow(c.specScale, 3), speed, inferred.reverse01) * 0.9),
          reverse01: spec.propeller ? 0 : revEnv(id, spec.mass * Math.pow(c.specScale, 3), speed, inferred.reverse01),
          propeller: spec.propeller,
          thrustN: spec.thrust * Math.pow(c.specScale, 2.5),
          onGround: c.onGround,
          coneGain: this.coneGainFor(c.pos, c.vel),
          classKey: this.classKeyFor(spec),
        });
      }
    }
    if (this.emitterPrev.size > 400) this.emitterPrev.clear();

    this.audio.updateEmitters(list, {
      pos: this.camera.position,
      vel: this.camVel,
      fwd: new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion),
      right: new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion),
      tempC: this.wx.tempC,
      rh01: this.wx.humidity / 100,
      muffle01: this.cameraMode === "cockpit" ? 0.55 : 1,
    });
  }

  /**
   * Raios: descarga nasce numa célula CB (ou perto, se não houver), nuvens
   * acendem em sequência conforme a origem se dispersa (envelope de pulsos)
   * e o trovão chega atrasado pela distância/343.
   */
  private updateLightning(dt: number) {
    const perMin = this.wx.lightningPerMin ?? (this.wx.thunder ? 4 : 0);
    const active = perMin > 0 && this.wx.thunder;
    if (active && this.lightning.t < 0) {
      this.lightning.nextIn -= dt * (this.inCB && this.inCloud > 0.35 ? 2.2 : 1);
      if (this.lightning.nextIn <= 0) {
        const cells = this.world.clouds.stormCells();
        const near = cells.filter((c) => Math.hypot(c.x - this.pos.x, c.z - this.pos.z) < 16000);
        if (near.length) {
          const c = near[(Math.random() * near.length) | 0];
          this.lightning.pos.set(c.x + (Math.random() - 0.5) * 900, c.y, c.z + (Math.random() - 0.5) * 900);
        } else {
          const ang = Math.random() * Math.PI * 2;
          const d = 1200 + Math.random() * 5200;
          this.lightning.pos.set(this.pos.x + Math.cos(ang) * d, 1400 + Math.random() * 1800, this.pos.z + Math.sin(ang) * d);
        }
        const da = Math.random() * Math.PI * 2;
        this.lightning.drift.set(Math.cos(da) * 1500, -500, Math.sin(da) * 1500);
        this.lightning.t = 0;
        const dist = this.camera.position.distanceTo(this.lightning.pos);
        this.initAudio();
        this.audio?.thunder(dist, boomDelaySec(dist));
        const mean = 60 / perMin;
        this.lightning.nextIn = mean * (0.35 + Math.random() * 1.3);
      }
    }
    if (this.lightning.t >= 0) {
      this.lightning.t += dt;
      const k = lightningEnvelope(this.lightning.t);
      // origem dispersa durante o envelope: nuvens vizinhas acendem em sequência
      const p = this.labelTmp.copy(this.lightning.pos).addScaledVector(this.lightning.drift, Math.min(1, this.lightning.t / 0.8));
      this.world.clouds.setLightning(p, k);
      this.flash = Math.max(this.flash, k * clamp(1.1 - this.camera.position.distanceTo(this.lightning.pos) / 9000, 0.15, 1));
      if (this.lightning.t > 1.15) {
        this.lightning.t = -1;
        this.world.clouds.setLightning(null, 0);
      }
    }
  }

  /** Rótulos 3D com tamanho de tela constante (~36 px) em qualquer visão. */
  private updateLabelScales() {
    const hPx = Math.max(100, this.renderer.domElement.height);
    const fov = this.camera.fov;
    const apply = (label: THREE.Sprite, worldPos: THREE.Vector3, on: boolean) => {
      const dist = this.camera.position.distanceTo(worldPos);
      const extK = this.physicalAtmosphereOn ? 0.2 + 0.8 * (this.labelExtinction.get(label) ?? 1) : 1;
      const op = on ? labelOpacity(dist) * extK : 0;
      const mat = label.material as THREE.SpriteMaterial;
      mat.opacity = op;
      if (op <= 0) return;
      const worldH = labelWorldHeight(dist, fov, hPx, 36);
      // compensa escala do pai (modelo escalado não infla o rótulo)
      let parentK = 1;
      if (label.parent) {
        label.parent.getWorldScale(this.labelScaleTmp);
        parentK = Math.max(0.01, Math.abs(this.labelScaleTmp.y));
      }
      label.scale.set((worldH * 4) / parentK, worldH / parentK, 1);
    };
    for (const p of this.traffic.planes) if (this.npcActive(p)) apply(p.label, p.pos, this.planeLabelsOn);
    for (const r of this.remotes.values()) apply(r.label, r.model.group.position, this.planeLabelsOn);
    for (const e of this.live.labelSprites()) apply(e.label, e.pos, this.planeLabelsOn);
    for (const e of this.shipSys?.labelSprites() ?? []) apply(e.label, e.pos, this.shipLabelsOn);
    if (this.playerLabel) {
      // de fora (chase/orbit/torre/flyby, ou acompanhando ADS-B) a
      // aeronave do jogador tem etiqueta como as outras; no cockpit
      // ela some p/ não poluir a cabine
      const external = this.cameraMode !== "cockpit" || !!this.followTarget;
      this.playerLabel.visible = this.planeLabelsOn && external && this.model.group.visible;
      if (this.playerLabel.visible) apply(this.playerLabel, this.pos, true);
    }
  }

  private collisions(now: number, dt: number) {
    if (this.geometryCollisionOn) this.collisionsGeometry(now, dt);
    else { this.collisionsClassic(now, dt); this.npcNpcCollisions(now, dt); }
  }

  /** volumes do jogador (cache por tipo/geometria medida; peça já
   *  desprendida não colide mais) */
  private playerVolumesNow(): CapsuleVolume[] {
    const geo = this.shapePhysics ? this.shapeGeometry : null;
    const key = geo
      ? `${this.spec.id}|geo|${geo.wingY.toFixed(2)}|${geo.wingZ.toFixed(2)}|${geo.tailZ.toFixed(2)}`
      : `${this.spec.id}|ficha`;
    if (!this.playerVolumesCache || this.playerVolumesCache.key !== key) {
      const dims = dimsForSpec(this.spec, 1, geo ? {
        wingY: geo.wingY, wingZ: geo.wingZ, mac: geo.mac,
        tailY: geo.tailY, tailZ: geo.tailZ, finY: geo.finY, height: geo.height,
      } : undefined);
      this.playerVolumesCache = { key, vols: buildAircraftVolumes(dims) };
    }
    const lost = this.lostParts;
    if (!lost.size) return this.playerVolumesCache.vols;
    return this.playerVolumesCache.vols.filter((v) => {
      if (v.part === "wingL") return !lost.has("wingL");
      if (v.part === "wingR") return !lost.has("wingR");
      if (v.part === "stabL" || v.part === "stabR") return !lost.has("elevator");
      if (v.part.startsWith("fin")) return !lost.has("rudder");
      if (v.part === "canopy") return !lost.has("cockpit");
      return true;
    });
  }

  /**
   * Colisão pela geometria (etapa 5): a esfera envolvente é só o filtro
   * barato (broad phase, com margem do passo); perto, a fase fina testa
   * cápsula×cápsula varrido no passo e o contato real (ponto, normal,
   * par de peças) manda na resposta — impulso e torque no ponto, dano
   * pela velocidade normal NO PONTO, raspão com faísca/dano progressivo.
   * Asa sobre asa com folga vertical passa livre (pátio/formação).
   * Em PAZ (sem guerra declarada) há separação física/empurrão, mas sem
   * dano nem perda de peça — vale p/ NPC, multiplayer e ADS-B real.
   */
  private collisionsGeometry(now: number, dt: number) {
    const vols = this.playerVolumesNow();
    const boundP = boundingRadius(vols);
    const poseNow: Pose = { pos: { x: this.pos.x, y: this.pos.y, z: this.pos.z }, quat: this.quat };
    const posePrev: Pose = { pos: { x: this.prevPos.x, y: this.prevPos.y, z: this.prevPos.z }, quat: this.quat };
    const protectedNow = now < this.spawnProtectUntil;
    // Candidatos da fase fina ORDENADOS por distância: antes o teto de
    // pares era consumido na ordem do registro — num pátio movimentado
    // 6 aeronaves próximas (sem tocar) comiam o teto todo quadro e a
    // que estava passando por cima do jogador no solo (AZU4007,
    // 02/01/2027) nunca era testada. Quem está mais perto testa antes.
    const candidates: { d: Damageable; distSq: number; relStep: number }[] = [];
    let buildingHit: Damageable | null = null;
    for (const d of this.registry.items) {
      if (!d.alive) continue;
      if (d.kind === "aircraft" || d.kind === "remote" || d.kind === "drone") {
        if (protectedNow && (d.kind === "remote" || d.kind === "aircraft")) continue;
        const otherVel = d.vel ?? ZERO_VEL;
        const relStep = this.vel.clone().sub(otherVel).length() * dt;
        // broad phase: esferas envolventes + distância varrida no passo
        const broad = boundP + (d.boundingRadius ?? d.radius) + relStep + 0.5;
        const distSq = d.center.distanceToSquared(this.pos);
        if (distSq > broad * broad) continue;
        candidates.push({ d, distSq, relStep });
      } else if (!buildingHit
        && d.center.distanceToSquared(this.pos) < (d.radius + this.spec.span) ** 2
        && this.registry.distanceTo(d, this.pos) < this.spec.span * 0.42 * 0.3) {
        buildingHit = d;
      }
    }
    candidates.sort((a, b) => a.distSq - b.distSq);
    let narrow = 0;
    for (const { d, relStep } of candidates) {
      {
        if (narrow >= 12) break; // teto de pares na fase fina por quadro
        narrow++;
        const otherVel = d.vel ?? ZERO_VEL;
        // sem volumes (drone/SAM): esfera vira cápsula pontual do raio dela
        const otherVols = d.volumes?.length ? d.volumes
          : [{ part: "fuselage" as const, a: { x: 0, y: 0, z: 0 }, b: { x: 0, y: 0, z: 0 }, radius: d.radius }];
        const otherQuat = d.poseQuat ?? { x: 0, y: 0, z: 0, w: 1 };
        const hit = sweptContactVolumes(
          vols, posePrev, poseNow,
          otherVols,
          {
            pos: {
              x: d.center.x - otherVel.x * dt,
              y: d.center.y - otherVel.y * dt,
              z: d.center.z - otherVel.z * dt,
            },
            quat: otherQuat,
          },
          { pos: { x: d.center.x, y: d.center.y, z: d.center.z }, quat: otherQuat },
          Math.max(1, Math.min(8, Math.ceil(relStep / 0.6))),
        );
        if (!hit) continue; // perto na esfera, livre na geometria
        if (this.handleAircraftContact(d, hit.contact, now, dt)) return;
      }
    }
    if (buildingHit) {
      {
        // prédios/estruturas/veículos (incl. OSM destrutíveis, etapa 6)
        const d = buildingHit;
        const name = d.name;
        const speed = this.vel.length();
        const rI = classifyImpact({ normalSpeed: speed * 0.85, tangentialSpeed: speed * 0.4, surface: "structure", contact: "nose", fuelKg: this.fuelKgNow(), span: this.spec.span });
        this.registry.damage(d, rI.cls === "leve" ? 40 : 600, this.pos.clone(), "collision", true, now);
        if (rI.cls === "leve" || rI.cls === "moderado") {
          this.vel.multiplyScalar(-0.25);
          this.applyImpact(rI, `colidiu com ${name}`);
        } else if (rI.cls === "forte" && !this.onGroundNow) {
          for (const p of rI.parts) this.detachPart(p, `colidiu com ${name}`, true);
          this.hp = Math.min(this.hp, this.hpMax * 0.15);
          this.audio?.playImpact(0.9);
        } else {
          this.applyImpact(rI, `colidiu com ${name}`);
        }
        return;
      }
    }
    this.npcNpcCollisions(now, dt);
  }

  /** resposta a um contato aeronave×aeronave pela geometria.
   *  Devolve true se a aeronave do jogador acabou (crash/destroço). */
  private handleAircraftContact(d: Damageable, c: VolumeContact, now: number, dt: number): boolean {
    const name = d.name;
    const n = new THREE.Vector3(c.normal.x, c.normal.y, c.normal.z);
    const point = new THREE.Vector3(c.point.x, c.point.y, c.point.z);
    const otherVel = d.vel ?? ZERO_VEL;
    const omegaWorld = rotateVec(this.omega, this.quat);
    const kin = contactKinematics(
      c,
      { x: this.pos.x, y: this.pos.y, z: this.pos.z },
      { x: this.vel.x, y: this.vel.y, z: this.vel.z },
      omegaWorld,
      { x: d.center.x, y: d.center.y, z: d.center.z },
      { x: otherVel.x, y: otherVel.y, z: otherVel.z },
    );
    const massP = this.currentMassKg > 0 ? this.currentMassKg : this.spec.mass;
    const massO = d.massKg && d.massKg > 0 ? d.massKg : this.spec.mass;
    // NPC do circuito pode ser empurrado; remoto/ADS-B têm a verdade
    // fora (rede/feed real) — quem separa é o jogador
    const npc = d.kind === "aircraft"
      ? this.traffic.planes.find((p) => p.id === d.id && p.state === "ok")
      : undefined;
    const shareP = npc ? massO / (massP + massO) : 1;

    // separação posicional ao longo da normal (sem afundar no solo)
    const push = Math.min(c.depth + 0.02, 1.5);
    const nPush = n.clone();
    if (this.onGroundNow && nPush.y < 0) nPush.y = 0;
    if (nPush.lengthSq() > 0.04) {
      nPush.normalize();
      this.pos.addScaledVector(nPush, push * shareP);
      if (npc) {
        npc.pos.addScaledVector(nPush, -push * (1 - shareP));
        npc.dmg.center.copy(npc.pos);
        npc.phys.pos = { x: npc.pos.x, y: npc.pos.y, z: npc.pos.z };
        npc.prevPos.copy(npc.pos);
      }
    }

    // impulso normal no ponto de contato + torque correspondente
    if (kin.closing > 0) {
      const restitution = kin.closing < 3 ? 0.35 : kin.closing < 10 ? 0.22 : 0.08;
      const dv = kin.closing * (1 + restitution) * shareP * 0.9;
      this.vel.addScaledVector(n, dv);
      const r = point.clone().sub(this.pos);
      const inertia = massP * (0.24 * this.spec.length) ** 2;
      const dOmegaWorld = r.cross(n.clone().multiplyScalar(dv * massP)).divideScalar(inertia);
      if (dOmegaWorld.length() > 1.1) dOmegaWorld.setLength(1.1);
      if (this.onGroundNow) dOmegaWorld.multiplyScalar(0.3); // trem/freio seguram
      const dOmegaBody = dOmegaWorld.applyQuaternion(this.quat.clone().invert());
      this.omega = {
        x: this.omega.x + dOmegaBody.x,
        y: this.omega.y + dOmegaBody.y,
        z: this.omega.z + dOmegaBody.z,
      };
      if (npc) {
        npc.vel.addScaledVector(n, -kin.closing * (1 + restitution) * (1 - shareP) * 0.9);
        npc.phys.vel = { x: npc.vel.x, y: npc.vel.y, z: npc.vel.z };
      }
    }

    // raspão: deslizando tangencialmente com contato — atrito, faísca e
    // (em guerra) dano progressivo, sem o tranco do impacto normal
    const scrape = kin.tangential > 4 && kin.closing < kin.tangential * 0.6;
    if (scrape) {
      const tangVec = kin.relVel;
      const vn = tangVec.x * n.x + tangVec.y * n.y + tangVec.z * n.z;
      const tang = new THREE.Vector3(
        tangVec.x - vn * n.x, tangVec.y - vn * n.y, tangVec.z - vn * n.z,
      );
      if (tang.lengthSq() > 0.01) {
        tang.normalize();
        this.vel.addScaledVector(tang, -Math.min(kin.tangential, 9 * dt) * shareP);
      }
      if (now - this.scrapeSparkAt > 380) {
        this.scrapeSparkAt = now;
        this.fx.spark(point);
        if (this.impactSoundOn) this.audio?.playImpact(Math.min(0.3, kin.tangential / 90));
      }
    }

    // em paz: separação física sim, dano não (NPC/multiplayer/ADS-B)
    if (!this.warDeclared) {
      if ((kin.closing > 2.5 || scrape) && now - this.peaceTouchRadioAt > 8000) {
        this.peaceTouchRadioAt = now;
        this.opts.onRadio("SISTEMA",
          `🕊 Toque com ${name} (${VOLUME_PART_LABEL[c.partA]} × ${VOLUME_PART_LABEL[c.partB]}) — em paz só empurrão, sem dano. (* declara guerra)`,
          "system");
      }
      return false;
    }

    // impacto: dano pela velocidade normal NO PONTO (faixas clássicas:
    // leve <~29 km/h de fechamento não perde peça; moderado perde a
    // peça real do contato; forte despedaça)
    const lastDmg = this.collisionDamageAt.get(d.id) ?? -1e9;
    if (kin.closing > 1.2 && now - lastDmg > 700) {
      this.collisionDamageAt.set(d.id, now);
      const local = worldToLocal(c.point, {
        pos: { x: this.pos.x, y: this.pos.y, z: this.pos.z }, quat: this.quat,
      });
      const contact = contactKindForVolume(c.partA, local, this.spec.length);
      let r = classifyImpact({
        normalSpeed: kin.closing * 0.8, tangentialSpeed: kin.tangential * 0.45,
        surface: "aircraft", contact, fuelKg: this.fuelKgNow(), span: this.spec.span,
      });
      if (r.cls === "moderado") {
        // a peça que quebra é a que encostou (ponta de asa, deriva…)
        const cand = partIdsForVolume(c.partA).filter((p) => !this.lostParts.has(p));
        r = { ...r, parts: cand.slice(0, 1) };
      }
      const otherSpeed = Math.min(60, kin.closing * 1.4 + kin.tangential * 0.35);
      this.registry.damage(d, collisionDamage(otherSpeed), point, "collision", true, now, c.partB);
      const kmh = Math.round(kin.closing * 3.6);
      if (this.localizedDamageOn && (r.cls === "leve" || r.cls === "moderado")) {
        // Frente 7: a peça que encostou perde saúde na proporção do
        // fechamento — avariada voável, desprende só no fim da saúde
        this.applyDamage(collisionDamage(otherSpeed), d.kind === "remote" ? name : "colisão",
          `colisão com ${name}`, c.partA, point);
        this.opts.onRadio("SISTEMA",
          `💥 Colisão com ${name} — ${VOLUME_PART_LABEL[c.partA]} × ${VOLUME_PART_LABEL[c.partB]} a ${kmh} km/h de fechamento; ${VOLUME_PART_LABEL[c.partA]} avariada!`, "system");
      } else if (r.cls === "leve" || r.cls === "moderado") {
        if (this.applyImpact(r, `colisão com ${name}`, d.kind === "remote" ? name : null)) return true;
        this.opts.onRadio("SISTEMA",
          `💥 Colisão com ${name} — ${VOLUME_PART_LABEL[c.partA]} × ${VOLUME_PART_LABEL[c.partB]} a ${kmh} km/h de fechamento${r.parts.length ? `; ${PART_LABEL[r.parts[0]]} danificada` : ""}!`,
          "system");
      } else if (r.cls === "forte" && !this.onGroundNow) {
        for (const p of r.parts) this.detachPart(p, `colisão com ${name}`, true);
        this.hp = Math.min(this.hp, this.hpMax * 0.15);
        this.audio?.playImpact(0.9);
        this.opts.onRadio("SISTEMA", `💥 COLISÃO GRAVE com ${name} (${VOLUME_PART_LABEL[c.partA]} × ${VOLUME_PART_LABEL[c.partB]}) — aeronave despedaçando!`, "system");
      } else {
        return this.applyImpact(r, `colisão em voo com ${name}`, d.kind === "remote" ? name : null);
      }
      return false;
    }

    // raspão em guerra: dano progressivo dos dois lados enquanto desliza
    if (scrape) {
      const rate = kin.tangential / 10;
      if (this.localizedDamageOn) {
        // raspão come a saúde da peça que está deslizando
        const ev = applyLocalizedHit(this.partDmg, {
          part: c.partA, dmg: this.hpMax * 0.006 * rate * dt * 6, maxHp: this.hpMax, fuelFrac: this.fuel,
        });
        for (const det of ev.detached) this.detachPart(det, `raspão em ${name}`);
        this.hp -= this.hpMax * 0.006 * rate * dt * hpScaleForVolume(c.partA);
      } else {
        this.hp -= this.hpMax * 0.006 * rate * dt;
      }
      this.scrapeDmgAcc += 3.2 * rate * dt;
      if (this.scrapeDmgAcc > 1.5) {
        this.registry.damage(d, this.scrapeDmgAcc, point, "collision", true, now, c.partB);
        this.scrapeDmgAcc = 0;
      }
      if (now - this.scrapeRadioAt > 6000) {
        this.scrapeRadioAt = now;
        this.opts.onRadio("SISTEMA",
          `🔥 Raspão em ${name} (${VOLUME_PART_LABEL[c.partA]} × ${VOLUME_PART_LABEL[c.partB]}) — faísca e dano progressivo enquanto deslizar!`,
          "system");
      }
      if (this.hp <= 0) {
        if (this.onGroundNow || isWater(this.pos.x, this.pos.z)) {
          this.crashWreck(`raspão em ${name}`, null, isWater(this.pos.x, this.pos.z), 0.5);
        } else this.crash(`raspão em ${name}`, null);
        return true;
      }
    }
    return false;
  }

  /** NPC×NPC do circuito (são poucos): mesma geometria, separação pela
   *  massa e dano mútuo em guerra; em paz só se empurram */
  private npcNpcCollisions(now: number, dt: number) {
    const planes = this.traffic.planes.filter((p) => p.state === "ok" && this.npcActive(p) && p.dmg.volumes?.length);
    for (let i = 0; i < planes.length; i++) {
      for (let j = i + 1; j < planes.length; j++) {
        const a = planes[i], b = planes[j];
        const relStep = a.vel.clone().sub(b.vel).length() * dt;
        const broad = (a.dmg.boundingRadius ?? a.dmg.radius)
          + (b.dmg.boundingRadius ?? b.dmg.radius) + relStep + 0.5;
        if (a.pos.distanceToSquared(b.pos) > broad * broad) continue;
        const pose = (p: typeof a, back: boolean): Pose => ({
          pos: {
            x: p.pos.x - (back ? p.vel.x * dt : 0),
            y: p.pos.y - (back ? p.vel.y * dt : 0),
            z: p.pos.z - (back ? p.vel.z * dt : 0),
          },
          quat: p.quat,
        });
        const hit = sweptContactVolumes(
          a.dmg.volumes!, pose(a, true), pose(a, false),
          b.dmg.volumes!, pose(b, true), pose(b, false),
          Math.max(1, Math.min(8, Math.ceil(relStep / 0.6))),
        );
        if (!hit) continue;
        const c = hit.contact;
        const n = new THREE.Vector3(c.normal.x, c.normal.y, c.normal.z);
        const point = new THREE.Vector3(c.point.x, c.point.y, c.point.z);
        const kin = contactKinematics(
          c,
          { x: a.pos.x, y: a.pos.y, z: a.pos.z }, { x: a.vel.x, y: a.vel.y, z: a.vel.z }, { x: 0, y: 0, z: 0 },
          { x: b.pos.x, y: b.pos.y, z: b.pos.z }, { x: b.vel.x, y: b.vel.y, z: b.vel.z },
        );
        const massA = a.spec.mass, massB = b.spec.mass;
        const shareA = massB / (massA + massB);
        const push = Math.min(c.depth + 0.02, 1.5);
        a.pos.addScaledVector(n, push * shareA);
        b.pos.addScaledVector(n, -push * (1 - shareA));
        a.dmg.center.copy(a.pos);
        b.dmg.center.copy(b.pos);
        if (kin.closing > 0) {
          // cancela o fechamento (sem quique que realimenta o contato)
          const dv = kin.closing;
          a.vel.addScaledVector(n, dv * shareA);
          b.vel.addScaledVector(n, -dv * (1 - shareA));
        }
        // CRÍTICO: gravar no corpo físico — sem isto o traffic.ts
        // sobrescrevia pos/vel com phys no quadro seguinte, a
        // separação era apagada e os NPC ficavam interpenetrados/
        // parados um contra o outro sem decolar
        for (const q of [a, b]) {
          q.phys.pos = { x: q.pos.x, y: q.pos.y, z: q.pos.z };
          q.phys.vel = { x: q.vel.x, y: q.vel.y, z: q.vel.z };
          q.prevPos.copy(q.pos);
        }
        if (kin.tangential > 4 && now - this.scrapeSparkAt > 90) {
          this.scrapeSparkAt = now;
          this.fx.spark(point);
        }
        const key = `npc:${a.id}:${b.id}`;
        if (this.warDeclared && kin.closing > 3 && now - (this.collisionDamageAt.get(key) ?? -1e9) > 900) {
          this.collisionDamageAt.set(key, now);
          const dmg = collisionDamage(Math.min(60, kin.closing * 1.4 + kin.tangential * 0.35));
          this.registry.damage(a.dmg, dmg, point, "collision", false, now, c.partA);
          this.registry.damage(b.dmg, dmg, point, "collision", false, now, c.partB);
          this.opts.onRadio("SISTEMA",
            `💥 Colisão entre ${a.callsign} e ${b.callsign} (${VOLUME_PART_LABEL[c.partA]} × ${VOLUME_PART_LABEL[c.partB]})!`,
            "system");
        }
      }
    }
  }

  /** colisão clássica por esfera (toggle desligado): comportamento
   *  anterior exato, p/ A/B de FPS e de sensação */
  private collisionsClassic(now: number, dt: number) {
    const r = this.spec.span * 0.42;
    const protectedNow = now < this.spawnProtectUntil;
    for (const d of this.registry.items) {
      if (!d.alive) continue;
      if (d.kind === "aircraft" || d.kind === "remote" || d.kind === "drone") {
        // logo após nascer não colide com outras aeronaves (evita morte instantânea)
        if (protectedNow && (d.kind === "remote" || d.kind === "aircraft")) continue;
        const rr = r + d.radius;
        if (d.center.distanceToSquared(this.pos) > (rr + 80) ** 2) continue;
        // varredura com movimento relativo: o outro também se move no passo
        const otherVel = d.vel ?? ZERO_VEL;
        const relPrev = this.prevPos.clone().sub(d.center.clone().addScaledVector(otherVel, -dt));
        const relNow = this.pos.clone().sub(d.center);
        if (segSphere(relPrev, relNow, ZERO_VEL, rr) !== null) {
          const relSpeed = this.vel.clone().sub(otherVel).length();
          const dmg = collisionDamage(relSpeed);
          const name = d.name;
          this.registry.damage(d, dmg, this.pos.clone(), "collision", true, now);
          // lado do impacto no referencial da aeronave (qual peça quebra)
          const local = relNow.clone().applyQuaternion(this.quat.clone().invert());
          const contact: ContactKind = Math.abs(local.x) > Math.abs(local.z) * 0.7
            ? (local.x < 0 ? "sideL" : "sideR") : local.z > 0 ? "tail" : "nose";
          const r = classifyImpact({ normalSpeed: relSpeed * 0.8, tangentialSpeed: relSpeed * 0.45, surface: "aircraft", contact, fuelKg: this.fuelKgNow(), span: this.spec.span });
          if (r.cls === "leve" || r.cls === "moderado") {
            // encostão/batida moderada: quebra peça do lado, empurra p/ não atravessar
            const n = relNow.lengthSq() > 0.01 ? relNow.normalize() : new THREE.Vector3(1, 0, 0);
            const vn = this.vel.clone().sub(otherVel).dot(n);
            if (vn < 0) this.vel.addScaledVector(n, -vn * 1.35);
            this.pos.copy(d.center).addScaledVector(n, rr + 0.3);
            if (this.applyImpact(r, `colisão com ${name}`, d.kind === "remote" ? name : null)) return;
            this.opts.onRadio("SISTEMA", `💥 Colisão com ${name} a ${Math.round(relSpeed * 3.6)} km/h relativos — dano estrutural!`, "system");
          } else if (r.cls === "forte" && !this.onGroundNow) {
            // forte no ar: despedaça (peças fora, hp crítico) e cai — o
            // desfecho no solo/água é classificado pelo impacto final
            for (const p of r.parts) this.detachPart(p, `colisão com ${name}`, true);
            this.hp = Math.min(this.hp, this.hpMax * 0.15);
            this.audio?.playImpact(0.9);
            this.opts.onRadio("SISTEMA", `💥 COLISÃO GRAVE com ${name} — aeronave despedaçando!`, "system");
          } else {
            this.applyImpact(r, `colisão em voo com ${name}`, d.kind === "remote" ? name : null);
          }
          return;
        }
      } else if (d.center.distanceToSquared(this.pos) < (d.radius + this.spec.span) ** 2
        && this.registry.distanceTo(d, this.pos) < r * 0.3) {
        const name = d.name;
        const speed = this.vel.length();
        const rI = classifyImpact({ normalSpeed: speed * 0.85, tangentialSpeed: speed * 0.4, surface: "structure", contact: "nose", fuelKg: this.fuelKgNow(), span: this.spec.span });
        this.registry.damage(d, rI.cls === "leve" ? 40 : 600, this.pos.clone(), "collision", true, now);
        if (rI.cls === "leve" || rI.cls === "moderado") {
          // bateu devagar: amassa, quebra peça e rebate — sem explodir
          this.vel.multiplyScalar(-0.25);
          this.applyImpact(rI, `colidiu com ${name}`);
        } else if (rI.cls === "forte" && !this.onGroundNow) {
          for (const p of rI.parts) this.detachPart(p, `colidiu com ${name}`, true);
          this.hp = Math.min(this.hp, this.hpMax * 0.15);
          this.audio?.playImpact(0.9);
        } else {
          this.applyImpact(rI, `colidiu com ${name}`);
        }
        return;
      }
    }
  }

  // ------------------------------------------------------------ câmera
  /**
   * Near/Far dinâmico anti-flickering: o near cresce com a altitude, mas nunca
   * a ponto de clipar a aeronave observada. Em altitude o near chegava a 60 m,
   * maior que a distância câmera→avião na chase/orbit (~30–45 m), e o próprio
   * avião sumia em certas posições. Teto: 1/4 da distância até o alvo (e nunca
   * além da parte mais próxima dele), mantendo o benefício em altitude nas
   * vistas distantes (tower/flyby). Cockpit mantém near curto p/ os instrumentos.
   */
  private applyDynamicNearFar(target: THREE.Vector3, targetLength: number) {
    if (this.cameraMode === "cockpit" && !this.followTarget) {
      // lean (S) chega a cabeça p/ o painel: o near encolhe junto
      // (0,8 → 0,3 m) p/ os instrumentos não cliparem ao aproximar.
      // Com olho de cabine configurado no Inspector (GLB), o painel do
      // próprio modelo fica a <0,8 m: near curto p/ ele aparecer.
      this.camera.near = this.imported?.cockpitEye ? 0.1 : 0.8 - 0.5 * this.head.lean;
    } else if (!this.dynamicNearFar) {
      this.camera.near = 0.8;
    } else {
      const alt = Math.max(0, this.camera.position.y - groundHeight(this.camera.position.x, this.camera.position.z));
      const dist = this.camera.position.distanceTo(target);
      const cap = Math.max(0.8, Math.min(dist / 4, dist - targetLength * 0.65));
      const want = Math.min(THREE.MathUtils.clamp(alt / 50, 0.8, 60), cap);
      // suaviza para não "pular" ao trocar de vista/zoom
      this.camera.near = THREE.MathUtils.lerp(this.camera.near, want, 0.35);
      if (this.camera.near > cap) this.camera.near = cap; // teto é duro: nunca clipa o alvo
    }
    // curvatura (etapa 8): o far acompanha o horizonte geométrico da
    // altitude da câmera (a 10 km ele mora a 357 km) p/ o disco do
    // horizonte distante aparecer com o mergulho real; no solo e com
    // a curvatura desligada volta aos 46 km clássicos
    const altAgl = Math.max(0, this.camera.position.y -
      groundHeight(this.camera.position.x, this.camera.position.z));
    this.camera.far = this.horizonCurvatureOn
      ? Math.min(950000, Math.max(46000, horizonDistanceM(altAgl) * 1.18 + 15000)) // disco de 900 km: borda nunca na tela, nem a 60 mil pés
      : 46000;
  }

  /** câmera livre dos destroços ativa: caiu e respawn é manual */
  private wreckCamActive(): boolean {
    return this.crashed && !this.autoRespawn;
  }

  private updateCamera(dt: number, now: number) {
    // 0. Destroços com respawn manual (Chris, 02/01/2027): câmera
    // livre em torno do local do acidente — orbit/zoom/pan pelo
    // tempo que quiser, sem véu/tela travada — até ENTER/botão.
    if (this.wreckCamActive()) {
      if (!this.wreckCam) {
        // nasce olhando os destroços do lado de onde a câmera já está
        const d = this.camera.position.clone().sub(this.model.group.position);
        const yaw = Math.atan2(d.x, d.z);
        this.wreckCam = wreckCamStart(this.spec.span, Number.isFinite(yaw) ? yaw : 0.6);
      }
      // âncora acompanha o destroço (caindo em chamas, deslizando/
      // afundando na água) até ele assentar; pan é relativo a ela
      const anchor = this.model.group.position;
      const target = anchor.clone().add(new THREE.Vector3(
        this.wreckCam.pan.x, this.wreckCam.pan.y, this.wreckCam.pan.z));
      const off = wreckCamOffset(this.wreckCam);
      const camPos = target.clone().add(new THREE.Vector3(off.x, off.y, off.z));
      const gy = groundHeight(camPos.x, camPos.z) + 1.5;
      if (camPos.y < gy) camPos.y = gy;
      this.camera.position.lerp(camPos, 1 - Math.exp(-10 * dt));
      this.camera.up.copy(UP);
      this.camera.lookAt(target);
      this.camera.fov = 55;
      this.applyDynamicNearFar(target, this.spec.span);
      this.camera.updateProjectionMatrix();
      this.model.group.visible = true;
      if (this.imported) {
        this.imported.setCockpitView(false);
        this.imported.updateLod(this.camera.position);
      }
      return;
    }
    if (!this.crashed) this.wreckCam = null;
    // 1. Seguir objeto (ADS-B/navio/NPC/multiplayer/aeroporto) em
    // câmera externa orbital: arrastar gira ao redor, roda dá zoom.
    // O controle da aeronave continua com o jogador.
    if (this.followTarget) {
      const fv = this.resolveFollowView();
      if (fv) {
        const baseR = Math.max(24, fv.span * 1.45) * this.camOrbit.distMul;
        const hYaw = fv.headingRad + Math.PI + this.camOrbit.yaw;
        const cp = Math.cos(this.camOrbit.pitch), sp = Math.sin(this.camOrbit.pitch);
        const offset = new THREE.Vector3(Math.sin(hYaw) * cp, sp, Math.cos(hYaw) * cp).multiplyScalar(baseR);
        const target = fv.pos.clone().add(offset);
        const gy = groundHeight(target.x, target.z) + 2;
        if (target.y < gy) target.y = gy;
        this.camera.position.lerp(target, 1 - Math.exp(-8 * dt));
        this.camera.up.copy(UP);
        this.camera.lookAt(fv.pos);
        this.camera.fov = 58;
        this.applyDynamicNearFar(fv.pos, fv.span);
        this.camera.updateProjectionMatrix();
        this.model.group.visible = !this.crashed || this.wreckFalling || this.crashKind !== "explosion";
        return;
      }
      // objeto sumiu (despawn/fim do AIS/ADS-B): avisa e volta
      this.clearFollowObject(this.followTarget.name);
    }

    const s = this.spec;
    const fwd = this.forward(), up = this.up();
    // Colidiu/explodiu: câmera afasta em zoom-out rápido, de uma vez, até ~500 m do
    // ponto do impacto, p/ ver a explosão de longe — de perto a bola de
    // fogo enche a tela, pesa no fill-rate e o display fica lento.
    // Ao renascer, volta gradualmente ao enquadramento normal.
    const crashZoomTgt = this.crashed ? 1 : 0;
    this.crashZoomK += (crashZoomTgt - this.crashZoomK) * (1 - Math.exp(-dt / 0.16)); // rápido, de uma vez
    if (Math.abs(this.crashZoomK - crashZoomTgt) < 0.001) this.crashZoomK = crashZoomTgt;
    const crashK = this.crashZoomK * this.crashZoomK * (3 - 2 * this.crashZoomK);
    const crashDist = (base: number) => base + (Math.max(base, 500) - base) * crashK;
    if (this.cameraMode !== "cockpit") {
      const decay = Math.exp(-7 * dt);
      this.head.yaw *= decay;
      this.head.pitch *= decay;
      this.head.lean *= decay;
    }
    if (this.cameraMode === "chase") {
      const dist = crashDist((s.length * 1.55 + 10) * this.camOrbit.distMul);
      const offset = new THREE.Vector3(0, 0, 1)
        .applyAxisAngle(new THREE.Vector3(1, 0, 0), -this.camOrbit.pitch)
        .applyAxisAngle(UP, this.camOrbit.yaw)
        .multiplyScalar(dist);
      // quando sem rotação livre do usuário, acompanha a atitude suave da aeronave; quando orbitado com o mouse, orbita livremente
      const userMoved = Math.abs(this.camOrbit.yaw) > 0.02 || Math.abs(this.camOrbit.pitch - 0.2) > 0.02;
      const target = userMoved
        ? this.pos.clone().add(offset.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(-fwd.x, -fwd.z))))
        : this.pos.clone().addScaledVector(fwd, -dist).addScaledVector(up, dist * 0.26).add(new THREE.Vector3(0, 1.5 - this.gearCompression * s.gearHeight * 0.2, 0));
      const gy = groundHeight(target.x, target.z) + 1.5;
      if (target.y < gy) target.y = gy;
      this.camera.position.lerp(target, 1 - Math.exp(-7 * dt));
      this.camera.up.copy(userMoved ? UP : up.clone().lerp(UP, 0.6));
      this.camera.lookAt(userMoved || this.crashed ? this.pos : this.pos.clone().addScaledVector(fwd, 40));
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 60 + this.vel.length() * 0.02, 0.05);
    } else if (this.cameraMode === "cockpit") {
      const compOffset = -this.gearCompression * s.gearHeight * 0.32;
      const eye = this.imported?.cockpitEye;
      // PRD 03 §8: olho/orientação/FOV do manifesto quando configurados; senão o mecanismo atual
      this.camera.position.copy(this.pos).add((eye ? eye.clone().setY(eye.y + compOffset) : new THREE.Vector3(0, s.cockpit[0] + compOffset, s.cockpit[1])).applyQuaternion(this.quat));
      this.camera.quaternion.copy(this.quat);
      if (eye) this.camera.quaternion.multiply(this.imported!.cockpitRotation);
      // cabeça do piloto: W olha p/ cima, A p/ esquerda, D p/ direita e
      // S chega a cabeça p/ FRENTE (lean, aproximar do painel — não é
      // olhar p/ baixo); combinações compõem (S+W/A/D, diagonal W+A).
      // Ao soltar volta ao centro/posição normal gradual e rápido
      // (suavização exponencial, não instantânea). Só a câmera se move,
      // a aeronave não. Lógica pura/limites em headLook.ts.
      {
        const keyTgt = headLookTarget({
          left: this.keys.has("KeyA"), right: this.keys.has("KeyD"),
          up: this.keys.has("KeyW"), lean: this.keys.has("KeyS"),
        });
        // Head tracking soma com W/S/A/D (teclado continua soberano p/
        // corrigir/combinar) e o conjunto respeita os tetos da cabeça.
        const tgt: HeadLookState = {
          yaw: clamp(keyTgt.yaw + this.trackedHead.yaw, -HEAD_YAW_MAX, HEAD_YAW_MAX),
          pitch: clamp(keyTgt.pitch + this.trackedHead.pitch, -HEAD_PITCH_DOWN_MAX, HEAD_PITCH_UP_MAX),
          lean: clamp(Math.max(keyTgt.lean, this.trackedHead.lean), 0, 1),
        };
        this.head = stepHeadLook(this.head, tgt, dt);
        if (this.head.lean > 0.0005) {
          // lean translada o olho p/ frente da AERONAVE (rumo ao painel),
          // independente de p/ onde a cabeça está olhando (S+A não empurra
          // p/ a lateral); teto modesto p/ não atravessar o glareshield
          this.camera.position.addScaledVector(fwd, HEAD_LEAN_MAX_M * this.head.lean);
        }
        if (this.trackedHead.active && (Math.abs(this.trackedHead.x) > 0.001 || Math.abs(this.trackedHead.y) > 0.001)) {
          // deslocamento físico pequeno da cabeça: olho anda centímetros
          // p/ o lado/cima no referencial da aeronave, sem sair do assento
          const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
          this.camera.position.addScaledVector(right, this.trackedHead.x * 0.09);
          this.camera.position.addScaledVector(up, this.trackedHead.y * 0.07);
        }
        if (Math.abs(this.head.yaw) > 0.0005) {
          this.camera.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(UP, this.head.yaw));
        }
        if (Math.abs(this.head.pitch) > 0.0005) {
          // eixo X local (direita da cabeça já guinada): +pitch olha p/ cima
          this.camera.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), this.head.pitch));
        }
      }
      if (this.crashZoomK > 0.01) {
        // Explodiu na vista cockpit: o olho sai da cabine e afasta p/
        // enxergar a explosão de fora, sem corte seco.
        const dist = crashDist(s.length * 1.55 + 10);
        const ext = this.pos.clone().addScaledVector(fwd, -dist)
          .add(new THREE.Vector3(0, dist * 0.35, 0));
        const gy = groundHeight(ext.x, ext.z) + 1.5;
        if (ext.y < gy) ext.y = gy;
        const kk = this.crashZoomK * this.crashZoomK * (3 - 2 * this.crashZoomK);
        this.camera.position.lerp(ext, kk);
        const lookQ = new THREE.Quaternion().setFromRotationMatrix(
          new THREE.Matrix4().lookAt(this.camera.position, this.pos, UP));
        this.camera.quaternion.slerp(lookQ, kk);
      }
      this.camera.up.copy(up);
      // Chegar a cabeça p/ frente também fecha um pouco o FOV (zoom de
      // leitura do painel/vidro), além de transladar o olho; o teto do
      // lean impede atravessar o glareshield.
      this.camera.fov = (this.imported?.cockpitFov ?? 74) * (1 - 0.16 * this.trackedHead.lean);
    } else if (this.cameraMode === "tower") {
      this.camera.position.copy(this.layout.tower);
      this.camera.up.copy(UP);
      this.camera.lookAt(this.pos);
      this.camera.fov = clamp(3500 / Math.max(60, this.camera.position.distanceTo(this.pos)), 4, 60);
    } else if (this.cameraMode === "flyby") {
      const along = this.pos.clone().sub(this.flybyPos).dot(this.vel);
      if (along > 0 && this.flybyPassedAt === null) this.flybyPassedAt = now; // passou pelo ponto da câmera
      const waited = this.flybyPassedAt !== null && now - this.flybyPassedAt >= this.flybySeconds * 1000;
      const failsafe = this.flybyPos.distanceTo(this.pos) > Math.max(2600, this.vel.length() * (this.flybySeconds * 2 + 4));
      if (waited || failsafe) this.placeFlyby();
      this.camera.position.copy(this.flybyPos);
      this.camera.up.copy(UP);
      this.camera.lookAt(this.pos);
      this.camera.fov = clamp(2400 / Math.max(40, this.flybyPos.distanceTo(this.pos)), 12, 60);
    } else {
      if (!this.camOrbit.dragging) this.camOrbit.yaw += dt * 0.14;
      const r = crashDist((s.length * 2.4 + 10) * this.camOrbit.distMul);
      const cp = Math.cos(this.camOrbit.pitch), sp = Math.sin(this.camOrbit.pitch);
      const target = new THREE.Vector3(
        this.pos.x + Math.sin(this.camOrbit.yaw) * cp * r,
        this.pos.y + sp * r,
        this.pos.z + Math.cos(this.camOrbit.yaw) * cp * r
      );
      const gy = groundHeight(target.x, target.z) + 1.5;
      if (target.y < gy) target.y = gy;
      this.camera.position.copy(target);
      this.camera.up.copy(UP);
      this.camera.lookAt(this.pos);
      this.camera.fov = 55;
    }
    // Sacudida da câmera (Chris, 31/12/2026): fora, turbulência forte
    // sacode mais; na cabine é forte mas razoável e sutil — câmera
    // firme, sem ficar boba/solta, dá p/ enxergar e ler o painel.
    // Ruído senoidal filtrado (nada de jitter aleatório por quadro).
    if (this.cameraMode !== "tower" && this.cameraMode !== "flyby") {
      const hit = Math.max(0, 1 - (now - this.lastHit) / 450);
      // no solo não há sacudida de turbulência (parada = zero)
      const airShake = this.onGroundNow ? 0 : 1;
      const level = clamp(
        hit * 0.55 + airShake * (this.turbLevel * (this.inCB ? 0.62 : 0.45)
        + this.inCloud * 0.12 + this.overspeedSt.warning * 0.3 + this.wakeBuffet * 0.45),
        0, 1.25,
      );
      if (level > 0.01) {
        const amp = this.cameraMode === "cockpit"
          ? 0.008 + 0.034 * Math.min(1, level) // cabine: teto ~4 cm
          : 0.05 + 0.45 * level; // externa: sacode junto, bem mais
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
        const upv = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
        this.camera.position
          .addScaledVector(right, Math.sin(now * 0.019) * amp + Math.sin(now * 0.031 + 1.7) * amp * 0.45)
          .addScaledVector(upv, Math.sin(now * 0.023 + 0.6) * amp * 0.85 + Math.sin(now * 0.037 + 2.9) * amp * 0.35);
      }
    }
    // buffet de estol BEM leve (pedido do Chris): ~1 cm, senoidal filtrado
    // — antes era jitter aleatório de ~8 cm por frame. Aviso ESTOL fica.
    if (this.stallFlag && this.cameraMode !== "tower" && this.cameraMode !== "flyby") {
      this.camera.position.y += Math.sin(now * 0.021) * 0.008;
      this.camera.position.x += Math.sin(now * 0.017 + 1.3) * 0.005;
    }
    this.applyDynamicNearFar(this.pos, s.length);
    this.camera.updateProjectionMatrix();
    // olho configurado no Inspector = ver o interior do GLB (painéis) na
    // vista cockpit, mesmo sem nós de cabine marcados; com nós marcados,
    // setCockpitView esconde o resto. Sem olho: comportamento atual
    // (modelo escondido, só o painel 2D).
    const glbCockpit = Boolean(this.imported?.cockpitEye);
    this.model.group.visible = (!this.crashed || this.wreckFalling || this.crashKind !== "explosion") && (this.cameraMode !== "cockpit" || glbCockpit);
    if (this.imported) {
      this.imported.setCockpitView(this.cameraMode === "cockpit" && glbCockpit && this.imported.hasCockpitNodes);
      this.imported.updateLod(this.camera.position);
    }
  }

  /**
   * Desenha um quadro. Voo longo: origem flutuante de RENDER — longe da
   * partida, cena e câmera são deslocadas pelo mesmo vetor só durante o
   * desenho (e o uniform de curvatura acompanha), p/ os float32 da GPU
   * trabalharem perto do zero e a imagem parar de tremer a milhões de
   * metros. A simulação e o multiplayer seguem nas coordenadas de mundo
   * contínuas; ao restaurar, nada fora do desenho percebeu o deslocamento.
   * Perto da origem o deslocamento é zero: render clássico exato.
   */
  private renderFrame() {
    const shift = this.longFlightOn
      ? renderShiftFor(this.camera.position.x, this.camera.position.z)
      : { x: 0, z: 0 };
    if (shift.x === 0 && shift.z === 0) {
      if (this.composer) this.composer.render();
      else this.renderer.render(this.scene, this.camera);
      return;
    }
    const camXZ = curvatureUniforms.uCurvatureCamXZ.value;
    const savedCamX = camXZ.x, savedCamZ = camXZ.y;
    this.scene.position.set(-shift.x, 0, -shift.z);
    this.camera.position.x -= shift.x;
    this.camera.position.z -= shift.z;
    camXZ.set(savedCamX - shift.x, savedCamZ - shift.z);
    try {
      if (this.composer) this.composer.render();
      else this.renderer.render(this.scene, this.camera);
    } finally {
      this.scene.position.set(0, 0, 0);
      this.camera.position.x += shift.x;
      this.camera.position.z += shift.z;
      camXZ.set(savedCamX, savedCamZ);
    }
  }

  /**
   * Voo longo: quando a escala da âncora já não é a da latitude atual
   * (Rio→Tóquio são ~12% se ficasse a da partida) ou a âncora ficou
   * longe, reancora o GeoFrame na aeronave. Nenhuma coordenada de mundo
   * muda — sem teleporte visual, sem quebrar multiplayer/NPC/armas; só
   * tiles/platôs dinâmicos são refeitos com a escala nova ao redor.
   */
  private maybeReanchor(dt: number) {
    if (!this.longFlightOn || this.crashed || !this.ready) return;
    this.reanchorCheckT -= dt;
    if (this.reanchorCheckT > 0) return;
    this.reanchorCheckT = 5;
    const [lat] = this.frame.toLatLon(this.pos.x, this.pos.z);
    const distFromAnchorM = Math.hypot(
      this.pos.x - this.frame.anchorX, this.pos.z - this.frame.anchorZ,
    );
    if (!shouldReanchor({ scaleErr: this.frame.scaleErrorAt(lat), distFromAnchorM })) return;
    const anchor = this.frame.reanchorAt(this.pos.x, this.pos.z);
    this.terrain.onFrameReanchored(this.pos.x, this.pos.z);
    this.opts.onRadio(
      "SISTEMA",
      `Reancoragem geográfica do voo longo: escala corrigida p/ a latitude ${anchor.lat.toFixed(1).replace(".", ",")}° ` +
      `(longitude ${anchor.lon.toFixed(1).replace(".", ",")}°) sem teleporte — terreno e pistas ao redor voltam ao tamanho real.`,
      "system",
    );
  }

  // ------------------------------------------------------------ loop
  private loop = (t: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const rawDt = (t - this.lastT) / 1000;
    const dt = Math.min(0.05, rawDt);
    this.lastT = t;
    if (rawDt > 0.001 && rawDt < 1) {
      const fps = 1 / rawDt;
      this.fpsAvg = this.fpsAvg > 0 ? this.fpsAvg + (fps - this.fpsAvg) * 0.05 : fps;
    }
    // escala dinâmica: tempo de quadro real (rAF) alimenta o controlador
    // com histerese; troca de nível reescala só o canvas 3D
    if (this.dynamicResolutionOn && this.dynRes.update(rawDt * 1000, t)) {
      this.applyRenderScale();
    }

    if (this.paused) {
      // mantém o render e o HUD vivos, mas congela física, tráfego, relógio e áudio
      this.renderFrame();
      this.snapT -= dt;
      if (this.snapT <= 0) {
        this.snapT = 1 / 12;
        this.opts.onSnapshot(this.snapshot(t));
      }
      return;
    }

    // relógio da simulação + iluminação/clima
    this.simMs += dt * 1000 * this.timeScale;
    this.envT += dt;
    if (this.envDirty || this.envT > (this.timeScale > 1 ? 0.4 : 3)) {
      this.envT = 0;
      this.envDirty = false;
      // céu vivo/satélites ancorados no OBSERVADOR (mesma âncora da
      // meteorologia da etapa 4): ADS-B acompanhado, torre ou aeronave
      const followedObs = this.followTarget ? this.resolveFollowView()?.pos : null;
      const obsPos = followedObs ?? (this.cameraMode === "tower" ? this.camera.position : this.pos);
      const [obsLat, obsLon] = this.frame.toLatLon(obsPos.x, obsPos.z);
      this.world.setObserver(obsLat, obsLon, this.opts.airport.elevM + obsPos.y);
      // tráfego real também segue o observador (voo longo): sem isto o
      // ADS-B ficava buscando p/ sempre ao redor da partida
      this.live?.setObserver(obsLat, obsLon);
      this.maybeFetchAirports(obsLat, obsLon);
      this.world.setEnvironment(new Date(this.simMs), this.wx);
      this.wakeSys.setDaylight(this.world.state.daylight);
      this.hemiBase = this.world.hemi.intensity;
      this.applyWeather0();
    }
    this.updateLightning(dt);
    this.flash = Math.max(0, this.flash - dt * 5);
    this.world.hemi.intensity = this.hemiBase + this.flash * 3.5;

    this.maybeReanchor(dt);
    this.physics(dt, t);
    this.weapons.eye.copy(this.camera.position);
    this.weapons.update(dt, this.guide(), t, this.playerState());
    const gAgl = this.pos.y - groundHeight(this.pos.x, this.pos.z);
    const onRunway = !this.crashed && gAgl < this.spec.gearHeight + 1 && insideRunway(this.layout, this.pos.x, this.pos.z, 5) === this.layout.active;
    const trafficEnv = {
      observer: this.camera.position,
      windAt: (agl: number, out: THREE.Vector3) => { this.windVectorAt(agl, t, out); },
      rhoAt: (posY: number) => airDensity(posY + this.opts.airport.elevM, this.opts.airport.elevM, this.wx).rho,
      grip: 1 - 0.4 * clamp(this.wx.precip / 3 + this.wx.snow, 0, 1),
      wakeSample: this.wakeTurbulenceOn && this.wakeSys
        ? (pos: THREE.Vector3, selfId: string) => this.wakeSys.sampleInduced(pos, selfId)
        : null,
      hazardAt: this.envDamageOn
        ? (pos: THREE.Vector3) => envHazardAt(this.envCellsCache, this.wx, pos, {
            elevM: this.opts.airport.elevM, deck: this.envDeckCache,
          })
        : null,
    };
    this.traffic.update(dt, t, { pos: this.pos, vel: this.vel, onGround: gAgl < this.spec.gearHeight + 1, onRunway }, trafficEnv);
    // cópia ADS-B rompida voa no MESMO ambiente (vento/densidade/esteira)
    this.live.update(dt, t, this.pos, this.planeLabelsOn, this.followHex, trafficEnv);
    this.shipSys?.update(dt, this.followTarget ? this.camera.position : this.pos, this.shipLabelsOn);
    this.trailGeoT -= dt;
    if (this.trailGeoT <= 0) {
      this.trailGeoT = 1.5;
      const [tLat, tLon] = this.frame.toLatLon(this.pos.x, this.pos.z);
      const last = this.trailGeo[this.trailGeo.length - 1];
      if (!last || Math.hypot(last[0] - tLat, normalizeLon(last[1] - tLon)) > 0.00025) {
        this.trailGeo.push([tLat, tLon, Math.round(this.pos.y * 3.28084)]);
        if (this.trailGeo.length > 250) this.trailGeo.shift();
      }
    }

    for (const r of this.remotes.values()) {
      if (!r.alive) continue;
      const age = Math.min(1.2, (t - r.t) / 1000);
      const pred = this.remoteTmpA.set(r.st.x + r.st.vx * age, r.st.y + r.st.vy * age, r.st.z + r.st.vz * age);
      const g = r.model.group;
      g.position.lerp(pred, 1 - Math.exp(-8 * dt));
      g.quaternion.slerp(this.remoteTmpQ.set(r.st.qx, r.st.qy, r.st.qz, r.st.qw), 1 - Math.exp(-8 * dt));
      r.model.gear.visible = r.st.gear;
      if (r.model.prop) r.model.prop.rotation.z += dt * 40;
      for (const st of r.model.strobes) st.visible = strobeOnAt(t);
      r.dmg.center.copy(g.position);
      r.dmg.vel = r.dmg.vel ?? new THREE.Vector3();
      r.dmg.vel.set(r.st.vx, r.st.vy, r.st.vz);
      {
        const upS = this.remoteTmpA.set(0, 1, 0).applyQuaternion(g.quaternion);
        const rightS = this.remoteTmpB.set(1, 0, 0).applyQuaternion(g.quaternion);
        const backS = this.remoteTmpC.set(0, 0, 1).applyQuaternion(g.quaternion);
        const spd = Math.hypot(r.st.vx, r.st.vy, r.st.vz);
        this.fx.damageTrail(`mp-smoke-${r.st.id}`, r.st.hp < 50 ? g.position.clone() : null,
          upS, rightS, r.st.hp < 50 ? Math.min(1, 0.4 + (50 - r.st.hp) / 60) : 0,
          { color: [0.12, 0.11, 0.1], alpha: 0.75, width0: 0.8, width1: 8.5, lifeS: 5 },
          backS.multiplyScalar(Math.min(55, spd * 0.32)));
      }
    }

    this.updateWakeContrail(dt);
    this.registry.update(t);
    this.scars.update(t);
    // prédios do OSM: LOD por proximidade/altitude + janelas da noite
    this.cityBuildings?.update(
      dt, this.followTarget ? (this.resolveFollowView()?.pos ?? this.pos) : this.pos,
      gAgl, this.world.state.dark, t,
    );
    // Santos Dumont: reserva procedural (saguão/hangares elegantes,
    // acesos à noite) some SÓ quando o OSM provar cobertura real de
    // terminal+hangares — 2 prédios quaisquer não bastam (regressão
    // 31/12). Uma vez provada, não volta por LOD/distância.
    if (this.opts.airport.icao === "SBRJ") {
      if (this.osmBuildingsOn && this.cityBuildings?.detailCoverage.ready) {
        this.airportDetailReady = true;
      }
      this.world.setAirportFallbackVisible(!this.airportDetailReady);
    }
    this.fx.update(dt);
    this.updateCamera(dt, t);
    this.updateBooms(t);
    this.updateOtherAircraftSound(t);
    this.updateLabelScales();
    this.camVel.copy(this.camera.position).sub(this.lastCam).divideScalar(Math.max(dt, 1e-3));
    this.lastCam.copy(this.camera.position);
    // transição suave da meteorologia do observador entre leituras
    if (this.wxTarget) {
      this.wx = blendWeather(this.wx, this.wxTarget, 1 - Math.exp(-dt / Math.max(0.4, this.wxBlendTau)));
      this.wxBlendApplyT -= dt;
      if (this.wxBlendApplyT <= 0) { this.wxBlendApplyT = 2; this.applyWeather(); }
      if (Math.abs(this.wx.tempC - this.wxTarget.tempC) < 0.05 &&
          Math.abs(this.wx.visM - this.wxTarget.visM) < 50 &&
          Math.abs(this.wx.windMs - this.wxTarget.windMs) < 0.05 &&
          Math.abs(this.wx.pressureHpa - this.wxTarget.pressureHpa) < 0.05) {
        this.wx = this.wxTarget;
        this.wxTarget = null;
        this.applyWeather();
      }
    }
    this.extinctionT -= dt;
    if (this.extinctionT <= 0) {
      this.extinctionT = 0.25;
      this.applyAtmosphericExtinction();
      this.applyCurvatureToAircraft();
    }
    this.applyPrecipAltitude();
    // Na cabine, a chuva ambiente é excluída do volume ao redor do
    // olho (nada de gota dentro do cockpit); fora, spray normal.
    this.precip.update(dt, this.camera.position, this.camVel, {
      insideCockpit: this.cameraMode === "cockpit" && !this.followTarget && this.crashZoomK < 0.05,
    });
    const followPos = this.followTarget ? this.resolveFollowView()?.pos ?? this.pos : this.pos;
    this.world.update(dt, t, this.camera, this.cameraMode === "tower" || this.cameraMode === "flyby" ? this.pos : this.camera.position, this.windVec, followPos, this.inCloud, this.inCB, this.simMs);
    // tiles SEMPRE sob quem está sendo assistido (aeronave própria ou
    // voo ADS-B acompanhado viajando p/ outro estado): o streaming
    // segue o observador, sem limite final sem solo/mapa embaixo
    this.terrain.update(followPos.x, followPos.z, t);
    this.world.updateShadow(this.pos);
    this.updateHeatHaze(t);

    this.renderFrame();

    this.snapT -= dt;
    if (this.snapT <= 0) {
      this.snapT = 1 / 12;
      this.opts.onSnapshot(this.snapshot(t));
    }
  };

  /** mantém a precipitação coerente com o vento atual */
  private precipBase: { mode: "rain" | "snow"; intensity: number; hail: number } = { mode: "rain", intensity: 0, hail: 0 };
  private precipK = -1;
  /**
   * Precipitação em partículas perto da aeronave. Clássico: regional
   * (chove em todo lugar abaixo do teto das nuvens). Etapa 9 ligada:
   * LOCALIZADA — só dentro da cortina da célula (ou sob deck
   * stratiforme fechado); fora da cortina, zero mesmo em tempestade
   * regional, e o tipo (chuva/neve/granizo/congelante) vem da célula.
   */
  private applyPrecipAltitude() {
    const k = 1 - aboveCloudK(this.pos.y, this.world.clouds.ceilingM());
    if (this.cloudShadowRainOn) {
      const lp = this.localPrecip;
      const mode = lp.kind === "snow" ? "snow" : "rain";
      const intensity = lp.intensity01 * k;
      const hail = lp.hail01 * k;
      const sig = intensity * 4 + hail * 2 + (mode === "snow" ? 10 : 0);
      if (Math.abs(sig - this.precipK) < 0.05) return;
      this.precipK = sig;
      this.precip.set(mode, intensity, this.windVec, hail);
      return;
    }
    const b = this.precipBase;
    if (Math.abs(k - this.precipK) < 0.02) return;
    this.precipK = k;
    this.precip.set(b.mode, b.intensity * k, this.windVec, b.hail * k);
  }
  private applyWeather0() {
    this.precipK = -1;
    this.applyPrecipAltitude();
  }

  /** Projeta os cones de exaustão p/ a tela e alimenta o passe de refração. */
  private updateHeatHaze(now: number) {
    const hp = this.heatPass;
    if (!hp) return;
    const u = hp.uniforms;
    u.uTime.value = now / 1000;
    u.uAspect.value = this.camera.aspect;
    let count = 0;
    if (this.heat.strength > 0.01 && !this.crashed && !this.followTarget) {
      const back = new THREE.Vector3(0, 0, 1).applyQuaternion(this.model.group.quaternion);
      const exList = (this.model.exhausts.length ? this.model.exhausts : [new THREE.Vector3(0, 0, this.spec.length * 0.5)]).slice(0, 4);
      const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
      for (const ex of exList) {
        const start = this.model.group.localToWorld(ex.clone()).addScaledVector(back, 0.8); // começa ATRÁS da saída/fogo, sem cobrir a turbina
        let end = start.clone().addScaledVector(back, this.heat.length);
        // se o fim do cone cruza p/ trás da câmera (chase colada), encurta o
        // segmento até 2 m à frente dela p/ a projeção não inverter
        const camZ = (v: THREE.Vector3) => v.clone().applyMatrix4(this.camera.matrixWorldInverse).z;
        const z0 = camZ(start), z1 = camZ(end);
        if (z0 > -1.5) continue;
        if (z1 > -2) end = start.clone().lerp(end, clamp((-2 - z0) / Math.max(0.001, z1 - z0), 0.05, 1));
        const dist = this.camera.position.distanceTo(start);
        if (dist > 900) continue;
        const a = start.clone().project(this.camera);
        const b = end.clone().project(this.camera);
        if (a.z > 1 || a.z < -1 || b.z > 1) continue; // atrás da câmera (ex.: cockpit olhando p/ frente)
        const r0 = this.heat.radius / Math.max(1, 2 * dist * tanHalf);
        const r1 = this.heat.radiusEnd / Math.max(1, 2 * dist * tanHalf);
        (u.uCones.value as THREE.Vector4[])[count].set(a.x * 0.5 + 0.5, a.y * 0.5 + 0.5, b.x * 0.5 + 0.5, b.y * 0.5 + 0.5);
        (u.uParams.value as THREE.Vector4[])[count].set(r0, r1, this.heat.strength, count * 1.37 + 0.5);
        (u.uPlume.value as THREE.Vector4[])[count].set(this.heat.peakFrac, this.heat.decay, this.heat.speedScale, 0);
        count++;
      }
    }
    u.uCount.value = count;
    // sem cone (cockpit olhando p/ frente, motor frio): pula o passe
    // de tela cheia inteiro — era uma cópia fullscreen por quadro à toa
    hp.enabled = count > 0;
  }

  private snapshot(now: number): Snapshot {
    const eu = new THREE.Euler().setFromQuaternion(this.quat, "YXZ");
    const fwd = this.forward();
    let heading = (Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI;
    if (heading < 0) heading += 360;
    const gs = this.vel.length();
    const groundY = groundHeight(this.pos.x, this.pos.z);
    const elev = this.opts.airport.elevM;
    const radar: Snapshot["radar"] = [];
    const range = 8000;
    const cosH = Math.cos((-heading * Math.PI) / 180), sinH = Math.sin((-heading * Math.PI) / 180);
    const push = (wx: number, wz: number, kind: "traffic" | "hostile" | "player") => {
      const dx = wx - this.pos.x, dz = wz - this.pos.z;
      const rx = dx * cosH - dz * sinH, ry = dx * sinH + dz * cosH;
      if (Math.abs(rx) < range && Math.abs(ry) < range) radar.push({ x: rx / range, y: -ry / range, kind });
    };
    for (const p of this.traffic.planes) if (p.state === "ok" && this.npcActive(p)) push(p.pos.x, p.pos.z, "traffic");
    for (const c of this.live.contacts()) push(c.pos.x, c.pos.z, "traffic");
    for (const d of this.registry.items) if (d.alive && d.team === "hostile") push(d.center.x, d.center.z, "hostile");
    for (const r of this.remotes.values()) if (r.alive) push(r.model.group.position.x, r.model.group.position.z, "player");
    const atm = airDensity(this.pos.y + elev, elev, this.wx);
    const tas = this.vel.clone().sub(this.windVec).length();
    const w = this.wx;
    const trueAltFt = (this.pos.y + elev) * FT;
    const ff = failureFactors(this.failures);
    const skySt = this.world.skyState();
    const horizonSt = this.world.horizonState();
    const shadowSt = this.world.shadowRainState();
    const marks = speedMarksKt({
      stallSpeedMs: this.spec.stallSpeed * (this.envFx?.stallSpeedFactor ?? 1), massKg: this.currentMassKg, refMassKg: this.spec.mass,
      flaps: this.flaps, gearDown: this.gearDown(), gForce: this.onGroundNow ? 1 : this.gForce,
      maxSpeedMs: this.spec.maxSpeed, sigma: atm.sigma,
    });
    return {
      speedKt: gs * KTS,
      ias: tas * KTS * Math.sqrt(atm.sigma)
        * (1 - 0.85 * ff.pitot)
        * (ff.pitot > 0 ? 1 + 0.06 * Math.sin(now / 370) * ff.pitot : 1),
      mach: tas / atm.a,
      altFt: indicatedAltFt(trueAltFt, w.pressureHpa, this.altimeterQnh),
      trueAltFt,
      qnhSet: this.altimeterQnh,
      vsKt: marks.vsKt, vrKt: marks.vrKt, vneKt: marks.vneKt,
      aglFt: Math.max(0, (this.pos.y - groundY - this.spec.gearHeight) * FT),
      vsFpm: this.vel.y * 196.85,
      headingDeg: heading,
      pitchDeg: (eu.x * 180) / Math.PI,
      rollDeg: (-eu.z * 180) / Math.PI,
      throttle: this.throttle,
      engineOn: this.engineOn,
      rpm: this.rpm,
      afterburner: this.engineOn && this.spec.afterburner && this.eng > 0.9,
      gForce: this.gForce,
      fuelPct: this.fuel * 100,
      gear: this.gearDown(),
      gearPos: this.gearPos,
      gearLegsOn: this.gearLegsOn,
      gearLegs: (() => {
        const ind = gearIndicators(this.gearLegs, this.gear);
        const one = (id: GearLegId) => ({
          pos: this.gearLegs[id].pos, locked: this.gearLegs[id].locked,
          health: this.gearLegs[id].health, collapsed: this.gearLegs[id].collapsed,
          ind: ind[id],
        });
        return { nose: one("nose"), left: one("left"), right: one("right") };
      })(),
      flaps: this.flaps,
      brake: this.brake,
      brakeProg: Math.max(this.brakeProg, this.brake ? 1 : 0),
      stall: !this.crashed && this.stallFlag,
      trimPct: Math.round(this.trimPilot * 100),
      overspeed: gs > this.spec.maxSpeed * 0.97,
      lostParts: [...this.lostParts].map((p) => PART_LABEL[p]),
      overspeedStress: this.overspeedSt.warning,
      onGround: this.onGroundNow,
      crashed: this.crashed,
      autoRespawn: this.autoRespawn,
      score: this.score, callsign: this.opts.callsign,
      kills: this.kills,
      weapon: this.weapon,
      ammo: { ...this.ammo },
      cm: { ...this.cm },
      threat: this.weapons.warning,
      lock: this.lockTarget ? { name: this.lockTarget.name, dist: this.lockTarget.center.distanceTo(this.pos) } : null,
      camera: this.cameraMode,
      airspaceWarning: this.airspaceWarning,
      radar,
      time: now,
      hp: Math.max(0, this.hp),
      hpMax: this.hpMax,
      hitFlash: Math.max(0, 1 - (now - this.lastHit) / 700),
      engineFire: !this.crashed && (ff.engineFire > 0.05 || (this.localizedDamageOn
        ? this.partDmg.fire.engine > 0.05 || this.partDmg.fire.tank > 0.05
        : this.hp < this.hpMax * 0.3)),
      repair: this.repairT / 4,
      towerAlive: this.world.towerAlive(),
      runway: this.layout.activeIdent,
      mouse: { on: this.mouseMode, x: this.mouse.x, y: this.mouse.y },
      rudderCoupled: this.rudderCoupled,
      massKg: Math.round(this.currentMassKg),
      fuelKg: Math.round(this.currentFuelKg),
      weaponsKg: Math.round(this.currentWeaponsKg),
      gearCompression: this.gearCompression,
      inCloud: this.inCloud,
      inCB: this.inCB,
      paused: this.paused,
      muted: this.muted,
      audioLocked: !this.muted && (!this.audio || this.audio.locked),
      followHex: this.followHex,
      followObject: this.followObjectInfo(),
      followed: this.followHex ? this.live.getFollowView(this.followHex)?.info ?? null : null,
      spoiler: this.spoilerPos,
      speedBrake: this.speedBrakePos,
      lights: ff.electrical > 0.6
        ? { nav: false, beacon: false, strobe: false, landing: false, cockpit: false }
        : { ...this.lights },
      warDeclared: this.warDeclared,
      shapePhysics: this.shapePhysics,
      calculatedEffects: this.calculatedEffectsOn,
      physicalAtmosphere: this.physicalAtmosphereOn,
      geometryCollision: this.geometryCollisionOn,
      osmBuildings: this.osmBuildingsOn,
      osmBuildingsActive: this.cityBuildings?.activeCount ?? 0,
      mcpControl: {
        bridgeActive: this.mcpArb.bridgeActive, paused: this.mcpArb.paused,
        mode: mcpCommandMode(this.mcpArb, this.mcpAuto.on, this.mcpStick.active),
        latched: [...this.mcpArb.latched], autopilotOn: this.mcpAuto.on,
      },
      livingSky: this.livingSkyOn,
      moonIllumPct: Math.round(skySt.moonIllum * 100),
      moonPhase: skySt.moonPhase,
      realSatellites: this.realSatellitesOn,
      satellitesVisible: skySt.satellitesVisible,
      meteors: this.meteorsOn,
      meteorSummary: skySt.meteorSummary,
      meteorsPerHour: skySt.meteorsPerHour,
      horizonCurvature: this.horizonCurvatureOn,
      horizonDipDeg: horizonSt.dipDeg,
      horizonDistanceKm: horizonSt.distanceKm,
      precipOptics: this.precipOpticsOn,
      wxRadarOrganic: this.wxRadarOrganicOn,
      cloudShadowRain: this.cloudShadowRainOn,
      wakeTurbulence: this.wakeTurbulenceOn,
      wakeSegments: this.wakeSys?.wakeCount ?? 0,
      wakeInducedMs: Math.round(this.wakeInducedMs * 10) / 10,
      contrail: this.contrailOn,
      contrailSegments: this.wakeSys?.contrailCount ?? 0,
      contrailForms: this.contrailPlayer.forms,
      contrailMarginC: Math.round(this.contrailPlayer.marginC * 10) / 10,
      contrailRhIcePct: Math.round(this.contrailPlayer.rhIce01 * 100),
      contrailPersistent: this.contrailPlayer.persistent,
      otherAircraftSound: this.otherAircraftSoundOn,
      npcPhysics: this.npcPhysicsOn,
      npcPhysicsLabel: this.traffic ? this.traffic.lodLabel() : "",
      npcsOn: this.npcsOn,
      emittersActive: this.audio?.emitterStats.active ?? 0,
      emittersLabel: this.audio?.emitterStats.labels ?? "",
      impactSound: this.impactSoundOn,
      localizedDamage: this.localizedDamageOn,
      damageSummary: damageSummary(this.partDmg),
      adsbRupture: this.adsbRuptureOn,
      adsbRuptureLabel: this.live ? this.live.ruptureLabel() : "",
      ships: this.shipsOn,
      shipsLabel: this.shipSys ? this.shipSys.summary() : "",
      oceanMode: this.oceanMode,
      fps: Math.round(this.fpsAvg),
      dynamicResolution: this.dynamicResolutionOn,
      renderScalePct: Math.round((this.dynamicResolutionOn ? this.dynRes.fraction : 1) * 100),
      renderPixelRatio: Math.round(this.renderer.getPixelRatio() * 100) / 100,
      labelMode: this.labelMode,
      envDamage: this.envDamageOn,
      envSummary: envSummary(this.envHazard, this.envState, this.antiIceOn),
      longFlight: this.longFlightOn,
      longFlightSummary: (() => {
        const [lat, lon] = this.frame.toLatLon(this.pos.x, this.pos.z);
        let nearestIcao: string | null = null, nearestDistM: number | null = null;
        for (const a of AIRPORTS) {
          const d = greatCircleM(lat, lon, a.lat, a.lon);
          if (nearestDistM === null || d < nearestDistM) { nearestDistM = d; nearestIcao = a.icao; }
        }
        const shift = this.longFlightOn
          ? renderShiftFor(this.camera.position.x, this.camera.position.z)
          : { x: 0, z: 0 };
        return longFlightSummary({
          lat, lon, anchorLat: this.frame.lat0,
          scaleErr: this.frame.scaleErrorAt(lat),
          reanchors: this.frame.reanchors,
          renderShiftM: Math.hypot(shift.x, shift.z),
          nearestIcao, nearestDistM,
        });
      })(),
      icePct: Math.round(this.envState.ice01 * 100),
      antiIce: this.antiIceOn,
      hail01: this.envHazard.hail01,
      shear01: this.envHazard.shear01,
      radioOut: this.envState.radioOutT > 0 || ff.radioOut,
      followMode: this.followMode,
      hybridSound: this.hybridSoundOn,
      sampleBankStatus: this.audio?.sampleBankStatus ?? "procedural (áudio ainda não iniciado)",
      cloudShadows: shadowSt.shadows,
      precipCurtains: shadowSt.curtains,
      localPrecip01: this.localPrecip.intensity01,
      localPrecipKind: this.localPrecip.kind,
      opticsPrimary: horizonSt.primary,
      opticsGlory: horizonSt.glory,
      opticsFogbow: horizonSt.fogbow,
      opticsHalo: horizonSt.halo,
      shapeGeo: this.shapeGeometry ? {
        source: this.shapeGeometry.source,
        cgStationPct: Math.round(this.shapeGeometry.cgStation * 100),
        wingArea: Math.round(this.shapeGeometry.wingArea * 10) / 10,
        tailArea: Math.round(this.shapeGeometry.tailArea * 10) / 10,
        wingArmM: Math.round(this.shapeGeometry.wingZ * 100) / 100,
        tailArmM: Math.round(this.shapeGeometry.tailZ * 10) / 10,
        thrustYM: Math.round(this.shapeGeometry.thrustY * 100) / 100,
      } : null,
      simMs: this.simMs,
      timeScale: this.timeScale,
      sunEl: this.world.state.elev,
      wx: {
        summary: w.summary, tempC: w.tempC, wind: windText(w), windKt: windKt(w), windDir: w.windDir,
        visKm: w.visM / 1000, cloud: w.cloud, qnh: Math.round(w.pressureHpa), precip: Math.max(w.precip, w.snow), live: w.source === "live", simulated: w.source === "simulated",
        mode: this.wxMode, preset: this.wxMode === "manual" ? (this.wxSettings?.preset ?? "custom") : null,
      },
      failures: describeFailures(this.failures, Date.now()),
      adsb: this.live.info(),
    };
  }


  // ------------------------------------------------- clima manual/live (MCP + Opções)
  /** Aplica clima manual com transição suave (blend), sem salto de física. */
  private applyManualWeather(settings: SimWeatherSettings, transitionSec: number, announce: string) {
    this.wxMode = "manual";
    this.wxSettings = settings;
    this.wxBlendTau = Math.max(0.4, transitionSec / 3);
    this.wxTarget = simWeatherToWeather(settings);
    this.wxBlendApplyT = 0;
    this.opts.onRadio("SISTEMA", announce, "system");
  }

  /** Volta ao clima real: busca já na posição do observador e mistura suave. */
  private async applyLiveWeather(transitionSec: number) {
    this.wxMode = "live";
    this.wxBlendTau = Math.max(0.4, transitionSec / 3);
    const [lat, lon] = this.frame.toLatLon(this.pos.x, this.pos.z);
    const w = await fetchWeather(lat, lon, 6000);
    if (this.disposed || this.wxMode !== "live") return;
    if (w.source === "live") {
      this.wxTarget = w;
      this.wxBlendApplyT = 0;
      this.wxObserverFix = { lat, lon, atMs: Date.now() };
      this.wxCellCache.set(weatherCellKey(lat, lon), { t: Date.now(), wx: w });
    }
  }

  /** Opções do Chris (prioridade local): trava o canal weather p/ o MCP até F8. */
  setWeatherLocal(choice: "live" | SimPresetId) {
    this.localTakeover(["weather"]);
    if (choice === "live") {
      void this.applyLiveWeather(18);
      this.opts.onRadio("SISTEMA", "🌦 Clima REAL religado nas Opções (MCP não mexe no clima até F8).", "system");
    } else {
      const settings = applySimPreset(choice);
      this.applyManualWeather(settings, 18,
        `🌦 Clima manual nas Opções: ${settings.preset} (MCP não mexe no clima até F8).`);
    }
  }

  /** set_weather do MCP: validação clara, edição parcial, preset, live on/off. */
  private mcpSetWeather(a: Record<string, unknown>): { ok: boolean; message: string } {
    const current = this.wxSettings ?? weatherToSimSettings(this.wx);
    const req = parseMcpWeather(a, current);
    if (req.errors.length) return { ok: false, message: `set_weather recusado: ${req.errors.join("; ")}` };
    if (req.live === true) {
      void this.applyLiveWeather(req.transitionSec);
      return { ok: true, message: `clima real (live) religado, transição ~${req.transitionSec}s` };
    }
    if (req.settings) {
      const st = req.settings;
      this.applyManualWeather(st, req.transitionSec,
        `🌦 Clima manual via MCP: ${st.preset === "custom" ? "personalizado" : st.preset}, vento ${String(st.windDir).padStart(3, "0")}°/${st.windKt}kt rajada ${st.gustKt}kt, ${st.tempC}°C, QNH ${st.qnh}, umidade ${st.humidity}%, nuvem ${Math.round(st.cloudCover * 100)}% base ${st.cloudBaseM}m, chuva ${st.rainMmH}mm/h, vis ${st.visKm}km.`);
      return { ok: true, message: `clima manual aplicado (${st.preset}), transição ~${req.transitionSec}s — get_weather mostra o detalhe` };
    }
    // live:false sem campos: congela o clima vigente como manual
    this.applyManualWeather(current, req.transitionSec, "🌦 Clima real desligado via MCP — manual a partir do clima vigente.");
    return { ok: true, message: "clima real desligado; manual a partir do vigente" };
  }

  // ------------------------------------------------- defeitos injetados (MCP)
  private mcpInjectFailure(a: Record<string, unknown>): { ok: boolean; message: string } {
    const parsed = parseInjectFailure(a);
    if ("error" in parsed) return { ok: false, message: `inject_failure recusado: ${parsed.error}` };
    injectFailure(this.failures, parsed.kind, parsed.intensity, Date.now());
    this.opts.onRadio("SISTEMA",
      `⚠ DEFEITO INJETADO (MCP): ${FAILURE_LABEL[parsed.kind].toUpperCase()} ${Math.round(parsed.intensity * 100)}%`,
      "system");
    if (parsed.kind === "engine_fire") this.audio?.noiseBurst(0.6, 0.5, 400, "lowpass");
    return { ok: true, message: `${parsed.kind} injetado a ${Math.round(parsed.intensity * 100)}%` };
  }

  private mcpClearFailures(a: Record<string, unknown>): { ok: boolean; message: string } {
    const raw = a.kind ?? a.failure ?? a.type;
    if (raw !== undefined && raw !== "all" && raw !== "todos") {
      const kind = parseFailureKind(raw);
      if (!kind) return { ok: false, message: `clear_failures recusado: kind inválido: ${String(raw)}` };
      const removed = clearFailures(this.failures, kind);
      if (kind === "icing") this.failIce01 = 0;
      if (removed.length) this.opts.onRadio("SISTEMA", `🔧 Defeito reparado: ${FAILURE_LABEL[kind]}.`, "system");
      return { ok: true, message: removed.length ? `${kind} reparado` : `${kind} não estava ativo` };
    }
    const removed = clearFailures(this.failures);
    this.failIce01 = 0;
    if (removed.length) this.opts.onRadio("SISTEMA", `🔧 Todos os defeitos injetados reparados (${removed.join(", ")}). Dano real de colisão/guerra não é afetado.`, "system");
    return { ok: true, message: removed.length ? `reparados: ${removed.join(", ")}` : "nenhum defeito injetado ativo" };
  }

  /** Opções do Chris: reparar defeitos localmente trava o canal failures até F8. */
  clearFailuresLocal() {
    this.localTakeover(["failures"]);
    this.mcpClearFailures({});
  }

  // ------------------------------------------------- tráfego via MCP
  private findNpc(a: Record<string, unknown>): TrafficPlane | null {
    const id = typeof a.id === "string" ? a.id : "";
    const cs = typeof a.callsign === "string" ? a.callsign.toUpperCase() : "";
    return this.traffic?.planes.find((x) => x.id === id || x.callsign.toUpperCase() === cs) ?? null;
  }

  /** Waypoints de rota simples (lat/lon/alt/vel) + pouso no circuito se pedido. */
  private routeWps(
    plane: TrafficPlane,
    route: { lat: number; lon: number; altitudeFt?: number; speedKt?: number }[],
    land: boolean, loop: boolean,
  ): TrafficWP[] {
    const elev = this.opts.airport.elevM;
    const wps: TrafficWP[] = route.map((r) => {
      const w = this.frame.toWorld(r.lat, r.lon);
      return {
        pos: new THREE.Vector3(w.x, Math.max(60, (r.altitudeFt ?? 3000) * 0.3048 - elev), w.z),
        speed: Math.max(35, Math.min(320, (r.speedKt ?? 180) * 0.514444)),
        phase: "downwind" as const, radius: 420,
      };
    });
    if (land) {
      const circ = this.traffic.circuitWps(plane.spec);
      const baseIdx = circ.findIndex((w) => w.phase === "base");
      wps.push(...circ.slice(baseIdx >= 0 ? baseIdx : 0));
    } else if (!loop) {
      // sem pouso nem loop: entra no circuito depois da rota
      const circ = this.traffic.circuitWps(plane.spec);
      const dwIdx = circ.findIndex((w) => w.phase === "downwind");
      wps.push(...circ.slice(dwIdx >= 0 ? dwIdx : 0));
    }
    return wps;
  }

  private parseRoute(a: Record<string, unknown>):
    { route: { lat: number; lon: number; altitudeFt?: number; speedKt?: number }[] } | { error: string } {
    if (!Array.isArray(a.route) || a.route.length === 0) return { error: "route: lista de {lat,lon,altitudeFt?,speedKt?} obrigatória" };
    if (a.route.length > 12) return { error: "route: máximo 12 waypoints" };
    const route = [];
    for (const r of a.route as Record<string, unknown>[]) {
      const lat = r?.lat, lon = r?.lon;
      if (typeof lat !== "number" || typeof lon !== "number" || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        return { error: `route: waypoint inválido ${JSON.stringify(r)}` };
      }
      route.push({
        lat, lon,
        altitudeFt: typeof r.altitudeFt === "number" ? r.altitudeFt : undefined,
        speedKt: typeof r.speedKt === "number" ? r.speedKt : undefined,
      });
    }
    return { route };
  }

  /** spawn_npc: cria NPC (circuito, decolagem, posição ou rota). Limites duros. */
  private mcpSpawnNpc(a: Record<string, unknown>): { ok: boolean; message: string } {
    if (!this.traffic) return { ok: false, message: "tráfego ainda não montado" };
    const total = this.traffic.planes.length;
    const mcpCount = this.traffic.planes.filter((p) => p.mcpCreated).length;
    if (total >= 12) return { ok: false, message: `limite de tráfego atingido (${total}/12 NPC) — remova um NPC MCP antes` };
    if (mcpCount >= 8) return { ok: false, message: `limite de NPC criados via MCP (${mcpCount}/8)` };
    const aircraftId = typeof a.aircraft === "string" ? a.aircraft : "c172";
    if (!AIRCRAFT.some((x) => x.id === aircraftId)) {
      return { ok: false, message: `aircraft inválida: ${aircraftId} (válidas: ${AIRCRAFT.map((x) => x.id).join(", ")})` };
    }
    const callsign = (typeof a.callsign === "string" && a.callsign.trim()
      ? a.callsign.trim().toUpperCase().slice(0, 24)
      : `MCP${mcpCount + 1}`);
    if (this.traffic.planes.some((p) => p.callsign.toUpperCase() === callsign)) {
      return { ok: false, message: `callsign já em uso: ${callsign}` };
    }
    const mode = typeof a.mode === "string" ? a.mode : (a.route ? "route" : a.lat !== undefined ? "position" : "circuit");
    const idx = 100 + mcpCount;
    const id = `mcp-${Date.now().toString(36)}-${mcpCount}`;
    let plane: TrafficPlane;
    if (mode === "circuit" || mode === "takeoff") {
      plane = this.traffic.createPlane(aircraftId, callsign, idx, { id, mcpCreated: true, start: 0, holdTimer: 3 });
    } else if (mode === "position" || mode === "route") {
      const lat = typeof a.lat === "number" ? a.lat : null;
      const lon = typeof a.lon === "number" ? a.lon : null;
      const altFt = typeof a.altitudeFt === "number" ? a.altitudeFt : 3000;
      const speedKt = typeof a.speedKt === "number" ? a.speedKt : 180;
      const headingDeg = typeof a.headingDeg === "number" ? a.headingDeg : 90;
      if (altFt < 200 || altFt > 45000) return { ok: false, message: `altitudeFt fora da faixa 200..45000: ${altFt}` };
      if (speedKt < 60 || speedKt > 600) return { ok: false, message: `speedKt fora da faixa 60..600: ${speedKt}` };
      let startLat = lat, startLon = lon;
      if (startLat === null || startLon === null) {
        // sem posição: nasce a 15 km do jogador, no rumo pedido
        const [plat, plon] = this.frame.toLatLon(this.pos.x, this.pos.z);
        const brg = (headingDeg * Math.PI) / 180;
        startLat = plat + (Math.cos(brg) * 15) / 111.32;
        startLon = plon + (Math.sin(brg) * 15) / (111.32 * Math.cos((plat * Math.PI) / 180));
      }
      const w = this.frame.toWorld(startLat, startLon);
      const elev = this.opts.airport.elevM;
      const pos = new THREE.Vector3(w.x, Math.max(80, altFt * 0.3048 - elev), w.z);
      const hdgRad = (headingDeg * Math.PI) / 180;
      const spd = speedKt * 0.514444;
      const vel = new THREE.Vector3(Math.sin(hdgRad) * spd, 0, -Math.cos(hdgRad) * spd);
      plane = this.traffic.createPlane(aircraftId, callsign, idx, {
        id, mcpCreated: true, pos, vel, holdTimer: 0,
        wps: [{ pos: pos.clone().addScaledVector(vel, 120), speed: spd, phase: "downwind", radius: 420 }],
        start: 0,
      });
      plane.gearPos = 0; plane.flapsPos = 0; plane.eng = 0.7;
      if (mode === "route") {
        const parsed = this.parseRoute(a);
        if ("error" in parsed) { this.traffic.removePlane(plane); return { ok: false, message: parsed.error }; }
        this.traffic.setRoute(plane, this.routeWps(plane, parsed.route, a.land === true, a.loop === true));
      } else if (a.land === true) {
        this.traffic.setCircuit(plane, "base");
      }
    } else {
      return { ok: false, message: `mode inválido: ${mode} (circuit|takeoff|position|route)` };
    }
    this.opts.onRadio("SISTEMA", `✈ NPC criado via MCP: ${callsign} (${aircraftId}, ${mode}).`, "system");
    return { ok: true, message: `NPC ${callsign} criado (id ${plane.id}, ${aircraftId}, modo ${mode}) — ${total + 1}/12 no tráfego${this.npcsOn ? "" : " (NPCs do circuito estão DESLIGADOS nas Opções, mas NPC criado via MCP continua ativo)"}` };
  }

  /** command_npc: rota, rumo/altitude/velocidade, pouso, decolagem, circuito. */
  private mcpCommandNpc(a: Record<string, unknown>): { ok: boolean; message: string } {
    const plane = this.findNpc(a);
    if (!plane) return { ok: false, message: "NPC não encontrado (id/callsign)" };
    if (!this.npcActive(plane)) return { ok: false, message: `${plane.callsign} é NPC do circuito e os NPCs estão DESLIGADOS nas Opções — religue a opção NPCs para comandá-lo (NPC criado via MCP continua ativo mesmo desligado)` };
    const cmd = typeof a.command === "string" ? a.command : "";
    const now = performance.now();
    switch (cmd) {
      case "go_around": {
        plane.goAround = true; plane.goAroundFrom = plane.pos.clone();
        const circ = this.traffic.circuitWps(plane.spec);
        plane.wps = circ;
        plane.wpIndex = Math.max(0, circ.findIndex((w) => w.phase === "climb"));
        break;
      }
      case "hold": plane.holdTimer = Math.max(plane.holdTimer, typeof a.seconds === "number" ? a.seconds : 60); break;
      case "release": plane.goAround = false; plane.holdTimer = 0; break;
      case "land": this.traffic.setCircuit(plane, "base"); break;
      case "circuit": this.traffic.setCircuit(plane); break;
      case "takeoff": {
        const phase = plane.wps[plane.wpIndex]?.phase;
        if (phase !== "hold" && phase !== "lineup" && plane.pos.y > 120) {
          return { ok: false, message: `${plane.callsign} já está voando — takeoff só no solo (use land/circuit)` };
        }
        this.traffic.setCircuit(plane, "hold");
        plane.holdTimer = Math.min(plane.holdTimer, 3);
        break;
      }
      case "route": {
        const parsed = this.parseRoute(a);
        if ("error" in parsed) return { ok: false, message: parsed.error };
        this.traffic.setRoute(plane, this.routeWps(plane, parsed.route, a.land === true, a.loop === true));
        break;
      }
      case "heading": case "altitude": case "speed": {
        const [lat, lon] = this.frame.toLatLon(plane.pos.x, plane.pos.z);
        const headingDeg = typeof a.headingDeg === "number" ? a.headingDeg
          : ((Math.atan2(plane.vel.x, -plane.vel.z) * 180) / Math.PI + 360) % 360;
        const altFt = typeof a.altitudeFt === "number" ? a.altitudeFt
          : (plane.pos.y + this.opts.airport.elevM) / 0.3048;
        const speedKt = typeof a.speedKt === "number" ? a.speedKt : plane.vel.length() / 0.514444;
        if (altFt < 200 || altFt > 45000) return { ok: false, message: `altitudeFt fora da faixa 200..45000: ${altFt}` };
        if (speedKt < 60 || speedKt > 600) return { ok: false, message: `speedKt fora da faixa 60..600: ${speedKt}` };
        const brg = (headingDeg * Math.PI) / 180;
        const distKm = 35;
        const tLat = lat + (Math.cos(brg) * distKm) / 111.32;
        const tLon = lon + (Math.sin(brg) * distKm) / (111.32 * Math.cos((lat * Math.PI) / 180));
        this.traffic.setRoute(plane,
          this.routeWps(plane, [{ lat: tLat, lon: tLon, altitudeFt: altFt, speedKt }], a.land === true, false));
        break;
      }
      default:
        return { ok: false, message: `command inválido: ${cmd} (go_around|hold|release|land|takeoff|circuit|route|heading|altitude|speed)` };
    }
    void now;
    return { ok: true, message: `${plane.callsign}: ${cmd} aplicado` };
  }

  private mcpRemoveNpc(a: Record<string, unknown>): { ok: boolean; message: string } {
    const plane = this.findNpc(a);
    if (!plane) return { ok: false, message: "NPC não encontrado (id/callsign)" };
    if (!plane.mcpCreated) return { ok: false, message: `${plane.callsign} é do circuito padrão — só NPC criado via MCP pode ser removido` };
    this.traffic.removePlane(plane);
    this.opts.onRadio("SISTEMA", `✈ NPC removido via MCP: ${plane.callsign}.`, "system");
    return { ok: true, message: `${plane.callsign} removido` };
  }

  /** speak: texto vira voz sintetizada com efeito de rádio, ATC ou piloto. */
  private mcpSpeak(a: Record<string, unknown>): { ok: boolean; message: string } {
    const text = typeof a.text === "string" ? a.text.trim() : "";
    if (!text) return { ok: false, message: "speak recusado: text obrigatório" };
    if (text.length > 400) return { ok: false, message: "speak recusado: text máximo 400 caracteres" };
    const role = a.role === "pilot" ? "pilot" : a.role === "atc" || a.role === undefined ? "atc" : null;
    if (!role) return { ok: false, message: `role inválido: ${String(a.role)} (atc|pilot)` };
    const from = (typeof a.from === "string" && a.from.trim() ? a.from.trim() : role === "atc" ? "TORRE" : "TRÁFEGO").slice(0, 40);
    const langRaw = typeof a.language === "string" ? a.language.toLowerCase() : undefined;
    const lang = langRaw === "pt" || langRaw === "en" || langRaw === "es" ? langRaw
      : langRaw === undefined ? resolveAtcLanguage(this.atcLanguageMode, from) : null;
    if (!lang) return { ok: false, message: `language inválido: ${langRaw} (pt|en|es)` };
    const genderRaw = typeof a.gender === "string" ? a.gender.toLowerCase() : undefined;
    const gender = genderRaw === "male" || genderRaw === "masculino" ? "male" as const
      : genderRaw === "female" || genderRaw === "feminino" ? "female" as const
      : genderRaw === undefined ? undefined : null;
    if (gender === null) return { ok: false, message: `gender inválido: ${genderRaw} (male|female)` };
    // sem gênero explícito, o timbre consistente da estação/aeronave
    // (hash) decide na página; com gênero, ele prevalece nesta fala
    this.opts.onRadio(from.toUpperCase(), text, role, lang, gender);
    return { ok: true, message: `falando como ${role} (${from}, ${lang}${gender ? `, ${gender}` : ""}) com efeito de rádio` };
  }

  // ------------------------------------------------------------ MCP
  /** Estado COMPLETO p/ MCP: telemetria, guerra, clima, tráfego, aeroportos.
   *  Quem conecta escolhe o que quer saber (ferramentas filtram daqui). */
  mcpState() {
    const snap = this.ready ? this.snapshot(performance.now()) : null;
    const [lat, lon] = this.frame.toLatLon(this.pos.x, this.pos.z);
    const distKm = (a: { lat: number; lon: number }) => {
      const dLa = (a.lat - lat) * 111.32, dLo = (a.lon - lon) * 111.32 * Math.cos((lat * Math.PI) / 180);
      return Math.hypot(dLa, dLo);
    };
    const bearing = (a: { lat: number; lon: number }) =>
      ((Math.atan2((a.lon - lon) * Math.cos((lat * Math.PI) / 180), a.lat - lat) * 180) / Math.PI + 360) % 360;
    return {
      ready: this.ready,
      simTimeIso: new Date(this.simMs).toISOString(),
      aircraft: {
        callsign: this.opts.callsign, spec: this.spec, lat, lon,
        posM: { x: this.pos.x, y: this.pos.y, z: this.pos.z },
        velMs: { x: this.vel.x, y: this.vel.y, z: this.vel.z },
        quat: { x: this.quat.x, y: this.quat.y, z: this.quat.z, w: this.quat.w },
        controls: { ...this.ctl, trimPilot: this.trimPilot, throttle: this.throttle, eng: this.eng },
        omegaRadS: { ...this.omega }, windMs: { x: this.windVec.x, y: this.windVec.y, z: this.windVec.z },
        clearance: this.clearance, autopilot: this.mcpAuto,
        control: {
          mode: mcpCommandMode(this.mcpArb, this.mcpAuto.on, this.mcpStick.active),
          paused: this.mcpArb.paused, latched: [...this.mcpArb.latched],
          note: "jogador local tem prioridade absoluta; canal travado só libera com F8/botão",
        },
        partDamage: this.partDmg, envDamage: this.envState, envHazard: this.envHazard,
        telemetry: snap,
      },
      war: {
        declared: this.warDeclared, score: this.score, kills: this.kills,
        weapon: this.weapon, ammo: this.ammo, countermeasures: this.cm,
        threat: snap?.threat ?? null, lock: snap?.lock ?? null,
        projectiles: (this.weapons?.projectiles ?? []).map((pr) => ({
          kind: pr.kind, posM: { x: pr.pos.x, y: pr.pos.y, z: pr.pos.z },
          velMs: { x: pr.vel.x, y: pr.vel.y, z: pr.vel.z },
          distM: pr.pos.distanceTo(this.pos), ageS: pr.age, ttlS: pr.ttl,
          target: pr.target?.name ?? null,
        })),
        decoys: (this.weapons?.decoys ?? []).map((d) => ({ kind: d.kind, owner: d.owner, ageS: d.age, distM: d.pos.distanceTo(this.pos) })),
        hostiles: (this.registry?.items ?? []).filter((d) => d.team === "hostile").map((d) => ({
          id: d.id, name: d.name, kind: d.kind, alive: d.alive, hp: d.hp, hpMax: d.maxHp,
          distM: d.center.distanceTo(this.pos),
          posM: { x: d.center.x, y: d.center.y, z: d.center.z },
        })),
      },
      weather: {
        ...describeWeatherDetailed(this.wx, this.wxMode, this.wxSettings, this.wxTarget !== null),
        controlLatched: this.mcpArb.latched.has("weather"),
      },
      failures: {
        injected: describeFailures(this.failures, Date.now()),
        factors: failureFactors(this.failures),
        controlLatched: this.mcpArb.latched.has("failures"),
        note: "defeitos injetados são camada separada do dano por colisão/guerra; clear_failures não repara dano real",
      },
      airport: this.opts.airport,
      airportsNearby: [...AIRPORTS].sort((a, b) => distKm(a) - distKm(b)).slice(0, 12)
        .map((a) => ({ ...a, distKm: distKm(a), bearingDeg: bearing(a) })),
      trafficNpc: (this.traffic?.planes ?? []).map((pl) => {
        const [pla, plo] = this.frame.toLatLon(pl.pos.x, pl.pos.z);
        return {
          id: pl.id, callsign: pl.callsign, type: pl.spec.short, state: pl.state,
          phase: pl.wps[pl.wpIndex]?.phase ?? null, lat: pla, lon: plo,
          altFt: (pl.pos.y + this.opts.airport.elevM) * FT, gsKt: pl.vel.length() * KTS,
          distM: pl.pos.distanceTo(this.pos), gearPos: pl.gearPos, flapsPos: pl.flapsPos,
          throttle: pl.throttleCmd, gForce: pl.gForce, fuelFrac: pl.fuelFrac,
          goAround: pl.goAround, holdTimerS: pl.holdTimer,
          headingDeg: ((Math.atan2(pl.vel.x, -pl.vel.z) * 180) / Math.PI + 360) % 360,
          mcpCreated: !!pl.mcpCreated, aircraft: pl.spec.id, active: this.npcActive(pl),
        };
      }),
      players: [...this.remotes.values()].map((r) => ({ ...r.st, alive: r.alive })),
      ships: this.shipSys ? {
        summary: this.shipSys.summary,
        contacts: this.shipSys.contacts(performance.now()).map((c) => ({
          id: c.id, name: c.name, lat: c.lat, lon: c.lon,
          headingDeg: c.hdg, speedKt: c.sogKt, real: c.real, kind: c.kind,
        })),
      } : { summary: null, contacts: [] },
      trafficLimits: {
        npc: this.traffic?.planes.length ?? 0, npcMax: 12,
        npcMcp: this.traffic?.planes.filter((x) => x.mcpCreated).length ?? 0, npcMcpMax: 8,
        npcsOn: this.npcsOn,
      },
      adsb: this.live ? this.live.info() : null,
      radar: this.getRadarData(),
      map: this.getMapData(),
      events: this.mcpLog.slice(-80),
    };
  }

  /** Controle via MCP (pilotagem, armas, ATC, tráfego, simulação) —
   *  SEMPRE atrás da arbitragem: jogador local vence, pendente velho
   *  morre, pausa bloqueia controle (telemetria continua). */
  mcpControl(
    action: string, a: Record<string, unknown> = {},
    meta: { queuedAtMs?: number } = {},
  ): { ok: boolean; message: string } {
    const decision = decideMcpCommand(this.mcpArb, action, meta.queuedAtMs, Date.now());
    if (!decision.allowed) return { ok: false, message: decision.reason };
    this.mcpArb.lastMcpAt = Date.now();
    const num = (k: string, d = 0) => (typeof a[k] === "number" && Number.isFinite(a[k] as number) ? (a[k] as number) : d);
    const bool = (k: string, d = false) => (typeof a[k] === "boolean" ? (a[k] as boolean) : d);
    const str = (k: string, d = "") => (typeof a[k] === "string" ? (a[k] as string) : d);
    switch (action) {
      case "stick":
        this.mcpAuto.on = false;
        this.mcpStick = { pitch: clamp(num("pitch"), -1, 1), roll: clamp(num("roll"), -1, 1), yaw: clamp(num("yaw"), -1, 1), active: true };
        break;
      case "release_stick": this.mcpStick.active = false; this.mcpStick.yaw = 0; break;
      case "throttle": this.mcpThrottle = a.value === null ? null : clamp(num("value"), 0, 1); break;
      case "autopilot":
        this.mcpAuto = {
          on: bool("on", true),
          headingDeg: typeof a.headingDeg === "number" ? ((a.headingDeg % 360) + 360) % 360 : this.mcpAuto.headingDeg,
          altitudeFt: typeof a.altitudeFt === "number" ? a.altitudeFt : this.mcpAuto.altitudeFt,
          speedKt: typeof a.speedKt === "number" ? a.speedKt : this.mcpAuto.speedKt,
          waypoint: a.waypoint && typeof a.waypoint === "object"
            ? (a.waypoint as { lat: number; lon: number })
            : a.waypoint === null ? null : this.mcpAuto.waypoint,
        };
        if (!this.mcpAuto.on) { this.mcpStick.active = false; this.mcpThrottle = null; }
        break;
      case "gear": {
        const want = bool("down", !this.gear);
        if (want !== this.gear && !this.spec.fixedGear && !(this.onGroundNow && this.gear)) {
          this.gear = want; this.gearPrevMoving = true; this.gearWarned.clear();
          this.audio?.playGearMove(this.gear);
        }
        break;
      }
      case "flaps": this.flaps = clamp(num("value"), 0, 1); break;
      case "brake": this.brake = bool("on", !this.brake); break;
      case "engine": {
        const on = bool("on", !this.engineOn);
        if (on && this.fuel <= 0) return { ok: false, message: "sem combustível — motor não parte" };
        this.engineOn = on;
        if (!on) { this.throttle = 0; this.mcpThrottle = null; }
        break;
      }
      case "trim": this.trimPilot = clamp(num("value"), -1, 1); break;
      case "spoiler": if (bool("on", !this.spoiler) !== this.spoiler) this.toggleSpoiler(true); break;
      case "speed_brake": if (bool("on", !this.speedBrake) !== this.speedBrake) this.toggleSpeedBrake(true); break;
      case "weapon": {
        const w = str("weapon", "cannon") as WeaponKind;
        if (w === "cannon" && this.spec.loadout.cannon === 0) break;
        if (w === "bomb" && this.spec.loadout.bomb === 0) break;
        if (w === "missileIR" && this.spec.loadout.missileIR === 0) break;
        if (w === "missileRAD" && this.spec.loadout.missileRAD === 0) break;
        this.weapon = w;
        break;
      }
      case "fire": this.virtualFire = bool("on", true); if (this.virtualFire) this.initAudio(); break;
      case "fire_once": if (this.weapon !== "cannon") this.fireOnce(); break;
      case "countermeasure": {
        const on = bool("on", true);
        if (str("kind", "flare") === "flare") this.virtualFlares = on; else this.virtualChaff = on;
        if (on) this.initAudio();
        break;
      }
      case "war": if (bool("declared", !this.warDeclared) !== this.warDeclared) this.toggleWar(true); break;
      case "camera": this.cameraMode = str("mode", "chase") as CameraMode; break;
      case "lights": this.toggleLight(str("light", "nav") as keyof FlightEngine["lights"], true); break;
      case "respawn": this.respawn(); break;
      case "pause": this.setPaused(bool("on", true), true); break;
      case "time_scale": this.setTimeScale(clamp(num("value", 1), 0.1, 16)); break;
      case "shift_time": this.shiftTime(num("hours")); break;
      case "qnh": this.altimeterQnh = clampQnhSet(num("hpa", 1013)); break;
      case "weather": return this.mcpSetWeather(a);
      case "inject_failure": return this.mcpInjectFailure(a);
      case "clear_failures": return this.mcpClearFailures(a);
      // ---- ATC / tráfego ----
      case "atc_message":
        if (a.language !== undefined || a.gender !== undefined || a.role !== undefined) {
          return this.mcpSpeak({ ...a, role: a.role ?? (str("kind", "atc") === "pilot" ? "pilot" : "atc") });
        }
        this.opts.onRadio(str("from", "TORRE"), str("text"), (str("kind", "atc") as "pilot" | "atc" | "system"));
        break;
      case "clearance": this.setClearance(a as Partial<FlightEngine["clearance"]>); break;
      case "traffic_command": {
        const pl = this.traffic?.planes.find((x) => x.id === str("id") || x.callsign === str("callsign"));
        if (!pl) return { ok: false, message: "tráfego NPC não encontrado" };
        if (!this.npcActive(pl)) return { ok: false, message: `${pl.callsign} é NPC do circuito e os NPCs estão DESLIGADOS nas Opções — religue a opção NPCs para comandá-lo (NPC criado via MCP continua ativo mesmo desligado)` };
        const cmd = str("command");
        if (cmd === "go_around") { pl.goAround = true; pl.goAroundFrom = pl.pos.clone(); }
        else if (cmd === "hold") pl.holdTimer = Math.max(pl.holdTimer, num("seconds", 60));
        else if (cmd === "release") { pl.goAround = false; pl.holdTimer = 0; }
        else return { ok: false, message: `comando de tráfego desconhecido: ${cmd}` };
        const mcpLang = resolveAtcLanguage(this.atcLanguageMode, "TORRE");
        const mcpPhrase = cmd === "go_around"
          ? (mcpLang === "en" ? "go around" : mcpLang === "es" ? "motor y al aire" : "arremeta")
          : cmd === "hold"
            ? (mcpLang === "en" ? "hold position" : mcpLang === "es" ? "mantenga posición" : "mantenha posição")
            : (mcpLang === "en" ? "cleared to proceed" : mcpLang === "es" ? "autorizado a proseguir" : "autorizado a prosseguir");
        this.opts.onRadio(mcpLang === "en" ? "TOWER" : "TORRE", `${pl.callsign}, ${mcpPhrase}.`, "atc", mcpLang);
        break;
      }
      case "spawn_npc": return this.mcpSpawnNpc(a);
      case "command_npc": return this.mcpCommandNpc(a);
      case "remove_npc": return this.mcpRemoveNpc(a);
      case "speak": return this.mcpSpeak(a);
      case "adsb_select": this.setSelectedAdsb(a.hex === null ? null : str("hex")); break;
      case "adsb_follow": this.setFollowAdsb(a.hex === null ? null : str("hex")); break;
      case "adsb_pin": this.setAdsbPinned(str("hex"), bool("on", true)); break;
      default: return { ok: false, message: `ação desconhecida: ${action}` };
    }
    return { ok: true, message: `${action} aplicado` };
  }


  dispose() {
    this.disposed = true;
    document.documentElement.classList.remove("sbvs-mouse-pilot");
    this.wakeSys?.dispose();
    this.cityBuildings?.dispose();
    this.cityBuildings = null;
    cancelAnimationFrame(this.raf);
    clearInterval(this.wxTimer);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("mousemove", this.onMouseMove);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    window.removeEventListener("pointerdown", this.onWindowPointerDown);
    window.removeEventListener("contextmenu", this.onContext);
    window.removeEventListener("pointerdown", this.onAnyInteraction, true);
    window.removeEventListener("keydown", this.onAnyInteraction, true);
    window.removeEventListener("touchstart", this.onAnyInteraction, true);
    const cvs = this.renderer.domElement;
    cvs.removeEventListener("pointerdown", this.onPointerDown);
    cvs.removeEventListener("dblclick", this.onDblClick);
    cvs.removeEventListener("wheel", this.onWheel);
    this.audio?.dispose();
    this.imported?.dispose();
    this.imported = null;
    this.live?.dispose();
    this.shipSys?.dispose();
    this.terrain.dispose();
    setActiveTerrain(null);
    this.composer?.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}