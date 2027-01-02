"use client";
/**
 * Cockpit.tsx — painel de instrumentos redesenhado (v2.53.7 / 7f00cfc).
 *
 * Direção de arte: cabine de caça clássica inspirada no F-15 (metal
 * cinza-azulado fosco, glareshield, bezels parafusados, placards gravados,
 * anunciadores em faixa, MFDs com botões de borda/OSB), porém GENÉRICA:
 * serve a qualquer aeronave do simulador. Os três tipos de painel
 * (steam / mfd / glass, via spec.panel) compartilham a mesma carcaça física
 * e só mudam os instrumentos montados nela — como num painel real, onde a
 * estrutura é a mesma e os relógios/telas é que trocam.
 *
 * API pública INALTERADA em relação ao arquivo original:
 *   export default Cockpit({ snap, spec, panelHidden?, onToggleLight?,
 *                            onToggleSpoiler?, onToggleRudder?,
 *                            onToggleWar?, onRespawn? })
 *   export GunsightHUD({ snap, spec })
 * Logo, src/app/page.tsx não precisa de nenhuma alteração.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Snapshot } from "@/sim/engine";
import type { AircraftSpec } from "@/sim/aircraft";
import { WEAPON_LABEL } from "@/sim/aircraft";
import { Crosshair, Flame, Radar, TriangleAlert, Bomb, Rocket, RadioTower, Lightbulb, GripVertical } from "lucide-react";
import PanelShell from "./PanelShell";
import DrawerPanel, { RollToggle, RollUp, useDrawer } from "./DrawerPanel";

const fmt = (n: number, d = 0) => n.toLocaleString("pt-BR", { maximumFractionDigits: d, minimumFractionDigits: d });
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/* ============================ paleta / materiais ============================
 * F-15: painel em cinza-azulado (FS 36231-ish), glareshield preto fosco,
 * bezels pretos, marcações brancas gravadas, luzes âmbar/vermelhas/verdes.
 * Nada de neon solto: o verde fica só dentro das telas (MFD/HUD), como no
 * avião de verdade — é isso que faz o painel "parecer painel" e não overlay.
 */
const M = {
  panel: "linear-gradient(180deg,#3a4148 0%,#31373e 34%,#262c32 78%,#1d2227 100%)",
  panelEdge: "#14181c",
  glareshield: "linear-gradient(180deg,#22262b 0%,#14171b 55%,#0c0e11 100%)",
  bezel: "linear-gradient(180deg,#2b2f34,#171a1e 60%,#101317)",
  bezelRing: "#05070a",
  placard: "#c8cfd6",
  placardDim: "#8b949d",
  amber: "#ffb02a",
  red: "#ff4a3a",
  green: "#3dff6e",
  screenGreen: "#7dffa8",
  screenBlue: "#9fd8ff",
  yellow: "#ffd23c",
} as const;

const placardCls = "font-mono font-bold uppercase tracking-[0.18em]";

/** Parafuso de bezel/painel: cabeça com fenda, luz vindo de cima. */
function Screw({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <span aria-hidden className={`pointer-events-none absolute block h-[7px] w-[7px] rounded-full ${className}`}
      style={{
        background: "radial-gradient(circle at 35% 30%,#9aa3ab,#565e66 55%,#2c3238 100%)",
        boxShadow: "inset 0 0 0 1px rgba(0,0,0,.55), 0 1px 1px rgba(255,255,255,.08)",
        ...style,
      }}>
      <span className="absolute left-1/2 top-1/2 block h-px w-[5px] -translate-x-1/2 -translate-y-1/2 rotate-[38deg] bg-black/70" />
    </span>
  );
}

/**
 * Bezel físico de instrumento/tela: moldura preta parafusada, vidro com
 * reflexo diagonal sutil e placard gravado embaixo (nome do instrumento).
 * `osb` desenha os botões de borda de um MFD (decorativos, como os do F-15).
 */
function Bezel({ label, sub, osb = false, children }: {
  label: string; sub?: string; osb?: boolean; children: React.ReactNode;
}) {
  const osbRow = (vertical: boolean) => (
    <div aria-hidden className={`flex ${vertical ? "flex-col justify-between py-1" : "justify-between px-1"}`}>
      {Array.from({ length: 5 }).map((_, i) => (
        <span key={i} className="block rounded-[2px]"
          style={{
            width: vertical ? 7 : 14, height: vertical ? 14 : 7,
            background: "linear-gradient(180deg,#3d434a,#22272d)",
            boxShadow: "inset 0 1px 0 rgba(255,255,255,.14), inset 0 -1px 2px rgba(0,0,0,.7), 0 0 0 1px #0a0d10",
          }} />
      ))}
    </div>
  );
  return (
    <div className="relative flex flex-col items-center">
      <div className="relative rounded-[10px] p-[7px]"
        style={{
          background: M.bezel,
          boxShadow: `inset 0 1px 0 rgba(255,255,255,.13), inset 0 -2px 5px rgba(0,0,0,.75), 0 3px 8px rgba(0,0,0,.55), 0 0 0 1px ${M.bezelRing}`,
        }}>
        <Screw className="left-[3px] top-[3px]" />
        <Screw className="right-[3px] top-[3px]" />
        <Screw className="bottom-[3px] left-[3px]" />
        <Screw className="bottom-[3px] right-[3px]" />
        {osb ? (
          <div className="flex items-stretch gap-[5px]">
            {osbRow(true)}
            <div className="flex flex-col gap-[5px]">
              <div className="relative overflow-hidden rounded-[5px]">{children}<Glass /></div>
              {osbRow(false)}
            </div>
            {osbRow(true)}
          </div>
        ) : (
          <div className="relative overflow-hidden rounded-[5px]">{children}<Glass /></div>
        )}
      </div>
      <div className={`${placardCls} mt-1 text-center text-[8px] leading-none`} style={{ color: M.placard, textShadow: "0 1px 1px rgba(0,0,0,.8)" }}>
        {label}
        {sub && <span className="ml-1.5 normal-case tracking-normal" style={{ color: M.placardDim }}>{sub}</span>}
      </div>
    </div>
  );
}

/** Reflexo de vidro: faixa diagonal bem fraca sobre a tela/mostrador. */
function Glass() {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0"
      style={{ background: "linear-gradient(115deg,rgba(255,255,255,.10) 0%,rgba(255,255,255,.03) 32%,transparent 55%)" }} />
  );
}

/** Divisória vertical entre seções do painel (junta de chapa com rebites). */
function SectionDivider() {
  return (
    <div aria-hidden className="relative mx-0.5 w-px self-stretch"
      style={{ background: "linear-gradient(180deg,transparent,rgba(0,0,0,.65) 12%,rgba(0,0,0,.65) 88%,transparent)", boxShadow: "1px 0 0 rgba(255,255,255,.07)" }}>
      {[18, 50, 82].map((t) => (
        <span key={t} className="absolute left-1/2 block h-[5px] w-[5px] -translate-x-1/2 rounded-full"
          style={{ top: `${t}%`, background: "radial-gradient(circle at 35% 30%,#8b949d,#454d55 60%,#23282e)", boxShadow: "inset 0 0 0 1px rgba(0,0,0,.5)" }} />
      ))}
    </div>
  );
}

/* ============================ instrumentos ============================ */

/**
 * ADI / horizonte artificial — o instrumento central do F-15.
 * Bola céu/terra com escada de pitch (±10/20/30, marcas menores de 5),
 * arco de roll com ponteiro, símbolo fixo da aeronave em amarelo e
 * bandeirinha de pitch/roll no rodapé do mostrador.
 */
