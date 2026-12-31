"use client";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, X, GripVertical, PanelLeft, PictureInPicture2 } from "lucide-react";
import DrawerPanel, { useDrawer } from "./DrawerPanel";

const ACCENT = {
  sky: "border-sky-900/50 bg-sky-950/40 text-sky-300",
  amber: "border-amber-900/40 bg-amber-950/30 text-amber-300",
  emerald: "border-emerald-900/50 bg-emerald-950/40 text-emerald-300",
  slate: "border-slate-800 bg-slate-900/80 text-slate-300",
} as const;

interface Props {
  title: string;
  icon?: ReactNode;
  badge?: ReactNode;
  accent?: keyof typeof ACCENT;
  width?: number;
  defaultPos: { x: number; y: number };
  storageKey?: string;
  collapsible?: boolean;
  closable?: boolean;
  onClose?: () => void;
  /** conteúdo expandido (controlado); sem isto, o próprio painel guarda */
  open?: boolean;
  onToggle?: (v: boolean) => void;
  children: ReactNode;
  /** conteúdo exibido quando recolhido (ex.: contagem) */
  collapsedHint?: ReactNode;
  headerRight?: ReactNode;
  /** permite elevar a janela acima das demais (ex.: configurações abertas) */
  zIndex?: number;
}

/**
 * Base de todas as janelas do HUD — agora como gavetinha lateral
 * (pedido do Chris, 31/12/2026): arrastar até perto da borda esquerda/
 * direita encaixa magnético como gaveta com linguetinha para fora;
 * apertar a lingueta desliza para dentro/fora; arrastar a gaveta aberta
 * para longe da borda destaca e volta a flutuar (ou vira gavetinha do
 * outro lado). O botão de gaveta no cabeçalho encaixa/destaca sem arrastar.
 *
 * Recolher NUNCA faz o painel sumir: flutuando, recolhe para o cabeçalho;
 * encaixado, desliza para fora e a linguetinha fica para reabrir.
 * O arraste fica restrito à alça/título para os botões funcionarem.
 */
export default function PanelShell({
  title, icon, badge, accent = "slate", width = 300, defaultPos, storageKey,
  collapsible = true, closable = false, onClose, open, onToggle, children, collapsedHint, headerRight, zIndex = 30,
}: Props) {
  const drawer = useDrawer(
    storageKey ? `panel:${storageKey}` : undefined,
    defaultPos,
    storageKey ? `sbvs-panel:${storageKey}` : undefined,
  );
  const [isOpen, setIsOpen] = useState(() => {
    if (open !== undefined) return open;
    if (!storageKey || typeof window === "undefined") return true;
    try {
      const raw = localStorage.getItem(`sbvs-panel:${storageKey}`);
      const legacy = raw ? (JSON.parse(raw) as { open?: boolean }) : null;
      return legacy?.open ?? true;
    } catch {
      return true;
    }
  });
  const shown = open ?? isOpen;

  useEffect(() => {
    if (open !== undefined) setIsOpen(open);
  }, [open]);

  useEffect(() => {
    if (!storageKey) return;
    try {
      // mantém a chave antiga só com o estado recolhido/expandido
      const raw = localStorage.getItem(`sbvs-panel:${storageKey}`);
      const legacy = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      localStorage.setItem(`sbvs-panel:${storageKey}`, JSON.stringify({ ...legacy, open: shown }));
    } catch {
      /* storage cheio/bloqueado */
    }
  }, [shown, storageKey]);

  const setShown = (v: boolean) => {
    setIsOpen(v);
    onToggle?.(v);
  };

  return (
    <DrawerPanel
      title={title}
      width={width}
      drawer={drawer}
      zIndex={zIndex}
      className="rounded-lg border border-slate-700/70 bg-slate-950/92 shadow-[0_6px_30px_rgba(0,0,0,0.45)] backdrop-blur-md"
      onOpenDrawer={() => setShown(true)}
    >
      {(api) => (
        <>
          <div className={`flex items-center gap-1 border-b px-1.5 py-1.5 ${ACCENT[accent]}`}>
            {/* handler de arraste — os 6 pontos */}
            <span
              {...api.dragProps}
              title="Arraste para mover · solte perto da borda p/ virar gavetinha lateral"
              className="flex h-6 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-current/70 transition hover:bg-white/10 hover:text-current active:cursor-grabbing"
            >
              <GripVertical size={15} />
            </span>
            {icon}
            <span
              {...api.dragProps}
              title="Arraste o título para mover · solte perto da borda p/ virar gavetinha lateral"
              className="-my-0.5 cursor-grab touch-none truncate px-0.5 font-display text-[11px] font-bold tracking-[0.2em] active:cursor-grabbing"
            >
              {title}
            </span>
            {badge}
            <span className="ml-auto flex shrink-0 items-center gap-0.5">
              {headerRight}
              {!shown && collapsedHint}
              <button
                onClick={api.toggleDock}
                title={api.docked
                  ? "Destacar da lateral e flutuar no meio da tela"
                  : "Encaixar como gavetinha na lateral (ou arraste até a borda)"}
                className="rounded p-1 text-current/70 transition hover:bg-white/10 hover:text-current"
              >
                {api.docked ? <PictureInPicture2 size={13} /> : <PanelLeft size={13} />}
              </button>
              {collapsible && (
                <button
                  onClick={() => (api.docked ? api.toggle() : setShown(!shown))}
                  title={api.docked
                    ? "Recolher para a lateral (a linguetinha fica p/ reabrir)"
                    : shown ? "Recolher" : "Expandir"}
                  className="rounded p-1 text-current/70 transition hover:bg-white/10 hover:text-current"
                >
                  {api.docked
                    ? (api.state.dock === "left" ? <ChevronLeft size={13} /> : <ChevronRight size={13} />)
                    : shown ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
              )}
              {closable && (
                <button onClick={onClose} title="Fechar e encerrar o stream"
                  className="rounded p-1 text-current/70 transition hover:bg-white/10 hover:text-current">
                  <X size={13} />
                </button>
              )}
            </span>
          </div>
          {shown && <div className="max-h-[calc(100vh-220px)] overflow-y-auto">{children}</div>}
        </>
      )}
    </DrawerPanel>
  );
}
