"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, GripVertical } from "lucide-react";
import {
  clampFloatPos, floatState, moveTabY, releaseDrag, sanitizeDrawer, shouldUndock,
  snapSide, toggleDrawer, TAB_WIDTH,
  type DrawerSide, type DrawerState,
} from "@/lib/drawer";

/**
 * Gavetinha lateral reutilizável (pedido do Chris, 31/12/2026).
 *
 * Qualquer painel do HUD pode viver flutuante no meio da tela ou
 * encaixado numa lateral como gaveta: recolhida, sobra só a linguetinha
 * para fora; apertar a lingueta desliza para dentro/fora com animação.
 * O encaixe é magnético — arrastar o painel até perto da borda esquerda
 * ou direita e soltar encaixa ali; arrastar a gaveta aberta para longe
 * da borda destaca (flutua de novo, ou vira gavetinha do outro lado se
 * soltar perto da outra borda). Posição/estado persistem por painel.
 *
 * Uso: const drawer = useDrawer("radar", { x, y });
 *      <DrawerPanel title="RADAR" width={390} drawer={drawer} className="...">
 *        {(api) => <div {...api.dragProps}>cabeçalho arrastável</div> ...}
 *      </DrawerPanel>
 * A lógica pura (ímã, deslize, destaque) está em src/lib/drawer.ts.
 */

export interface DrawerApi {
  state: DrawerState;
  docked: boolean;
  drawerOpen: boolean;
  /** espalhar no elemento de arrasto (alça/título do painel) */
  dragProps: {
    onPointerDown: (e: React.PointerEvent) => void;
    onPointerMove: (e: React.PointerEvent) => void;
    onPointerUp: (e: React.PointerEvent) => void;
    onPointerCancel: (e: React.PointerEvent) => void;
  };
  /** desliza a gaveta para dentro/fora (só quando encaixada) */
  toggle: () => void;
  /** encaixa na lateral mais perto da posição atual / destaca p/ flutuar */
  toggleDock: () => void;
}

export interface DrawerHandle {
  state: DrawerState;
  setState: (s: DrawerState) => void;
}

/** estado da gaveta de um painel, persistido no navegador */
export function useDrawer(
  storageKey: string | undefined,
  defaultPos: { x: number; y: number },
  legacyKey?: string,
): DrawerHandle {
  const [state, setState] = useState<DrawerState>(() => {
    const fallback = floatState(defaultPos.x, defaultPos.y);
    if (typeof window === "undefined") return fallback;
    try {
      const raw = storageKey ? localStorage.getItem(`sbvs-drawer:${storageKey}`) : null;
      if (raw) return sanitizeDrawer(JSON.parse(raw), fallback);
      // posição salva pela versão antiga do painel (só x/y): aproveita
      const legacy = legacyKey ? localStorage.getItem(legacyKey) : null;
      if (legacy) {
        const parsed = JSON.parse(legacy) as Record<string, unknown>;
        // radar/mapa antigos guardavam a posição dentro de "geo"
        return sanitizeDrawer(parsed.geo ?? parsed, fallback);
      }
    } catch {
      /* storage bloqueado/corrompido: nasce flutuante na posição padrão */
    }
    return fallback;
  });
  useEffect(() => {
    if (!storageKey) return;
    try {
      localStorage.setItem(`sbvs-drawer:${storageKey}`, JSON.stringify(state));
    } catch {
      /* storage cheio/bloqueado */
    }
  }, [state, storageKey]);
  return { state, setState };
}

/** nomes nas abinhas: opção das configurações (padrão só puxador,
 *  nome no hover). Lê sbvs-options e ouve mudanças na mesma aba. */
function useDrawerTabNames(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const read = () => {
      try {
        setOn(Boolean(JSON.parse(localStorage.getItem("sbvs-options") ?? "null")?.drawerTabNames));
      } catch { /* storage bloqueado: padrão sem nome */ }
    };
    read();
    window.addEventListener("sbvs-options-changed", read);
    return () => window.removeEventListener("sbvs-options-changed", read);
  }, []);
  return on;
}

interface Props {
  /** nome curto do painel (tooltip da linguetinha; escrito na aba só
   *  se a opção estiver ligada E a gaveta fechada) */
  title: string;
  width: number;
  drawer: DrawerHandle;
  zIndex?: number;
  /** classes do painel em si (borda, fundo, sombra...) */
  className?: string;
  /** chamado quando a lingueta abre a gaveta (ex.: expandir o conteúdo) */
  onOpenDrawer?: () => void;
  children: ReactNode | ((api: DrawerApi) => ReactNode);
}

