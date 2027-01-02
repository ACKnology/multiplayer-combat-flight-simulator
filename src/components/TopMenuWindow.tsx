"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown, ChevronLeft, ChevronRight, ChevronUp,
  GripHorizontal, GripVertical, Menu,
} from "lucide-react";
import { TAB_WIDTH } from "@/lib/drawer";

/**
 * Menu superior É uma janela como as outras (Chris, 02/01/2027):
 * mesmo visual das janelas do HUD (borda, fundo fumê, fonte,
 * espaçamento, cabeçalho com alça de 6 pontos), linguetinha fechada
 * idêntica à das gavetinhas, setinha fixa na mesma posição
 * abrindo/fechando. Handler p/ mover e docar em qualquer borda
 * (cima/baixo/esquerda/direita) ou flutuar; orientação dos botões se
 * adapta (horizontal em cima/baixo, vertical nas laterais).
 * Posição/borda salvas e cobertas pelo reset de janelas.
 *
 * Modos preservados: gavetinha (só a lingueta), automático E puxador
 * (botões só com puxador aberto E mouse perto — regra do Chris) e
 * sempre visível. Quem decide mostrado/aberto é a página; aqui é a
 * janela, a lingueta e o encaixe.
 */

export type MenuEdge = "top" | "bottom" | "left" | "right";
interface MenuState {
  edge: MenuEdge | null; // null = flutuante
  /** posição ao longo da borda (px do início) — a lingueta mora aqui */
  along: number;
  x: number; y: number; // flutuante
}
const KEY = "sbvs-top-menu";
const SNAP = 72;

function loadState(): MenuState {
  const fallback: MenuState = { edge: "top", along: -1, x: 80, y: 8 };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<MenuState> | null;
    if (!raw) return fallback;
    return {
      edge: raw.edge === "top" || raw.edge === "bottom" || raw.edge === "left" || raw.edge === "right" ? raw.edge : null,
      along: typeof raw.along === "number" && Number.isFinite(raw.along) ? raw.along : -1,
      x: typeof raw.x === "number" && Number.isFinite(raw.x) ? raw.x : fallback.x,
      y: typeof raw.y === "number" && Number.isFinite(raw.y) ? raw.y : fallback.y,
    };
  } catch { return fallback; }
}

