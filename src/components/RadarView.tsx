"use client";
import { useEffect, useRef, useState } from "react";
import type { FlightEngine, RadarData } from "@/sim/engine";
import { altColor } from "@/sim/altColor";
import {
  dbzColor, groundEchoDbz, specificAttenuationDbPerKm, tiltFactor,
} from "@/sim/wxField";
import { Radar, Tag, X, Plus, Minus, Navigation, Compass, GripHorizontal, GripVertical, CloudRain, PanelLeft, PictureInPicture2 } from "lucide-react";
import DrawerPanel, { RollToggle, RollUp, useDrawer, useRolled } from "./DrawerPanel";

const RANGES = [2, 5, 10, 20, 40, 80]; // milhas náuticas
const NM = 1852;

interface Props {
  engineRef: React.RefObject<FlightEngine | null>;
  open: boolean;
  onClose: () => void;
  labels: boolean;
  setLabels: (v: boolean) => void;
}

const COLORS = { traffic: "#5aff8a", player: "#4ec3ff", hostile: "#ff5a4a", missile: "#ffd23c" } as const;

export default function RadarView({ engineRef, open, onClose, labels, setLabels }: Props) {
  const [geo, setGeo] = useState({ x: 14, y: 215, size: 390 });
  const [rangeIdx, setRangeIdx] = useState(2);
  const [northUp, setNorthUp] = useState(false);
  const [wxOn, setWxOn] = useState(true);
  // radar WX orgânico (etapa 9): tilt do feixe e ganho, como no real
  const [tiltDeg, setTiltDeg] = useState(0);
  const [gainDb, setGainDb] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const opts = useRef({ rangeIdx, northUp, labels, wxOn, size: geo.size, tiltDeg, gainDb });
  opts.current = { rangeIdx, northUp, labels, wxOn, size: geo.size, tiltDeg, gainDb };
  const drawer = useDrawer("radar", { x: 14, y: 215 }, "sbvs-radar");
  const [rolled, setRolled] = useRolled("radar");
  const trails = useRef(new Map<string, { x: number; z: number; altFt: number }[]>());
  const lastTrail = useRef(0);
  const loaded = useRef(false);

  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem("sbvs-radar") ?? "null");
      if (s?.geo) setGeo({ x: Math.min(s.geo.x, window.innerWidth - 240), y: Math.min(s.geo.y, window.innerHeight - 240), size: s.geo.size });
      if (typeof s?.rangeIdx === "number") setRangeIdx(s.rangeIdx);
      if (typeof s?.northUp === "boolean") setNorthUp(s.northUp);
      if (typeof s?.wxOn === "boolean") setWxOn(s.wxOn);
      if (typeof s?.tiltDeg === "number") setTiltDeg(s.tiltDeg);
      if (typeof s?.gainDb === "number") setGainDb(s.gainDb);
    } catch {
      /* ignore */
    }
    loaded.current = true;
  }, []);
  useEffect(() => {
    if (loaded.current) localStorage.setItem("sbvs-radar", JSON.stringify({ geo, rangeIdx, northUp, wxOn, tiltDeg, gainDb }));
  }, [geo, rangeIdx, northUp, wxOn, tiltDeg, gainDb]);

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.code === "BracketLeft") setRangeIdx((i) => Math.max(0, i - 1));
      if (e.code === "BracketRight") setRangeIdx((i) => Math.min(RANGES.length - 1, i + 1));
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let raf = 0, last = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - last < 33) return;
      last = t;
      const cv = canvasRef.current, eng = engineRef.current;
      if (!cv || !eng) return;
      const data = eng.getRadarData();
      if (!data) return;
      if (t - lastTrail.current > 1000) {
        lastTrail.current = t;
        const seen = new Set<string>();
        for (const c of data.contacts) {
          if (c.kind !== "traffic" && c.kind !== "player") continue;
          seen.add(c.id);
          const arr = trails.current.get(c.id) ?? [];
          arr.push({ x: c.x, z: c.z, altFt: c.altFt });
          if (arr.length > 8) arr.shift();
          trails.current.set(c.id, arr);
        }
        for (const k of trails.current.keys()) if (!seen.has(k)) trails.current.delete(k);
      }
      draw(cv, data, t, opts.current, trails.current);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [open, engineRef]);

  const dragSize = (e: React.PointerEvent) => {
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, g0 = { ...geo };
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      setGeo({ ...g0, size: Math.round(Math.max(220, Math.min(Math.min(window.innerHeight - 50, 980), g0.size + Math.max(dx, dy)))) });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (!open) return null;
  const btn = "flex h-6 shrink-0 items-center justify-center rounded px-1.5 text-[10px] font-bold transition";
  return (
    <DrawerPanel
      title="RADAR"
      width={geo.size}
      drawer={drawer}
      className="relative rounded-lg border border-emerald-800/80 bg-[#020a05]/95 shadow-[0_10px_40px_rgba(0,0,0,0.6)]"
      onOpenDrawer={() => setRolled(false)}
      rolled={rolled}
    >
      {(api) => (
      <>
      <div className="flex select-none flex-wrap items-center gap-1 border-b border-emerald-900/80 bg-emerald-950/60 px-1.5 py-1">
        <span
          {...api.dragProps}
          title="Arraste para mover o radar · solte perto da borda p/ virar gavetinha lateral"
          className="flex h-6 w-4 shrink-0 cursor-grab touch-none items-center justify-center rounded text-emerald-600 transition hover:bg-white/10 hover:text-emerald-300 active:cursor-grabbing"
        >
          <GripVertical size={13} />
        </span>
        <Radar size={13} className="shrink-0 text-emerald-400" />
        <span className="mr-auto min-w-0 truncate font-display text-[10px] font-bold tracking-[0.12em] text-emerald-300">JANELA DO RADAR</span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          <button title="Diminuir alcance ( [ )" onClick={() => setRangeIdx((i) => Math.max(0, i - 1))} className={`${btn} bg-emerald-900/50 text-emerald-300 hover:bg-emerald-800/60`}><Minus size={11} /></button>
          <span className="w-11 text-center font-mono text-[10px] text-emerald-200">{RANGES[rangeIdx]} NM</span>
          <button title="Aumentar alcance ( ] )" onClick={() => setRangeIdx((i) => Math.min(RANGES.length - 1, i + 1))} className={`${btn} bg-emerald-900/50 text-emerald-300 hover:bg-emerald-800/60`}><Plus size={11} /></button>
          <button title="Radar Meteorológico (WX) on/off" onClick={() => setWxOn(!wxOn)} className={`${btn} gap-0.5 ${wxOn ? "bg-sky-500/25 text-sky-300 ring-1 ring-sky-500/70" : "bg-emerald-900/40 text-emerald-700"}`}>
            <CloudRain size={11} /> WX
          </button>
          <button title={northUp ? "Norte acima (clique: proa acima)" : "Proa acima (clique: norte acima)"} onClick={() => setNorthUp(!northUp)} className={`${btn} gap-0.5 bg-emerald-900/50 text-emerald-300 hover:bg-emerald-800/60`}>
            {northUp ? <Compass size={11} /> : <Navigation size={11} />} {northUp ? "N↑" : "HDG"}
          </button>
          <button title="Mostrar/ocultar indicativos (L)" onClick={() => setLabels(!labels)} className={`${btn} ${labels ? "bg-emerald-500/30 text-emerald-200 ring-1 ring-emerald-500" : "bg-emerald-900/40 text-emerald-700"}`}><Tag size={11} /></button>
          <button title={api.docked ? "Destacar da lateral e flutuar" : "Encaixar como gavetinha na lateral"} onClick={api.toggleDock} className={`${btn} text-emerald-600 hover:text-emerald-300`}>{api.docked ? <PictureInPicture2 size={12} /> : <PanelLeft size={12} />}</button>
          <RollToggle api={api} rolled={rolled} onToggleRolled={() => setRolled(!rolled)} size={12} className={`${btn} text-emerald-600 hover:text-emerald-300`} />
          <button title="Fechar (R)" onClick={onClose} className={`${btn} text-emerald-600 hover:text-red-400`}><X size={12} /></button>
        </div>
      </div>
      <RollUp rolled={rolled}>
      {wxOn && (
        <div className="flex select-none flex-wrap items-center gap-1 border-b border-emerald-900/60 bg-emerald-950/40 px-1.5 py-0.5">
          <span className="text-[9px] font-bold tracking-wider text-sky-300/80">WX</span>
          <button title="Baixar o tilt do feixe (vê chuva baixa, traz eco de solo)" onClick={() => setTiltDeg((v) => Math.max(-6, v - 1))} className={`${btn} bg-emerald-900/50 text-emerald-300 hover:bg-emerald-800/60`}><Minus size={10} /></button>
          <span className="w-14 text-center font-mono text-[9px] text-emerald-200">TILT {tiltDeg > 0 ? "+" : ""}{tiltDeg.toFixed(0)}°</span>
          <button title="Subir o tilt do feixe (passa por cima da chuva baixa, limpa eco de solo)" onClick={() => setTiltDeg((v) => Math.min(10, v + 1))} className={`${btn} bg-emerald-900/50 text-emerald-300 hover:bg-emerald-800/60`}><Plus size={10} /></button>
          <button title="Diminuir o ganho" onClick={() => setGainDb((v) => Math.max(-12, v - 3))} className={`${btn} bg-emerald-900/50 text-emerald-300 hover:bg-emerald-800/60`}><Minus size={10} /></button>
          <span className="w-14 text-center font-mono text-[9px] text-emerald-200">GANHO {gainDb > 0 ? "+" : ""}{gainDb}dB</span>
          <button title="Aumentar o ganho (eco fraco aparece, núcleo satura)" onClick={() => setGainDb((v) => Math.min(12, v + 3))} className={`${btn} bg-emerald-900/50 text-emerald-300 hover:bg-emerald-800/60`}><Plus size={10} /></button>
          <span className="ml-auto flex items-center gap-1" title="Refletividade em dBZ: verde fraco, amarelo moderado, vermelho forte, magenta granizo/CB">
            <span className="h-2 w-16 rounded-sm" style={{ background: "linear-gradient(90deg,#16a34a,#22c55e 25%,#eab308 50%,#ef4444 78%,#e826b4)" }} />
            <span className="font-mono text-[8px] text-emerald-400/80">dBZ</span>
          </span>
        </div>
      )}
      <canvas
        ref={canvasRef}
        style={{ width: "min(100%, calc(100dvh - 150px))", height: "auto", aspectRatio: "1 / 1", display: "block", marginInline: "auto" }}
        onWheel={(e) => setRangeIdx((i) => Math.max(0, Math.min(RANGES.length - 1, i + (e.deltaY > 0 ? 1 : -1))))}
      />
      <div onPointerDown={dragSize} title="Arraste para redimensionar" className="absolute bottom-0 right-0 flex h-5 w-5 cursor-nwse-resize items-end justify-end p-0.5 text-emerald-600 hover:text-emerald-300">
        <GripHorizontal size={12} className="rotate-[-45deg]" />
      </div>
      </RollUp>
      </>
      )}
    </DrawerPanel>
  );
}

