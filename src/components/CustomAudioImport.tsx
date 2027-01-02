"use client";
// Importar áudio próprio (Chris, 02/01/2027): arquivo do computador,
// waveform desenhada, arrastar início/fim do loop (+ campos numéricos),
// ouvir o loop com crossfade ajustável, cortar e associar a canal/
// evento/perfil. O corte (WAV c/ crossfade assado) fica no IndexedDB
// e vale em voo; apagar restaura a amostra CC0/procedural.
import { useCallback, useEffect, useRef, useState } from "react";
import { History, Play, RotateCcw, Scissors, Square, Trash2, Upload, X } from "lucide-react";
import {
  MAX_IMPORT_BYTES, MAX_LOOP_SEC, channelKeyForTarget, clampSelection,
  deleteAudioVersion, deleteCustomSample, encodeWav, listAudioVersions,
  listCustomSamples, renderLoopChannels, restoreAudioVersion,
  saveAudioVersion, saveCustomSample, waveformPeaks,
  type AudioVersionEntry, type CustomSampleMeta, type CustomTarget,
} from "@/sim/customAudio";
import { getAdminToken, setAdminToken } from "@/lib/aircraft/catalog/client";
import { SOUND_PROFILES, type SoundProfileId } from "@/sim/audioProfiles";

const TARGETS = (profile: SoundProfileId): { id: CustomTarget; label: string }[] => [
  { id: `engine:${profile}:idle`, label: `Motor ${SOUND_PROFILES[profile].label} — idle` },
  { id: `engine:${profile}:military`, label: `Motor ${SOUND_PROFILES[profile].label} — militar` },
  { id: `engine:${profile}:ab`, label: `Motor ${SOUND_PROFILES[profile].label} — pós-combustão` },
  { id: "env:wind", label: "Vento aerodinâmico" },
  { id: "env:roll", label: "Rolagem no solo" },
  { id: "env:rain", label: "Chuva" },
  { id: "env:ambient", label: "Ambiente (vento/turbulência)" },
  { id: "event:chirp", label: "Chirp do pneu no toque" },
  { id: "event:impact", label: "Impacto no toque" },
  { id: "event:gear", label: "Trem de pouso" },
  { id: "env:canopy", label: "Canopy (ambiente aberto)" },
  { id: "event:canopy", label: "Canopy (abrir/fechar)" },
  { id: "event:actuators", label: "Atuadores (flap/spoiler)" },
  { id: "env:tower", label: "Ambiente de torre" },
  { id: "event:cannon", label: "Canhão" },
  { id: "event:explosion", label: "Explosão" },
  { id: "event:thunder", label: "Trovão" },
  { id: "event:splash", label: "Splash" },
  { id: "event:break", label: "Metal quebrando" },
  { id: "event:alerts", label: "Alertas" },
  { id: "event:radio", label: "Rádio (squelch)" },
  { id: "env:hail", label: "Granizo" },
  { id: "env:avionics", label: "Aviônica" },
];

