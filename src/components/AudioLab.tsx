"use client";
// Laboratório de Áudio (Chris, 02/01/2027): tela própria (/audio),
// no espírito do Inspector de aeronaves — ouvir e ajustar os loops, volumes,
// crossfade, pitch, associar o perfil de som à aeronave e testar
// cada som. Ajustes persistem (localStorage), exportam/importam em
// JSON e valem em voo (FlightAudio lê a mesma config).
import { useEffect, useRef, useState } from "react";
import { Download, Play, RotateCcw, Square, Upload, Volume2 } from "lucide-react";
import type { AircraftSpec } from "@/sim/aircraft";
import {
  crossoverScale, DEFAULT_AUDIO_LAB, SOUND_PROFILES, loadAudioLab, normalizeAudioLab,
  profileForAircraft, saveAudioLab,
  type AudioChannelId, type AudioLabConfig,
} from "@/sim/audioProfiles";
import { sampleBytes } from "@/sim/sound";
import {
  exportCustomSamples, importCustomSamples, listCustomSamples,
  type CustomTarget,
} from "@/sim/customAudio";
import CustomAudioImport from "@/components/CustomAudioImport";

const CHANNELS: { id: AudioChannelId; label: string; file?: string }[] = [
  { id: "engine", label: "Motor (perfil da aeronave)" },
  { id: "wind", label: "Vento aerodinâmico", file: "/audio/env/wind.mp3.b64.txt" },
  { id: "roll", label: "Rolagem no solo", file: "/audio/env/roll.mp3.b64.txt" },
  { id: "rain", label: "Chuva", file: "/audio/env/rain.mp3.b64.txt" },
  { id: "ambient", label: "Ambiente (vento/turbulência)" },
  { id: "chirp", label: "Chirp do pneu no toque", file: "/audio/env/chirp.mp3.b64.txt" },
  { id: "impact", label: "Impacto no toque" },
  { id: "gear", label: "Trem de pouso (mover/travar)" },
  { id: "canopy", label: "Canopy (abrir/fechar + ambiente)" },
  { id: "actuators", label: "Atuadores (flap/spoiler/freio)" },
  { id: "tower", label: "Ambiente de torre" },
  { id: "cannon", label: "Canhão" },
  { id: "explosion", label: "Explosão / boom sônico" },
  { id: "thunder", label: "Trovão" },
  { id: "splash", label: "Splash (água)" },
  { id: "break", label: "Metal quebrando" },
  { id: "alerts", label: "Alertas (bips)" },
  { id: "radio", label: "Rádio (squelch)" },
  { id: "hail", label: "Granizo" },
  { id: "avionics", label: "Aviônica (zumbido 400 Hz)" },
];
/** alvo do corte próprio que alimenta o canal (motor é por perfil) */
const LOOP_CHANNELS = new Set(["wind", "roll", "rain", "ambient", "canopy", "tower", "hail", "avionics"]);
const customTargetFor = (ch: AudioChannelId): CustomTarget | null =>
  ch === "engine" ? null
    : LOOP_CHANNELS.has(ch) ? `env:${ch}` : `event:${ch}`;

function Slider({ label, value, min, max, step, fmt, onChange }: {
  label: string; value: number; min: number; max: number; step: number;
  fmt: (v: number) => string; onChange: (v: number) => void;
}) {
  return (
    <label className="block">
      <span className="flex items-center justify-between text-[10px] font-bold tracking-wider text-slate-400">
        <span>{label}</span><span className="font-mono text-amber-300">{fmt(value)}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-amber-400" aria-label={label} />
    </label>
  );
}