function Attitude({ pitch, roll, size = 150, digital = false }: { pitch: number; roll: number; size?: number; digital?: boolean }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const r = size / 2;
  const pxPerDeg = r / 42;
  const py = clamp(pitch, -42, 42) * pxPerDeg;
  const sky = digital ? "#14507e" : "#2b6ea8";
  const skyHi = digital ? "#1d6da8" : "#3d86c4";
  const gnd = digital ? "#5e3d16" : "#7a5222";
  const gndLo = digital ? "#3c270d" : "#54380f";
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Horizonte artificial: pitch ${Math.round(pitch)} graus, roll ${Math.round(roll)} graus`}>
      <defs>
        <clipPath id={`att-${uid}`}><circle cx={r} cy={r} r={r - 5} /></clipPath>
        <linearGradient id={`sky-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={skyHi} /><stop offset="100%" stopColor={sky} />
        </linearGradient>
        <linearGradient id={`gnd-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={gnd} /><stop offset="100%" stopColor={gndLo} />
        </linearGradient>
        <radialGradient id={`vig-${uid}`} cx="50%" cy="42%" r="72%">
          <stop offset="62%" stopColor="rgba(0,0,0,0)" /><stop offset="100%" stopColor="rgba(0,0,0,0.42)" />
        </radialGradient>
      </defs>
      <circle cx={r} cy={r} r={r - 1} fill="#0a0d10" stroke="#454d55" strokeWidth="2" />
      <g clipPath={`url(#att-${uid})`}>
        <g transform={`rotate(${-roll} ${r} ${r}) translate(0 ${py})`}>
          <rect x={-size} y={-size * 2} width={size * 3} height={size * 2 + r} fill={`url(#sky-${uid})`} />
          <rect x={-size} y={r} width={size * 3} height={size * 2} fill={`url(#gnd-${uid})`} />
          <line x1={-size} y1={r} x2={size * 2} y2={r} stroke="#f4f7f9" strokeWidth="2.2" />
          {[-30, -20, -10, 10, 20, 30].map((d) => {
            const w = Math.abs(d) === 10 ? 17 : 24;
            const y = r - d * pxPerDeg;
            return (
              <g key={d} stroke="#eef3f6" strokeWidth="1.5">
                <line x1={r - w} y1={y} x2={r - 7} y2={y} />
                <line x1={r + 7} y1={y} x2={r + w} y2={y} />
                <text x={r - w - 3} y={y + 3} fill="#eef3f6" stroke="none" fontSize="8.5" fontFamily="monospace" textAnchor="end">{Math.abs(d)}</text>
                <text x={r + w + 3} y={y + 3} fill="#eef3f6" stroke="none" fontSize="8.5" fontFamily="monospace">{Math.abs(d)}</text>
              </g>
            );
          })}
          {[-25, -15, -5, 5, 15, 25].map((d) => (
            <line key={d} x1={r - 9} y1={r - d * pxPerDeg} x2={r + 9} y2={r - d * pxPerDeg} stroke="#d7dee4" strokeWidth="1.1" opacity="0.85" />
          ))}
        </g>
        <circle cx={r} cy={r} r={r - 5} fill={`url(#vig-${uid})`} />
      </g>
      {/* arco de roll (fixo) + ponteiro (gira com a aeronave) */}
      {[-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60].map((a) => {
        const rad = (a * Math.PI) / 180;
        const long = a % 30 === 0;
        return (
          <line key={a}
            x1={r + Math.sin(rad) * (r - 7)} y1={r - Math.cos(rad) * (r - 7)}
            x2={r + Math.sin(rad) * (r - (long ? 16 : 12))} y2={r - Math.cos(rad) * (r - (long ? 16 : 12))}
            stroke={a === 0 ? M.yellow : "#d7dee4"} strokeWidth={a === 0 ? 2.6 : 1.4} />
        );
      })}
      <g transform={`rotate(${-roll} ${r} ${r})`}>
        <polygon points={`${r},${r - r + 9} ${r - 5.5},${r - r + 19} ${r + 5.5},${r - r + 19}`} fill={M.yellow} stroke="#0a0d10" strokeWidth="0.8" />
      </g>
      {/* símbolo fixo da aeronave */}
      <path d={`M ${r - 38} ${r} h 24 l 5 6 M ${r + 38} ${r} h -24 l -5 6`} stroke={M.yellow} strokeWidth="3.4" fill="none" strokeLinecap="round"
        style={{ filter: "drop-shadow(0 1px 1px rgba(0,0,0,.65))" }} />
      <circle cx={r} cy={r} r="2.6" fill={M.yellow} stroke="#0a0d10" strokeWidth="0.8" />
    </svg>
  );
}

/**
 * Relógio redondo analógico (six-pack / standby): mostrador preto fosco,
 * escala com ticks menores, arcos de limite, ponteiro com contrapeso e
 * janela digital embaixo — leitura rápida de relance + valor exato.
 */
function RoundDial({ label, value, unit, max, size = 108, digits = 0, danger = 0, marks }:
  { label: string; value: number; unit: string; max: number; size?: number; digits?: number; danger?: number;
    marks?: { vs: number; vr: number; vne: number } }) {
  const r = size / 2;
  const angOf = (v: number) => (clamp(v, 0, max) / max) * 300 - 150;
  const ang = angOf(value);
  const arc = (v0: number, v1: number, color: string) => {
    const a0 = (angOf(v0) * Math.PI) / 180, a1 = (angOf(v1) * Math.PI) / 180;
    const rr = r - 9;
    const large = Math.abs(angOf(v1) - angOf(v0)) > 180 ? 1 : 0;
    return <path d={`M ${r + Math.sin(a0) * rr} ${r - Math.cos(a0) * rr} A ${rr} ${rr} 0 ${large} 1 ${r + Math.sin(a1) * rr} ${r - Math.cos(a1) * rr}`}
      fill="none" stroke={color} strokeWidth="4.5" opacity="0.9" />;
  };
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${label}: ${fmt(value, digits)} ${unit}`}>
      <circle cx={r} cy={r} r={r - 1} fill="#0b0e11" stroke="#454d55" strokeWidth="2" />
      <circle cx={r} cy={r} r={r - 6} fill="none" stroke="#1e242a" strokeWidth="1" />
      {marks && arc(0, marks.vs, M.red)}
      {marks && marks.vne < max && arc(marks.vne, max, M.red)}
      {marks && arc(marks.vs, Math.min(marks.vne, max), "#2e7d46")}
      {Array.from({ length: 51 }).map((_, i) => {
        if (i % 5 === 0) return null;
        const a = ((i / 50) * 300 - 150) * (Math.PI / 180);
        return <line key={i} x1={r + Math.sin(a) * (r - 8)} y1={r - Math.cos(a) * (r - 8)}
          x2={r + Math.sin(a) * (r - 12)} y2={r - Math.cos(a) * (r - 12)} stroke="#7d868f" strokeWidth="1" />;
      })}
      {Array.from({ length: 11 }).map((_, i) => {
        const a = ((i / 10) * 300 - 150) * (Math.PI / 180);
        const isDanger = danger > 0 && i / 10 >= danger;
        return (
          <g key={i}>
            <line x1={r + Math.sin(a) * (r - 7)} y1={r - Math.cos(a) * (r - 7)}
              x2={r + Math.sin(a) * (r - 15)} y2={r - Math.cos(a) * (r - 15)}
              stroke={isDanger ? "#ff6a5a" : "#e8eef2"} strokeWidth="2.2" />
            <text x={r + Math.sin(a) * (r - 24)} y={r - Math.cos(a) * (r - 24) + 3}
              fill="#aeb7bf" fontSize="8" fontFamily="monospace" textAnchor="middle">{fmt((i / 10) * max)}</text>
          </g>
        );
      })}
      {marks && (
        <g transform={`rotate(${angOf(marks.vr)} ${r} ${r})`}>
          <polygon points={`${r},${7} ${r - 5},${18} ${r + 5},${18}`} fill={M.red} stroke="#0a0d10" strokeWidth="0.7" />
        </g>
      )}
      <g transform={`rotate(${ang} ${r} ${r})`} style={{ filter: "drop-shadow(0 1px 1px rgba(0,0,0,.7))" }}>
        <polygon points={`${r - 2.2},${r + 12} ${r},${r - r + 15} ${r + 2.2},${r + 12}`} fill="#f4f7f9" />
      </g>
      <circle cx={r} cy={r} r="4.5" fill="#394149" stroke="#0a0d10" />
      <text x={r} y={r + 24} fill="#98a2ab" fontSize="7.5" textAnchor="middle" fontWeight="bold" letterSpacing="1.2">{label}</text>
      <rect x={r - 24} y={r + 28} width="48" height="14" rx="2.5" fill="#04070a" stroke="#333b43" />
      <text x={r} y={r + 38.5} fill="#f0f4f7" fontSize="9.5" textAnchor="middle" fontFamily="monospace" fontWeight="bold">{fmt(value, digits)}{unit}</text>
    </svg>
  );
}

/**
 * HSI / bússola: rosa dos ventos girante, lubber line amarela no topo,
 * janela digital de proa no centro e letras cardeais sempre legíveis.
 */
function Compass({ heading, size = 130, digital = false }: { heading: number; size?: number; digital?: boolean }) {
  const r = size / 2;
  const cards: [number, string][] = [[0, "N"], [90, "L"], [180, "S"], [270, "O"]];
  const hdg = ((Math.round(heading) % 360) + 360) % 360;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Proa ${hdg} graus`}>
      <circle cx={r} cy={r} r={r - 1} fill={digital ? "#06110b" : "#0b0e11"} stroke="#454d55" strokeWidth="2" />
      <circle cx={r} cy={r} r={r - 6} fill="none" stroke={digital ? "#173526" : "#1e242a"} strokeWidth="1" />
      <g transform={`rotate(${-heading} ${r} ${r})`}>
        {Array.from({ length: 72 }).map((_, i) => {
          const deg = i * 5;
          const a = (deg * Math.PI) / 180;
          const major = deg % 30 === 0;
          return <line key={i} x1={r + Math.sin(a) * (r - 7)} y1={r - Math.cos(a) * (r - 7)}
            x2={r + Math.sin(a) * (r - (major ? 16 : 11))} y2={r - Math.cos(a) * (r - (major ? 16 : 11))}
            stroke={major ? "#e8eef2" : "#7d868f"} strokeWidth={major ? 2 : 1} />;
        })}
        {[30, 60, 120, 150, 210, 240, 300, 330].map((deg) => (
          <text key={deg} x={r + Math.sin((deg * Math.PI) / 180) * (r - 25)} y={r - Math.cos((deg * Math.PI) / 180) * (r - 25) + 3.5}
            fill="#98a2ab" fontSize="8" fontFamily="monospace" textAnchor="middle"
            transform={`rotate(${deg} ${r + Math.sin((deg * Math.PI) / 180) * (r - 25)} ${r - Math.cos((deg * Math.PI) / 180) * (r - 25)})`}>
            {deg / 10}
          </text>
        ))}
        {cards.map(([deg, txt]) => (
          <text key={deg} x={r + Math.sin((deg * Math.PI) / 180) * (r - 26)} y={r - Math.cos((deg * Math.PI) / 180) * (r - 26) + 5}
            fill={txt === "N" ? "#ff6a5a" : "#f0f4f7"} fontSize="13" fontWeight="bold" textAnchor="middle"
            transform={`rotate(${deg} ${r + Math.sin((deg * Math.PI) / 180) * (r - 26)} ${r - Math.cos((deg * Math.PI) / 180) * (r - 26)})`}>{txt}</text>
        ))}
      </g>
      {/* símbolo da aeronave (fixo) */}
      <path d={`M ${r} ${r - 15} l 3.5 9 h -7 Z M ${r - 11} ${r + 3} h 22 M ${r} ${r - 6} v 15 M ${r - 6} ${r + 11} h 12`}
        stroke={M.yellow} strokeWidth="1.8" fill="none" strokeLinejoin="round" opacity="0.95" />
      <polygon points={`${r},${6} ${r - 5.5},${16} ${r + 5.5},${16}`} fill={M.yellow} stroke="#0a0d10" strokeWidth="0.7" />
      <rect x={r - 23} y={size - 27} width="46" height="18" rx="3" fill="#04070a" stroke={digital ? "#2f4f3f" : "#333b43"} />
      <text x={r} y={size - 14} fill={digital ? M.screenGreen : "#f0f4f7"} fontSize="12" fontFamily="monospace" textAnchor="middle" fontWeight="bold">
        {String(hdg).padStart(3, "0")}°
      </text>
    </svg>
  );
}