export default function DrawerPanel({
  title, width, drawer, zIndex = 30, className = "", onOpenDrawer, children,
}: Props) {
  const { state, setState } = drawer;
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    sx: number; sy: number; ox: number; oy: number; w: number; undocked: boolean;
  } | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [snapHint, setSnapHint] = useState<DrawerSide | null>(null);
  // alça da linguetinha: arrastar p/ cima/baixo move a gaveta na lateral;
  // clique sem arrastar continua abrindo/fechando
  const tabDrag = useRef<{ sy: number; oy: number; moved: boolean } | null>(null);
  const tabNames = useDrawerTabNames();
  // nome escrito só na aba FECHADA e com a opção ligada; aberta é só
  // puxador + setinha p/ recolher (o nome já está no cabeçalho)
  const showTabName = tabNames && !state.drawerOpen;

  const docked = state.dock !== null;
  const closed = docked && !state.drawerOpen && !dragPos;

  const toggle = () => {
    if (!state.dock) return;
    if (!state.drawerOpen) onOpenDrawer?.();
    setState(toggleDrawer(state));
  };

  const toggleDock = () => {
    if (state.dock) {
      // destaca: flutua um pouco para dentro da tela, na mesma altura
      const w = box.current?.offsetWidth ?? width;
      const x = state.dock === "left" ? 48 : Math.max(48, window.innerWidth - w - 48);
      setState({ dock: null, drawerOpen: true, x, y: state.y });
    } else {
      const side: DrawerSide = state.x + width / 2 < window.innerWidth / 2 ? "left" : "right";
      setState({ dock: side, drawerOpen: true, x: state.x, y: state.y });
    }
  };

  const onDown = (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    drag.current = {
      sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top,
      w: box.current?.offsetWidth ?? width, undocked: !state.dock,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
    e.stopPropagation();
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (!d.undocked && state.dock) {
      if (!shouldUndock(state.dock, dx)) {
        // ainda preso ao ímã: desliza só na vertical, ao longo da borda
        setDragPos(null);
        setState({ ...state, y: Math.min(Math.max(2, d.oy + dy), Math.max(2, window.innerHeight - 44)) });
        return;
      }
      d.undocked = true; // puxou para longe da borda: destacou
    }
    const p = clampFloatPos(d.ox + dx, d.oy + dy, d.w, window.innerWidth, window.innerHeight);
    setDragPos(p);
    setSnapHint(snapSide(p.x, d.w, window.innerWidth));
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setSnapHint(null);
    if (!d) return;
    if (dragPos) {
      setState(releaseDrag(state, dragPos.x, dragPos.y, d.w, window.innerWidth, window.innerHeight));
      setDragPos(null);
    }
    // sem dragPos: ou foi clique, ou deslizou na vertical já encaixado
  };

  const api: DrawerApi = {
    state, docked, drawerOpen: state.drawerOpen, toggle, toggleDock,
    dragProps: { onPointerDown: onDown, onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: onUp },
  };

  const posStyle: React.CSSProperties = dragPos
    ? { left: dragPos.x, top: dragPos.y }
    : state.dock === "left"
      ? { left: 0, top: state.y }
      : state.dock === "right"
        ? { right: 0, top: state.y }
        : { left: state.x, top: state.y };

  return (
    <>
      {snapHint && (
        <div
          aria-hidden
          className={`pointer-events-none fixed inset-y-0 z-[60] w-2 bg-emerald-400/50 shadow-[0_0_18px_rgba(52,211,153,0.8)] ${snapHint === "left" ? "left-0" : "right-0"}`}
        />
      )}
      <div
        ref={box}
        style={{
          ...posStyle,
          width: `min(${width}px, 94vw)`,
          zIndex,
          transform: closed ? `translateX(${state.dock === "left" ? "-100%" : "100%"})` : undefined,
          transition: dragPos ? "none" : "transform 300ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        className="absolute select-none"
      >
        {/* linguetinha: fica para fora da gaveta, aberta ou recolhida */}
        {docked && !dragPos && (
          <button
            onClick={() => { if (!tabDrag.current?.moved) toggle(); tabDrag.current = null; }}
            onPointerDown={(e) => {
              tabDrag.current = { sy: e.clientY, oy: state.y, moved: false };
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = tabDrag.current;
              if (!d) return;
              const dy = e.clientY - d.sy;
              if (Math.abs(dy) > 4) d.moved = true;
              if (d.moved) setState(moveTabY(state, d.oy + dy, window.innerHeight));
            }}
            onPointerUp={() => { /* clique tratado no onClick; arrasto já moveu */ }}
            onPointerCancel={() => { tabDrag.current = null; }}
            aria-label={state.drawerOpen ? `Recolher ${title} para a lateral` : `Abrir ${title}`}
            style={{
              width: TAB_WIDTH,
              ...(state.dock === "left" ? { right: -TAB_WIDTH } : { left: -TAB_WIDTH }),
            }}
            className={`group absolute top-3 flex ${showTabName ? "min-h-[84px]" : "min-h-[52px]"} cursor-grab touch-none flex-col items-center justify-center gap-1 border active:cursor-grabbing border-slate-600/80 bg-slate-900/95 py-2 text-slate-200 shadow-[0_6px_24px_rgba(0,0,0,0.5)] backdrop-blur-md transition hover:bg-slate-800 hover:text-emerald-300 ${
              state.dock === "left" ? "rounded-r-lg border-l-0" : "rounded-l-lg border-r-0"
            }`}
          >
            {state.dock === "left"
              ? (state.drawerOpen ? <ChevronLeft size={14} /> : <ChevronRight size={14} />)
              : (state.drawerOpen ? <ChevronRight size={14} /> : <ChevronLeft size={14} />)}
            {showTabName && (
              <span
                className="font-display text-[9px] font-bold tracking-[0.18em]"
                style={{ writingMode: "vertical-rl" }}
              >
                {title}
              </span>
            )}
            <GripVertical size={12} className="opacity-60" aria-hidden />
            {/* nome da gaveta como dica no hover (sem nome fixo na aba) */}
            {!showTabName && (
              <span
                aria-hidden
                className={`pointer-events-none absolute top-1/2 z-10 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-600/80 bg-slate-900/95 px-2 py-1 text-[10px] font-bold tracking-wide text-slate-100 opacity-0 shadow-[0_6px_24px_rgba(0,0,0,0.5)] transition-opacity duration-150 group-hover:opacity-100 ${
                  state.dock === "left" ? "left-full ml-2" : "right-full mr-2"
                }`}
              >
                {title}
              </span>
            )}
          </button>
        )}
        <div
          className={`overflow-hidden ${snapHint ? "ring-2 ring-emerald-400/80" : ""} ${className}`}
          style={closed ? { pointerEvents: "none" } : undefined}
          aria-hidden={closed || undefined}
        >
          {typeof children === "function" ? children(api) : children}
        </div>
      </div>
    </>
  );
}
