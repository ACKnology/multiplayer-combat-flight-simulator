import * as THREE from "three";
import { byId, computeMassKg, fuelFlowKgPerSec, type AircraftSpec } from "./aircraft";
import { attachSingleLabel, buildAircraft, makeLabel, stripAircraftLabels, type AircraftModel } from "./models";
import type { GeoFrame } from "./geo";
import { groundHeight } from "./terrain";
import type { Layout } from "./world";
import { AIRPORTS, NEARBY_AIRPORT_RADIUS_M } from "./airports";
import { resolveAdsbIdentity, type ResolvedIdentity } from "@/lib/aircraft/identity";
import { loadCatalog, refFromEntry, trafficGlbOnly, visualSourceFor, type ImportedModelRef } from "@/lib/aircraft/catalog/client";
import { matchGlb, type GlbCandidate } from "@/lib/aircraft/glbMatch";
import { buildImportedVisual, type ImportedVisual } from "@/lib/aircraft/importedVisual";
import type { DamageRegistry, Damageable } from "./damage";
import { attachHole, clearHoles, makeHolePool, type FX, type HolePool } from "./fx";
import { deriveParams, stepFlight, type FlightParams, type FlightState } from "./flightModel";
import { npcPilotCommand, npcLod, type NpcPhase } from "./npcPilot";
import {
  createPartDamage, applyLocalizedHit, stepPartDamage, aeroFromHealth,
  thrustFactor, controlFactor, systems, hpScaleForVolume, damageSummary,
  HEALTH_LABEL, type PartDamageState, type HealthPartId,
} from "./partDamage";
import {
  ruptureDecision, scaledSpecFields, glideReachM, minRunwayM, chooseDiversion,
  ruptureSeverity, divertTargetAltY, divertSpeedMs, ruptureRadioScript,
  divergenceM, type FollowMode, type RuptureSeverity,
} from "./adsbRupture";
import { explosionSize, explosionThreshold, fireIntensity, PART_LABEL } from "./damageModel";
import {
  chooseLandingRunway, approachCorrection01, touchdownAlong,
  assumeLandingApproach, feedReturnDecision, gateFixJump, groundTurnRateCap,
} from "./adsbLanding";
import {
  boundingRadius, buildAircraftVolumes, buildHelicopterVolumes, dimsForSpec,
  type VolumePart,
} from "./collisionVolumes";
import {
  createEnvDamage, stepEnvDamage, NO_HAZARD,
  type EnvHazard, type EnvDamageState, type EnvStepEvent,
} from "./envDamage";
import type { AdsbAircraft } from "@/app/api/adsb/route";
import type { AdsbTowerContact } from "@/lib/atc/adsbTower";
import {
  POLL_OK_MS, backoffDelayMs, correctionRate, extrapolateLimitMs,
  feedPhase, isNewerSnapshot,
} from "@/lib/adsbFeed";
import {
  noteListContact, pruneListIndex, type AdsbListIndex,
} from "./adsbListIndex";
import { AdsbFetchWorker, sortByDistance } from "./adsbWorker";

export interface LiveFlightInfo {
  hex: string; cs: string; type: string; reg: string; desc: string; squawk: string;
  altFt: number; gsKt: number; vsFpm: number; distKm: number;
  onGround: boolean; emergency: boolean;
  lat: number; lon: number; trackDeg: number;
  /** identidade resolvida pelo Aircraft Registry (geometria/livery/confiança) */
  identity?: ResolvedIdentity | null;
  /** GLB em uso (nome do modelo) e se é aproximação de família (≠ exato) */
  glbModel?: string;
  glbApprox?: boolean;
  /** Frente 8: cópia local rompida (avariada, física própria) */
  ruptured?: boolean;
  /** modo de acompanhamento vigente (simulado avariado × fantasma real) */
  followMode?: FollowMode;
  /** separação cópia×fantasma (km) */
  divergenceKm?: number;
  /** resumo do dano localizado da cópia ("leme 32% · fogo: tanque") */
  damageSummary?: string;
  /** alternativa da emergência */
  destIcao?: string;
  destIdent?: string;
  severity?: RuptureSeverity;
  /** sinal real perdido: fantasma sumiu, cópia rompida continua */
  ghostLost?: boolean;
  /** marcado p/ permanecer (janela de tráfego): nunca expira */
  pinned?: boolean;
}

export interface LiveFollowState {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  vel: THREE.Vector3;
  span: number;
  isJet: boolean;
  info: LiveFlightInfo;
}

export type LiveStatusKind = "loading" | "live" | "reconnecting" | "offline";

export interface LiveInfo {
  on: boolean;
  status: LiveStatusKind;
  source: string;
  /** idade REAL do último dado fresco (conta durante a queda, não zera) */
  ageSec: number;
  /** segundos até a próxima tentativa de reconexão (0 = feed vivo) */
  retryInSec: number;
  count: number; // renderizados
  total: number; // recebidos no raio
  /** raio (km) da LISTA "tráfego real próximo" (mapa segue 500 km) */
  listRadiusKm: number;
  flights: LiveFlightInfo[];
}

interface LiveModel {
  group: THREE.Group;
  gear: THREE.Object3D;
  prop: THREE.Object3D | null;
  strobes: THREE.Object3D[];
  beacons: THREE.Object3D[];
  rotor?: THREE.Object3D;
  tailRotor?: THREE.Object3D;
  span: number;
  gearH: number;
  /** visual GLB do catálogo (quando trocado); dispose libera a referência */
  imported?: ImportedVisual;
}

/** pista de um aeroporto do catálogo em coordenadas do mundo */
interface GroundRunway { cx: number; cz: number; ux: number; uz: number; len: number; wid: number; leId: string; heId: string }
/** contexto de solo de um aeroporto (ativo ou vizinho com pista procedural) */
interface GroundCtx {
  icao: string;
  level: number; // platô em relação ao aeroporto ativo
  runways: GroundRunway[];
  apronX: number; apronZ: number;
  outX: number; outZ: number; // lado físico do pátio
}

/** ganchos do motor p/ a ruptura (guerra/paz, rádio, NPC abre caminho) */
export interface LiveTrafficHooks {
  isWarDeclared: () => boolean;
  playerCallsign: () => string;
  /** nome da torre do aeroporto ativo (ex.: "Guarulhos") */
  towerName: () => string;
  onRadio: (callsign: string, text: string, kind: "pilot" | "atc") => void;
  /** Mayday ouvido: tráfego do circuito cede a pista da alternativa */
  onEmergencyYield: (destIcao: string, callsign: string) => void;
}

/** ambiente físico da cópia rompida (mesmo que o engine passa ao NPC) */
export interface LiveEnv {
  observer: THREE.Vector3;
  windAt: (agl: number, out: THREE.Vector3) => void;
  rhoAt: (posY: number) => number;
  grip: number;
  wakeSample: ((pos: THREE.Vector3, selfId: string) => { x: number; y: number; z: number }) | null;
  /** perigo ambiental localizado num ponto (Frente 9); null = desligado */
  hazardAt: ((pos: THREE.Vector3) => EnvHazard) | null;
}

type RupturePhase = "stabilize" | "divert" | "hold" | "base" | "final" | "flare" | "rollout" | "exit" | "stopped" | "dead";

/**
 * Cópia local rompida (Frente 8): corpo rígido próprio no flightModel,
 * piloto automático NPC, dano localizado por peça. O Entry continua
 * sendo o voo REAL (fantasma translúcido seguindo o feed); esta cópia
 * diverge dele e nunca é teleportada de volta pelo sinal.
 */
interface RuptureCopy {
  model: LiveModel;
  label: THREE.Sprite;
  spec: AircraftSpec; // spec da identidade, escalada
  params: FlightParams;
  phys: FlightState;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  quat: THREE.Quaternion;
  massKg: number;
  fuelFrac: number;
  eng: number;
  throttleCmd: number;
  gearPos: number;
  flapsPos: number;
  steerAngle: number;
  alpha: number;
  liftN: number;
  contact: boolean;
  gForce: number;
  cmdFilt: { pitch: number; roll: number; throttle: number };
  lodAcc: number;
  prevPos: THREE.Vector3;
  prevQuat: THREE.Quaternion;
  partDmg: PartDamageState;
  /** Frente 9: gelo/rádio/exposição ambiental da cópia */
  envState: EnvDamageState;
  envFx: EnvStepEvent | null;
  holes: HolePool;
  fxAcc: number;
  scrapeT: number;
  phase: RupturePhase;
  phaseT: number; // performance.now() da entrada na fase
  startedAt: number;
  severity: RuptureSeverity;
  destCtx: GroundCtx;
  destRwy: GroundRunway;
  destDirX: number; destDirZ: number; // sentido de pouso escolhido
  destIdent: string;
  holdCenter: THREE.Vector3 | null;
  announced: Set<string>;
  shooterWarnedAt: number;
  stoppedAt: number;
  /** materiais originais do fantasma p/ restaurar ao devolver ao pool */
  ghostMats: { mesh: THREE.Mesh; mat: THREE.Material | THREE.Material[] }[];
  /** modelo já devolvido ao pool pelo destroço (evita liberação dupla) */
  modelReleased: boolean;
}

interface Entry {
  hex: string;
  model: LiveModel;
  identity?: ResolvedIdentity;
  poolKey: string;
  label: THREE.Sprite;
  dmg: Damageable;
  data: AdsbAircraft;
  pos: THREE.Vector3; // posição renderizada
  target: THREE.Vector3; // última posição reportada (avança por dead-reckoning)
  vel: THREE.Vector3;
  velT: THREE.Vector3; // velocidade-alvo (transição suave)
  vsMs: number;
  vsT: number;
  trackRad: number;
  trackT: number;
  bank: number;
  pitch: number;
  lastFix: number;
  prevTrack: number;
  prevFixT: number;
  trailT: number;
  /** live = feed real; synthetic = feed sumiu em aproximação, continua e pousa;
      rollout/taxi/parked = sequência sintética no solo até estacionar e sumir */
  phase: "live" | "synthetic" | "rollout" | "taxi" | "parked";
  phaseT: number; // início da fase atual (ms)
  /** comportamento assumido pelo simulador (pouso/táxi próprios);
      o feed só é ouvido p/ arremetida/decolagem/abandono */
  assumed: boolean;
  taxiDist: number; // metros taxiados na fase taxi
  /** sequência sintética no solo: velocidade e nível são estado próprio,
      integrados diretamente (sem o lerp de suavização do feed) */
  gndSpd: number; // m/s no solo (rollout/taxi/parked)
  gndY: number; // nível plano do aeroporto capturado no toque
  gndDirX: number; // sentido de pouso (unitário, XZ)
  gndDirZ: number;
  taxiPts: THREE.Vector3[]; // [saída da pista, taxiway, aproximação, vaga no pátio]
  taxiIdx: number; // waypoint atual do taxi
  /** já esteve voando nesta sessão (distingue pouso de decolagem/taxi inicial) */
  wasAirborne: boolean;
  /** aeroporto/pista da sequência sintética no solo */
  gndCtx: GroundCtx | null;
  gndRwy: GroundRunway | null;
  /** sentido de pouso escolhido pela trajetória (0 = ainda não) */
  landDirX: number;
  landDirZ: number;
  /** spec procedural (chave do GLB do catálogo) e escala da identidade */
  specId: string;
  specScale: number;
  glbTried: boolean;
  glbRetryAt: number;
  glbModel: string;
  glbApprox: boolean;
  /** Frente 8: cópia rompida (null = intacta, segue só o dado real) */
  rupture: RuptureCopy | null;
  /** fantasma sem sinal (feed sumiu depois da ruptura): cópia continua */
  ghostLost: boolean;
  /** permanência pós-acompanhamento (ms performance.now): até aqui o
      voo NÃO some mesmo sem sinal; 0 = sem permanência extra */
  keepUntil: number;
}

const MAX_MODELS = 36;
const RENDER_DIST = 48000;
const LABEL_DIST = 30000;
/**
 * Cobertura ADS-B (Chris, 01/01/2027): ao redor da AERONAVE e da BASE,
 * raio >= 500 km. A fonte (adsb.fi/adsb.lol) limita cada consulta a
 * 250 NM (~463 km), então o cliente ROTACIONA centros na mesma cadência
 * de poll (4 s — caixa maior, não mais chamadas): aeronave (maioria dos
 * polls), base, e um centro deslocado de 120 km em direção rotativa
 * (N/L/S/O), que estende a cobertura p/ ~583 km naquele lado; ao longo
 * da rotação todos os lados passam de 500 km. LOD: modelo/etiqueta/GLB
 * só perto (<=90 km do jogador, teto MAX_MODELS); o resto é contato
 * distante só-dado, extrapolado sob demanda p/ radar/mapa, sem custo
 * por frame.
 */
const ADSB_DIST_NM = 250;
const MODEL_RADIUS_M = 90000;
const DEMOTE_RADIUS_M = 130000;
const FAR_MAX = 1500;
const FAR_PRUNE_MS = 240000;
const RING_OFFSET_KM = 120;

interface FarContact {
  data: AdsbAircraft;
  /** instante do fix (performance.now, já descontado o seenSec) */
  fixAt: number;
}
const FT = 3.28084;
const clamp = THREE.MathUtils.clamp;

const HELI_TYPES = /^(H60|UH60|SH60|MH60|H500|H269|R22|R44|R66|B06|B407|B429|B412|B430|AS50|AS55|AS65|AS32|EC20|EC25|EC30|EC35|EC45|EC55|A109|A119|A139|A169|A189|S76|S92|S61|S64|MD52|MD60|EXPL|GAZL|PUMA|LYNX|MERL|NH90|CH47|H47|MI8|MI17|MI24|KA52)/;
const FIGHTER_TYPES = /^(F15|F16|F18|F22|F35|FA18|EUFI|TYPH|TOR|GRIP|JAS39|MIR2|M200|RFAL|J10|J11|J20|KFIR|F5|F4|HAR|AV8)/;
const RUSSIAN_TYPES = /^(SU27|SU30|SU33|SU34|SU35|SU57|MIG2|MIG3|TU95|TU160|TU22)/;

/** escolhe o modelo 3D mais próximo do tipo real reportado pelo transponder */
/**
 * Resolve o registro ADS-B em uma entrada do Aircraft Registry central.
 * O tipo ICAO é a referência principal para a geometria; o callsign apenas
 * ajuda a identificar o operador/livery (nunca a geometria).
 */
function specFor(a: AdsbAircraft): { key: string; spec: AircraftSpec; scale: number; identity: ResolvedIdentity } {
  const identity = resolveAdsbIdentity({
    hex: a.hex,
    type: a.type,
    registration: a.reg,
    callsign: a.flight,
    category: a.category,
    groundSpeedKts: a.gsKt,
  });
  return { key: `${identity.proceduralSpec}:${identity.scale}`, spec: byId(identity.proceduralSpec), scale: identity.scale, identity };
}

function buildHeli(): LiveModel {
  const g = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: 0xb8412e, roughness: 0.35, metalness: 0.3 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1c2126, roughness: 0.5, metalness: 0.5 });
  const fus = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 14), body);
  fus.scale.set(1.25, 1.35, 2.9);
  fus.position.y = 1.6;
  const glass = new THREE.Mesh(
    new THREE.SphereGeometry(1, 14, 10),
    new THREE.MeshPhysicalMaterial({ color: 0x27455e, roughness: 0.05, metalness: 0.85, transparent: true, opacity: 0.85 })
  );
  glass.scale.set(1.05, 1.0, 1.4);
  glass.position.set(0, 1.75, -1.9);
  const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.34, 5.4, 10).rotateX(Math.PI / 2), body);
  boom.position.set(0, 1.9, 4.4);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.5, 0.7), body);
  fin.position.set(0, 2.6, 6.9);
  const stab = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.07, 0.55), body);
  stab.position.set(0, 1.95, 5.9);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.7, 8), dark);
  mast.position.set(0, 3.1, 0);
  const rotor = new THREE.Group();
  for (let i = 0; i < 2; i++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.05, 0.34), dark);
    blade.rotation.y = (i * Math.PI) / 2;
    rotor.add(blade);
  }
  rotor.position.set(0, 3.45, 0);
  const tailRotor = new THREE.Group();
  for (let i = 0; i < 2; i++) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.7, 0.16), dark);
    b.rotation.x = (i * Math.PI) / 2;
    tailRotor.add(b);
  }
  tailRotor.position.set(0.28, 2.7, 6.9);
  const skids = new THREE.Group();
  for (const s of [-0.95, 0.95]) {
    const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3.6, 8).rotateX(Math.PI / 2), dark);
    skid.position.set(s, 0.12, -0.3);
    const strutA = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.1, 6), dark);
    strutA.position.set(s * 0.8, 0.7, -1.1);
    strutA.rotation.z = s * 0.35;
    const strutB = strutA.clone();
    strutB.position.z = 0.7;
    skids.add(skid, strutA, strutB);
  }
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.4, 0.3) }));
  beacon.position.set(0, 3.0, 6.9);
  const navL = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.5, 0.5) }));
  navL.position.set(-1.3, 1.5, -0.5);
  const navR = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 6, 1) }));
  navR.position.set(1.3, 1.5, -0.5);
  g.add(fus, glass, boom, fin, stab, mast, rotor, tailRotor, skids, beacon, navL, navR);
  g.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  return { group: g, gear: skids, prop: null, strobes: [], beacons: [beacon], rotor, tailRotor, span: 11.5, gearH: 0.15 };
}

const emergencyOf = (a: AdsbAircraft) => a.squawk === "7500" || a.squawk === "7600" || a.squawk === "7700";

/**
 * Tráfego aéreo REAL via ADS-B (adsb.fi / adsb.lol / OpenSky), no estilo
 * FlightRadar24: posições, altitudes, velocidades e rumos verdadeiros,
 * com dead-reckoning entre transmissões E durante queda do feed (o tempo
 * do tráfego nunca congela: snapshot repetido/stale não é reingerido,
 * reconexão com backoff exponencial + jitter, correção lenta na volta).
 * Tecla U liga/desliga.
 */
