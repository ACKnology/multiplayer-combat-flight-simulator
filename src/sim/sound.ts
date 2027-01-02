import * as THREE from "three";
import type { AircraftSpec } from "./aircraft";
import {
  absorptionCutoffHz, directivity, dopplerFactor, emitterGain, impactTimbre,
  regimePitch, regimeWeights, selectEmitters, type EngineRegime,
} from "./soundField";
import {
  crossoverScale, DEFAULT_AUDIO_LAB, loadAudioLab, profileForAircraft,
  type AudioChannelId, type AudioLabConfig, type SoundProfileInfo,
} from "./audioProfiles";
import { activeAudioVersions, base64ToBytes, listCustomSamples, targetForChannelKey } from "./customAudio";

const clamp = THREE.MathUtils.clamp;

/** Superfícies de rolagem distinguíveis pelo ouvido. */
export type RollSurface = "asphalt" | "grass" | "dirt" | "sand";

export interface AudioParams {
  eng: number; // 0..1 rotação / empuxo efetivo
  ab: boolean; // pós-combustão ativa
  speed: number; // m/s (TAS)
  alpha: number; // ângulo de ataque (rad)
  agl: number; // altura acima do solo (m)
  gearPos: number; // 0..1
  spoilerPos: number; // 0..1
  gForce?: number; // fator de carga (buffet de alto G)
  inCloud: number; // 0..1 densidade de nuvem ao redor
  cockpit: boolean; // câmera dentro da cabine?
  /** posição da fonte sonora (aeronave própria ou seguida) */
  srcPos: THREE.Vector3;
  srcVel: THREE.Vector3;
  srcFwd: THREE.Vector3;
  /** posição e velocidade da câmera (ouvinte) */
  camPos: THREE.Vector3;
  camVel: THREE.Vector3;
  /** quando true (acompanhando voo ADS-B), modula com base no modelo seguido */
  followingExternal?: boolean;
  isJetOverride?: boolean;
  /** velocidade no solo (m/s) com rodas apoiadas; 0 = sem rolagem (voo/parado) */
  rollSpeed?: number;
  /** superfície sob as rodas: cada uma com timbre próprio de rolagem */
  rollSurface?: RollSurface;
  /** 0..1 audibilidade pelo cone de Mach (0 = na frente de supersônico: silêncio) */
  coneGain?: number;
  /** clima ao redor do ouvinte: chuva mm/h, granizo 0..1, vento m/s, turbulência 0..1 */
  rainMmH?: number;
  hail?: number;
  ambientWindMs?: number;
  turbulence?: number;
  /** umidade relativa 0..1 + temperatura: absorção atmosférica do caminho */
  humidity01?: number;
  tempC?: number;
  /** aeronave-fonte destruída: turbina/vento/rolagem acabam de vez */
  engineDead?: boolean;
  /** canopy aberto 0..1 (ambiente + desabafa a cabine) */
  canopyOpen01?: number;
  /** câmera na torre: ambiente de torre (sala, rádio longe, vento) */
  towerView?: boolean;
}

/** Uma aeronave alheia candidata a emissor (NPC/multiplayer/ADS-B). */
export interface EmitterParams {
  id: string;
  label: string;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  fwd: THREE.Vector3;
  eng01: number;
  afterburner?: boolean;
  propeller?: boolean;
  thrustN: number;
  onGround?: boolean;
  reverse01?: number;
  coneGain?: number;
  /** classe de amostra do híbrido: "jet" | "bypass" | "prop" */
  classKey: string;
}

export interface ListenerParams {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  fwd: THREE.Vector3;
  right: THREE.Vector3;
  tempC: number;
  rh01: number;
  /** 1 = ouvido livre (torre/externo) · ~0,55 = dentro do cockpit */
  muffle01: number;
}

/**
 * Manifesto de amostras do som híbrido (Frente 5, item 3).
 * Arquivo esperado em public/audio/engine/manifest.json — ver
 * public/audio/engine/README.md. Sem manifesto/amostras de licença
 * livre verificável, NADA é baixado: o procedural melhorado assume e
 * o status aparece nas Opções. Com amostras no lugar, o corpo da
 * turbina vira loop real por regime (idle/militar/AB + partida/corte)
 * com crossfade/pitch pelo RPM e o procedural fica como camada física.
 */
export interface EngineSampleManifest {
  classes: Record<string, Partial<Record<EngineRegime, string>>>;
  /** loops de ambiente/evento: vento, chuva, rolagem, chirp */
  env?: Partial<Record<"wind" | "rain" | "roll" | "chirp", string>>;
}

