"use client";
/**
 * VirtualControls — controles de tela (mobile) redesenhados.
 *
 * Princípios (pedido do Chris):
 *  1. Começa FECHADO: só um puxador discreto, quase transparente, embaixo no
 *     centro. Tocar abre os controles; tudo é semitransparente (dá pra ver o
 *     voo atrás) e só os controles capturam o toque — o resto da tela
 *     continua livre para a câmera.
 *  2. Manche e manete bonitinhos e leves (só CSS, sem imagens). A manete tem
 *     REVERSO: arrastar para trás, abaixo do detente de idle, aciona o
 *     reverso (zona âmbar "REV" na parte de baixo do trilho).
 *  3. Manche, manete, PTT e as gavetas têm handle (alça) para deslocar pela
 *     tela com mouse ou toque; as posições ficam salvas no aparelho.
 *  4. Botões de arma ficam num trilho vertical na borda da tela (fora do
 *     meio) e SÓ SELECIONAM a arma. Quem atira é só o botão FOGO da gaveta
 *     de guerra — para canhão (contínuo) e para míssil/bomba (um disparo
 *     por acionamento, via `setVirtualFire` segurado no engine).
 *  5. Duas gavetas com puxador movimentável: GUERRA (FOGO + flare + chaff +
 *     declarar guerra) e AERONAVE (flap, freio aerodinâmico, spoiler, freio
 *     de estacionamento, trem, câmera/pausa). Tocar no puxador abre/fecha;
 *     arrastar move a gaveta.
 *
 * Multi-toque de verdade: cada controle captura o seu pointerId, então dá
 * para segurar manche + manete + FOGO ao mesmo tempo.
 *
 * Reverso: o engine atual limita a manete a 0..1 e não tem reverso. Este
 * componente chama `setVirtualReverse(0..1)` SE o método existir no engine
 * (API mínima documentada em INTEGRACAO.md); sem ele, a zona REV apenas
 * zera a potência — nada quebra.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Snapshot, FlightEngine } from "@/sim/engine";
import type { AircraftSpec } from "@/sim/aircraft";
import {
  Bomb, ChevronDown, Crosshair, Flame, GripHorizontal, Mic, Rocket,
  SlidersHorizontal, Swords,
} from "lucide-react";

export interface VirtualCtlSettings {
  show: boolean;
  invertSides: boolean;
  mode: "stick" | "tilt";
}

interface Props {
  engineRef: React.RefObject<FlightEngine | null>;
  snap: Snapshot | null;
  spec: AircraftSpec;
  settings: VirtualCtlSettings;
  paused: boolean;
  /** incrementado pelo RESET de janelas: controles voltam ao padrão visíveis */
  resetGen?: number;
  onPause: () => void;
  onCamera: () => void;
}

/** API opcional do reverso (ainda não existe no engine — ver INTEGRACAO.md). */
type ReverseApi = { setVirtualReverse?: (v: number) => void };

const clamp = (v: number, a = -1, b = 1) => Math.min(b, Math.max(a, v));
const stop = (e: React.PointerEvent | React.MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
};

// ---------------------------------------------------------------------------
// Posições flutuantes (arrastar pelo handle, salvar no aparelho)
// ---------------------------------------------------------------------------
type Pos = { x: number; y: number };
type PosMap = Record<string, Pos>;
const LS_KEY = "sbvs-mobile-ctl-v2";

