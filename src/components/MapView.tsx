"use client";
import { useEffect, useRef, useState } from "react";
import type { FlightEngine, FollowKind, MapData } from "@/sim/engine";
import { loadImage, merc, mercDeltaX, tileUrls, unmerc } from "@/sim/geo";
import { altColor, ALT_GRADIENT_CSS, ALT_LEGEND } from "@/sim/altColor";
import {
  Map as MapIcon, Satellite, MapPin, Plus, Minus, LocateFixed, Plane, Tag, X, Crosshair,
  GripVertical, GripHorizontal, PanelLeft, PictureInPicture2,
} from "lucide-react";
import DrawerPanel, { RollToggle, RollUp, useDrawer, useRolled } from "./DrawerPanel";
import { initialMapCenter, panCenter, type LatLon } from "@/lib/mapPan";

type MapStyle = "esri" | "osm";

interface Props {
  engineRef: React.RefObject<FlightEngine | null>;
  open: boolean;
  onClose: () => void;
  labels: boolean;
  setLabels: (v: boolean) => void;
  onSelectFlight?: (hex: string) => void;
  /** clique num objeto do mapa: câmera segue (navio/NPC/ADS-B/multiplayer/aeroporto) */
  onFollowObject?: (kind: FollowKind, id: string, name: string) => void;
  /** clique na própria aeronave: volta p/ ela */
  onFollowSelf?: () => void;
}

export interface MapHit { kind: FollowKind | "self"; id: string; name: string; px: number; py: number }

const tileCache = new Map<string, HTMLImageElement | "err" | "loading">();

function getTile(style: MapStyle, z: number, x: number, y: number, onLoad: () => void): HTMLImageElement | null {
  const n = 2 ** z;
  const wx = ((x % n) + n) % n;
  if (y < 0 || y >= n) return null;
  const k = `${style}/${z}/${wx}/${y}`;
  const cur = tileCache.get(k);
  if (cur && cur !== "err" && cur !== "loading") return cur;
  if (cur === "err" || cur === "loading") return null;
  tileCache.set(k, "loading");
  loadImage(tileUrls(style, z, wx, y), 10000)
    .then((img) => {
      tileCache.set(k, img);
      if (tileCache.size > 400) {
        const first = tileCache.keys().next().value;
        if (first) tileCache.delete(first);
      }
      onLoad();
    })
    .catch(() => {
      tileCache.set(k, "err");
    });
  return null;
}

/**
 * Janela de Mapa Real (tecla M) — visão aérea de cima com alternância entre
 * Satélite e Mapa de Ruas, zoom, pan, seguir aeronave e camada de tráfego ADS-B.
 */