export default function TopMenuWindow({
  open, shown, autoRetract, onToggleOpen, onHoverIn, onHoverOut, badge, children,
}: {
  /** puxador aberto (gavetinha/automático) ou janela aberta */
  open: boolean;
  /** botões visíveis agora (automático: aberto E hover) */
  shown: boolean;
  autoRetract: boolean;
  onToggleOpen: () => void;
  onHoverIn: () => void;
  onHoverOut: () => void;
  badge?: ReactNode;
  children: ReactNode;
}) {
  const [st, setSt] = useState<MenuState>(() =>
    typeof window === "undefined" ? { edge: "top", along: -1, x: 80, y: 8 } : loadState());
  const [vp, setVp] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1280,
    h: typeof window !== "undefined" ? window.innerHeight : 800,
  }));
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const tabDrag = useRef<{ s: number; along: number; moved: boolean } | null>(null);

  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    onResize();
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, []);
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* */ }
  }, [st]);

  const edge = st.edge;
  const vertical = edge === "left" || edge === "right";
  // lingueta centralizada por padrão (along -1 = centro da borda)
  const alongMax = Math.max(8, (vertical ? vp.h : vp.w) - 120);
  const along = st.along < 0 ? Math.max(8, ((vertical ? vp.h : vp.w) - 92) / 2) : Math.min(st.along, alongMax);

  const arrow = edge === "top" ? (open ? <ChevronUp size={14} /> : <ChevronDown size={14} />)
    : edge === "bottom" ? (open ? <ChevronDown size={14} /> : <ChevronUp size={14} />)
    : edge === "left" ? (open ? <ChevronLeft size={14} /> : <ChevronRight size={14} />)
    : edge === "right" ? (open ? <ChevronRight size={14} /> : <ChevronLeft size={14} />)
    : (open ? <ChevronUp size={14} /> : <ChevronDown size={14} />);

  // linguetinha idêntica à das gavetas (DrawerPanel), girada p/ a borda
  const tabCls = "group absolute z-50 flex cursor-grab touch-none items-center justify-center gap-1 border border-slate-600/80 bg-slate-900/95 py-2 text-slate-200 shadow-[0_6px_24px_rgba(0,0,0,0.5)] backdrop-blur-md transition hover:bg-slate-800 hover:text-emerald-300 active:cursor-grabbing";
  const tabStyle: React.CSSProperties = edge === "top"
    ? { left: along, top: 0, width: 92, height: TAB_WIDTH, flexDirection: "row" }
    : edge === "bottom"
      ? { left: along, bottom: 0, width: 92, height: TAB_WIDTH, flexDirection: "row" }
      : edge === "left"
        ? { left: 0, top: along, width: TAB_WIDTH, minHeight: 52, flexDirection: "column" }
        : edge === "right"
          ? { right: 0, top: along, width: TAB_WIDTH, minHeight: 52, flexDirection: "column" }
          : { left: st.x, top: st.y, width: 92, height: TAB_WIDTH, flexDirection: "row" };
  const tabRound = edge === "top" ? "rounded-b-lg border-t-0"
    : edge === "bottom" ? "rounded-t-lg border-b-0"
    : edge === "left" ? "rounded-r-lg border-l-0"
    : edge === "right" ? "rounded-l-lg border-r-0" : "rounded-lg";

  const onTabDown = (e: React.PointerEvent) => {
    tabDrag.current = { s: vertical ? e.clientY : e.clientX, along, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onTabMove = (e: React.PointerEvent) => {
    const d = tabDrag.current;
    if (!d || !edge) return;
    const delta = (vertical ? e.clientY : e.clientX) - d.s;
    if (Math.abs(delta) > 4) d.moved = true;
    if (d.moved) setSt((p) => ({ ...p, along: Math.max(4, Math.min(alongMax, d.along + delta)) }));
  };

  // arrastar a janela pelo handler: soltar perto de uma borda doca nela
  const onDragDown = (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    drag.current = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault(); e.stopPropagation();
  };
  const onDragMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (Math.hypot(dx, dy) > 4) d.moved = true;
    if (d.moved) setDragPos({ x: d.ox + dx, y: d.oy + dy });
  };
  const onDragUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || !dragPos) { setDragPos(null); return; }
    const r = box.current?.getBoundingClientRect();
    const w = r?.width ?? 400, h = r?.height ?? 120;
    const dists: [MenuEdge, number][] = [
      ["top", dragPos.y], ["bottom", vp.h - (dragPos.y + h)],
      ["left", dragPos.x], ["right", vp.w - (dragPos.x + w)],
    ];
    dists.sort((a, b) => a[1] - b[1]);
    if (dists[0][1] <= SNAP) {
      const e2 = dists[0][0];
      const vert = e2 === "left" || e2 === "right";
      setSt({
        edge: e2,
        along: Math.max(4, vert ? dragPos.y : dragPos.x),
        x: dragPos.x, y: dragPos.y,
      });
    } else {
      setSt({ edge: null, along: st.along, x: Math.max(2, dragPos.x), y: Math.max(2, dragPos.y) });
    }
    setDragPos(null);
  };
  const dragProps = {
    onPointerDown: onDragDown, onPointerMove: onDragMove,
    onPointerUp: onDragUp, onPointerCancel: onDragUp,
  };

  // janela desliza a partir da lingueta fixa
  const winStyle: React.CSSProperties = dragPos
    ? { left: dragPos.x, top: dragPos.y }
    : edge === "top"
      ? { left: "50%", top: 0, transform: shown ? `translate(-50%, ${TAB_WIDTH}px)` : "translate(-50%, -100%)" }
      : edge === "bottom"
        ? { left: "50%", bottom: 0, transform: shown ? `translate(-50%, -${TAB_WIDTH}px)` : "translate(-50%, 100%)" }
        : edge === "left"
          ? { left: 0, top: Math.min(along, Math.max(8, vp.h - 320)), transform: shown ? `translateX(${TAB_WIDTH}px)` : "translateX(-100%)" }
          : edge === "right"
            ? { right: 0, top: Math.min(along, Math.max(8, vp.h - 320)), transform: shown ? `translateX(-${TAB_WIDTH}px)` : "translateX(100%)" }
            : { left: st.x, top: st.y, transform: shown ? undefined : "translateY(-130%)", opacity: shown ? 1 : 0 };

  return (
    <>
      {autoRetract && open && edge && (
        <div
          aria-hidden
          onMouseEnter={onHoverIn}
          onMouseLeave={onHoverOut}
          className={`absolute z-40 ${
            edge === "top" ? "inset-x-0 top-0 h-2.5"
            : edge === "bottom" ? "inset-x-0 bottom-0 h-2.5"
            : edge === "left" ? "inset-y-0 left-0 w-2.5"
            : "inset-y-0 right-0 w-2.5"}`}
        />
      )}
      <button
        onClick={() => { if (!tabDrag.current?.moved) onToggleOpen(); tabDrag.current = null; }}
        onPointerDown={onTabDown}
        onPointerMove={onTabMove}
        onPointerUp={() => { /* clique no onClick; arrasto já moveu */ }}
        onPointerCancel={() => { tabDrag.current = null; }}
        onMouseEnter={autoRetract ? onHoverIn : undefined}
        onMouseLeave={autoRetract ? onHoverOut : undefined}
        title={open ? "Fechar o menu (a lingueta fica aqui)" : "Abrir o menu"}
        aria-label={open ? "Fechar o menu" : "Abrir o menu"}
        aria-expanded={open}
        data-testid="toolbar-tab-btn"
        style={tabStyle}
        className={`${tabCls} ${tabRound}`}
      >
        {arrow}
        <span className="flex items-center justify-center text-emerald-300/90"><Menu size={15} aria-hidden /></span>
        {vertical ? <GripVertical size={12} className="opacity-60" aria-hidden />
          : <GripHorizontal size={12} className="opacity-60" aria-hidden />}
        <span
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-full z-10 mt-2 -translate-x-1/2 whitespace-nowrap rounded-md border border-slate-600/80 bg-slate-900/95 px-2 py-1 text-[10px] font-bold tracking-wide text-slate-100 opacity-0 shadow-[0_6px_24px_rgba(0,0,0,0.5)] transition-opacity duration-150 group-hover:opacity-100"
        >
          MENU
        </span>
      </button>

      <div
        ref={box}
        data-testid="toolbar-bar"
        aria-hidden={!shown || undefined}
        onMouseEnter={autoRetract ? onHoverIn : undefined}
        onMouseLeave={autoRetract ? onHoverOut : undefined}
        style={winStyle}
        className={`absolute z-40 select-none rounded-lg border border-slate-700/70 bg-slate-950/85 shadow-[0_6px_30px_rgba(0,0,0,0.45)] backdrop-blur-md transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          shown ? "" : "pointer-events-none"
        } ${vertical
          ? "max-h-[calc(100dvh-16px)] w-[196px] max-w-[calc(100vw-46px)]"
          : "max-h-[calc(100dvh-46px)] w-max max-w-[min(1180px,calc(100vw-16px))]"}`}
      >
        {/* cabeçalho igual ao das outras janelas (PanelShell) */}
        <div className="flex flex-wrap items-center gap-1 border-b border-slate-800 bg-slate-900/80 px-1.5 py-1.5 text-slate-300">
          <span
            {...dragProps}
            title="Arraste para mover o menu · solte perto de uma borda p/ docar nela"
            className="flex h-6 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-slate-400 transition hover:bg-white/10 hover:text-slate-100 active:cursor-grabbing"
          >
            <GripVertical size={15} />
          </span>
          <Menu size={13} className="shrink-0 text-emerald-300/90" aria-hidden />
          <span
            {...dragProps}
            title="Arraste o título para mover o menu · solte perto de uma borda p/ docar nela"
            className="-my-0.5 min-w-0 cursor-grab touch-none truncate px-0.5 font-display text-[11px] font-bold tracking-[0.2em] active:cursor-grabbing"
          >
            MENU
          </span>
          {badge}
        </div>
        <div
          className={`flex gap-1 overflow-y-auto overscroll-contain p-1.5 ${
            vertical ? "max-h-[calc(100dvh-90px)] flex-col items-stretch" : "flex-row flex-wrap items-center justify-center"}`}
        >
          {children}
        </div>
      </div>
    </>
  );
}
