"use client";
import type { LiveFollowState } from "@/sim/liveTraffic";
import type { FlightRouteInfo } from "@/app/api/adsb/route/route";
import { useEffect, useState } from "react";
import { ArrowRight, Plane, VideoOff, Compass, Gauge, Mountain, GripVertical, PanelLeft, PictureInPicture2 } from "lucide-react";
import DrawerPanel, { RollToggle, RollUp, useDrawer } from "./DrawerPanel";

const fmt = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 0 });

interface Props {
  flight: LiveFollowState["info"];
  route: FlightRouteInfo | null;
  onExit: () => void;
  /** Frente 8: simulado avariado × fantasma real (checkbox) */
  followMode?: "simulated" | "ghost";
  onFollowMode?: (mode: "simulated" | "ghost") => void;
}

/**
 * Cartão exibido na tela durante o acompanhamento 3D de um voo ADS-B real.
 * Mostra Origem/Destino, Altitude, Velocidade, Razão vertical, Proa e controles da câmera livre.
 */
export default function AdsbFollowOverlay({ flight, route, onExit, followMode = "simulated", onFollowMode }: Props) {
  const orig = route?.origin;
  const dest = route?.destination;
  const reg = route?.registration || flight.reg;
  const model = route?.aircraftName || flight.desc || flight.type;
  // cartão como gavetinha lateral, igual aos outros painéis
  const drawer = useDrawer(
    "adsb-follow",
    { x: typeof window !== "undefined" ? Math.max(8, window.innerWidth / 2 - 220) : 400, y: 56 },
    "sbvs-hud-adsb-follow",
  );
  const [open, setOpen] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem("sbvs-hud-adsb-follow-open") === "0") setOpen(false);
    } catch { /* storage bloqueado */ }
  }, []);
  const toggleOpen = () => {
    const o = !open;
    setOpen(o);
    try { localStorage.setItem("sbvs-hud-adsb-follow-open", o ? "1" : "0"); } catch { /* idem */ }
  };

  return (
    <DrawerPanel
      title="ACOMPANHANDO"
      width={440}
      // acima das outras gavetas (z-30): a linguetinha nunca fica sob
      // outra janela encaixada na mesma lateral (Chris, 02/01/2027)
      zIndex={35}
      drawer={drawer}
      className="pointer-events-auto relative rounded-lg border border-sky-500/70 bg-slate-950/90 px-4 py-3 shadow-[0_12px_40px_rgba(14,165,233,0.25)] backdrop-blur-md"
      onOpenDrawer={() => setOpen(true)}
      rolled={!open}
    >
      {(api) => (
      <div data-adsb-card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span {...api.dragProps}
            title="Arraste para mover o quadro · solte perto da borda p/ virar gavetinha"
            className="flex h-6 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-sky-300/70 transition hover:bg-white/10 hover:text-sky-200 active:cursor-grabbing">
            <GripVertical size={15} />
          </span>
          <Plane size={16} className="shrink-0 text-sky-300" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-display text-lg font-black tracking-wider text-white">{flight.cs}</span>
              {reg && <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[9px] text-amber-300">{reg}</span>}
              <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-[9px] text-sky-300">{flight.type}</span>
            </div>
            <div className="truncate text-[10px] text-slate-400">
              {route?.airline ? `${route.airline} · ` : ""}{model}
            </div>
          </div>
        </div>
        <button onClick={api.toggleDock} title={api.docked ? "Destacar da lateral e flutuar" : "Encaixar como gavetinha na lateral"}
          className="shrink-0 rounded p-1 text-sky-300/70 transition hover:bg-white/10 hover:text-sky-200">
          {api.docked ? <PictureInPicture2 size={14} /> : <PanelLeft size={14} />}
        </button>
        <RollToggle api={api} rolled={!open} onToggleRolled={toggleOpen} size={14}
          className="shrink-0 rounded p-1 text-sky-300/70 transition hover:bg-white/10 hover:text-sky-200" />
        <button
          onClick={onExit}
          className="flex shrink-0 items-center gap-1.5 rounded bg-sky-500 px-2.5 py-1.5 text-[10px] font-black tracking-wider text-slate-950 transition hover:bg-sky-400"
        >
          <VideoOff size={12} /> MEU AVIÃO (ESC)
        </button>
      </div>

      <RollUp rolled={!open}>
      {flight.ruptured && (
        <div className="mt-2.5 rounded-md border border-red-500/60 bg-red-950/50 px-3 py-2">
          <div className="text-[10px] font-black tracking-wider text-red-300">
            ⚠ CÓPIA ROMPIDA — {flight.severity === "leve" ? "PAN-PAN" : "MAYDAY"} · {flight.damageSummary ?? "avariada"}
            {flight.destIcao ? ` · alternativa ${flight.destIcao} pista ${flight.destIdent ?? ""}` : ""}
            {flight.divergenceKm !== undefined ? ` · divergência ${flight.divergenceKm.toFixed(1)} km` : ""}
            {flight.ghostLost ? " · sinal real perdido (sem fantasma)" : ""}
          </div>
          <label className="mt-1.5 flex cursor-pointer items-center gap-2 text-[11px] font-bold text-sky-200">
            <input
              type="checkbox"
              checked={followMode === "ghost"}
              disabled={flight.ghostLost}
              onChange={(ev) => onFollowMode?.(ev.target.checked ? "ghost" : "simulated")}
              className="h-4 w-4 accent-sky-400"
            />
            Acompanhar voo real (fantasma translúcido)
          </label>
          <div className="mt-0.5 text-[9px] leading-3 text-slate-400">
            Desmarcado: câmera na cópia simulada avariada, voando pela física.
            Marcado: câmera onde o avião de verdade está agora.
          </div>
        </div>
      )}
      {/* Origem e Destino */}
      <div className="mt-2.5 flex items-center justify-between rounded-md border border-slate-800 bg-slate-900/70 px-3 py-1.5">
        <div className="min-w-0">
          <div className="text-[8px] font-bold tracking-widest text-slate-500">ORIGEM</div>
          <div className="font-display text-sm font-bold text-slate-100">
            {orig ? `${orig.iata || orig.icao}` : "—"}
            {orig?.city && <span className="ml-1.5 font-sans text-[10px] font-normal text-slate-400">{orig.city}</span>}
          </div>
        </div>
        <ArrowRight size={15} className="mx-2 shrink-0 text-sky-400" />
        <div className="min-w-0 text-right">
          <div className="text-[8px] font-bold tracking-widest text-slate-500">DESTINO</div>
          <div className="font-display text-sm font-bold text-slate-100">
            {dest ? `${dest.iata || dest.icao}` : "—"}
            {dest?.city && <span className="ml-1.5 font-sans text-[10px] font-normal text-slate-400">{dest.city}</span>}
          </div>
        </div>
      </div>

      {/* Telemetria básica */}
      <div className="mt-2 grid grid-cols-4 gap-2 text-center font-mono">
        <div className="rounded bg-slate-900/60 px-2 py-1">
          <div className="flex items-center justify-center gap-1 text-[8px] text-slate-500"><Mountain size={9} /> ALTITUDE</div>
          <div className="text-xs font-bold text-amber-300">
            {flight.onGround ? "SOLO" : flight.altFt >= 18000 ? `FL${Math.round(flight.altFt / 100)}` : `${fmt(flight.altFt)} ft`}
          </div>
        </div>
        <div className="rounded bg-slate-900/60 px-2 py-1">
          <div className="flex items-center justify-center gap-1 text-[8px] text-slate-500"><Gauge size={9} /> VELOCIDADE</div>
          <div className="text-xs font-bold text-emerald-300">{flight.gsKt} kt</div>
        </div>
        <div className="rounded bg-slate-900/60 px-2 py-1">
          <div className="text-[8px] text-slate-500">V/S</div>
          <div className={`text-xs font-bold ${flight.vsFpm > 300 ? "text-emerald-300" : flight.vsFpm < -300 ? "text-sky-300" : "text-slate-300"}`}>
            {flight.onGround ? "0" : `${flight.vsFpm > 0 ? "+" : ""}${fmt(flight.vsFpm)}`}
          </div>
        </div>
        <div className="rounded bg-slate-900/60 px-2 py-1">
          <div className="flex items-center justify-center gap-1 text-[8px] text-slate-500"><Compass size={9} /> PROA</div>
          <div className="text-xs font-bold text-slate-200">{String(Math.round(flight.trackDeg) % 360).padStart(3, "0")}°</div>
        </div>
      </div>

      <div className="mt-1.5 flex items-center justify-between text-[9px] text-slate-500">
        <span>🖱 Arraste o mouse p/ girar · Roda p/ zoom · Duplo clique centraliza</span>
        <span className="font-mono">{flight.distKm.toFixed(1)} km{flight.squawk ? ` · SQK ${flight.squawk}` : ""}</span>
      </div>
      </RollUp>
      </div>
      )}
    </DrawerPanel>
  );
}
