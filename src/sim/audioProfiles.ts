// Perfis de som por modelo/fabricante/turbina (Chris, 02/01/2027):
// jato grande, caça, turboélice e pistão NÃO soam igual. Cada perfil
// tem conjunto próprio de loops (amostras CC0/PD em
// public/audio/, licenças em public/audio/README.md) e timbre
// procedural próprio; o Laboratório de Áudio do hangar mostra/edita
// o perfil de cada aeronave e os ajustes valem em voo.

export type SoundProfileId = "fighter" | "attack" | "airliner" | "turboprop" | "piston";

export interface SoundProfileInfo {
  id: SoundProfileId;
  label: string;
  /** turbina/motor típico do perfil */
  engine: string;
  /** classe do manifesto de amostras (public/audio/engine) */
  classKey: string;
  /** multiplicadores de timbre do procedural (volume/pitch/brilho) */
  vol: number;
  pitch: number;
  bright: number;
}

export const SOUND_PROFILES: Record<SoundProfileId, SoundProfileInfo> = {
  fighter: {
    id: "fighter", label: "Caça (turbojato c/ pós-combustão)",
    engine: "F100/F414/AL-41 — assovio agudo, rugido cru, AB",
    classKey: "fighter", vol: 1.05, pitch: 1.06, bright: 1.15,
  },
  attack: {
    id: "attack", label: "Ataque (turbofan alto bypass militar)",
    engine: "TF34 (A-10) — assovio de fan dominante, grave contido",
    classKey: "attack", vol: 0.9, pitch: 0.94, bright: 1.25,
  },
  airliner: {
    id: "airliner", label: "Jato grande (turbofan civil)",
    engine: "CFM56/GE90 — ronco grave de fan, buzz-saw em alta",
    classKey: "airliner", vol: 1.0, pitch: 0.82, bright: 0.8,
  },
  turboprop: {
    id: "turboprop", label: "Turboélice",
    engine: "PT6/PW100 — hélice grave + assovio de turbina por cima",
    classKey: "turboprop", vol: 0.95, pitch: 0.9, bright: 0.95,
  },
  piston: {
    id: "piston", label: "Pistão (hélice)",
    engine: "Lycoming/Continental — batida de pistão, sem assovio",
    classKey: "piston", vol: 0.9, pitch: 1.0, bright: 0.85,
  },
};

export interface SpecLike {
  id: string;
  propeller: boolean;
  afterburner: boolean;
  mass: number;
  role?: string;
}

/** perfil padrão pela aeronave (o Laboratório pode trocar por aeronave) */
export function defaultProfileFor(spec: SpecLike): SoundProfileId {
  if (spec.id === "a10") return "attack";
  if (spec.propeller) return spec.mass > 3500 ? "turboprop" : "piston";
  if (spec.afterburner) return "fighter";
  if (spec.mass > 30000) return "airliner";
  return "attack";
}

// ---- Laboratório de Áudio: ajustes persistentes --------------------

export type AudioChannelId =
  | "engine" | "wind" | "roll" | "rain" | "ambient" | "chirp" | "impact"
  | "gear" | "canopy" | "actuators" | "tower" | "cannon" | "explosion"
  | "thunder" | "splash" | "break" | "alerts" | "radio" | "hail" | "avionics";

export interface AudioLabConfig {
  version: 1;
  /** volume geral 0..1.5 */
  master: number;
  /** volume por canal 0..1.5 */
  volume: Record<AudioChannelId, number>;
  /** pitch por canal 0.7..1.4 */
  pitch: Record<AudioChannelId, number>;
  /** largura do crossfade entre regimes do motor 0.2..2 (1 = padrão) */
  crossfade: number;
  /** amostra real ligada por canal (desligado = só sintetizado) */
  sampleOn: Record<AudioChannelId, boolean>;
  /** crossover procedural x arquivo por canal: 0 = só sintetizado,
   *  1 = só arquivo; padrão = mistura histórica de cada canal */
  sampleMix: Record<AudioChannelId, number>;
  /** perfil escolhido por aeronave (id -> perfil); ausente = padrão */
  profileByAircraft: Record<string, SoundProfileId>;
  /** ajuste fino por perfil */
  profileTuning: Record<SoundProfileId, { volume: number; pitch: number }>;
}

export const DEFAULT_AUDIO_LAB: AudioLabConfig = {
  version: 1,
  master: 1,
  volume: { engine: 1, wind: 1, roll: 1, rain: 1, ambient: 1, chirp: 1, impact: 1, gear: 1, canopy: 1, actuators: 1, tower: 1, cannon: 1, explosion: 1, thunder: 1, splash: 1, break: 1, alerts: 1, radio: 1, hail: 1, avionics: 1 },
  pitch: { engine: 1, wind: 1, roll: 1, rain: 1, ambient: 1, chirp: 1, impact: 1, gear: 1, canopy: 1, actuators: 1, tower: 1, cannon: 1, explosion: 1, thunder: 1, splash: 1, break: 1, alerts: 1, radio: 1, hail: 1, avionics: 1 },
  crossfade: 1,
  sampleOn: { engine: true, wind: true, roll: true, rain: true, ambient: true, chirp: true, impact: true, gear: true, canopy: true, actuators: true, tower: true, cannon: true, explosion: true, thunder: true, splash: true, break: true, alerts: true, radio: true, hail: true, avionics: true },
  // mistura histórica: motor amostra vira corpo (0,72), vento/rolagem
  // amostra por cima do procedural, chuva amostra domina, chirp/
  // impacto amostra somada ao sintetizado, ambiente sem arquivo CC0
  sampleMix: { engine: 0.72, wind: 0.55, roll: 0.6, rain: 0.7, ambient: 0.5, chirp: 0.6, impact: 0.6, gear: 0.6, canopy: 0.6, actuators: 0.6, tower: 0.6, cannon: 0.6, explosion: 0.6, thunder: 0.6, splash: 0.6, break: 0.6, alerts: 0.6, radio: 0.6, hail: 0.6, avionics: 0.6 },
  profileByAircraft: {},
  profileTuning: {
    fighter: { volume: 1, pitch: 1 },
    attack: { volume: 1, pitch: 1 },
    airliner: { volume: 1, pitch: 1 },
    turboprop: { volume: 1, pitch: 1 },
    piston: { volume: 1, pitch: 1 },
  },
};

