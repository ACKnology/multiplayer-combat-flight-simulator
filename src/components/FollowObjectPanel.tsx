"use client";
import { useEffect, useRef, useState } from "react";
import { Crosshair, MoveDiagonal, Plane, Ship, TowerControl } from "lucide-react";
import PanelShell from "./PanelShell";
import type { FollowObjectInfo } from "@/sim/engine";

/**
 * Fichinha do objeto seguido (Chris, 02/01/2027): janela completa como
 * as outras — gaveta lateral, mover, redimensionar, fechar (volta p/ a
 * própria aeronave) e minimizar/rolar, posição salva e coberta pelo
 * reset de janelas. Dados ao vivo conforme a fonte: identificação,
 * tipo, posição, velocidade, altitude/rumo, real × simulação.
 */
export default function FollowObjectPanel({
  info, myCallsign, onExit,
}: {
  info: FollowObjectInfo;
  myCallsign: string;
  onExit: () => void;
}) {
  const [width, setWidth] = useState(() => {
    try {
      const w = Number(localStorage.getItem("sbvs-follow-object-width"));
      return Number.isFinite(w) && w >= 220 && w <= 520 ? w : 300;
    } catch { return 300; }
  });
  useEffect(() => {
    try { localStorage.setItem("sbvs-follow-object-width", String(width)); } catch { /* */ }
  }, [width]);
  const drag = useRef<{ sx: number; w: number } | null>(null);
  // fechar a fichinha só esconde ela (segue seguindo; faixa no topo e
  // ESC continuam); trocar de alvo remonta e ela reaparece
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;

  const icon = info.kind === "ship" ? <Ship size={13} />
    : info.kind === "airport" ? <TowerControl size={13} />
    : <Crosshair size={13} />;
  const sourceBadge = info.real === null ? null : (
    <span className={`rounded px-1.5 py-0.5 text-[9px] font-black tracking-wider ${
      info.real ? "bg-emerald-500/25 text-emerald-300 ring-1 ring-emerald-500/60"
        : "bg-amber-500/25 text-amber-300 ring-1 ring-amber-500/60"}`}>
      {info.real ? "REAL" : "SIMULAÇÃO"}
    </span>
  );
  const rows: [string, string][] = [
    ["TIPO", info.typeLabel],
    ["POSIÇÃO", `${info.lat.toFixed(4)}°, ${info.lon.toFixed(4)}°`],
    ...(info.speedKt !== null ? [["VELOCIDADE", `${info.speedKt} kt`] as [string, string]] : []),
    ...(info.altFt !== null ? [["ALTITUDE", `${info.altFt.toLocaleString("pt-BR")} ft`] as [string, string]] : []),
    ...(info.headingDeg !== null ? [["RUMO", `${String(info.headingDeg).padStart(3, "0")}°`] as [string, string]] : []),
    ...info.extra,
  ];

  return (
    <PanelShell
      title="SEGUINDO"
      icon={icon}
      badge={sourceBadge}
      accent="sky"
      width={width}
      defaultPos={{ x: 16, y: 120 }}
      storageKey="follow-object"
      closable
      onClose={() => setHidden(true)}
      headerRight={(
        <span
          title="Arraste p/ redimensionar a fichinha"
          className="cursor-ew-resize touch-none rounded p-1 text-sky-500 transition hover:bg-white/10 hover:text-sky-200"
          onPointerDown={(e) => {
            drag.current = { sx: e.clientX, w: width };
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            e.preventDefault();
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (d) setWidth(Math.round(Math.max(220, Math.min(520, d.w + (e.clientX - d.sx)))));
          }}
          onPointerUp={() => { drag.current = null; }}
          onPointerCancel={() => { drag.current = null; }}
        >
          <MoveDiagonal size={13} />
        </span>
      )}
    >
      <div className="px-2.5 py-2">
        <div className="truncate font-display text-[13px] font-bold tracking-wide text-sky-100" title={info.name}>
          {info.name}
        </div>
        <dl className="mt-1.5 space-y-1">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-2 border-b border-slate-800/70 pb-1">
              <dt className="shrink-0 text-[9px] font-bold tracking-[0.14em] text-slate-500">{k}</dt>
              <dd className="min-w-0 truncate text-right font-mono text-[11px] text-slate-200" title={v}>{v}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-2 rounded bg-sky-950/50 px-2 py-1.5 text-[10px] leading-4 text-sky-200/90">
          Câmera seguindo o objeto — <b>o controle continua na sua aeronave ({myCallsign})</b>.
          Arraste p/ girar ao redor, roda p/ zoom.
        </div>
        <button
          onClick={onExit}
          className="mt-2 flex w-full items-center justify-center gap-1.5 rounded bg-sky-600/80 px-2 py-1.5 text-[11px] font-bold tracking-wider text-white transition hover:bg-sky-500"
        >
          <Plane size={12} /> VOLTAR P/ MINHA AERONAVE (ESC)
        </button>
      </div>
    </PanelShell>
  );
}
