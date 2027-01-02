"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AppWindow, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock,
  Gauge, GripVertical, Headphones, Lightbulb, Map as MapIcon, Plane, Radar,
  RadioTower, SatelliteDish, Settings, Trophy,
} from "lucide-react";
import {
  clampDrawerToViewport, clampFloatPos, drawerKeyAction, floatState, moveTabY, releaseDrag, sanitizeDrawer,
  shouldUndock, snapSide, tabGesture, toggleDrawer, TAB_WIDTH,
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
  /** chave de persistência (sbvs-drawer:<key>); identifica a gaveta
   *  para a tecla/botão do item alternar pelo estado visível */
  storageKey?: string;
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
  return { state, setState, storageKey };
}


/**
 * Registro das gavetas montadas, p/ a tecla/botão do item (R/M/J/Y/U,
 * OPÇÕES...) alternar pelo estado VISÍVEL (pedido do Chris,
 * 31/12/2026): gaveta fechada (só a lingueta) a tecla abre; aberta,
 * a tecla fecha de volta p/ a gaveta. Antes a tecla só alternava o
 * liga/desliga da janela — com a gaveta recolhida ela "fechava" e a
 * linguetinha sumia. A decisão pura é drawerKeyAction (lib/drawer).
 */
interface DrawerRegistryEntry {
  state: DrawerState;
  rolled: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
}
const drawerRegistry = new Map<string, DrawerRegistryEntry>();

/** gaveta desmontada (ATC/ADS-B fora de cena): prepara o estado
 *  persistido p/ nascer aberta e desenrolada quando a tecla ligar */