const clampN = (v: unknown, a: number, b: number, dflt: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : dflt;

const CHANNELS: AudioChannelId[] = ["engine", "wind", "roll", "rain", "ambient", "chirp", "impact", "gear", "canopy", "actuators", "tower", "cannon", "explosion", "thunder", "splash", "break", "alerts", "radio", "hail", "avionics"];
const PROFILES: SoundProfileId[] = ["fighter", "attack", "airliner", "turboprop", "piston"];

/** saneia config vinda do localStorage/import (nunca quebra o voo) */
export function normalizeAudioLab(raw: unknown): AudioLabConfig {
  const d = DEFAULT_AUDIO_LAB;
  if (!raw || typeof raw !== "object") return structuredClone(d);
  const r = raw as Partial<AudioLabConfig>;
  const out = structuredClone(d);
  out.master = clampN(r.master, 0, 1.5, 1);
  out.crossfade = clampN(r.crossfade, 0.2, 2, 1);
  for (const ch of CHANNELS) {
    out.volume[ch] = clampN(r.volume?.[ch], 0, 1.5, 1);
    out.pitch[ch] = clampN(r.pitch?.[ch], 0.7, 1.4, 1);
    out.sampleOn[ch] = r.sampleOn?.[ch] !== false;
    out.sampleMix[ch] = clampN(r.sampleMix?.[ch], 0, 1, d.sampleMix[ch]);
  }
  if (r.profileByAircraft && typeof r.profileByAircraft === "object") {
    for (const [id, p] of Object.entries(r.profileByAircraft)) {
      if (PROFILES.includes(p as SoundProfileId)) out.profileByAircraft[id] = p as SoundProfileId;
    }
  }
  for (const p of PROFILES) {
    out.profileTuning[p] = {
      volume: clampN(r.profileTuning?.[p]?.volume, 0, 1.5, 1),
      pitch: clampN(r.profileTuning?.[p]?.pitch, 0.7, 1.4, 1),
    };
  }
  return out;
}

export const AUDIO_LAB_KEY = "sbvs-audio-lab";

// Cache da config do laboratório: loadAudioLab era chamado por aeronave
// por quadro no som externo (localStorage + JSON.parse + normalize com
// structuredClone a cada chamada). Agora lê uma vez e só invalida ao
// salvar (mesma aba) ou por evento storage (outra aba/tela do lab).
let audioLabCache: AudioLabConfig | null = null;
let audioLabCacheHooked = false;

export function loadAudioLab(): AudioLabConfig {
  if (audioLabCache) return audioLabCache;
  try {
    audioLabCache = normalizeAudioLab(JSON.parse(localStorage.getItem(AUDIO_LAB_KEY) ?? "null"));
  } catch {
    audioLabCache = structuredClone(DEFAULT_AUDIO_LAB);
  }
  if (!audioLabCacheHooked && typeof window !== "undefined") {
    audioLabCacheHooked = true;
    window.addEventListener("storage", (e) => {
      if (e.key === AUDIO_LAB_KEY) audioLabCache = null;
    });
  }
  return audioLabCache;
}

export function saveAudioLab(cfg: AudioLabConfig) {
  audioLabCache = cfg;
  try {
    localStorage.setItem(AUDIO_LAB_KEY, JSON.stringify(cfg));
    window.dispatchEvent(new Event("sbvs-audio-lab-changed"));
  } catch { /* storage bloqueado */ }
}

/** perfil efetivo da aeronave (escolha do Laboratório ou padrão) */
export function profileForAircraft(cfg: AudioLabConfig, spec: SpecLike): SoundProfileInfo {
  const id = cfg.profileByAircraft[spec.id] ?? defaultProfileFor(spec);
  return SOUND_PROFILES[id];
}

/** ganhos do crossover: equal-power, 0=só procedural, 1=só arquivo */
export function crossoverGains(mix: number): { procedural: number; sample: number } {
  const m = Math.min(1, Math.max(0, Number.isFinite(mix) ? mix : 0.5));
  return { procedural: Math.cos(m * Math.PI / 2), sample: Math.sin(m * Math.PI / 2) };
}

/**
 * Escala do crossover em voo, relativa à mistura histórica do canal:
 * no padrão devolve exatamente o comportamento de sempre (procedural
 * recuado em `histProc`, arquivo em 1); em 0 só procedural no nível
 * natural, em 1 só arquivo. Sem arquivo/sem amostra ligada, o
 * chamador usa procedural 1 / arquivo 0.
 */
export function crossoverScale(
  mix: number, defaultMix: number, histProc: number,
): { procedural: number; sample: number } {
  const m = Math.min(1, Math.max(0, Number.isFinite(mix) ? mix : defaultMix));
  const d = Math.min(0.99, Math.max(0.01, defaultMix));
  const sample = Math.sin(m * Math.PI / 2) / Math.sin(d * Math.PI / 2);
  const procedural = m <= d
    ? 1 + (histProc - 1) * (m / d)
    : histProc * Math.cos(m * Math.PI / 2) / Math.cos(d * Math.PI / 2);
  return { procedural, sample };
}