export class LiveTraffic {
  enabled = true;
  private entries = new Map<string, Entry>();
  private pool = new Map<string, LiveModel[]>();
  private downed = new Set<string>();
  private timer = 0;
  private status: LiveStatusKind = "loading";
  private source = "";
  private lastOk = 0;
  /** carimbo `t` do último snapshot ingerido (dedupe de cache stale) */
  private lastDataT = 0;
  private failStreak = 0;
  private nextPollAt = 0;
  private startedAt = performance.now();
  private downAnnounced = false;
  private total = 0;
  /** centro da base (aeroporto de partida): segundo centro da busca */
  private baseLat: number;
  private baseLon: number;
  private pollSeq = 0;
  private ringDir = 0;
  /** contatos distantes só-dado (LOD longe): sem modelo/etiqueta */
  private far = new Map<string, FarContact>();
  private fetching = false;
  /** fetch+parse+ordenação dos 500 km fora da thread da janela */
  private fetchWorker = new AdsbFetchWorker();
  /** cache dos contatos distantes do mapa (500 ms): o mapa redesenha
   *  a 10×/s e o mcpState pede junto — sem cache eram ~1.500 objetos
   *  novos por chamada, lixo de GC na thread da janela */
  private farCache: { at: number; value: ReturnType<LiveTraffic["farContacts"]> } | null = null;
  private announced = false;
  private playerPos = new THREE.Vector3();
  private followHex: string | null = null;
  /** voos marcados na janela de tráfego p/ permanecer: nunca expiram */
  private pinnedHexes = new Set<string>();
  /** cache do info() p/ a janela de tráfego: snapshot sai a 12/s, mas
   *  ordenar/converter centenas de contatos (alcance 500 km) a cada
   *  snapshot travava manipulação/cliques; 2×/s basta p/ a lista e o
   *  objeto devolvido é o MESMO entre snapshots (memo do painel pula) */
  private infoCache: { at: number; key: string; value: LiveInfo } | null = null;
  /** raio da lista "tráfego real próximo" (km): padrão o antigo 30 NM
   *  (~56 km); ajustável nas Opções, persistente; captação/mapa 500 km
   *  não mudam com isto */
  listRadiusKm = 56;
  /** coleção própria da LISTA (separada dos 500 km do mapa): membros
   *  dentro do raio da lista, mantidos na ingestão; info() resolve só
   *  estes — nunca converte/ordena o alcance inteiro (adsbListIndex) */
  private listIndex: AdsbListIndex = new Map();
  /** permanência após parar de acompanhar (Opções; padrão 3 min) */
  keepAfterFollowMs = 180000;
  private disposed = false;
  /** aeroportos do catálogo no raio (ativo + vizinhos com pista procedural) */
  private groundCtxs: GroundCtx[] = [];
  private activeIcao = "";
  /** centro do último conjunto de contextos de solo (voo longo: o
   *  destino também ganha contexto ao se aproximar) */
  private groundCtxLat = 0;
  private groundCtxLon = 0;
  /** GLBs ativos do catálogo inteiro (specs + custom-* Embraer/Airbus/
      Boeing que o Chris carregar), casados por ICAO/nome/operador */
  private glbCands: (GlbCandidate & { ref: ImportedModelRef })[] = [];
  private glbCount = 0;
  /** Frente 8: ruptura ADS-B ligada (Opções, A/B). Desligar não
      "des-rompe" quem já rompeu: só impede novas rupturas. */
  ruptureOn = true;
  /** dano localizado ligado (sincronizado pelo engine, Frente 7) */
  localizedDamageOn = true;
  /** Frente 9: danos ambientais localizados na cópia rompida */
  envDamageOn = true;
  /** checkbox de acompanhamento: simulado avariado × fantasma real */
  followMode: FollowMode = "simulated";
  private hooks: LiveTrafficHooks | null = null;
  private radioQueue: { at: number; callsign: string; text: string; kind: "pilot" | "atc" }[] = [];
  private peaceHitRadioAt = 0;
  private lastEnv: LiveEnv | null = null;

  constructor(
    private scene: THREE.Scene,
    private frame: GeoFrame,
    private registry: DamageRegistry,
    private fx: FX,
    private elevM: number,
    private lat: number,
    private lon: number,
    private onEvent: (text: string) => void,
    private layout?: Layout,
    hooks?: LiveTrafficHooks
  ) {
    this.hooks = hooks ?? null;
    const active = AIRPORTS.find(
      (a) => Math.abs(a.lat - lat) < 0.01 && Math.abs(a.lon - lon) < 0.01,
    );
    this.activeIcao = active?.icao ?? "";
    this.baseLat = lat;
    this.baseLon = lon;
    this.buildGroundCtxs(lat, lon);
    // Catálogo inteiro: cada GLB ativo vira candidato; o casamento por
    // tipo ICAO/descrição/operador (glbMatch) escolhe exato > família >
    // genérico — modelo novo carregado entra sem código novo.
    void loadCatalog().then((cat) => {
      if (this.disposed) return;
      for (const entry of cat.aircraft) {
        const ref = refFromEntry(entry);
        if (!ref || visualSourceFor(entry.aircraftId, true) !== "imported") continue;
        this.glbCands.push({
          aircraftId: entry.aircraftId, ref,
          name: `${entry.name} ${ref.manifest.name} ${ref.manifest.notes ?? ""}`,
          wingspan: ref.manifest.dimensions?.wingspan || undefined,
          length: ref.manifest.dimensions?.length || undefined,
        });
      }
      for (const e of this.entries.values()) this.maybeUpgradeGlb(e);
    }).catch(() => { /* sem catálogo: tráfego segue procedural */ });
    void this.poll();
  }

  /**
   * Contexto de solo dos aeroportos do catálogo no raio das pistas
   * procedurais ao redor do observador (+ o de partida, sempre) — pouso
   * em vizinho/destino (Congonhas visto de Guarulhos, Haneda no fim do
   * voo longo) também freia, sai da pista e taxia até o pátio de lá.
   * Reconstruído quando o observador se afasta do último centro.
   */
  private buildGroundCtxs(lat: number, lon: number) {
    this.groundCtxLat = lat;
    this.groundCtxLon = lon;
    const obs = this.frame.toWorld(lat, lon);
    const ctxs: GroundCtx[] = [];
    for (const ap of AIRPORTS) {
      const c = this.frame.toWorld(ap.lat, ap.lon);
      const isActive = ap.icao === this.activeIcao;
      const nearObserver = Math.hypot(c.x - obs.x, c.z - obs.z) <= NEARBY_AIRPORT_RADIUS_M;
      if (!isActive && !nearObserver) continue;
      const runways: GroundRunway[] = ap.runways.map((r) => {
        const p = this.frame.toWorld(r.le.lat, r.le.lon), q = this.frame.toWorld(r.he.lat, r.he.lon);
        const dx = q.x - p.x, dz = q.z - p.z, lenC = Math.hypot(dx, dz) || 1;
        return { cx: (p.x + q.x) / 2, cz: (p.z + q.z) / 2, ux: dx / lenC, uz: dz / lenC, len: Math.max(lenC, r.lengthM), wid: r.widthM, leId: r.le.ident, heId: r.he.ident };
      });
      const act = ap.runways.findIndex((r) => r.le.ident === ap.active || r.he.ident === ap.active);
      const ar = runways[Math.max(0, act)];
      const fromHe = ap.runways[Math.max(0, act)]?.he.ident === ap.active;
      const dirx = fromHe ? -ar.ux : ar.ux, dirz = fromHe ? -ar.uz : ar.uz;
      // out = direita do sentido ativo × lado do terminal (lado físico fixo)
      const outX = -dirz * ap.terminalSide, outZ = dirx * ap.terminalSide;
      const ctx: GroundCtx = {
        icao: ap.icao, level: ap.elevM - this.elevM, runways,
        apronX: ar.cx + outX * (ar.wid / 2 + 300), apronZ: ar.cz + outZ * (ar.wid / 2 + 300),
        outX, outZ,
      };
      if (isActive && this.layout) {
        // aeroporto ativo: usa o pátio real já posicionado no mundo
        ctx.level = 0;
        ctx.apronX = this.layout.apron.x; ctx.apronZ = this.layout.apron.z;
        ctx.outX = this.layout.out.x; ctx.outZ = this.layout.out.z;
        ctx.runways = this.layout.runways.map((r) => ({ cx: r.cx, cz: r.cz, ux: r.ux, uz: r.uz, len: r.len, wid: r.wid, leId: r.leId, heId: r.heId }));
      }
      ctxs.push(ctx);
    }
    this.groundCtxs = ctxs;
    // lista achatada de pistas p/ landingChoice: montada UMA vez aqui.
    // Antes era flatMap+spread a cada chamada — 2× por aeronave no ar
    // por quadro (assumir pouso + correção de aproximação).
    this.landingRunways = ctxs.flatMap((ctx) =>
      ctx.runways.map((rwy) => ({ ...rwy, ctx, rwyRef: rwy })));
    this.groundCtxMaxLevel = ctxs.reduce((m, c) => Math.max(m, c.level), -Infinity);
  }
  private landingRunways: (GroundRunway & { ctx: GroundCtx; rwyRef: GroundRunway })[] = [];
  private groundCtxMaxLevel = -Infinity;

  /** aeroporto do catálogo cuja pista está mais perto do ponto (ou null) */
  private nearestCtx(x: number, z: number, maxDist: number): { ctx: GroundCtx; rwy: GroundRunway; along: number; across: number } | null {
    let best: { ctx: GroundCtx; rwy: GroundRunway; along: number; across: number; d: number } | null = null;
    for (const ctx of this.groundCtxs) {
      for (const rwy of ctx.runways) {
        const dx = x - rwy.cx, dz = z - rwy.cz;
        const along = dx * rwy.ux + dz * rwy.uz;
        const across = -dx * rwy.uz + dz * rwy.ux;
        const dAlong = Math.max(0, Math.abs(along) - rwy.len / 2);
        const d = Math.hypot(dAlong, across);
        if (d < maxDist && (!best || d < best.d)) best = { ctx, rwy, along, across, d };
      }
    }
    return best;
  }

  /** pista/sentido de pouso pela trajetória entre todos os aeroportos */
  private landingChoice(e: Entry) {
    // saída rápida em cruzeiro/lento/subindo: os mesmos cortes de
    // chooseLandingRunway, antes de varrer contextos/pistas
    if (e.vsT > 3.5 || Math.hypot(e.vel.x, e.vel.z) < 32) return null;
    if (e.pos.y - this.groundCtxMaxLevel > 1400) return null;
    const agl = e.pos.y - (this.nearestCtx(e.pos.x, e.pos.z, 20000)?.ctx.level ?? groundHeight(e.pos.x, e.pos.z));
    const c = chooseLandingRunway(this.landingRunways, e.pos, e.vel, agl, e.vsT);
    if (!c) return null;
    return { ...c, ctx: c.rwy.ctx, rwy: c.rwy.rwyRef };
  }

  /**
   * Troca o visual procedural pelo GLB do catálogo quando houver modelo
   * compatível com o spec da identidade (comercial→b737, pequeno→c172,
   * caça→spec do caça). Teto de instâncias e só tráfego próximo; geometria/
   * materiais são compartilhados entre instâncias (cache do importedVisual).
   * Qualquer falha mantém o procedural.
   */
  private maybeUpgradeGlb(e: Entry) {
    if (e.glbTried || e.model.imported || this.disposed || e.rupture) return; // fantasma não troca de visual
    if (performance.now() < e.glbRetryAt) return;
    // teto de instâncias GLB simultâneas (geometria/materiais compartilhados
    // pelo cache; textura limitada) — os mais próximos entram primeiro
    // porque o update chama daqui a cada quadro e quem está perto já trocou.
    if (this.glbCount >= 14) return;
    const dist = e.pos.distanceTo(this.playerPos);
    if (dist > 30000) return;
    const m = matchGlb(this.glbCands, {
      icaoType: e.data.type, description: e.data.desc, category: e.data.category,
      operator: e.identity?.operator, liveryId: e.identity?.liveryId,
      proceduralSpec: e.specId,
    });
    if (!m) return; // sem GLB compatível: procedural (placeholder)
    const cand = this.glbCands.find((c) => c.aircraftId === m.candidate.aircraftId);
    if (!cand) return;
    e.glbTried = true;
    const spec = byId(e.specId);
    const scale = m.scale;
    void buildImportedVisual({ spec, modelUrl: cand.ref.modelUrl, manifest: cand.ref.manifest, maxTextureSize: dist < 9000 ? 1024 : 512 })
      .then((iv) => {
        e.glbTried = false;
        if (this.disposed || this.entries.get(e.hex) !== e || e.model.imported || this.glbCount >= 14) { iv.dispose(); return; }
        const old = e.model;
        iv.model.group.scale.multiplyScalar(scale);
        iv.model.group.position.copy(old.group.position);
        iv.model.group.quaternion.copy(old.group.quaternion);
        iv.model.group.visible = this.enabled && !e.ghostLost;
        e.label.removeFromParent();
        stripAircraftLabels(old.group);
        e.label.position.y = spec.span * scale * 0.28 + 5;
        attachSingleLabel(iv.model.group, e.label);
        this.scene.add(iv.model.group);
        this.scene.remove(old.group);
        const arr = this.pool.get(e.poolKey) ?? [];
        if (arr.length < 10) arr.push(old);
        this.pool.set(e.poolKey, arr);
        e.dmg.poseQuat = iv.model.group.quaternion; // colisão segue o visual novo
        e.glbModel = cand.name.trim();
        e.glbApprox = m.approximation;
        if (m.approximation) {
          // aproximação indicada no rótulo: ≈ antes do tipo
          const cs = e.data.flight || e.data.reg || e.hex.toUpperCase();
          const nl = makeLabel(cs, "#fcd34d", `≈ ${e.data.type || e.data.category || "ADS-B"}${e.data.reg ? " · " + e.data.reg : ""}`);
          nl.position.y = e.label.position.y;
          nl.visible = e.label.visible;
          e.label = nl;
          attachSingleLabel(iv.model.group, nl); // descarta a anterior
        }
        e.model = {
          group: iv.model.group, gear: iv.model.gear, prop: null,
          strobes: iv.model.strobes, beacons: iv.model.beacons,
          span: spec.span * scale, gearH: spec.gearHeight * scale, imported: iv,
        };
        this.glbCount++;
      })
      .catch(() => { e.glbTried = false; e.glbRetryAt = performance.now() + 60000; /* GLB falhou: placeholder e tenta de novo depois */ });
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    for (const e of this.entries.values()) {
      e.model.group.visible = this.enabled && !e.ghostLost;
      if (e.rupture) {
        e.rupture.model.group.visible = this.enabled;
        e.rupture.label.visible = false;
      }
      e.label.visible = false;
    }
    if (this.enabled) { this.failStreak = 0; void this.poll(); }
    else window.clearTimeout(this.timer);
    return this.enabled;
  }

  /** agenda o próximo poll (timeout em cadeia, não setInterval fixo) */
  private schedule(delayMs: number) {
    if (this.disposed || !this.enabled) return;
    window.clearTimeout(this.timer);
    this.nextPollAt = performance.now() + delayMs;
    this.timer = window.setTimeout(() => void this.poll(), delayMs);
  }

  /** queda do feed: estado visível, idade contando, backoff c/ jitter.
      As aeronaves NÃO são tocadas aqui — seguem extrapoladas no update(). */
  private onFeedDown(serverRetryMs: number) {
    this.failStreak++;
    this.status = feedPhase(
      this.lastOk ? performance.now() - this.lastOk : Infinity,
      this.lastOk > 0, true,
    );
    // anuncia só quando a idade passa do limiar "ao vivo" (anti-piscada:
    // uma falha isolada com dado ainda fresco não vira alarme)
    if (this.lastOk && !this.downAnnounced && performance.now() - this.lastOk > 15000) {
      this.downAnnounced = true;
      this.onEvent("📡 Sem sinal ADS-B — reconectando com espera crescente. O tráfego real segue extrapolado pela última velocidade conhecida; o relógio dele não para.");
    }
    const backoff = backoffDelayMs(this.failStreak - 1);
    this.schedule(Math.max(backoff, Math.min(60000, serverRetryMs || 0)));
  }

