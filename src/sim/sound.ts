import * as THREE from "three";
import type { AircraftSpec } from "./aircraft";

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
  private hailGain: GainNode;
  private ambWindGain: GainNode;
  private ambWindFilter: BiquadFilterNode;
  /** vozes one-shot ativas (limite c/ prioridade: boom/trovão > detalhes) */
  private voices = 0;
  private paramCache = new Map<string, number>();

  private pinkBuf: AudioBuffer;
  private brownBuf: AudioBuffer;
  private whiteBuf: AudioBuffer;
  private isProp: boolean;
  private disposed = false;
  private muted = false;
  private baseVolume = 0.58;

  constructor(spec: AircraftSpec) {
    this.isProp = spec.propeller;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctor();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0.58;
    this.baseVolume = 0.58;
    // compressor suave para evitar distorção em pós-combustão + explosões
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 12;
    comp.ratio.value = 4;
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
  private takeVoice(prio: number, durSec: number): boolean {
    const MAX = 22;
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
    const b = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  /** Ruído rosa (1/f, Voss-McCartney / Paul Kellet) — soa natural como vento e jato */
  private makePink(sec: number): AudioBuffer {
    const len = Math.floor(this.ctx.sampleRate * sec);
    const b = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = b.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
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
    return b;
  }

  /** Ruído marrom (1/f²) com fade de loop perfeito — soa como sub-grave de turbina */
  private makeBrown(sec: number): AudioBuffer {
    const len = Math.floor(this.ctx.sampleRate * sec);
    const b = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = b.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.025 * w) / 1.025;
      d[i] = clamp(last * 3.2, -1, 1);
    }
    // crossfade nos extremos para loop sem cliques
    const fade = 512;
    for (let i = 0; i < fade; i++) {
      const k = i / fade;
      d[i] = d[i] * k + d[len - fade + i] * (1 - k);
    }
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

  /** Atualiza todo o áudio contínuo a cada frame (Doppler, cabine/externo, reflexão, vento) */
  private lastParamT = 0;
  update(p: AudioParams) {
    if (this.disposed) return;
    // Parâmetros a 20 Hz com rampas + cache (setP): 60 Hz × dezenas de
    // setTargetAtTime/frame acumulava eventos de automação e cortava o
    // áudio (mau contato). O dt de rolagem/juntas continua correto.
    if (this.ctx.currentTime - this.lastParamT < 1 / 20) return;
    this.lastParamT = this.ctx.currentTime;
    if (this.ctx.state === "suspended") void this.ctx.resume();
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
    const airCutoff = p.cockpit ? 18000 : clamp(16000 / (1 + dist / 450), 900, 16000);
    this.distFilter.frequency.setTargetAtTime(airCutoff, t, dt);

    // direcionalidade do escape: atrás do avião (u alinhado com srcFwd) o som do jato fica muito mais forte!
    const rearFactor = p.cockpit ? 0.55 : clamp(0.65 + 0.55 * u.dot(p.srcFwd), 0.45, 1.25);

    // 2. Cabine vs. Externo
    this.cabinFilter.frequency.setTargetAtTime(p.cockpit ? 920 : 18000, t, 0.08);
    this.avionicsGain.gain.setTargetAtTime(p.cockpit ? 0.012 : 0, t, 0.15);

    // 3. Reflexão sonora do terreno (perto do chão / pista / torre / passagem baixa)
    const groundRefl = p.cockpit
      ? clamp(1 - p.agl / 90, 0, 1) * 0.07
      : clamp(1 - p.agl / 220, 0.04, 1) * 0.24 * distAtt;
    this.reflGain.gain.setTargetAtTime(groundRefl, t, 0.12);

    // 4. Motores
    const propMode = p.isJetOverride !== undefined ? !p.isJetOverride : this.isProp;
    const e = clamp(p.eng, 0, 1);

    if (propMode) {
      const rpmHz = (28 + e * 52) * doppler;
      if (this.propOsc && this.propGain) {
        this.propOsc.frequency.setTargetAtTime(rpmHz, t, 0.05);
        this.propGain.gain.setTargetAtTime((p.cockpit ? 0.16 : 0.22) * (0.35 + 0.65 * e) * distAtt, t, 0.08);
      }
      this.jetRumbleGain.gain.setTargetAtTime((0.08 + 0.14 * e) * distAtt, t, 0.1);
      this.jetRumbleFilter.frequency.setTargetAtTime((120 + 180 * e) * doppler, t, 0.08);
      this.jetRumbleSrc.playbackRate.setTargetAtTime(doppler, t, 0.04);
      this.jetRoarGain.gain.setTargetAtTime(0.03 * e * distAtt, t, 0.1);
      this.abGain.gain.setTargetAtTime(0, t, 0.08);
      this.turbineGain.gain.setTargetAtTime(0, t, 0.08);
    } else {
      if (this.propGain) this.propGain.gain.setTargetAtTime(0, t, 0.1);
      const extMul = p.cockpit ? 0.55 : 1.0;
      this.jetRumbleSrc.playbackRate.setTargetAtTime((0.8 + 0.35 * e) * doppler, t, 0.04);
      this.jetRumbleFilter.frequency.setTargetAtTime((140 + 280 * e + (p.ab ? 160 : 0)) * doppler, t, 0.08);
      this.jetRumbleGain.gain.setTargetAtTime((0.09 + 0.36 * e + (p.ab ? 0.22 : 0)) * rearFactor * distAtt, t, 0.08);

      this.jetRoarSrc.playbackRate.setTargetAtTime((0.75 + 0.45 * e) * doppler, t, 0.04);
      this.jetRoarFilter.frequency.setTargetAtTime((240 + 1150 * e) * doppler, t, 0.08);
      this.jetRoarGain.gain.setTargetAtTime((0.03 + 0.26 * e) * extMul * rearFactor * distAtt, t, 0.08);

      // pós-combustão: rugido/estalo de plasma
      this.abSrc.playbackRate.setTargetAtTime((0.9 + Math.random() * 0.18) * doppler, t, 0.04);
      this.abGain.gain.setTargetAtTime(p.ab ? (p.cockpit ? 0.09 : 0.28) * rearFactor * distAtt : 0, t, 0.06);

      // assovio de turbina (mais audível em marcha lenta/média e de frente/cabine)
      const n1 = (240 + 580 * Math.pow(e, 0.75)) * doppler;
      this.turbineOsc1.frequency.setTargetAtTime(n1, t, 0.05);
      this.turbineOsc2.frequency.setTargetAtTime(n1 * 2.04, t, 0.05);
      const frontBias = p.cockpit ? 0.045 : clamp(0.035 - 0.02 * u.dot(p.srcFwd), 0.008, 0.045);
      this.turbineGain.gain.setTargetAtTime(frontBias * (0.25 + 0.75 * e) * distAtt, t, 0.1);
    }

    // 5. Aerodinâmica e vento realista (com ângulo de ataque, spoiler, trem e nuvem)
    const speedFrac = clamp(p.speed / 260, 0, 1.3);
    const windQ = speedFrac * speedFrac;
    const aoaDrag = clamp(Math.abs(p.alpha) / 0.35, 0, 1) * speedFrac;
    const gearWind = p.gearPos * speedFrac * 0.45;
    const spoilerWind = p.spoilerPos * speedFrac * 0.9;
    // turbulência do ar na asa em curva fechada: nasce ~3G, forte perto do limite
    const gBuffet = clamp((Math.abs(p.gForce ?? 1) - 3) / 5.5, 0, 1) * clamp(speedFrac, 0, 1);
    const windAudible = p.cockpit ? 1.0 : distAtt * 0.65; // distAtt já inclui o cone

    this.windLowSrc.playbackRate.setTargetAtTime((0.75 + 0.55 * speedFrac) * doppler, t, 0.06);
    this.windLowFilter.frequency.setTargetAtTime(clamp((120 + p.speed * 1.4 + spoilerWind * 200) * doppler, 90, 1200), t, 0.1);
    this.windLowGain.gain.setTargetAtTime(clamp((windQ * 0.24 + aoaDrag * 0.14 + spoilerWind * 0.18 + gBuffet * gBuffet * 0.3) * windAudible, 0, 0.55), t, 0.1);

    this.windAirSrc.playbackRate.setTargetAtTime((0.8 + 0.6 * speedFrac) * doppler, t, 0.06);
    this.windAirFilter.frequency.setTargetAtTime(clamp((480 + p.speed * 4.5 + p.spoilerPos * 420) * doppler, 300, 3800), t, 0.1);
    this.windAirGain.gain.setTargetAtTime(clamp((windQ * 0.16 + gearWind * 0.11 + spoilerWind * 0.2 + gBuffet * 0.22) * windAudible, 0, 0.5), t, 0.1);

    // buffet aerodinâmico: dentro de nuvem densa / spoiler aberto / trem baixado em alta / alto AoA
    const buffetAmt = clamp((p.inCloud * 0.35 + spoilerWind * 0.5 + aoaDrag * 0.55 + gearWind * 0.3 + gBuffet * 0.85) * (p.cockpit ? 0.26 : 0.14 * distAtt), 0, 0.35);
    this.buffetGain.gain.setTargetAtTime(buffetAmt, t, 0.12);
    this.buffetFilter.frequency.setTargetAtTime(160 + p.inCloud * 240 + p.spoilerPos * 180 + gBuffet * 260, t, 0.12);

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
    const rollVol = p.cockpit ? Math.pow(rollFrac, 1.15) * 0.3 : 0;
    const jitter = 0.78 + Math.random() * 0.44; // irregularidade do terreno
    // rotação da roda (raio ~0,55 m) -> fundamental do tom de borracha
    const wheelHz = gs / (2 * Math.PI * 0.55);
    const toneHz = clamp(wheelHz * 14, 45, 950) * doppler; // harmônico da banda de rodagem
    this.rollTone1.frequency.setTargetAtTime(toneHz, t, 0.05);
    this.rollTone2.frequency.setTargetAtTime(toneHz * 2.02, t, 0.05);

    // ganhos/filtros por superfície (crossfade curto, sem clique)
    const cfg = ROLL_CFG[surf];
    const irregular = surf === "asphalt" ? 1 : jitter;
    this.rollPavedGain.gain.setTargetAtTime(rollVol * cfg.main * irregular, t, 0.08);
    this.rollPavedFilter.frequency.setTargetAtTime(cfg.mainF(gs) * doppler, t, 0.08);
    this.rollPavedFilter.Q.setTargetAtTime(cfg.mainQ, t, 0.08);
    this.rollPavedSrc.playbackRate.setTargetAtTime(clamp(0.85 + gs / 80, 0.85, 1.8) * doppler, t, 0.08);
    this.rollRoughGain.gain.setTargetAtTime(rollVol * cfg.rough * irregular, t, 0.06);
    this.rollRoughFilter.frequency.setTargetAtTime(cfg.roughF(gs) * doppler, t, 0.08);
    this.rollRoughSrc.playbackRate.setTargetAtTime(clamp(0.65 + gs / 65, 0.65, 1.9) * doppler, t, 0.06);
    this.rollToneGain.gain.setTargetAtTime(rollVol * cfg.tone, t, 0.07);
    this.rollGrainGain.gain.setTargetAtTime(rollVol * cfg.grain * irregular, t, 0.06);
    this.rollGrainFilter.frequency.setTargetAtTime(cfg.grainF * doppler, t, 0.08);
    this.rollGrainSrc.playbackRate.setTargetAtTime(clamp(0.9 + gs / 60, 0.9, 2.0) * doppler, t, 0.06);

    // clima ao redor do ouvinte (coerente com o visual/física do hangar):
    // chuva chiando (mais forte no cockpit/solo), granizo tiquetando,
    // vento ambiente subindo com o vento e a turbulência
    const rainK = clamp((p.rainMmH ?? 0) / 18, 0, 1);
    this.setP("rain", this.rainGain.gain, rainK * (p.cockpit ? 0.16 : 0.11), t, 0.25);
    this.setP("hail", this.hailGain.gain, clamp(p.hail ?? 0, 0, 1) * (p.cockpit ? 0.13 : 0.08), t, 0.2);
    const ambK = clamp((p.ambientWindMs ?? 0) / 26, 0, 1.3) + clamp(p.turbulence ?? 0, 0, 1) * 0.35;
    this.setP("ambWind", this.ambWindGain.gain, clamp(ambK * ambK * 0.34, 0, 0.5) * (p.cockpit ? 0.55 : 1), t, 0.3);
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

  /** Som mecânico: trem de pouso abrindo/fechando (bomba hidráulica + fluxo) */
  playGearMove(opening: boolean) {
    if (this.disposed) return;
    const t = this.ctx.currentTime;
    // motor hidráulico (zumbido crescente/decrescente de ~2.0s)
    const o = this.ctx.createOscillator();
    o.type = "triangle";
    o.frequency.setValueAtTime(opening ? 130 : 175, t);
    o.frequency.linearRampToValueAtTime(opening ? 185 : 140, t + 2.0);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.075, t + 0.15);
    g.gain.setValueAtTime(0.07, t + 1.8);
    g.gain.exponentialRampToValueAtTime(0.001, t + 2.3);
    const f = this.ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.value = 320;
    f.Q.value = 2;
    o.connect(f).connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 2.35);

    // sopro das portas do trem
    this.noiseBurst(0.65, 0.11, 520, "bandpass", 0.05);
  }

  /** Tranca mecânica ("CLUNK") quando o trem trava em cima ou embaixo */
  playGearLock() {
    if (this.disposed) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(115, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.16);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.26, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.2);
    this.noiseBurst(0.09, 0.14, 900, "bandpass");
  }

  /** Impacto das rodas + amortecedores + chiado curto de pneu na pista */
  playTouchdown(vyImpact: number, massKg: number, groundSpeed = 60, cockpit = true) {
    if (this.disposed) return;
    const t = this.ctx.currentTime;
    const sev = clamp(-vyImpact / 6.5, 0.2, 1.3);
    const massFactor = clamp(Math.log10(Math.max(500, massKg)) / 4.8, 0.55, 1.15);

    // thump grave dos amortecedores comprimindo
    const o = this.ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(88, t);
    o.frequency.exponentialRampToValueAtTime(32, t + 0.22);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.45 * sev * massFactor, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.28);

    // golpe estrutural
    this.noiseBurst(0.24, 0.34 * sev, 240, "lowpass");

    if (!cockpit) return; // fora: só o baque estrutural acima; chiado de pneu é do cockpit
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
    sg.gain.linearRampToValueAtTime(0.26 * clamp(sev, 0.35, 1) * clamp(groundSpeed / 70, 0.4, 1.1), t + 0.02);
    sg.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    sq.connect(sf).connect(sg).connect(this.master);
    sq.start(t);
    sq.stop(t + 0.26);
    // segundo chiado, um tiquinho depois (outro trem pegando), mais agudo e
    // proporcional à velocidade no toque — o "chirp" característico da borracha
    const chirpVol = 0.1 * clamp(groundSpeed / 75, 0.3, 1.15) * clamp(sev, 0.4, 1);
    this.noiseBurst(0.22, chirpVol, 2650, "bandpass", 0.07);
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
    const squealVol = 0.11 * clamp(groundSpeed / 70, 0.35, 1.1) * clamp(sev, 0.45, 1);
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
    const sev = clamp(severity, 0.1, 1);
    this.noiseBurst(0.35 + sev * 0.4, 0.25 + sev * 0.45, 190, "lowpass");
    this.noiseBurst(0.22, 0.12 + sev * 0.25, 750, "bandpass", 0.02);
    this.noiseBurst(0.5, 0.08 + sev * 0.16, 320, "bandpass", 0.09);
  }

  /** metal quebrando / peça se desprendendo: estalo + rangido descendente */
  playBreak() {
    if (this.disposed) return;
    const t = this.ctx.currentTime;
    this.noiseBurst(0.14, 0.34, 2100, "bandpass");
    this.noiseBurst(0.3, 0.2, 620, "bandpass", 0.05);
    const o = this.ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(420, t);
    o.frequency.exponentialRampToValueAtTime(95, t + 0.42);
    const f = this.ctx.createBiquadFilter();
    f.type = "bandpass"; f.frequency.value = 900; f.Q.value = 3;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    o.connect(f).connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.48);
  }

  /** splash de amerissagem/queda na água: jorro de ruído filtrado descendo */
  playSplash(intensity: number) {
    if (this.disposed) return;
    const k = clamp(intensity, 0.1, 1);
    this.noiseBurst(0.9 + k * 0.9, 0.3 + k * 0.45, 1400, "bandpass");
    this.noiseBurst(1.4 + k, 0.2 + k * 0.3, 520, "lowpass", 0.12);
    this.noiseBurst(0.5, 0.18 + k * 0.2, 2600, "highpass", 0.03);
  }

  playCannon(a10: boolean) {
    if (this.disposed) return;
    const t = this.ctx.currentTime;
    // impacto grave (o "baque" no peito)
    const o = this.ctx.createOscillator();
    o.type = a10 ? "sawtooth" : "triangle";
    o.frequency.setValueAtTime(a10 ? 62 : 118, t);
    o.frequency.exponentialRampToValueAtTime(a10 ? 38 : 52, t + (a10 ? 0.09 : 0.07));
    const og = this.ctx.createGain();
    og.gain.setValueAtTime(a10 ? 0.5 : 0.42, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + (a10 ? 0.11 : 0.09));
    const of = this.ctx.createBiquadFilter();
    of.type = "lowpass";
    of.frequency.value = a10 ? 420 : 700;
    o.connect(of).connect(og).connect(this.master);
    o.start(t);
    o.stop(t + 0.13);
    // estalo/rajada: ruído grave-médio; no A-10 mais longo e fechado (rosnado)
    this.noiseBurst(a10 ? 0.1 : 0.07, a10 ? 0.4 : 0.34, a10 ? 300 : 520, "lowpass");
    this.noiseBurst(0.035, a10 ? 0.12 : 0.2, 1900, "bandpass");
    if (a10) this.noiseBurst(0.08, 0.22, 150, "lowpass", 0.015); // corpo do brrrt
  }

  /** Atuador do spoiler (freio aerodinâmico) */
  playSpoiler(opening: boolean) {
    if (this.disposed) return;
    this.noiseBurst(0.32, 0.14, opening ? 620 : 420, "bandpass");
  }

  blip(freq: number, dur: number, vol = 0.12, type: OscillatorType = "square") {
    if (this.disposed || !this.takeVoice(0, dur)) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(vol, t);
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
    const vol = clamp(1.15 - distM / 6500, 0.12, 1) * 0.85;
    const cut = clamp(320 - distM * 0.035, 70, 320);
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
    const t = this.ctx.currentTime + Math.max(0, delaySec);
    const vol = clamp(1.25 - distM / 5200, 0.15, 1.15) * clamp(0.75 + (mach - 1) * 0.5, 0.75, 1.25);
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
    const vol = Math.min(0.95, size * 0.036) * clamp(1 - dist / 7000, 0.04, 1);
    this.noiseBurst(1.0 + size * 0.02, vol, Math.max(85, 320 - dist * 0.03), "lowpass", Math.min(6, dist / 343), 1);
  }

  squelch() {
    this.noiseBurst(0.12, 0.1, 2000, "bandpass");
  }

  dispose() {
    this.disposed = true;
    try {
      void this.ctx.close();
    } catch {
      /* noop */
    }
  }
}