function draw(
  cv: HTMLCanvasElement, d: RadarData, t: number,
  o: { rangeIdx: number; northUp: boolean; labels: boolean; wxOn: boolean; size: number; tiltDeg: number; gainDb: number },
  trails: Map<string, { x: number; z: number; altFt: number }[]>
) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const S = o.size;
  if (cv.width !== Math.round(S * dpr)) {
    cv.width = Math.round(S * dpr);
    cv.height = Math.round(S * dpr);
  }
  const c = cv.getContext("2d");
  if (!c) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const R = S / 2, cx = R, cy = R;
  const rangeM = RANGES[o.rangeIdx] * NM;
  const k = (R - 12) / rangeM;
  const rot = o.northUp ? 0 : (-d.self.hdg * Math.PI) / 180;
  const cs = Math.cos(rot), sn = Math.sin(rot);
  const P = (x: number, z: number): [number, number] => {
    const dx = (x - d.self.x) * k, dz = (z - d.self.z) * k;
    return [cx + dx * cs - dz * sn, cy + dx * sn + dz * cs];
  };
  const fs = Math.max(9, Math.min(12, S / 38));

  // fundo
  const bg = c.createRadialGradient(cx, cy, 0, cx, cy, R * 1.2);
  bg.addColorStop(0, "#03200f");
  bg.addColorStop(1, "#010804");
  c.fillStyle = bg;
  c.fillRect(0, 0, S, S);
  c.save();
  c.beginPath();
  c.arc(cx, cy, R - 4, 0, Math.PI * 2);
  c.clip();

  // camada de Radar Meteorológico (WX). Etapa 9 orgânico: mancha
  // contínua em dBZ amostrada do MESMO campo de células da cena
  // (leque à frente, tilt/ganho, atenuação, eco de solo). Desligado
  // nas Opções, volta às bolotinhas clássicas abaixo (A/B).
  if (o.wxOn && d.wxOrganic) {
    drawOrganicWx(c, d, t, o, cx, cy, R, rangeM);
  } else if (o.wxOn && d.weatherCells?.length) {
    for (const w of d.weatherCells) {
      const [wx, wy] = P(w.x, w.z);
      const rad = Math.max(8, w.radius * k);
      if (wx + rad < 0 || wx - rad > S || wy + rad < 0 || wy - rad > S) continue;
      const grad = c.createRadialGradient(wx, wy, rad * 0.08, wx, wy, rad);
      if (w.isCB || w.intensity > 0.72) {
        grad.addColorStop(0, "rgba(232, 38, 120, 0.55)"); // núcleo CB magenta/vermelho
        grad.addColorStop(0.32, "rgba(239, 68, 68, 0.45)");
        grad.addColorStop(0.65, "rgba(234, 179, 8, 0.34)");
        grad.addColorStop(0.88, "rgba(34, 197, 94, 0.24)");
        grad.addColorStop(1, "rgba(34, 197, 94, 0)");
      } else if (w.intensity > 0.38) {
        grad.addColorStop(0, "rgba(234, 179, 8, 0.42)");
        grad.addColorStop(0.5, "rgba(34, 197, 94, 0.3)");
        grad.addColorStop(1, "rgba(34, 197, 94, 0)");
      } else {
        grad.addColorStop(0, "rgba(34, 197, 94, 0.42)");
        grad.addColorStop(0.55, "rgba(34, 197, 94, 0.22)");
        grad.addColorStop(1, "rgba(34, 197, 94, 0)");
      }
      c.fillStyle = grad;
      c.beginPath();
      c.arc(wx, wy, rad, 0, Math.PI * 2);
      c.fill();
      if (w.isCB && o.labels && o.rangeIdx >= 1) {
        c.fillStyle = "rgba(255,140,170,0.75)";
        c.font = `bold ${Math.max(8, fs - 2)}px 'IBM Plex Mono', monospace`;
        c.fillText("CB", wx - 6, wy + 3);
      }
    }
  }

  // anéis de alcance
  c.strokeStyle = "rgba(90,255,138,0.16)";
  c.fillStyle = "rgba(90,255,138,0.45)";
  c.lineWidth = 1;
  c.font = `${fs - 1}px 'IBM Plex Mono', monospace`;
  for (let i = 1; i <= 4; i++) {
    const r = ((R - 12) * i) / 4;
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.stroke();
    c.fillText(`${+((RANGES[o.rangeIdx] * i) / 4).toFixed(1)}`, cx + 3, cy - r + fs);
  }
  // rosa dos ventos
  for (let a = 0; a < 360; a += 10) {
    const ang = (a * Math.PI) / 180 + rot;
    const r1 = R - 6, r2 = R - (a % 30 === 0 ? 16 : 11);
    c.strokeStyle = a % 30 === 0 ? "rgba(90,255,138,0.6)" : "rgba(90,255,138,0.3)";
    c.beginPath();
    c.moveTo(cx + Math.sin(ang) * r1, cy - Math.cos(ang) * r1);
    c.lineTo(cx + Math.sin(ang) * r2, cy - Math.cos(ang) * r2);
    c.stroke();
    if (a % 30 === 0) {
      const lbl = a === 0 ? "N" : a === 90 ? "L" : a === 180 ? "S" : a === 270 ? "O" : String(a / 10).padStart(2, "0");
      c.fillStyle = a === 0 ? "#ff8a7a" : "rgba(160,255,190,0.8)";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(lbl, cx + Math.sin(ang) * (R - 24), cy - Math.cos(ang) * (R - 24));
    }
  }
  c.textAlign = "left";
  c.textBaseline = "alphabetic";

  // prolongamento do eixo da pista ativa (ILS) com marcas a cada 1 NM
  {
    const [x0, y0] = P(d.thr.x, d.thr.z);
    const [x1, y1] = P(d.thr.x - d.thr.dx * 10 * NM, d.thr.z - d.thr.dz * 10 * NM);
    c.setLineDash([6, 6]);
    c.strokeStyle = "rgba(255,210,60,0.45)";
    c.beginPath();
    c.moveTo(x0, y0);
    c.lineTo(x1, y1);
    c.stroke();
    c.setLineDash([]);
    for (let n = 1; n <= 10; n++) {
      const [mx, my] = P(d.thr.x - d.thr.dx * n * NM, d.thr.z - d.thr.dz * n * NM);
      const px = -(y1 - y0), py = x1 - x0, L = Math.hypot(px, py) || 1;
      const w = n % 5 === 0 ? 7 : 4;
      c.beginPath();
      c.moveTo(mx + (px / L) * w, my + (py / L) * w);
      c.lineTo(mx - (px / L) * w, my - (py / L) * w);
      c.stroke();
    }
  }
  // pistas
  for (const r of d.runways) {
    const [a, b] = P(r.x1, r.z1), [e, f] = P(r.x2, r.z2);
    c.strokeStyle = r.active ? "#f5f5f0" : "rgba(220,220,210,0.55)";
    c.lineWidth = Math.max(2.5, Math.min(7, 45 * k));
    c.beginPath();
    c.moveTo(a, b);
    c.lineTo(e, f);
    c.stroke();
    c.lineWidth = 1;
    if (o.rangeIdx <= 2) {
      c.fillStyle = "rgba(240,240,230,0.8)";
      c.font = `${fs - 1}px 'IBM Plex Mono', monospace`;
      c.fillText(r.id1, a + 4, b + 4);
      c.fillText(r.id2, e + 4, f + 4);
    }
  }
  {
    const [tx, ty] = P(d.tower.x, d.tower.z);
    c.fillStyle = "#ffd23c";
    c.fillRect(tx - 2.5, ty - 2.5, 5, 5);
    if (o.labels && o.rangeIdx <= 2) c.fillText("TWR", tx + 5, ty - 4);
  }

  // rastros
  for (const arr of trails.values()) {
    arr.forEach((p, i) => {
      const [x, y] = P(p.x, p.z);
      c.fillStyle = altColor(p.altFt, 0.15 + (i / arr.length) * 0.55);
      c.fillRect(x - 1, y - 1, 2, 2);
    });
  }

  // contatos
  c.font = `bold ${fs}px 'IBM Plex Mono', monospace`;
  for (const ct of d.contacts) {
    const [x, y] = P(ct.x, ct.z);
    const col = COLORS[ct.kind];
    c.fillStyle = col;
    c.strokeStyle = col;
    if (ct.kind === "hostile") {
      c.beginPath();
      c.moveTo(x, y - 4);
      c.lineTo(x + 4, y);
      c.lineTo(x, y + 4);
      c.lineTo(x - 4, y);
      c.closePath();
      c.stroke();
      if (o.labels && o.rangeIdx <= 2) {
        c.font = `${fs - 2}px 'IBM Plex Mono', monospace`;
        c.fillText(ct.callsign, x + 6, y + 3);
        c.font = `bold ${fs}px 'IBM Plex Mono', monospace`;
      }
      continue;
    }
    if (ct.kind === "missile") {
      c.beginPath();
      c.arc(x, y, 2.2, 0, Math.PI * 2);
      c.fill();
      continue;
    }
    // vetor de velocidade (60 s)
    const [vx, vy] = P(ct.x + ct.vx * 60, ct.z + ct.vz * 60);
    c.globalAlpha = 0.6;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(vx, vy);
    c.stroke();
    c.globalAlpha = 1;
    const selected = Boolean(d.selectedHex && ct.hex && ct.hex === d.selectedHex);
    if (selected) {
      // destaque pulsante na aeronave ADS-B selecionada
      const pulse = 8 + Math.sin(t * 0.008) * 3;
      c.save();
      c.strokeStyle = "#38bdf8";
      c.lineWidth = 2;
      c.beginPath();
      c.arc(x, y, pulse, 0, Math.PI * 2);
      c.stroke();
      c.strokeStyle = "#fbbf24";
      c.lineWidth = 1.5;
      c.strokeRect(x - 6, y - 6, 12, 12);
      c.restore();
    } else if (ct.kind === "player") {
      c.beginPath();
      c.arc(x, y, 4, 0, Math.PI * 2);
      c.stroke();
    } else c.strokeRect(x - 3.5, y - 3.5, 7, 7);
    if (o.labels || selected) {
      const lx = x + 14, ly = y - 14;
      c.globalAlpha = selected ? 0.95 : 0.5;
      c.strokeStyle = selected ? "#38bdf8" : col;
      c.beginPath();
      c.moveTo(x + 4, y - 4);
      c.lineTo(lx - 2, ly + 4);
      c.stroke();
      c.globalAlpha = 1;
      c.fillStyle = selected ? "#7dd3fc" : col;
      c.fillText(selected ? `★ ${ct.callsign}` : ct.callsign, lx, ly);
      c.font = `${fs - 1}px 'IBM Plex Mono', monospace`;
      c.fillText(`${String(Math.max(0, Math.round(ct.altFt / 100))).padStart(3, "0")} ${Math.round(ct.gsKt)}kt ${ct.type}`, lx, ly + fs + 1);
      c.font = `bold ${fs}px 'IBM Plex Mono', monospace`;
    }
  }

  // varredura
  const sweep = ((t / 2600) % 1) * Math.PI * 2;
  for (let i = 0; i < 18; i++) {
    const a = sweep - i * 0.035;
    c.strokeStyle = `rgba(90,255,138,${0.32 * (1 - i / 18)})`;
    c.beginPath();
    c.moveTo(cx, cy);
    c.lineTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R);
    c.stroke();
  }
  c.restore();

  // própria aeronave
  c.save();
  c.translate(cx, cy);
  c.rotate(o.northUp ? (d.self.hdg * Math.PI) / 180 : 0);
  c.fillStyle = "#ffd23c";
  c.beginPath();
  c.moveTo(0, -8);
  c.lineTo(5, 6);
  c.lineTo(0, 3);
  c.lineTo(-5, 6);
  c.closePath();
  c.fill();
  c.restore();

  // cabeçalho de dados
  c.font = `bold ${fs}px 'IBM Plex Mono', monospace`;
  c.fillStyle = "rgba(160,255,190,0.9)";
  c.fillText(`${d.icao} · ${o.northUp ? "NORTE ↑" : "PROA ↑"}`, 8, fs + 6);
  c.textAlign = "right";
  c.fillText(`HDG ${String(Math.round(d.self.hdg) % 360).padStart(3, "0")}`, S - 8, fs + 6);
  c.fillText(`${Math.round(d.self.altFt)} ft  ${Math.round(d.self.gsKt)} kt`, S - 8, S - 8);
  c.textAlign = "left";
  c.fillStyle = "rgba(160,255,190,0.65)";
  const nTr = d.contacts.filter((x) => x.kind === "traffic" || x.kind === "player").length;
  c.fillText(`${nTr} tráfegos · ${o.wxOn ? `WX ${String(Math.round(d.windDir)).padStart(3, "0")}°/${d.windKt}kt${d.wxOrganic ? ` · TILT ${o.tiltDeg > 0 ? "+" : ""}${o.tiltDeg}° G${o.gainDb > 0 ? "+" : ""}${o.gainDb}` : ""}` : "WX off"}`, 8, S - 8);
}
// ------------------------------------------------ radar WX orgânico
// Textura pequena (168×168) do campo de precipitação em dBZ,
// regenerada a ~4 Hz: cada célula precipitante é "espirrada" como
// metaball elíptico erodido por ruído ancorado no mundo (células
// vizinhas fundem numa mancha só), somada em Z linear, com fator de
// tilt por célula, atenuação ida+volta ao longo do raio (área cega
// atrás de núcleo forte) e eco de solo com feixe baixo. O leque de
// varredura (±68° à frente da proa) oscila como antena real e o eco
// esmaece atrás do feixe até a próxima passada.
const WX_N = 168;
const WX_SECTOR_DEG = 68;
let wxTex: { cv: HTMLCanvasElement; at: number; key: string } | null = null;

