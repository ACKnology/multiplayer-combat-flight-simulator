"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LiveFlightInfo, LiveInfo } from "@/sim/liveTraffic";
import type { FlightRouteInfo } from "@/app/api/adsb/route/route";
import PanelShell from "./PanelShell";
import {
  SatelliteDish, Plane, TrendingUp, TrendingDown, Minus, TriangleAlert, WifiOff, CircleParking,
  Headphones, Video, ArrowRight, Pin,
} from "lucide-react";

const fmt = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 0 });

function VsIcon({ fpm }: { fpm: number }) {
  if (fpm > 300) return <TrendingUp size={11} className="text-emerald-400" />;
  if (fpm < -300) return <TrendingDown size={11} className="text-sky-400" />;
  return <Minus size={11} className="text-slate-500" />;
}

interface Props {
  adsb: LiveInfo;
  onSelect?: (hex: string) => void;
  onListenAtc?: (hex: string) => void;
  onFollow3d?: (hex: string) => void;
  onTogglePin?: (hex: string, on: boolean) => void;
  selectedHex?: string | null;
  followHex?: string | null;
  routeInfo?: FlightRouteInfo | null;
}

const ROW_H = 48; // altura da linha fechada (px); selecionada expande
const SEL_EXTRA = 86;
const VIEW_H = 340; // teto da área rolável (antes 38vh)
const OVERSCAN = 6;

interface RowProps {
  f: LiveFlightInfo;
  isSel: boolean;
  isFol: boolean;
  routeInfo?: FlightRouteInfo | null;
  onSelect?: (hex: string) => void;
  onListenAtc?: (hex: string) => void;
  onFollow3d?: (hex: string) => void;
  onTogglePin?: (hex: string, on: boolean) => void;
}

/** Linha memoizada: com centenas de contatos e lista atualizando 2×/s,
 *  só re-renderiza quem mudou de verdade no que aparece na tela. */