export default function AudioLab({ spec }: { spec: AircraftSpec }) {
  const [cfg, setCfg] = useState<AudioLabConfig>(() => loadAudioLab());
  const [playing, setPlaying] = useState<string | null>(null);
  const [n1, setN1] = useState(0.25);
  const [ab, setAb] = useState(false);
  const ctxRef = useRef<AudioContext | null>(null);
  const nodesRef = useRef<{ src: AudioBufferSourceNode; gain: GainNode; kind: string; ch?: AudioChannelId }[]>([]);
  const bufCache = useRef(new Map<string, AudioBuffer>());
  const fileRef = useRef<HTMLInputElement>(null);

  const profile = profileForAircraft(cfg, spec);
  const update = (next: AudioLabConfig) => { setCfg(next); saveAudioLab(next); };
  const patch = (p: Partial<AudioLabConfig>) => update({ ...cfg, ...p });

  const stopAll = () => {
    for (const n of nodesRef.current) {
      try { n.src.stop(); } catch { /* já parado */ }
      n.src.disconnect(); n.gain.disconnect();
    }
    nodesRef.current = [];
    setPlaying(null);
  };
  useEffect(() => stopAll, [spec.id]); // troca de aeronave para a prévia
  useEffect(() => () => stopAll(), []);

  const ctx = () => {
    if (!ctxRef.current) ctxRef.current = new AudioContext();
    void ctxRef.current.resume();
    return ctxRef.current;
  };
  const loadBuf = async (file: string): Promise<AudioBuffer> => {
    const hit = bufCache.current.get(file);
    if (hit) return hit;
    const r = await fetch(file);
    const buf = await ctx().decodeAudioData(sampleBytes(await r.arrayBuffer(), file));
    bufCache.current.set(file, buf);
    return buf;
  };
  const playLoop = async (kind: string, file: string, gain: number, rate: number, loop = true) => {
    const c = ctx();
    const buf = await loadBuf(file);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    src.playbackRate.value = rate;
    const g = c.createGain();
    g.gain.value = gain;
    src.connect(g).connect(c.destination);
    src.start(0, loop ? Math.random() * buf.duration : 0);
    nodesRef.current.push({ src, gain: g, kind });
    if (!loop) src.onended = () => setPlaying((p) => (p === kind ? null : p));
  };

  // prévia do motor: idle/militar/AB do perfil com crossfade pelo N1
  const playEngine = async () => {
    if (playing === "engine") { stopAll(); return; }
    stopAll();
    setPlaying("engine");
    playProcedural("engine");
    const base = `/audio/engine/${profile.classKey}`;
    await playLoop("idle", `${base}-idle.mp3.b64.txt`, 0, 1);
    await playLoop("military", `${base}-military.mp3.b64.txt`, 0, 1);
    if (profile.id === "fighter") {
      try { await playLoop("ab", `${base}-ab.mp3.b64.txt`, 0, 1); } catch { /* sem AB */ }
    }
  };
  useEffect(() => {
    if (playing !== "engine") return;
    const w = cfg.crossfade;
    const smooth = (a: number, b: number, x: number) => {
      const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const abW = ab ? smooth(0.935 - 0.055 * w, 0.935 + 0.055 * w, n1) : 0;
    const milW = smooth(0.6 - 0.26 * w, 0.6 + 0.26 * w, n1) * (1 - abW);
    const weights: Record<string, number> = { idle: Math.max(0, 1 - milW - abW), military: milW, ab: abW };
    const vol = 0.5 * cfg.master * cfg.volume.engine * profile.vol
      * cfg.profileTuning[profile.id].volume;
    const rate = (0.72 + 0.5 * n1) * cfg.pitch.engine * profile.pitch
      * cfg.profileTuning[profile.id].pitch;
    const mix = cfg.sampleOn.engine
      ? crossoverScale(cfg.sampleMix.engine, DEFAULT_AUDIO_LAB.sampleMix.engine, 0.38)
      : { procedural: 1, sample: 0 };
    for (const n of nodesRef.current) {
      if (n.kind === "proc") {
        n.gain.gain.setTargetAtTime(vol * 0.7 * mix.procedural * (0.3 + 0.7 * n1), ctx().currentTime, 0.08);
        n.src.playbackRate.setTargetAtTime(rate, ctx().currentTime, 0.05);
        continue;
      }
      n.gain.gain.setTargetAtTime((weights[n.kind] ?? 0) * vol * mix.sample, ctx().currentTime, 0.08);
      n.src.playbackRate.setTargetAtTime(rate, ctx().currentTime, 0.05);
    }
  }, [playing, n1, ab, cfg, profile]);

  // camada procedural da prévia do crossover (ruído filtrado por canal;
  // chirp/impacto viram one-shot sintetizado, como em voo)
  const playProcedural = (ch: AudioChannelId) => {
    const c = ctx();
    const len = c.sampleRate * 2;
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.04 * w) / 1.04;
      d[i] = ["rain", "chirp", "hail", "splash", "break"].includes(ch) ? w * 0.5 : last * 3;
    }
    const src = c.createBufferSource();
    src.buffer = buf;
    const oneShot = !LOOP_CHANNELS.has(ch);
    src.loop = !oneShot;
    const f = c.createBiquadFilter();
    const cfgF: Record<AudioChannelId, [BiquadFilterType, number]> = {
      engine: ["bandpass", 700], wind: ["lowpass", 520], roll: ["lowpass", 320],
      rain: ["highpass", 1400], ambient: ["lowpass", 420],
      chirp: ["bandpass", 2200], impact: ["lowpass", 220],
      gear: ["bandpass", 320], canopy: ["bandpass", 900], actuators: ["bandpass", 950],
      tower: ["lowpass", 300], cannon: ["lowpass", 420], explosion: ["lowpass", 160],
      thunder: ["lowpass", 220], splash: ["bandpass", 1200], break: ["bandpass", 1400],
      alerts: ["bandpass", 1200], radio: ["bandpass", 2000], hail: ["highpass", 3400],
      avionics: ["bandpass", 400],
    };
    [f.type, f.frequency.value] = cfgF[ch];
    const g = c.createGain();
    g.gain.value = 0;
    src.connect(f).connect(g).connect(c.destination);
    src.start();
    if (oneShot) src.stop(c.currentTime + 0.8);
    nodesRef.current.push({ src, gain: g, kind: "proc", ch });
  };

  const playChannel = async (ch: AudioChannelId, file?: string) => {
    if (playing === ch) { stopAll(); return; }
    stopAll();
    setPlaying(ch);
    playProcedural(ch);
    // arquivo: corte próprio do canal vence a amostra CC0
    const target = customTargetFor(ch);
    const custom = target
      ? (await listCustomSamples()).find((x) => x.meta.target === target)
      : undefined;
    if (custom) {
      const c = ctx();
      const buf = await c.decodeAudioData(await custom.blob.arrayBuffer());
      const src = c.createBufferSource();
      src.buffer = buf;
      src.loop = LOOP_CHANNELS.has(ch);
      src.playbackRate.value = cfg.pitch[ch];
      const g = c.createGain(); g.gain.value = 0;
      src.connect(g).connect(c.destination);
      src.start();
      nodesRef.current.push({ src, gain: g, kind: "sample", ch });
    } else if (file) {
      await playLoop("sample", file, 0, cfg.pitch[ch], LOOP_CHANNELS.has(ch));
      const n = nodesRef.current[nodesRef.current.length - 1];
      if (n) n.ch = ch;
    }
  };

  // crossover ao vivo na prévia: mexer no slider mistura na hora
  useEffect(() => {
    if (!playing) return;
    const c = ctx();
    for (const n of nodesRef.current) {
      if (!n.ch || n.ch === "engine") continue;
      const hist = n.ch === "wind" ? 0.55 : n.ch === "rain" ? 0.4 : 1;
      const mix = cfg.sampleOn[n.ch]
        ? crossoverScale(cfg.sampleMix[n.ch], DEFAULT_AUDIO_LAB.sampleMix[n.ch], hist)
        : { procedural: 1, sample: 0 };
      const base = 0.45 * cfg.master * cfg.volume[n.ch];
      n.gain.gain.setTargetAtTime(
        n.kind === "sample" ? base * mix.sample : base * 0.7 * mix.procedural,
        c.currentTime, 0.05);
    }
  }, [cfg, playing]);

  const exportCfg = async () => {
    // decisão: o JSON leva os cortes próprios junto (base64), p/ portar
    const payload = { ...cfg, customSamples: await exportCustomSamples() };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "sbvs-audio-lab.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const importCfg = async (f: File) => {
    try {
      const raw = JSON.parse(await f.text()) as { customSamples?: unknown };
      update(normalizeAudioLab(raw));
      await importCustomSamples(raw.customSamples);
    } catch { /* arquivo inválido */ }
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 md:p-5">
      <p className="text-[11px] leading-4 text-slate-500">
        {spec.short}: perfil <b className="text-slate-300">{profile.label}</b> — {profile.engine}.
        Loops reais CC0 + sintetizado; ajustes valem em voo.
      </p>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {/* perfil por aeronave */}
          <div>
            <div className="mb-1 text-[10px] font-bold tracking-widest text-slate-400">
              PERFIL DE SOM — {spec.short}
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {(Object.values(SOUND_PROFILES)).map((p) => (
                <button key={p.id}
                  onClick={() => patch({ profileByAircraft: { ...cfg.profileByAircraft, [spec.id]: p.id } })}
                  className={`rounded-lg border px-2 py-1.5 text-left text-[9px] font-bold ${profile.id === p.id ? "border-amber-400/70 bg-amber-400/10 text-amber-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                  {p.label}
                </button>
              ))}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <Slider label={`VOLUME DO PERFIL`} value={cfg.profileTuning[profile.id].volume}
                min={0} max={1.5} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`}
                onChange={(v) => patch({ profileTuning: { ...cfg.profileTuning, [profile.id]: { ...cfg.profileTuning[profile.id], volume: v } } })} />
              <Slider label="PITCH DO PERFIL" value={cfg.profileTuning[profile.id].pitch}
                min={0.7} max={1.4} step={0.01} fmt={(v) => v.toFixed(2)}
                onChange={(v) => patch({ profileTuning: { ...cfg.profileTuning, [profile.id]: { ...cfg.profileTuning[profile.id], pitch: v } } })} />
            </div>
          </div>

          {/* teste do motor com N1 */}
          <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5">
            <div className="flex items-center gap-2">
              <button onClick={() => void playEngine()}
                className="flex items-center gap-1.5 rounded bg-amber-500/90 px-2.5 py-1.5 text-[10px] font-black tracking-wider text-slate-950 hover:bg-amber-400">
                {playing === "engine" ? <Square size={11} /> : <Play size={11} />}
                {playing === "engine" ? "PARAR" : "TESTAR MOTOR"}
              </button>
              <label className="flex items-center gap-1 text-[10px] font-bold text-slate-400">
                <input type="checkbox" checked={ab} onChange={(e) => setAb(e.target.checked)}
                  className="accent-amber-400" /> PÓS-COMBUSTÃO
              </label>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <Slider label="N1 (MANETE)" value={n1} min={0.05} max={1} step={0.01}
                fmt={(v) => `${Math.round(v * 100)}%`} onChange={setN1} />
              <Slider label="CROSSFADE IDLE↔MILITAR↔AB" value={cfg.crossfade}
                min={0.2} max={2} step={0.05} fmt={(v) => v.toFixed(2)}
                onChange={(v) => patch({ crossfade: v })} />
            </div>
          </div>

          {/* canais */}
          <Slider label="VOLUME GERAL" value={cfg.master} min={0} max={1.5} step={0.01}
            fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patch({ master: v })} />
          {CHANNELS.map((ch) => (
            <div key={ch.id} className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-slate-300">
                  <Volume2 size={11} className="text-amber-300" /> {ch.label}
                </span>
                <span className="flex items-center gap-2">
                  <label className="flex items-center gap-1 text-[9px] font-bold text-slate-500" title="Amostra real ligada; desligado = só sintetizado">
                    <input type="checkbox" checked={cfg.sampleOn[ch.id]}
                      onChange={(e) => patch({ sampleOn: { ...cfg.sampleOn, [ch.id]: e.target.checked } })}
                      className="accent-amber-400" /> AMOSTRA
                  </label>
                  {ch.id !== "engine" && (
                    <button onClick={() => void playChannel(ch.id, ch.file)}
                      className="flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[9px] font-black tracking-wider text-amber-300 hover:bg-slate-700">
                      {playing === ch.id ? <Square size={10} /> : <Play size={10} />}
                      {playing === ch.id ? "PARAR" : "OUVIR"}
                    </button>
                  )}
                </span>
              </div>
              <div className="mt-1.5">
                <Slider label="CROSSOVER: SINTETIZADO ⟷ ARQUIVO" value={cfg.sampleMix[ch.id]}
                  min={0} max={1} step={0.01}
                  fmt={(v) => v <= 0.01 ? "só sintetizado" : v >= 0.99 ? "só arquivo" : `${Math.round((1 - v) * 100)}% sint · ${Math.round(v * 100)}% arq`}
                  onChange={(v) => patch({ sampleMix: { ...cfg.sampleMix, [ch.id]: v } })} />
              </div>
              <div className="mt-1.5 grid grid-cols-2 gap-3">
                <Slider label="VOLUME" value={cfg.volume[ch.id]} min={0} max={1.5} step={0.01}
                  fmt={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => patch({ volume: { ...cfg.volume, [ch.id]: v } })} />
                <Slider label="PITCH" value={cfg.pitch[ch.id]} min={0.7} max={1.4} step={0.01}
                  fmt={(v) => v.toFixed(2)}
                  onChange={(v) => patch({ pitch: { ...cfg.pitch, [ch.id]: v } })} />
              </div>
            </div>
          ))}

          <CustomAudioImport profile={profile.id} aircraftId={spec.id} aircraftShort={spec.short} />
          <div className="flex flex-wrap gap-1.5 md:col-span-2">
            <button onClick={() => void exportCfg()} className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[9px] font-bold tracking-wider text-slate-300 hover:border-amber-500/60">
              <Download size={11} /> EXPORTAR CONFIG
            </button>
            <button onClick={() => fileRef.current?.click()} className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[9px] font-bold tracking-wider text-slate-300 hover:border-amber-500/60">
              <Upload size={11} /> IMPORTAR
            </button>
            <input ref={fileRef} type="file" accept="application/json" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void importCfg(f); }} />
            <button onClick={() => update(structuredClone(DEFAULT_AUDIO_LAB))}
              className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[9px] font-bold tracking-wider text-slate-300 hover:border-red-500/60">
              <RotateCcw size={11} /> PADRÃO
            </button>
          </div>
          <p className="text-[9px] leading-3.5 text-slate-600 md:col-span-2">
            Amostras CC0 (Freesound) — fontes/licenças em public/audio/README.md.
            Partida/corte, granizo, reverso e impacto seguem sintetizados.
          </p>
        </div>
    </section>
  );
}