function wxHash(ix: number, iy: number): number {
  let h = (ix * 374761393 + iy * 668265263) | 0;
  h = Math.imul(h ^ (h >> 13), 1274126177);
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}
function wxNoise(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = wxHash(ix, iy), b = wxHash(ix + 1, iy);
  const c = wxHash(ix, iy + 1), d = wxHash(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Ângulo do feixe WX (graus rel. à proa): oscila no leque, ~3,4 s. */
function wxSweepDeg(t: number): number {
  const phase = (t / 3400) % 1;
  const tri = phase < 0.5 ? phase * 2 : 2 - phase * 2; // ida e volta
  return -WX_SECTOR_DEG + tri * 2 * WX_SECTOR_DEG;
}

function drawOrganicWx(
  c: CanvasRenderingContext2D, d: RadarData, t: number,
  o: { northUp: boolean; labels: boolean; tiltDeg: number; gainDb: number; rangeIdx: number },
  cx: number, cy: number, R: number, rangeM: number,
) {
  const sweepDeg = wxSweepDeg(t);
  const key = `${o.rangeIdx}|${o.tiltDeg}|${o.gainDb}`;
  if (!wxTex || wxTex.key !== key || t - wxTex.at > 250) {
    const cv = wxTex?.cv ?? document.createElement("canvas");
    cv.width = WX_N; cv.height = WX_N;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(WX_N, WX_N);
    const zLin = new Float32Array(WX_N * WX_N);
    const rateG = new Float32Array(WX_N * WX_N);
    const hdg = (d.self.hdg * Math.PI) / 180;
    const fwdX = Math.sin(hdg), fwdZ = -Math.cos(hdg); // proa no mundo
    const rgtX = Math.cos(hdg), rgtZ = Math.sin(hdg);
    const mPerPx = (2 * rangeM) / WX_N;
    const altAgl = d.wxMeta?.altAglM ?? 1000;
    // espirra cada célula precipitante (metaball elíptico + ruído)
    for (const cell of d.weatherCells) {
      const dxw = cell.x - d.self.x, dzw = cell.z - d.self.z;
      const dist = Math.hypot(dxw, dzw);
      if (dist > rangeM + Math.max(cell.rx, cell.rz) * 1.6) continue;
      const relR = dxw * rgtX + dzw * rgtZ;
      const relF = dxw * fwdX + dzw * fwdZ;
      const bearing = (Math.atan2(relR, relF) * 180) / Math.PI;
      if (Math.abs(bearing) > WX_SECTOR_DEG + 24) continue; // fora do leque
      const tiltK = tiltFactor(cell, dist, o.tiltDeg, altAgl);
      if (tiltK <= 0.03) continue;
      const zCore = Math.pow(10, cell.dbz / 10) * tiltK;
      const ci = (relR / (2 * rangeM) + 0.5) * WX_N;
      const cj = (0.5 - relF / (2 * rangeM)) * WX_N;
      const radPx = Math.ceil((Math.max(cell.rx, cell.rz) * 1.55) / mPerPx);
      for (let j = Math.max(0, Math.floor(cj - radPx)); j <= Math.min(WX_N - 1, Math.ceil(cj + radPx)); j++) {
        for (let i = Math.max(0, Math.floor(ci - radPx)); i <= Math.min(WX_N - 1, Math.ceil(ci + radPx)); i++) {
          const xRel = ((i + 0.5) / WX_N - 0.5) * 2 * rangeM;
          const fRel = (0.5 - (j + 0.5) / WX_N) * 2 * rangeM;
          const wxp = d.self.x + rgtX * xRel + fwdX * fRel;
          const wzp = d.self.z + rgtZ * xRel + fwdZ * fRel;
          const qx = (wxp - cell.x) / (cell.rx * 0.82);
          const qz = (wzp - cell.z) / (cell.rz * 0.82);
          const q2 = qx * qx + qz * qz;
          if (q2 > 3.2) continue;
          const n = 0.62 * wxNoise(wxp / 850 + cell.seed, wzp / 850) +
                    0.38 * wxNoise(wxp / 320, wzp / 320 + cell.seed);
          const profile = Math.exp(-q2 * 1.35) * (0.6 + 0.66 * n);
          const idx = j * WX_N + i;
          zLin[idx] += zCore * profile;
          rateG[idx] += cell.rateMmH * profile;
        }
      }
    }
    // segunda passada: atenuação ao longo do raio + eco de solo + cor
    const center = WX_N / 2;
    for (let j = 0; j < WX_N; j++) {
      for (let i = 0; i < WX_N; i++) {
        const idx = j * WX_N + i;
        const di = i + 0.5 - center, dj = center - (j + 0.5);
        const pxDist = Math.hypot(di, dj);
        if (pxDist > center) continue;
        const bearing = (Math.atan2(di, dj) * 180) / Math.PI;
        if (Math.abs(bearing) > WX_SECTOR_DEG) continue; // leque à frente
        const rangePxM = (pxDist / center) * rangeM;
        let dbz = zLin[idx] > 0 ? 10 * Math.log10(zLin[idx]) : -10;
        if (dbz > 14 && pxDist > 6) {
          // atenuação ida+volta: amostra a taxa entre a aeronave e o
          // pixel (sem o trecho final, p/ não auto-atenuar o núcleo)
          const steps = Math.min(26, Math.max(4, Math.round(pxDist / 4)));
          let att = 0;
          for (let sIdx = 1; sIdx < steps; sIdx++) {
            const f = (sIdx / steps) * 0.82;
            const si = Math.round(center + di * f - 0.5);
            const sj = Math.round(center - dj * f - 0.5);
            if (si < 0 || sj < 0 || si >= WX_N || sj >= WX_N) continue;
            att += specificAttenuationDbPerKm(rateG[sj * WX_N + si]) *
              ((rangePxM * 0.82) / steps / 1000);
          }
          dbz -= Math.min(38, 2 * att);
        }
        // eco de solo: feixe baixo perto do relevo (ruído do mundo)
        const xRel = (di / center) * rangeM, fRel = (dj / center) * rangeM;
        const wxp = d.self.x + rgtX * xRel + fwdX * fRel;
        const wzp = d.self.z + rgtZ * xRel + fwdZ * fRel;
        const gDbz = groundEchoDbz(rangePxM, o.tiltDeg, altAgl, wxNoise(wxp / 620, wzp / 620));
        if (gDbz > dbz) dbz = gDbz;
        const col = dbzColor(dbz + o.gainDb);
        if (col.a <= 0) continue;
        // esmaece atrás do feixe até a próxima varredura
        const behind = Math.abs(bearing - sweepDeg);
        const sweepK = 0.5 + 0.5 * Math.exp(-behind / 55);
        const o4 = idx * 4;
        img.data[o4] = col.r;
        img.data[o4 + 1] = col.g;
        img.data[o4 + 2] = col.b;
        img.data[o4 + 3] = Math.round(255 * col.a * sweepK);
      }
    }
    ctx.putImageData(img, 0, 0);
    wxTex = { cv, at: t, key };
  }
  // desenha a textura (proa acima; norte acima gira pela proa)
  c.save();
  c.translate(cx, cy);
  if (o.northUp) c.rotate((d.self.hdg * Math.PI) / 180);
  c.imageSmoothingEnabled = true;
  const rr = R - 12;
  c.drawImage(wxTex.cv, -rr, -rr, rr * 2, rr * 2);
  // feixe WX oscilando no leque
  const beam = (sweepDeg * Math.PI) / 180;
  c.strokeStyle = "rgba(125,211,252,0.55)";
  c.lineWidth = 1.4;
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(Math.sin(beam) * rr, -Math.cos(beam) * rr);
  c.stroke();
  // bordas do leque
  c.strokeStyle = "rgba(125,211,252,0.16)";
  c.lineWidth = 1;
  for (const edge of [-WX_SECTOR_DEG, WX_SECTOR_DEG]) {
    const a = (edge * Math.PI) / 180;
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(Math.sin(a) * rr, -Math.cos(a) * rr);
    c.stroke();
  }
  c.restore();
  // rótulo CB nos núcleos fortes (mesma célula da cena)
  if (o.labels) {
    const k = (R - 12) / rangeM;
    const rot = o.northUp ? 0 : (-d.self.hdg * Math.PI) / 180;
    const cs = Math.cos(rot), sn = Math.sin(rot);
    c.fillStyle = "rgba(255,140,170,0.8)";
    c.font = "bold 9px 'IBM Plex Mono', monospace";
    for (const cell of d.weatherCells) {
      if (!cell.isCB || cell.dbz < 42) continue;
      const dx = (cell.x - d.self.x) * k, dz = (cell.z - d.self.z) * k;
      const x = cx + dx * cs - dz * sn, y = cy + dx * sn + dz * cs;
      if (x < 8 || x > cx * 2 - 8 || y < 8 || y > cy * 2 - 8) continue;
      c.fillText("CB", x - 6, y + 3);
    }
  }
}