function loadPositions(): PosMap {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: PosMap = {};
    // saneamento: posição salva inválida (NaN/string/fora de versão antiga)
    // virava left/top NaN e o controle SUMIA da tela sem jeito de voltar
    for (const [k, v] of Object.entries(parsed ?? {})) {
      const pos = v as { x?: unknown; y?: unknown } | null;
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        out[k] = { x: pos.x as number, y: pos.y as number };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** último reset já consumido (o componente remonta ao fechar as Opções;
 *  sem isto, todo remontar reabriria os controles) */
let consumedResetGen = 0;

/**
 * Responsivo (Chris, 31/12/2026): posição salva numa tela larga é trazida
 * para dentro da tela atual pelo TAMANHO REAL de cada controle (manche,
 * manete, PTT, gavetas abertas) — nada fica cortado/fora em celular
 * retrato ou paisagem, nem ao girar/redimensionar.
 */
function elementSize(id: string, warOpen = false, cfgOpen = false): { w: number; h: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  switch (id) {
    case "stick": {
      const s = Math.max(124, Math.min(0.38 * Math.min(vw, vh), 184));
      return { w: s + 8, h: s + 52 };
    }
    case "throttle":
      return { w: 76, h: Math.max(150, Math.min(0.42 * vh, 220)) + 72 };
    case "ptt":
      return { w: 76, h: 118 };
    case "war":
      return { w: Math.min(180, vw - 8), h: warOpen ? 252 : 44 };
    case "cfg":
      return { w: Math.min(204, vw - 8), h: cfgOpen ? 348 : 44 };
    default:
      return { w: 64, h: 64 };
  }
}

function clampPos(p: Pos, id?: string, warOpen = false, cfgOpen = false): Pos {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return { x: 0, y: 0 };
  if (typeof window === "undefined") return p;
  const size = id ? elementSize(id, warOpen, cfgOpen) : { w: 56, h: 56 };
  return {
    x: clamp(p.x, 0, Math.max(0, window.innerWidth - size.w)),
    y: clamp(p.y, 0, Math.max(0, window.innerHeight - Math.min(size.h, window.innerHeight - 8))),
  };
}

/**
 * Handle arrastável: arrastar move; tocar (sem arrastar) chama `onTap`.
 * Retorna os handlers para espalhar no elemento-handle.
 */
function useDragHandle(
  id: string,
  positions: PosMap,
  setPositions: (fn: (p: PosMap) => PosMap) => void,
  onTap?: () => void,
  openState?: { warOpen: boolean; cfgOpen: boolean }
) {
  const drag = useRef<{ pid: number; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);

  const onPointerDown = (e: React.PointerEvent) => {
    stop(e);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const cur = positions[id] ?? { x: 0, y: 0 };
    drag.current = { pid: e.pointerId, sx: e.clientX, sy: e.clientY, ox: cur.x, oy: cur.y, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pid) return;
    if (e.pointerType === "mouse" && e.buttons === 0) { drag.current = null; return; }
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (Math.hypot(dx, dy) > 7) d.moved = true;
    if (!d.moved) return;
    stop(e);
    setPositions((p) => ({ ...p, [id]: clampPos({ x: d.ox + dx, y: d.oy + dy }, id, openState?.warOpen, openState?.cfgOpen) }));
  };
  const end = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pid) return;
    drag.current = null;
    stop(e);
    if (!d.moved) onTap?.();
  };
  return { onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end };
}