/**
 * Fita vertical (IAS/ALT estilo PFD/MFD): janela central com o valor exato,
 * escala rolante, faixas vermelhas de limite (Vs/Vne) e bug de Vr — a
 * leitura é "valor no meio, tendência na fita", como num caça moderno.
 */
function Tape({ value, label, unit, step, digits = 0, height = 170, green = false, marks }:
  { value: number; label: string; unit: string; step: number; digits?: number; height?: number; green?: boolean;
    marks?: { vs: number; vr: number; vne: number } }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const h = height, w = 78, mid = h / 2;
  const col = green ? M.screenGreen : M.screenBlue;
  const dim = green ? "#4d8a63" : "#4d7191";
  const ticks: { v: number; y: number }[] = [];
  const base = Math.round(value / step) * step;
  for (let i = -5; i <= 5; i++) {
    const v = base + i * step;
    ticks.push({ v, y: mid - ((v - value) / step) * (h / 9) });
  }
  const yOf = (v: number) => mid - ((v - value) / step) * (h / 9);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${label}: ${fmt(value, digits)} ${unit}`}
      className="block" style={{ background: green ? "#04120a" : "#050d16" }}>
      <defs>
        <clipPath id={`tape-${uid}`}><rect x="0" y="0" width={w} height={h} /></clipPath>
        <linearGradient id={`fade-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(0,0,0,0.55)" /><stop offset="18%" stopColor="rgba(0,0,0,0)" />
          <stop offset="82%" stopColor="rgba(0,0,0,0)" /><stop offset="100%" stopColor="rgba(0,0,0,0.55)" />
        </linearGradient>
      </defs>
      <g clipPath={`url(#tape-${uid})`}>
        {marks && (() => {
          const band = (vTop: number, vBot: number) => {
            const y1 = Math.max(-4, yOf(vTop)), y2 = Math.min(h + 4, yOf(vBot));
            return y2 > y1 ? <rect x="0" y={y1} width="8" height={y2 - y1} fill={M.red} opacity="0.9" /> : null;
          };
          const vrY = yOf(marks.vr);
          return (<>
            {band(marks.vs, -9999)}
            {band(99999, marks.vne)}
            {vrY > -6 && vrY < h + 6 && (
              <g>
                <polygon points={`8,${vrY} 17,${vrY - 5.5} 17,${vrY + 5.5}`} fill={M.red} />
                <text x="19" y={vrY + 3} fill="#ff8a7a" fontSize="7.5" fontFamily="monospace" fontWeight="bold">Vr</text>
              </g>
            )}
          </>);
        })()}
        {ticks.map(({ v, y }, i) => (
          <g key={i}>
            <line x1={w - 13} y1={y} x2={w - 4} y2={y} stroke={dim} strokeWidth="1.5" />
            <line x1={w - 9} y1={y + (h / 18)} x2={w - 4} y2={y + (h / 18)} stroke={dim} strokeWidth="1" opacity="0.6" />
            <text x={w - 17} y={y + 3.5} fill={col} opacity="0.82" fontSize="9.5" textAnchor="end" fontFamily="monospace">{fmt(v, digits)}</text>
          </g>
        ))}
        <rect x="0" y="0" width={w} height={h} fill={`url(#fade-${uid})`} />
      </g>
      {/* janela do valor atual */}
      <path d={`M 3 ${mid - 13} h ${w - 16} l 10 13 l -10 13 H 3 Z`} fill="#02060a" stroke={col} strokeWidth="1.6" />
      <text x={w - 17} y={mid + 5} fill={col} fontSize="14.5" fontFamily="monospace" fontWeight="bold" textAnchor="end">{fmt(value, digits)}</text>
      <text x={w / 2} y={13} fill={dim} fontSize="8.5" textAnchor="middle" fontWeight="bold" letterSpacing="1.6">{label} · {unit}</text>
    </svg>
  );
}

/** MFD de radar: tela verde com anéis de distância, varredura e alvos. */
function RadarScope({ snap, size = 140 }: { snap: Snapshot; size?: number }) {
  const s = size, r = s / 2;
  return (
    <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} role="img" aria-label="Radar" className="block" style={{ background: "#03100a" }}>
      {[0.33, 0.66, 1].map((f) => (
        <circle key={f} cx={r} cy={r} r={(r - 9) * f} fill="none" stroke="#1c4630" strokeWidth="1" />
      ))}
      <line x1={r} y1="7" x2={r} y2={s - 7} stroke="#143625" />
      <line x1="7" y1={r} x2={s - 7} y2={r} stroke="#143625" />
      {[0, 90, 180, 270].map((deg) => (
        <text key={deg} x={r + Math.sin((deg * Math.PI) / 180) * (r - 15)} y={r - Math.cos((deg * Math.PI) / 180) * (r - 15) + 3}
          fill="#3f7d58" fontSize="7.5" fontFamily="monospace" textAnchor="middle">{deg === 0 ? "N" : deg}</text>
      ))}
      <g transform={`rotate(${(snap.time / 22) % 360} ${r} ${r})`}>
        <path d={`M ${r} ${r} L ${r} 9 A ${r - 9} ${r - 9} 0 0 1 ${r + 28} 13 Z`} fill="rgba(90,255,138,0.15)" />
        <line x1={r} y1={r} x2={r} y2="9" stroke="#5aff8a" strokeWidth="1.4" opacity="0.75" />
      </g>
      {snap.radar.map((b, i) => {
        const x = r + b.x * (r - 11), y = r - b.y * (r - 11);
        const color = b.kind === "hostile" ? "#ff5a4a" : b.kind === "player" ? "#4ab8ff" : "#5aff8a";
        return b.kind === "hostile"
          ? <polygon key={i} points={`${x},${y - 4.5} ${x + 4.5},${y} ${x},${y + 4.5} ${x - 4.5},${y}`} fill={color} stroke="#0a0d10" strokeWidth="0.6" />
          : <rect key={i} x={x - 3} y={y - 3} width="6" height="6" fill={color} stroke="#0a0d10" strokeWidth="0.6" />;
      })}
      <polygon points={`${r},${r - 6.5} ${r + 4.5},${r + 4.5} ${r - 4.5},${r + 4.5}`} fill={M.yellow} stroke="#0a0d10" strokeWidth="0.7" />
      <text x="7" y="13" fill="#5aff8a" fontSize="8" fontFamily="monospace" fontWeight="bold">RDR</text>
      <text x={s - 7} y="13" fill="#3f7d58" fontSize="8" fontFamily="monospace" textAnchor="end">8 KM</text>
      <text x={r} y={s - 6} fill="#3f7d58" fontSize="7" fontFamily="monospace" textAnchor="middle">▲ VOCÊ ◆ HOSTIL ■ TRÁFEGO</text>
    </svg>
  );
}

/**
 * Indicador vertical de motor/combustível (estilo "engine instruments" do
 * F-15, à direita do painel): trilho gravado, preenchimento com gradiente,
 * zona vermelha no topo e valor digital embaixo.
 */
function VGauge({ label, value, display, color, warn = false, redTop = false }: {
  label: string; value: number; display: string; color: string; warn?: boolean; redTop?: boolean;
}) {
  const pct = clamp(value, 0, 1) * 100;
  return (
    <div className="flex flex-col items-center gap-1" title={`${label}: ${display}`}>
      <div className="relative h-[104px] w-[22px] overflow-hidden rounded-[3px]"
        style={{ background: "#0a0d10", boxShadow: "inset 0 0 0 1px #333b43, inset 0 2px 6px rgba(0,0,0,.8)" }}>
        {redTop && <div className="absolute inset-x-0 top-0 h-[12%]" style={{ background: "rgba(255,58,42,.35)" }} />}
        {[25, 50, 75].map((t) => (
          <div key={t} className="absolute inset-x-0 h-px bg-white/15" style={{ bottom: `${t}%` }} />
        ))}
        <div className="absolute inset-x-[3px] bottom-[3px] rounded-[2px] transition-[height] duration-150"
          style={{
            height: `calc(${pct}% - 3px)`,
            background: `linear-gradient(180deg, ${color}, ${color}99)`,
            boxShadow: warn ? `0 0 9px ${color}` : "none",
          }} />
      </div>
      <span className={`${placardCls} text-[7.5px] leading-none`} style={{ color: warn ? "#ff8a7a" : M.placardDim }}>{label}</span>
      <span className="font-mono text-[9px] font-bold leading-none" style={{ color: warn ? "#ff8a7a" : "#e8eef2" }}>{display}</span>
    </div>
  );
}