/** decodifica amostra .mp3.b64.txt (texto) ou binário direto */
export function sampleBytes(buf: ArrayBuffer, file: string): ArrayBuffer {
  if (!file.endsWith(".b64.txt")) return buf;
  const text = new TextDecoder().decode(buf).replace(/\s+/g, "");
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** Configuração de rolagem por superfície (tabela estática: zero alocação/frame). */
const ROLL_CFG = {
  asphalt: { main: 0.75, mainF: (gs: number) => clamp(650 + gs * 22, 650, 2600), mainQ: 0.9, rough: 0.25, roughF: (_gs: number) => 320, tone: 0.34, grain: 0.5, grainF: 2300 },
  grass: { main: 0.55, mainF: (gs: number) => clamp(420 + gs * 9, 420, 1100), mainQ: 0.6, rough: 0.7, roughF: (_gs: number) => 240, tone: 0.05, grain: 0.12, grainF: 1500 },
  dirt: { main: 0.35, mainF: (gs: number) => clamp(500 + gs * 12, 500, 1500), mainQ: 0.7, rough: 1.25, roughF: (gs: number) => clamp(170 + gs * 5, 170, 520), tone: 0.1, grain: 0.42, grainF: 1700 },
  sand: { main: 0.3, mainF: (gs: number) => clamp(330 + gs * 6, 330, 800), mainQ: 0.55, rough: 1.05, roughF: (gs: number) => clamp(120 + gs * 3, 120, 300), tone: 0.03, grain: 0.06, grainF: 1100 },
} as const;

/**
 * Motor de áudio aeronáutico em Web Audio API:
 * - Síntese em camadas (ruído rosa/marrom filtrados + harmônicos de N1 / pás de hélice)
 * - Diferenciação cabine vs. externo + direcionalidade do escape
 * - Reflexão sonora do solo/terreno (multi-tap delay)
 * - Efeito Doppler contínuo pela velocidade radial fonte↔câmera + absorção atmosférica
 * - Sons mecânicos: trem de pouso (hidráulico + trava), spoiler, impacto + chiado no pouso
 */
interface EmitterVoice {
  id: string | null;
  connected: boolean;
  label: string;
  out: GainNode;
  pan: StereoPannerNode;
  lp: BiquadFilterNode;
  rumbleSrc: AudioBufferSourceNode; rumbleFilter: BiquadFilterNode; rumbleGain: GainNode;
  roarSrc: AudioBufferSourceNode; roarFilter: BiquadFilterNode; roarGain: GainNode;
  osc: OscillatorNode; oscGain: GainNode;
  revSrc: AudioBufferSourceNode; revFilter: BiquadFilterNode; revGain: GainNode;
  sampleKey: string;
  sampleLayers: { regime: EngineRegime; src: AudioBufferSourceNode; gain: GainNode }[];
}

export class FlightAudio {
  ctx: AudioContext;
  master: GainNode;

  // buses
  private planeBus: GainNode;
  private cabinFilter: BiquadFilterNode;
  private reflTap1: DelayNode;
  private reflTap2: DelayNode;
  private reflGain: GainNode;
  private distFilter: BiquadFilterNode;

  // camadas do motor
  private jetRumbleSrc: AudioBufferSourceNode;
  private jetRumbleFilter: BiquadFilterNode;
  private jetRumbleGain: GainNode;

  private jetRoarSrc: AudioBufferSourceNode;
  private jetRoarFilter: BiquadFilterNode;
  private jetRoarGain: GainNode;

  private abSrc: AudioBufferSourceNode;
  private abFilter: BiquadFilterNode;
  private abGain: GainNode;

  private turbineOsc1: OscillatorNode;
  private turbineOsc2: OscillatorNode;
  private turbineGain: GainNode;

  private propOsc: OscillatorNode | null = null;
  private propGain: GainNode | null = null;

  // aerodinâmica e vento
  private windLowSrc: AudioBufferSourceNode;
  private windLowFilter: BiquadFilterNode;
  private windLowGain: GainNode;

  private windAirSrc: AudioBufferSourceNode;
  private windAirFilter: BiquadFilterNode;
  private windAirGain: GainNode;

  private buffetSrc: AudioBufferSourceNode;
  private buffetFilter: BiquadFilterNode;
  private buffetGain: GainNode;

  private avionicsOsc: OscillatorNode;
  private avionicsGain: GainNode;

  // rolagem do pneu no solo (duas camadas com crossfade por pavimento)
  private rollPavedSrc: AudioBufferSourceNode;
  private rollPavedFilter: BiquadFilterNode;
  private rollPavedGain: GainNode;
  private rollRoughSrc: AudioBufferSourceNode;
  private rollRoughFilter: BiquadFilterNode;
  private rollRoughGain: GainNode;
  private rollTone1: OscillatorNode; // ressonância da borracha (rotação da roda)
  private rollTone2: OscillatorNode;
  private rollToneGain: GainNode;
  private rollGrainSrc: AudioBufferSourceNode; // textura granular do asfalto/cascalho
  private rollGrainFilter: BiquadFilterNode;
  private rollGrainGain: GainNode;
  private rollJointDist = 0; // metros desde a última junta do pavimento
  private rollStoneDist = 0; // metros desde o último estalo de pedra (terra)
  private lastUpdateT = 0;

  // clima ao redor do ouvinte (camadas contínuas reutilizadas)
  private rainGain: GainNode;
  private canopyGain: GainNode;
  private towerGain: GainNode;
  private hailGain: GainNode;
  private ambWindGain: GainNode;
  private ambWindFilter: BiquadFilterNode;
  /** vozes one-shot ativas (limite c/ prioridade: boom/trovão > detalhes) */
  private voices = 0;
  private paramCache = new Map<string, number>();

  // ---- Frente 5: pool de emissores + híbrido + anti-pipoco
  private emitters: EmitterVoice[] = [];
  private emitterMax = 6;
  private emitterLastT = 0;
  emitterStats = { active: 0, labels: "" };
  private hybridOn = true;
  private sampleStatus = "procedural (híbrido armado, sem amostras)";
  private sampleBank = new Map<string, Map<EngineRegime, AudioBuffer>>();
  private sampleLoadTried = false;
  private sampleBus: GainNode | null = null;
  private sampleLayers: { regime: EngineRegime; src: AudioBufferSourceNode; gain: GainNode }[] = [];
  /** Laboratório de Áudio: ajustes + perfil da aeronave (vale em voo) */
  private lab: AudioLabConfig;
  private profile: SoundProfileInfo;
  private envLayers = new Map<string, { src: AudioBufferSourceNode; gain: GainNode }>();
  private chirpBuf: AudioBuffer | null = null;
  private impactBuf: AudioBuffer | null = null;
  /** cortes próprios one-shot por canal (gear/canopy/atuadores/…) */
  private eventBufs = new Map<string, AudioBuffer>();
  /** originais CC0 p/ restaurar quando um corte próprio é apagado */
  private pristineBank: Map<string, Map<EngineRegime, AudioBuffer>> | null = null;
  private pristineEnv = new Map<string, AudioBuffer>();
  private pristineChirp: AudioBuffer | null = null;
  private customLoadGen = 0;
  private onLabChanged = () => {
    this.lab = loadAudioLab();
    void this.loadCustomSamples();
  };
  private prevEng01 = 0;
  private lastBoomCtxT = -1e9;
  private lastHullCtxT = -1e9;
  private paramCacheW = new WeakMap<AudioParam, number>();

  private pinkBuf: AudioBuffer;
  private brownBuf: AudioBuffer;
  private whiteBuf: AudioBuffer;
  private isProp: boolean;
  private specClassKey: string;
  private specId: string;
  private disposed = false;
  private engineDead = false;
  private resumePending = false;
  private muted = false;
  private baseVolume = 0.58;

  constructor(spec: AircraftSpec) {
    this.isProp = spec.propeller;
    this.lab = loadAudioLab();
    this.profile = profileForAircraft(this.lab, spec);
    this.specClassKey = this.profile.classKey;
    this.specId = spec.id;
    // laboratório aberto em outra aba/tela vale em voo sem recarregar
    window.addEventListener("sbvs-audio-lab-changed", this.onLabChanged);
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    // Buffer de saída generoso (250 ms): o quadro gráfico/streaming pode
    // engasgar sem a thread de áudio ficar sem amostras p/ entregar —
    // era o corte seco da turbina/ambiente (rádio, esparso, não sofria).
    let ctx: AudioContext;
    try { ctx = new Ctor({ latencyHint: 0.25 }); }
    catch { ctx = new Ctor({ latencyHint: "playback" }); }
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0.46 * this.lab.master;
    this.baseVolume = 0.46 * this.lab.master;
    // compressor suave para evitar distorção em pós-combustão + explosões
    const comp = ctx.createDynamicsCompressor();
    // Só rede de segurança contra clipping, NÃO limitador agressivo: o
    // ratio 9 / threshold -13 bombeava com emissores+boom e cortava a
    // turbina do jogador (rádio, em outro contexto, ficava ok). Suave:
    // quase nunca atua no voo normal, só segura pico de explosão/boom.
    // Headroom de verdade: com turbina+vento+emissores somando, o
    // threshold antigo (-8) vivia atuando e o release bombeava o
    // volume da turbina (corte/interrupção percebida). Agora só segura
    // pico raro perto do clipping.
    comp.threshold.value = -3;
    comp.knee.value = 24;
    comp.ratio.value = 2;
    comp.attack.value = 0.02;
    comp.release.value = 0.25;
    master.connect(comp).connect(ctx.destination);
    this.master = master;

    // buffers orgânicos de ruído rosa e marrom (muito menos sintéticos que ruído branco puro)
    this.whiteBuf = this.makeWhite(3);
    this.pinkBuf = this.makePink(4);
    this.brownBuf = this.makeBrown(4);

    // cadeia acústica da aeronave: fontes -> planeBus -> cabinFilter -> distFilter -> master
    //                                                         \-> reflTap1/2 -> reflGain -> master
    this.planeBus = ctx.createGain();
    this.planeBus.gain.value = 1;

    this.cabinFilter = ctx.createBiquadFilter();
    this.cabinFilter.type = "lowpass";
    this.cabinFilter.frequency.value = 18000;
    this.cabinFilter.Q.value = 0.5;

    this.distFilter = ctx.createBiquadFilter();
    this.distFilter.type = "lowpass";
    this.distFilter.frequency.value = 18000;

    this.planeBus.connect(this.cabinFilter).connect(this.distFilter).connect(master);

    // reflexão sonora do solo / pista / hangares (early reflections)
    this.reflTap1 = ctx.createDelay(0.5);
    this.reflTap1.delayTime.value = 0.032;
    this.reflTap2 = ctx.createDelay(0.5);
    this.reflTap2.delayTime.value = 0.086;
    const reflFilter = ctx.createBiquadFilter();
    reflFilter.type = "lowpass";
    reflFilter.frequency.value = 1100;
    const reflFb = ctx.createGain();
    reflFb.gain.value = 0.25;
    this.reflGain = ctx.createGain();
    this.reflGain.gain.value = 0.12;
    this.distFilter.connect(this.reflTap1);
    this.reflTap1.connect(this.reflTap2);
    this.reflTap1.connect(reflFilter);
    this.reflTap2.connect(reflFilter);
    this.reflTap2.connect(reflFb).connect(this.reflTap1);
    reflFilter.connect(this.reflGain).connect(master);

    // ---- 1. Sub-grave do escape (jet rumble / motor)
    this.jetRumbleSrc = this.loopSrc(this.brownBuf);
    this.jetRumbleFilter = ctx.createBiquadFilter();
    this.jetRumbleFilter.type = "lowpass";
    this.jetRumbleFilter.frequency.value = 180;
    this.jetRumbleFilter.Q.value = 1.2;
    this.jetRumbleGain = ctx.createGain();
    this.jetRumbleGain.gain.value = 0;
    this.jetRumbleSrc.connect(this.jetRumbleFilter).connect(this.jetRumbleGain).connect(this.planeBus);

    // ---- 2. Sopro do jato (jet roar)
    this.jetRoarSrc = this.loopSrc(this.pinkBuf);
    this.jetRoarFilter = ctx.createBiquadFilter();
    this.jetRoarFilter.type = "bandpass";
    this.jetRoarFilter.frequency.value = 450;
    this.jetRoarFilter.Q.value = 0.55;
    this.jetRoarGain = ctx.createGain();
    this.jetRoarGain.gain.value = 0;
    this.jetRoarSrc.connect(this.jetRoarFilter).connect(this.jetRoarGain).connect(this.planeBus);

    // ---- 3. Estalo da pós-combustão (afterburner crackle)
    this.abSrc = this.loopSrc(this.whiteBuf);
    this.abFilter = ctx.createBiquadFilter();
    this.abFilter.type = "bandpass";
    this.abFilter.frequency.value = 950;
    this.abFilter.Q.value = 0.8;
    this.abGain = ctx.createGain();
    this.abGain.gain.value = 0;
    this.abSrc.connect(this.abFilter).connect(this.abGain).connect(this.planeBus);

    // ---- 4. Assovio de turbina / Fan N1
    this.turbineOsc1 = ctx.createOscillator();
    this.turbineOsc1.type = "sine";
    this.turbineOsc1.frequency.value = 320;
    this.turbineOsc2 = ctx.createOscillator();
    this.turbineOsc2.type = "triangle";
    this.turbineOsc2.frequency.value = 640;
    const t2g = ctx.createGain();
    t2g.gain.value = 0.3;
    const tf = ctx.createBiquadFilter();
    tf.type = "bandpass";
    tf.frequency.value = 900;
    tf.Q.value = 0.8;
    this.turbineGain = ctx.createGain();
    this.turbineGain.gain.value = 0;
    this.turbineOsc1.connect(tf);
    this.turbineOsc2.connect(t2g).connect(tf);
    tf.connect(this.turbineGain).connect(this.planeBus);
    this.turbineOsc1.start();
    this.turbineOsc2.start();

    // ---- 5. Pulsação da hélice + motor a pistão (para C-172 e turboélices)
    if (this.isProp) {
      this.propOsc = ctx.createOscillator();
      this.propOsc.type = "sawtooth";
      this.propOsc.frequency.value = 42;
      const pf = ctx.createBiquadFilter();
      pf.type = "lowpass";
      pf.frequency.value = 220;
      pf.Q.value = 2.0;
      this.propGain = ctx.createGain();
      this.propGain.gain.value = 0;
      this.propOsc.connect(pf).connect(this.propGain).connect(this.planeBus);
      this.propOsc.start();
    }

    // ---- 6. Vento e fluxo aerodinâmico na fuselagem (não passa pelo cabinFilter como escape, tem sua própria presença interna!)
    this.windLowSrc = this.loopSrc(this.brownBuf);
    this.windLowFilter = ctx.createBiquadFilter();
    this.windLowFilter.type = "lowpass";
    this.windLowFilter.frequency.value = 240;
    this.windLowGain = ctx.createGain();
    this.windLowGain.gain.value = 0;
    this.windLowSrc.connect(this.windLowFilter).connect(this.windLowGain).connect(master);

    this.windAirSrc = this.loopSrc(this.pinkBuf);
    this.windAirFilter = ctx.createBiquadFilter();
    this.windAirFilter.type = "bandpass";
    this.windAirFilter.frequency.value = 900;
    this.windAirFilter.Q.value = 0.55;
    this.windAirGain = ctx.createGain();
    this.windAirGain.gain.value = 0;
    this.windAirSrc.connect(this.windAirFilter).connect(this.windAirGain).connect(master);

    // ---- 7. Buffet / turbulência (trem, spoiler, estol, nuvens densas)
    this.buffetSrc = this.loopSrc(this.pinkBuf);
    this.buffetFilter = ctx.createBiquadFilter();
    this.buffetFilter.type = "lowpass";
    this.buffetFilter.frequency.value = 280;
    this.buffetGain = ctx.createGain();
    this.buffetGain.gain.value = 0;
    this.buffetSrc.connect(this.buffetFilter).connect(this.buffetGain).connect(master);

    // ---- 8. Aviônica / giroscópio sutil dentro da cabine
    this.avionicsOsc = ctx.createOscillator();
    this.avionicsOsc.type = "sine";
    this.avionicsOsc.frequency.value = 400; // 400 Hz típico de barramento AC aeronáutico!
    this.avionicsGain = ctx.createGain();
    this.avionicsGain.gain.value = 0;
    this.avionicsOsc.connect(this.avionicsGain).connect(master);
    this.avionicsOsc.start();

    // ---- 9. Rolagem do pneu por superfície. Camadas sempre rodando,
    //         crossfade só nos ganhos/filtros:
    //         - ruído principal (rosa/marrom) reconfigurado por superfície
    //         - tom de borracha: harmônicos ligados à rotação da roda
    //           (frequência sobe com a velocidade) — é o que separa pneu
    //           de vento, que era a reclamação (ruído liso demais)
    //         - grão: textura áspera do asfalto / cascalho da terra
    this.rollPavedSrc = this.loopSrc(this.pinkBuf);
    this.rollPavedFilter = ctx.createBiquadFilter();
    this.rollPavedFilter.type = "bandpass";
    this.rollPavedFilter.frequency.value = 800;
    this.rollPavedFilter.Q.value = 0.9;
    this.rollPavedGain = ctx.createGain();
    this.rollPavedGain.gain.value = 0;
    this.rollPavedSrc.connect(this.rollPavedFilter).connect(this.rollPavedGain).connect(master);

    this.rollRoughSrc = this.loopSrc(this.brownBuf);
    this.rollRoughFilter = ctx.createBiquadFilter();
    this.rollRoughFilter.type = "lowpass";
    this.rollRoughFilter.frequency.value = 260;
    this.rollRoughFilter.Q.value = 0.9;
    this.rollRoughGain = ctx.createGain();
    this.rollRoughGain.gain.value = 0;
    this.rollRoughSrc.connect(this.rollRoughFilter).connect(this.rollRoughGain).connect(master);

    this.rollToneGain = ctx.createGain();
    this.rollToneGain.gain.value = 0;
    const toneFilter = ctx.createBiquadFilter();
    toneFilter.type = "lowpass";
    toneFilter.frequency.value = 1600;
    this.rollToneGain.connect(toneFilter).connect(master);
    this.rollTone1 = ctx.createOscillator();
    this.rollTone1.type = "triangle";
    this.rollTone1.frequency.value = 90;
    this.rollTone2 = ctx.createOscillator();
    this.rollTone2.type = "sine";
    this.rollTone2.frequency.value = 182;
    const tone2Gain = ctx.createGain();
    tone2Gain.gain.value = 0.45;
    this.rollTone1.connect(this.rollToneGain);
    this.rollTone2.connect(tone2Gain).connect(this.rollToneGain);
    this.rollTone1.start();
    this.rollTone2.start();

    this.rollGrainSrc = this.loopSrc(this.whiteBuf);
    this.rollGrainFilter = ctx.createBiquadFilter();
    this.rollGrainFilter.type = "highpass";
    this.rollGrainFilter.frequency.value = 2400;
    this.rollGrainGain = ctx.createGain();
    this.rollGrainGain.gain.value = 0;
    this.rollGrainSrc.connect(this.rollGrainFilter).connect(this.rollGrainGain).connect(master);

    // ---- 10. Clima: chuva (chiado), granizo (tique agudo), vento ambiente.
    // Camadas contínuas criadas UMA vez; só ganhos/filtro mudam (20 Hz).
    const mkLayer = (buf: AudioBuffer, type: BiquadFilterType, freq: number, q = 0.6) => {
      const src = this.loopSrc(buf);
      const f = ctx.createBiquadFilter();
      f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(master);
      return { f, g };
    };
    this.rainGain = mkLayer(this.pinkBuf, "bandpass", 1900, 0.45).g;
    // canopy aberto: vento direto na cabine; torre: tom de sala + vento longe
    this.canopyGain = mkLayer(this.pinkBuf, "bandpass", 900, 0.5).g;
    this.towerGain = mkLayer(this.brownBuf, "lowpass", 300, 0.7).g;
    this.hailGain = mkLayer(this.whiteBuf, "highpass", 3400).g;
    const amb = mkLayer(this.brownBuf, "lowpass", 420, 0.8);
    this.ambWindGain = amb.g;
    this.ambWindFilter = amb.f;
  }

  /** setTargetAtTime com cache: valor igual (dentro de epsilon) não agenda
      evento de automação — era o acúmulo que fazia o áudio engasgar. */
  private setP(key: string, param: AudioParam, value: number, t: number, tau: number) {
    const prev = this.paramCache.get(key);
    if (prev !== undefined && Math.abs(prev - value) < Math.max(0.0008, Math.abs(value) * 0.004)) return;
    this.paramCache.set(key, value);
    param.setTargetAtTime(value, t, tau);
  }

  /** Reserva uma voz one-shot; prioridade alta (boom/trovão) fura a fila. */
  /** setTargetAtTime com cache por parâmetro: valor ~igual não agenda
      evento novo. Sem isto eram ~49 automações a 20 Hz (quase mil/s)
      competindo com o quadro do ADS-B — uma das causas do pipoco. */
  private sp(param: AudioParam, value: number, t: number, tau: number) {
    const prev = this.paramCacheW.get(param);
    if (prev !== undefined && Math.abs(prev - value) < Math.max(0.0018, Math.abs(value) * 0.02)) return;
    this.paramCacheW.set(param, value);
    // tau mínimo: rampa curta demais a 14 Hz vira degrau audível (zipper)
    param.setTargetAtTime(value, t, Math.max(tau, 0.055));
  }

  private takeVoice(prio: number, durSec: number): boolean {
    const MAX = 10; // one-shots simultâneos: 22 saturava a thread de áudio
    if (this.voices >= MAX + 6) return false; // teto duro, nem boom fura
    if (this.voices >= MAX && prio < 2) return false;
    this.voices++;
    window.setTimeout(() => { this.voices = Math.max(0, this.voices - 1); }, Math.max(30, durSec * 1000));
    return true;
  }

  private loopSrc(buf: AudioBuffer): AudioBufferSourceNode {
    const s = this.ctx.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.start(0, Math.random() * buf.duration);
    return s;
  }

  private makeWhite(sec: number): AudioBuffer {
    const len = Math.floor(this.ctx.sampleRate * sec);
    const fade = 4096;
    const raw = new Float32Array(len + fade);
    for (let i = 0; i < raw.length; i++) raw[i] = Math.random() * 2 - 1;
    const b = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    b.getChannelData(0).set(this.loopCrossfade(raw, len, fade));
    return b;
  }

  /**
   * Loop sem clique de verdade: gera `fade` amostras ALÉM do fim e as
   * mistura no início. A amostra 0 vira a continuação natural da última
   * (raw[len] segue raw[len-1]) e o crossfade devolve ao sinal original.
   * O fade antigo misturava o rabo no início sem tocar o rabo: na volta
   * do loop havia salto = clique periódico na turbina/vento.
   */
  private loopCrossfade(raw: Float32Array, len: number, fade: number): Float32Array {
    const d = raw.slice(0, len);
    for (let i = 0; i < fade; i++) {
      const k = i / fade;
      d[i] = d[i] * k + raw[len + i] * (1 - k);
    }
    return d;
  }

  /** Ruído rosa (1/f, Voss-McCartney / Paul Kellet) — soa natural como vento e jato */
  private makePink(sec: number): AudioBuffer {
    const len = Math.floor(this.ctx.sampleRate * sec);
    const fade = 8192;
    const raw = new Float32Array(len + fade);
    const d = raw;
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < raw.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    const b = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    b.getChannelData(0).set(this.loopCrossfade(raw, len, fade));
    return b;
  }

  /** Ruído marrom (1/f²) com fade de loop perfeito — soa como sub-grave de turbina */
  private makeBrown(sec: number): AudioBuffer {
    const len = Math.floor(this.ctx.sampleRate * sec);
    const fade = 8192;
    const raw = new Float32Array(len + fade);
    let last = 0;
    for (let i = 0; i < raw.length; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.025 * w) / 1.025;
      raw[i] = clamp(last * 3.2, -1, 1);
    }
    const b = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    b.getChannelData(0).set(this.loopCrossfade(raw, len, fade));
    return b;
  }

  private toCam = new THREE.Vector3();

  /** Mute global: zera o barramento mestre (sem parar a geração de áudio) */
  setMuted(m: boolean) {
    this.muted = m;
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : this.baseVolume, this.ctx.currentTime, 0.03);
  }

  get isMuted() {
    return this.muted;
  }

  private ensureRunning() {
    if (this.ctx.state !== "suspended" || this.resumePending) return;
    this.resumePending = true;
    void this.ctx.resume().catch(() => undefined).finally(() => { this.resumePending = false; });
  }

  /** true enquanto o navegador segura o contexto (autoplay): sem som de
   *  ambiente/aeronave ate um gesto do usuario retomar o contexto. */
  get locked() {
    return this.ctx.state !== "running";
  }

  /** Unlock na primeira interacao qualquer (tecla/clique/toque): retoma o
   *  contexto dentro do gesto. Idempotente e barato se ja estiver rodando. */
  unlock() {
    if (this.disposed) return;
    this.ensureRunning();
  }

  /**
   * Colidiu/explodiu, acabou: turbina (procedural + amostras), vento da
   * fuselagem, buffet, rolagem e aviônica silenciam com rampa curta e
   * ficam travados em zero até o renascimento (setEngineDead(false)).
   * Chuva/vento ambiente do mundo e as outras aeronaves continuam.
   */
  setEngineDead(dead: boolean) {
    if (this.disposed) return;
    this.engineDead = dead;
    const t = this.ctx.currentTime;
    const ramp = (param: AudioParam, v: number, tau: number) => {
      param.cancelScheduledValues(t);
      param.setTargetAtTime(v, t, tau);
      this.paramCacheW.set(param, v);
    };
    if (dead) {
      ramp(this.planeBus.gain, 0, 0.045);
      if (this.sampleBus) ramp(this.sampleBus.gain, 0, 0.045);
      ramp(this.windLowGain.gain, 0, 0.06);
      ramp(this.windAirGain.gain, 0, 0.06);
      ramp(this.buffetGain.gain, 0, 0.06);
      ramp(this.avionicsGain.gain, 0, 0.04);
      ramp(this.rollPavedGain.gain, 0, 0.04);
      ramp(this.rollRoughGain.gain, 0, 0.04);
      ramp(this.rollToneGain.gain, 0, 0.04);
      ramp(this.rollGrainGain.gain, 0, 0.04);
      ramp(this.reflGain.gain, 0, 0.06);
    } else {
      ramp(this.planeBus.gain, this.mix("engine", this.sampleLayers.length > 0, 0.38).procedural, 0.12);
      if (this.sampleBus) ramp(this.sampleBus.gain, 0.9, 0.12);
    }
  }

  /** Atualiza todo o áudio contínuo a cada frame (Doppler, cabine/externo, reflexão, vento) */
  private lastParamT = 0;
  update(p: AudioParams) {
    if (this.disposed) return;
    // Parâmetros a 20 Hz com rampas + cache (setP): 60 Hz × dezenas de
    // setTargetAtTime/frame acumulava eventos de automação e cortava o
    // áudio (mau contato). O dt de rolagem/juntas continua correto.
    // ensureRunning ANTES do throttle: com o contexto suspenso (autoplay)
    // o currentTime congela em 0 e o throttle retornaria para sempre sem
    // nunca tentar retomar — o som de ambiente/aeronave nao entrava.
    this.ensureRunning();
    if (this.ctx.currentTime - this.lastParamT < 1 / 14) return;
    this.lastParamT = this.ctx.currentTime;
    if (p.engineDead !== undefined && p.engineDead !== this.engineDead) {
      this.setEngineDead(p.engineDead);
    }
    const deadK = this.engineDead ? 0 : 1;
    const t = this.ctx.currentTime;
    const dt = 0.06;

    // 1. Distância + Efeito Doppler entre aeronave (fonte) e câmera (ouvinte)
    this.toCam.copy(p.srcPos).sub(p.camPos);
    const dist = Math.max(1, this.toCam.length());
    const u = this.toCam.divideScalar(dist); // unidade câmera -> aeronave
    // velocidade relativa de aproximação: positiva quando a aeronave se aproxima da câmera
    const vr = (p.camVel.x - p.srcVel.x) * u.x + (p.camVel.y - p.srcVel.y) * u.y + (p.camVel.z - p.srcVel.z) * u.z;
    const cSound = 343;
    const doppler = p.cockpit ? 1.0 : clamp(cSound / Math.max(85, cSound - vr), 0.55, 1.65);

    // atenuação por distância + absorção atmosférica das frequências altas
    // cone de Mach: na frente de aeronave supersônica o som ainda não chegou
    const cone = p.cockpit ? 1 : clamp(p.coneGain ?? 1, 0, 1);
    const distAtt = (p.cockpit ? 1.0 : clamp(1 / (1 + Math.max(0, dist - 28) / 150), 0.03, 1)) * cone;
    const airCutoff = p.cockpit ? 18000
      : absorptionCutoffHz(dist, p.tempC ?? 20, p.humidity01 ?? 0.6);
    this.sp(this.distFilter.frequency, airCutoff, t, dt);

    // direcionalidade do escape: atrás do avião (u alinhado com srcFwd) o som do jato fica muito mais forte!
    const rearFactor = p.cockpit ? 0.55 : clamp(0.65 + 0.55 * u.dot(p.srcFwd), 0.45, 1.25);

    // 2. Cabine vs. Externo
    this.sp(this.cabinFilter.frequency, p.cockpit ? 920 + clamp(p.canopyOpen01 ?? 0, 0, 1) * 9000 : 18000, t, 0.08);
    const avMix = this.mix("avionics", this.envLayers.has("avionics"), 1);
    this.sp(this.avionicsGain.gain, (p.cockpit ? 0.012 : 0) * deadK * this.chVol("avionics") * avMix.procedural, t, 0.15);
    this.setEnvLayer("avionics", (p.cockpit ? 0.05 : 0) * deadK * this.chVol("avionics") * avMix.sample,
      this.chPitch("avionics"), t);

    // 3. Reflexão sonora do terreno (perto do chão / pista / torre / passagem baixa)
    const groundRefl = p.cockpit
      ? clamp(1 - p.agl / 90, 0, 1) * 0.07
      : clamp(1 - p.agl / 220, 0.04, 1) * 0.24 * distAtt;
    this.sp(this.reflGain.gain, groundRefl * deadK, t, 0.12);

    // corpo híbrido: com amostras carregadas elas viram o corpo da
    // turbina e o procedural recua p/ camada física (vento/buffet/etc.)
    this.updateSampleBody(p, doppler, distAtt, t);
    this.sp(this.planeBus.gain, this.mix("engine", this.sampleLayers.length > 0, 0.38).procedural * deadK, t, 0.2);

    // 4. Motores
    const propMode = p.isJetOverride !== undefined ? !p.isJetOverride : this.isProp;
    const e = clamp(p.eng, 0, 1);
    // Sem piso de ganho: motor desligado/destruído = silêncio de turbina.
    // Antes rumble/roar/assovio mantinham 0,09/0,03/frontBias mesmo com
    // eng=0 — a turbina nunca acabava depois da colisão.
    const engK = clamp((e - 0.015) / 0.06, 0, 1) * deadK
      * this.lab.volume.engine * this.profile.vol
      * this.lab.profileTuning[this.profile.id].volume;
    const engPitch = this.lab.pitch.engine * this.profile.pitch
      * this.lab.profileTuning[this.profile.id].pitch;

    if (propMode) {
      const rpmHz = (28 + e * 52) * doppler * engPitch;
      if (this.propOsc && this.propGain) {
        this.sp(this.propOsc.frequency, rpmHz, t, 0.05);
        this.sp(this.propGain.gain, (p.cockpit ? 0.16 : 0.22) * (0.35 + 0.65 * e) * distAtt * engK, t, 0.08);
      }
      this.sp(this.jetRumbleGain.gain, (0.08 + 0.14 * e) * distAtt * engK, t, 0.1);
      this.sp(this.jetRumbleFilter.frequency, (120 + 180 * e) * doppler, t, 0.08);
      this.sp(this.jetRumbleSrc.playbackRate, doppler, t, 0.04);
      this.sp(this.jetRoarGain.gain, 0.03 * e * distAtt * engK, t, 0.1);
      this.sp(this.abGain.gain, 0, t, 0.08);
      this.sp(this.turbineGain.gain, 0, t, 0.08);
    } else {
      if (this.propGain) this.sp(this.propGain.gain, 0, t, 0.1);
      const extMul = p.cockpit ? 0.55 : 1.0;
      this.sp(this.jetRumbleSrc.playbackRate, (0.8 + 0.35 * e) * doppler * engPitch, t, 0.04);
      this.sp(this.jetRumbleFilter.frequency, (140 + 280 * e + (p.ab ? 160 : 0)) * doppler * this.profile.bright, t, 0.08);
      this.sp(this.jetRumbleGain.gain, (0.09 + 0.36 * e + (p.ab ? 0.22 : 0)) * rearFactor * distAtt * engK, t, 0.08);

      this.sp(this.jetRoarSrc.playbackRate, (0.75 + 0.45 * e) * doppler * engPitch, t, 0.04);
      this.sp(this.jetRoarFilter.frequency, (240 + 1150 * e) * doppler * this.profile.bright, t, 0.08);
      this.sp(this.jetRoarGain.gain, (0.03 + 0.26 * e) * extMul * rearFactor * distAtt * engK, t, 0.08);

      // pós-combustão: rugido/estalo de plasma
      this.sp(this.abSrc.playbackRate, 0.99 * doppler, t, 0.12); // sem sorteio a 20 Hz: era tremolo na turbina
      this.sp(this.abGain.gain, p.ab ? (p.cockpit ? 0.09 : 0.28) * rearFactor * distAtt * engK : 0, t, 0.06);

      // assovio de turbina (mais audível em marcha lenta/média e de frente/cabine)
      const n1 = (240 + 580 * Math.pow(e, 0.75)) * doppler * engPitch;
      this.sp(this.turbineOsc1.frequency, n1, t, 0.05);
      this.sp(this.turbineOsc2.frequency, n1 * 2.04, t, 0.05);
      const frontBias = p.cockpit ? 0.045 : clamp(0.035 - 0.02 * u.dot(p.srcFwd), 0.008, 0.045);
      this.sp(this.turbineGain.gain, frontBias * (0.25 + 0.75 * e) * distAtt * engK, t, 0.1);
    }

    // 5. Aerodinâmica e vento realista (com ângulo de ataque, spoiler, trem e nuvem)
    const speedFrac = clamp(p.speed / 260, 0, 1.3);
    const windQ = speedFrac * speedFrac;
    const aoaDrag = clamp(Math.abs(p.alpha) / 0.35, 0, 1) * speedFrac;
    const gearWind = p.gearPos * speedFrac * 0.45;
    const spoilerWind = p.spoilerPos * speedFrac * 0.9;
    // turbulência do ar na asa em curva fechada: nasce ~3G, forte perto do limite
    const gBuffet = clamp((Math.abs(p.gForce ?? 1) - 3) / 5.5, 0, 1) * clamp(speedFrac, 0, 1);
    const windAudible = (p.cockpit ? 1.0 : distAtt * 0.65) * deadK; // distAtt já inclui o cone

    this.sp(this.windLowSrc.playbackRate, (0.75 + 0.55 * speedFrac) * doppler * this.lab.pitch.wind, t, 0.06);
    this.sp(this.windLowFilter.frequency, clamp((120 + p.speed * 1.4 + spoilerWind * 200) * doppler, 90, 1200), t, 0.1);
    const windMix = this.mix("wind", this.envLayers.has("wind"), 0.55);
    this.sp(this.windLowGain.gain, clamp((windQ * 0.24 + aoaDrag * 0.14 + spoilerWind * 0.18 + gBuffet * gBuffet * 0.3) * windAudible, 0, 0.55) * this.lab.volume.wind * windMix.procedural, t, 0.1);
    this.setEnvLayer("wind", clamp(windQ * 0.5 + aoaDrag * 0.2, 0, 0.6) * windAudible * this.lab.volume.wind * windMix.sample,
      (0.7 + 0.7 * speedFrac) * this.lab.pitch.wind, t);

    this.sp(this.windAirSrc.playbackRate, (0.8 + 0.6 * speedFrac) * doppler * this.lab.pitch.wind, t, 0.06);
    this.sp(this.windAirFilter.frequency, clamp((480 + p.speed * 4.5 + p.spoilerPos * 420) * doppler, 300, 3800), t, 0.1);
    this.sp(this.windAirGain.gain, clamp((windQ * 0.16 + gearWind * 0.11 + spoilerWind * 0.2 + gBuffet * 0.22) * windAudible, 0, 0.5) * this.lab.volume.wind * this.mix("wind", this.envLayers.has("wind"), 1).procedural, t, 0.1);

    // buffet aerodinâmico: dentro de nuvem densa / spoiler aberto / trem baixado em alta / alto AoA
    const buffetAmt = deadK * clamp((p.inCloud * 0.35 + spoilerWind * 0.5 + aoaDrag * 0.55 + gearWind * 0.3 + gBuffet * 0.85) * (p.cockpit ? 0.26 : 0.14 * distAtt), 0, 0.35);
    this.sp(this.buffetGain.gain, buffetAmt, t, 0.12);
    this.sp(this.buffetFilter.frequency, 160 + p.inCloud * 240 + p.spoilerPos * 180 + gBuffet * 260, t, 0.12);

    // 6. Rolagem do pneu por superfície — timbre de pneu, não de vento:
    //    tom de borracha (harmônicos da rotação) + grão + juntas audíveis.
    //    Antes: ruído rosa liso em volume baixo e junta senoidal fraca
    //    (vol. máx. ~0,14, abafada pela turbina) — ele não ouvia nada.
    const rollDt = this.lastUpdateT > 0 ? clamp(t - this.lastUpdateT, 0, 0.1) : 0;
    this.lastUpdateT = t;
    const gs = Math.max(0, p.rollSpeed ?? 0);
    const surf: RollSurface = p.rollSurface ?? "asphalt";
    const rollFrac = clamp((gs - 0.8) / 45, 0, 1);
    // pneu rolando SÓ dentro do cockpit (torre/externa não ouvem rolagem)
    const rollVol = (p.cockpit ? Math.pow(rollFrac, 1.15) * 0.3 * deadK : 0) * this.lab.volume.roll;
    const rollMix = this.mix("roll", this.envLayers.has("roll") && surf === "asphalt", 1);
    this.setEnvLayer("roll", rollVol * 0.85 * rollMix.sample,
      clamp(0.55 + gs / 55, 0.55, 1.9) * this.lab.pitch.roll, t);
    const jitter = 1; // sem sorteio a 20 Hz nos ganhos: modulava/cortava o som
    // rotação da roda (raio ~0,55 m) -> fundamental do tom de borracha
    const wheelHz = gs / (2 * Math.PI * 0.55);
    const toneHz = clamp(wheelHz * 14, 45, 950) * doppler; // harmônico da banda de rodagem
    this.sp(this.rollTone1.frequency, toneHz, t, 0.05);
    this.sp(this.rollTone2.frequency, toneHz * 2.02, t, 0.05);

    // ganhos/filtros por superfície (crossfade curto, sem clique)
    const cfg = ROLL_CFG[surf];
    const irregular = surf === "asphalt" ? 1 : jitter;
    this.sp(this.rollPavedGain.gain, rollVol * cfg.main * irregular * rollMix.procedural, t, 0.08);
    this.sp(this.rollPavedFilter.frequency, cfg.mainF(gs) * doppler, t, 0.08);
    this.sp(this.rollPavedFilter.Q, cfg.mainQ, t, 0.08);
    this.sp(this.rollPavedSrc.playbackRate, clamp(0.85 + gs / 80, 0.85, 1.8) * doppler, t, 0.08);
    this.sp(this.rollRoughGain.gain, rollVol * cfg.rough * irregular * rollMix.procedural, t, 0.06);
    this.sp(this.rollRoughFilter.frequency, cfg.roughF(gs) * doppler, t, 0.08);
    this.sp(this.rollRoughSrc.playbackRate, clamp(0.65 + gs / 65, 0.65, 1.9) * doppler, t, 0.06);
    this.sp(this.rollToneGain.gain, rollVol * cfg.tone * rollMix.procedural, t, 0.07);
    this.sp(this.rollGrainGain.gain, rollVol * cfg.grain * irregular * rollMix.procedural, t, 0.06);
    this.sp(this.rollGrainFilter.frequency, cfg.grainF * doppler, t, 0.08);
    this.sp(this.rollGrainSrc.playbackRate, clamp(0.9 + gs / 60, 0.9, 2.0) * doppler, t, 0.06);

    // clima ao redor do ouvinte (coerente com o visual/física do hangar):
    // chuva chiando (mais forte no cockpit/solo), granizo tiquetando,
    // vento ambiente subindo com o vento e a turbulência
    const rainK = clamp((p.rainMmH ?? 0) / 18, 0, 1);
    const rainMix = this.mix("rain", this.envLayers.has("rain"), 0.4);
    this.setP("rain", this.rainGain.gain, rainK * (p.cockpit ? 0.16 : 0.11) * this.lab.volume.rain * rainMix.procedural, t, 0.25);
    this.setEnvLayer("rain", rainK * (p.cockpit ? 0.34 : 0.24) * this.lab.volume.rain * rainMix.sample,
      (0.85 + rainK * 0.3) * this.lab.pitch.rain, t);
    const hailMix = this.mix("hail", this.envLayers.has("hail"), 1);
    this.setP("hail", this.hailGain.gain, clamp(p.hail ?? 0, 0, 1) * (p.cockpit ? 0.13 : 0.08) * this.chVol("hail") * hailMix.procedural, t, 0.2);
    this.setEnvLayer("hail", clamp(p.hail ?? 0, 0, 1) * (p.cockpit ? 0.16 : 0.1) * this.chVol("hail") * hailMix.sample,
      this.chPitch("hail"), t);
    // canopy aberto: vento na cabine + cabine desabafada; torre: sala
    const canopy01 = clamp(p.canopyOpen01 ?? 0, 0, 1);
    const canMix = this.mix("canopy", this.envLayers.has("canopy"), 1);
    const canK = canopy01 * clamp(0.25 + p.speed / 90, 0.25, 1.2) * (p.cockpit ? 1 : 0.4) * deadK;
    this.setP("canopy", this.canopyGain.gain, clamp(canK * 0.22, 0, 0.4) * this.chVol("canopy") * canMix.procedural, t, 0.2);
    this.setEnvLayer("canopy", clamp(canK * 0.3, 0, 0.5) * this.chVol("canopy") * canMix.sample,
      (0.8 + p.speed / 160) * this.chPitch("canopy"), t);
    const towMix = this.mix("tower", this.envLayers.has("tower"), 1);
    this.setP("tower", this.towerGain.gain, (p.towerView ? 0.05 : 0) * this.chVol("tower") * towMix.procedural, t, 0.4);
    this.setEnvLayer("tower", (p.towerView ? 0.12 : 0) * this.chVol("tower") * towMix.sample,
      this.chPitch("tower"), t);
    const ambK = clamp((p.ambientWindMs ?? 0) / 26, 0, 1.3) + clamp(p.turbulence ?? 0, 0, 1) * 0.35;
    const ambMix = this.mix("ambient", this.envLayers.has("ambient"), 1);
    this.setP("ambWind", this.ambWindGain.gain, clamp(ambK * ambK * 0.34, 0, 0.5) * (p.cockpit ? 0.55 : 1) * this.lab.volume.ambient * ambMix.procedural, t, 0.3);
    this.setEnvLayer("ambient", clamp(ambK * ambK * 0.4, 0, 0.55) * (p.cockpit ? 0.55 : 1) * this.lab.volume.ambient * ambMix.sample,
      (0.8 + ambK * 0.25) * this.lab.pitch.ambient, t);
    this.setP("ambWindF", this.ambWindFilter.frequency, 320 + ambK * 620, t, 0.3);

    // juntas/frisos do pavimento: a cada 7,5 m, ataque percussivo audível
    if (p.cockpit && surf === "asphalt" && gs > 4 && rollDt > 0) {
      this.rollJointDist += gs * rollDt;
      if (this.rollJointDist >= 7.5) {
        this.rollJointDist = 0;
        this.jointThump(clamp(0.16 + rollVol * 1.5, 0, 0.62) * (p.cockpit ? 1 : distAtt));
      }
    } else if (surf !== "asphalt") this.rollJointDist = 0;
    // terra: estalos de pedra/cascalho ritmados pela distância
    if (p.cockpit && surf === "dirt" && gs > 3 && rollDt > 0) {
      this.rollStoneDist += gs * rollDt;
      if (this.rollStoneDist >= 2.2 + Math.random() * 2.5) {
        this.rollStoneDist = 0;
        this.noiseBurst(0.045, clamp(0.05 + rollVol * 0.55, 0, 0.3), 1500 + Math.random() * 1600, "bandpass");
      }
    } else if (surf !== "dirt") this.rollStoneDist = 0;
  }

  /** Batidinha de junta/friso do pavimento: ataque percussivo + tum grave. */
  private jointThump(vol: number) {
    if (this.disposed || vol <= 0.004) return;
    const t = this.ctx.currentTime;
    // clique curto do pneu batendo no friso
    this.noiseBurst(0.03, vol * 0.55, 950, "bandpass");
    const o = this.ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(145, t);
    o.frequency.exponentialRampToValueAtTime(52, t + 0.09);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.15);
  }

  /** volume do canal no laboratório */
  private chVol(ch: AudioChannelId) { return this.lab.volume[ch]; }
  private chPitch(ch: AudioChannelId) { return this.lab.pitch[ch]; }
  /** crossover do canal p/ one-shot (arquivo próprio x procedural) */
  private chMix(ch: AudioChannelId) {
    const has = ch === "chirp" ? Boolean(this.chirpBuf)
      : ch === "impact" ? Boolean(this.impactBuf)
      : this.eventBufs.has(ch) || this.envLayers.has(ch);
    return this.mix(ch, has, 1);
  }
  /** toca o corte próprio do canal, se houver, na escala do crossover */
  private playCustomEvent(ch: AudioChannelId, vol: number) {
    const buf = ch === "chirp" ? this.chirpBuf : ch === "impact" ? this.impactBuf : this.eventBufs.get(ch);
    const mix = this.chMix(ch);
    if (!buf || mix.sample <= 0 || this.disposed) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = this.chPitch(ch);
    const g = this.ctx.createGain();
    g.gain.value = clamp(vol, 0, 1) * this.chVol(ch) * mix.sample;
    src.connect(g).connect(this.master);
    src.start();
    src.onended = () => { src.disconnect(); g.disconnect(); };
  }

  /** Canopy abrindo/fechando: motorzinho + vedação + trava */
  playCanopy(opening: boolean) {
    if (this.disposed) return;
    this.playCustomEvent("canopy", 0.6);
    const m = this.chMix("canopy").procedural * this.chVol("canopy");
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    o.type = "triangle";
    o.frequency.setValueAtTime((opening ? 180 : 240) * this.chPitch("canopy"), t);
    o.frequency.linearRampToValueAtTime((opening ? 260 : 170) * this.chPitch("canopy"), t + 1.1);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.05 * m, t + 0.12);
    g.gain.setValueAtTime(0.045 * m, t + 1.0);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.25);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 1.3);
    this.noiseBurst(0.5, 0.07 * m, 700 * this.chPitch("canopy"), "bandpass", 0.05);
    this.noiseBurst(0.08, 0.16 * m, 1100 * this.chPitch("canopy"), "bandpass", 1.12);
  }

  /** Atuador de controle (flap/spoiler/freio aerodinâmico/trim): servo */
  playActuator(opening = true) {
    if (this.disposed) return;
    this.playCustomEvent("actuators", 0.5);
    const m = this.chMix("actuators").procedural * this.chVol("actuators");
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime((opening ? 320 : 430) * this.chPitch("actuators"), t);
    o.frequency.linearRampToValueAtTime((opening ? 460 : 300) * this.chPitch("actuators"), t + 0.55);
    const f = this.ctx.createBiquadFilter();
    f.type = "bandpass"; f.frequency.value = 950 * this.chPitch("actuators"); f.Q.value = 4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.035 * m, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
    o.connect(f).connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.7);
    this.noiseBurst(0.4, 0.05 * m, 800 * this.chPitch("actuators"), "bandpass");
  }

  /** Som mecânico: trem de pouso abrindo/fechando (bomba hidráulica + fluxo) */
  playGearMove(opening: boolean) {
    if (this.disposed) return;
    this.playCustomEvent("gear", 0.6);
    const gm = this.chMix("gear").procedural * this.chVol("gear");
    const t = this.ctx.currentTime;
    // motor hidráulico (zumbido crescente/decrescente de ~2.0s)
    const o = this.ctx.createOscillator();
    o.type = "triangle";
    o.frequency.setValueAtTime((opening ? 130 : 175) * this.chPitch("gear"), t);
    o.frequency.linearRampToValueAtTime((opening ? 185 : 140) * this.chPitch("gear"), t + 2.0);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.075 * gm, t + 0.15);
    g.gain.setValueAtTime(0.07 * gm, t + 1.8);
    g.gain.exponentialRampToValueAtTime(0.001, t + 2.3);
    const f = this.ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.value = 320;
    f.Q.value = 2;
    o.connect(f).connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 2.35);

    // sopro das portas do trem
    this.noiseBurst(0.65, 0.11 * gm, 520 * this.chPitch("gear"), "bandpass", 0.05);
  }

  /** Tranca mecânica ("CLUNK") quando o trem trava em cima ou embaixo */
  playGearLock() {
    if (this.disposed) return;
    const gm = this.chMix("gear").procedural * this.chVol("gear");
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(115 * this.chPitch("gear"), t);
    o.frequency.exponentialRampToValueAtTime(38 * this.chPitch("gear"), t + 0.16);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.26 * gm, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.2);
    this.noiseBurst(0.09, 0.14 * gm, 900 * this.chPitch("gear"), "bandpass");
  }

  /** Impacto das rodas + amortecedores + chiado curto de pneu na pista */
  playTouchdown(vyImpact: number, massKg: number, groundSpeed = 60, cockpit = true) {
    if (this.disposed) return;
    const t = this.ctx.currentTime;
    const sev = clamp(-vyImpact / 6.5, 0.2, 1.3);
    const massFactor = clamp(Math.log10(Math.max(500, massKg)) / 4.8, 0.55, 1.15);

    const impactMix = this.mix("impact", Boolean(this.impactBuf), 1);
    const chirpMix = this.mix("chirp", Boolean(this.chirpBuf), 1);
    // impacto de arquivo do laboratório (crossover com o sintetizado)
    if (this.impactBuf && impactMix.sample > 0) {
      const is = this.ctx.createBufferSource();
      is.buffer = this.impactBuf;
      is.playbackRate.value = this.lab.pitch.impact;
      const ig = this.ctx.createGain();
      ig.gain.value = clamp(0.7 * sev * massFactor, 0, 0.9) * this.lab.volume.impact * impactMix.sample;
      is.connect(ig).connect(this.master);
      is.start(t);
      is.onended = () => { is.disconnect(); ig.disconnect(); };
    }
    // thump grave dos amortecedores comprimindo
    const o = this.ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(88, t);
    o.frequency.exponentialRampToValueAtTime(32, t + 0.22);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.45 * sev * massFactor * impactMix.procedural * this.lab.volume.impact, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.28);

    // golpe estrutural
    this.noiseBurst(0.24, 0.34 * sev * impactMix.procedural * this.lab.volume.impact, 240, "lowpass");

    if (!cockpit) return; // fora: só o baque estrutural acima; chiado de pneu é do cockpit
    // chirp amostrado (pneu real) por cima do sintetizado, conforme
    // razão de descida/peso/velocidade; sem amostra, só o sintetizado
    if (this.chirpBuf && chirpMix.sample > 0) {
      const cs = this.ctx.createBufferSource();
      cs.buffer = this.chirpBuf;
      cs.playbackRate.value = clamp(0.8 + groundSpeed / 220, 0.8, 1.25) * this.lab.pitch.chirp;
      const cg = this.ctx.createGain();
      cg.gain.value = clamp(0.55 * sev * massFactor * clamp(groundSpeed / 70, 0.35, 1.1), 0, 0.8)
        * this.lab.volume.chirp * chirpMix.sample;
      cs.connect(cg).connect(this.master);
      cs.start(t);
      cs.onended = () => { cs.disconnect(); cg.disconnect(); };
    }
    // chiado curto dos pneus acelerando no asfalto (chirp)
    const sq = this.ctx.createBufferSource();
    sq.buffer = this.pinkBuf;
    const sf = this.ctx.createBiquadFilter();
    sf.type = "bandpass";
    sf.frequency.setValueAtTime(2150, t);
    sf.frequency.exponentialRampToValueAtTime(1600, t + 0.22);
    sf.Q.value = 5.5;
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.001, t);
    sg.gain.linearRampToValueAtTime(0.26 * clamp(sev, 0.35, 1) * clamp(groundSpeed / 70, 0.4, 1.1) * chirpMix.procedural, t + 0.02);
    sg.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    sq.connect(sf).connect(sg).connect(this.master);
    sq.start(t);
    sq.stop(t + 0.26);
    // segundo chiado, um tiquinho depois (outro trem pegando), mais agudo e
    // proporcional à velocidade no toque — o "chirp" característico da borracha
    const chirpVol = 0.1 * clamp(groundSpeed / 75, 0.3, 1.15) * clamp(sev, 0.4, 1);
    this.noiseBurst(0.22, chirpVol * chirpMix.procedural, 2650, "bandpass", 0.07);
    // barulhinho agudo e fininho do pneu tocando o solo (chirp tonal curto):
    // varredura aguda descendente, volume conforme intensidade/velocidade
    const squeal = (delay: number, f0: number, f1: number, vol: number) => {
      const so = this.ctx.createOscillator();
      so.type = "sine";
      so.frequency.setValueAtTime(f0, t + delay);
      so.frequency.exponentialRampToValueAtTime(f1, t + delay + 0.13);
      const sg2 = this.ctx.createGain();
      sg2.gain.setValueAtTime(0.001, t + delay);
      sg2.gain.linearRampToValueAtTime(vol, t + delay + 0.015);
      sg2.gain.exponentialRampToValueAtTime(0.001, t + delay + 0.15);
      so.connect(sg2).connect(this.master);
      so.start(t + delay);
      so.stop(t + delay + 0.17);
    };
    const squealVol = 0.11 * clamp(groundSpeed / 70, 0.35, 1.1) * clamp(sev, 0.45, 1) * this.lab.volume.chirp * chirpMix.procedural;
    squeal(0, 3450, 2350, squealVol);
    squeal(0.055, 3950, 2750, squealVol * 0.55);
  }

  /**
   * Canhão do jogador: ronco poderoso em todas as aeronaves (impacto grave +
   * estalo). No A-10 vira o rosnado contínuo do GAU-8 (brrrt): fundamental
   * bem grave com harmônicos serrilhados e ruído de baixa frequência.
   */
  /** batida estrutural (colisão/pouso forte): baque grave + metal amassando */
  playImpact(severity: number) {
    if (this.disposed) return;
    this.playCustomEvent("impact", 0.7);
    const cm = this.chMix("impact").procedural * this.chVol("impact");
    const cp = this.chPitch("impact");
    const sev = clamp(severity, 0.1, 1);
    this.noiseBurst(0.35 + sev * 0.4, (0.25 + sev * 0.45) * cm, 190 * cp, "lowpass");
    this.noiseBurst(0.22, (0.12 + sev * 0.25) * cm, 750 * cp, "bandpass", 0.02);
    this.noiseBurst(0.5, (0.08 + sev * 0.16) * cm, 320 * cp, "bandpass", 0.09);
  }

  /** metal quebrando / peça se desprendendo: estalo + rangido descendente */
  playBreak() {
    if (this.disposed) return;
    this.playCustomEvent("break", 0.7);
    const cm = this.chMix("break").procedural * this.chVol("break");
    const cp = this.chPitch("break");
    const t = this.ctx.currentTime;
    this.noiseBurst(0.14, 0.34 * cm, 2100 * cp, "bandpass");
    this.noiseBurst(0.3, 0.2 * cm, 620 * cp, "bandpass", 0.05);
    const o = this.ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(420 * cp, t);
    o.frequency.exponentialRampToValueAtTime(95 * cp, t + 0.42);
    const f = this.ctx.createBiquadFilter();
    f.type = "bandpass"; f.frequency.value = 900; f.Q.value = 3;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.16 * cm, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    o.connect(f).connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.48);
  }

  /** splash de amerissagem/queda na água: jorro de ruído filtrado descendo */
  playSplash(intensity: number) {
    if (this.disposed) return;
    this.playCustomEvent("splash", 0.7);
    const cm = this.chMix("splash").procedural * this.chVol("splash");
    const cp = this.chPitch("splash");
    const k = clamp(intensity, 0.1, 1);
    this.noiseBurst(0.9 + k * 0.9, (0.3 + k * 0.45) * cm, 1400 * cp, "bandpass");
    this.noiseBurst(1.4 + k, (0.2 + k * 0.3) * cm, 520 * cp, "lowpass", 0.12);
    this.noiseBurst(0.5, (0.18 + k * 0.2) * cm, 2600 * cp, "highpass", 0.03);
  }

  playCannon(a10: boolean) {
    if (this.disposed) return;
    this.playCustomEvent("cannon", 0.7);
    const cm = this.chMix("cannon").procedural * this.chVol("cannon");
    const cp = this.chPitch("cannon");
    const t = this.ctx.currentTime;
    // impacto grave (o "baque" no peito)
    const o = this.ctx.createOscillator();
    o.type = a10 ? "sawtooth" : "triangle";
    o.frequency.setValueAtTime((a10 ? 62 : 118) * cp, t);
    o.frequency.exponentialRampToValueAtTime((a10 ? 38 : 52) * cp, t + (a10 ? 0.09 : 0.07));
    const og = this.ctx.createGain();
    og.gain.setValueAtTime((a10 ? 0.5 : 0.42) * cm, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + (a10 ? 0.11 : 0.09));
    const of = this.ctx.createBiquadFilter();
    of.type = "lowpass";
    of.frequency.value = a10 ? 420 : 700;
    o.connect(of).connect(og).connect(this.master);
    o.start(t);
    o.stop(t + 0.13);
    // estalo/rajada: ruído grave-médio; no A-10 mais longo e fechado (rosnado)
    this.noiseBurst(a10 ? 0.1 : 0.07, (a10 ? 0.4 : 0.34) * cm, (a10 ? 300 : 520) * cp, "lowpass");
    this.noiseBurst(0.035, (a10 ? 0.12 : 0.2) * cm, 1900 * cp, "bandpass");
    if (a10) this.noiseBurst(0.08, 0.22 * cm, 150 * cp, "lowpass", 0.015); // corpo do brrrt
  }

  /** Atuador do spoiler (freio aerodinâmico) */
  playSpoiler(opening: boolean) {
    this.playActuator(opening);
  }

  blip(freq: number, dur: number, vol = 0.12, type: OscillatorType = "square") {
    if (this.disposed || !this.takeVoice(0, dur)) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.value = freq * this.chPitch("alerts");
    g.gain.setValueAtTime(vol * this.chVol("alerts") * this.chMix("alerts").procedural, t);
    this.playCustomEvent("alerts", vol);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur);
  }

  /**
   * Rajada de ruído reutilizando os buffers orgânicos (rosa/marrom/branco)
   * com envelope no ganho — antes cada chamada alocava um AudioBuffer novo
   * e preenchia com random (engasgo). prio: 2 = boom/trovão (fura o limite
   * de vozes), 1 = impacto, 0 = detalhe (descartável sob carga).
   */
  noiseBurst(dur: number, vol: number, freq: number, type: BiquadFilterType, delay = 0, prio = 0) {
    if (this.disposed || vol <= 0.002 || !this.takeVoice(prio, dur + delay)) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = type === "highpass" ? this.whiteBuf : freq < 420 ? this.brownBuf : this.pinkBuf;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + Math.min(0.02, dur * 0.15));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 2);
    src.stop(t + dur + 0.05);
    src.onended = () => { src.disconnect(); f.disconnect(); g.disconnect(); };
  }

  /** Trovão com atraso real (distância/343 já aplicado pelo chamador). */
  thunder(distM: number, delaySec: number) {
    this.playCustomEvent("thunder", 0.8);
    const vol = clamp(1.15 - distM / 6500, 0.12, 1) * 0.85
      * this.chVol("thunder") * this.chMix("thunder").procedural;
    const cut = clamp(320 - distM * 0.035, 70, 320) * this.chPitch("thunder");
    this.noiseBurst(2.6, vol, cut, "lowpass", delaySec, 2);
    this.noiseBurst(1.4, vol * 0.55, cut * 1.8, "lowpass", delaySec + 0.12, 2);
    if (distM < 2200) this.noiseBurst(0.35, vol * 0.8, 1600, "bandpass", delaySec, 2); // estalo perto
  }

  /**
   * BOOM SÔNICO duplo (pá-pá, onda N): dois estalos secos e estrondosos
   * separados por ~110 ms + corpo grave. delaySec = distância/343.
   */
  sonicBoom(distM: number, mach: number, delaySec: number) {
    if (this.disposed) return;
    // anti-pipoco: no máximo um boom a cada 5 s, venha de quem vier
    if (this.ctx.currentTime - this.lastBoomCtxT < 5) return;
    this.lastBoomCtxT = this.ctx.currentTime;
    const t = this.ctx.currentTime + Math.max(0, delaySec);
    const vol = clamp(1.05 - distM / 5200, 0.12, 0.82) * clamp(0.75 + (mach - 1) * 0.5, 0.75, 1.1)
      * this.chVol("explosion") * this.chMix("explosion").procedural;
    const sep = clamp(0.085 + distM / 45000, 0.085, 0.16);
    const crack = (at: number, v: number) => {
      if (!this.takeVoice(2, 1.2)) return;
      // estalo: ruído branco curto com ataque instantâneo (o "pá")
      const src = this.ctx.createBufferSource();
      src.buffer = this.whiteBuf;
      src.loop = true;
      const f = this.ctx.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.setValueAtTime(clamp(5200 - distM * 0.9, 700, 5200), at);
      f.frequency.exponentialRampToValueAtTime(240, at + 0.22);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(v, at + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.3);
      src.connect(f).connect(g).connect(this.master);
      src.start(at, Math.random() * 2);
      src.stop(at + 0.36);
      src.onended = () => { src.disconnect(); f.disconnect(); g.disconnect(); };
      // corpo grave do choque (o estrondo que treme)
      const o = this.ctx.createOscillator();
      o.type = "sine";
      o.frequency.setValueAtTime(96, at);
      o.frequency.exponentialRampToValueAtTime(34, at + 0.42);
      const og = this.ctx.createGain();
      og.gain.setValueAtTime(0.0001, at);
      og.gain.exponentialRampToValueAtTime(v * 0.95, at + 0.012);
      og.gain.exponentialRampToValueAtTime(0.0001, at + 0.55);
      o.connect(og).connect(this.master);
      o.start(at);
      o.stop(at + 0.6);
      o.onended = () => { o.disconnect(); og.disconnect(); };
    };
    crack(t, vol);
    crack(t + sep, vol * 0.88);
    this.noiseBurst(1.1, vol * 0.4, 150, "lowpass", Math.max(0, delaySec) + sep, 2);
  }

  boom(dist: number, size: number) {
    this.playCustomEvent("explosion", 0.85);
    const vol = Math.min(0.95, size * 0.036) * clamp(1 - dist / 7000, 0.04, 1)
      * this.chVol("explosion") * this.chMix("explosion").procedural;
    this.noiseBurst(1.0 + size * 0.02, vol, Math.max(85, 320 - dist * 0.03) * this.chPitch("explosion"), "lowpass", Math.min(6, dist / 343), 1);
  }

  squelch() {
    this.playCustomEvent("radio", 0.4);
    this.noiseBurst(0.12, 0.1 * this.chVol("radio") * this.chMix("radio").procedural,
      2000 * this.chPitch("radio"), "bandpass");
  }

  // ============================================================ Frente 5
  // Som das outras aeronaves (pool de emissores), impacto/crack e
  // arquitetura híbrida (amostras por regime + procedural por cima).

  /** Teto de vozes do pool por qualidade (low 4 · medium 6 · high 8). */
  setEmitterMax(n: number) {
    this.emitterMax = Math.max(0, Math.min(6, Math.round(n))); // teto de CPU da thread de áudio
  }

  get sampleBankStatus() {
    return this.sampleStatus;
  }

  /**
   * Liga/desliga o híbrido. Ligado = tenta carregar o manifesto de
   * amostras UMA vez (public/audio/engine/manifest.json); sem arquivo
   * ou sem amostras, segue procedural melhorado e o status conta isso
   * nas Opções — nada é baixado de fonte duvidosa, nada é pago.
   * Desligado = procedural puro (nem tenta carregar).
   */
  setHybrid(on: boolean) {
    this.hybridOn = on;
    if (!on) {
      this.sampleStatus = "procedural puro (híbrido desligado)";
      return;
    }
    if (this.sampleBank.size > 0) {
      this.sampleStatus = `híbrido ativo (${[...this.sampleBank.keys()].join(", ")})`;
      return;
    }
    if (!this.sampleLoadTried) {
      this.sampleLoadTried = true;
      void this.loadSampleBank("/audio/engine/manifest.json");
    }
  }

  private async loadSampleBank(manifestUrl: string) {
    try {
      const res = await fetch(manifestUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const manifest = (await res.json()) as EngineSampleManifest;
      const base = manifestUrl.replace(/[^/]*$/, "");
      let loaded = 0;
      for (const [cls, regimes] of Object.entries(manifest.classes ?? {})) {
        const bank = new Map<EngineRegime, AudioBuffer>();
        for (const [regime, file] of Object.entries(regimes ?? {})) {
          if (!file) continue;
          try {
            const r = await fetch(base + file);
            if (!r.ok) continue;
            bank.set(regime as EngineRegime, await this.ctx.decodeAudioData(sampleBytes(await r.arrayBuffer(), file)));
            loaded++;
          } catch { /* amostra ilegível: regime cai p/ procedural */ }
        }
        if (bank.size > 0) this.sampleBank.set(cls, bank);
      }
      // loops de ambiente/evento (vento/chuva/rolagem/chirp)
      for (const [name, file] of Object.entries(manifest.env ?? {})) {
        if (!file) continue;
        try {
          const r = await fetch(base + file);
          if (!r.ok) continue;
          const buf = await this.ctx.decodeAudioData(sampleBytes(await r.arrayBuffer(), file));
          loaded++;
          if (name === "chirp") { this.chirpBuf = buf; this.pristineChirp = buf; continue; }
          this.pristineEnv.set(name, buf);
          if (!this.envLayers.has(name)) this.setEnvBuffer(name, buf);
        } catch { /* ambiente cai p/ sintetizado */ }
      }
      if (loaded === 0) throw new Error("manifesto sem amostras legíveis");
      this.sampleStatus = `híbrido ativo (${this.profile.label}; amostras CC0)`;
      this.snapshotPristine();
      await this.loadCustomSamples();
      this.buildPlayerSampleLayers();
    } catch {
      // sem manifesto: procedural + cortes próprios do laboratório
      this.sampleStatus = "procedural (híbrido armado, sem amostras em public/audio/engine)";
      this.snapshotPristine();
      await this.loadCustomSamples();
      this.buildPlayerSampleLayers();
    }
  }

  private snapshotPristine() {
    if (this.pristineBank) return;
    this.pristineBank = new Map(
      [...this.sampleBank].map(([k, v]) => [k, new Map(v)]),
    );
  }

  private setEnvBuffer(name: string, buf: AudioBuffer | null) {
    const old = this.envLayers.get(name);
    if (old) {
      try { old.src.stop(); } catch { /* já parado */ }
      old.src.disconnect(); old.gain.disconnect();
      this.envLayers.delete(name);
    }
    if (!buf || this.disposed) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    src.connect(gain).connect(this.master);
    src.start(0, Math.random() * buf.duration);
    this.envLayers.set(name, { src, gain });
  }

  /**
   * Cortes próprios do Laboratório (IndexedDB) por cima das CC0:
   * motor por perfil/regime, ambiente por canal, chirp/impacto.
   * Apagar o corte restaura o original. Vale em voo (evento do lab).
   */
  private async loadCustomSamples() {
    const gen = ++this.customLoadGen;
    const list = await listCustomSamples();
    if (gen !== this.customLoadGen || this.disposed) return;
    // restaura originais antes de aplicar os cortes atuais
    if (this.pristineBank) {
      this.sampleBank = new Map([...this.pristineBank].map(([k, v]) => [k, new Map(v)]));
    }
    this.chirpBuf = this.pristineChirp;
    this.impactBuf = null;
    this.eventBufs.clear();
    const envNames = new Set([...this.pristineEnv.keys(), ...this.envLayers.keys(), "ambient"]);
    for (const name of envNames) this.setEnvBuffer(name, this.pristineEnv.get(name) ?? null);
    let applied = 0;
    for (const { meta, blob } of list) {
      try {
        const buf = await this.ctx.decodeAudioData(await blob.arrayBuffer());
        if (gen !== this.customLoadGen || this.disposed) return;
        const [kind, a, b] = meta.target.split(":");
        if (kind === "engine" && a && b) {
          const bank = this.sampleBank.get(a) ?? new Map<EngineRegime, AudioBuffer>();
          bank.set(b as EngineRegime, buf);
          this.sampleBank.set(a, bank);
        } else if (kind === "env" && a) {
          this.setEnvBuffer(a, buf);
        } else if (meta.target === "event:chirp") this.chirpBuf = buf;
        else if (meta.target === "event:impact") this.impactBuf = buf;
        else continue;
        applied++;
      } catch { /* corte ilegível: original/procedural assume */ }
    }
    // sons aprovados p/ ESTA aeronave no banco vencem o corte local
    for (const v of await activeAudioVersions(this.specId)) {
      if (gen !== this.customLoadGen || this.disposed) return;
      const target = v.wavBase64 ? targetForChannelKey(v.channel, this.profile.id) : null;
      if (!target || !v.wavBase64) continue;
      try {
        const bytes = base64ToBytes(v.wavBase64);
        const buf = await this.ctx.decodeAudioData(bytes.buffer as ArrayBuffer);
        const [kind, a, b] = target.split(":");
        if (kind === "engine" && a && b) {
          const bank = this.sampleBank.get(a) ?? new Map<EngineRegime, AudioBuffer>();
          bank.set(b as EngineRegime, buf);
          this.sampleBank.set(a, bank);
        } else if (kind === "env" && a) this.setEnvBuffer(a, buf);
        else if (target === "event:chirp") this.chirpBuf = buf;
        else if (target === "event:impact") this.impactBuf = buf;
        else if (kind === "event" && a) this.eventBufs.set(a, buf);
        applied++;
      } catch { /* versão ilegível: corte local/CC0 assume */ }
    }
    if (applied > 0) {
      this.sampleStatus = `híbrido ativo (${this.profile.label}; ${applied} corte(s) próprio(s) do laboratório)`;
    }
    // camadas do jogador reconstruídas com o banco efetivo
    if (this.sampleLayers.length > 0) {
      for (const l of this.sampleLayers) {
        try { l.src.stop(); } catch { /* já parado */ }
        l.src.disconnect(); l.gain.disconnect();
      }
      this.sampleLayers = [];
      this.sampleBus?.disconnect();
      this.sampleBus = null;
      this.buildPlayerSampleLayers();
    }
  }

  private bankFor(classKey: string): Map<EngineRegime, AudioBuffer> | null {
    // chaves legadas do manifesto antigo (jet/bypass/prop)
    const legacy: Record<string, string> = { jet: "fighter", bypass: "airliner", prop: "piston" };
    return this.sampleBank.get(classKey)
      ?? this.sampleBank.get(legacy[classKey] ?? "")
      ?? this.sampleBank.get("fighter")
      ?? this.sampleBank.values().next().value
      ?? null;
  }

  /** ganho/pitch de um loop de ambiente amostrado */
  private setEnvLayer(name: string, gain: number, rate: number, t: number) {
    const layer = this.envLayers.get(name);
    if (!layer) return;
    this.sp(layer.gain.gain, this.hybridOn ? gain : 0, t, 0.18);
    this.sp(layer.src.playbackRate, clamp(rate, 0.3, 2.4), t, 0.1);
  }

  /** crossover procedural x arquivo do canal (relativo ao histórico) */
  private mix(ch: AudioChannelId, hasSample: boolean, histProc: number) {
    if (!hasSample || !this.lab.sampleOn[ch] || !this.hybridOn) {
      return { procedural: 1, sample: 0 };
    }
    return crossoverScale(this.lab.sampleMix[ch], DEFAULT_AUDIO_LAB.sampleMix[ch], histProc);
  }

  private buildPlayerSampleLayers() {
    if (this.sampleLayers.length > 0 || this.disposed) return;
    const bank = this.bankFor(this.specClassKey);
    if (!bank) return;
    this.sampleBus = this.ctx.createGain();
    this.sampleBus.gain.value = 0.9;
    this.sampleBus.connect(this.cabinFilter); // cabine/distância valem igual
    for (const regime of ["idle", "military", "ab"] as EngineRegime[]) {
      const buf = bank.get(regime);
      if (!buf) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(this.sampleBus);
      src.start(0, Math.random() * buf.duration);
      this.sampleLayers.push({ regime, src, gain });
    }
  }

  /** Crossfade/pitch das amostras do jogador + partida/corte one-shot. */
  private updateSampleBody(p: AudioParams, doppler: number, distAtt: number, t: number) {
    const eng = clamp(p.eng, 0, 1);
    // partida/corte: transição de regime, não estado contínuo
    if (this.hybridOn && this.sampleBank.size > 0) {
      if (this.prevEng01 < 0.05 && eng >= 0.09) this.playSampleOneShot("start", distAtt);
      else if (this.prevEng01 > 0.16 && eng <= 0.05) this.playSampleOneShot("cut", distAtt);
    }
    this.prevEng01 = eng;
    if (this.sampleLayers.length === 0) return;
    const w = regimeWeights(eng, p.ab, eng > 0.015, this.lab.crossfade);
    const pitch = regimePitch(eng, p.cockpit ? 1 : doppler)
      * this.lab.pitch.engine * this.profile.pitch
      * this.lab.profileTuning[this.profile.id].pitch;
    for (const layer of this.sampleLayers) {
      const weight = layer.regime === "idle" ? w.idle : layer.regime === "military" ? w.military : w.ab;
      this.sp(layer.gain.gain, !this.engineDead
        ? weight * distAtt * this.lab.volume.engine * this.profile.vol
          * this.lab.profileTuning[this.profile.id].volume
          * this.mix("engine", true, 0.38).sample : 0, t, 0.14);
      this.sp(layer.src.playbackRate, pitch, t, 0.06);
    }
  }

  private playSampleOneShot(regime: EngineRegime, vol: number) {
    const buf = this.bankFor(this.specClassKey)?.get(regime);
    if (!buf || this.disposed) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    g.gain.value = clamp(vol, 0, 1) * 0.85;
    src.connect(g).connect(this.cabinFilter);
    src.start();
    src.onended = () => { src.disconnect(); g.disconnect(); };
  }

  private makeEmitterVoice(): EmitterVoice {
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 0;
    const pan = ctx.createStereoPanner();
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 12000;
    out.connect(lp).connect(pan).connect(this.master);
    const layer = (buf: AudioBuffer, type: BiquadFilterType, freq: number, q = 0.7) => {
      const src = this.loopSrc(buf);
      const f = ctx.createBiquadFilter();
      f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(out);
      return { src, f, g };
    };
    const rumble = layer(this.brownBuf, "lowpass", 180, 1.1);
    const roar = layer(this.pinkBuf, "bandpass", 520, 0.55);
    const rev = layer(this.whiteBuf, "bandpass", 950, 0.8);
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = 320;
    const oscGain = ctx.createGain();
    oscGain.gain.value = 0;
    osc.connect(oscGain).connect(out);
    osc.start();
    return {
      id: null, connected: true, label: "", out, pan, lp,
      rumbleSrc: rumble.src, rumbleFilter: rumble.f, rumbleGain: rumble.g,
      roarSrc: roar.src, roarFilter: roar.f, roarGain: roar.g,
      osc, oscGain,
      revSrc: rev.src, revFilter: rev.f, revGain: rev.g,
      sampleKey: "", sampleLayers: [],
    };
  }

  /** Silencia o pool com rampa (toggle desligado / sem candidatos). */
  silenceEmitters() {
    const t = this.ctx.currentTime;
    for (const v of this.emitters) {
      v.id = null;
      v.label = "";
      this.sp(v.out.gain, 0, t, 0.3);
    }
    this.emitterStats = { active: 0, labels: "" };
  }

  /**
   * Pool de emissores das outras aeronaves: as mais audíveis ganham voz
   * (teto por qualidade, histerese anti-piscada), cada uma com Doppler,
   * distância, diretividade frente/trás, absorção por umidade, pan pela
   * direção, reverso no rollout e rolagem no solo. Parado na torre ou
   * no pátio, ouve quem passa, pousa e decola. Atualiza a ~11 Hz com
   * rampas — voz que entra/sai nunca estala.
   */
  updateEmitters(list: EmitterParams[], lis: ListenerParams) {
    if (this.disposed) return;
    const t = this.ctx.currentTime;
    if (t - this.emitterLastT < 0.09) return;
    this.emitterLastT = t;
    this.ensureRunning();

    interface Cand {
      e: EmitterParams; score: number; dist: number; doppler: number;
      aspect: number; pan: number; cutoff: number; behindK: number;
    }
    const cands: Cand[] = [];
    const toSrc = new THREE.Vector3();
    for (const e of list) {
      toSrc.copy(e.pos).sub(lis.pos);
      const dist = Math.max(1, toSrc.length());
      if (dist > 14000) continue;
      const u = toSrc.clone().divideScalar(dist); // ouvinte → fonte
      const aspect = clamp(-u.dot(e.fwd), -1, 1); // +1 ouvinte na frente do nariz
      const revPre = e.onGround && !e.propeller ? clamp(e.reverse01 ?? 0, 0, 1) : 0;
      const score = emitterGain({
        distM: dist, thrustN: e.thrustN,
        eng01: Math.max(e.eng01, revPre * 0.97), // reverso = motor alto p/ trás
        afterburner: e.afterburner, propeller: e.propeller, aspect,
        tempC: lis.tempC, rh01: lis.rh01, coneGain: e.coneGain ?? 1,
      });
      cands.push({
        e, score, dist, aspect,
        doppler: dopplerFactor(e.vel, lis.vel, u, lis.tempC),
        pan: clamp(u.dot(lis.right) * 1.15, -0.92, 0.92),
        cutoff: absorptionCutoffHz(dist, lis.tempC, lis.rh01),
        // fonte atrás do ouvinte soa abafada (cabeça/casco no caminho)
        behindK: u.dot(lis.fwd) < -0.25 ? 0.62 : 1,
      });
    }
    const activeIds = new Set(this.emitters.map((v) => v.id).filter((x): x is string => x !== null));
    const chosen = new Set(selectEmitters(
      cands.map((c) => ({ id: c.e.id, score: c.score })), this.emitterMax, activeIds,
    ));
    const byId = new Map(cands.map((c) => [c.e.id, c]));

    // libera vozes de quem saiu (rampa de saída, sem clique)
    for (const v of this.emitters) {
      if (v.id !== null && !chosen.has(v.id)) {
        v.id = null;
        v.label = "";
        this.sp(v.out.gain, 0, t, 0.2);
        // Voz ociosa sai do grafo: fonte+3 filtros em loop com ganho 0
        // continuavam custando CPU da thread de áudio p/ sempre.
        window.setTimeout(() => {
          if (v.id === null && v.connected) { v.pan.disconnect(); v.connected = false; }
        }, 700);
      }
    }
    const labels: string[] = [];
    for (const id of chosen) {
      const c = byId.get(id);
      if (!c) continue;
      let voice = this.emitters.find((v) => v.id === id);
      if (!voice) {
        voice = this.emitters.find((v) => v.id === null);
        if (!voice && this.emitters.length < this.emitterMax) {
          voice = this.makeEmitterVoice();
          this.emitters.push(voice);
        }
        if (!voice) continue;
        voice.id = id;
        if (!voice.connected) { voice.pan.connect(this.master); voice.connected = true; }
      }
      voice.label = c.e.label;
      labels.push(c.e.label);
      const e = c.e;
      const eng = clamp(e.eng01, 0, 1);
      const dir = directivity(c.aspect, Boolean(e.propeller));
      const groundK = e.onGround ? 0.85 : 1;
      const revVol = e.onGround && !e.propeller ? clamp(e.reverse01 ?? 0, 0, 1) : 0;
      const vol = clamp(c.score * 2.5, 0, 0.5 + 0.3 * revVol) * lis.muffle01 * groundK;
      this.sp(voice.out.gain, vol, t, 0.18);
      this.sp(voice.pan.pan, c.pan, t, 0.12);
      this.sp(voice.lp.frequency, clamp(c.cutoff * c.behindK * (lis.muffle01 < 0.8 ? 0.55 : 1), 160, 16000), t, 0.15);

      // camada procedural (recua se houver amostra p/ a classe)
      const sampleK = this.updateEmitterSamples(voice, e, c.doppler, t) ? 0.4 : 1;
      const rumbleK = e.onGround ? 0.75 : 0.55;
      this.sp(voice.rumbleGain.gain, rumbleK * sampleK, t, 0.15);
      this.sp(voice.rumbleFilter.frequency, clamp((140 + 300 * eng + (e.afterburner ? 170 : 0)) * c.doppler, 60, 900), t, 0.12);
      this.sp(voice.rumbleSrc.playbackRate, (0.8 + 0.35 * eng) * c.doppler, t, 0.08);
      this.sp(voice.roarGain.gain, 0.52 * dir.roar * sampleK, t, 0.15);
      this.sp(voice.roarFilter.frequency, clamp((e.onGround ? 200 + 500 * eng : 240 + 1150 * eng) * c.doppler, 90, 3200), t, 0.12);
      this.sp(voice.roarSrc.playbackRate, (0.75 + 0.45 * eng) * c.doppler, t, 0.08);
      // fan (frente) ou pulsação da hélice
      if (e.propeller) {
        voice.osc.type = "sawtooth";
        this.sp(voice.osc.frequency, (30 + 55 * eng) * c.doppler, t, 0.06);
        this.sp(voice.oscGain.gain, 0.34 * dir.whine * sampleK, t, 0.12);
      } else {
        voice.osc.type = "triangle";
        this.sp(voice.osc.frequency, (240 + 580 * Math.pow(eng, 0.75)) * c.doppler, t, 0.06);
        this.sp(voice.oscGain.gain, 0.15 * dir.whine * sampleK, t, 0.12);
      }
      // reverso BEM alto (Chris): sopro p/ frente + corpo grave +
      // fan subindo junto; quem está na frente do nariz ouve mais
      const rev = e.onGround && !e.propeller ? clamp(e.reverse01 ?? 0, 0, 1) : 0;
      const revFront = 0.78 + 0.5 * Math.max(0, c.aspect);
      this.sp(voice.revGain.gain, rev * 1.2 * revFront, t, 0.16);
      this.sp(voice.revFilter.frequency, (680 + 820 * rev) * c.doppler, t, 0.12);
      this.sp(voice.revSrc.playbackRate, (0.92 + 0.25 * rev) * c.doppler, t, 0.08);
      if (rev > 0.01) {
        this.sp(voice.roarGain.gain, (0.52 * dir.roar + rev * 0.55) * sampleK, t, 0.14);
        this.sp(voice.rumbleGain.gain, (rumbleK + rev * 0.45) * sampleK, t, 0.14);
        if (!e.propeller) {
          this.sp(voice.osc.frequency, (240 + 580 * Math.pow(Math.max(eng, rev * 0.92), 0.75)) * c.doppler, t, 0.08);
          this.sp(voice.oscGain.gain, (0.15 * dir.whine + rev * 0.16) * sampleK, t, 0.12);
        }
      }
    }
    this.emitterStats = { active: labels.length, labels: labels.join(", ") };
  }

  /** Amostras por regime numa voz do pool; true se o corpo é amostrado. */
  private updateEmitterSamples(voice: EmitterVoice, e: EmitterParams, doppler: number, t: number): boolean {
    if (!this.hybridOn || this.sampleBank.size === 0) {
      for (const l of voice.sampleLayers) this.sp(l.gain.gain, 0, t, 0.15);
      return false;
    }
    const bank = this.bankFor(e.classKey);
    if (!bank) return false;
    if (voice.sampleKey !== e.classKey) {
      for (const l of voice.sampleLayers) {
        try { l.src.stop(); } catch { /* já parado */ }
        l.src.disconnect();
        l.gain.disconnect();
      }
      voice.sampleLayers = [];
      voice.sampleKey = e.classKey;
      for (const regime of ["idle", "military", "ab"] as EngineRegime[]) {
        const buf = bank.get(regime);
        if (!buf) continue;
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const gain = this.ctx.createGain();
        gain.gain.value = 0;
        src.connect(gain).connect(voice.out);
        src.start(0, Math.random() * buf.duration);
        voice.sampleLayers.push({ regime, src, gain });
      }
    }
    if (voice.sampleLayers.length === 0) return false;
    const w = regimeWeights(e.eng01, Boolean(e.afterburner), e.eng01 > 0.015, this.lab.crossfade);
    const pitch = regimePitch(e.eng01, doppler);
    for (const l of voice.sampleLayers) {
      const weight = l.regime === "idle" ? w.idle : l.regime === "military" ? w.military : w.ab;
      this.sp(l.gain.gain, weight * 0.95, t, 0.14);
      this.sp(l.src.playbackRate, pitch, t, 0.06);
    }
    return true;
  }

  /** Rajada espacializada (pan + corte por distância) p/ one-shots. */
  private spatialBurst(o: {
    dur: number; vol: number; freq: number; type: BiquadFilterType;
    pan: number; delaySec?: number; q?: number;
  }) {
    if (this.disposed || o.vol <= 0.003 || !this.takeVoice(1, o.dur + (o.delaySec ?? 0))) return;
    const t = this.ctx.currentTime + Math.max(0, o.delaySec ?? 0);
    const src = this.ctx.createBufferSource();
    src.buffer = o.type === "highpass" ? this.whiteBuf : o.freq < 420 ? this.brownBuf : this.pinkBuf;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = o.type;
    f.frequency.value = o.freq;
    f.Q.value = o.q ?? 0.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.vol), t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = clamp(o.pan, -0.95, 0.95);
    src.connect(f).connect(g).connect(pan).connect(this.master);
    src.start(t, Math.random() * 2);
    src.stop(t + o.dur + 0.05);
    src.onended = () => { src.disconnect(); f.disconnect(); g.disconnect(); pan.disconnect(); };
  }

  /**
   * Tiro batendo na estrutura (Frente 7, som do impacto): no cockpit é
   * condução pelo casco — baque grave + ressonância da peça, direção
   * pelo pan; de fora, estalo espacializado na outra aeronave, chegando
   * atrasado pela distância/343 e abafado pela absorção. Rajada vira
   * batidas fundidas (throttle anti-pipoco), não metralhadora de nós.
   */
  playHullHit(o: { part?: string; pan: number; intensity: number; cockpit: boolean; distM: number }) {
    if (this.disposed) return;
    const now = this.ctx.currentTime;
    if (now - this.lastHullCtxT < 0.055) return;
    this.lastHullCtxT = now;
    const timbre = impactTimbre(o.part);
    const inten = clamp(o.intensity, 0.08, 1);
    const delay = o.cockpit ? 0 : Math.min(2.5, Math.max(0, o.distM) / 343);
    const distK = o.cockpit ? 1 : clamp(160 / (160 + Math.max(0, o.distM)), 0.04, 1);
    const vol = (o.cockpit ? 0.55 : 0.6) * inten * distK;
    const cutoff = o.cockpit ? 2600 : absorptionCutoffHz(o.distM, 20, 0.6);
    // corpo conduzido pelo casco
    const t = now + delay;
    const body = this.ctx.createOscillator();
    body.type = "sine";
    body.frequency.setValueAtTime(timbre.bodyHz * 1.6, t);
    body.frequency.exponentialRampToValueAtTime(Math.max(34, timbre.bodyHz * 0.55), t + timbre.decaySec);
    const bg = this.ctx.createGain();
    bg.gain.setValueAtTime(0.0001, t);
    bg.gain.exponentialRampToValueAtTime(vol, t + 0.006);
    bg.gain.exponentialRampToValueAtTime(0.0001, t + timbre.decaySec + 0.06);
    const panNode = this.ctx.createStereoPanner();
    panNode.pan.value = clamp(o.pan, -0.9, 0.9);
    body.connect(bg).connect(panNode).connect(this.master);
    body.start(t);
    body.stop(t + timbre.decaySec + 0.1);
    body.onended = () => { body.disconnect(); bg.disconnect(); panNode.disconnect(); };
    // ressonância da peça + estalo do metal/vidro
    this.spatialBurst({
      dur: timbre.decaySec, vol: vol * (0.35 + 0.65 * timbre.brightness),
      freq: Math.min(timbre.ringHz, cutoff), type: "bandpass", pan: o.pan, delaySec: delay, q: 2.4,
    });
    this.spatialBurst({
      dur: 0.05, vol: vol * 0.7 * timbre.brightness + 0.01,
      freq: Math.min(4200, cutoff), type: "highpass", pan: o.pan, delaySec: delay,
    });
  }

  /** Crack seco do projétil supersônico passando perto, sem acertar. */
  playBulletCrack(o: { pan: number; intensity: number }) {
    if (this.disposed || o.intensity <= 0.03) return;
    const vol = clamp(o.intensity, 0, 1) * 0.75;
    this.spatialBurst({ dur: 0.07, vol, freq: 2100, type: "highpass", pan: o.pan });
    this.spatialBurst({ dur: 0.045, vol: vol * 0.8, freq: 3400, type: "bandpass", pan: o.pan, q: 1.6 });
  }

  /** Toque de outra aeronave ouvido de fora: baque + chiado, com atraso. */
  playExternalTouchdown(o: { pan: number; distM: number; intensity: number }) {
    if (this.disposed) return;
    const delay = Math.min(3, Math.max(0, o.distM) / 343);
    const distK = clamp(220 / (220 + Math.max(0, o.distM)), 0.03, 1);
    const vol = clamp(o.intensity, 0.1, 1) * distK;
    this.spatialBurst({ dur: 0.3, vol: vol * 0.8, freq: 190, type: "lowpass", pan: o.pan, delaySec: delay });
    this.spatialBurst({
      dur: 0.24, vol: vol * 0.5,
      freq: Math.min(2400, absorptionCutoffHz(o.distM, 20, 0.6)),
      type: "bandpass", pan: o.pan, delaySec: delay, q: 4,
    });
  }

  dispose() {
    this.disposed = true;
    window.removeEventListener("sbvs-audio-lab-changed", this.onLabChanged);
    try {
      void this.ctx.close();
    } catch {
      /* noop */
    }
  }
}