  /**
   * Centro da busca ADS-B segue o observador (voo longo): sem isto o
   * tráfego real ficava ancorado no aeroporto de partida p/ sempre e o
   * destino/Pacífico voavam vazios. Chamado pelo motor junto da âncora
   * de meteorologia/céu; só muda o centro do próximo poll.
   */
  setObserver(lat: number, lon: number) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    this.lat = Math.max(-85, Math.min(85, lat));
    this.lon = ((lon + 180) % 360 + 360) % 360 - 180;
    // destino do voo longo ganha contexto de solo (pista/pátio) também
    const dLat = (this.lat - this.groundCtxLat) * 111_320;
    const dLon = (((this.lon - this.groundCtxLon + 540) % 360) - 180) *
      111_320 * Math.cos((this.lat * Math.PI) / 180);
    if (Math.hypot(dLat, dLon) > 100_000) this.buildGroundCtxs(this.lat, this.lon);
  }

  private async poll() {
    if (this.fetching || this.disposed || !this.enabled) return;
    this.fetching = true;
    try {
      // rotação de centros na mesma cadência (ver ADSB_DIST_NM): ciclo
      // de 8 polls = aeronave ×6, base ×1, anel deslocado ×1. Se a base
      // está perto da aeronave, o poll da base vira aeronave (sem
      // gastar chamada repetindo a mesma caixa).
      const seq = this.pollSeq++ % 8;
      let qLat = this.lat, qLon = this.lon;
      const baseFarKm = Math.hypot(
        (this.baseLat - this.lat) * 111.32,
        (this.baseLon - this.lon) * 111.32 * Math.cos((this.lat * Math.PI) / 180),
      );
      if (seq === 3 && baseFarKm > 60) {
        qLat = this.baseLat; qLon = this.baseLon;
      } else if (seq === 7) {
        const dirs: [number, number][] = [[1, 0], [0, 1], [-1, 0], [0, -1]];
        const [dLa, dLo] = dirs[this.ringDir++ % 4];
        qLat = Math.max(-85, Math.min(85, this.lat + (dLa * RING_OFFSET_KM) / 111.32));
        qLon = this.lon + (dLo * RING_OFFSET_KM) /
          (111.32 * Math.max(0.2, Math.cos((this.lat * Math.PI) / 180)));
        qLon = ((qLon + 540) % 360) - 180;
      }
      // carregamento paralelo: fetch + parse + ordenação por distância
      // na Web Worker; a thread da janela só ingere. Worker indisponível
      // (navegador/CSP) = fetch aqui mesmo, comportamento de antes.
      const [pLatW, pLonW] = this.frame.toLatLon(this.playerPos.x, this.playerPos.z);
      const viaWorker = await this.fetchWorker.fetch({
        url: `${window.location.origin}/api/adsb?lat=${qLat.toFixed(4)}&lon=${qLon.toFixed(4)}&dist=${ADSB_DIST_NM}`,
        playerLat: pLatW, playerLon: pLonW,
      });
      let j: { ageMs?: unknown; source?: string; stale?: boolean; t?: unknown; retryAfterMs?: unknown; total?: number; aircraft?: AdsbAircraft[] };
      if (viaWorker) {
        if (!viaWorker.ok) throw new Error(`adsb ${viaWorker.status}`);
        j = viaWorker.payload as typeof j;
      } else {
        const r = await fetch(
          `/api/adsb?lat=${qLat.toFixed(4)}&lon=${qLon.toFixed(4)}&dist=${ADSB_DIST_NM}`,
          { signal: AbortSignal.timeout(15000) },
        );
        if (!r.ok) throw new Error(`adsb ${r.status}`);
        j = await r.json();
        if (Array.isArray(j.aircraft)) j.aircraft = sortByDistance(j.aircraft, pLatW, pLonW);
      }
      if (this.disposed) return;
      // Snapshot repetido (cache stale re-servido) ou offline NÃO é dado
      // novo: reingerir era o bug que congelava o tráfego — o alvo de
      // cada aeronave voltava p/ a posição antiga a cada poll e a idade
      // zerava. Aqui ele só conta como "ainda sem sinal".
      const ageMs = typeof j.ageMs === "number" && Number.isFinite(j.ageMs) ? Math.max(0, j.ageMs) : 0;
      if (j.source === "offline" || !isNewerSnapshot(this.lastDataT, j.t)) {
        // mesmo snapshot ainda dentro da janela de cache fresco do
        // servidor (3,5 s) é só compartilhamento de cache, não queda:
        // não reingere, mas também não entra em backoff nem anuncia
        if (j.source !== "offline" && !j.stale && this.lastOk && ageMs <= 8000) {
          this.status = "live";
          this.schedule(POLL_OK_MS);
          return;
        }
        this.onFeedDown(typeof j.retryAfterMs === "number" ? j.retryAfterMs : 0);
        return;
      }
      const wasDown = this.downAnnounced;
      this.lastDataT = j.t;
      this.source = j.source ?? "";
      // idade honesta: dado obtido há ageMs, não "agora"
      this.lastOk = performance.now() - ageMs;
      this.total = j.total ?? (j.aircraft?.length || 0);
      this.ingest(j.aircraft ?? []);
      this.status = feedPhase(ageMs, true, false);
      if (this.status === "live") {
        this.failStreak = 0;
        this.downAnnounced = false;
        if (wasDown) this.onEvent(`📡 ADS-B reconectado (${this.source}): ${this.total} aeronaves reais. Correção das posições extrapoladas é gradual, sem salto.`);
        this.schedule(POLL_OK_MS);
      } else {
        // snapshot novo mas já velho (ex.: 1ª carga vinda do cache):
        // ingere extrapolado, mas segue em ritmo de reconexão
        this.onFeedDown(typeof j.retryAfterMs === "number" ? j.retryAfterMs : 0);
      }
      if (!this.announced) {
        this.announced = true;
        this.onEvent(`📡 ADS-B conectado (${this.source}): ${this.total} aeronaves reais num raio de 500 km ao redor da aeronave e da base. Posições ao vivo como no FlightRadar24 — U liga/desliga.`);
      }
    } catch {
      if (!this.disposed) this.onFeedDown(0);
    } finally {
      this.fetching = false;
    }
  }

  private acquire(key: string, spec: AircraftSpec, scale: number, reg = ""): LiveModel {
    const pooled = this.pool.get(key)?.pop();
    if (pooled) {
      // modelo reciclado NUNCA traz etiqueta da aeronave anterior
      // (era a causa do acúmulo: a etiqueta viajava dentro do grupo)
      stripAircraftLabels(pooled.group);
      return pooled;
    }
    if (key === "heli") return buildHeli();
    const m: AircraftModel = buildAircraft(spec, reg);
    if (scale !== 1) m.group.scale.multiplyScalar(scale);
    for (const b of m.stores.bomb) b.visible = false;
    for (const s of m.stores.missileIR) s.visible = false;
    for (const s of m.stores.missileRAD) s.visible = false;
    return {
      group: m.group, gear: m.gear, prop: m.prop, strobes: m.strobes, beacons: m.beacons,
      span: spec.span * scale, gearH: spec.gearHeight * scale,
    };
  }

  /** devolve um modelo ao pool (ou descarta o GLB), sem furos presos */
  private releaseModel(model: LiveModel, poolKey: string, holes?: HolePool) {
    stripAircraftLabels(model.group); // pool recebe modelo sem etiqueta
    this.scene.remove(model.group);
    if (holes) {
      clearHoles(holes);
      for (const m of holes.meshes) m.parent?.remove(m);
    }
    if (model.imported) {
      model.imported.dispose();
      this.glbCount = Math.max(0, this.glbCount - 1);
    } else {
      const arr = this.pool.get(poolKey) ?? [];
      if (arr.length < 10) arr.push(model);
      this.pool.set(poolKey, arr);
    }
  }

  private release(e: Entry) {
    // fantasma: restaura os materiais originais antes de devolver ao
    // pool (senão o próximo tráfego nasce translúcido)
    if (e.rupture) {
      for (const { mesh, mat } of e.rupture.ghostMats) mesh.material = mat;
      stripAircraftLabels(e.rupture.model.group);
      if (!e.rupture.modelReleased) {
        e.rupture.modelReleased = true;
        // destroço ainda caindo: cancela sem explosão e devolve o modelo
        if (e.rupture.phase === "dead") this.fx.cancelWreck(e.rupture.model.group);
        this.releaseModel(e.rupture.model, e.poolKey, e.rupture.holes);
      }
      e.rupture = null;
    }
    // a etiqueta é filha do grupo (não da cena): remover da cena era
    // no-op e ela voltava ao pool junto, acumulando na reutilização
    stripAircraftLabels(e.model.group);
    this.scene.remove(e.model.group);
    this.registry.remove(e.dmg);
    if (e.model.imported) {
      e.model.imported.dispose();
      this.glbCount = Math.max(0, this.glbCount - 1);
    } else {
      const arr = this.pool.get(e.poolKey) ?? [];
      if (arr.length < 10) arr.push(e.model);
      this.pool.set(e.poolKey, arr);
    }
    this.entries.delete(e.hex);
  }

  /**
   * Fim do sinal/sequência do voo REAL. Intacta: some como sempre.
   * Rompida: só o fantasma some — a cópia local continua voando pela
   * física até pousar/cair (o sinal voltar reacende o fantasma onde o
   * avião real estiver, sem tocar na cópia).
   */
  private releaseOrGhostLost(e: Entry) {
    if (e.rupture && e.rupture.phase !== "dead") {
      if (!e.ghostLost) {
        e.ghostLost = true;
        e.model.group.visible = false;
        e.label.visible = false;
        this.onEvent(`👻 Sinal real de ${this.callsignOf(e)} perdido — o fantasma some, mas a cópia avariada continua voando pela física local.`);
      }
      return;
    }
    this.release(e);
  }

  private callsignOf(e: Entry): string {
    return e.data.flight || e.data.reg || e.hex.toUpperCase();
  }

  /** Liga/desliga novas rupturas (Opções, A/B). Quem já rompeu segue. */
  setRuptureOn(on: boolean) { this.ruptureOn = on; }

  /** Checkbox de acompanhamento: simulado avariado × fantasma real. */
  setFollowMode(mode: FollowMode) { this.followMode = mode; }

  /** Tempo que o voo continua existindo depois de parar de acompanhar
      (Opções, padrão 3 min). Acompanhado ou marcado: nunca some. */
  setKeepAfterFollowMs(ms: number) {
    this.keepAfterFollowMs = Math.max(0, Math.min(3600000, Number.isFinite(ms) ? ms : 180000));
  }

  /**
   * Raio da lista "tráfego real próximo". Mudar o raio reconstrói o
   * índice da lista UMA vez (varredura barata de distância sobre
   * entries+far, fora do caminho do snapshot); daí em diante quem
   * mantém o índice é a ingestão. Mapa/captação de 500 km intactos.
   */
  setListRadiusKm(km: number) {
    const v = Math.max(10, Math.min(500, Number.isFinite(km) ? km : 56));
    if (v === this.listRadiusKm) return;
    this.listRadiusKm = v;
    this.infoCache = null;
    const now = performance.now();
    this.listIndex.clear();
    for (const e of this.entries.values()) {
      noteListContact(
        this.listIndex, e.hex,
        e.pos.distanceTo(this.playerPos) / 1000, v,
        this.pinnedHexes.has(e.hex) || e.hex === this.followHex, now,
      );
    }
    const [pLat, pLon] = this.frame.toLatLon(this.playerPos.x, this.playerPos.z);
    const kx = 111.32 * Math.max(0.2, Math.cos((pLat * Math.PI) / 180));
    for (const [hex, f] of this.far) {
      if (this.entries.has(hex)) continue;
      const distKm = Math.hypot((f.data.lat - pLat) * 111.32, (f.data.lon - pLon) * kx);
      noteListContact(
        this.listIndex, hex, distKm, v,
        this.pinnedHexes.has(hex) || hex === this.followHex, now,
      );
    }
  }

  /** Marca/desmarca voo p/ permanecer (janela de tráfego real). */
  setPinned(hex: string, on: boolean) {
    if (on) this.pinnedHexes.add(hex); else this.pinnedHexes.delete(hex);
  }
  isPinned(hex: string) { return this.pinnedHexes.has(hex); }

  /** Voo protegido de expiração: acompanhado, marcado ou dentro da
      permanência pós-acompanhamento. Sinal pode sumir: ele extrapola
      e continua existindo/mostrado; quando o sinal volta, reacquire
      com correção gradual (mesma entrada, sem recriar). */
  private isKept(e: Entry, now: number) {
    return e.hex === this.followHex || this.pinnedHexes.has(e.hex) || now < e.keepUntil;
  }

  /** Resumo p/ Opções: cópias rompidas vivas e a pior delas. */
  ruptureLabel(): string {
    const ruptured = [...this.entries.values()].filter((e) => e.rupture && e.rupture.phase !== "dead");
    if (!ruptured.length) return "nenhuma cópia rompida agora";
    const worst = ruptured[0];
    return `${ruptured.length} rompida(s): ${this.callsignOf(worst)} → ${worst.rupture!.destCtx.icao} pista ${worst.rupture!.destIdent} (${damageSummary(worst.rupture!.partDmg)})`;
  }

  private queueRadioLines(lines: { who: "pilot" | "atc"; callsign: string; text: string; delayMs: number }[]) {
    const now = performance.now();
    for (const l of lines) {
      this.radioQueue.push({ at: now + l.delayMs, callsign: l.callsign, text: l.text, kind: l.who });
    }
  }

  /**
   * Acerto em aeronave ADS-B. Em paz: protegida — hp restaurado, sem
   * ruptura, torre cobra quem atirou. Em guerra com a ruptura ligada:
   * o primeiro acerto ROMPE (cópia local assume a física); os seguintes
   * agravam a cópia pela peça atingida. Desligada: clássico (hp).
   */
  private onAdsbHit(e: Entry, amount: number, at: THREE.Vector3, w: string, part?: VolumePart) {
    if (e.rupture) { this.applyRuptureHit(e, amount, at, part); return; }
    const dec = ruptureDecision({
      enabled: this.ruptureOn,
      warDeclared: this.hooks?.isWarDeclared() ?? false,
      alreadyRuptured: false, amount,
    });
    if (dec.reason === "paz") {
      e.dmg.hp = e.dmg.maxHp; // tráfego real protegido em paz
      this.fx.puff(at, [0.7, 0.75, 0.8], 0.5, 1.5, 5, 2);
      const now = performance.now();
      if (this.hooks && now - this.peaceHitRadioAt > 12000) {
        this.peaceHitRadioAt = now;
        this.hooks.onRadio(
          `TORRE ${(this.activeIcao || "LOCAL")}`,
          `${this.hooks.playerCallsign()}, cessar fogo! ${this.callsignOf(e)} é tráfego civil real identificado e estamos em paz. Afaste-se.`,
          "atc",
        );
      }
      return;
    }
    if (!dec.rupture) {
      this.fx.puff(at, [0.15, 0.14, 0.13], 0.7, 3, 10, 2.5);
      return;
    }
    this.startRupture(e, amount, at, part, w);
    // o primeiro acerto rompe, não apaga: a cadeia física decide o fim
    e.dmg.hp = Math.max(e.dmg.hp, e.dmg.maxHp * 0.3);
    e.dmg.alive = true;
  }

  /** escolhe alternativa + sentido de pouso (vento de proa + alinhamento) */
  private chooseDest(e: Entry, spec: AircraftSpec, pos: THREE.Vector3, partDmg: PartDamageState) {
    const headingVec = new THREE.Vector3(Math.sin(e.trackRad), 0, -Math.cos(e.trackRad));
    const wind = new THREE.Vector3();
    this.lastEnv?.windAt(Math.max(0, pos.y - groundHeight(pos.x, pos.z)), wind);
    type Cand = {
      icao: string; ident: string; distM: number; runwayLenM: number; levelY: number;
      ctx: GroundCtx; rwy: GroundRunway; dirX: number; dirZ: number;
    };
    const cands: Cand[] = [];
    for (const ctx of this.groundCtxs) {
      for (const rwy of ctx.runways) {
        let bestDir = 1, bestScore = -Infinity;
        for (const sign of [1, -1]) {
          const dx = rwy.ux * sign, dz = rwy.uz * sign;
          // pouso contra o vento (wind = p/ onde o ar vai) e sem curva
          // de 180° desnecessária quando o vento é fraco
          const score = -(dx * wind.x + dz * wind.z) * 1.6
            + (dx * headingVec.x + dz * headingVec.z) * 2.2;
          if (score > bestScore) { bestScore = score; bestDir = sign; }
        }
        const dirX = rwy.ux * bestDir, dirZ = rwy.uz * bestDir;
        const thrX = rwy.cx - dirX * (rwy.len / 2), thrZ = rwy.cz - dirZ * (rwy.len / 2);
        cands.push({
          icao: ctx.icao, ident: bestDir > 0 ? rwy.leId : rwy.heId,
          distM: Math.hypot(pos.x - thrX, pos.z - thrZ),
          runwayLenM: rwy.len, levelY: ctx.level, ctx, rwy, dirX, dirZ,
        });
      }
    }
    if (!cands.length) {
      const ctx: GroundCtx = {
        icao: "LOCAL", level: 0,
        runways: [{ cx: 0, cz: 0, ux: 0, uz: -1, len: 3000, wid: 45, leId: "36", heId: "18" }],
        apronX: 300, apronZ: 0, outX: 1, outZ: 0,
      };
      cands.push({
        icao: "LOCAL", ident: "36", distM: Math.hypot(pos.x, pos.z),
        runwayLenM: 3000, levelY: 0, ctx, rwy: ctx.runways[0], dirX: 0, dirZ: -1,
      });
    }
    const engineDead = partDmg.health.engine < 0.22;
    const choice = chooseDiversion(cands, {
      minRunwayM: minRunwayM(spec),
      glideReachM: engineDead
        ? glideReachM(Math.max(0, pos.y - cands[0].levelY), spec)
        : null,
    })!;
    return choice.cand;
  }

  /**
   * A RUPTURA: nasce a cópia local na pose/velocidade do dado real
   * daquele instante, o modelo real vira fantasma translúcido e segue
   * o feed, e a cópia passa a voar pela física com o dano localizado
   * do acerto. Mayday no rádio, torre libera a pista da alternativa,
   * tráfego do circuito abre caminho, atirador é cobrado.
   */
  private startRupture(e: Entry, amount: number, at: THREE.Vector3, part: VolumePart | undefined, _w: string) {
    const cs = this.callsignOf(e);
    const baseSpec = byId(e.specId);
    const spec = scaledSpecFields(baseSpec, e.specScale);
    const model = this.acquire(e.poolKey, baseSpec, e.specScale, cs);
    const label = makeLabel(`${cs} ⚠`, "#f87171", "SIMULADO AVARIADO");
    label.position.y = model.span * 0.28 + 5;
    attachSingleLabel(model.group, label);
    const pos = e.pos.clone();
    const quat = e.model.group.quaternion.clone();
    model.group.position.copy(pos);
    model.group.quaternion.copy(quat);
    model.group.visible = this.enabled;
    this.scene.add(model.group);

    // fantasma: modelo real translúcido (materiais clonados, originais
    // guardados p/ restaurar ao devolver ao pool) + rótulo próprio
    const ghostMats: RuptureCopy["ghostMats"] = [];
    e.model.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      ghostMats.push({ mesh, mat: mesh.material });
      const clone = (m: THREE.Material) => {
        const c = m.clone();
        c.transparent = true;
        c.opacity = 0.3;
        c.depthWrite = false;
        return c;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(clone) : clone(mesh.material);
      mesh.castShadow = false;
    });
    const ghostLabel = makeLabel(cs, "#7dd3fc", "FANTASMA — voo real");
    ghostLabel.position.y = e.model.span * 0.28 + 5;
    e.label = attachSingleLabel(e.model.group, ghostLabel);

    const partDmg = createPartDamage();
    // combustível real desconhecido: 62% é a hipótese declarada da cópia
    const fuelFrac = 0.62;
    const ev = this.localizedDamageOn
      ? applyLocalizedHit(partDmg, { part, dmg: amount, maxHp: e.dmg.maxHp, fuelFrac })
      : null;
    const severity = ruptureSeverity(partDmg);
    const dest = this.chooseDest(e, spec, pos, partDmg);
    const agl = pos.y - groundHeight(pos.x, pos.z);
    const onGround = e.data.onGround || agl < spec.gearHeight + 2;
    const vel = new THREE.Vector3(e.vel.x, onGround ? 0 : e.vsMs, e.vel.z);
    const rupture: RuptureCopy = {
      model, label, spec, params: deriveParams(spec),
      phys: {
        pos: { x: pos.x, y: pos.y, z: pos.z },
        vel: { x: vel.x, y: vel.y, z: vel.z },
        quat: { x: quat.x, y: quat.y, z: quat.z, w: quat.w },
        omega: { x: 0, y: 0, z: 0 }, trim: -0.06,
      },
      pos, vel, quat,
      massKg: computeMassKg(spec, fuelFrac, { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0 }).totalKg,
      fuelFrac,
      eng: onGround ? 0.25 : 0.62, throttleCmd: onGround ? 0.25 : 0.62,
      gearPos: onGround || agl < 320 ? 1 : 0,
      flapsPos: agl < 700 ? 0.5 : 0,
      steerAngle: 0, alpha: 0, liftN: 0, contact: onGround, gForce: 1,
      cmdFilt: { pitch: 0, roll: 0, throttle: onGround ? 0.25 : 0.62 },
      lodAcc: 0, prevPos: pos.clone(), prevQuat: quat.clone(),
      partDmg, envState: createEnvDamage(29), envFx: null,
      holes: makeHolePool(), fxAcc: 0, scrapeT: 0,
      phase: onGround ? "stopped" : "stabilize",
      phaseT: performance.now(), startedAt: performance.now(),
      severity,
      destCtx: dest.ctx, destRwy: dest.rwy,
      destDirX: dest.dirX, destDirZ: dest.dirZ, destIdent: dest.ident,
      holdCenter: null, announced: new Set(), shooterWarnedAt: performance.now(),
      stoppedAt: onGround ? performance.now() : 0, ghostMats, modelReleased: false,
    };
    e.rupture = rupture;
    if (onGround) e.dmg.alive = false; // atingida no solo: para ali, não taxia p/ a alternativa
    // furo onde pegou, preso à cópia
    const local = model.group.worldToLocal(at.clone());
    const nrm = local.clone(); nrm.z *= 0.3;
    attachHole(rupture.holes, model.group, local,
      nrm.lengthSq() > 0.01 ? nrm : new THREE.Vector3(0, 1, 0),
      Math.min(2.2, 0.45 + amount / 26));
    for (const det of ev?.detached ?? []) this.detachRupturePart(e, det);
    // o registro de dano passa a ser da cópia (fantasma não é alvo)
    e.dmg.center.copy(pos);
    e.dmg.poseQuat = model.group.quaternion;
    e.dmg.name = `${cs} (SIMULADO AVARIADO)`;
    e.dmg.vel = vel.clone();

    const firePart = (Object.keys(partDmg.fire) as HealthPartId[]).find((id) => partDmg.fire[id] > 0.05);
    const damageLabel = firePart
      ? `fogo no ${HEALTH_LABEL[firePart]}`
      : `${HEALTH_LABEL[ev?.main ?? "fuselage"]} avariado`;
    const thrX = dest.rwy.cx - dest.dirX * (dest.rwy.len / 2);
    const thrZ = dest.rwy.cz - dest.dirZ * (dest.rwy.len / 2);
    const headingDeg = (Math.atan2(thrX - pos.x, -(thrZ - pos.z)) * 180) / Math.PI;
    if (this.hooks) {
      this.queueRadioLines(ruptureRadioScript({
        callsign: cs,
        towerName: dest.ctx.icao === this.activeIcao ? this.hooks.towerName() : dest.ctx.icao,
        destIcao: dest.ctx.icao, ident: dest.ident,
        damageLabel, severity,
        shooterCallsign: this.hooks.playerCallsign(),
        headingDeg,
      }));
      this.hooks.onEmergencyYield(dest.ctx.icao, cs);
    }
    this.onEvent(
      `⚠ RUPTURA ADS-B: ${cs} foi atingido e a cópia local assumiu a física (${damageSummary(partDmg)}), ` +
      `divergindo do voo real. O avião de verdade segue como fantasma translúcido; ` +
      `ao acompanhar, o checkbox alterna entre simulado avariado e fantasma. Alternativa: ${dest.ctx.icao} pista ${dest.ident}.`,
    );
  }

  private detachRupturePart(e: Entry, det: import("./damageModel").PartId) {
    const r = e.rupture;
    if (!r) return;
    this.fx.breakBurst(r.pos.clone(), r.spec.span, r.vel);
    this.fx.dropWreck({
      obj: null, pos: r.pos.clone(),
      vel: r.vel.clone().multiplyScalar(0.9).add(new THREE.Vector3(det.endsWith("L") ? -5 : det.endsWith("R") ? 5 : 0, 2, 3).applyQuaternion(r.quat)),
      quat: r.quat.clone(), span: r.spec.span * 0.24, quiet: true,
    });
    this.hooks?.onRadio(this.callsignOf(e),
      `${this.callsignOf(e)}: perdi o ${PART_LABEL[det]}!`, "pilot");
  }

  /** acertos seguintes: agravam a cópia pela peça, nunca o fantasma */
  private applyRuptureHit(e: Entry, amount: number, at: THREE.Vector3, part?: VolumePart) {
    const r = e.rupture;
    if (!r || r.phase === "dead" || r.phase === "stopped") return;
    if (!this.localizedDamageOn) {
      this.fx.puff(r.pos, [0.15, 0.14, 0.13], 0.7, 3, 10, 2.5);
      return;
    }
    const engineWasOk = r.partDmg.health.engine >= 0.22;
    const ev = applyLocalizedHit(r.partDmg, { part, dmg: amount, maxHp: e.dmg.maxHp, fuelFrac: r.fuelFrac });
    const local = r.model.group.worldToLocal(at.clone());
    const nrm = local.clone(); nrm.z *= 0.3;
    attachHole(r.holes, r.model.group, local,
      nrm.lengthSq() > 0.01 ? nrm : new THREE.Vector3(0, 1, 0),
      Math.min(2.2, 0.45 + amount / 26));
    for (const det of ev.detached) this.detachRupturePart(e, det);
    for (const crit of ev.becameCritical) {
      this.hooks?.onRadio(this.callsignOf(e),
        `${this.callsignOf(e)}: ${HEALTH_LABEL[crit]} crítico!`, "pilot");
    }
    for (const ig of ev.ignited) {
      this.hooks?.onRadio(this.callsignOf(e),
        `MAYDAY, MAYDAY — ${this.callsignOf(e)} com fogo no ${HEALTH_LABEL[ig]}!`, "pilot");
    }
    r.severity = ruptureSeverity(r.partDmg);
    // motor morreu agora: reavalia a alternativa pelo alcance de planeio
    if (engineWasOk && r.partDmg.health.engine < 0.22 && r.phase !== "final" && r.phase !== "flare") {
      const dest = this.chooseDest(e, r.spec, r.pos, r.partDmg);
      if (dest.ctx.icao !== r.destCtx.icao || dest.ident !== r.destIdent) {
        r.destCtx = dest.ctx; r.destRwy = dest.rwy;
        r.destDirX = dest.dirX; r.destDirZ = dest.dirZ; r.destIdent = dest.ident;
        r.phase = "divert"; r.phaseT = performance.now(); r.holdCenter = null;
        this.hooks?.onRadio(`TORRE ${dest.ctx.icao}`,
          `${this.callsignOf(e)}, sem motor a alternativa passa a ser ${dest.ctx.icao} pista ${dest.ident}, liberada. Planeie direto.`, "atc");
        this.hooks?.onEmergencyYield(dest.ctx.icao, this.callsignOf(e));
      }
    }
    // consequência p/ quem continua atirando na emergência
    const now = performance.now();
    if (this.hooks && now - r.shooterWarnedAt > 20000) {
      r.shooterWarnedAt = now;
      this.hooks.onRadio(`TORRE ${r.destCtx.icao}`,
        `${this.hooks.playerCallsign()}, você está atirando numa aeronave em emergência declarada. Cessar fogo — última advertência.`, "atc");
    }
  }

  /**
   * Fim da cópia rompida: hp zerado/fire chain/impacto. Explosão só se
   * a cadeia física completou (tanque em fogo) ou no impacto final
   * velocidade × combustível — tiro que zera hp despedaça sem bola de
   * fogo, igual ao NPC. O fantasma real continua (ou some com o sinal).
   */
  private destroyRupture(e: Entry, at: THREE.Vector3, explode: boolean) {
    const r = e.rupture;
    if (!r || r.phase === "dead") return;
    r.phase = "dead";
    e.dmg.alive = false;
    e.dmg.hp = 0;
    const fuelKg = r.spec.fuelKg * r.fuelFrac;
    const spd = r.vel.length();
    if (explode) {
      this.fx.explosion(at, Math.max(12, explosionSize(r.spec.span, fuelKg, Math.max(38, spd)) * 0.55));
    }
    this.fx.breakBurst(r.pos.clone(), r.spec.span * 1.2, r.vel);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(r.quat);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(r.quat);
    for (const sep of [
      right.clone().multiplyScalar(-8).addScaledVector(up, 3),
      right.clone().multiplyScalar(8).addScaledVector(up, 3),
      up.clone().multiplyScalar(6),
      right.clone().multiplyScalar(-10),
      right.clone().multiplyScalar(10),
    ]) {
      this.fx.dropWreck({
        obj: null, pos: r.pos.clone(),
        vel: r.vel.clone().multiplyScalar(0.88).add(sep),
        quat: r.quat.clone(), span: r.spec.span * 0.24, quiet: true,
      });
    }
    r.label.visible = false;
    this.hooks?.onRadio(`TORRE ${r.destCtx.icao}`,
      `${this.callsignOf(e)}, torre chamando... ${this.callsignOf(e)}, responda. Atenção tráfego: perdemos contato com a emergência.`, "atc");
    this.onEvent(`💥 A cópia avariada de ${this.callsignOf(e)} se perdeu (${damageSummary(r.partDmg)}). O voo real segue no fantasma translúcido.`);
    const model = r.model, holes = r.holes, label = r.label;
    this.fx.dropWreck({
      obj: model.group, pos: r.pos.clone(), vel: r.vel.clone(),
      quat: r.quat.clone(), span: r.spec.span,
      impactBlast: (speed) => speed >= explosionThreshold(fuelKg, "nose")
        ? explosionSize(r.spec.span, fuelKg, speed) : 0,
      fire: fireIntensity(fuelKg, 55),
      onImpact: (hit, _gy, _water, speed) => {
        if (speed >= explosionThreshold(fuelKg, "nose")) {
          this.registry.explode(hit, Math.max(30, explosionSize(r.spec.span, fuelKg, speed) * 0.9), 140, "blast", false, performance.now());
        }
      },
      onDone: () => {
        if (r.modelReleased) return;
        r.modelReleased = true;
        void label;
        this.releaseModel(model, e.poolKey, holes); // limpa a etiqueta
        if (this.entries.get(e.hex) === e && e.ghostLost) this.release(e);
      },
    });
  }

  private ingest(list: AdsbAircraft[]) {
    const now = performance.now();
    const seen = new Set<string>();
    // LOD: mais perto do jogador primeiro — os modelos (teto) vão p/
    // quem está perto; o resto vira contato distante só-dado.
    // lista já vem ordenada por distância (worker ou fallback):
    // mais perto do jogador primeiro — os modelos (teto) vão p/ quem
    // está perto; o resto vira contato distante só-dado.
    const sorted = list;
    for (const a of sorted) {
      if (!a.hex || this.downed.has(a.hex)) continue;
      seen.add(a.hex);
      const w = this.frame.toWorld(a.lat, a.lon);
      // coleção da lista mantida aqui, na ingestão: dentro do raio da
      // lista (ou acompanhado/marcado) entra no índice; fora, sai. O
      // mapa segue com entries+far dos 500 km, sem passar pela lista.
      const distPlayerM = Math.hypot(w.x - this.playerPos.x, w.z - this.playerPos.z);
      noteListContact(
        this.listIndex, a.hex, distPlayerM / 1000, this.listRadiusKm,
        this.pinnedHexes.has(a.hex) || a.hex === this.followHex, now,
      );
      const altY = a.onGround ? groundHeight(w.x, w.z) : a.altFt / FT - this.elevM;
      const trackRad = (a.trackDeg * Math.PI) / 180;
      const gsMs = a.gsKt / 1.94384;
      const vel = new THREE.Vector3(Math.sin(trackRad) * gsMs, 0, -Math.cos(trackRad) * gsMs);
      let e = this.entries.get(a.hex);
      if (!e) {
        // longe do jogador (e não marcado): contato distante só-dado,
        // sem modelo/etiqueta/GLB — extrapolado sob demanda.
        if (distPlayerM > MODEL_RADIUS_M && !this.pinnedHexes.has(a.hex)) {
          this.far.set(a.hex, {
            data: a,
            fixAt: now - Math.min(120, Math.max(0, a.seenSec || 0)) * 1000,
          });
          continue;
        }
        this.far.delete(a.hex);
        if (this.entries.size >= MAX_MODELS) {
          // substitui o mais distante, se o novo estiver mais perto
          let far: Entry | null = null;
          let fd = 0;
          for (const x of this.entries.values()) {
            if (x.hex === this.followHex || x.rupture || this.isKept(x, now)) continue; // acompanhado/marcado/rompida nunca é despejado
            const d = x.pos.distanceToSquared(this.playerPos);
            if (d > fd) { fd = d; far = x; }
          }
          const nd = (w.x - this.playerPos.x) ** 2 + (w.z - this.playerPos.z) ** 2;
          if (!far || nd >= fd) {
            // sem modelo pelo teto, mas continua contato só-dado:
            // lista próxima e mapa enxergam (antes sumia de tudo)
            this.far.set(a.hex, {
              data: a,
              fixAt: now - Math.min(120, Math.max(0, a.seenSec || 0)) * 1000,
            });
            continue;
          }
          // despejado vira contato só-dado, não some do mapa/lista
          this.far.set(far.hex, { data: far.data, fixAt: far.lastFix });
          this.release(far);
        }
        const { key, spec, scale, identity } = specFor(a);
        const model = this.acquire(key, spec, scale, a.flight || a.reg || "");
        const cs = a.flight || a.reg || a.hex.toUpperCase();
        const label = makeLabel(cs, emergencyOf(a) ? "#f87171" : "#fcd34d", `${a.type || a.category || "ADS-B"}${a.reg ? " · " + a.reg : ""}`);
        label.position.y = model.span * 0.28 + 5;
        attachSingleLabel(model.group, label);
        this.scene.add(model.group);
        const pos = new THREE.Vector3(w.x, altY + (a.onGround ? model.gearH : 0), w.z);
        model.group.position.copy(pos);
        // colisão pela geometria: volumes da spec resolvida na escala do
        // modelo (helicóptero tem volumes próprios); pose viva do grupo
        const volumes = HELI_TYPES.test(a.type || "")
          ? buildHelicopterVolumes(model.span)
          : buildAircraftVolumes(dimsForSpec(spec, scale));
        const dmg = this.registry.add({
          id: `adsb-${a.hex}`, name: `${cs} (TRÁFEGO REAL)`, kind: "aircraft", team: "neutral",
          center: pos.clone(), radius: Math.max(6, model.span * 0.42), hp: 160, points: -500, heat: 0.8, respawnMs: 0,
          volumes, poseQuat: model.group.quaternion,
          boundingRadius: boundingRadius(volumes), massKg: spec.mass * scale ** 3,
          hpScaleForHit: (part) => (this.localizedDamageOn ? hpScaleForVolume(part) : 1),
        });
        e = {
          hex: a.hex, model, identity, poolKey: key, label, dmg, data: a, pos, target: pos.clone(), vel,
          vsMs: a.vsFpm / 196.85, vsT: a.vsFpm / 196.85, velT: vel.clone(), trackRad, trackT: trackRad, bank: 0, pitch: 0, lastFix: now - Math.min(120, Math.max(0, a.seenSec || 0)) * 1000, prevTrack: trackRad, prevFixT: now, trailT: 0, phase: "live", phaseT: now, assumed: false, taxiDist: 0,
          gndSpd: 0, gndY: 0, gndDirX: 0, gndDirZ: -1, taxiPts: [], taxiIdx: 0,
          wasAirborne: !a.onGround, gndCtx: null, gndRwy: null, landDirX: 0, landDirZ: 0,
          specId: identity.proceduralSpec, specScale: scale, glbTried: false, glbRetryAt: 0, glbModel: "", glbApprox: false,
          rupture: null, ghostLost: false, keepUntil: 0,
        };
        dmg.onHit = (amount, at, w, part) => { const ent = this.entries.get(a.hex); if (ent) this.onAdsbHit(ent, amount, at, w, part); };
        dmg.onDestroyed = (w, at) => {
          // Frente 8: hp zerado no primeiro acerto letal ainda rompe —
          // a cópia assume a física e a cadeia (fogo/impacto) decide,
          // em vez de o tráfego real simplesmente explodir e sumir.
          const entR = this.entries.get(a.hex);
          if (entR && !entR.rupture) {
            const dec = ruptureDecision({
              enabled: this.ruptureOn,
              warDeclared: this.hooks?.isWarDeclared() ?? false,
              alreadyRuptured: false, amount: 1,
            });
            if (dec.rupture) {
              entR.dmg.alive = true;
              entR.dmg.hp = entR.dmg.maxHp * 0.3;
              this.startRupture(entR, entR.dmg.maxHp * 0.55, at, entR.dmg.lastHitPart, w);
              return;
            }
          }
          if (entR?.rupture) {
            this.destroyRupture(entR, at, !this.localizedDamageOn || entR.rupture.partDmg.exploded);
            return;
          }
          this.downed.add(a.hex);
          const ent0 = this.entries.get(a.hex);
          // combustível da spec resolvida (qualquer aeronave): explosão
          // proporcional, despedaçamento com peças independentes
          const fuelKg = byId(ent0?.specId ?? identity.proceduralSpec).fuelKg;
          const spd = ent0 ? Math.hypot(ent0.vel.x, ent0.vsMs, ent0.vel.z) : 60;
          this.fx.explosion(at, Math.max(12, explosionSize(model.span, fuelKg, Math.max(38, spd)) * 0.55));
          this.fx.breakBurst(at, model.span * 1.2, ent0?.vel ?? new THREE.Vector3());
          const ent = ent0;
          if (!ent) return;
          {
            const right = new THREE.Vector3(1, 0, 0).applyQuaternion(ent.model.group.quaternion);
            const up = new THREE.Vector3(0, 1, 0).applyQuaternion(ent.model.group.quaternion);
            for (const sep of [
              right.clone().multiplyScalar(-8).addScaledVector(up, 3),
              right.clone().multiplyScalar(8).addScaledVector(up, 3),
              up.clone().multiplyScalar(6),
              right.clone().multiplyScalar(-10),
              right.clone().multiplyScalar(10),
            ]) {
              this.fx.dropWreck({
                obj: null, pos: ent.pos.clone(),
                vel: ent.vel.clone().setY(ent.vsMs).multiplyScalar(0.88).add(sep),
                quat: ent.model.group.quaternion.clone(), span: ent.model.span * 0.24, quiet: true,
              });
            }
          }
          // sai do feed/registry, mas o modelo vira destroço em chamas até o chão
          this.entries.delete(ent.hex);
          this.registry.remove(ent.dmg);
          ent.label.visible = false;
          if (this.followHex === ent.hex) this.followHex = null;
          const vel = ent.vel.clone(); vel.y = ent.vsMs;
          this.fx.dropWreck({
            obj: ent.model.group, pos: ent.pos.clone(), vel,
            quat: ent.model.group.quaternion, span: ent.model.span,
            impactBlast: (speed) => speed >= explosionThreshold(fuelKg, "nose")
              ? explosionSize(ent.model.span, fuelKg, speed) : 0,
            fire: fireIntensity(fuelKg, 55),
            onImpact: (hit, _gy, _water, speed) => {
              if (speed >= explosionThreshold(fuelKg, "nose")) {
                this.registry.explode(hit, Math.max(30, explosionSize(ent.model.span, fuelKg, speed) * 0.9), 140, "blast", false, performance.now());
              }
            },
            onDone: () => {
              stripAircraftLabels(ent.model.group);
              this.scene.remove(ent.model.group);
              if (ent.model.imported) {
                ent.model.imported.dispose();
                this.glbCount = Math.max(0, this.glbCount - 1);
              } else {
                const arr = this.pool.get(ent.poolKey) ?? [];
                if (arr.length < 10) arr.push(ent.model);
                this.pool.set(ent.poolKey, arr);
              }
            },
          });
        };
        this.entries.set(a.hex, e);
        this.maybeUpgradeGlb(e);
      } else {
        if (e.ghostLost) {
          // sinal real voltou: o fantasma reacende onde o avião de
          // verdade está — a cópia rompida NÃO é teleportada p/ ele
          e.ghostLost = false;
          e.phase = "live"; e.phaseT = now;
          e.pos.set(w.x, altY + (a.onGround ? e.model.gearH : 0), w.z);
          e.target.copy(e.pos);
          e.vel.copy(vel); e.velT.copy(vel);
          e.trackRad = trackRad; e.trackT = trackRad;
          e.model.group.visible = this.enabled;
          this.onEvent(`👻 Sinal real de ${this.callsignOf(e)} de volta — fantasma reacendido na posição verdadeira; a cópia avariada segue divergindo.`);
        }
        // Idade REAL do fix: o adsb.fi mantém a aeronave na lista com a
        // posição velha (seen_pos crescendo) durante pouso/taxi. Antes
        // lastFix=now a cada poll, então o gatilho de "feed sumiu" (>8 s)
        // nunca disparava e o dead-reckoning extrapolava reto na velocidade
        // de pouso — subindo montanha e indo para o oceano.
        const seenAge = Math.min(120, Math.max(0, a.seenSec || 0));
        e.lastFix = Math.max(e.lastFix, now - seenAge * 1000);
        e.data = a;
        e.dmg.name = `${a.flight || a.reg || a.hex.toUpperCase()} (TRÁFEGO REAL)`;
        if (!a.onGround && (altY > 50 || gsMs > 45)) e.wasAirborne = true;
        const synthGround = e.phase === "rollout" || e.phase === "taxi" || e.phase === "parked";
        if (synthGround) {
          // Comportamento assumido é dono do pouso/táxi: fix novo NÃO
          // devolve p/ "live" nem teleporta. Só arremetida/decolagem/
          // abandono de verdade no feed devolvem — e sem salto
          // (returnToFeed mistura a partir de onde o modelo está).
          const ret = feedReturnDecision({
            seenAgeSec: seenAge, onGround: a.onGround, gsMs,
            vsMs: a.vsFpm / 196.85,
            altAboveLevelM: altY - (e.gndCtx?.level ?? groundHeight(w.x, w.z)),
            distFromAssumedM: Math.hypot(w.x - e.pos.x, w.z - e.pos.z),
          });
          if (ret) this.returnToFeed(e, now, w, altY, vel, trackRad, a.vsFpm / 196.85, seenAge);
          continue;
        }
        if (e.phase === "synthetic") {
          // Aproximação assumida: o feed cru não manda mais na posição.
          // Ouvimos só p/ arremetida/abandono (devolve sem salto) e
          // toque confirmado (sequência no solo a partir de onde o
          // modelo está, sem teleporte p/ a coordenada do fix).
          if (a.onGround && seenAge < 8
            && e.pos.y - (e.gndCtx?.level ?? groundHeight(e.pos.x, e.pos.z)) < 70) {
            this.beginGround(e, now, e.gndCtx ?? undefined, e.gndRwy ?? undefined);
            continue;
          }
          const ret = feedReturnDecision({
            seenAgeSec: seenAge, onGround: a.onGround, gsMs,
            vsMs: a.vsFpm / 196.85,
            altAboveLevelM: altY - (e.gndCtx?.level ?? groundHeight(w.x, w.z)),
            distFromAssumedM: Math.hypot(w.x - e.pos.x, w.z - e.pos.z),
          });
          if (ret) this.returnToFeed(e, now, w, altY, vel, trackRad, a.vsFpm / 196.85, seenAge);
          continue;
        }
        if (e.phase !== "live") { e.phase = "live"; e.phaseT = now; e.assumed = false; }
        // TOQUE com feed vivo: pousou (estava voando, agora onGround rápido
        // na área de um aeroporto do catálogo) → a sequência sintética
        // assume na hora: freia, sai da pista, taxia ao pátio, estaciona e
        // some. Seguir o feed no solo era o bug: gs/track do rollout vêm
        // espaçados/velhos e a extrapolação seguia reta para fora.
        if (a.onGround && e.wasAirborne && gsMs > 12) {
          // sem teleporte p/ a coordenada do fix: a sequência no solo
          // nasce de onde o modelo está (beginGround alinha ao eixo)
          const choice = this.landingChoice(e);
          const near = choice ?? this.nearestCtx(e.pos.x, e.pos.z, 900);
          if (near) {
            if (choice) { e.landDirX = choice.dirX; e.landDirZ = choice.dirZ; }
            e.assumed = true;
            this.beginGround(e, now, near.ctx, near.rwy);
            continue;
          }
        }
        // correção suave: a posição reportada já nasce velha (seenSec);
        // extrapola até "agora" para o alvo não ficar para trás e saltar.
        // No solo a extrapolação é curta: posição de taxi velha não pode
        // virar uma reta longa para fora do aeroporto.
        const age = a.onGround ? Math.min(2, seenAge) : Math.min(45, seenAge);
        e.target.set(w.x + vel.x * age, altY + (a.onGround ? e.model.gearH : (a.vsFpm / 196.85) * age), w.z + vel.z * age);
        // salto implausível (coordenada poluída, troca de fonte) não
        // teleporta nem faz vai-e-volta: o alvo é truncado ao que a
        // aeronave andaria entre fixes e converge nos próximos polls
        const dtFixGate = Math.max(1, (now - e.prevFixT) / 1000);
        const gated = gateFixJump({
          dx: e.target.x - e.pos.x, dz: e.target.z - e.pos.z,
          dtSec: dtFixGate, gsMs, onGround: a.onGround,
        });
        if (gated.gated) e.target.set(e.pos.x + gated.dx, e.target.y, e.pos.z + gated.dz);
        // inclinação em curva a partir da razão de guinada reportada
        let dT = trackRad - e.prevTrack;
        while (dT > Math.PI) dT -= 2 * Math.PI;
        while (dT < -Math.PI) dT += 2 * Math.PI;
        const dtFix = Math.max(1, (now - e.prevFixT) / 1000);
        const yawRate = dT / dtFix;
        e.bank = a.onGround ? 0 : clamp(Math.atan((gsMs * yawRate) / 9.81), -0.5, 0.5);
        e.prevTrack = trackRad;
        e.prevFixT = now;
        e.velT.copy(vel);
        if (a.onGround) {
          // táxi: aceleração plausível entre fixes (gs ruidoso não
          // vira tranco) e rumo só muda com velocidade de verdade —
          // parado/devagar, o track do feed é ruído puro
          const dv = e.velT.clone().sub(e.vel);
          const dvMax = 3.2 * dtFixGate + 6;
          if (dv.length() > dvMax) e.velT.copy(e.vel).addScaledVector(dv.normalize(), dvMax);
          if (gsMs >= 3.5) e.trackT = trackRad;
        } else {
          e.trackT = trackRad;
        }
        e.vsT = a.onGround ? 0 : a.vsFpm / 196.85;
        this.maybeUpgradeGlb(e);
      }
    }
    // rebaixa p/ contato distante quem ficou longe demais (modelo
    // liberado; acompanhado/marcado/rompida nunca rebaixa)
    for (const e of [...this.entries.values()]) {
      if (e.rupture || this.isKept(e, now) || e.phase !== "live") continue;
      if (Math.hypot(e.pos.x - this.playerPos.x, e.pos.z - this.playerPos.z) > DEMOTE_RADIUS_M) {
        this.far.set(e.hex, { data: e.data, fixAt: e.lastFix });
        this.release(e);
      }
    }
    // poda dos distantes: velhos demais ou acima do teto (mais velhos)
    for (const [hex, f] of this.far) {
      if (this.entries.has(hex) || now - f.fixAt > FAR_PRUNE_MS) this.far.delete(hex);
    }
    if (this.far.size > FAR_MAX) {
      const byAge = [...this.far.entries()].sort((a, b) => a[1].fixAt - b[1].fixAt);
      for (let i = 0; i < byAge.length - FAR_MAX; i++) this.far.delete(byAge[i][0]);
    }
    // remove quem sumiu do feed (pousou fora do raio, transponder
    // desligado…). Durante queda do feed inteiro o limite no ar é bem
    // maior: extrapola, não some (ver extrapolateLimitMs).
    const feedDown = this.status !== "live";
    for (const e of [...this.entries.values()]) {
      if (!seen.has(e.hex) && e.phase === "live" && !this.isKept(e, now)
        && now - e.lastFix > extrapolateLimitMs(e.data.onGround, feedDown)) this.releaseOrGhostLost(e);
    }
  }

  /** gira trackRad em direção ao rumo desejado com taxa máxima (rad/s) */
  private turnToward(e: Entry, desired: number, maxRate: number, dt: number) {
    let d = desired - e.trackRad;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    e.trackRad += clamp(d, -maxRate * dt, maxRate * dt);
    return d;
  }

  /**
   * Devolve o controle ao feed real (arremetida/decolagem/abandono)
   * SEM salto: posição/velocidade/rumo renderizados ficam onde estão;
   * só o alvo e as metas de velocidade/rumo passam a ser os do feed —
   * a correção exponencial converge suave nos próximos segundos.
   */
  private returnToFeed(e: Entry, now: number, w: { x: number; z: number }, altY: number,
    vel: THREE.Vector3, trackRad: number, vsMs: number, seenAgeSec: number) {
    e.phase = "live"; e.phaseT = now; e.assumed = false; e.wasAirborne = true;
    const age = Math.min(10, Math.max(0, seenAgeSec));
    e.target.set(w.x + vel.x * age, altY + vsMs * age, w.z + vel.z * age);
    e.velT.copy(vel); e.trackT = trackRad; e.vsT = vsMs;
  }

  /**
   * Inicia a sequência no solo (toque com feed vivo, toque sintético ou feed
   * que sumiu já no solo): captura velocidade, escolhe uma saída da pista e
   * monta a rota de taxi até uma vaga no pátio DAQUELE aeroporto — ativo ou
   * vizinho do catálogo. Nível plano do platô do aeroporto; nunca o relevo.
   */
  private beginGround(e: Entry, now: number, ctxIn?: GroundCtx, rwyIn?: GroundRunway) {
    e.phase = "rollout"; e.phaseT = now; e.taxiDist = 0; e.taxiIdx = 1;
    e.gndSpd = Math.max(e.vel.length(), 8);
    e.vsT = 0; e.vsMs = 0; e.bank = 0;
    const near = ctxIn && rwyIn ? { ctx: ctxIn, rwy: rwyIn } : this.nearestCtx(e.pos.x, e.pos.z, 2500);
    if (!near) {
      // fora de qualquer aeroporto do catálogo: freia reto curto e estaciona
      e.gndCtx = null; e.gndRwy = null;
      e.gndY = groundHeight(e.pos.x, e.pos.z);
      e.pos.y = e.gndY + e.model.gearH;
      e.gndDirX = Math.sin(e.trackRad); e.gndDirZ = -Math.cos(e.trackRad);
      const ahead = e.pos.clone(); ahead.y = e.gndY;
      ahead.x += e.gndDirX * 500; ahead.z += e.gndDirZ * 500;
      const park = ahead.clone(); park.x += e.gndDirX * 60; park.z += e.gndDirZ * 60;
      e.taxiPts = [ahead, park, park.clone(), park.clone()];
      return;
    }
    const { ctx, rwy } = near;
    e.gndCtx = ctx; e.gndRwy = rwy;
    e.gndY = ctx.level;
    e.pos.y = e.gndY + e.model.gearH;
    // sentido de pouso: o escolhido pela trajetória, senão o do eixo
    // mais próximo do rumo atual
    const sign = (e.landDirX || e.landDirZ)
      ? (e.landDirX * rwy.ux + e.landDirZ * rwy.uz >= 0 ? 1 : -1)
      : (e.vel.x * rwy.ux + e.vel.z * rwy.uz >= 0 ? 1 : -1);
    const dx = rwy.ux * sign, dz = rwy.uz * sign;
    if (e.gndSpd > 18) {
      // toque forçado no eixo, no ponto certo: coordenada poluída não
      // pousa em prédio/mar/estacionamento nem no final da pista
      const relX0 = e.pos.x - rwy.cx, relZ0 = e.pos.z - rwy.cz;
      const along0 = clamp(relX0 * dx + relZ0 * dz, touchdownAlong(rwy.len), rwy.len / 2 - 120);
      e.pos.x = rwy.cx + dx * along0;
      e.pos.z = rwy.cz + dz * along0;
      e.trackRad = Math.atan2(dx, -dz);
      e.trackT = e.trackRad;
    }
    e.gndDirX = dx; e.gndDirZ = dz;
    // vetor unitário para o lado do pátio, perpendicular ao sentido de pouso
    const px = -dz, pz = dx; // direita do sentido de pouso
    const side = px * ctx.outX + pz * ctx.outZ >= 0 ? 1 : -1;
    const ox = px * side, oz = pz * side;
    const cx = rwy.cx, cz = rwy.cz, len = rwy.len, wid = rwy.wid;
    const relX = e.pos.x - cx, relZ = e.pos.z - cz;
    const along = relX * dx + relZ * dz; // ao longo da pista, no sentido do pouso
    const across = relX * ox + relZ * oz; // deslocamento para o lado do pátio
    // saídas em -0,45/0/+0,45 do comprimento (conectores desenhados no
    // aeroporto ativo; nos vizinhos são saídas sintéticas equivalentes),
    // convertidas para o sentido do pouso; primeira à frente com folga,
    // senão sai perto da cabeceira final
    const exits = [-0.45, 0, 0.45].map((f) => f * len * sign).sort((a, b) => a - b);
    const exitAlong = exits.find((x) => x > along + 120) ?? len / 2 - 140;
    const at = (a: number, o: number) => new THREE.Vector3(
      cx + dx * a + ox * o, e.gndY, cz + dz * a + oz * o);
    const taxiwayOut = wid / 2 + 110; // taxiway paralela
    // vaga no pátio com deslocamento determinístico por hex (não empilha)
    let hash = 0;
    for (const ch of e.hex) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const apronAlong = (ctx.apronX - cx) * dx + (ctx.apronZ - cz) * dz + ((hash % 5) - 2) * 55;
    const apronOut = Math.max(taxiwayOut + 60, (ctx.apronX - cx) * ox + (ctx.apronZ - cz) * oz) + (hash % 3) * 45;
    if (Math.abs(across) > wid / 2 + 20 && e.gndSpd < 20) {
      // já estava fora da pista (taxiando/pátio): direto para a vaga
      e.phase = "taxi";
      e.gndSpd = Math.min(e.gndSpd, 8);
      const here = e.pos.clone(); here.y = e.gndY;
      e.taxiPts = [here, at(apronAlong, apronOut)];
      return;
    }
    e.taxiPts = [
      at(exitAlong, 0), // saída, ainda no eixo da pista
      at(exitAlong, taxiwayOut), // conector até a taxiway paralela
      at(apronAlong, taxiwayOut), // taxiway paralela até a altura do pátio
      at(apronAlong, apronOut), // vaga no pátio
    ];
  }

  /** posição mundial aproximada de uma peça da cópia (emissão visual) */
  private rupturePartPos(r: RuptureCopy, id: HealthPartId): THREE.Vector3 {
    const s = r.spec;
    const local =
      id === "wingL" || id === "flapL" ? new THREE.Vector3(-s.span * 0.3, 0, s.length * 0.05)
      : id === "wingR" || id === "flapR" ? new THREE.Vector3(s.span * 0.3, 0, s.length * 0.05)
      : id === "elevator" ? new THREE.Vector3(0, 0, s.length * 0.42)
      : id === "rudder" ? new THREE.Vector3(0, s.length * 0.13, s.length * 0.42)
      : id === "engine" ? new THREE.Vector3(0, 0, s.propeller ? -s.length * 0.42 : s.length * 0.3)
      : id === "canopy" ? new THREE.Vector3(0, s.cockpit[0] * 0.8, s.cockpit[1])
      : id === "gear" ? new THREE.Vector3(0, -s.gearHeight * 0.7, s.length * 0.05)
      : new THREE.Vector3(0, -s.length * 0.02, s.length * 0.08);
    return local.applyQuaternion(r.quat).add(r.pos);
  }

  /** passo contínuo do dano da cópia: vazamento drena, fogo espalha,
      estrutura cede sob G — igual ao NPC (Frente 7), visual conta */
  private stepRuptureDamage(e: Entry, dt: number) {
    const r = e.rupture;
    if (!r || !this.localizedDamageOn || r.phase === "dead") return;
    const ev = stepPartDamage(r.partDmg, dt, {
      fuelFrac: r.fuelFrac,
      gForce: r.gForce + (this.envDamageOn ? (r.envFx?.gustG ?? 0) : 0),
      gLimit: r.spec.gLimit,
      airspeed: r.vel.length(),
    });
    r.fuelFrac = Math.max(0, r.fuelFrac - ev.fuelLeakFrac);
    if (ev.hpDrainFrac > 0) {
      e.dmg.hp -= ev.hpDrainFrac * e.dmg.maxHp;
      if (e.dmg.hp <= 0) { this.destroyRupture(e, r.pos.clone(), r.partDmg.exploded); return; }
    }
    for (const det of ev.detached) this.detachRupturePart(e, det);
    for (const sp of ev.spreadTo) {
      this.hooks?.onRadio(this.callsignOf(e),
        `MAYDAY — ${this.callsignOf(e)}: fogo se espalhando p/ o ${HEALTH_LABEL[sp]}!`, "pilot");
    }
    if (ev.exploded) { this.destroyRupture(e, r.pos.clone(), true); return; }
    r.severity = ruptureSeverity(r.partDmg);
    r.fxAcc += dt;
    if (r.fxAcc < 0.08) return;
    const step = r.fxAcc;
    r.fxAcc = 0;
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(r.quat);
    const trail = back.multiplyScalar(Math.min(60, r.vel.length() * 0.35)).add(new THREE.Vector3(0, -2, 0));
    if (ev.leakRate > 0) {
      const at = this.rupturePartPos(r, "tank");
      const n = Math.max(1, Math.round(step * 90 * Math.min(1, ev.leakRate / 0.002)));
      for (let i = 0; i < n; i++) {
        this.fx.puff(at, [0.75, 0.78, 0.8], 0.34, 0.5, 3.2, 1.6, trail.clone().multiplyScalar(0.55));
      }
    }
    const engH = r.partDmg.health.engine;
    if (engH < 0.72 && r.fuelFrac > 0) {
      const at = this.rupturePartPos(r, "engine");
      this.fx.puff(at, [0.1, 0.1, 0.1], 0.25 + (0.72 - engH) * 0.8, 0.7, 4.5, 2.2, trail.clone().multiplyScalar(0.7));
    }
    for (const id of Object.keys(r.partDmg.fire) as HealthPartId[]) {
      const f = r.partDmg.fire[id];
      if (f <= 0.03) continue;
      const at = this.rupturePartPos(r, id);
      this.fx.flame(at, r.spec.span * 0.05 * (0.4 + f));
      this.fx.puff(at, [0.07, 0.07, 0.07], 0.55 * f, 1.2, 7, 3, trail.clone().multiplyScalar(0.8));
    }
  }

  private ruptureVisual(e: Entry, dt: number, now: number, labelsOn: boolean, dispPos: THREE.Vector3, dispQuat: THREE.Quaternion) {
    const r = e.rupture;
    if (!r) return;
    const dist = r.pos.distanceTo(this.playerPos);
    const vis = this.enabled && (dist < RENDER_DIST || e.hex === this.followHex);
    r.model.group.visible = vis && r.phase !== "dead";
    r.model.group.position.copy(dispPos);
    r.model.group.quaternion.copy(dispQuat);
    r.model.gear.visible = r.spec.fixedGear || r.gearPos > 0.05;
    if (r.model.prop) r.model.prop.rotation.z += dt * (4 + r.eng * 55);
    if (r.model.rotor) r.model.rotor.rotation.y += dt * (4 + r.eng * 26);
    if (r.model.tailRotor) r.model.tailRotor.rotation.x += dt * (8 + r.eng * 50);
    for (const st of r.model.strobes) st.visible = r.phase !== "stopped" && now % 1200 < 70;
    for (const b of r.model.beacons) b.visible = r.phase !== "stopped" && now % 1000 < 120;
    r.label.visible = vis && labelsOn && dist < LABEL_DIST;
    if (r.phase !== "dead" && r.phase !== "stopped") {
      e.dmg.center.copy(r.pos);
      e.dmg.vel = e.dmg.vel ?? new THREE.Vector3();
      e.dmg.vel.copy(r.vel);
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(r.quat);
      e.dmg.rotY = -Math.atan2(fwd.x, -fwd.z);
      e.dmg.alive = vis;
    }
  }

  /**
   * A cópia rompida voando: MESMO flightModel do jogador + piloto
   * automático NPC (Frente 6), ambiente igual (vento por altitude,
   * densidade, grip, esteira amostrada), dano localizado interpolando
   * a aerodinâmica (Frente 7). Estabiliza, desvia p/ a alternativa,
   * espera descendo se estiver alto demais p/ a distância, intercepta
   * a final, pousa, sai da pista e para no pátio — ou a física acaba
   * antes (motor/tanque/fogo conforme o dano). LOD igual ao NPC.
   */
  private updateRupture(e: Entry, dt: number, now: number, env: LiveEnv, labelsOn: boolean) {
    const r = e.rupture;
    if (!r || r.phase === "dead") return;
    if (r.phase === "stopped") {
      this.ruptureVisual(e, dt, now, labelsOn, r.pos, r.quat);
      if (e.ghostLost && now - r.stoppedAt > 90000) this.release(e);
      return;
    }
    this.stepRuptureDamage(e, dt);
    if ((r.phase as RupturePhase) === "dead") return;

    const spec = r.spec;
    const gy = groundHeight(r.pos.x, r.pos.z);
    const agl = r.pos.y - gy;
    const gs = Math.hypot(r.vel.x, r.vel.z);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(r.quat);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(r.quat);
    const heading = Math.atan2(fwd.x, -fwd.z);
    const dir = { x: r.destDirX, z: r.destDirZ };
    const thr = {
      x: r.destRwy.cx - dir.x * (r.destRwy.len / 2),
      z: r.destRwy.cz - dir.z * (r.destRwy.len / 2),
    };
    const touch = { x: thr.x + dir.x * 300, z: thr.z + dir.z * 300 };
    const fixDist = clamp(spec.span * 200, 6000, 13000);
    const fix = { x: thr.x - dir.x * fixDist, z: thr.z - dir.z * fixDist };
    const relThr = { x: r.pos.x - thr.x, z: r.pos.z - thr.z };
    const along = relThr.x * dir.x + relThr.z * dir.z;
    const lateral = relThr.x * -dir.z + relThr.z * dir.x;
    const distThr = Math.hypot(relThr.x, relThr.z);
    const distFix = Math.hypot(r.pos.x - fix.x, r.pos.z - fix.z);
    const turnR = Math.max(500, (gs * gs) / (9.81 * Math.tan(0.44)));
    const maxDescent = r.partDmg.health.engine < 0.22 ? 6
      : r.severity === "critica" ? 16 : r.severity === "emergencia" ? 12 : 8;
    const profileY = divertTargetAltY({
      levelY: r.destCtx.level, distToThrM: distThr, currentY: r.pos.y, severity: r.severity,
    });
    const setPhase = (ph: RupturePhase) => { r.phase = ph; r.phaseT = now; };

    // ---- transições do plano de emergência
    if (r.phase === "stabilize") {
      if (now - r.phaseT > (r.severity === "critica" ? 2500 : 5500)) {
        setPhase("divert");
        if (!r.announced.has("stabilized")) {
          r.announced.add("stabilized");
          this.hooks?.onRadio(this.callsignOf(e),
            r.severity === "leve"
              ? `${this.callsignOf(e)}: aeronave estabilizada, seguindo p/ ${r.destCtx.icao} pista ${r.destIdent}.`
              : `${this.callsignOf(e)}: tentando manter controle, rumo a ${r.destCtx.icao} pista ${r.destIdent}.`,
            "pilot");
        }
      }
    } else if (r.phase === "divert") {
      const excess = r.pos.y - profileY;
      const descentNeedDist = (excess / maxDescent) * Math.max(gs, 60);
      if (excess > 650 && distFix < descentNeedDist * 0.75 && r.partDmg.health.engine >= 0.22) {
        // alto demais p/ a distância: espera descendo em órbita ao
        // lado do fixo final, em vez de mergulhar na pista
        const px = -dir.z, pz = dir.x;
        const side = lateral >= 0 ? 1 : -1;
        r.holdCenter = new THREE.Vector3(
          fix.x + px * side * turnR * 1.15, profileY, fix.z + pz * side * turnR * 1.15);
        setPhase("hold");
        this.hooks?.onRadio(`TORRE ${r.destCtx.icao}`,
          `${this.callsignOf(e)}, mantenha espera descendo ao lado do fixo final até interceptar a rampa. Pista continua liberada.`, "atc");
      } else if (distFix < turnR * 1.3 || (along > -fixDist && Math.abs(lateral) < turnR)) {
        setPhase(Math.abs(lateral) < 380 && along < 0 ? "final" : "base");
      }
    } else if (r.phase === "hold") {
      if (r.pos.y <= profileY + 320 || now - r.phaseT > 300000) {
        r.holdCenter = null;
        setPhase(Math.abs(lateral) < 500 && along < 0 ? "final" : "base");
        this.hooks?.onRadio(this.callsignOf(e),
          `${this.callsignOf(e)} saindo da espera, interceptando a final da pista ${r.destIdent}.`, "pilot");
      }
    } else if (r.phase === "base") {
      if ((Math.abs(lateral) < 320 && along < -500) || along > -500) setPhase("final");
    } else if (r.phase === "final") {
      if (r.contact && gs > 8) setPhase("rollout");
      else if (agl < spec.gearHeight + 14 && along > -1100) setPhase("flare");
      else if (along > r.destRwy.len * 0.55 && agl > 70 && r.partDmg.health.engine >= 0.35 && r.fuelFrac > 0.02) {
        setPhase("divert");
        this.hooks?.onRadio(this.callsignOf(e),
          `${this.callsignOf(e)} arremetendo, aproximação não estabilizada. Nova tentativa p/ a pista ${r.destIdent}.`, "pilot");
      }
    } else if (r.phase === "flare") {
      if (r.contact) setPhase("rollout");
    } else if (r.phase === "rollout") {
      const offField = Math.abs(lateral) > r.destRwy.wid / 2 + 60
        || along < -200 || along > r.destRwy.len + 200;
      if (gs < 1.6 && r.contact) {
        setPhase("stopped");
        r.stoppedAt = now;
        e.dmg.alive = false;
        this.hooks?.onRadio(this.callsignOf(e),
          offField
            ? `${this.callsignOf(e)} no solo, pouso forçado fora de pista. Solicito resgate.`
            : `${this.callsignOf(e)} no solo na pista ${r.destIdent}. Obrigado pela prioridade.`,
          "pilot");
        this.onEvent(`🛬 A cópia avariada de ${this.callsignOf(e)} pousou em ${r.destCtx.icao} (${damageSummary(r.partDmg)}). O voo real segue no fantasma.`);
      } else if (gs < 16 && !offField && distThr < r.destRwy.len + 400) {
        setPhase("exit");
      }
    } else if (r.phase === "exit") {
      const distApron = Math.hypot(r.pos.x - r.destCtx.apronX, r.pos.z - r.destCtx.apronZ);
      if ((gs < 1.4 && r.contact) || distApron < 30) {
        setPhase("stopped");
        r.stoppedAt = now;
        e.dmg.alive = false;
        this.hooks?.onRadio(this.callsignOf(e),
          `${this.callsignOf(e)} no pátio de ${r.destCtx.icao}, motores cortando. Equipes podem aproximar.`, "pilot");
        this.onEvent(`🛬 A cópia avariada de ${this.callsignOf(e)} está no pátio de ${r.destCtx.icao} (${damageSummary(r.partDmg)}). O voo real segue no fantasma.`);
      }
    }
    if ((r.phase as RupturePhase) === "stopped") { this.ruptureVisual(e, dt, now, labelsOn, r.pos, r.quat); return; }

    // ---- LOD igual ao NPC: só a cadência muda, desenho interpola
    const lod = npcLod(r.pos.distanceTo(env.observer), r.contact);
    r.lodAcc += dt;
    if (lod.periodS > 0 && r.lodAcc < lod.periodS) {
      const a = Math.min(1, r.lodAcc / lod.periodS);
      this.ruptureVisual(e, dt, now, labelsOn,
        r.prevPos.clone().lerp(r.pos, a), r.prevQuat.clone().slerp(r.quat, a));
      return;
    }
    const stepDt = lod.periodS === 0 ? dt : Math.min(r.lodAcc, 0.25);
    r.lodAcc = 0;
    r.prevPos.copy(r.pos);
    r.prevQuat.copy(r.quat);

    // ---- alvo do piloto automático conforme a fase
    let pilotPhase: NpcPhase;
    let wp: { x: number; y: number; z: number };
    let wpSpeed: number;
    const apron = { x: r.destCtx.apronX, y: r.destCtx.level, z: r.destCtx.apronZ };
    switch (r.phase) {
      case "stabilize":
        pilotPhase = "crosswind";
        wp = { x: r.pos.x + Math.sin(heading) * 9000, y: r.pos.y, z: r.pos.z - Math.cos(heading) * 9000 };
        wpSpeed = divertSpeedMs(spec, r.severity);
        break;
      case "hold": {
        pilotPhase = "downwind";
        const c = r.holdCenter ?? new THREE.Vector3(fix.x, profileY, fix.z);
        const ang = Math.atan2(r.pos.z - c.z, r.pos.x - c.x) + 0.85;
        wp = { x: c.x + Math.cos(ang) * turnR * 1.15, y: profileY, z: c.z + Math.sin(ang) * turnR * 1.15 };
        wpSpeed = divertSpeedMs(spec, r.severity) * 0.92;
        break;
      }
      case "base":
        pilotPhase = "base";
        wp = { x: fix.x, y: profileY, z: fix.z };
        wpSpeed = spec.stallSpeed * 1.55;
        break;
      case "final":
        pilotPhase = "final";
        wp = { x: touch.x, y: r.destCtx.level, z: touch.z };
        wpSpeed = spec.stallSpeed * 1.32;
        break;
      case "flare":
        pilotPhase = "flare";
        wp = { x: touch.x, y: r.destCtx.level, z: touch.z };
        wpSpeed = spec.stallSpeed * 1.24;
        break;
      case "rollout":
        pilotPhase = "rollout";
        wp = { x: thr.x + dir.x * Math.min(r.destRwy.len * 0.72, 1700), y: r.destCtx.level, z: thr.z + dir.z * Math.min(r.destRwy.len * 0.72, 1700) };
        wpSpeed = 12;
        break;
      case "exit":
        pilotPhase = "exit";
        wp = apron;
        wpSpeed = 9;
        break;
      default: // divert
        pilotPhase = distThr > 16000 ? "crosswind" : "downwind";
        wp = { x: fix.x, y: profileY, z: fix.z };
        wpSpeed = divertSpeedMs(spec, r.severity);
        break;
    }
    const aheadPos = r.pos.clone().addScaledVector(fwd, 800);
    const cmd = npcPilotCommand(
      {
        pos: { x: r.pos.x, y: r.pos.y, z: r.pos.z },
        vel: { x: r.vel.x, y: r.vel.y, z: r.vel.z },
        heading,
        bank: Math.atan2(-right.y, Math.hypot(right.x, right.z)),
        pitchAtt: Math.asin(clamp(fwd.y, -1, 1)),
        omega: { x: r.phys.omega.x, y: r.phys.omega.y, z: r.phys.omega.z },
        agl, contact: r.contact, alpha: r.alpha,
      },
      spec, r.massKg, env.rhoAt(r.pos.y),
      {
        phase: pilotPhase, wp, wpSpeed,
        nextWp: r.phase === "exit" ? apron : { x: touch.x, y: r.destCtx.level, z: touch.z },
        nextPhase: "final",
        prevWp: r.phase === "final" || r.phase === "flare"
          ? { x: fix.x, y: profileY, z: fix.z }
          : { x: r.pos.x - r.vel.x * 8, y: r.pos.y, z: r.pos.z - r.vel.z * 8 },
        runwayThr: { x: thr.x, y: r.destCtx.level, z: thr.z },
        runwayDir: { x: dir.x, y: 0, z: dir.z },
        groundY: gy,
        groundAheadY: groundHeight(aheadPos.x, aheadPos.z),
        speedOffset: 0, altOffset: 0, headingOffset: 0, holdShort: false,
        maxDescentMs: maxDescent,
      },
    );

    // atuadores com taxa limitada, spool e transições iguais ao NPC;
    // trem avariado baixa só até onde a saúde deixa (barriga se preciso)
    const pitchLim = spec.propeller ? 0.35 : 0.8;
    r.cmdFilt.pitch += clamp(cmd.pitch - r.cmdFilt.pitch, -pitchLim * stepDt, pitchLim * stepDt);
    r.cmdFilt.roll += clamp(cmd.roll - r.cmdFilt.roll, -1.2 * stepDt, 1.2 * stepDt);
    r.cmdFilt.throttle += clamp(cmd.throttle - r.cmdFilt.throttle, -0.6 * stepDt, 1.5 * stepDt);
    r.throttleCmd = r.cmdFilt.throttle;
    const spool = spec.propeller ? 2.4 : spec.id === "b737" ? (r.cmdFilt.throttle > r.eng ? 0.35 : 0.65) : r.cmdFilt.throttle > r.eng ? 0.85 : 1.4;
    r.eng += Math.sign(r.cmdFilt.throttle - r.eng) * Math.min(Math.abs(r.cmdFilt.throttle - r.eng), spool * stepDt);
    const gearMax = this.localizedDamageOn
      ? (r.partDmg.health.gear > 0.25 ? 1 : Math.max(0, r.partDmg.health.gear * 1.6))
      : 1;
    const gearTgt = Math.min(cmd.gearDown ? 1 : 0, gearMax);
    r.gearPos += Math.sign(gearTgt - r.gearPos) * Math.min(Math.abs(gearTgt - r.gearPos), stepDt / 3.2);
    if (spec.fixedGear) r.gearPos = 1;
    r.flapsPos += Math.sign(cmd.flaps - r.flapsPos) * Math.min(Math.abs(cmd.flaps - r.flapsPos), stepDt / 2.4);
    const steerAuth = clamp(1.7 / (1 + gs / 7), 0.16, 1);
    const steerTgt = gs > 0.35 ? cmd.steer * steerAuth : cmd.steer;
    r.steerAngle += clamp(steerTgt - r.steerAngle, -2.4 * stepDt, 2.4 * stepDt);

    const wind = new THREE.Vector3();
    env.windAt(Math.max(0, agl), wind);
    const airspeed = Math.hypot(r.vel.x - wind.x, r.vel.y, r.vel.z - wind.z);
    let thrustN = spec.thrust * (0.02 + (0.98 * Math.min(r.eng, 0.9)) / 0.9);
    if (spec.propeller) thrustN *= Math.max(0.22, 1 - airspeed / (1.35 * spec.maxSpeed));
    if (this.localizedDamageOn) {
      thrustN *= thrustFactor(r.partDmg) * (r.fuelFrac > 0 ? 1 : 0);
    }
    // consumo real (TSFC): tanque furado + voo longo = motor apaga
    if (r.fuelFrac > 0 && r.eng > 0.02) {
      const flow = fuelFlowKgPerSec(spec, {
        thrustN, afterburner: false, throttle: r.eng, rpmFrac: r.eng, arcade: false,
      });
      r.fuelFrac = Math.max(0, r.fuelFrac - (flow * stepDt) / Math.max(1, spec.fuelKg));
      r.massKg = computeMassKg(spec, r.fuelFrac, { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0 }).totalKg;
      if (r.fuelFrac <= 0 && !r.announced.has("flameout")) {
        r.announced.add("flameout");
        this.hooks?.onRadio(this.callsignOf(e),
          `MAYDAY — ${this.callsignOf(e)} sem combustível, motor apagou. Planeando p/ ${r.destCtx.icao}.`, "pilot");
      }
    }
    // danos ambientais (Frente 9): a cópia rompida atravessa o mesmo
    // tempo que o jogador — granizo/gelo/shear cobram nela também;
    // tripulação com anti-gelo ao perceber formação
    {
      const hz = this.envDamageOn && env.hazardAt ? env.hazardAt(r.pos) : { ...NO_HAZARD, tempC: 20 };
      const antiIce = r.envState.ice01 > 0.12 || hz.icing01 > 0.3;
      r.envFx = stepEnvDamage(r.envState, r.partDmg, hz, stepDt, {
        airspeedMs: airspeed, stallSpeedMs: spec.stallSpeed,
        antiIce, onGround: r.contact,
      });
      if (this.envDamageOn && r.envFx.hpDrainFrac > 0) {
        e.dmg.hp -= r.envFx.hpDrainFrac * e.dmg.maxHp;
        if (e.dmg.hp <= 0) { this.destroyRupture(e, r.pos.clone(), r.partDmg.exploded); return; }
      }
      for (const det of r.envFx.detached) this.detachRupturePart(e, det);
      for (const w of r.envFx.warnings) {
        if (w === "hail") this.hooks?.onRadio(this.callsignOf(e), `MAYDAY — ${this.callsignOf(e)} no granizo durante a emergência!`, "pilot");
        else if (w === "shear") this.hooks?.onRadio(this.callsignOf(e), `${this.callsignOf(e)} wind shear na final da alternativa!`, "pilot");
        else if (w === "iceSevere") this.hooks?.onRadio(this.callsignOf(e), `MAYDAY — ${this.callsignOf(e)} com gelo severo, anti-gelo ligado.`, "pilot");
        else if (w === "lightning") this.hooks?.onRadio(this.callsignOf(e), `${this.callsignOf(e)} atingido por raio, rádio instável.`, "pilot");
      }
      if (hz.shear01 > 0.02) {
        wind.x += hz.shearWind.x; wind.y += hz.shearWind.y; wind.z += hz.shearWind.z;
      }
    }
    let inducedVel: { wingL: { x: number; y: number; z: number }; wingR: { x: number; y: number; z: number }; tail: { x: number; y: number; z: number }; fin: { x: number; y: number; z: number } } | undefined;
    if (lod.sampleWake && env.wakeSample && !r.contact) {
      const off = spec.span * 0.3;
      const tailPos = r.pos.clone().addScaledVector(fwd, -spec.length * 0.42);
      const selfId = `adsb-${e.hex}`;
      inducedVel = {
        wingL: env.wakeSample(r.pos.clone().addScaledVector(right, -off), selfId),
        wingR: env.wakeSample(r.pos.clone().addScaledVector(right, off), selfId),
        tail: env.wakeSample(tailPos, selfId),
        fin: env.wakeSample(tailPos.clone().add(new THREE.Vector3(0, spec.span * 0.12, 0)), selfId),
      };
    }
    const aero = this.localizedDamageOn ? aeroFromHealth(r.partDmg) : {
      liftL: 1, liftR: 1, elevEff: 1, rudEff: 1, flapL: 1, flapR: 1, dragAdd: 0,
    };
    const ev = stepFlight(r.phys, spec, r.params, r.massKg, {
      pitch: r.cmdFilt.pitch, roll: r.cmdFilt.roll, yaw: cmd.yaw, thrustN,
      flaps: r.flapsPos, spoiler: cmd.spoiler, gearPos: r.gearPos,
      allAttitudeContact: true,
      brake: false, brakeForce: cmd.brakeForce, steer: r.steerAngle, grip: env.grip,
      offroad: Math.abs(lateral) > r.destRwy.wid / 2 + 20 || along < -100 || along > r.destRwy.len + 100,
      controlEff: (this.localizedDamageOn ? controlFactor(r.partDmg) : 1) * (r.envFx?.controlFactorMul ?? 1),
      arcade: false,
      dmg: aero,
    }, {
      rho: env.rhoAt(r.pos.y),
      wind: { x: wind.x, y: wind.y, z: wind.z },
      groundHeight: (x, z) => groundHeight(x, z),
      inducedVel,
      gearDrag: spec.fixedGear ? 0 : 0.02 * r.gearPos,
      flapDrag: r.flapsPos * 0.018,
      liftFactor: r.envFx?.liftFactor ?? 1,
      icing01: r.envState.ice01,
      damageDrag: aero.dragAdd + (r.envFx?.dragAdd ?? 0),
      substepHz: lod.substepHz,
    }, stepDt);

    r.pos.set(r.phys.pos.x, r.phys.pos.y, r.phys.pos.z);
    r.vel.set(r.phys.vel.x, r.phys.vel.y, r.phys.vel.z);
    r.quat.set(r.phys.quat.x, r.phys.quat.y, r.phys.quat.z, r.phys.quat.w);
    r.alpha = ev.alpha;
    r.gForce = ev.gForce;
    r.liftN = ev.liftN;
    r.contact = ev.contact;

    if (ev.touchdown) {
      const hard = ev.touchdown.vy < -6;
      if (ev.touchdown.vy < -13 || (ev.touchdown.kind === "top" && ev.touchdown.speed > 25)) {
        this.destroyRupture(e, r.pos.clone(),
          ev.touchdown.speed >= explosionThreshold(spec.fuelKg * r.fuelFrac, "nose"));
        return;
      }
      if (hard) {
        e.dmg.hp -= (-ev.touchdown.vy - 6) * e.dmg.maxHp * 0.04;
        this.fx.puff(r.pos, [0.2, 0.18, 0.16], 0.8, 4, 12, 3);
        this.hooks?.onRadio(this.callsignOf(e),
          `${this.callsignOf(e)} no solo, toque firme. Solicito inspeção e resgate no pátio.`, "pilot");
        if (e.dmg.hp <= 0) { this.destroyRupture(e, r.pos.clone(), r.partDmg.exploded); return; }
      }
      if (r.phase === "final" || r.phase === "flare" || r.phase === "base" || r.phase === "divert") {
        r.phase = "rollout"; r.phaseT = now;
      }
    }
    if (ev.scrapeSpeed > 8) {
      r.scrapeT += stepDt;
      e.dmg.hp -= stepDt * e.dmg.maxHp * 0.02;
      if (r.scrapeT > 0.4) { r.scrapeT = 0; this.fx.puff(r.pos, [0.25, 0.2, 0.15], 0.6, 3, 8, 2); }
      if (e.dmg.hp <= 0) { this.destroyRupture(e, r.pos.clone(), r.partDmg.exploded); return; }
    }
    this.ruptureVisual(e, dt, now, labelsOn, r.pos, r.quat);
  }

  update(dt: number, now: number, playerPos: THREE.Vector3, labelsOn: boolean, followHex: string | null = null, env?: LiveEnv) {
    this.playerPos.copy(playerPos);
    if (followHex !== this.followHex) {
      // parou de acompanhar (ou trocou): o voo anterior continua
      // existindo pelo tempo das Opções (padrão 3 min) e só depois
      // pode desaparecer — a não ser que esteja marcado p/ permanecer
      const prev = this.followHex ? this.entries.get(this.followHex) : null;
      if (prev && !this.pinnedHexes.has(prev.hex)) {
        prev.keepUntil = Math.max(prev.keepUntil, now + this.keepAfterFollowMs);
      }
      this.followHex = followHex;
    }
    if (env) this.lastEnv = env;
    if (!this.enabled) return;
    // rádio da ruptura (Mayday → torre → tráfego → atirador), em fila
    for (let i = this.radioQueue.length - 1; i >= 0; i--) {
      if (now >= this.radioQueue[i].at) {
        const r = this.radioQueue.splice(i, 1)[0];
        this.hooks?.onRadio(r.callsign, r.text, r.kind);
      }
    }
    const liveEnv: LiveEnv = env ?? this.lastEnv ?? {
      observer: playerPos,
      windAt: (_agl, out) => out.set(0, 0, 0),
      rhoAt: () => 1.1,
      grip: 1,
      wakeSample: null,
      hazardAt: null,
    };
    for (const e of [...this.entries.values()]) {
      // cópia rompida voa pela física, independente do feed/fantasma
      if (e.rupture) this.updateRupture(e, dt, now, liveEnv, labelsOn);
      if (this.entries.get(e.hex) !== e) continue; // liberada no passo acima
      if (e.ghostLost) continue; // sem sinal real: só a cópia existe
      // ---- voo real (fantasma translúcido quando rompida) ----
      // ---- continuação sintética de pouso ----
      // O feed ADS-B costuma sumir em baixa altitude na aproximação; em vez de
      // a aeronave parar/oscilar na rampa e sumir, ela completa o pouso,
      // desacelera, taxia para o lado do pátio, estaciona e só então some.
      const gy0 = groundHeight(e.pos.x, e.pos.z);
      const agl = e.pos.y - gy0;
      const fixAge = now - e.lastFix;
      if (e.phase === "live") {
        // toque sem flag onGround (alt_baro atrasa): estava voando, chegou
        // ao nível do platô de um aeroporto do catálogo rápido → solo
        const nearTouch = e.wasAirborne && e.vel.length() > 25 && e.vsT < 1
          ? this.nearestCtx(e.pos.x, e.pos.z, 700) : null;
        if (nearTouch && e.pos.y <= nearTouch.ctx.level + e.model.gearH + 4) {
          this.beginGround(e, now, nearTouch.ctx, nearTouch.rwy);
        } else if (fixAge > 12000) {
          // feed sumiu/velho (idade real via seen_pos, não o poll)
          const near = this.nearestCtx(e.pos.x, e.pos.z, 12000);
          const aglCtx = near ? e.pos.y - near.ctx.level : agl;
          const aligned = near
            ? Math.abs(Math.sin(e.trackRad) * near.rwy.ux - Math.cos(e.trackRad) * near.rwy.uz) > 0.65
            : false;
          const choice = !e.data.onGround ? this.landingChoice(e) : null;
          if (choice && aglCtx < 900) {
            e.phase = "synthetic"; e.phaseT = now; e.assumed = true;
            e.gndCtx = choice.ctx; e.gndRwy = choice.rwy;
            e.landDirX = choice.dirX; e.landDirZ = choice.dirZ;
          } else if (!e.data.onGround && near && aglCtx < 900 && e.vel.length() > 30
            && (e.vsT < -0.5 || aglCtx < 350 || aligned)) {
            // aproximação a aeroporto do catálogo (ativo ou vizinho):
            // completa o pouso sintético em vez de seguir reto/sumir
            e.phase = "synthetic"; e.phaseT = now; e.assumed = true;
            e.gndCtx = near.ctx; e.gndRwy = near.rwy;
          } else if (e.data.onGround && e.wasAirborne && e.vel.length() > 5) {
            this.beginGround(e, now);
          } else if (e.data.onGround && fixAge > 20000 && !this.isKept(e, now)) {
            // no solo sem sequência (taxi/decolagem de quem nunca voou aqui)
            // e sem fix fresco: encerra em vez de extrapolar para fora
            this.releaseOrGhostLost(e); continue;
          } else if (fixAge > extrapolateLimitMs(false, this.status !== "live") && !this.isKept(e, now)) {
            // sumiu com feed vivo: 25 s. Feed caído: extrapola até 3 min
            // pela velocidade conhecida — tempo parado, nunca.
            this.releaseOrGhostLost(e); continue;
          }
          // sem sinal por muito tempo a razão vertical conhecida nivela
          // aos poucos (ninguém sobe/desce reto por 3 min); a velocidade
          // horizontal conhecida continua integral no dead-reckoning
          if (!e.data.onGround && fixAge > 25000) e.vsT *= Math.exp(-dt / 20);
        }
        // live no solo com fix velho: velocidade-alvo morre — nada de
        // dead-reckoning reto para fora do aeroporto
        if (e.phase === "live" && e.data.onGround && fixAge > 9000) {
          e.velT.multiplyScalar(Math.max(0, 1 - dt * 0.8));
          if (fixAge > 16000) e.velT.set(0, 0, 0);
        }
      }
      if (e.phase === "synthetic") {
        if (now - e.phaseT > 180000 && !this.isKept(e, now)) { this.releaseOrGhostLost(e); continue; }
        // mira um ponto do eixo da pista (do aeroporto certo) à frente:
        // alinha o rumo E corrige o deslocamento lateral
        const near = e.gndCtx && e.gndRwy
          ? { ctx: e.gndCtx, rwy: e.gndRwy }
          : this.nearestCtx(e.pos.x, e.pos.z, 12000);
        let level = gy0;
        let distTouch = 1e9;
        if (near) {
          e.gndCtx = near.ctx; e.gndRwy = near.rwy; level = near.ctx.level;
          const sign = (e.landDirX || e.landDirZ)
            ? (e.landDirX * near.rwy.ux + e.landDirZ * near.rwy.uz >= 0 ? 1 : -1)
            : (Math.sin(e.trackRad) * near.rwy.ux - Math.cos(e.trackRad) * near.rwy.uz >= 0 ? 1 : -1);
          const dx = near.rwy.ux * sign, dz = near.rwy.uz * sign;
          e.landDirX = dx; e.landDirZ = dz;
          const along = (e.pos.x - near.rwy.cx) * dx + (e.pos.z - near.rwy.cz) * dz;
          const touch = touchdownAlong(near.rwy.len);
          distTouch = touch - along;
          // mira o ponto de toque no eixo (não um ponto qualquer à
          // frente): corrige lateral e garante toque no lugar certo
          const aimX = near.rwy.cx + dx * touch, aimZ = near.rwy.cz + dz * touch;
          e.trackT = Math.atan2(aimX - e.pos.x, -(aimZ - e.pos.z));
          // convergência lateral firme conforme aproxima
          const px = -dz, pz = dx;
          const across = (e.pos.x - near.rwy.cx) * px + (e.pos.z - near.rwy.cz) * pz;
          const k = approachCorrection01(e.pos.y - level, distTouch);
          const rate = 1 - Math.exp(-dt * (0.3 + 1.8 * k));
          e.pos.x -= px * across * rate;
          e.pos.z -= pz * across * rate;
        }
        const spd = clamp(e.vel.length(), 46, 82);
        e.velT.set(Math.sin(e.trackT) * spd, 0, -Math.cos(e.trackT) * spd);
        // rampa de 3° ao ponto de toque + flare achatando no fim
        const aglL = e.pos.y - level;
        const glide = distTouch > 220 ? Math.max(0, distTouch) * 0.0524
          : Math.max(0, distTouch) * 0.028;
        const wantAgl = e.model.gearH + glide;
        e.vsT = aglL < 14 ? -0.55
          : clamp(-spd * 0.0524 + (wantAgl - aglL) * 0.08, -6.5, -0.7);
        e.bank *= Math.max(0, 1 - dt);
        if (aglL <= e.model.gearH + 0.5) this.beginGround(e, now, e.gndCtx ?? undefined, e.gndRwy ?? undefined);
      }
      // ASSUME a aproximação final (desenho do Chris): alinhado, baixo
      // e perto do toque, o simulador pousa/taxia pela lógica própria
      // e para de seguir o ADS-B cru; o feed continua ouvido no ingest
      // só p/ arremetida/decolagem/abandono (devolve sem salto). Se o
      // feed sumir, o assumido completa pouso/táxi e estaciona.
      if (e.phase === "live" && e.wasAirborne && !e.data.onGround && !e.rupture) {
        const choice = this.landingChoice(e);
        if (choice && assumeLandingApproach({
          distToTouchM: choice.distToTouch, acrossM: choice.across,
          aglM: e.pos.y - choice.ctx.level,
          gsMs: e.vel.length(), vsMs: e.vsT,
        })) {
          e.phase = "synthetic"; e.phaseT = now; e.assumed = true;
          e.gndCtx = choice.ctx; e.gndRwy = choice.rwy;
          e.landDirX = choice.dirX; e.landDirZ = choice.dirZ;
        }
      }
      // correção de aproximação com feed vivo: mesmo com coordenada
      // poluída, converge p/ o eixo e p/ a rampa de 3° do ponto de
      // toque conforme desce — sem teleporte, cada vez mais firme
      if (e.phase === "live" && e.wasAirborne && !e.data.onGround) {
        const choice = this.landingChoice(e);
        if (choice) {
          const aglC = e.pos.y - choice.ctx.level;
          if (aglC < 700 && (e.vsT < 1 || aglC < 260)) {
            const k = approachCorrection01(aglC, choice.distToTouch);
            const rate = 1 - Math.exp(-dt * (0.18 + 1.5 * k));
            // lateral -> eixo
            const px = -choice.dirZ, pz = choice.dirX;
            e.pos.x -= px * choice.across * rate;
            e.pos.z -= pz * choice.across * rate;
            e.target.x -= px * choice.across * rate;
            e.target.z -= pz * choice.across * rate;
            // vertical -> rampa ao ponto de toque (flare achata no fim)
            const glide = choice.distToTouch > 220
              ? choice.glideY
              : Math.max(0, choice.distToTouch) * 0.028;
            const wantY = choice.ctx.level + e.model.gearH + glide;
            e.pos.y += (wantY - e.pos.y) * rate * 0.8;
            e.landDirX = choice.dirX; e.landDirZ = choice.dirZ;
            e.gndCtx = choice.ctx; e.gndRwy = choice.rwy;
            e.trackT = Math.atan2(choice.dirX, -choice.dirZ);
          }
        }
      }
      const synthGround = e.phase === "rollout" || e.phase === "taxi" || e.phase === "parked";
      if (synthGround) {
        // Solo sintético integra velocidade/rumo DIRETAMENTE. Antes o rollout
        // recalculava velT a partir da velocidade atual a cada quadro e o
        // lerp de suavização (kv≈0,8·dt) só andava essa fração do passo de
        // frenagem: a desaceleração efetiva era ~2·dt m/s² (≈0,03 a 60 fps),
        // a aeronave nunca chegava ao limiar do taxi e seguia reta na
        // velocidade de pouso, com y seguindo o relevo — montanha e oceano.
        e.vsT = 0; e.vsMs = 0; e.bank = 0;
        // confinamento: o taxi sintético vive na superfície do aeroporto
        // (pista → saída → pátio). Se por algum caminho sair dessa área no
        // solo, encerra/remove — nunca atravessa terreno, montanha ou oceano
        // como se não houvesse colisão
        const Lc = e.gndCtx;
        if (Lc && e.gndRwy) {
          const dCenter = Math.hypot(e.pos.x - e.gndRwy.cx, e.pos.z - e.gndRwy.cz);
          const dApron = Math.hypot(e.pos.x - Lc.apronX, e.pos.z - Lc.apronZ);
          const alongC = (e.pos.x - e.gndRwy.cx) * e.gndDirX + (e.pos.z - e.gndRwy.cz) * e.gndDirZ;
          if ((dCenter > e.gndRwy.len / 2 + 1500 && dApron > 1500)
            || (e.phase === "rollout" && alongC > e.gndRwy.len / 2 + 250)) {
            this.releaseOrGhostLost(e); continue;
          }
        } else if (e.taxiPts.length && e.pos.distanceTo(e.taxiPts[e.taxiPts.length - 1]) > 1200) {
          this.releaseOrGhostLost(e); continue;
        }
        if (e.phase === "rollout") {
          const exit = e.taxiPts[0];
          const distExit = (exit.x - e.pos.x) * e.gndDirX + (exit.z - e.pos.z) * e.gndDirZ;
          // perfil de frenagem: velocidade permitida para chegar à saída a
          // ~8 m/s freando a 3 m/s², sem atravessar o fim da pista rápido
          let allowed = Math.sqrt(64 + 6 * Math.max(distExit - 40, 0));
          if (e.gndRwy) {
            const along = (e.pos.x - e.gndRwy.cx) * e.gndDirX + (e.pos.z - e.gndRwy.cz) * e.gndDirZ;
            allowed = Math.min(allowed, Math.sqrt(64 + 7 * Math.max(e.gndRwy.len / 2 - along - 100, 0)));
          }
          const desired = Math.min(allowed, 45);
          if (e.gndSpd > desired) {
            // acima do perfil freia forte (até 6,5 m/s²); dentro dele, 2,8
            const brake = e.gndSpd > allowed ? clamp(3 + (e.gndSpd - allowed) * 0.5, 3, 6.5) : 2.8;
            e.gndSpd = Math.max(desired, e.gndSpd - brake * dt);
          } else {
            e.gndSpd = Math.min(desired, e.gndSpd + 1.2 * dt);
          }
          // mantém o eixo da pista, corrigindo o deslocamento lateral
          let hx = e.gndDirX, hz = e.gndDirZ;
          if (e.gndRwy) {
            // deslocamento lateral em relação ao eixo (perp. ao sentido)
            const px = -e.gndDirZ, pz = e.gndDirX;
            const across = (e.pos.x - e.gndRwy.cx) * px + (e.pos.z - e.gndRwy.cz) * pz;
            const corr = clamp(across / 250, -0.35, 0.35);
            hx -= px * corr; hz -= pz * corr;
          }
          this.turnToward(e, Math.atan2(hx, -hz), clamp(14 / Math.max(e.gndSpd, 10), 0.07, 0.45), dt);
          if ((distExit < 55 || distExit < 0) && e.gndSpd < 14) {
            e.phase = "taxi"; e.phaseT = now; e.taxiIdx = 1;
          } else if (now - e.phaseT > 120000) {
            e.phase = "parked"; e.phaseT = now; // trava de segurança
          }
        } else if (e.phase === "taxi") {
          const target = e.taxiPts[Math.min(e.taxiIdx, e.taxiPts.length - 1)];
          const tdx = target.x - e.pos.x, tdz = target.z - e.pos.z;
          const dist = Math.hypot(tdx, tdz);
          const last = e.taxiIdx >= e.taxiPts.length - 1;
          if (!last && dist < 20) {
            e.taxiIdx++;
          } else if (last && dist < 14) {
            e.phase = "parked"; e.phaseT = now;
          } else {
            const angErr = this.turnToward(e, Math.atan2(tdx, -tdz), 0.35, dt);
            let desired = Math.abs(angErr) > 0.6 ? 4 : 11;
            if (last) desired = Math.min(desired, Math.max(2.5, dist * 0.15));
            e.gndSpd += clamp(desired - e.gndSpd, -2.5 * dt, 2.5 * dt);
            e.taxiDist += e.gndSpd * dt;
          }
          if (now - e.phaseT > 300000) { e.phase = "parked"; e.phaseT = now; }
        } else {
          // estacionado: para de vez e some após ~35 s (pousou, acabou ali)
          e.gndSpd = Math.max(0, e.gndSpd - 3 * dt);
          if (now - e.phaseT > 35000 && !this.isKept(e, now)) { this.releaseOrGhostLost(e); continue; }
        }
        e.vel.set(Math.sin(e.trackRad) * e.gndSpd, 0, -Math.cos(e.trackRad) * e.gndSpd);
        e.velT.copy(e.vel);
        e.trackT = e.trackRad;
      }
      const ground = e.data.onGround || synthGround;
      if (!synthGround) {
        // velocidade, razão vertical e rumo transitam suave (sem tranco a cada fix)
        // no solo do feed (táxi/decolagem de quem não pousou aqui) a
        // transição é mais lenta e o giro tem teto físico: rumo ruidoso
        // em baixa velocidade não vira giro maluco nem vai-e-volta
        const kv = 1 - Math.exp(-(ground ? 0.45 : 0.8) * dt);
        e.vel.lerp(e.velT, kv);
        e.vsMs += (e.vsT - e.vsMs) * kv;
        // corrida de decolagem alinhada: rumo preso ao eixo da pista
        // (mesmo desenho do pouso assumido, na parte que cabe: o feed
        // continua mandando em velocidade/subida, sem zig-zag)
        if (ground && e.vel.length() > 22) {
          const near = this.nearestCtx(e.pos.x, e.pos.z, 120);
          if (near && Math.abs(near.across) < near.rwy.wid) {
            const dirSign = Math.sin(e.trackRad) * near.rwy.ux - Math.cos(e.trackRad) * near.rwy.uz >= 0 ? 1 : -1;
            e.trackT = Math.atan2(near.rwy.ux * dirSign, -near.rwy.uz * dirSign);
          }
        }
        let dTr = e.trackT - e.trackRad;
        while (dTr > Math.PI) dTr -= 2 * Math.PI;
        while (dTr < -Math.PI) dTr += 2 * Math.PI;
        if (ground) {
          const cap = groundTurnRateCap(e.vel.length()) * dt;
          e.trackRad += clamp(dTr, -cap, cap);
        } else {
          e.trackRad += dTr * (1 - Math.exp(-0.8 * dt));
        }
      }
      // dead-reckoning entre transmissões
      e.target.addScaledVector(e.vel, dt);
      if (!ground) e.target.y += e.vsMs * dt;
      e.pos.addScaledVector(e.vel, dt);
      if (!ground) e.pos.y += e.vsMs * dt;
      if (e.phase === "live") {
        // correção lenta quando o erro é grande (volta do sinal após
        // extrapolar): converge em ~10–15 s, sem teleporte. No solo a
        // correção é ainda mais contida (táxi não desliza de lado).
        const rate = Math.min(
          correctionRate(e.pos.distanceTo(e.target)),
          ground ? 0.22 : 0.55,
        );
        e.pos.lerp(e.target, 1 - Math.exp(-rate * dt));
      }
      else e.target.copy(e.pos);
      const gy = groundHeight(e.pos.x, e.pos.z);
      if (synthGround) e.pos.y = e.gndY + e.model.gearH; // nível plano do aeroporto
      else if (ground) e.pos.y = gy + e.model.gearH;
      else if (e.phase === "live" && e.pos.y < gy + 8) e.pos.y = gy + 8;
      else if (e.pos.y < gy + e.model.gearH) e.pos.y = gy + e.model.gearH;

      const dist = e.pos.distanceTo(playerPos);
      const vis = dist < RENDER_DIST || e.hex === followHex || this.isKept(e, now);
      e.model.group.visible = vis;
      // rompida: quem é alvo/registro é a cópia, nunca o fantasma
      if (!e.rupture) e.dmg.alive = vis;
      if (!vis) continue;

      // atitude: rumo verdadeiro + inclinação de curva + arfagem pela razão de subida
      const gsMs = Math.max(e.vel.length(), 1);
      const pitchT = ground ? 0 : clamp(Math.atan2(e.vsMs, gsMs), -0.22, 0.3);
      e.pitch += (pitchT - e.pitch) * Math.min(1, 2 * dt);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(e.pitch, -e.trackRad, -e.bank, "YXZ"));
      e.model.group.quaternion.slerp(q, 1 - Math.exp(-3 * dt));
      e.model.group.position.copy(e.pos);
      if (!e.rupture) {
        e.dmg.center.copy(e.pos);
        e.dmg.vel = e.dmg.vel ?? new THREE.Vector3();
        e.dmg.vel.set(e.vel.x, e.vsMs, e.vel.z);
        e.dmg.rotY = -e.trackRad;
      }

      const parked = e.phase === "parked" || (ground && e.phase === "live" && e.data.gsKt < 2);
      e.model.gear.visible = ground || e.pos.y - gy < 300;
      if (e.model.prop) e.model.prop.rotation.z += dt * (parked ? 0 : 45);
      if (e.model.rotor) e.model.rotor.rotation.y += dt * (parked ? 4 : 28);
      if (e.model.tailRotor) e.model.tailRotor.rotation.x += dt * (parked ? 8 : 55);
      for (const s of e.model.strobes) s.visible = !parked && now % 1300 < 70;
      for (const b of e.model.beacons) b.visible = !parked && now % 1000 < 120;
      e.label.visible = labelsOn && dist < LABEL_DIST;
      // modo só-GLB (Opções): procedural é só placeholder invisível até o
      // GLB chegar; desligado, ele aparece enquanto carrega (padrão)
      if (!e.model.imported && trafficGlbOnly()) e.model.group.visible = false;
      if (!e.model.imported && dist < 30000 && !e.rupture) this.maybeUpgradeGlb(e);
      if (e.model.imported) {
        const gearPos = ground || e.pos.y - gy < 300 ? 1 : 0;
        e.model.imported.update(dt, {
          rollIn: clamp(-e.bank * 2, -1, 1), pitchIn: clamp(-e.pitch * 2, -1, 1), yawIn: 0,
          flaps: ground ? 0.4 : e.pos.y - gy < 600 ? 0.7 : 0,
          spoilerPos: e.phase === "rollout" && e.gndSpd > 15 ? 1 : 0,
          gearPos, gearDown: gearPos > 0.5,
          eng: parked ? 0 : ground ? 0.35 : 0.65,
        });
        e.model.imported.updateLod(playerPos);
      }

      // esteira de condensação em altitude de cruzeiro (rompida: quem
      // emite é a cópia, via contatos do motor — fantasma não duplica)
      if (!e.rupture && !ground && e.pos.y > 8200 && dist < 26000) {
        e.trailT -= dt;
        if (e.trailT <= 0) {
          e.trailT = 0.16;
          const back = e.vel.clone().normalize().multiplyScalar(-e.model.span * 0.4);
          this.fx.puff(e.pos.clone().add(back), [2.3, 2.3, 2.4], 0.22, 2.5, 14, 7);
        }
      }
    }
  }

  /** contatos para o radar ATC e mapa real */
  /** Rótulos p/ escala de tela constante no motor de voo. */
  /** grupos visíveis p/ extinção atmosférica no motor (etapa 4) */
  aircraftGroups(): { group: THREE.Group; pos: THREE.Vector3; label: THREE.Sprite }[] {
    const out: { group: THREE.Group; pos: THREE.Vector3; label: THREE.Sprite }[] = [];
    for (const e of this.entries.values()) {
      if (e.model.group.visible) out.push({ group: e.model.group, pos: e.pos, label: e.label });
      // cópia rompida também sofre extinção/curvatura como aeronave
      if (e.rupture && e.rupture.model.group.visible) {
        out.push({ group: e.rupture.model.group, pos: e.rupture.pos, label: e.rupture.label });
      }
    }
    return out;
  }

  labelSprites(): { label: THREE.Sprite; pos: THREE.Vector3 }[] {
    const out: { label: THREE.Sprite; pos: THREE.Vector3 }[] = [];
    for (const e of this.entries.values()) {
      if (e.model.group.visible) out.push({ label: e.label, pos: e.pos });
      if (e.rupture && e.rupture.model.group.visible) out.push({ label: e.rupture.label, pos: e.rupture.pos });
    }
    return out;
  }

  private contactsCache: { at: number; value: ReturnType<LiveTraffic["contacts"]> } | null = null;

  contacts(): { hex: string; cs: string; type: string; lat: number; lon: number; pos: THREE.Vector3; vel: THREE.Vector3; altFt: number; gsKt: number; trackDeg: number; onGround: boolean; specId: string; specScale: number; span: number; quat: THREE.Quaternion; ruptured: boolean; ghostPos: THREE.Vector3 | null }[] {
    if (!this.enabled) return [];
    // cache de quadro (6 ms): esteira/contrail, boom e som externo
    // pedem contacts() no MESMO quadro — reconstruir 3× era alocação
    // pura. pos/vel são referências vivas; lat/lon de até 6 ms atrás
    // são invisíveis. Quadro seguinte (≥8 ms) recalcula.
    const nowMs = performance.now();
    if (this.contactsCache && nowMs - this.contactsCache.at < 6) return this.contactsCache.value;
    const value = [...this.entries.values()]
      .filter((e) => e.model.group.visible || (e.rupture && e.rupture.model.group.visible))
      .map((e) => {
        // rompida: o contato físico (esteira/contrail/som/boom/mapa) é
        // a CÓPIA avariada; o fantasma vai à parte p/ quem quiser ver
        const r = e.rupture && e.rupture.phase !== "dead" ? e.rupture : null;
        const pos = r ? r.pos : e.pos;
        const vel = r ? r.vel : e.vel;
        const [la, lo] = this.frame.toLatLon(pos.x, pos.z);
        const fwd = r ? new THREE.Vector3(0, 0, -1).applyQuaternion(r.quat) : null;
        return {
          hex: e.hex,
          cs: e.data.flight || e.data.reg || e.hex.toUpperCase(),
          type: e.data.type || "ADSB",
          lat: la, lon: lo,
          pos,
          vel,
          altFt: (r ? r.contact : e.data.onGround || e.phase !== "live") ? this.elevM * FT : (pos.y + this.elevM) * FT,
          gsKt: Math.hypot(vel.x, vel.z) * 1.94384,
          trackDeg: fwd
            ? ((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360
            : ((e.trackRad * 180) / Math.PI + 360) % 360,
          onGround: r ? r.contact
          : e.data.onGround || e.phase === "rollout" || e.phase === "taxi" || e.phase === "parked",
          specId: e.specId,
          specScale: e.specScale,
          span: r ? r.model.span : e.model.span,
          quat: r ? r.model.group.quaternion : e.model.group.quaternion,
          ruptured: Boolean(r),
          ghostPos: r && !e.ghostLost ? e.pos : null,
        };
      });
    this.contactsCache = { at: nowMs, value };
    return value;
  }

  /**
   * Contatos distantes (LOD longe, até ~583 km): posição extrapolada
   * sob demanda a partir do último fix — custo só quando radar/mapa
   * pede, nenhum modelo/etiqueta. Quem tem modelo vai em contacts().
   */
  farContacts(): { hex: string; cs: string; type: string; lat: number; lon: number; altFt: number; gsKt: number; trackDeg: number; onGround: boolean; ageSec: number }[] {
    if (!this.enabled) return [];
    const now = performance.now();
    // cache curto: mapa (10×/s) e mcpState reusam o MESMO array;
    // extrapolação de 500 ms de atraso é invisível nessa escala
    if (this.farCache && now - this.farCache.at < 500) return this.farCache.value;
    const out: ReturnType<LiveTraffic["farContacts"]> = [];
    for (const f of this.far.values()) {
      const a = f.data;
      const ageSec = Math.max(0, (now - f.fixAt) / 1000);
      const gsMs = a.onGround ? 0 : a.gsKt / 1.94384;
      const tr = (a.trackDeg * Math.PI) / 180;
      const dLat = (Math.cos(tr) * gsMs * ageSec) / 111320;
      const dLon = (Math.sin(tr) * gsMs * ageSec) /
        (111320 * Math.max(0.2, Math.cos((a.lat * Math.PI) / 180)));
      out.push({
        hex: a.hex, cs: a.flight || a.reg || a.hex.toUpperCase(),
        type: a.type || "ADSB", lat: a.lat + dLat,
        lon: ((a.lon + dLon + 540) % 360) - 180,
        altFt: a.altFt, gsKt: a.gsKt, trackDeg: a.trackDeg,
        onGround: a.onGround, ageSec,
      });
    }
    this.farCache = { at: now, value: out };
    return out;
  }

  private toInfo(e: Entry, mode: FollowMode = this.followMode): LiveFlightInfo {
    const r = e.rupture && e.rupture.phase !== "dead" ? e.rupture : null;
    const showSim = Boolean(r) && (mode === "simulated" || e.ghostLost);
    const pos = showSim && r ? r.pos : e.pos;
    const [lat, lon] = this.frame.toLatLon(pos.x, pos.z);
    const fwd = showSim && r ? new THREE.Vector3(0, 0, -1).applyQuaternion(r.quat) : null;
    return {
      hex: e.hex,
      cs: e.data.flight || e.data.reg || e.hex.toUpperCase(),
      type: e.data.type || e.data.category || "—",
      reg: e.data.reg,
      desc: e.data.desc,
      squawk: e.data.squawk,
      // valores extrapolados ao vivo: painel/mapa não congelam sem sinal;
      // rompida acompanhada no simulado mostra a cópia, no fantasma o real
      altFt: (showSim && r ? r.contact : e.data.onGround) ? this.elevM * FT : (pos.y + this.elevM) * FT,
      gsKt: Math.round((showSim && r ? Math.hypot(r.vel.x, r.vel.z) : e.vel.length()) * 1.94384),
      vsFpm: Math.round((showSim && r ? r.vel.y : e.data.onGround ? 0 : e.vsMs) * 196.85),
      distKm: pos.distanceTo(this.playerPos) / 1000,
      onGround: showSim && r ? r.contact : e.data.onGround,
      emergency: emergencyOf(e.data) || Boolean(r && r.severity !== "leve"),
      lat,
      lon,
      trackDeg: fwd
        ? ((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360
        : ((e.trackRad * 180) / Math.PI + 360) % 360,
      identity: e.identity ?? null,
      glbModel: e.glbModel || undefined,
      glbApprox: e.glbModel ? e.glbApprox : undefined,
      ruptured: Boolean(r),
      followMode: mode,
      divergenceKm: r && !e.ghostLost ? divergenceM(r.pos, e.pos) / 1000 : undefined,
      damageSummary: r ? damageSummary(r.partDmg) : undefined,
      destIcao: r ? r.destCtx.icao : undefined,
      destIdent: r ? r.destIdent : undefined,
      severity: r ? r.severity : undefined,
      ghostLost: e.ghostLost,
      pinned: this.pinnedHexes.has(e.hex),
    };
  }

  /** contato distante (só-dado) como LiveFlightInfo, posição extrapolada */
  private farToInfo(hex: string, f: FarContact, now: number): LiveFlightInfo {
    const a = f.data;
    const ageSec = Math.max(0, (now - f.fixAt) / 1000);
    const gsMs = a.onGround ? 0 : a.gsKt / 1.94384;
    const tr = (a.trackDeg * Math.PI) / 180;
    const lat = a.lat + (Math.cos(tr) * gsMs * ageSec) / 111320;
    const lon = ((a.lon + (Math.sin(tr) * gsMs * ageSec) /
      (111320 * Math.max(0.2, Math.cos((a.lat * Math.PI) / 180))) + 540) % 360) - 180;
    const [pLat, pLon] = this.frame.toLatLon(this.playerPos.x, this.playerPos.z);
    const dLatKm = (lat - pLat) * 111.32;
    const dLonKm = (lon - pLon) * 111.32 * Math.max(0.2, Math.cos((pLat * Math.PI) / 180));
    return {
      hex,
      cs: a.flight || a.reg || hex.toUpperCase(),
      type: a.type || a.category || "—",
      reg: a.reg, desc: a.desc, squawk: a.squawk,
      altFt: a.altFt, gsKt: Math.round(a.gsKt), vsFpm: Math.round(a.vsFpm),
      distKm: Math.hypot(dLatKm, dLonKm),
      onGround: a.onGround, emergency: emergencyOf(a),
      lat, lon, trackDeg: a.trackDeg,
      pinned: this.pinnedHexes.has(hex),
    };
  }

  /** dados completos de um voo (para o painel Live ATC e telemetria) */
  getFlight(hex: string): LiveFlightInfo | null {
    const e = this.entries.get(hex);
    if (e) return this.toInfo(e);
    const f = this.far.get(hex);
    return f ? this.farToInfo(hex, f, performance.now()) : null;
  }

  /** estado 3D completo para a câmera de acompanhamento do voo ADS-B */
  getFollowView(hex: string): LiveFollowState | null {
    const e = this.entries.get(hex);
    if (!e) return null;
    // checkbox: simulado avariado (padrão) × fantasma real translúcido;
    // fantasma sem sinal cai p/ a cópia (nunca câmera no vazio)
    const r = e.rupture && e.rupture.phase !== "dead" ? e.rupture : null;
    if (r && (this.followMode === "simulated" || e.ghostLost)) {
      return {
        pos: r.pos.clone(),
        quat: r.model.group.quaternion.clone(),
        vel: r.vel.clone(),
        span: r.model.span,
        isJet: e.poolKey !== "c172" && e.poolKey !== "heli",
        info: this.toInfo(e, "simulated"),
      };
    }
    return {
      pos: e.pos.clone(),
      quat: e.model.group.quaternion.clone(),
      vel: e.vel.clone(),
      span: e.model.span,
      isJet: e.poolKey !== "c172" && e.poolKey !== "heli",
      info: this.toInfo(e, r ? "ghost" : this.followMode),
    };
  }

  /**
   * Contatos normalizados p/ a torre do simulador controlar o tráfego ADS-B
   * em aproximação do aeroporto ATIVO (alt, razão vertical, distância e rumo
   * ao aeroporto, solo efetivo incl. sequência sintética de pouso/táxi).
   */
  approachContacts(): AdsbTowerContact[] {
    if (!this.enabled) return [];
    const now = performance.now();
    const rwyHeading = this.layout
      ? ((Math.atan2(this.layout.dir.x, -this.layout.dir.z) * 180) / Math.PI + 360) % 360
      : undefined;
    return [...this.entries.values()]
      .filter((e) => !e.rupture || e.rupture.phase === "dead")
      .map((e) => {
      const synthGround = e.phase === "rollout" || e.phase === "taxi" || e.phase === "parked";
      const onGround = e.data.onGround || synthGround;
      const near = this.nearestCtx(e.pos.x, e.pos.z, 90);
      return {
        hex: e.hex,
        callsign: e.data.flight || e.data.reg || e.hex.toUpperCase(),
        altFt: onGround ? this.elevM * FT : e.data.altFt,
        gsKt: synthGround ? e.gndSpd * 1.94384 : e.data.gsKt,
        vsFpm: onGround ? 0 : e.data.vsFpm,
        trackDeg: e.data.trackDeg,
        onGround,
        distAirportKm: Math.hypot(e.pos.x, e.pos.z) / 1000,
        bearingToAirportDeg: ((Math.atan2(-e.pos.x, e.pos.z) * 180) / Math.PI + 360) % 360,
        onRunway: Boolean(near && near.ctx.icao === this.activeIcao && Math.abs(near.across) <= near.rwy.wid / 2 + 25 && Math.abs(near.along) <= near.rwy.len / 2),
        runwayHeadingDeg: rwyHeading,
        wasAirborne: e.wasAirborne,
        ageSec: Math.max(0, (now - e.lastFix) / 1000),
        synthetic: e.phase !== "live",
      };
    });
  }

  info(): LiveInfo {
    const now = performance.now();
    // throttle: a lista da janela atualiza 2×/s (snapshot é 12×/s);
    // mudança de status/liga-desliga fura o cache na hora
    const key = `${this.enabled}|${this.status}|${this.followHex ?? ""}|${this.pinnedHexes.size}|${this.listRadiusKm}`;
    const cache = this.infoCache;
    if (cache && cache.key === key && now - cache.at < 500) return cache.value;
    // LISTA separada do mapa (Chris, 02/01/2027): resolve SÓ a coleção
    // próxima mantida na ingestão (listIndex) + acompanhado/marcado por
    // busca direta. Os ~1.500 contatos dos 500 km do mapa NÃO são
    // convertidos, ordenados nem filtrados aqui — era esse custo, a
    // cada 500 ms, que deixava o painel lento de manipular/clicar.
    const keep = new Set(this.pinnedHexes);
    if (this.followHex) keep.add(this.followHex);
    pruneListIndex(this.listIndex, now, keep);
    const hexes = new Set(this.listIndex.keys());
    for (const hex of keep) hexes.add(hex);
    const flights: LiveFlightInfo[] = [];
    for (const hex of hexes) {
      const e = this.entries.get(hex);
      const f = e ? this.toInfo(e) : (() => {
        const far = this.far.get(hex);
        return far ? this.farToInfo(hex, far, now) : null;
      })();
      if (!f) continue;
      // membro pode ter voado p/ fora do raio entre polls: a distância
      // viva manda (a ingestão o remove do índice no fix seguinte)
      if (f.distKm > this.listRadiusKm && !keep.has(hex)) continue;
      flights.push(f);
    }
    // acompanhado/marcado/permanente e emergência primeiro, depois perto
    flights.sort((a, b) =>
      Number(keep.has(b.hex)) - Number(keep.has(a.hex))
      || Number(b.emergency) - Number(a.emergency)
      || a.distKm - b.distKm);
    flights.length = Math.min(flights.length, 600);
    const value: LiveInfo = {
      on: this.enabled,
      status: this.status,
      source: this.source,
      ageSec: Math.round((now - (this.lastOk || this.startedAt)) / 1000),
      retryInSec: this.status === "live" ? 0
        : Math.max(0, Math.ceil((this.nextPollAt - now) / 1000)),
      count: this.entries.size,
      total: Math.max(this.total, this.entries.size + this.far.size),
      listRadiusKm: this.listRadiusKm,
      flights,
    };
    this.infoCache = { at: now, key, value };
    return value;
  }

  dispose() {
    this.disposed = true;
    this.fetchWorker.dispose();
    window.clearTimeout(this.timer);
    for (const e of [...this.entries.values()]) this.release(e);
    this.pool.clear();
    this.far.clear();
    this.listIndex.clear();
  }
}