export default function MapView({ engineRef, open, onClose, labels, setLabels, onSelectFlight, onFollowObject, onFollowSelf }: Props) {
  const [geo, setGeo] = useState({ x: 420, y: 215, w: 420, h: 360 });
  const [collapsed, setCollapsed] = useRolled("map");
  const [style, setStyle] = useState<MapStyle>("esri");
  const [zoom, setZoom] = useState(12);
  const [follow, setFollow] = useState(true);
  const [showAdsb, setShowAdsb] = useState(true);
  // centro nasce na aeronave ao abrir (nunca numa cidade fixa — era o bug
  // do salto para São Paulo ao arrastar); null até o motor responder
  const [center, setCenter] = useState<LatLon | null>(null);
  const drawer = useDrawer("map", { x: 420, y: 215 }, "sbvs-map");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const panRef = useRef<{ active: boolean; moved: boolean; sx: number; sy: number; start: LatLon | null }>(
    { active: false, moved: false, sx: 0, sy: 0, start: null },
  );
  // centro vivo do desenho/pan. NÃO sincronizar do estado a cada render:
  // era isso que resetava o centro p/ a cidade inicial e fazia o arrasto
  // saltar para São Paulo (o estado só guardava o centro velho).
  const centerRef = useRef<LatLon | null>(null);
  const optsRef = useRef({ style, zoom, follow, showAdsb, labels, w: geo.w, h: geo.h });
  optsRef.current = { style, zoom, follow, showAdsb, labels, w: geo.w, h: geo.h };
  const lastHits = useRef<MapHit[]>([]);
  // modo SLEW: fora dele o mapa fica normal (só o botão discreto no
  // cabeçalho); os controles de posição/velocidade/altitude/rumo só
  // aparecem com o slew ATIVADO (pedido do Chris, 02/01/2027)
  const [slew, setSlew] = useState<{ on: boolean; speedKt: number; altFt: number; headingDeg: number; minSpeedKt: number; maxSpeedKt: number; ceilingFt: number } | null>(null);
  const slewPanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const tick = () => {
      const st = engineRef.current?.getSlewState();
      if (!st) return;
      const editing = slewPanelRef.current?.contains(document.activeElement);
      setSlew((prev) => {
        if (!st.on) return prev?.on ? { ...st } : prev;
        if (editing && prev?.on) return prev;
        return { ...st };
      });
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [open, engineRef]);
  const slewOn = slew?.on ?? false;
  const loaded = useRef(false);

  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem("sbvs-map") ?? "null");
      if (s?.geo) {
        setGeo({
          x: Math.min(s.geo.x, Math.max(10, window.innerWidth - 260)),
          y: Math.min(s.geo.y, Math.max(10, window.innerHeight - 160)),
          w: s.geo.w ?? 420,
          h: s.geo.h ?? 380,
        });
      }
      if (s?.style === "esri" || s?.style === "osm") setStyle(s.style);
      if (typeof s?.zoom === "number") setZoom(s.zoom);
      if (typeof s?.showAdsb === "boolean") setShowAdsb(s.showAdsb);
    } catch {
      /* ignore */
    }
    loaded.current = true;
  }, []);

  useEffect(() => {
    if (loaded.current) localStorage.setItem("sbvs-map", JSON.stringify({ geo, style, zoom, showAdsb }));
  }, [geo, style, zoom, showAdsb]);

  // abrir o mapa = partir de onde a aeronave (ou o voo acompanhado) está
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      const d = engineRef.current?.getMapData();
      const f = d?.followHex ? d.adsb.find((a) => a.hex === d.followHex) : null;
      const c = initialMapCenter(d?.self, f);
      if (c) {
        centerRef.current = c;
        setCenter(c);
      }
      setFollow(true);
      setCollapsed(false);
    }
    wasOpen.current = open;
  }, [open, engineRef]);

  useEffect(() => {
    if (!open || collapsed) return;
    let raf = 0;
    let last = 0;
    let dirty = true;
    const redraw = () => { dirty = true; };
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (!dirty && t - last < 100) return;
      last = t;
      dirty = false;
      const cv = canvasRef.current, eng = engineRef.current;
      if (!cv || !eng) return;
      const d = eng.getMapData();
      if (!d) return;
      if (optsRef.current.follow || !centerRef.current) {
        // se acompanhando um voo ADS-B em 3D, o mapa segue esse voo; senão segue o jogador
        const f = d.followHex ? d.adsb.find((a) => a.hex === d.followHex) : null;
        const c = initialMapCenter(d.self, f);
        if (c) centerRef.current = c;
      }
      if (!centerRef.current) return;
      lastHits.current = drawMap(cv, d, centerRef.current, optsRef.current, t, redraw);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [open, collapsed, engineRef]);

  // mover a janela é da gaveta (alça de 6 pontos); aqui só redimensiona
  const dragSize = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const sx = e.clientX, sy = e.clientY, g0 = { ...geo };
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      setGeo({
        ...g0,
        w: Math.round(Math.max(280, Math.min(window.innerWidth - 40, g0.w + dx))),
        h: Math.round(Math.max(220, Math.min(window.innerHeight - 60, g0.h + dy))),
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // pan relativo: parte do centro capturado no pointerdown e anda com o
  // deslocamento total do mouse — sem salto, onde quer que o mapa esteja
  const onCanvasDown = (e: React.PointerEvent) => {
    panRef.current = {
      active: true, moved: false, sx: e.clientX, sy: e.clientY,
      start: centerRef.current ? { ...centerRef.current } : null,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onCanvasMove = (e: React.PointerEvent) => {
    const p = panRef.current;
    if (!p.active || !p.start) return;
    const dx = e.clientX - p.sx, dy = e.clientY - p.sy;
    if (Math.hypot(dx, dy) > 3) p.moved = true;
    if (!p.moved) return;
    if (follow) setFollow(false);
    const c = panCenter(p.start, dx, dy, zoom);
    centerRef.current = c;
    setCenter(c);
  };
  const onCanvasUp = (e: React.PointerEvent) => {
    const wasMoved = panRef.current.moved;
    panRef.current.active = false;
    if (!wasMoved && slewOn && canvasRef.current && centerRef.current) {
      // SLEW ativo: clique posiciona a aeronave no ponto clicado
      const rect = canvasRef.current.getBoundingClientRect();
      const px = (e.clientX - rect.left) * (geo.w / Math.max(1, rect.width));
      const py = (e.clientY - rect.top) * (geo.h / Math.max(1, rect.height));
      const n = 2 ** zoom;
      const [cmx, cmy] = merc(centerRef.current.lat, centerRef.current.lon);
      const [lat, lon] = unmerc(cmx + (px - geo.w / 2) / (n * 256), cmy + (py - geo.h / 2) / (n * 256));
      engineRef.current?.slewTo(lat, lon);
      return;
    }
    if (!wasMoved && canvasRef.current) {
      // clique (sem arrastar) num objeto/etiqueta: câmera segue ele;
      // na própria aeronave: volta p/ ela. Arrastar continua pan e
      // no SLEW o clique posiciona (tratado acima).
      const rect = canvasRef.current.getBoundingClientRect();
      const px = (e.clientX - rect.left) * (geo.w / Math.max(1, rect.width));
      const py = (e.clientY - rect.top) * (geo.h / Math.max(1, rect.height));
      let best: MapHit | null = null, bestD = 22;
      for (const h of lastHits.current) {
        const d = Math.hypot(h.px - px, h.py - py);
        if (d < bestD) { bestD = d; best = h; }
      }
      if (best) {
        if (best.kind === "self") onFollowSelf?.();
        else {
          if (best.kind === "adsb") onSelectFlight?.(best.id);
          onFollowObject?.(best.kind, best.id, best.name);
        }
      }
    }
  };

  if (!open) return null;
  const btn = "flex h-6 shrink-0 items-center justify-center gap-1 rounded px-1.5 text-[9px] font-bold transition";

  return (
    <DrawerPanel
      title="MAPA"
      width={geo.w}
      drawer={drawer}
      className="relative rounded-lg border border-sky-800/80 bg-slate-950/95 shadow-[0_10px_40px_rgba(0,0,0,0.65)] backdrop-blur-md"
      onOpenDrawer={() => setCollapsed(false)}
      rolled={collapsed}
    >
      {(api) => (
      <>
      {/* cabeçalho — arraste restrito aos 6 pontinhos */}
      <div className="flex flex-wrap items-center gap-1 border-b border-sky-900/70 bg-sky-950/50 px-1.5 py-1">
        <span
          {...api.dragProps}
          title="Arraste para mover a janela · solte perto da borda p/ virar gavetinha lateral"
          className="flex h-6 w-4 shrink-0 cursor-grab touch-none items-center justify-center rounded text-sky-600 transition hover:bg-white/10 hover:text-sky-300 active:cursor-grabbing"
        >
          <GripVertical size={13} />
        </span>
        <MapIcon size={13} className="shrink-0 text-sky-400" />
        <span className="mr-auto min-w-0 truncate font-display text-[11px] font-bold tracking-[0.18em] text-sky-300">MAPA</span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          <button
            onClick={() => setStyle(style === "esri" ? "osm" : "esri")}
            title={style === "esri" ? "Alternar para Mapa de Ruas (OSM)" : "Alternar para Satélite"}
            className={`${btn} bg-sky-900/60 text-sky-200 hover:bg-sky-800/70`}
          >
            {style === "esri" ? <Satellite size={11} /> : <MapPin size={11} />}
            {style === "esri" ? "SAT" : "RUAS"}
          </button>
          <button onClick={() => setZoom((z) => Math.max(7, z - 1))} title="Afastar zoom" className={`${btn} bg-slate-800/80 text-slate-300 hover:bg-slate-700`}><Minus size={11} /></button>
          <span className="w-6 text-center font-mono text-[9px] text-sky-200">Z{zoom}</span>
          <button onClick={() => setZoom((z) => Math.min(17, z + 1))} title="Aproximar zoom" className={`${btn} bg-slate-800/80 text-slate-300 hover:bg-slate-700`}><Plus size={11} /></button>
          <button
            onClick={() => setFollow(!follow)}
            title={follow ? "Seguindo aeronave (arraste o mapa para soltar)" : "Centralizar na aeronave"}
            className={`${btn} ${follow ? "bg-emerald-500/25 text-emerald-300 ring-1 ring-emerald-500/70" : "bg-slate-800 text-slate-400"}`}
          >
            <LocateFixed size={11} />
          </button>
          <button
            onClick={() => setShowAdsb(!showAdsb)}
            title="Mostrar/ocultar aeronaves ADS-B no mapa"
            className={`${btn} ${showAdsb ? "bg-amber-500/25 text-amber-300 ring-1 ring-amber-500/70" : "bg-slate-800 text-slate-500"}`}
          >
            <Plane size={11} /> ADS-B
          </button>
          <button
            onClick={() => setLabels(!labels)}
            title="Indicativos (L)"
            className={`${btn} ${labels ? "bg-sky-500/25 text-sky-200 ring-1 ring-sky-500" : "bg-slate-800 text-slate-500"}`}
          >
            <Tag size={11} />
          </button>
          <button onClick={api.toggleDock} title={api.docked ? "Destacar da lateral e flutuar" : "Encaixar como gavetinha na lateral"} className={`${btn} text-sky-500 hover:text-sky-200`}>
            {api.docked ? <PictureInPicture2 size={12} /> : <PanelLeft size={12} />}
          </button>
          <RollToggle api={api} rolled={collapsed} onToggleRolled={() => setCollapsed(!collapsed)} className={`${btn} text-sky-500 hover:text-sky-200`} />
          <button
            onClick={() => engineRef.current?.setSlew(!slewOn)}
            title={slewOn ? "Sair do SLEW voando no estado escolhido (F9)" : "Modo SLEW: posicionar a aeronave no mapa/altitude (F9)"}
            className={`${btn} ${slewOn ? "bg-amber-500/30 text-amber-200 ring-1 ring-amber-400" : "bg-slate-800/80 text-slate-400 hover:text-amber-200"}`}
          >
            <Crosshair size={11} /> SLEW
          </button>
          <button onClick={onClose} title="Fechar (M)" className={`${btn} text-sky-600 hover:text-red-400`}>
            <X size={12} />
          </button>
        </div>
      </div>

      <RollUp rolled={collapsed}>
        {slewOn && slew && (
          <div ref={slewPanelRef} className="border-b border-amber-500/40 bg-amber-950/40 px-2 py-1.5 text-amber-100">
            <div className="mb-1 flex items-center gap-1 text-[9px] font-bold tracking-widest">
              <Crosshair size={11} /> SLEW — clique no mapa p/ posicionar · PgUp/PgDn sobe/desce · setas deslocam · Q/E rumo · Shift rápido
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-0.5 text-[8px] font-bold tracking-wider text-amber-300/80">
                VELOCIDADE (kt)
                <span className="flex items-center gap-0.5">
                  <button className={`${btn} bg-amber-900/60 text-amber-100`} onClick={() => engineRef.current?.slewAdjust({ speedKt: slew.speedKt - 10 })}>−10</button>
                  <input type="number" value={slew.speedKt} min={0} max={slew.maxSpeedKt}
                    onChange={(e) => engineRef.current?.slewAdjust({ speedKt: Number(e.target.value) })}
                    className="h-6 w-16 rounded bg-slate-950/80 px-1 text-center font-mono text-[11px] text-amber-100 outline-none ring-1 ring-amber-500/50" />
                  <button className={`${btn} bg-amber-900/60 text-amber-100`} onClick={() => engineRef.current?.slewAdjust({ speedKt: slew.speedKt + 10 })}>+10</button>
                </span>
              </label>
              <label className="flex flex-col gap-0.5 text-[8px] font-bold tracking-wider text-amber-300/80">
                ALTITUDE (ft)
                <span className="flex items-center gap-0.5">
                  <button className={`${btn} bg-amber-900/60 text-amber-100`} title="Descer 1.000 ft (PgDn)" onClick={() => engineRef.current?.slewAdjust({ altFt: slew.altFt - 1000 })}>▼</button>
                  <input type="number" value={slew.altFt} min={0} max={slew.ceilingFt} step={500}
                    onChange={(e) => engineRef.current?.slewAdjust({ altFt: Number(e.target.value) })}
                    className="h-6 w-20 rounded bg-slate-950/80 px-1 text-center font-mono text-[11px] text-amber-100 outline-none ring-1 ring-amber-500/50" />
                  <button className={`${btn} bg-amber-900/60 text-amber-100`} title="Subir 1.000 ft (PgUp)" onClick={() => engineRef.current?.slewAdjust({ altFt: slew.altFt + 1000 })}>▲</button>
                </span>
              </label>
              <label className="flex flex-col gap-0.5 text-[8px] font-bold tracking-wider text-amber-300/80">
                RUMO (°)
                <span className="flex items-center gap-0.5">
                  <button className={`${btn} bg-amber-900/60 text-amber-100`} title="Girar p/ esquerda (Q)" onClick={() => engineRef.current?.slewAdjust({ headingDeg: slew.headingDeg - 10 })}>−10</button>
                  <input type="number" value={slew.headingDeg} min={0} max={359}
                    onChange={(e) => engineRef.current?.slewAdjust({ headingDeg: Number(e.target.value) })}
                    className="h-6 w-14 rounded bg-slate-950/80 px-1 text-center font-mono text-[11px] text-amber-100 outline-none ring-1 ring-amber-500/50" />
                  <button className={`${btn} bg-amber-900/60 text-amber-100`} title="Girar p/ direita (E)" onClick={() => engineRef.current?.slewAdjust({ headingDeg: slew.headingDeg + 10 })}>+10</button>
                </span>
              </label>
              <button
                onClick={() => engineRef.current?.setSlew(false)}
                className="flex h-7 items-center gap-1 rounded bg-amber-400 px-2 text-[10px] font-black tracking-wider text-amber-950 transition hover:bg-amber-300"
              >
                <Plane size={11} /> SAIR VOANDO (F9)
              </button>
            </div>
            <div className="mt-1 text-[8px] text-amber-200/70">
              No ar, velocidade abaixo de {slew.minSpeedKt} kt é ajustada p/ cima ao sair (sem estol). Teto {slew.ceilingFt.toLocaleString("pt-BR")} ft.
            </div>
          </div>
        )}
        <div className="relative">
          <canvas
            ref={canvasRef}
            style={{ width: "100%", height: `min(${geo.h}px, calc(100dvh - 150px))`, display: "block", cursor: slewOn ? "crosshair" : panRef.current.active ? "grabbing" : "grab", touchAction: "none" }}
            onPointerDown={onCanvasDown}
            onPointerMove={onCanvasMove}
            onPointerUp={onCanvasUp}
            onPointerCancel={onCanvasUp}
            onWheel={(e) => {
              e.preventDefault();
              setZoom((z) => Math.max(7, Math.min(17, z + (e.deltaY < 0 ? 1 : -1))));
            }}
          />
          <div className="pointer-events-none absolute bottom-1 left-1 rounded bg-slate-950/45 px-1 py-0.5 opacity-80">
            <div className="h-1 w-24 rounded" style={{ background: ALT_GRADIENT_CSS }} />
            <div className="mt-0.5 font-mono text-[7px] leading-none text-slate-400">ALT {ALT_LEGEND}</div>
          </div>
          <div
            onPointerDown={dragSize}
            title="Arraste para redimensionar"
            className="absolute bottom-0 right-0 flex h-5 w-5 cursor-nwse-resize items-end justify-end p-0.5 text-sky-400/80 hover:text-sky-200"
          >
            <GripHorizontal size={12} className="-rotate-45" />
          </div>
        </div>
      </RollUp>
      </>
      )}
    </DrawerPanel>
  );
}

function drawMap(
  cv: HTMLCanvasElement,
  d: MapData,
  center: { lat: number; lon: number },
  o: { style: MapStyle; zoom: number; follow: boolean; showAdsb: boolean; labels: boolean; w: number; h: number },
  t: number,
  onTileLoad: () => void
): MapHit[] {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = o.w, H = o.h;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
  }
  const c = cv.getContext("2d");
  if (!c) return [];
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = "#0b1522";
  c.fillRect(0, 0, W, H);

  const z = o.zoom;
  const n = 2 ** z;
  const tilePx = 256;
  const [cmx, cmy] = merc(center.lat, center.lon);
  const cPxX = cmx * n * tilePx;
  const cPxY = cmy * n * tilePx;

  const toScreen = (lat: number, lon: number): [number, number] => {
    const [mx, my] = merc(lat, lon);
    // delta pelo caminho curto: do outro lado do antimeridiano o ponto
    // continua ao lado do centro, não pula p/ a borda oposta do mapa
    return [W / 2 + mercDeltaX(mx, cmx) * n * tilePx, H / 2 + (my * n * tilePx - cPxY)];
  };

  // tiles de mapa reais (Satélite Esri ou Ruas OSM)
  const tx0 = Math.floor((cPxX - W / 2) / tilePx);
  const tx1 = Math.floor((cPxX + W / 2) / tilePx);
  const ty0 = Math.floor((cPxY - H / 2) / tilePx);
  const ty1 = Math.floor((cPxY + H / 2) / tilePx);

  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const sx = W / 2 + tx * tilePx - cPxX;
      const sy = H / 2 + ty * tilePx - cPxY;
      const img = getTile(o.style, z, tx, ty, onTileLoad);
      if (img) c.drawImage(img, Math.floor(sx), Math.floor(sy), tilePx + 1, tilePx + 1);
      else {
        c.strokeStyle = "rgba(56,189,248,0.08)";
        c.strokeRect(sx, sy, tilePx, tilePx);
      }
    }
  }

  // pistas do aeroporto
  for (const r of d.runways) {
    const [x1, y1] = toScreen(r.lat1, r.lon1);
    const [x2, y2] = toScreen(r.lat2, r.lon2);
    c.strokeStyle = r.active ? "#fbbf24" : "#cbd5e1";
    c.lineWidth = r.active ? 4 : 2.5;
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.stroke();
  }
  c.lineWidth = 1;

  // rastro de voo colorido por altitude (estilo Flightradar24)
  if (d.trail.length > 1) {
    c.lineWidth = 2.5;
    c.lineCap = "round";
    const pts = [...d.trail, [d.self.lat, d.self.lon, d.self.altFt] as [number, number, number]];
    for (let i = 1; i < pts.length; i++) {
      const [x1, y1] = toScreen(pts[i - 1][0], pts[i - 1][1]);
      const [x2, y2] = toScreen(pts[i][0], pts[i][1]);
      c.strokeStyle = altColor((pts[i - 1][2] + pts[i][2]) / 2, 0.92);
      c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
    }
    c.lineWidth = 1;
  }

  const hits: MapHit[] = [];
  const followed = (kind: string, id: string) =>
    d.followTarget?.kind === kind && d.followTarget?.id === id;
  const ring = (px: number, py: number) => {
    const pulse = 13 + Math.sin(t * 0.008) * 3;
    c.strokeStyle = "#38bdf8"; c.lineWidth = 2;
    c.beginPath(); c.arc(px, py, pulse, 0, Math.PI * 2); c.stroke(); c.lineWidth = 1;
  };

  const drawPlane = (x: number, y: number, hdgDeg: number, color: string, size = 7) => {
    c.save();
    c.translate(x, y);
    c.rotate((hdgDeg * Math.PI) / 180);
    c.fillStyle = color;
    c.strokeStyle = "#04080e";
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(0, -size * 1.3);
    c.lineTo(size * 0.25, -size * 0.3);
    c.lineTo(size * 1.15, size * 0.25);
    c.lineTo(size * 1.15, size * 0.55);
    c.lineTo(size * 0.25, size * 0.25);
    c.lineTo(size * 0.2, size * 0.9);
    c.lineTo(size * 0.55, size * 1.2);
    c.lineTo(-size * 0.55, size * 1.2);
    c.lineTo(-size * 0.2, size * 0.9);
    c.lineTo(-size * 0.25, size * 0.25);
    c.lineTo(-size * 1.15, size * 0.55);
    c.lineTo(-size * 1.15, size * 0.25);
    c.lineTo(-size * 0.25, -size * 0.3);
    c.closePath();
    c.fill();
    c.stroke();
    c.restore();
  };

  c.font = "bold 10px 'IBM Plex Mono', monospace";

  // tráfego IA
  for (const tr of d.traffic) {
    const [px, py] = toScreen(tr.lat, tr.lon);
    if (px < -30 || px > W + 30 || py < -30 || py > H + 30) continue;
    hits.push({ kind: "npc", id: tr.id, name: tr.cs, px, py });
    if (followed("npc", tr.id)) ring(px, py);
    drawPlane(px, py, tr.hdg, "#86efac", 6);
    if (o.labels) {
      c.fillStyle = "rgba(6,12,20,0.75)";
      c.fillRect(px + 9, py - 10, c.measureText(tr.cs).width + 6, 13);
      c.fillStyle = "#86efac";
      c.fillText(tr.cs, px + 12, py);
    }
  }

  // jogadores multiplayer
  for (const pl of d.players) {
    const [px, py] = toScreen(pl.lat, pl.lon);
    if (px < -30 || px > W + 30 || py < -30 || py > H + 30) continue;
    hits.push({ kind: "player", id: pl.id, name: pl.cs, px, py });
    if (followed("player", pl.id)) ring(px, py);
    drawPlane(px, py, pl.hdg, "#38bdf8", 7);
    if (o.labels) {
      c.fillStyle = "rgba(6,12,20,0.8)";
      c.fillRect(px + 10, py - 10, c.measureText(pl.cs).width + 6, 13);
      c.fillStyle = "#7dd3fc";
      c.fillText(pl.cs, px + 13, py);
    }
  }

  // aeronaves reais ADS-B (quando habilitado no mapa!)
  if (o.showAdsb) {
    for (const a of d.adsb) {
      const [px, py] = toScreen(a.lat, a.lon);
      if (px < -30 || px > W + 30 || py < -30 || py > H + 30) continue;
      if (!a.hex.endsWith("-ghost")) hits.push({ kind: "adsb", id: a.hex, name: a.cs, px, py });
      const sel = d.selectedHex === a.hex;
      const fol = d.followHex === a.hex;
      if (sel || fol) {
        const pulse = 11 + Math.sin(t * 0.008) * 3;
        c.strokeStyle = fol ? "#38bdf8" : "#f59e0b";
        c.lineWidth = 2;
        c.beginPath();
        c.arc(px, py, pulse, 0, Math.PI * 2);
        c.stroke();
        c.lineWidth = 1;
      }
      drawPlane(px, py, a.trackDeg, sel || fol ? "#38bdf8" : a.onGround ? "#94a3b8" : "#fbbf24", sel ? 8 : 6.5);
      if (o.labels || sel || fol) {
        const tag = `${a.cs}${a.type ? " · " + a.type : ""}`;
        const sub = a.onGround ? "SOLO" : `${Math.round(a.altFt)}ft · ${a.gsKt}kt`;
        const tw = Math.max(c.measureText(tag).width, c.measureText(sub).width) + 8;
        c.fillStyle = sel ? "rgba(8,25,48,0.88)" : "rgba(6,12,20,0.75)";
        c.fillRect(px + 10, py - 13, tw, 24);
        c.fillStyle = sel ? "#7dd3fc" : "#fcd34d";
        c.fillText(tag, px + 14, py - 3);
        c.fillStyle = "#cbd5e1";
        c.fillText(sub, px + 14, py + 8);
      }
    }
  }

  // navios: AIS real (verde) / sintético de porto (âmbar), casco na proa
  for (const sh of d.ships ?? []) {
    const [px, py] = toScreen(sh.lat, sh.lon);
    if (px < -30 || px > W + 30 || py < -30 || py > H + 30) continue;
    hits.push({ kind: "ship", id: sh.id, name: sh.name, px, py });
    if (followed("ship", sh.id)) ring(px, py);
    c.save();
    c.translate(px, py);
    c.rotate((sh.hdg * Math.PI) / 180);
    c.fillStyle = sh.real ? "#34d399" : "#fbbf24";
    c.strokeStyle = "rgba(6,12,20,0.9)";
    c.beginPath();
    c.moveTo(0, -8); c.lineTo(3.2, 2); c.lineTo(2.4, 7); c.lineTo(-2.4, 7); c.lineTo(-3.2, 2);
    c.closePath(); c.fill(); c.stroke();
    c.restore();
    if (o.labels) {
      const tag = `${sh.name} · ${sh.real ? "AIS REAL" : "SIM"}`;
      c.fillStyle = "rgba(6,12,20,0.75)";
      c.fillRect(px + 9, py - 10, c.measureText(tag).width + 6, 13);
      c.fillStyle = sh.real ? "#6ee7b7" : "#fcd34d";
      c.fillText(tag, px + 12, py);
    }
  }

  // aeroportos do mundo (OurAirports): marcador clicável p/ seguir
  for (const ap of d.airports ?? []) {
    const [px, py] = toScreen(ap.lat, ap.lon);
    if (px < -30 || px > W + 30 || py < -30 || py > H + 30) continue;
    hits.push({ kind: "airport", id: ap.ident, name: `${ap.ident} — ${ap.name}`, px, py });
    if (followed("airport", ap.ident)) ring(px, py);
    c.strokeStyle = "#e2e8f0"; c.lineWidth = 1.6;
    c.beginPath(); c.arc(px, py, 6, 0, Math.PI * 2); c.stroke();
    c.fillStyle = "#e2e8f0";
    c.beginPath(); c.arc(px, py, 1.8, 0, Math.PI * 2); c.fill();
    c.lineWidth = 1;
    if (o.labels) {
      c.fillStyle = "rgba(6,12,20,0.75)";
      c.fillRect(px + 9, py - 10, c.measureText(ap.ident).width + 6, 13);
      c.fillStyle = "#e2e8f0";
      c.fillText(ap.ident, px + 12, py);
    }
  }

  // sua aeronave (clique volta p/ ela)
  const [mx, my] = toScreen(d.self.lat, d.self.lon);
  hits.push({ kind: "self", id: "self", name: d.self.callsign, px: mx, py: my });
  drawPlane(mx, my, d.self.hdg, "#ffffff", 9);
  if (o.labels) {
    c.fillStyle = "rgba(6,12,20,0.8)";
    c.fillRect(mx + 11, my - 10, c.measureText(d.self.callsign).width + 6, 13);
    c.fillStyle = "#ffffff";
    c.fillText(d.self.callsign, mx + 14, my);
  }

  // barra inferior com coordenadas e legenda
  c.fillStyle = "rgba(4,10,18,0.82)";
  c.fillRect(0, H - 22, W, 22);
  c.fillStyle = "#94a3b8";
  c.font = "10px 'IBM Plex Mono', monospace";
  c.fillText(
    `${d.icao} · ${center.lat.toFixed(4)}°, ${center.lon.toFixed(4)}° · ${Math.round(d.self.altFt)}ft · ${Math.round(d.self.gsKt)}kt`,
    8,
    H - 7
  );
  c.textAlign = "right";
  c.fillStyle = o.style === "esri" ? "#7dd3fc" : "#86efac";
  c.fillText(o.style === "esri" ? "Esri Satélite" : "OpenStreetMap", W - 8, H - 7);
  c.textAlign = "left";
  return hits;
}