const FlightRow = memo(function FlightRow({
  f, isSel, isFol, routeInfo, onSelect, onListenAtc, onFollow3d, onTogglePin,
}: RowProps) {
  const hasRoute = isSel && routeInfo && (routeInfo.origin || routeInfo.destination);
  return (
    <div
      onClick={() => onSelect?.(f.hex)}
      title={onSelect ? "Clique para selecionar este voo" : undefined}
      className={`rounded-md border px-2 py-1 transition-colors ${onSelect ? "cursor-pointer" : ""} ${
        isFol
          ? "border-sky-400 bg-sky-500/20 ring-1 ring-sky-400"
          : isSel
            ? "border-amber-400/80 bg-amber-500/10 ring-1 ring-amber-400/50"
            : f.emergency
              ? "animate-pulse border-red-500/70 bg-red-950/40"
              : "border-slate-800/80 bg-slate-900/50 hover:border-amber-600/50 hover:bg-slate-900"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          {f.emergency ? (
            <TriangleAlert size={12} className="shrink-0 text-red-400" />
          ) : f.onGround ? (
            <CircleParking size={12} className="shrink-0 text-slate-500" />
          ) : (
            <Plane size={12} className={`shrink-0 ${isFol ? "text-sky-300" : "text-amber-300"}`} />
          )}
          <span className={`truncate font-display text-[13px] font-bold tracking-wide ${f.emergency ? "text-red-300" : "text-slate-100"}`}>{f.cs}</span>
          <span className="shrink-0 rounded bg-slate-800 px-1 py-px font-mono text-[8px] text-slate-400">{f.type}</span>{f.pinned && <Pin size={10} className="shrink-0 text-amber-300" />}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-amber-200">
          {f.onGround ? "SOLO" : f.altFt >= 18000 ? `FL${Math.round(f.altFt / 100)}` : `${fmt(f.altFt)} ft`}
        </span>
      </div>
      <div className="mt-0.5 flex items-center justify-between font-mono text-[9px] text-slate-500">
        <span className="flex items-center gap-1">
          <VsIcon fpm={f.onGround ? 0 : f.vsFpm} />
          {f.onGround ? "no pátio/pista" : `${f.vsFpm > 0 ? "+" : ""}${fmt(f.vsFpm)} fpm`}
          {f.reg && <span className="ml-1 truncate text-slate-600">· {f.reg}</span>}
        </span>
        <span className="shrink-0">{f.gsKt} kt · <b className="text-slate-400">{f.distKm.toFixed(1)} km</b></span>
      </div>
      {f.emergency && (
        <div className="mt-0.5 font-mono text-[8px] font-bold tracking-widest text-red-400">⚠ SQUAWK DE EMERGÊNCIA — TRÁFEGO PRIORITÁRIO</div>
      )}
      {isSel && (
        <div className="mt-1.5 space-y-1.5 border-t border-slate-700/60 pt-1.5" onClick={(e) => e.stopPropagation()}>
          {hasRoute && (
            <div className="flex items-center justify-between rounded bg-slate-900/90 px-2 py-1 font-mono text-[9px] text-slate-200">
              <span className="flex items-center gap-1 font-bold text-amber-300">
                {routeInfo.origin?.iata || routeInfo.origin?.icao || "—"}
                <ArrowRight size={10} className="text-slate-500" />
                {routeInfo.destination?.iata || routeInfo.destination?.icao || "—"}
              </span>
              <span className="truncate pl-2 text-[8px] text-slate-400">
                {routeInfo.origin?.city || ""}{routeInfo.origin?.city && routeInfo.destination?.city ? " → " : ""}{routeInfo.destination?.city || ""}
              </span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-1">
            {onFollow3d && (
              <button
                onClick={() => onFollow3d(f.hex)}
                className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 text-[9px] font-bold transition ${
                  isFol ? "bg-sky-500 text-slate-950 hover:bg-sky-400" : "bg-sky-900/70 text-sky-200 hover:bg-sky-800"
                }`}
              >
                <Video size={11} /> {isFol ? "VOLTAR (ESC)" : "ACOMPANHAR 3D"}
              </button>
            )}
            {onTogglePin && (
              <button
                onClick={() => onTogglePin(f.hex, !f.pinned)}
                title={f.pinned ? "Desmarcar: volta a poder desaparecer" : "Marcar p/ permanecer: nunca some"}
                className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 text-[9px] font-bold transition ${
                  f.pinned ? "bg-amber-400 text-slate-950 hover:bg-amber-300" : "bg-amber-900/70 text-amber-200 hover:bg-amber-800"
                }`}
              >
                <Pin size={11} /> {f.pinned ? "MARCADO ✓" : "PERMANECER"}
              </button>
            )}
            {onListenAtc && (
              <button
                onClick={() => onListenAtc(f.hex)}
                className="flex items-center justify-center gap-1 rounded bg-emerald-900/70 px-1.5 py-1 text-[9px] font-bold text-emerald-200 transition hover:bg-emerald-800"
              >
                <Headphones size={11} /> OUVIR ATC
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}, (a, b) =>
  a.isSel === b.isSel && a.isFol === b.isFol
  && (!a.isSel || a.routeInfo === b.routeInfo)
  && a.f.hex === b.f.hex && a.f.cs === b.f.cs && a.f.type === b.f.type
  && a.f.reg === b.f.reg && a.f.onGround === b.f.onGround
  && a.f.emergency === b.f.emergency && a.f.pinned === b.f.pinned
  && Math.round(a.f.altFt / 100) === Math.round(b.f.altFt / 100)
  && a.f.gsKt === b.f.gsKt
  && Math.round(a.f.vsFpm / 100) === Math.round(b.f.vsFpm / 100)
  && Math.round(a.f.distKm * 10) === Math.round(b.f.distKm * 10));

function LiveTrafficPanel({
  adsb, onSelect, onListenAtc, onFollow3d, onTogglePin, selectedHex, followHex, routeInfo,
}: Props) {
  const live = adsb.status === "live";
  const offline = adsb.status === "offline";
  const reconnecting = adsb.status === "reconnecting";

  // busca com debounce: digitar não filtra centenas de contatos a cada tecla
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query.trim().toLowerCase()), 150);
    return () => window.clearTimeout(t);
  }, [query]);
  const flights = useMemo(() => {
    if (!debounced) return adsb.flights;
    return adsb.flights.filter((f) =>
      f.cs.toLowerCase().includes(debounced)
      || f.type.toLowerCase().includes(debounced)
      || f.reg.toLowerCase().includes(debounced)
      || f.hex.includes(debounced));
  }, [adsb.flights, debounced]);

  // virtualização: só as linhas visíveis (+ folga) existem no DOM,
  // mesmo com centenas de contatos no alcance de 500 km
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const offsets = useMemo(() => {
    const out = new Array<number>(flights.length + 1);
    out[0] = 0;
    for (let i = 0; i < flights.length; i++) {
      out[i + 1] = out[i] + ROW_H + (flights[i].hex === selectedHex ? SEL_EXTRA : 0);
    }
    return out;
  }, [flights, selectedHex]);
  const totalH = offsets[flights.length];
  let start = 0;
  while (start < flights.length && offsets[start + 1] < scrollTop) start++;
  start = Math.max(0, start - OVERSCAN);
  let end = start;
  while (end < flights.length && offsets[end] < scrollTop + VIEW_H) end++;
  end = Math.min(flights.length, end + OVERSCAN);
  const visible = flights.slice(start, end);

  // callbacks estáveis p/ a memoização das linhas valer
  const cbRef = useRef({ onSelect, onListenAtc, onFollow3d, onTogglePin });
  cbRef.current = { onSelect, onListenAtc, onFollow3d, onTogglePin };
  const stableSelect = useCallback((hex: string) => cbRef.current.onSelect?.(hex), []);
  const stableListen = useCallback((hex: string) => cbRef.current.onListenAtc?.(hex), []);
  const stableFollow = useCallback((hex: string) => cbRef.current.onFollow3d?.(hex), []);
  const stablePin = useCallback((hex: string, on: boolean) => cbRef.current.onTogglePin?.(hex, on), []);

  return (
    <PanelShell
      title="TRÁFEGO REAL PRÓXIMO · ADS-B"
      icon={<SatelliteDish size={14} />}
      accent="amber"
      width={284}
      storageKey="adsb"
      defaultPos={{ x: typeof window !== "undefined" ? window.innerWidth - 298 : 960, y: 96 }}
      badge={
        <span className={`ml-0.5 inline-block h-2 w-2 rounded-full ${live ? "animate-pulse bg-emerald-400" : offline ? "bg-red-500" : reconnecting ? "animate-pulse bg-amber-400" : "animate-ping bg-amber-400"}`} />
      }
      collapsedHint={<span className="font-mono text-[10px] text-slate-400">{adsb.count}/{adsb.total}</span>}
    >
      <div className="flex items-center justify-between px-3 py-1.5 text-[9px] text-slate-500">
        {offline || reconnecting ? (
          <span className={`flex items-center gap-1.5 ${offline ? "text-red-400" : "text-amber-300"}`}>
            <WifiOff size={11} />
            Sem sinal ADS-B — reconectando há {adsb.ageSec}s
            {adsb.retryInSec > 0 ? ` · nova tentativa em ${adsb.retryInSec}s` : ""}
            {reconnecting ? " · posições extrapoladas" : ""}
          </span>
        ) : live ? (
          <span className="truncate">fonte <b className="text-amber-300/90">{adsb.source}</b> · há {adsb.ageSec}s · lista até {adsb.listRadiusKm} km ({adsb.flights.length}) · mapa 500 km</span>
        ) : (
          <span className="animate-pulse text-amber-300/80">conectando aos receptores ADS-B…</span>
        )}
        <kbd className="ml-1 shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[8px] text-slate-400">U</kbd>
      </div>

      <div className="px-2 pb-1.5">
        <input
          value={query}
          onChange={(e) => { setQuery(e.target.value); scrollRef.current?.scrollTo({ top: 0 }); }}
          placeholder="Buscar voo, tipo ou matrícula…"
          className="w-full rounded-md border border-slate-800 bg-slate-900/70 px-2 py-1 text-[11px] text-slate-100 outline-none placeholder:text-slate-600 focus:border-amber-600/60"
        />
      </div>

      <div
        ref={scrollRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="overflow-y-auto px-2 pb-2 [scrollbar-gutter:stable]"
        style={{ height: Math.min(VIEW_H, Math.max(ROW_H, totalH)) }}
      >
        {flights.length === 0 && live && (
          <div className="px-2 py-3 text-center text-[10px] text-slate-500">
            {debounced ? "Nenhum voo casa com a busca." : "Nenhuma aeronave transmitindo perto de você agora."}
          </div>
        )}
        <div style={{ height: totalH, position: "relative" }}>
          <div style={{ transform: `translateY(${offsets[start]}px)` }} className="space-y-1">
            {visible.map((f) => (
              <FlightRow
                key={f.hex}
                f={f}
                isSel={selectedHex === f.hex}
                isFol={followHex === f.hex}
                routeInfo={selectedHex === f.hex ? routeInfo : null}
                onSelect={onSelect ? stableSelect : undefined}
                onListenAtc={onListenAtc ? stableListen : undefined}
                onFollow3d={onFollow3d ? stableFollow : undefined}
                onTogglePin={onTogglePin ? stablePin : undefined}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="border-t border-slate-800/70 px-3 py-1 text-center text-[8px] tracking-[0.18em] text-slate-600">
        CLIQUE NO VOO: ESCOLHA ACOMPANHAR 3D OU OUVIR ATC
      </div>
    </PanelShell>
  );
}

/** memo: snapshot sai a 12×/s, mas o info() devolve o mesmo objeto por
 *  500 ms — sem mudança na lista/seleção, o painel nem re-renderiza */
export default memo(LiveTrafficPanel, (a, b) =>
  a.adsb === b.adsb
  && a.selectedHex === b.selectedHex
  && a.followHex === b.followHex
  && a.routeInfo === b.routeInfo
  && Boolean(a.onSelect) === Boolean(b.onSelect)
  && Boolean(a.onListenAtc) === Boolean(b.onListenAtc)
  && Boolean(a.onFollow3d) === Boolean(b.onFollow3d)
  && Boolean(a.onTogglePin) === Boolean(b.onTogglePin));