/**
 * Luz anunciadora gravada: apagada = lente escura com texto fantasma;
 * acesa = lente colorida acesa por trás (glow contido, sem neon).
 */
function Lamp({ on, label, color = "#5aff8a", icon }: { on: boolean; label: string; color?: string; icon?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-0.5" title={label}>
      <div className="flex h-[22px] min-w-[46px] items-center justify-center rounded-[3px] px-1 text-[8px] font-black tracking-wide transition-colors"
        style={{
          color: on ? "#0b0f14" : "#4c555e",
          background: on
            ? `linear-gradient(180deg, ${color}, ${color}cc)`
            : "linear-gradient(180deg,#1a1f24,#12161b)",
          boxShadow: on
            ? `0 0 10px ${color}55, inset 0 1px 0 rgba(255,255,255,.45), inset 0 0 0 1px rgba(0,0,0,.45)`
            : "inset 0 1px 3px rgba(0,0,0,.8), inset 0 0 0 1px #2c333a",
        }}>
        {icon ?? label}
      </div>
      <span className={`${placardCls} text-[6.5px] leading-none`} style={{ color: M.placardDim }}>{label}</span>
    </div>
  );
}

/** Três verdes do trem de pouso (por perna) — lógica original, lente nova. */
function GearLights({ snap }: { snap: Snapshot }) {
  if (!snap.gearLegsOn) return <Lamp on={snap.gear} label="TREM" />;
  const dot = (ind: string, label: string, title: string) => {
    const color = ind === "green" ? M.green : ind === "red" ? "#ff3a2a" : ind === "transit" ? M.amber : "#232a30";
    const lit = ind !== "off";
    return (
      <span key={label} title={title} className="flex flex-col items-center gap-0.5">
        <span className={`block h-[11px] w-[11px] rounded-full ${ind === "red" ? "animate-pulse" : ""}`}
          style={{
            background: lit ? `radial-gradient(circle at 38% 32%, #ffffffcc, ${color} 55%)` : "#1a2026",
            boxShadow: lit ? `0 0 8px ${color}88, inset 0 0 0 1px rgba(0,0,0,.5)` : "inset 0 1px 3px rgba(0,0,0,.85), inset 0 0 0 1px #2c333a",
          }} />
        <span className={`${placardCls} text-[6.5px] leading-none`} style={{ color: M.placardDim }}>{label}</span>
      </span>
    );
  };
  const title = (name: string, l: Snapshot["gearLegs"]["nose"]) =>
    `${name}: ${l.collapsed ? "COLAPSADO" : l.locked ? "baixado e travado" : `posição ${Math.round(l.pos * 100)}% sem trava`} · saúde ${Math.round(l.health * 100)}%`;
  return (
    <span className="flex items-start gap-2 rounded-[4px] px-2 py-1.5" title="Trem de pouso: esquerdo · bequilha · direito (verde = baixado e travado)"
      style={{ background: "linear-gradient(180deg,#1a1f24,#12161b)", boxShadow: "inset 0 1px 3px rgba(0,0,0,.8), inset 0 0 0 1px #2c333a" }}>
      {dot(snap.gearLegs.left.ind, "ESQ", title("Principal esquerdo", snap.gearLegs.left))}
      {dot(snap.gearLegs.nose.ind, "BEQ", title("Bequilha", snap.gearLegs.nose))}
      {dot(snap.gearLegs.right.ind, "DIR", title("Principal direito", snap.gearLegs.right))}
    </span>
  );
}

/* ============================ HUD (caças) ============================ */
/**
 * HUD estilo F-15: simbologia verde fosca, escada de pitch que rola com a
 * aeronave, fita de proa no topo, caixas de IAS/ALT nas laterais e
 * retículo central. Mesmos dados da versão original, hierarquia visual nova:
 * o que importa (IAS/ALT/proa) grande; o resto pequeno e nas bordas.
 */