/** Alça visual discreta (três risquinhos) usada nos controles flutuantes. */
function Grip({ label, handlers }: { label: string; handlers: ReturnType<typeof useDragHandle> }) {
  return (
    <div
      {...handlers}
      role="button"
      aria-label={label}
      title={label}
      className="pointer-events-auto flex h-6 cursor-grab touch-none select-none items-center justify-center rounded-full text-slate-300/70 active:cursor-grabbing"
      style={{ touchAction: "none" }}
    >
      <GripHorizontal size={18} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// MANETE com reverso (detente de idle a 22% do trilho, REV abaixo dele)
// ---------------------------------------------------------------------------
const IDLE_AT = 0.22; // fração do trilho (de baixo p/ cima) onde fica o idle

function ThrottleLever({ engineRef, snap }: { engineRef: React.RefObject<FlightEngine | null>; snap: Snapshot | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const pid = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  // posição da alavanca no trilho: 0 = fundo (reverso máximo), 1 = topo
  const [lever, setLever] = useState(IDLE_AT);

  const throttle = clamp((lever - IDLE_AT) / (1 - IDLE_AT), 0, 1);
  const reverse = clamp((IDLE_AT - lever) / IDLE_AT, 0, 1);

  // sem arrastar, a alavanca acompanha a potência real (teclado/MCP/autopilot)
  const snapThrottle = snap?.throttle ?? 0;
  useEffect(() => {
    if (!dragging && reverse === 0) setLever(IDLE_AT + snapThrottle * (1 - IDLE_AT));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapThrottle, dragging]);

  const apply = useCallback(
    (clientY: number) => {
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      let pos = clamp(1 - (clientY - r.top) / r.height, 0, 1);
      if (Math.abs(pos - IDLE_AT) < 0.025) pos = IDLE_AT; // detente do idle
      setLever(pos);
      const thr = clamp((pos - IDLE_AT) / (1 - IDLE_AT), 0, 1);
      const rev = clamp((IDLE_AT - pos) / IDLE_AT, 0, 1);
      engineRef.current?.setVirtualThrottle(thr);
      (engineRef.current as (FlightEngine & ReverseApi) | null)?.setVirtualReverse?.(rev);
    },
    [engineRef]
  );

  const down = (e: React.PointerEvent) => {
    stop(e);
    pid.current = e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
    apply(e.clientY);
  };
  const move = (e: React.PointerEvent) => {
    if (pid.current !== e.pointerId) return;
    if (e.pointerType === "mouse" && e.buttons === 0) { up(e); return; }
    stop(e);
    apply(e.clientY);
  };
  const up = (e: React.PointerEvent) => {
    if (pid.current !== e.pointerId) return;
    pid.current = null;
    stop(e);
    setDragging(false);
  };

  return (
    <div className="pointer-events-auto flex select-none flex-col items-center" style={{ touchAction: "none" }}>
      <div
        className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold backdrop-blur-sm ${
          reverse > 0 ? "bg-amber-500/30 text-amber-200" : "bg-slate-950/40 text-cyan-200"
        }`}
      >
        {reverse > 0 ? `REV ${Math.round(reverse * 100)}%` : `${Math.round(throttle * 100)}%`}
      </div>
      <div
        ref={ref}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        className="relative w-[64px] cursor-ns-resize"
        style={{ touchAction: "none", height: "min(42vh, 220px)", minHeight: 150 }}
        role="slider"
        aria-label="Manete — arrastar para baixo do idle aciona o reverso"
        aria-valuemin={-100}
        aria-valuemax={100}
        aria-valuenow={Math.round(reverse > 0 ? -reverse * 100 : throttle * 100)}
      >
        {/* trilho translúcido */}
        <div className="absolute left-1/2 top-0 h-full w-[14px] -translate-x-1/2 overflow-hidden rounded-full border border-white/25 bg-slate-950/35 backdrop-blur-sm" />
        {/* zona de reverso (abaixo do idle) */}
        <div
          className="absolute bottom-0 left-1/2 w-[14px] -translate-x-1/2 rounded-b-full"
          style={{
            height: `${IDLE_AT * 100}%`,
            background:
              "repeating-linear-gradient(45deg, rgba(245,158,11,.45) 0 5px, rgba(120,53,15,.45) 5px 10px)",
          }}
        />
        {/* preenchimento de potência */}
        <div
          className="absolute left-1/2 w-[14px] -translate-x-1/2 rounded-t-full"
          style={{
            bottom: `${IDLE_AT * 100}%`,
            height: `${throttle * (1 - IDLE_AT) * 100}%`,
            background:
              throttle > 0.9
                ? "linear-gradient(to top, rgba(249,115,22,.85), rgba(253,186,116,.9))"
                : "linear-gradient(to top, rgba(14,165,233,.8), rgba(103,232,249,.9))",
          }}
        />
        {/* preenchimento do reverso */}
        {reverse > 0 && (
          <div
            className="absolute left-1/2 w-[14px] -translate-x-1/2"
            style={{
              bottom: `${lever * 100}%`,
              height: `${(IDLE_AT - lever) * 100}%`,
              background: "linear-gradient(to bottom, rgba(245,158,11,.95), rgba(220,38,38,.9))",
              boxShadow: "0 0 12px rgba(245,158,11,.7)",
            }}
          />
        )}
        {/* marcas + linha do idle */}
        {[0.25, 0.5, 0.75, 1].map((t) => (
          <div
            key={t}
            className="absolute left-1/2 w-[30px] -translate-x-1/2 border-t border-white/25"
            style={{ bottom: `${(IDLE_AT + t * (1 - IDLE_AT)) * 100}%` }}
          />
        ))}
        <div
          className="absolute left-1/2 w-[38px] -translate-x-1/2 border-t-2 border-dashed border-amber-300/80"
          style={{ bottom: `${IDLE_AT * 100}%` }}
        />
        <div
          className="absolute right-0 font-mono text-[8px] font-bold text-amber-200/90"
          style={{ bottom: `calc(${IDLE_AT * 100}% - 5px)` }}
        >
          IDLE
        </div>
        <div className="absolute bottom-0 left-0 font-mono text-[8px] font-bold text-amber-300/90">REV</div>
        {/* alavanca */}
        <div
          className="absolute left-1/2 flex h-8 w-[52px] -translate-x-1/2 translate-y-1/2 items-center justify-center rounded-xl border backdrop-blur-sm"
          style={{
            bottom: `${lever * 100}%`,
            borderColor: reverse > 0 ? "rgba(251,191,36,.9)" : dragging ? "rgba(103,232,249,.9)" : "rgba(255,255,255,.35)",
            background: "linear-gradient(180deg, rgba(226,232,240,.75), rgba(100,116,139,.65) 50%, rgba(30,41,59,.75))",
            boxShadow: dragging ? "0 0 14px rgba(103,232,249,.55)" : "0 3px 8px rgba(0,0,0,.45)",
            transition: dragging ? "none" : "bottom 90ms ease-out",
          }}
        >
          <div className="flex gap-[3px]">
            {[0, 1, 2].map((i) => (
              <span key={i} className="h-3.5 w-[2px] rounded bg-slate-900/70" />
            ))}
          </div>
        </div>
      </div>
      <div className="mt-1 text-[8px] font-bold tracking-[0.2em] text-slate-300/80">MANETE</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MANCHE (translúcido, empunhadura leve em CSS)
// ---------------------------------------------------------------------------
function Stick({
  engineRef,
}: {
  engineRef: React.RefObject<FlightEngine | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pid = useRef<number | null>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 }); // -1..1
  const [dragging, setDragging] = useState(false);

  const apply = useCallback(
    (clientX: number, clientY: number) => {
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const R = r.width / 2;
      let dx = (clientX - (r.left + R)) / R;
      let dy = (clientY - (r.top + R)) / R;
      const len = Math.hypot(dx, dy);
      if (len > 1) { dx /= len; dy /= len; }
      setPos({ x: dx, y: dy });
      // puxar para baixo = nariz sobe (padrão de manche)
      engineRef.current?.setVirtualStick(clamp(dy), clamp(dx));
    },
    [engineRef]
  );

  const down = (e: React.PointerEvent) => {
    stop(e);
    pid.current = e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
    apply(e.clientX, e.clientY);
  };
  const move = (e: React.PointerEvent) => {
    if (pid.current !== e.pointerId) return;
    if (e.pointerType === "mouse" && e.buttons === 0) { up(e); return; }
    stop(e);
    apply(e.clientX, e.clientY);
  };
  const up = (e: React.PointerEvent) => {
    if (pid.current !== e.pointerId) return;
    pid.current = null;
    stop(e);
    setDragging(false);
    setPos({ x: 0, y: 0 });
    engineRef.current?.releaseVirtualStick();
  };

  return (
    <div className="pointer-events-auto select-none" style={{ touchAction: "none" }}>
      <div
        ref={ref}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        className="relative cursor-grab rounded-full active:cursor-grabbing"
        style={{
          touchAction: "none",
          width: "min(38vmin, 184px)",
          height: "min(38vmin, 184px)",
          minWidth: 124,
          minHeight: 124,
        }}
        role="application"
        aria-label="Manche virtual"
      >
        {/* base translúcida — vê-se o voo atrás */}
        <div
          className="absolute inset-0 rounded-full border border-white/25 bg-slate-950/30 backdrop-blur-[2px]"
          style={{ boxShadow: "inset 0 6px 18px rgba(0,0,0,.45), 0 0 18px rgba(14,165,233,.15)" }}
        />
        {[0.7, 0.44].map((f) => (
          <div key={f} className="absolute rounded-full border border-white/15" style={{ inset: `${(1 - f) * 50}%` }} />
        ))}
        <div className="absolute left-1/2 top-[7%] h-[86%] w-px -translate-x-1/2 bg-white/15" />
        <div className="absolute left-[7%] top-1/2 h-px w-[86%] -translate-y-1/2 bg-white/15" />
        <div className="absolute left-1/2 top-1/2 h-7 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full border border-amber-300/40" />
        {/* empunhadura */}
        <div
          className="pointer-events-none absolute left-1/2 top-1/2"
          style={{
            transform: `translate(-50%,-50%) translate(${pos.x * 34}%, ${pos.y * 34}%)`,
            transition: dragging ? "none" : "transform 160ms cubic-bezier(.2,.9,.25,1.15)",
            width: "34%",
            height: "42%",
          }}
        >
          <div
            className="relative h-full w-full rounded-[16px] border border-white/40"
            style={{
              background: "linear-gradient(155deg, rgba(226,232,240,.85), rgba(148,163,184,.7) 35%, rgba(71,85,105,.75) 65%, rgba(15,23,42,.85))",
              boxShadow: "inset 0 2px 3px rgba(255,255,255,.6), inset 0 -8px 14px rgba(0,0,0,.55), 0 10px 18px rgba(0,0,0,.5)",
            }}
          >
            <div
              className="absolute left-1/2 top-[8%] h-3 w-3 -translate-x-1/2 rounded-full border border-red-900/60"
              style={{ background: "radial-gradient(circle at 35% 30%, #fca5a5, #991b1b)" }}
            />
            <div className="absolute inset-x-[16%] top-[42%] space-y-[3px]">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-[2px] rounded bg-slate-900/50" />
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="mt-1 text-center text-[8px] font-bold tracking-[0.2em] text-slate-300/80">MANCHE</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Botões pequenos das gavetas
// ---------------------------------------------------------------------------
function DrawerButton({
  active, color, label, sub, hold, onDown, onUp,
}: {
  active?: boolean;
  color: string;
  label: string;
  sub?: string;
  hold?: boolean;
  onDown: () => void;
  onUp?: () => void;
}) {
  const pid = useRef<number | null>(null);
  return (
    <button
      onPointerDown={(e) => {
        stop(e);
        pid.current = e.pointerId;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        onDown();
      }}
      onPointerUp={(e) => { if (pid.current === e.pointerId) { pid.current = null; stop(e); onUp?.(); } }}
      onPointerCancel={() => { pid.current = null; onUp?.(); }}
      onContextMenu={(e) => e.preventDefault()}
      aria-pressed={active}
      aria-label={label}
      className={`flex min-h-[46px] flex-1 touch-none select-none flex-col items-center justify-center gap-0.5 rounded-xl border px-1 py-1 backdrop-blur-sm transition ${
        active ? color : "border-white/20 bg-slate-950/40 text-slate-200"
      } ${hold ? "active:brightness-150" : ""}`}
      style={{ touchAction: "none" }}
    >
      <span className="text-[9px] font-black tracking-wider">{label}</span>
      {sub && <span className="font-mono text-[8px] opacity-80">{sub}</span>}
    </button>
  );
}

// ---------------------------------------------------------------------------
// COMPONENTE PRINCIPAL
// ---------------------------------------------------------------------------
export default function VirtualControls({ engineRef, snap, spec, settings, paused, resetGen = 0, onPause, onCamera }: Props) {
  const [open, setOpen] = useState(false); // começa só com o puxador
  const [warOpen, setWarOpen] = useState(false);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [fireOn, setFireOn] = useState(false);
  const [flareOn, setFlareOn] = useState(false);
  const [chaffOn, setChaffOn] = useState(false);
  const [pttOn, setPttOn] = useState(false);
  const [positions, setPositionsState] = useState<PosMap>({});
  const tiltRef = useRef<{ baseBeta: number | null; baseGamma: number | null }>({ baseBeta: null, baseGamma: null });

  const setPositions = useCallback((fn: (p: PosMap) => PosMap) => {
    setPositionsState((prev) => {
      const next = fn(prev);
      try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch { /* sem storage */ }
      return next;
    });
  }, []);

  const prevInvert = useRef(settings.invertSides);
  useEffect(() => {
    if (prevInvert.current !== settings.invertSides) {
      prevInvert.current = settings.invertSides;
      try { localStorage.removeItem(LS_KEY); } catch { /* sem storage */ }
      setPositionsState({});
    }
  }, [settings.invertSides]);

  // RESET de janelas (Chris, 02/01/2027): os controles de tela entram no
  // reset — limpa as posições salvas (inclusive inválidas/fora da tela),
  // fecha as gavetas e ABRE os controles nas posições padrão visíveis.
  // Fora do reset, continua começando fechado só com o puxador.
  useEffect(() => {
    if (!resetGen || resetGen === consumedResetGen) return;
    consumedResetGen = resetGen;
    try { localStorage.removeItem(LS_KEY); } catch { /* sem storage */ }
    setPositionsState({});
    setWarOpen(false);
    setCfgOpen(false);
    setOpen(true);
  }, [resetGen]);

  // posições padrão (responsivas) na primeira abertura / troca de lado
  useEffect(() => {
    if (!open) return;
    setPositionsState((prev) => {
      const saved = { ...loadPositions(), ...prev };
      const w = window.innerWidth;
      const h = window.innerHeight;
      const stickSize = Math.min(0.38 * Math.min(w, h), 184);
      const left = settings.invertSides;
      const defaults: PosMap = {
        stick: { x: left ? 10 : w - stickSize - 10, y: h - stickSize - 64 },
        throttle: { x: left ? w - 84 : 10, y: h - Math.min(0.42 * h, 220) - 92 },
        ptt: { x: w / 2 - 34, y: h - 168 },
        war: { x: left ? 10 : w - 118, y: h * 0.2 },
        cfg: { x: left ? w - 128 : 10, y: h * 0.2 },
      };
      const next: PosMap = {};
      for (const k of Object.keys(defaults)) next[k] = clampPos(saved[k] ?? defaults[k], k);
      return next;
    });
  }, [open, settings.invertSides]);

  const releaseAll = useCallback(() => {
    const eng = engineRef.current;
    eng?.releaseVirtualStick();
    eng?.setVirtualThrottle(null);
    (eng as (FlightEngine & ReverseApi) | null)?.setVirtualReverse?.(0);
    eng?.setVirtualFire(false);
    eng?.setVirtualCountermeasure("flare", false);
    eng?.setVirtualCountermeasure("chaff", false);
    setFireOn(false);
    setFlareOn(false);
    setChaffOn(false);
    setPttOn((was) => {
      if (was) window.dispatchEvent(new Event("sbvs-ptt-end"));
      return false;
    });
  }, [engineRef]);

  // esconder (opção ou fechar o puxador) libera todos os comandos
  useEffect(() => {
    if (!settings.show || !open) releaseAll();
  }, [settings.show, open, releaseAll]);

  useEffect(() => releaseAll, [releaseAll]);

  // modo acelerômetro (mutuamente exclusivo com o manche)
  useEffect(() => {
    if (settings.mode !== "tilt" || !settings.show || !open) return;
    const onOrient = (ev: DeviceOrientationEvent) => {
      const beta = ev.beta ?? 0;
      const gamma = ev.gamma ?? 0;
      const st = tiltRef.current;
      if (st.baseBeta === null || st.baseGamma === null) {
        st.baseBeta = beta;
        st.baseGamma = gamma;
        return;
      }
      const dz = (v: number) => (Math.abs(v) < 0.06 ? 0 : v);
      engineRef.current?.setVirtualStick(
        dz(clamp((beta - st.baseBeta) / 28)),
        dz(clamp(-(gamma - st.baseGamma) / 28))
      );
    };
    window.addEventListener("deviceorientation", onOrient);
    return () => {
      window.removeEventListener("deviceorientation", onOrient);
      engineRef.current?.releaseVirtualStick();
    };
  }, [settings.mode, settings.show, open, engineRef]);

  // girar o celular / redimensionar / abrir gaveta: tudo volta p/ dentro
  useEffect(() => {
    if (!open) return;
    const reclamp = () =>
      setPositionsState((prev) => {
        let changed = false;
        const next: PosMap = { ...prev };
        for (const k of Object.keys(next)) {
          const c = clampPos(next[k], k, warOpen, cfgOpen);
          if (c.x !== next[k].x || c.y !== next[k].y) { next[k] = c; changed = true; }
        }
        return changed ? next : prev;
      });
    reclamp();
    window.addEventListener("resize", reclamp);
    window.addEventListener("orientationchange", reclamp);
    window.visualViewport?.addEventListener("resize", reclamp);
    return () => {
      window.removeEventListener("resize", reclamp);
      window.removeEventListener("orientationchange", reclamp);
      window.visualViewport?.removeEventListener("resize", reclamp);
    };
  }, [open, warOpen, cfgOpen]);

  const stickDrag = useDragHandle("stick", positions, setPositions);
  const throttleDrag = useDragHandle("throttle", positions, setPositions);
  const pttDrag = useDragHandle("ptt", positions, setPositions);
  const warDrag = useDragHandle("war", positions, setPositions, () => setWarOpen((v) => !v), { warOpen, cfgOpen });
  const cfgDrag = useDragHandle("cfg", positions, setPositions, () => setCfgOpen((v) => !v), { warOpen, cfgOpen });

  if (!settings.show) return null;

  const eng = () => engineRef.current;
  const floatStyle = (id: string): React.CSSProperties => ({
    position: "absolute",
    left: positions[id]?.x ?? 0,
    top: positions[id]?.y ?? 0,
  });

  const weapons = [
    { key: "cannon" as const, icon: <Crosshair size={16} />, label: "CANHÃO", ammo: snap?.ammo.cannon ?? 0, show: spec.loadout.cannon > 0 },
    { key: "missileIR" as const, icon: <Flame size={16} />, label: "MÍSSIL IR", ammo: snap?.ammo.missileIR ?? 0, show: spec.loadout.missileIR > 0 },
    { key: "missileRAD" as const, icon: <Rocket size={16} />, label: "MÍSSIL RAD", ammo: snap?.ammo.missileRAD ?? 0, show: spec.loadout.missileRAD > 0 },
    { key: "bomb" as const, icon: <Bomb size={16} />, label: "BOMBA", ammo: snap?.ammo.bomb ?? 0, show: spec.loadout.bomb > 0 },
  ].filter((i) => i.show);

  return (
    <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
      {/* ===== puxador principal: discreto, quase transparente ===== */}
      <button
        onPointerDown={(e) => { stop(e); setOpen((v) => !v); }}
        onContextMenu={(e) => e.preventDefault()}
        aria-expanded={open}
        aria-label={open ? "Ocultar controles de tela" : "Mostrar controles de tela"}
        className="pointer-events-auto absolute left-1/2 flex -translate-x-1/2 touch-none select-none flex-col items-center rounded-full border border-white/20 bg-slate-950/25 px-5 py-1 text-slate-200/80 backdrop-blur-sm transition hover:bg-slate-950/40"
        style={{ touchAction: "none", bottom: "max(6px, env(safe-area-inset-bottom))", opacity: open ? 0.75 : 0.55 }}
      >
        {open ? <ChevronDown size={16} /> : <GripHorizontal size={16} />}
        <span className="text-[8px] font-bold tracking-[0.25em]">{open ? "OCULTAR" : "CONTROLES"}</span>
      </button>

      {open && positions.stick && (
        <>
          {/* ===== trilho de armas na borda (só seleciona, nunca atira) ===== */}
          {weapons.length > 0 && (
            <div
              className={`pointer-events-auto absolute top-1/2 flex max-h-[calc(100dvh-12px)] -translate-y-1/2 flex-col gap-1.5 overflow-y-auto overscroll-contain py-1 ${
                settings.invertSides ? "left-1.5" : "right-1.5"
              }`}
              style={{ touchAction: "none" }}
              role="radiogroup"
              aria-label="Selecionar arma (o disparo é no botão FOGO)"
            >
              {weapons.map((it) => {
                const active = snap?.weapon === it.key;
                return (
                  <button
                    key={it.key}
                    // SÓ seleciona — corrigido: antes míssil/bomba disparavam aqui
                    onPointerDown={(e) => { stop(e); eng()?.setWeapon(it.key); }}
                    onContextMenu={(e) => e.preventDefault()}
                    role="radio"
                    aria-checked={active}
                    aria-label={`Selecionar ${it.label}`}
                    className={`relative flex h-[52px] w-[52px] touch-none select-none flex-col items-center justify-center gap-0.5 rounded-2xl border backdrop-blur-sm transition ${
                      active
                        ? "border-emerald-300/80 bg-emerald-500/30 text-emerald-100 shadow-[0_0_14px_rgba(16,185,129,.45)]"
                        : "border-white/20 bg-slate-950/35 text-slate-300"
                    }`}
                    style={{ touchAction: "none" }}
                  >
                    {it.icon}
                    <span className="text-[7px] font-black tracking-wide">{it.label}</span>
                    <span
                      className={`absolute -right-1 -top-1 rounded-full px-1 font-mono text-[8px] font-bold ${
                        it.ammo === 0 ? "bg-red-600/90 text-white" : "bg-slate-900/80 text-emerald-300"
                      }`}
                    >
                      {it.ammo > 999 ? "∞" : it.ammo}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* ===== manche (arrastável pelo handle) / acelerômetro ===== */}
          <div className="pointer-events-auto" style={floatStyle("stick")}>
            <Grip label="Arrastar para mover o manche" handlers={stickDrag} />
            {settings.mode === "tilt" ? (
              <div className="rounded-2xl border border-sky-300/40 bg-slate-950/40 px-4 py-4 text-center backdrop-blur-sm" onPointerDown={stop}>
                <div className="text-[10px] font-bold tracking-widest text-sky-200">ACELERÔMETRO ATIVO</div>
                <div className="mt-1 font-mono text-[9px] leading-4 text-slate-300">
                  Inclinar p/ frente/trás = profundor
                  <br />
                  Inclinar p/ os lados = rolagem
                </div>
                <button
                  onPointerDown={(e) => { stop(e); tiltRef.current = { baseBeta: null, baseGamma: null }; }}
                  className="mt-2 rounded-full bg-sky-600/80 px-3 py-1 text-[10px] font-bold text-white"
                >
                  RECENTRALIZAR
                </button>
              </div>
            ) : (
              <Stick engineRef={engineRef} />
            )}
          </div>

          {/* ===== manete (arrastável pelo handle) ===== */}
          <div className="pointer-events-auto" style={floatStyle("throttle")}>
            <Grip label="Arrastar para mover a manete" handlers={throttleDrag} />
            <ThrottleLever engineRef={engineRef} snap={snap} />
          </div>

          {/* ===== PTT com handle p/ movimentar ===== */}
          <div className="pointer-events-auto flex flex-col items-center" style={floatStyle("ptt")}>
            <Grip label="Arrastar para mover o PTT" handlers={pttDrag} />
            <button
              onPointerDown={(e) => {
                stop(e);
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                setPttOn(true);
                window.dispatchEvent(new Event("sbvs-ptt-start"));
              }}
              onPointerUp={(e) => { stop(e); setPttOn(false); window.dispatchEvent(new Event("sbvs-ptt-end")); }}
              onPointerCancel={() => { setPttOn(false); window.dispatchEvent(new Event("sbvs-ptt-end")); }}
              onContextMenu={(e) => e.preventDefault()}
              aria-label="PTT — segure para falar no rádio"
              className={`flex h-[68px] w-[68px] touch-none select-none flex-col items-center justify-center rounded-full border-2 text-[9px] font-black tracking-widest backdrop-blur-sm ${
                pttOn
                  ? "border-red-300 bg-red-600/85 text-white shadow-[0_0_18px_rgba(255,60,40,.8)]"
                  : "border-emerald-300/60 bg-slate-950/40 text-emerald-200"
              }`}
              style={{ touchAction: "none" }}
            >
              <Mic size={20} /> {pttOn ? "TX…" : "PTT"}
            </button>
            {pttOn && <div className="mt-1 font-mono text-[8px] font-bold text-red-300">● TRANSMITINDO</div>}
          </div>

          {/* ===== gaveta de GUERRA: FOGO + contramedidas ===== */}
          <div className="pointer-events-auto flex flex-col items-stretch" style={floatStyle("war")}>
            <div
              {...warDrag}
              role="button"
              aria-expanded={warOpen}
              aria-label="Gaveta de guerra — tocar abre/fecha, arrastar move"
              className={`flex touch-none select-none items-center gap-1.5 rounded-full border px-3 py-2 text-[9px] font-black tracking-[0.2em] backdrop-blur-sm ${
                snap?.warDeclared
                  ? "border-red-300/70 bg-red-950/50 text-red-200"
                  : "border-white/20 bg-slate-950/35 text-slate-200"
              }`}
              style={{ touchAction: "none", opacity: 0.85 }}
            >
              <GripHorizontal size={14} className="opacity-60" />
              <Swords size={14} /> GUERRA
            </div>
            {warOpen && (
              <div className="mt-1.5 flex max-h-[calc(100dvh-70px)] w-[172px] max-w-[calc(100vw-12px)] flex-col gap-1.5 overflow-y-auto overscroll-contain rounded-2xl border border-white/15 bg-slate-950/35 p-1.5 backdrop-blur-md">
                {/* FOGO: único botão que atira (canhão contínuo; míssil/bomba 1 por toque) */}
                <button
                  onPointerDown={(e) => {
                    stop(e);
                    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                    setFireOn(true);
                    eng()?.setVirtualFire(true);
                  }}
                  onPointerUp={(e) => { stop(e); setFireOn(false); eng()?.setVirtualFire(false); }}
                  onPointerCancel={() => { setFireOn(false); eng()?.setVirtualFire(false); }}
                  onContextMenu={(e) => e.preventDefault()}
                  aria-label="FOGO — disparar a arma selecionada"
                  className={`flex h-14 touch-none select-none items-center justify-center gap-2 rounded-xl border-2 text-sm font-black tracking-[0.3em] backdrop-blur-sm ${
                    fireOn
                      ? "border-red-200 bg-red-600/90 text-white shadow-[0_0_20px_rgba(239,68,68,.8)]"
                      : "border-red-400/70 bg-red-950/50 text-red-200"
                  }`}
                  style={{ touchAction: "none" }}
                >
                  <Crosshair size={18} /> FOGO
                </button>
                <div className="flex gap-1.5">
                  <DrawerButton
                    label="FLARE"
                    sub={`${(snap?.cm.flare ?? 0) > 999 ? "∞" : snap?.cm.flare ?? 0}`}
                    hold
                    active={flareOn}
                    color="border-orange-300/80 bg-orange-500/40 text-white"
                    onDown={() => { setFlareOn(true); eng()?.setVirtualCountermeasure("flare", true); }}
                    onUp={() => { setFlareOn(false); eng()?.setVirtualCountermeasure("flare", false); }}
                  />
                  <DrawerButton
                    label="CHAFF"
                    sub={`${(snap?.cm.chaff ?? 0) > 999 ? "∞" : snap?.cm.chaff ?? 0}`}
                    hold
                    active={chaffOn}
                    color="border-sky-300/80 bg-sky-500/40 text-white"
                    onDown={() => { setChaffOn(true); eng()?.setVirtualCountermeasure("chaff", true); }}
                    onUp={() => { setChaffOn(false); eng()?.setVirtualCountermeasure("chaff", false); }}
                  />
                </div>
                <DrawerButton
                  label={snap?.warDeclared ? "⚔ GUERRA DECLARADA" : "DECLARAR GUERRA"}
                  active={!!snap?.warDeclared}
                  color="border-red-300/80 bg-red-500/35 text-red-100"
                  onDown={() => eng()?.toggleWar()}
                />
              </div>
            )}
          </div>

          {/* ===== gaveta AERONAVE: flap/freios/spoiler/trem ===== */}
          <div className="pointer-events-auto flex flex-col items-stretch" style={floatStyle("cfg")}>
            <div
              {...cfgDrag}
              role="button"
              aria-expanded={cfgOpen}
              aria-label="Gaveta da aeronave — tocar abre/fecha, arrastar move"
              className="flex touch-none select-none items-center gap-1.5 rounded-full border border-white/20 bg-slate-950/35 px-3 py-2 text-[9px] font-black tracking-[0.2em] text-slate-200 backdrop-blur-sm"
              style={{ touchAction: "none", opacity: 0.85 }}
            >
              <GripHorizontal size={14} className="opacity-60" />
              <SlidersHorizontal size={14} /> AERONAVE
            </div>
            {cfgOpen && (
              <div className="mt-1.5 flex max-h-[calc(100dvh-70px)] w-[196px] max-w-[calc(100vw-12px)] flex-col gap-1.5 overflow-y-auto overscroll-contain rounded-2xl border border-white/15 bg-slate-950/35 p-1.5 backdrop-blur-md">
                <div className="flex gap-1.5">
                  <DrawerButton
                    label="FLAP"
                    sub={`${Math.round((snap?.flaps ?? 0) * 30)}°`}
                    active={(snap?.flaps ?? 0) > 0}
                    color="border-amber-300/80 bg-amber-500/35 text-amber-100"
                    onDown={() => eng()?.cycleFlapsVirtual()}
                  />
                  <DrawerButton
                    label="TREM"
                    sub={snap?.gear ? "BAIXADO" : "RECOLHIDO"}
                    active={!!snap?.gear}
                    color="border-emerald-300/80 bg-emerald-500/35 text-emerald-100"
                    onDown={() => eng()?.toggleGearVirtual()}
                  />
                </div>
                <div className="flex gap-1.5">
                  <DrawerButton
                    label="FREIO AERO"
                    sub={(snap?.speedBrake ?? 0) > 0.05 ? "ABERTO" : "FECHADO"}
                    active={(snap?.speedBrake ?? 0) > 0.05}
                    color="border-orange-300/80 bg-orange-500/35 text-orange-100"
                    onDown={() => eng()?.toggleSpeedBrake()}
                  />
                  <DrawerButton
                    label="SPOILER"
                    sub={(snap?.spoiler ?? 0) > 0.05 ? "ESTENDIDO" : "RECOLHIDO"}
                    active={(snap?.spoiler ?? 0) > 0.05}
                    color="border-orange-300/80 bg-orange-500/35 text-orange-100"
                    onDown={() => eng()?.toggleSpoiler()}
                  />
                </div>
                <DrawerButton
                  label="FREIO DE ESTACIONAMENTO"
                  sub={snap?.brake ? "APLICADO" : "SOLTO"}
                  active={!!snap?.brake}
                  color="border-red-300/80 bg-red-500/35 text-red-100"
                  onDown={() => eng()?.toggleBrakeVirtual()}
                />
                <div className="flex gap-1.5">
                  <DrawerButton label="CÂMERA" color="" onDown={onCamera} />
                  <DrawerButton
                    label={paused ? "RETOMAR" : "PAUSAR"}
                    active={paused}
                    color="border-amber-300/80 bg-amber-500/35 text-amber-100"
                    onDown={onPause}
                  />
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