export default function CustomAudioImport({ profile, aircraftId, aircraftShort }: {
  profile: SoundProfileId; aircraftId: string; aircraftShort: string;
}) {
  const [name, setName] = useState("");
  const [buf, setBuf] = useState<AudioBuffer | null>(null);
  const [sel, setSel] = useState({ start: 0, end: 0 });
  const [fade, setFade] = useState(0.5);
  const [target, setTarget] = useState<CustomTarget>(`engine:${profile}:idle`);
  const [playing, setPlaying] = useState(false);
  const [msg, setMsg] = useState("");
  const [saved, setSaved] = useState<CustomSampleMeta[]>([]);
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<AudioVersionEntry[]>([]);
  const [histMsg, setHistMsg] = useState("");
  const [token, setToken] = useState(() => getAdminToken());
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const srcRef = useRef<AudioBufferSourceNode | null>(null);
  const dragRef = useRef<"start" | "end" | "new" | null>(null);

  const refresh = useCallback(async () => {
    setSaved((await listCustomSamples()).map((s) => s.meta));
    try { setHistory(await listAudioVersions(aircraftId)); }
    catch { setHistory([]); }
  }, [aircraftId]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { setTarget(`engine:${profile}:idle`); }, [profile]);

  const ctx = () => {
    if (!ctxRef.current) ctxRef.current = new AudioContext();
    void ctxRef.current.resume();
    return ctxRef.current;
  };
  const stop = useCallback(() => {
    try { srcRef.current?.stop(); } catch { /* já parado */ }
    srcRef.current?.disconnect();
    srcRef.current = null;
    setPlaying(false);
  }, []);
  useEffect(() => stop, [stop]);

  const onFile = async (f: File) => {
    stop();
    if (f.size > MAX_IMPORT_BYTES) {
      setMsg(`Arquivo grande demais (${(f.size / 1048576).toFixed(1)} MB; teto ${MAX_IMPORT_BYTES / 1048576} MB).`);
      return;
    }
    try {
      const decoded = await ctx().decodeAudioData(await f.arrayBuffer());
      setBuf(decoded);
      setName(f.name);
      setSel(clampSelection(0, Math.min(decoded.duration, 10), decoded.duration));
      setMsg(`${f.name}: ${decoded.duration.toFixed(2)} s, ${decoded.numberOfChannels} canal(is), ${decoded.sampleRate} Hz. Arraste na waveform para marcar o loop.`);
      setOpen(true); // waveform abre em modal
    } catch {
      setMsg("Não consegui decodificar esse arquivo (mp3/wav/ogg que o navegador lê).");
    }
  };

  // waveform + seleção desenhadas no canvas
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !buf) return;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext("2d");
    if (!g) return;
    g.scale(dpr, dpr);
    g.fillStyle = "#020617"; g.fillRect(0, 0, w, h);
    const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
    const peaks = waveformPeaks(chans, w);
    const x0 = (sel.start / buf.duration) * w;
    const x1 = (sel.end / buf.duration) * w;
    g.fillStyle = "rgba(245,158,11,0.14)"; g.fillRect(x0, 0, x1 - x0, h);
    peaks.forEach((p, x) => {
      g.fillStyle = x >= x0 && x <= x1 ? "#fbbf24" : "#475569";
      const y0 = (1 - p.max) * h / 2, y1 = (1 - p.min) * h / 2;
      g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
    });
    g.fillStyle = "#f59e0b";
    g.fillRect(x0 - 1, 0, 2, h); g.fillRect(x1 - 1, 0, 2, h);
  }, [buf, sel, open]);

  const timeAt = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return buf ? ((e.clientX - r.left) / r.width) * buf.duration : 0;
  };
  const onDown = (e: React.PointerEvent) => {
    if (!buf) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const t = timeAt(e);
    const near = Math.max(0.15, buf.duration * 0.02);
    dragRef.current = Math.abs(t - sel.start) < near ? "start"
      : Math.abs(t - sel.end) < near ? "end" : "new";
    if (dragRef.current === "new") setSel(clampSelection(t, t + 0.1, buf.duration));
  };
  const onMove = (e: React.PointerEvent) => {
    if (!buf || !dragRef.current) return;
    const t = timeAt(e);
    setSel((s) => dragRef.current === "start"
      ? clampSelection(Math.min(t, s.end - 0.05), s.end, buf.duration)
      : clampSelection(s.start, Math.max(t, s.start + 0.05), buf.duration));
  };

  const rendered = () => {
    if (!buf) return null;
    const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
    const loop = renderLoopChannels(chans, buf.sampleRate, sel.start, sel.end, fade);
    const out = ctx().createBuffer(loop.length, loop[0].length, buf.sampleRate);
    loop.forEach((ch, i) => out.copyToChannel(ch as Float32Array<ArrayBuffer>, i));
    return out;
  };
  const playLoop = () => {
    if (playing) { stop(); return; }
    const out = rendered();
    if (!out) return;
    const src = ctx().createBufferSource();
    src.buffer = out; src.loop = true;
    const g = ctx().createGain(); g.gain.value = 0.6;
    src.connect(g).connect(ctx().destination);
    src.start();
    srcRef.current = src;
    setPlaying(true);
  };
  // mudou marca/crossfade ouvindo: reinicia a prévia com o corte novo
  useEffect(() => { if (playing) { stop(); } }, [sel, fade]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!buf) return;
    const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
    const loop = renderLoopChannels(chans, buf.sampleRate, sel.start, sel.end, fade);
    const wav = encodeWav(loop, buf.sampleRate);
    const meta: CustomSampleMeta = {
      target, name: name || "áudio próprio",
      startSec: sel.start, endSec: sel.end, crossfadeSec: fade,
      loopSec: loop[0].length / buf.sampleRate,
      bytes: wav.byteLength, updatedAt: Date.now(),
    };
    try {
      await saveCustomSample(meta, wav);
    } catch {
      setMsg("Não consegui guardar no IndexedDB (espaço do navegador?). Trecho menor ajuda.");
      return;
    }
    // som aprovado p/ a aeronave: nova versão no banco (histórico)
    try {
      setAdminToken(token.trim());
      const entry = await saveAudioVersion(aircraftId, channelKeyForTarget(target),
        meta.name, { ...meta }, wav, token.trim());
      setMsg(`Som aprovado salvo p/ ${aircraftShort} (${TARGETS(profile).find((t) => t.id === target)?.label ?? target}): versão #${entry.id} ativa no banco, loop de ${meta.loopSec.toFixed(2)} s. Vale em voo.`);
    } catch (e) {
      setMsg(`Corte guardado neste navegador e valendo em voo, mas o banco recusou: ${e instanceof Error ? e.message : "erro"}. Confira o token admin abaixo.`);
    }
    await refresh();
  };

  const num = (label: string, v: number, set: (n: number) => void) => (
    <label className="flex items-center gap-1 text-[10px] font-bold text-slate-400">
      {label}
      <input type="number" step={0.01} min={0} value={Number(v.toFixed(2))}
        onChange={(e) => set(Number(e.target.value))}
        className="w-20 rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono text-[11px] text-amber-200 outline-none focus:border-amber-500/60"
        aria-label={label} /> s
    </label>
  );

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5 md:col-span-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[10px] font-bold tracking-widest text-slate-300">
          IMPORTAR ÁUDIO PRÓPRIO — CORTAR LOOP
        </span>
        <button onClick={() => fileRef.current?.click()}
          className="flex items-center gap-1 rounded bg-amber-500/90 px-2.5 py-1.5 text-[10px] font-black tracking-wider text-slate-950 hover:bg-amber-400">
          <Upload size={11} /> ESCOLHER ARQUIVO
        </button>
        <input ref={fileRef} type="file" accept="audio/*,.mp3,.wav,.ogg" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ""; }} />
        {buf && (
          <button onClick={() => setOpen(true)}
            className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[10px] font-bold tracking-wider text-slate-300 hover:border-amber-500/60">
            ABRIR WAVEFORM — {name}
          </button>
        )}
        <span className="text-[9px] text-slate-500">
          mp3/wav/ogg até {MAX_IMPORT_BYTES / 1048576} MB · loop até {MAX_LOOP_SEC} s · aprovado salva no banco p/ {aircraftShort}
        </span>
      </div>
      {buf && open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3"
          role="dialog" aria-modal="true" aria-label="Waveform do áudio importado"
          onClick={() => { stop(); setOpen(false); }}>
          <div className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-950 p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-black tracking-widest text-slate-200">
                WAVEFORM — {name}
              </span>
              <button onClick={() => { stop(); setOpen(false); }}
                className="ml-auto rounded border border-slate-700 p-1 text-slate-300 hover:border-amber-500/60"
                aria-label="Fechar waveform">
                <X size={13} />
              </button>
            </div>
          <canvas ref={canvasRef}
            className="mt-2 h-28 w-full cursor-ew-resize touch-none rounded border border-slate-800"
            onPointerDown={onDown} onPointerMove={onMove}
            onPointerUp={() => { dragRef.current = null; }}
            aria-label="Waveform: arraste para marcar início e fim do loop" />
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {num("INÍCIO", sel.start, (n) => setSel(clampSelection(n, sel.end, buf.duration)))}
            {num("FIM", sel.end, (n) => setSel(clampSelection(sel.start, n, buf.duration)))}
            <span className="font-mono text-[10px] text-slate-400">
              trecho {(sel.end - sel.start).toFixed(2)} s
            </span>
            <label className="flex items-center gap-2 text-[10px] font-bold text-slate-400">
              CROSSFADE DO LOOP
              <input type="range" min={0} max={2} step={0.05} value={fade}
                onChange={(e) => setFade(Number(e.target.value))}
                className="w-28 accent-amber-400" aria-label="Crossfade do loop" />
              <span className="font-mono text-amber-300">{fade.toFixed(2)} s</span>
            </label>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button onClick={playLoop}
              className="flex items-center gap-1 rounded bg-slate-800 px-2.5 py-1.5 text-[10px] font-black tracking-wider text-amber-300 hover:bg-slate-700">
              {playing ? <Square size={11} /> : <Play size={11} />}
              {playing ? "PARAR" : "OUVIR LOOP"}
            </button>
            <label className="flex items-center gap-1 text-[10px] font-bold text-slate-400">
              ASSOCIAR A
              <select value={target} onChange={(e) => setTarget(e.target.value as CustomTarget)}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] font-bold text-amber-200 outline-none focus:border-amber-500/60"
                aria-label="Associar corte a canal, evento ou perfil">
                {TARGETS(profile).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </label>
            <button onClick={() => void save()}
              className="flex items-center gap-1 rounded bg-amber-500/90 px-2.5 py-1.5 text-[10px] font-black tracking-wider text-slate-950 hover:bg-amber-400">
              <Scissors size={11} /> APROVAR E SALVAR P/ {aircraftShort}
            </button>
          </div>
          {msg && <p className="mt-2 text-[10px] leading-4 text-slate-400">{msg}</p>}
          </div>
        </div>
      )}
      {msg && <p className="mt-2 text-[10px] leading-4 text-slate-400">{msg}</p>}
      {saved.length > 0 && (
        <ul className="mt-2 space-y-1">
          {saved.map((m) => (
            <li key={m.target} className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
              <span className="font-bold text-slate-300">{m.target}</span>
              <span>{m.name} · loop {m.loopSec.toFixed(2)} s · {(m.bytes / 1024).toFixed(0)} KB</span>
              <button onClick={() => void deleteCustomSample(m.target).then(refresh)}
                className="flex items-center gap-1 rounded border border-slate-700 px-1.5 py-0.5 text-[9px] font-bold text-slate-300 hover:border-red-500/60"
                aria-label={`Apagar corte ${m.target}`}>
                <Trash2 size={10} /> APAGAR
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* histórico no banco por aeronave/canal (espírito Inspector) */}
      <div className="mt-3 border-t border-slate-800 pt-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-[10px] font-bold tracking-widest text-slate-300">
            <History size={11} className="text-amber-300" />
            HISTÓRICO DE SONS — {aircraftShort} (BANCO)
          </span>
          <label className="ml-auto flex items-center gap-1 text-[9px] font-bold text-slate-500">
            TOKEN ADMIN
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)}
              placeholder="mesmo do catálogo"
              className="w-36 rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono text-[10px] text-slate-200 outline-none focus:border-amber-500/60"
              aria-label="Token de administração do catálogo" />
          </label>
        </div>
        {history.length === 0 && (
          <p className="mt-1 text-[10px] text-slate-500">
            Nenhuma versão no banco p/ esta aeronave ainda — aprove um corte acima.
          </p>
        )}
        <ul className="mt-1.5 max-h-56 space-y-1 overflow-y-auto">
          {history.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
              <span className={`rounded px-1.5 py-0.5 font-black ${v.active ? "bg-amber-400/15 text-amber-200" : "bg-slate-800 text-slate-500"}`}>
                {v.active ? "ATIVA" : "anterior"}
              </span>
              <span className="font-bold text-slate-300">#{v.id} · {v.channel}</span>
              <span>{v.name} · {(v.bytes / 1024).toFixed(0)} KB
                {v.restoredFrom ? ` · reativada de #${v.restoredFrom}` : ""}
                {" · "}{new Date(v.createdAt).toLocaleString("pt-BR")}
              </span>
              {!v.active && (
                <button onClick={() => void (async () => {
                  try {
                    setAdminToken(token.trim());
                    const e = await restoreAudioVersion(v.id, token.trim());
                    setHistMsg(`Versão #${v.id} reativada como nova versão #${e.id} (histórico intacto). Vale em voo.`);
                  } catch (err) { setHistMsg(err instanceof Error ? err.message : "erro ao reativar"); }
                  await refresh();
                })()}
                  className="flex items-center gap-1 rounded border border-slate-700 px-1.5 py-0.5 text-[9px] font-bold text-slate-300 hover:border-amber-500/60">
                  <RotateCcw size={10} /> REATIVAR
                </button>
              )}
              <button onClick={() => void (async () => {
                try {
                  setAdminToken(token.trim());
                  await deleteAudioVersion(v.id, token.trim());
                  setHistMsg(`Versão #${v.id} apagada do banco.`);
                } catch (err) { setHistMsg(err instanceof Error ? err.message : "erro ao apagar"); }
                await refresh();
              })()}
                className="flex items-center gap-1 rounded border border-slate-700 px-1.5 py-0.5 text-[9px] font-bold text-slate-300 hover:border-red-500/60"
                aria-label={`Apagar versão ${v.id}`}>
                <Trash2 size={10} /> APAGAR
              </button>
            </li>
          ))}
        </ul>
        {histMsg && <p className="mt-1 text-[10px] text-slate-400">{histMsg}</p>}
      </div>
    </div>
  );
}