function preparePersistedOpen(key: string) {
  try {
    const raw = localStorage.getItem(`sbvs-drawer:${key}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      localStorage.setItem(
        `sbvs-drawer:${key}`,
        JSON.stringify({ ...parsed, drawerOpen: true }),
      );
    }
    // desenrola: radar/mapa/opções (sbvs-rolled) e PanelShell (open)
    localStorage.setItem(`sbvs-rolled:${key.replace(/^panel:/, "")}`, "0");
    if (key.startsWith("panel:")) {
      const panelKey = `sbvs-panel:${key.slice("panel:".length)}`;
      const rawPanel = localStorage.getItem(panelKey);
      const parsed = rawPanel ? (JSON.parse(rawPanel) as Record<string, unknown>) : {};
      localStorage.setItem(panelKey, JSON.stringify({ ...parsed, open: true }));
    }
  } catch {
    /* storage bloqueado: nasce no estado salvo que houver */
  }
}

/**
 * Alterna um item de gaveta pela tecla/botão dele. `key` é a chave do
 * useDrawer ("radar", "map", "options", "panel:radio",
 * "panel:liveatc", "panel:adsb"...); `windowOpen`/`setWindowOpen` são
 * o liga/desliga da janela na página.
 */
export function toggleDrawerWindow(
  key: string,
  windowOpen: boolean,
  setWindowOpen: (v: boolean) => void,
) {
  const entry = drawerRegistry.get(key);
  if (!entry) {
    // desmontada: a tecla só liga (já aberta) ou desliga a janela
    if (!windowOpen) preparePersistedOpen(key);
    setWindowOpen(!windowOpen);
    return;
  }
  switch (drawerKeyAction(entry.state, windowOpen, entry.rolled)) {
    case "open-window":
      entry.openDrawer();
      setWindowOpen(true);
      break;
    case "open-drawer":
      entry.openDrawer();
      break;
    case "close-drawer":
      entry.closeDrawer();
      break;
    case "close-window":
      setWindowOpen(false);
      break;
  }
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

/**
 * Recolher como a janela do rádio (pedido do Chris, 31/12/2026): TODA
 * janelinha rola/recolhe para cima virando uma faixa (só o cabeçalho)
 * quando flutuante, e rola para o lado quando encaixada/vinculada à
 * lateral (a linguetinha fica para reabrir). RollUp é o corpo que rola;
 * RollToggle é o botãozinho do cantinho, que escolhe a direção sozinho.
 */

/** estado "rolado p/ cima" de uma janela, persistido no navegador */
export function useRolled(storageKey: string): [boolean, (v: boolean) => void] {
  const [rolled, setRolledState] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return localStorage.getItem(`sbvs-rolled:${storageKey}`) === "1";
    } catch {
      return false;
    }
  });
  const setRolled = (v: boolean) => {
    setRolledState(v);
    try {
      localStorage.setItem(`sbvs-rolled:${storageKey}`, v ? "1" : "0");
    } catch {
      /* storage bloqueado */
    }
  };
  return [rolled, setRolled];
}

/** corpo da janela rolando para cima/baixo com animação (fica montado:
 *  canvas/estado não se perdem ao recolher e reabrir) */
export function RollUp({ rolled, children }: { rolled: boolean; children: ReactNode }) {
  return (
    <div
      aria-hidden={rolled || undefined}
      className="grid transition-[grid-template-rows] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
      style={{
        gridTemplateRows: rolled ? "0fr" : "1fr",
        pointerEvents: rolled ? "none" : undefined,
      }}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

/**
 * Botão de recolher igual ao do rádio: encaixada na lateral, rola para
 * o lado (some p/ fora, linguetinha fica); flutuante, rola para cima
 * virando faixa / desenrola para baixo.
 */
export function RollToggle({
  api, rolled, onToggleRolled, className = "", size = 13,
}: {
  api: DrawerApi;
  rolled: boolean;
  onToggleRolled: () => void;
  className?: string;
  size?: number;
}) {
  // encaixada: quem abre/fecha é a linguetinha FIXA na borda (mesma
  // posição aberta/fechada) — nada de setinha duplicada no canto do
  // título p/ procurar depois de abrir (Chris, 02/01/2027)
  if (api.docked) return null;
  return (
    <button
      onClick={onToggleRolled}
      title={rolled ? "Desenrolar a janela" : "Rolar para cima (vira uma faixa)"}
      aria-label={rolled ? "Desenrolar a janela" : "Rolar para cima"}
      className={className}
    >
      {rolled ? <ChevronDown size={size} /> : <ChevronUp size={size} />}
    </button>
  );
}

/** ícone representativo da janela p/ a abinha (pedido do Chris): com o
 *  nome desabilitado, no lugar do nome escrito fica o ícone; o nome
 *  continua aparecendo no hover. Reconhece pelo título do painel. */
function tabIconFor(title: string) {
  const t = title.toUpperCase();
  const size = 15;
  if (t.includes("RADAR")) return <Radar size={size} aria-hidden />;
  if (t.includes("MAPA")) return <MapIcon size={size} aria-hidden />;
  if (t.includes("OPÇ") || t.includes("CONFIG")) return <Settings size={size} aria-hidden />;
  if (t.includes("RÁDIO") || t.includes("RADIO") || t.includes("CHAT")) return <RadioTower size={size} aria-hidden />;
  if (t.includes("RELÓGIO") || t.includes("RELOGIO") || t.includes("CLIMA")) return <Clock size={size} aria-hidden />;
  if (t.includes("LUZ")) return <Lightbulb size={size} aria-hidden />;
  if (t.includes("PONTUA") || t.includes("SCORE")) return <Trophy size={size} aria-hidden />;
  if (t.includes("ATC")) return <Headphones size={size} aria-hidden />;
  if (t.includes("ADS-B") || t.includes("TRÁFEGO") || t.includes("TRAFEGO")) return <SatelliteDish size={size} aria-hidden />;
  if (t.includes("ACOMPANHANDO") || t.includes("VOO")) return <Plane size={size} aria-hidden />;
  if (t.includes("STATUS") || t.includes("INSTRUMENT")) return <Gauge size={size} aria-hidden />;
  return <AppWindow size={size} aria-hidden />;
}

interface Props {
  /** nome curto do painel (tooltip da linguetinha; escrito na aba só
   *  se a opção estiver ligada E a gaveta fechada) */
  title: string;
  /** ícone da abinha quando o nome está desabilitado (padrão: pelo título) */
  tabIcon?: ReactNode;
  width: number;
  drawer: DrawerHandle;
  zIndex?: number;
  /** classes do painel em si (borda, fundo, sombra...) */
  className?: string;
  /** chamado quando a lingueta abre a gaveta (ex.: expandir o conteúdo) */
  onOpenDrawer?: () => void;
  /** conteúdo rolado/recolhido (faixa): a tecla do item desenrola */
  rolled?: boolean;
  children: ReactNode | ((api: DrawerApi) => ReactNode);
}

export default function DrawerPanel({
  title, tabIcon, width, drawer, zIndex = 30, className = "", onOpenDrawer, rolled = false, children,
}: Props) {
  const { state, setState } = drawer;
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    sx: number; sy: number; ox: number; oy: number; w: number; undocked: boolean;
  } | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [snapHint, setSnapHint] = useState<DrawerSide | null>(null);
  // alça da linguetinha: clique (com tremida) abre/fecha, puxar p/
  // dentro abre / empurrar p/ fora fecha, arrastar na vertical move a
  // gaveta na lateral — decisão pura em tabGesture (lib/drawer)
  const tabDrag = useRef<{ sx: number; sy: number; oy: number } | null>(null);
  const tabNames = useDrawerTabNames();
  // nome escrito só na aba FECHADA e com a opção ligada; aberta não tem
  // abinha (recolhe pelo botãozinho no cantinho da própria janela)
  const showTabName = tabNames;

  // responsivo: acompanha o tamanho da tela (rotação/resize/celular) e
  // traz posição salva fora da tela atual para dentro, sem perder o estado
  const [vp, setVp] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1280,
    h: typeof window !== "undefined" ? window.innerHeight : 800,
  }));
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
    if (dragPos) return;
    const clamped = clampDrawerToViewport(state, width, vp.w, vp.h);
    if (clamped.x !== state.x || clamped.y !== state.y) setState(clamped);
  }, [state, width, vp, dragPos, setState]);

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

  // registro p/ a tecla/botão do item (toggleDrawerWindow): abrir
  // força gaveta aberta + desenrola (onOpenDrawer); fechar volta p/
  // a linguetinha sem desligar a janela
  const registryKey = drawer.storageKey;
  useEffect(() => {
    if (!registryKey) return;
    drawerRegistry.set(registryKey, {
      state,
      rolled,
      openDrawer: () => {
        onOpenDrawer?.();
        if (state.dock && !state.drawerOpen) {
          setState({ ...state, drawerOpen: true });
        }
      },
      closeDrawer: () => {
        if (state.dock && state.drawerOpen) {
          setState({ ...state, drawerOpen: false });
        }
      },
    });
    return () => {
      drawerRegistry.delete(registryKey);
    };
  }, [registryKey, state, rolled, onOpenDrawer, setState]);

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
          width: docked ? `min(${width}px, calc(100vw - ${TAB_WIDTH + 8}px))` : `min(${width}px, calc(100vw - 8px))`,
          zIndex,
        }}
        className="absolute select-none"
      >
        {/* linguetinha FIXA na borda (Chris, 02/01/2027): mesma posição
            na tela com a gaveta aberta ou fechada — só a seta muda de
            direção. A gaveta desliza a partir dela; clicar de novo no
            mesmo ponto fecha. */}
        {docked && !dragPos && (
          <button
            onClick={(e) => {
              // ponteiro: quem alterna é o pointerup (o clique pode ser
              // suprimido após captura/arrasto); teclado (detail 0) aqui
              if (e.detail === 0) toggle();
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return; // botão direito é mouse-controle
              tabDrag.current = { sx: e.clientX, sy: e.clientY, oy: state.y };
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = tabDrag.current;
              if (!d || !state.dock) return;
              const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
              // só o arrasto vertical move durante o gesto; clique e
              // puxão horizontal decidem ao soltar (tabGesture)
              if (tabGesture(state.dock, state.drawerOpen, dx, dy) === "move") {
                setState(moveTabY(state, d.oy + dy, window.innerHeight));
              }
            }}
            onPointerUp={(e) => {
              const d = tabDrag.current;
              tabDrag.current = null;
              if (!d || !state.dock) return;
              const g = tabGesture(
                state.dock, state.drawerOpen, e.clientX - d.sx, e.clientY - d.sy,
              );
              if (g === "toggle") toggle();
              else if (g === "open" && !state.drawerOpen) toggle();
              else if (g === "close" && state.drawerOpen) toggle();
              // "move": a altura já foi aplicada durante o arrasto
            }}
            onPointerCancel={() => { tabDrag.current = null; }}
            onLostPointerCapture={() => { tabDrag.current = null; }}
            aria-label={state.drawerOpen ? `Fechar ${title}` : `Abrir ${title}`}
            aria-expanded={state.drawerOpen}
            title={state.drawerOpen ? `Fechar ${title} (a lingueta fica aqui)` : `Abrir ${title}`}
            style={{
              width: TAB_WIDTH,
              zIndex: 10,
              ...(state.dock === "left" ? { left: 0 } : { right: 0 }),
            }}
            className={`group absolute top-3 flex ${showTabName ? "min-h-[84px]" : "min-h-[52px]"} cursor-grab touch-none flex-col items-center justify-start gap-1 border active:cursor-grabbing border-slate-600/80 bg-slate-900/95 py-2 text-slate-200 shadow-[0_6px_24px_rgba(0,0,0,0.5)] backdrop-blur-md transition hover:bg-slate-800 hover:text-emerald-300 ${
              state.dock === "left" ? "rounded-r-lg border-l-0" : "rounded-l-lg border-r-0"
            }`}
          >
            {state.dock === "left"
              ? (state.drawerOpen ? <ChevronLeft size={14} /> : <ChevronRight size={14} />)
              : (state.drawerOpen ? <ChevronRight size={14} /> : <ChevronLeft size={14} />)}
            {showTabName ? (
              <span
                className="font-display text-[9px] font-bold tracking-[0.18em]"
                style={{ writingMode: "vertical-rl" }}
              >
                {title}
              </span>
            ) : (
              /* nome desabilitado: no lugar do nome escrito, o ícone */
              <span className="flex items-center justify-center text-emerald-300/90">
                {tabIcon ?? tabIconFor(title)}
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
          className={`overflow-x-hidden overflow-y-auto overscroll-contain ${snapHint ? "ring-2 ring-emerald-400/80" : ""} ${className}`}
          style={{
            ...(closed ? { pointerEvents: "none" as const } : {}),
            // desliza a partir da lingueta fixa: fechada some p/ fora,
            // aberta encosta ao lado dela (lingueta não sai do lugar)
            transform: docked && !dragPos
              ? closed
                ? `translateX(${state.dock === "left" ? "-100%" : "100%"})`
                : `translateX(${state.dock === "left" ? TAB_WIDTH : -TAB_WIDTH}px)`
              : undefined,
            transition: dragPos ? "none" : "transform 300ms cubic-bezier(0.22, 1, 0.36, 1)",
            // nunca mais alto que a tela: o excesso rola dentro da janela
            maxHeight: `calc(100dvh - ${Math.max(8, Math.min(state.y, vp.h - 64))}px - 8px)`,
          }}
          aria-hidden={closed || undefined}
        >
          {typeof children === "function" ? children(api) : children}
        </div>
      </div>
    </>
  );
}