export function GunsightHUD({ snap, spec }: { snap: Snapshot; spec: AircraftSpec }) {
  if (!spec.gunsight || snap.camera === "tower" || snap.crashed) return null;
  const green = "#7dffa8";
  const hdg = ((Math.round(snap.headingDeg) % 360) + 360) % 360;
  const tapeTicks = [-30, -20, -10, 0, 10, 20, 30].map((off) => {
    const deg = (((hdg + off) % 360) + 360) % 360;
    return { off, deg, x: 220 + off * 3.4 };
  });
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <svg width="460" height="370" viewBox="0 0 460 370" className="h-auto max-h-[72dvh] w-[min(460px,96vw)]" style={{ filter: "drop-shadow(0 0 3px rgba(90,255,138,0.45))" }}>
        {/* fita de proa */}
        <g fontFamily="monospace" fill={green}>
          {tapeTicks.map(({ off, deg, x }) => (
            <g key={off} opacity={off === 0 ? 1 : 0.65}>
              <line x1={x} y1="30" x2={x} y2={off === 0 ? 40 : 36} stroke={green} strokeWidth={off === 0 ? 2 : 1.2} />
              <text x={x} y="24" fontSize={off === 0 ? 13 : 10} fontWeight={off === 0 ? "bold" : "normal"} textAnchor="middle">
                {String(deg).padStart(3, "0")}
              </text>
            </g>
          ))}
          <polygon points="220,44 214,52 226,52" fill={green} />
        </g>
        {/* escada de pitch */}
        <g transform={`rotate(${-snap.rollDeg} 230 185) translate(0 ${snap.pitchDeg * 3.2})`} opacity="0.8">
          {[-20, -10, 10, 20].map((d) => (
            <g key={d} stroke={green} strokeWidth="1.1">
              <line x1="152" y1={185 - d * 3.2} x2="196" y2={185 - d * 3.2} strokeDasharray={d < 0 ? "5 4" : ""} />
              <line x1="264" y1={185 - d * 3.2} x2="308" y2={185 - d * 3.2} strokeDasharray={d < 0 ? "5 4" : ""} />
              <text x="144" y={188 - d * 3.2} fill={green} stroke="none" fontSize="9" textAnchor="end" fontFamily="monospace">{d}</text>
              <text x="316" y={188 - d * 3.2} fill={green} stroke="none" fontSize="9" fontFamily="monospace">{d}</text>
            </g>
          ))}
          <line x1="118" y1="185" x2="196" y2="185" stroke={green} strokeWidth="1.4" />
          <line x1="264" y1="185" x2="342" y2="185" stroke={green} strokeWidth="1.4" />
        </g>
        {/* retículo */}
        <circle cx="230" cy="185" r="34" fill="none" stroke={green} strokeWidth="1.4" opacity="0.92" />
        <circle cx="230" cy="185" r="2" fill={green} />
        <line x1="230" y1="141" x2="230" y2="156" stroke={green} strokeWidth="1.4" />
        <line x1="230" y1="214" x2="230" y2="229" stroke={green} strokeWidth="1.4" />
        <line x1="186" y1="185" x2="201" y2="185" stroke={green} strokeWidth="1.4" />
        <line x1="259" y1="185" x2="274" y2="185" stroke={green} strokeWidth="1.4" />
        {/* caixas laterais IAS / ALT */}
        <g fontFamily="monospace" fill={green}>
          <rect x="38" y="150" width="72" height="42" fill="rgba(2,14,8,0.35)" stroke={green} strokeWidth="1.1" />
          <text x="104" y="172" fontSize="17" fontWeight="bold" textAnchor="end">{fmt(snap.ias)}</text>
          <text x="104" y="186" fontSize="8" textAnchor="end" opacity="0.8">IAS KT</text>
          <text x="38" y="210" fontSize="11">M {snap.mach.toFixed(2)}</text>
          <text x="38" y="226" fontSize="11">{snap.gForce.toFixed(1)}G</text>
          <text x="38" y="242" fontSize="8.5" fill="#ff8a7a">Vs {fmt(snap.vsKt)} · Vr {fmt(snap.vrKt)}</text>
          <rect x="350" y="150" width="72" height="42" fill="rgba(2,14,8,0.35)" stroke={green} strokeWidth="1.1" />
          <text x="416" y="172" fontSize="17" fontWeight="bold" textAnchor="end">{fmt(snap.altFt)}</text>
          <text x="416" y="186" fontSize="8" textAnchor="end" opacity="0.8">ALT FT</text>
          <text x="422" y="210" fontSize="11" textAnchor="end">{snap.vsFpm >= 0 ? "+" : ""}{fmt(snap.vsFpm)} FPM</text>
          <text x="422" y="226" fontSize="11" textAnchor="end">AGL {fmt(snap.aglFt)}</text>
          <text x="422" y="242" fontSize="8.5" textAnchor="end" opacity="0.8">QNH {snap.qnhSet}</text>
        </g>
        {/* trava IR */}
        {snap.lock && (
          <g>
            <rect x="188" y="262" width="84" height="36" fill="rgba(20,4,2,0.4)" stroke={snap.weapon === "missileIR" ? "#ff5a4a" : green} strokeWidth="1.6">
              <animate attributeName="opacity" values="1;0.4;1" dur="0.8s" repeatCount="indefinite" />
            </rect>
            <text x="230" y="277" fill="#ff8a7a" fontSize="9.5" fontFamily="monospace" textAnchor="middle" fontWeight="bold">TRAVA IR</text>
            <text x="230" y="291" fill={green} fontSize="8.5" fontFamily="monospace" textAnchor="middle">
              {snap.lock.name} · {(snap.lock.dist / 1000).toFixed(1)}km
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

/* ============================ avisos ============================ */
function Warnings({ snap }: { snap: Snapshot }) {
  const w: { txt: string; color: string }[] = [];
  if (snap.stall) w.push({ txt: "ESTOL", color: "#ff4a3a" });
  if (snap.overspeed) w.push({ txt: "SOBREVELOCIDADE", color: "#ff9a3c" });
  if (!snap.onGround && snap.aglFt < 400 && snap.vsFpm < -1600) w.push({ txt: "PULL UP", color: "#ff4a3a" });
  if (snap.airspaceWarning) w.push({ txt: "ZONA DE CONTROLE — CHAME A TORRE", color: "#ffd23c" });
  if (snap.fuelPct < 15) w.push({ txt: "COMBUSTÍVEL BAIXO", color: "#ff9a3c" });
  if (snap.threat?.kind === "ir") w.push({ txt: `MÍSSIL IR — FLARES (Z) · ${(snap.threat.dist / 1000).toFixed(1)} km`, color: "#ff3a2a" });
  else if (snap.threat?.kind === "radar") w.push({ txt: `MÍSSIL RADAR — CHAFF (X) · ${(snap.threat.dist / 1000).toFixed(1)} km`, color: "#ff3a2a" });
  else if (snap.threat?.kind === "lock") w.push({ txt: `RWR: ${snap.threat.by} ILUMINANDO — ${(snap.threat.dist / 1000).toFixed(1)} km`, color: "#ffb02a" });
  if (snap.inCloud > 0.25 && snap.inCB) w.push({ txt: "CUMULONIMBUS — TURBULÊNCIA SEVERA", color: "#fb7185" });
  if (snap.envDamage && snap.hail01 > 0.25) w.push({ txt: "GRANIZO — SAIA DA CÉLULA", color: "#e0f2fe" });
  if (snap.envDamage && snap.shear01 > 0.42 && !snap.onGround) w.push({ txt: "WIND SHEAR — ARREMETA", color: "#ff4a3a" });
  if (snap.envDamage && snap.icePct > 45) w.push({ txt: `GELO SEVERO ${snap.icePct}% — ANTI-GELO (F6)`, color: "#7dd3fc" });
  else if (snap.envDamage && snap.icePct > 12) w.push({ txt: `GELO ${snap.icePct}%${snap.antiIce ? " · ANTI-GELO ON" : " — F6"}`, color: "#bae6fd" });
  if (snap.radioOut) w.push({ txt: "RÁDIO FORA", color: "#facc15" });
  else if (snap.inCloud > 0.45) w.push({ txt: "VOO POR INSTRUMENTOS (IMC — EM NUVEM)", color: "#7dd3fc" });
  for (const f of snap.failures ?? []) {
    if (f.kind === "engine_fire" || f.kind === "radio") continue; // já têm aviso próprio
    w.push({ txt: `${f.label.toUpperCase()} ${Math.round(f.intensity * 100)}%`, color: f.intensity > 0.6 ? "#ff4a3a" : "#ffb02a" });
  }
  if (snap.brake && snap.onGround) w.push({ txt: "FREIO ESTACIONÁRIO", color: "#ffd23c" });
  if (snap.gearLegsOn && !snap.onGround) {
    const bad = (["left", "nose", "right"] as const).filter((id) => snap.gearLegs[id].ind === "red");
    if (bad.length > 0 && snap.gearPos > 0.5) {
      const names = { left: "PRINCIPAL ESQ.", nose: "BEQUILHA", right: "PRINCIPAL DIR." } as const;
      w.push({ txt: `TREM NÃO TRAVADO — ${bad.map((id) => names[id]).join(" + ")}`, color: "#ff4a3a" });
    }
  }
  if (snap.engineFire) w.push({ txt: "FOGO NO MOTOR", color: "#ff4a3a" });
  else if (snap.hp < snap.hpMax * 0.55 && !snap.crashed) w.push({ txt: "DANO ESTRUTURAL", color: "#ff9a3c" });
  if (snap.repair > 0.02) w.push({ txt: `EQUIPE DE SOLO ${Math.round(snap.repair * 100)}%`, color: "#5aff8a" });
  if (!snap.towerAlive) w.push({ txt: "TORRE DESTRUÍDA — SEM ATC", color: "#ff9a3c" });
  if (w.length === 0) return null;
  return (
    <div className="pointer-events-none absolute left-1/2 top-[16%] z-20 flex w-max max-w-[96vw] -translate-x-1/2 flex-col items-center gap-1.5">
      {w.map((x) => (
        <div key={x.txt} className="max-w-full animate-pulse rounded-[4px] border-2 px-3 py-1 text-center font-mono text-[11px] font-black tracking-[0.1em] sm:px-4 sm:text-sm sm:tracking-[0.14em]"
          style={{
            borderColor: x.color, color: x.color,
            background: "linear-gradient(180deg,rgba(24,10,8,0.88),rgba(12,6,5,0.88))",
            boxShadow: `0 0 18px ${x.color}44, inset 0 0 12px ${x.color}22`,
          }}>
          ⚠ {x.txt}
        </div>
      ))}
    </div>
  );
}

/* ============================ faixa compacta ============================ */
function CompactStrip({ snap, spec }: { snap: Snapshot; spec: AircraftSpec }) {
  const item = (label: string, value: string, warn = false) => (
    <div className="flex flex-col items-center px-1.5 sm:px-3">
      <span className={`${placardCls} text-[7.5px]`} style={{ color: M.placardDim }}>{label}</span>
      <span className={`font-mono text-sm font-bold ${warn ? "text-red-400" : "text-emerald-300"}`}>{value}</span>
    </div>
  );
  return (
    <div className="pointer-events-none absolute bottom-14 left-1/2 z-10 flex max-w-[98vw] -translate-x-1/2 flex-wrap items-center justify-center gap-y-1 rounded-md px-1 py-1.5 backdrop-blur-sm"
      style={{ background: M.panel, boxShadow: `inset 0 1px 0 rgba(255,255,255,.12), 0 6px 18px rgba(0,0,0,.55), 0 0 0 1px ${M.panelEdge}` }}>
      {item("IAS", `${fmt(snap.ias)} kt`, snap.stall)}
      {item("MACH", snap.mach.toFixed(2), snap.mach >= 1)}
      {item("ALT", `${fmt(snap.altFt)} ft`)}
      {item("QNH", `${snap.qnhSet}`, snap.qnhSet !== snap.wx.qnh)}
      {item("V/S", `${snap.vsFpm >= 0 ? "+" : ""}${fmt(snap.vsFpm)}`)}
      {item("PROA", `${String(Math.round(snap.headingDeg) % 360).padStart(3, "0")}°`)}
      {item("MOTOR", snap.engineOn ? `${Math.round(snap.rpm * 100)}%` : "DESLIG", !snap.engineOn)}
      {item("POT", `${Math.round(snap.throttle * 100)}%${snap.afterburner ? " PC" : ""}`)}
      {item("G", snap.gForce.toFixed(1), snap.gForce > spec.gLimit)}
      {item("TREM", snap.gearLegsOn
        ? (["left", "nose", "right"] as const).map((id) => snap.gearLegs[id].ind === "green" ? "●" : snap.gearLegs[id].ind === "off" ? "○" : "◐").join("")
        : snap.gear ? "▼ BAIXO" : "▲ CIMA",
        snap.gearLegsOn && (["left", "nose", "right"] as const).some((id) => snap.gearLegs[id].ind === "red"))}
      {item("FLAP", `${snap.flaps * 30}°`)}
      {item("SPOIL", `${Math.round(snap.spoiler * 100)}%`, snap.spoiler > 0.05)}
      {item("F.AERO", `${Math.round(snap.speedBrake * 100)}%`, snap.speedBrake > 0.05)}
      {item("LEME", snap.rudderCoupled ? "ACOPL" : "INDEP")}
      {item("TRIM", `${snap.trimPct > 0 ? "+" : ""}${snap.trimPct}%`, Math.abs(snap.trimPct) > 60)}
      {item("ESTADO", snap.warDeclared ? "⚔ GUERRA" : "🕊 PAZ", snap.warDeclared)}
      {item("COMB", `${Math.round(snap.fuelPct)}%`, snap.fuelPct < 15)}
      {item("INTEG", `${Math.round((snap.hp / snap.hpMax) * 100)}%`, snap.hp < snap.hpMax * 0.5)}
    </div>
  );
}
function LightsPanel({ snap, onToggleLight, onToggleSpoiler, onToggleRudder }: {
  snap: Snapshot;
  onToggleLight?: (key: keyof Snapshot["lights"]) => void;
  onToggleSpoiler?: () => void;
  onToggleRudder?: () => void;
}) {
  const items: { key: keyof Snapshot["lights"]; digit: string; label: string; color: string; title: string }[] = [
    { key: "nav", digit: "5", label: "NAV", color: "#ff5a4a", title: "Luzes de navegação (vermelha/verde/cauda)" },
    { key: "beacon", digit: "6", label: "BCN", color: "#ff3a2a", title: "Beacon anti-colisão vermelho" },
    { key: "strobe", digit: "7", label: "STRB", color: "#ffffff", title: "Strobes brancos" },
    { key: "landing", digit: "8", label: "POUSO", color: "#ffe9a8", title: "Luzes de pouso/táxi" },
    { key: "cockpit", digit: "L", label: "CABINE", color: "#ffd2a1", title: "Luz do cockpit (interna, ilumina painel/interior)" },
  ];
  return (
    <PanelShell
      title="LUZES EXTERNAS"
      icon={<Lightbulb size={13} />}
      accent="slate"
      width={262}
      storageKey="lights"
      defaultPos={{ x: 12, y: 56 }}
      collapsedHint={<span className="font-mono text-[9px] text-slate-400">{snap.lights.nav ? "NAV" : "off"}</span>}
    >
      <div className="flex items-center justify-between gap-1.5 px-2 py-2">
        {items.map((it) => (
          <div key={it.key} className="flex flex-col items-center gap-0.5">
            <button
              type="button"
              onClick={() => onToggleLight?.(it.key)}
              aria-pressed={snap.lights[it.key]}
              title={`${it.title} — clique ou tecla ${it.digit} para ${snap.lights[it.key] ? "apagar" : "acender"}`}
              className="flex h-6 w-[42px] cursor-pointer items-center justify-center rounded-sm border font-mono text-[8px] font-bold tracking-wide transition-all hover:brightness-125 active:scale-95"
              style={{
                borderColor: snap.lights[it.key] ? it.color : "#3a4250",
                color: snap.lights[it.key] ? "#0b0f14" : "#5a636e",
                background: snap.lights[it.key] ? it.color : "rgba(15,20,28,0.85)",
                boxShadow: snap.lights[it.key] ? `0 0 9px ${it.color}99` : "none",
              }}
            >
              {it.label}
            </button>
            <span className="font-mono text-[7px] text-slate-500">{it.digit}</span>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 border-t border-slate-800 px-2 py-1.5">
        <button
          onClick={onToggleSpoiler}
          title="Alternar Spoiler / Freio Aerodinâmico (tecla / ou 9)"
          className="flex h-5 flex-1 cursor-pointer items-center justify-center rounded-sm border font-mono text-[8px] font-bold tracking-wide transition-all"
          style={{
            borderColor: snap.spoiler > 0.05 ? "#ff9a3c" : "#3a4250",
            color: snap.spoiler > 0.05 ? "#0b0f14" : "#8d99a6",
            background: snap.spoiler > 0.05 ? "#ff9a3c" : "rgba(15,20,28,0.85)",
            boxShadow: snap.spoiler > 0.05 ? "0 0 9px rgba(255,154,60,0.65)" : "none",
          }}
        >
          SPOILER {Math.round(snap.spoiler * 100)}%
        </button>
        <span className="font-mono text-[7px] text-slate-500">/ ou 9</span>
      </div>
      <div className="flex items-center gap-2 border-t border-slate-800 px-2 py-1.5">
        <button
          onClick={onToggleRudder}
          title="Alternar Leme Acoplado vs. Independente (tecla TAB)"
          className="flex h-5 flex-1 cursor-pointer items-center justify-center rounded-sm border font-mono text-[8px] font-bold tracking-wide transition-all"
          style={{
            borderColor: snap.rudderCoupled ? "#38bdf8" : "#34d399",
            color: "#0b0f14",
            background: snap.rudderCoupled ? "#38bdf8" : "#34d399",
          }}
        >
          LEME: {snap.rudderCoupled ? "ACOPLADO" : "INDEP (< > / Q E)"}
        </button>
        <span className="font-mono text-[7px] text-slate-500">TAB</span>
      </div>
      <div className="flex items-center justify-between border-t border-slate-800 px-2 py-1.5 font-mono text-[8px] font-bold tracking-wide text-slate-400">
        <span>TRIM ARFAGEM</span>
        <span className={Math.abs(snap.trimPct) > 60 ? "text-amber-300" : "text-emerald-300"}>
          {snap.trimPct > 0 ? "+" : ""}{snap.trimPct}% {snap.trimPct > 2 ? "▲ cabrar" : snap.trimPct < -2 ? "▼ picar" : "· neutro"}
        </span>
        <span className="text-[7px] text-slate-500">Insert/Home</span>
      </div>
      <div className="px-2 pb-1.5 text-center text-[7px] tracking-[0.14em] text-slate-600">
        CLIQUE OU TECLAS 5 NAV · 6 BEACON · 7 STROBE · 8 POUSO · L CABINE
      </div>
    </PanelShell>
  );
}


/* ============================ carcaça do painel ============================ */
/**
 * Estrutura física comum aos três tipos de painel, como num caça de verdade:
 * glareshield preto fosco por cima (com a faixa de anunciadores embutida),
 * chapa cinza-azulada parafusada, placard da aeronave e sombra projetada
 * para o painel "sentar" na tela em vez de flutuar como overlay.
 */
function PanelFrame({ snap, spec, armed, children }: {
  snap: Snapshot; spec: AircraftSpec; armed: boolean; children: React.ReactNode;
}) {
  const caution = snap.stall || snap.engineFire || snap.fuelPct < 15 || snap.overspeed;
  // responsivo (Chris, 31/12/2026): o painel inteiro se reagrupa/encolhe
  // para caber na tela — celular retrato/paisagem inclusive — sem cortar
  // instrumento nem exigir rolagem horizontal. Em tela larga, escala 1.
  const frameRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ scale: number; h: number }>({ scale: 1, h: 0 });
  useLayoutEffect(() => {
    const measure = () => {
      const el = frameRef.current;
      if (!el) return;
      const natW = el.scrollWidth;
      const natH = el.scrollHeight;
      if (!natW || !natH) return;
      const scale = Math.min(
        1,
        (window.innerWidth - 8) / natW,
        (window.innerHeight * 0.58) / natH,
      );
      setFit((prev) =>
        Math.abs(prev.scale - scale) < 0.001 && Math.abs(prev.h - natH * scale) < 1
          ? prev
          : { scale, h: natH * scale },
      );
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
    };
  }, [armed, spec.panel]);
  return (
    <div style={{ height: fit.h || undefined }} className="flex items-end justify-center">
    <div ref={frameRef} className="relative shrink-0 rounded-t-[14px]"
      style={{
        background: M.panel,
        transform: `scale(${fit.scale})`,
        transformOrigin: "bottom center",
        boxShadow: `0 -14px 44px rgba(0,0,0,.6), inset 0 1px 0 rgba(255,255,255,.14), inset 0 0 0 1px ${M.panelEdge}`,
      }}>
      {/* glareshield + anunciadores */}
      <div className="relative flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 pb-1.5 pt-2 sm:px-4"
        style={{ background: M.glareshield, boxShadow: "inset 0 -1px 0 rgba(255,255,255,.06), 0 3px 8px rgba(0,0,0,.5)" }}>
        <div className="flex items-center gap-2">
          <span className={`${placardCls} text-[9px]`} style={{ color: M.placard }}>{spec.short}</span>
          <span className="hidden font-mono text-[8px] tracking-wider sm:inline" style={{ color: M.placardDim }}>
            {snap.callsign} · CAM {snap.camera.toUpperCase()}
          </span>
        </div>
        <div className="flex flex-wrap items-end gap-1.5">
          <Lamp on={caution} label="CAUTION" color={M.amber} icon={<TriangleAlert size={11} />} />
          <Lamp on={snap.stall} label="ESTOL" color="#ff3a2a" />
          <Lamp on={snap.fuelPct < 15} label="COMB" color={M.amber} />
          <Lamp on={snap.engineOn} label="MOTOR" color={M.green} />
          {armed && <Lamp on={snap.afterburner} label="PÓS-COMB" color="#ff8a3c" icon={<Flame size={11} />} />}
          <Lamp on={snap.spoiler > 0.05} label="SPOILER" color={M.amber} />
          <Lamp on={snap.brake} label="FREIO" color="#ff5a4a" />
        </div>
        <div className="hidden items-center gap-2 md:flex">
          <span className="font-mono text-[8px] tracking-wider" style={{ color: M.placardDim }}>
            QNH {snap.qnhSet}{snap.qnhSet !== snap.wx.qnh ? ` (real ${snap.wx.qnh})` : ""}
          </span>
          <span className={`${placardCls} text-[8px]`} style={{ color: snap.warDeclared ? "#ff8a7a" : "#7dd8a0" }}>
            {snap.warDeclared ? "⚔ GUERRA" : "🕊 PAZ"}
          </span>
        </div>
      </div>
      {/* chapa principal */}
      <div className="relative flex items-stretch justify-center gap-2.5 px-4 pb-2.5 pt-2.5">
        <Screw className="left-1.5 top-1.5" />
        <Screw className="right-1.5 top-1.5" />
        <Screw className="bottom-1.5 left-1.5" />
        <Screw className="bottom-1.5 right-1.5" />
        {children}
      </div>
    </div>
    </div>
  );
}

/** Coluna de motor/combustível + trem/flap, à direita (padrão F-15). */
function EngineColumn({ snap, spec, armed }: { snap: Snapshot; spec: AircraftSpec; armed: boolean }) {
  const digital = spec.panel !== "steam";
  const accent = spec.panel === "glass" ? "#7dd3fc" : "#5aff8a";
  return (
    <div className="flex flex-col items-center justify-between gap-1.5">
      <div className="flex items-start gap-2.5">
        <VGauge label={spec.panel === "glass" ? "N1" : "RPM"} value={snap.rpm}
          display={snap.engineOn ? `${Math.round(snap.rpm * 100)}%` : "OFF"}
          color={snap.engineOn ? accent : "#ff5a4a"} warn={!snap.engineOn} redTop />
        <VGauge label="POT" value={snap.throttle}
          display={`${Math.round(snap.throttle * 100)}%${snap.afterburner ? " PC" : ""}`}
          color={snap.afterburner ? "#ff8a3c" : accent} warn={snap.afterburner} redTop />
        <VGauge label="COMB" value={snap.fuelPct / 100}
          display={`${Math.round(snap.fuelPct)}%`}
          color={snap.fuelPct < 20 ? "#ff5a4a" : "#e0b23c"} warn={snap.fuelPct < 15} />
      </div>
      <div className="flex items-end gap-1.5">
        <GearLights snap={snap} />
        <Lamp on={snap.flaps > 0} label={`FLAP ${snap.flaps * 30}°`} color={M.yellow} />
      </div>
      <div className="text-center font-mono text-[8.5px] leading-[13px]" style={{ color: digital ? "#6f9a80" : M.placardDim }}>
        <div>M {snap.mach.toFixed(2)} · {snap.gForce.toFixed(1)}G · VS {snap.vsFpm >= 0 ? "+" : ""}{fmt(snap.vsFpm)}</div>
        <div>AGL {fmt(snap.aglFt)} ft{armed ? (snap.lock ? " · ◈ TRAVA IR" : " · ◇ SEEKER") : ""}</div>
      </div>
    </div>
  );
}

/* ============================ painel principal ============================ */
export default function Cockpit({
  snap, spec, panelHidden = false, hudOn = true, gEffects = true, showDashboard = true, showWeaponsList = true, onToggleLight, onToggleSpoiler, onToggleRudder, onToggleWar, onRespawn,
}: {
  snap: Snapshot;
  spec: AircraftSpec;
  panelHidden?: boolean;
  /** simbologia verde do HUD (tecla 0/botão HUD); avisos críticos,
   *  painel, armamento e status NÃO somem com o HUD desligado */
  hudOn?: boolean;
  /** blackout (+G) / red-out (−G) visuais; desligado nas Opções = tela limpa */
  gEffects?: boolean;
  /** dashboard compacto (IAS/ALT/QNH/V/S) com painel oculto */
  showDashboard?: boolean;
  /** faixa de armamentos embaixo */
  showWeaponsList?: boolean;
  onToggleLight?: (key: keyof Snapshot["lights"]) => void;
  onToggleSpoiler?: () => void;
  onToggleRudder?: () => void;
  onToggleWar?: () => void;
  onRespawn?: () => void;
}) {
  const armed = spec.loadout.cannon > 0;
  const weaponIcon = { cannon: <Crosshair size={13} />, bomb: <Bomb size={13} />, missileIR: <Flame size={13} />, missileRAD: <RadioTower size={13} /> };
  const hpPct = snap.hp / snap.hpMax;
  const statusDrawer = useDrawer("status", { x: 12, y: 12 }, "sbvs-hud-status-pos");
  const [statusOpen, setStatusOpen] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem("sbvs-hud-status-open") === "0") setStatusOpen(false);
    } catch { /* storage bloqueado */ }
  }, []);

  const green = spec.panel === "mfd";
  return (
    <>
      {hudOn && <GunsightHUD snap={snap} spec={spec} />}
      <LightsPanel snap={snap} onToggleLight={onToggleLight} onToggleSpoiler={onToggleSpoiler} onToggleRudder={onToggleRudder} />
      <Warnings snap={snap} />
      {snap.brakeProg > 0.02 && snap.onGround && (
        <div className="pointer-events-none absolute left-1/2 top-[26%] z-20 flex -translate-x-1/2 items-center gap-2 rounded bg-slate-950/70 px-3 py-1.5">
          <span className="text-[10px] font-bold tracking-widest text-amber-300">FREIO {Math.round(snap.brakeProg * 100)}%</span>
          <div className="h-2 w-20 overflow-hidden rounded bg-slate-800 sm:w-36">
            <div className="h-full bg-amber-400 transition-[width] duration-100" style={{ width: `${snap.brakeProg * 100}%` }} />
          </div>
        </div>
      )}
      {/* efeito de G: grey-out/blackout (+G) e red-out (-G), bordas primeiro */}
      {gEffects && (() => {
        const g = snap.gForce;
        const pos = Math.min(1, Math.max(0, (g - 4) / 4.5));
        const neg = Math.min(1, Math.max(0, (-g - 1.2) / 2.3));
        if (pos <= 0 && neg <= 0) return null;
        const clear = 62 - pos * 48;
        return (
          <div className="pointer-events-none absolute inset-0 z-10 transition-opacity duration-200" style={{
            background: pos > 0
              ? `radial-gradient(ellipse at center, rgba(10,10,12,${pos * pos * 0.55}) 0%, rgba(8,8,10,${pos * 0.45}) ${clear}%, rgba(0,0,0,${0.35 + pos * 0.65}) 100%)`
              : `radial-gradient(ellipse at center, rgba(160,10,5,${neg * 0.25}) 0%, rgba(150,8,4,${neg * 0.5}) 65%, rgba(120,0,0,${0.3 + neg * 0.6}) 100%)`,
            backdropFilter: pos > 0 ? `saturate(${1 - pos * 0.85})` : undefined,
          }} />
        );
      })()}
      {snap.hitFlash > 0 && (
        <div className="pointer-events-none absolute inset-0 z-20" style={{ boxShadow: `inset 0 0 180px rgba(255,30,20,${snap.hitFlash * 0.8})` }} />
      )}
      {panelHidden && showDashboard && <CompactStrip snap={snap} spec={spec} />}

      {/* joystick virtual do mouse (tecla O) */}
      {snap.mouse.on && !snap.crashed && (
        <div className="pointer-events-none absolute inset-0 z-10">
          <div className="absolute left-1/2 top-1/2 h-[18vh] w-[18vh] -translate-x-1/2 -translate-y-1/2 rounded-full border border-sky-300/40" style={{ boxShadow: "inset 0 0 30px rgba(125,211,252,0.08)" }}>
            <div className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-sky-300/20" />
            <div className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-sky-300/20" />
          </div>
          <div className="absolute left-1/2 top-1/2 h-3 w-3 rounded-full border-2 border-sky-300 bg-sky-300/30"
            style={{ transform: `translate(calc(-50% + ${snap.mouse.x * 20}vh), calc(-50% + ${snap.mouse.y * 20}vh))` }} />
          <div className="absolute left-1/2 top-[66%] max-w-[96vw] -translate-x-1/2 rounded bg-slate-950/70 px-2 py-0.5 text-center font-mono text-[9px] tracking-wider text-sky-300">
            MOUSE · {snap.mouse.y < -0.05 ? "↑" : snap.mouse.y > 0.05 ? "↓" : "·"}{Math.abs(Math.round(snap.mouse.y * 100))}% PROF · {Math.round(snap.mouse.x * 100)}% AIL · RODA=POTÊNCIA
          </div>
        </div>
      )}

      {/* faixa de armamento (somente militares) */}
      {armed && showWeaponsList && (
        <div className={`pointer-events-none absolute ${panelHidden ? "bottom-3" : "bottom-[min(252px,60dvh)]"} left-1/2 z-20 flex max-w-[98vw] -translate-x-1/2 flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-md px-2 py-1.5 font-mono text-[10px] text-emerald-300 sm:px-3`}
          style={{ background: "linear-gradient(180deg,rgba(10,20,14,.92),rgba(4,12,8,.92))", boxShadow: "inset 0 1px 0 rgba(255,255,255,.08), 0 4px 14px rgba(0,0,0,.5), 0 0 0 1px #1a2a20" }}>
          {(["cannon", "bomb", "missileIR", "missileRAD"] as const).map((w, i) => (
            <div key={w} className={`flex items-center gap-1 rounded px-2 py-0.5 ${snap.weapon === w ? "bg-emerald-400/20 text-emerald-200 ring-1 ring-emerald-400" : "opacity-60"}`}>
              <span className="text-emerald-500">{i + 1}</span>
              {weaponIcon[w]}
              <span className="font-bold">{WEAPON_LABEL[w].split(" ")[0]}</span>
              <span className={snap.ammo[w] === 0 ? "text-red-400" : ""}>{snap.ammo[w]}</span>
            </div>
          ))}
          <span className="ml-1 whitespace-nowrap border-l border-emerald-800 pl-2 text-orange-300" title="Z flares · X chaff">
            <span className="text-emerald-500">Z</span> FLR <b className={snap.cm.flare === 0 ? "text-red-400" : ""}>{snap.cm.flare}</b>
            <span className="ml-1.5 text-emerald-500">X</span> CHF <b className={snap.cm.chaff === 0 ? "text-red-400" : ""}>{snap.cm.chaff}</b>
          </span>
          <span className="ml-1 whitespace-nowrap border-l border-emerald-800 pl-2 text-amber-300">PTS {fmt(snap.score)} · ABATES {snap.kills}</span>
        </div>
      )}

      {/* ====== PAINEL DE INSTRUMENTOS (P oculta) ====== */}
      {!panelHidden && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center px-2">
          <PanelFrame snap={snap} spec={spec} armed={armed}>
            {spec.panel === "steam" ? (
              <>
                {/* six-pack analógico montado na mesma carcaça */}
                <Bezel label="Velocímetro" sub="kt">
                  <RoundDial label="IAS" value={snap.ias} unit="kt" max={160} size={112} marks={{ vs: snap.vsKt, vr: snap.vrKt, vne: snap.vneKt }} />
                </Bezel>
                <Bezel label="Horizonte" sub="ADI">
                  <Attitude pitch={snap.pitchDeg} roll={snap.rollDeg} size={128} />
                </Bezel>
                <Bezel label="Altímetro" sub={`${fmt(snap.altFt)} ft`}>
                  <RoundDial label="ALT" value={snap.altFt % 10000} unit="ft" max={10000} size={112} />
                </Bezel>
                <SectionDivider />
                <Bezel label="Proa" sub="HSI">
                  <Compass heading={snap.headingDeg} size={112} />
                </Bezel>
                <Bezel label="Variômetro" sub="fpm">
                  <RoundDial label="V/S" value={Math.abs(snap.vsFpm) / 100} unit={snap.vsFpm >= 0 ? "↑" : "↓"} max={20} size={112} />
                </Bezel>
                <SectionDivider />
                <EngineColumn snap={snap} spec={spec} armed={armed} />
              </>
            ) : (
              <>
                {/* MFD esquerdo: fita de velocidade */}
                <Bezel label="Velocidade" sub="IAS" osb>
                  <Tape value={snap.ias} label="IAS" unit="KT" step={20} height={148} green={green} marks={{ vs: snap.vsKt, vr: snap.vrKt, vne: snap.vneKt }} />
                </Bezel>
                {/* centro: ADI sobre HSI, como no F-15 */}
                <div className="flex flex-col items-center gap-1">
                  <Bezel label="Horizonte" sub="ADI">
                    <Attitude pitch={snap.pitchDeg} roll={snap.rollDeg} size={104} digital />
                  </Bezel>
                  <div className="flex items-center gap-2 font-mono text-[9px]" style={{ color: green ? "#5aff8a" : "#7dd3fc" }}>
                    <span className="font-bold">{String(((Math.round(snap.headingDeg) % 360) + 360) % 360).padStart(3, "0")}°</span>
                    <span style={{ color: M.placardDim }}>PROA</span>
                  </div>
                </div>
                <Bezel label="Proa" sub="HSI">
                  <Compass heading={snap.headingDeg} size={128} digital={green} />
                </Bezel>
                {/* MFD de altitude */}
                <Bezel label="Altitude" sub="ALT" osb>
                  <Tape value={snap.altFt} label="ALT" unit="FT" step={200} height={148} green={green} />
                </Bezel>
                <SectionDivider />
                {/* MFD direito: radar */}
                <Bezel label="Radar" sub="RDR" osb>
                  <RadarScope snap={snap} size={148} />
                </Bezel>
                <SectionDivider />
                <EngineColumn snap={snap} spec={spec} armed={armed} />
              </>
            )}
          </PanelFrame>
        </div>
      )}

      {/* status/pontuação: gavetinha lateral (arrastar p/ borda encaixa) */}
      <DrawerPanel
        title="PONTUAÇÃO"
        width={258}
        drawer={statusDrawer}
        zIndex={10}
        className="relative rounded-md border border-slate-700/60 bg-slate-950/70 backdrop-blur-sm"
        onOpenDrawer={() => setStatusOpen(true)}
      >
        {(api) => (
        <div className="pointer-events-none py-2 pl-5 pr-3">
        <div title="Arrastar quadro · solte perto da borda p/ virar gavetinha" {...api.dragProps}
          className="pointer-events-auto absolute left-0 top-0 flex h-full w-4 cursor-grab touch-none items-start justify-center rounded-l-md pt-1 text-slate-500 hover:bg-slate-800/70 hover:text-slate-300 active:cursor-grabbing">
          <GripVertical size={12} />
        </div>
        <div className="flex items-center gap-2 font-display text-sm font-bold tracking-wider text-slate-100">
          <Radar size={14} className="text-emerald-400" /> {spec.short}
          {statusOpen
            ? <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[9px] text-slate-400">{snap.camera.toUpperCase()}</span>
            : <span className="font-mono text-[10px] font-normal text-slate-300">{snap.callsign} · <span className="text-amber-300">🏆 {fmt(snap.score)} pts</span> · <span style={{ color: hpPct > 0.6 ? "#5aff8a" : hpPct > 0.3 ? "#ffb23c" : "#ff4a3a" }}>INTEG {Math.round(hpPct * 100)}%</span></span>}
          <button title={snap.warDeclared ? "GUERRA DECLARADA — SAMs podem rastrear/disparar. Clique ou tecla * para cessar-fogo" : "PAZ — SAMs não rastreiam nem disparam. Clique ou tecla * para declarar guerra"}
            onClick={() => onToggleWar?.()}
            aria-pressed={snap.warDeclared}
            className={`pointer-events-auto rounded px-1.5 py-0.5 font-mono text-[9px] font-black tracking-wider transition hover:brightness-125 active:scale-95 ${snap.warDeclared ? "animate-pulse bg-red-600/85 text-white" : "bg-emerald-800/70 text-emerald-200"}`}>
            {snap.warDeclared ? "⚔ GUERRA" : "🕊 PAZ"} <span className="opacity-70">W</span>
          </button>
          <RollToggle api={api} rolled={!statusOpen}
            onToggleRolled={() => { const o = !statusOpen; setStatusOpen(o); try { localStorage.setItem("sbvs-hud-status-open", o ? "1" : "0"); } catch { /* storage bloqueado */ } }}
            className="pointer-events-auto ml-auto rounded p-0.5 text-slate-400 transition hover:bg-slate-800/70 hover:text-slate-200" />
        </div>
        <RollUp rolled={!statusOpen}>
        <div className="mt-1 font-mono text-[10px] leading-4 text-slate-400">
          <div>{fmt(snap.speedKt)} kt GS · {fmt(snap.altFt)} ft MSL</div>
          <div className={snap.onGround ? "text-amber-300" : "text-emerald-400"}>{snap.onGround ? "NO SOLO" : "EM VOO"} · RWY {snap.runway} · AGL {fmt(snap.aglFt)} ft</div>
          <div className="text-[9px] text-slate-500">PESO {fmt(snap.massKg)} kg (comb {fmt(snap.fuelKg)} · arm {fmt(snap.weaponsKg)})</div>
        </div>
        <div className="mt-1.5 flex items-center gap-1.5">
          <span className="text-[9px] font-bold tracking-wider text-slate-400">INTEG</span>
          <div className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-800">
            <div className="h-full transition-all duration-200" style={{ width: `${hpPct * 100}%`, background: hpPct > 0.6 ? "#5aff8a" : hpPct > 0.3 ? "#ffb23c" : "#ff4a3a" }} />
          </div>
          <span className="font-mono text-[9px] text-slate-400">{Math.round(hpPct * 100)}%</span>
        </div>
        {(armed || snap.score !== 0) && (
          <div className="mt-1 font-mono text-[10px] text-amber-300">🏆 {fmt(snap.score)} pts · {snap.kills} abates</div>
        )}
        </RollUp>
        </div>
        )}
      </DrawerPanel>

      {/* crash: tarja vermelha logo acima do dashboard (centro livre) */}
      {snap.crashed && (
        <div className={`pointer-events-none absolute ${panelHidden ? "bottom-16" : armed ? "bottom-[min(296px,70dvh)]" : "bottom-[min(256px,64dvh)]"} left-1/2 z-30 flex max-w-[96vw] -translate-x-1/2 flex-wrap items-center justify-center gap-x-3 gap-y-1.5 rounded-md border border-red-500/80 bg-red-950/75 px-3 py-2 text-center shadow-2xl backdrop-blur-sm sm:px-4`}>
          <TriangleAlert size={20} className="shrink-0 text-red-400" />
          <div className="min-w-0">
            <div className="font-display text-base font-black tracking-widest text-red-400">AERONAVE PERDIDA</div>
            <div className="font-mono text-[11px] text-red-200/90">{snap.autoRespawn
              ? <>Renascimento automático… ou pressione <kbd className="rounded bg-red-900 px-1.5 text-red-100">ENTER</kbd></>
              : <>Câmera livre nos destroços: arrastar orbita · roda zoom · botão direito pan — <kbd className="rounded bg-red-900 px-1.5 text-red-100">ENTER</kbd> renasce quando quiser</>}</div>
          </div>
          {onRespawn && (
            <button onClick={onRespawn} className="pointer-events-auto shrink-0 rounded bg-red-600/90 px-3 py-1.5 text-[11px] font-bold tracking-wider text-white hover:bg-red-500">
              RENASCER AGORA
            </button>
          )}
        </div>
      )}
    </>
  );
}
