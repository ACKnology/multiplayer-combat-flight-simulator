"use client";
import { useEffect, useRef, useState } from "react";
import type { Snapshot } from "@/sim/engine";
import type { AircraftSpec } from "@/sim/aircraft";
import { WEAPON_LABEL } from "@/sim/aircraft";
import { Crosshair, Flame, Radar, TriangleAlert, Bomb, Rocket, RadioTower, Lightbulb, GripVertical, ChevronUp, ChevronDown } from "lucide-react";
import PanelShell from "./PanelShell";

const fmt = (n: number, d = 0) => n.toLocaleString("pt-BR", { maximumFractionDigits: d, minimumFractionDigits: d });

// ---------- instrumentos SVG ----------
function Attitude({ pitch, roll, size = 150, digital = false }: { pitch: number; roll: number; size?: number; digital?: boolean }) {
  const r = size / 2;
  const py = Math.max(-40, Math.min(40, pitch)) * (r / 45);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="drop-shadow-lg">
      <defs>
        <clipPath id={`att-${size}-${digital}`}>
          <circle cx={r} cy={r} r={r - 6} />
        </clipPath>
      </defs>
      <circle cx={r} cy={r} r={r - 2} fill="#0c1118" stroke={digital ? "#2f4f3f" : "#3a4250"} strokeWidth="3" />
      <g clipPath={`url(#att-${size}-${digital})`}>
        <g transform={`rotate(${-roll} ${r} ${r}) translate(0 ${py})`}>
          <rect x={-size} y={-size * 2} width={size * 3} height={size * 2 + r} fill={digital ? "#1c5c8f" : "#2d6da8"} />
          <rect x={-size} y={r} width={size * 3} height={size * 2} fill={digital ? "#6b4a1e" : "#7a5222"} />
          <line x1={-size} y1={r} x2={size * 2} y2={r} stroke="#e8eef2" strokeWidth="2" />
          {[-20, -10, 10, 20].map((d) => (
            <g key={d}>
              <line x1={r - 22} y1={r - d * (r / 45)} x2={r + 22} y2={r - d * (r / 45)} stroke="#dfe6ea" strokeWidth="1.4" />
              <text x={r + 28} y={r - d * (r / 45) + 4} fill="#dfe6ea" fontSize="9">{Math.abs(d)}</text>
            </g>
          ))}
        </g>
      </g>
      {/* símbolo da aeronave */}
      <path d={`M ${r - 34} ${r} l 22 0 l 6 7 l 6 -7 l 22 0`} stroke="#ffd23c" strokeWidth="3" fill="none" />
      <circle cx={r} cy={r} r="2.4" fill="#ffd23c" />
      {/* arco de roll */}
      {[-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60].map((a) => (
        <line key={a}
          x1={r + Math.sin((a * Math.PI) / 180) * (r - 8)} y1={r - Math.cos((a * Math.PI) / 180) * (r - 8)}
          x2={r + Math.sin((a * Math.PI) / 180) * (r - (a % 30 === 0 ? 18 : 13))} y2={r - Math.cos((a * Math.PI) / 180) * (r - (a % 30 === 0 ? 18 : 13))}
          stroke="#cfd6dc" strokeWidth={a === 0 ? 2.4 : 1.2} />
      ))}
      <polygon points={`${r},${10} ${r - 5},${20} ${r + 5},${20}`} fill="#ffd23c"
        transform={`rotate(${-roll} ${r} ${r})`} />
    </svg>
  );
}

function RoundDial({ label, value, unit, max, size = 108, digits = 0, danger = 0, marks }:
  { label: string; value: number; unit: string; max: number; size?: number; digits?: number; danger?: number;
    marks?: { vs: number; vr: number; vne: number } }) {
  const r = size / 2;
  const ang = (Math.min(Math.max(value, 0), max) / max) * 300 - 150;
  const angOf = (v: number) => (Math.min(Math.max(v, 0), max) / max) * 300 - 150;
  const arc = (v0: number, v1: number, color: string) => {
    const a0 = (angOf(v0) * Math.PI) / 180, a1 = (angOf(v1) * Math.PI) / 180;
    const rr = r - 10;
    const large = Math.abs(angOf(v1) - angOf(v0)) > 180 ? 1 : 0;
    return <path d={`M ${r + Math.sin(a0) * rr} ${r - Math.cos(a0) * rr} A ${rr} ${rr} 0 ${large} 1 ${r + Math.sin(a1) * rr} ${r - Math.cos(a1) * rr}`}
      fill="none" stroke={color} strokeWidth="4" opacity="0.85" />;
  };
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={r} cy={r} r={r - 2} fill="#0d1015" stroke="#3a4250" strokeWidth="3" />
      {marks && arc(0, marks.vs, "#ff3a2a")}
      {marks && marks.vne < max && arc(marks.vne, max, "#ff3a2a")}
      {marks && (
        <g transform={`rotate(${angOf(marks.vr)} ${r} ${r})`}>
          <polygon points={`${r},${r - r + 4} ${r - 5},${r - r + 15} ${r + 5},${r - r + 15}`} fill="#ff3a2a" />
        </g>
      )}
      {Array.from({ length: 11 }).map((_, i) => {
        const a = ((i / 10) * 300 - 150) * (Math.PI / 180);
        const isDanger = danger > 0 && i / 10 >= danger;
        return (
          <g key={i}>
            <line x1={r + Math.sin(a) * (r - 7)} y1={r - Math.cos(a) * (r - 7)}
              x2={r + Math.sin(a) * (r - 14)} y2={r - Math.cos(a) * (r - 14)}
              stroke={isDanger ? "#ff5a4a" : "#cfd6dc"} strokeWidth="2" />
            <text x={r + Math.sin(a) * (r - 23)} y={r - Math.cos(a) * (r - 23) + 3}
              fill="#9aa4ae" fontSize="8" textAnchor="middle">{fmt((i / 10) * max)}</text>
          </g>
        );
      })}
      <g transform={`rotate(${ang} ${r} ${r})`}>
        <line x1={r} y1={r + 10} x2={r} y2={r - r + 16} stroke="#f2f5f7" strokeWidth="2.6" />
      </g>
      <circle cx={r} cy={r} r="4" fill="#5a636e" />
      <text x={r} y={r + 26} fill="#8d97a1" fontSize="9" textAnchor="middle" fontWeight="bold">{label}</text>
      <text x={r} y={r + 38} fill="#e8eef2" fontSize="10" textAnchor="middle" fontFamily="monospace">{fmt(value, digits)}{unit}</text>
    </svg>
  );
}

function Compass({ heading, size = 130, digital = false }: { heading: number; size?: number; digital?: boolean }) {
  const r = size / 2;
  const cards: [number, string][] = [[0, "N"], [90, "L"], [180, "S"], [270, "O"]];
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={r} cy={r} r={r - 2} fill={digital ? "#08120c" : "#0d1015"} stroke={digital ? "#2f4f3f" : "#3a4250"} strokeWidth="3" />
      <g transform={`rotate(${-heading} ${r} ${r})`}>
        {Array.from({ length: 36 }).map((_, i) => {
          const a = (i * 10 * Math.PI) / 180;
          return <line key={i} x1={r + Math.sin(a) * (r - 6)} y1={r - Math.cos(a) * (r - 6)}
            x2={r + Math.sin(a) * (r - (i % 3 === 0 ? 15 : 10))} y2={r - Math.cos(a) * (r - (i % 3 === 0 ? 15 : 10))}
            stroke="#aab4be" strokeWidth={i % 9 === 0 ? 2 : 1} />;
        })}
        {cards.map(([deg, txt]) => (
          <text key={deg} x={r + Math.sin((deg * Math.PI) / 180) * (r - 26)} y={r - Math.cos((deg * Math.PI) / 180) * (r - 26) + 5}
            fill={txt === "N" ? "#ff6a5a" : "#e8eef2"} fontSize="13" fontWeight="bold" textAnchor="middle"
            transform={`rotate(${deg} ${r + Math.sin((deg * Math.PI) / 180) * (r - 26)} ${r - Math.cos((deg * Math.PI) / 180) * (r - 26)})`}>{txt}</text>
        ))}
      </g>
      <polygon points={`${r},8 ${r - 5},18 ${r + 5},18`} fill="#ffd23c" />
      <rect x={r - 22} y={r - 10} width="44" height="20" rx="3" fill="#05080c" stroke="#3a4250" />
      <text x={r} y={r + 4} fill={digital ? "#5aff8a" : "#e8eef2"} fontSize="12" fontFamily="monospace" textAnchor="middle" fontWeight="bold">
        {String(Math.round(heading) % 360).padStart(3, "0")}°
      </text>
    </svg>
  );
}

function Tape({ value, label, unit, step, digits = 0, height = 170, green = false, marks }:
  { value: number; label: string; unit: string; step: number; digits?: number; height?: number; green?: boolean;
    marks?: { vs: number; vr: number; vne: number } }) {
  const h = height, w = 74, mid = h / 2;
  const col = green ? "#5aff8a" : "#e8f2ea";
  const ticks: { v: number; y: number }[] = [];
  const base = Math.round(value / step) * step;
  for (let i = -5; i <= 5; i++) {
    const v = base + i * step;
    ticks.push({ v, y: mid - ((v - value) / step) * (h / 9) });
  }
  return (
    <svg width={w} height={h + 20} viewBox={`0 0 ${w} ${h + 20}`}>
      <text x={w / 2} y={11} fill="#8d97a1" fontSize="9" textAnchor="middle" fontWeight="bold">{label}</text>
      <rect x="2" y="16" width={w - 4} height={h} fill="rgba(6,12,9,0.82)" stroke="#2f4f3f" rx="4" />
      <clipPath id={`tape-${label}`}><rect x="2" y="16" width={w - 4} height={h} /></clipPath>
      <g clipPath={`url(#tape-${label})`} transform="translate(0 16)">
        {marks && (() => {
          const yOf = (v: number) => mid - ((v - value) / step) * (h / 9);
          const band = (vTop: number, vBot: number) => {
            const y1 = Math.max(-4, yOf(vTop)), y2 = Math.min(h + 4, yOf(vBot));
            return y2 > y1 ? <rect x="2" y={y1} width="7" height={y2 - y1} fill="#ff3a2a" opacity="0.85" /> : null;
          };
          const vrY = yOf(marks.vr);
          return (<>
            {band(marks.vs, -9999)}
            {band(99999, marks.vne)}
            {vrY > -6 && vrY < h + 6 && <polygon points={`9,${vrY} 17,${vrY - 5} 17,${vrY + 5}`} fill="#ff3a2a" />}
          </>);
        })()}
        {ticks.map(({ v, y }, i) => (
          <g key={i}>
            <line x1={w - 12} y1={y} x2={w - 4} y2={y} stroke="#5a7a66" strokeWidth="1.4" />
            <text x={w - 16} y={y + 3} fill="#7fa08c" fontSize="9" textAnchor="end" fontFamily="monospace">{fmt(v, digits)}</text>
          </g>
        ))}
      </g>
      <rect x="2" y={mid + 16 - 11} width={w - 4} height="22" fill="#05080c" stroke={col} strokeWidth="1.4" rx="3" />
      <text x={w - 8} y={mid + 20} fill={col} fontSize="13" fontFamily="monospace" fontWeight="bold" textAnchor="end">{fmt(value, digits)}</text>
      <text x={w / 2} y={h + 30} fill="#8d97a1" fontSize="8" textAnchor="middle">{unit}</text>
    </svg>
  );
}

function RadarScope({ snap }: { snap: Snapshot }) {
  const s = 132, r = s / 2;
  return (
    <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`}>
      <rect x="1" y="1" width={s - 2} height={s - 2} rx="8" fill="#04120a" stroke="#2f4f3f" strokeWidth="2" />
      {[0.33, 0.66, 1].map((f) => (
        <circle key={f} cx={r} cy={r} r={(r - 8) * f} fill="none" stroke="#1c3a2a" strokeWidth="1" />
      ))}
      <line x1={r} y1="6" x2={r} y2={s - 6} stroke="#1c3a2a" />
      <line x1="6" y1={r} x2={s - 6} y2={r} stroke="#1c3a2a" />
      {/* varredura */}
      <g transform={`rotate(${(snap.time / 22) % 360} ${r} ${r})`}>
        <path d={`M ${r} ${r} L ${r} 8 A ${r - 8} ${r - 8} 0 0 1 ${r + 26} 12 Z`} fill="rgba(90,255,138,0.14)" />
        <line x1={r} y1={r} x2={r} y2="8" stroke="#5aff8a" strokeWidth="1.4" opacity="0.7" />
      </g>
      {snap.radar.map((b, i) => {
        const x = r + b.x * (r - 10), y = r - b.y * (r - 10);
        const color = b.kind === "hostile" ? "#ff5a4a" : b.kind === "player" ? "#4ab8ff" : "#5aff8a";
        return b.kind === "hostile"
          ? <polygon key={i} points={`${x},${y - 4} ${x + 4},${y} ${x},${y + 4} ${x - 4},${y}`} fill={color} />
          : <rect key={i} x={x - 3} y={y - 3} width="6" height="6" fill={color} />;
      })}
      <polygon points={`${r},${r - 6} ${r + 4},${r + 4} ${r - 4},${r + 4}`} fill="#ffd23c" />
      <text x={r} y={s - 5} fill="#4d7a5f" fontSize="7" textAnchor="middle">RDR 8KM · ▲VOCÊ ◆HOSTIL ■TRÁFEGO</text>
    </svg>
  );
}

function Bar({ label, value, color, warn = false }: { label: string; value: number; color: string; warn?: boolean }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className={`w-9 text-[9px] font-bold tracking-wider ${warn ? "text-red-400" : "text-slate-400"}`}>{label}</span>
      <div className="h-2.5 w-20 overflow-hidden rounded-sm bg-slate-800/80 ring-1 ring-slate-600/40">
        <div className="h-full transition-all duration-150" style={{ width: `${Math.min(100, value * 100)}%`, background: color }} />
      </div>
    </div>
  );
}

function Lamp({ on, label, color = "#5aff8a", icon }: { on: boolean; label: string; color?: string; icon?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-0.5">
      <div className="flex h-6 w-12 items-center justify-center rounded-sm border text-[8px] font-bold tracking-wide transition-colors"
        style={{
          borderColor: on ? color : "#3a4250",
          color: on ? "#08110b" : "#5a636e",
          background: on ? color : "rgba(15,20,28,0.8)",
          boxShadow: on ? `0 0 10px ${color}66` : "none",
        }}>
        {icon ?? label}
      </div>
      <span className="text-[7px] font-bold tracking-wider text-slate-500">{label}</span>
    </div>
  );
}

// ---------- HUD central (caças) ----------
export function GunsightHUD({ snap, spec }: { snap: Snapshot; spec: AircraftSpec }) {
  if (!spec.gunsight || snap.camera === "tower" || snap.crashed) return null;
  const green = "#7dffa8";
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <svg width="440" height="360" viewBox="0 0 440 360" style={{ filter: "drop-shadow(0 0 3px rgba(90,255,138,0.5))" }}>
        {/* retículo */}
        <circle cx="220" cy="180" r="34" fill="none" stroke={green} strokeWidth="1.4" opacity="0.9" />
        <circle cx="220" cy="180" r="2" fill={green} />
        <line x1="220" y1="138" x2="220" y2="152" stroke={green} strokeWidth="1.4" />
        <line x1="220" y1="208" x2="220" y2="222" stroke={green} strokeWidth="1.4" />
        <line x1="178" y1="180" x2="192" y2="180" stroke={green} strokeWidth="1.4" />
        <line x1="248" y1="180" x2="262" y2="180" stroke={green} strokeWidth="1.4" />
        {/* escada de pitch */}
        <g transform={`rotate(${-snap.rollDeg} 220 180) translate(0 ${snap.pitchDeg * 3.2})`} opacity="0.75">
          {[-20, -10, 10, 20].map((d) => (
            <g key={d}>
              <line x1="150" y1={180 - d * 3.2} x2="195" y2={180 - d * 3.2} stroke={green} strokeWidth="1" strokeDasharray={d < 0 ? "5 4" : ""} />
              <line x1="245" y1={180 - d * 3.2} x2="290" y2={180 - d * 3.2} stroke={green} strokeWidth="1" strokeDasharray={d < 0 ? "5 4" : ""} />
              <text x="140" y={183 - d * 3.2} fill={green} fontSize="9" textAnchor="end" fontFamily="monospace">{d}</text>
            </g>
          ))}
          <line x1="120" y1="180" x2="195" y2="180" stroke={green} strokeWidth="1.2" />
          <line x1="245" y1="180" x2="320" y2="180" stroke={green} strokeWidth="1.2" />
        </g>
        {/* dados laterais */}
        <text x="66" y="160" fill={green} fontSize="12" fontFamily="monospace" fontWeight="bold">{fmt(snap.ias)}</text>
        <text x="66" y="174" fill={green} fontSize="8" fontFamily="monospace">IAS KT</text>
        <text x="374" y="160" fill={green} fontSize="12" fontFamily="monospace" fontWeight="bold" textAnchor="end">{fmt(snap.altFt)}</text>
        <text x="374" y="174" fill={green} fontSize="8" fontFamily="monospace" textAnchor="end">ALT FT</text>
        <text x="374" y="196" fill={green} fontSize="10" fontFamily="monospace" textAnchor="end">M {snap.mach.toFixed(2)}</text>
        <text x="66" y="196" fill={green} fontSize="10" fontFamily="monospace">{snap.gForce.toFixed(1)}G</text>
        <text x="66" y="210" fill="#ff6a5a" fontSize="8" fontFamily="monospace">Vs {fmt(snap.vsKt)} Vr {fmt(snap.vrKt)}</text>
        <text x="374" y="210" fill={green} fontSize="8" fontFamily="monospace" textAnchor="end">QNH {snap.qnhSet}</text>
        <text x="220" y="26" fill={green} fontSize="11" fontFamily="monospace" textAnchor="middle">
          {String(Math.round(snap.headingDeg) % 360).padStart(3, "0")}
        </text>
        <line x1="220" y1="32" x2="220" y2="40" stroke={green} />
        {/* trava IR */}
        {snap.lock && (
          <g>
            <rect x="180" y="252" width="80" height="34" fill="none" stroke={snap.weapon === "missileIR" ? "#ff5a4a" : green} strokeWidth="1.6">
              <animate attributeName="opacity" values="1;0.4;1" dur="0.8s" repeatCount="indefinite" />
            </rect>
            <text x="220" y="266" fill="#ff8a7a" fontSize="9" fontFamily="monospace" textAnchor="middle" fontWeight="bold">TRAVA IR</text>
            <text x="220" y="279" fill={green} fontSize="8" fontFamily="monospace" textAnchor="middle">
              {snap.lock.name} · {(snap.lock.dist / 1000).toFixed(1)}km
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

// ---------- três verdes (trem por perna) ----------
function GearLights({ snap }: { snap: Snapshot }) {
  if (!snap.gearLegsOn) return <Lamp on={snap.gear} label="TREM" />;
  const dot = (ind: string, label: string, title: string) => {
    const color = ind === "green" ? "#3dff6e" : ind === "red" ? "#ff3a2a" : ind === "transit" ? "#ffb02a" : "#2a343c";
    return (
      <span key={label} title={title} className="flex flex-col items-center gap-0.5">
        <span className={`block h-2.5 w-2.5 rounded-full ${ind === "red" ? "animate-pulse" : ""}`}
          style={{ background: color, boxShadow: ind === "off" ? "none" : `0 0 6px ${color}` }} />
        <span className="font-mono text-[7px] font-bold text-slate-400">{label}</span>
      </span>
    );
  };
  const title = (name: string, l: Snapshot["gearLegs"]["nose"]) =>
    `${name}: ${l.collapsed ? "COLAPSADO" : l.locked ? "baixado e travado" : `posição ${Math.round(l.pos * 100)}% sem trava`} · saúde ${Math.round(l.health * 100)}%`;
  return (
    <span className="flex items-start gap-1.5 rounded border border-slate-700/70 bg-black/40 px-1.5 py-1" title="Trem de pouso: esquerdo · bequilha · direito (verde = baixado e travado)">
      {dot(snap.gearLegs.left.ind, "ESQ", title("Principal esquerdo", snap.gearLegs.left))}
      {dot(snap.gearLegs.nose.ind, "BEQ", title("Bequilha", snap.gearLegs.nose))}
      {dot(snap.gearLegs.right.ind, "DIR", title("Principal direito", snap.gearLegs.right))}
    </span>
  );
}

// ---------- avisos ----------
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
  if (snap.radioOut) w.push({ txt: "RÁDIO FORA (RAIO)", color: "#facc15" });
  else if (snap.inCloud > 0.45) w.push({ txt: "VOO POR INSTRUMENTOS (IMC — EM NUVEM)", color: "#7dd3fc" });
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
    <div className="pointer-events-none absolute left-1/2 top-[16%] z-20 flex -translate-x-1/2 flex-col items-center gap-1">
      {w.map((x) => (
        <div key={x.txt} className="animate-pulse rounded border-2 px-4 py-1 font-mono text-sm font-black tracking-widest"
          style={{ borderColor: x.color, color: x.color, background: "rgba(10,8,8,0.72)" }}>
          ⚠ {x.txt}
        </div>
      ))}
    </div>
  );
}

// ---------- painel principal ----------
// ---------- faixa compacta (painel oculto) ----------
function CompactStrip({ snap, spec }: { snap: Snapshot; spec: AircraftSpec }) {
  const item = (label: string, value: string, warn = false) => (
    <div className="flex flex-col items-center px-3">
      <span className="text-[8px] font-bold tracking-widest text-slate-500">{label}</span>
      <span className={`font-mono text-sm font-bold ${warn ? "text-red-400" : "text-emerald-300"}`}>{value}</span>
    </div>
  );
  return (
    <div className="pointer-events-none absolute bottom-14 left-1/2 z-10 flex -translate-x-1/2 items-center divide-x divide-emerald-900/60 rounded-md border border-emerald-900/70 bg-[#04120a]/70 py-1 backdrop-blur-sm">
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

export default function Cockpit({
  snap, spec, panelHidden = false, onToggleLight, onToggleSpoiler, onToggleRudder, onToggleWar, onRespawn,
}: {
  snap: Snapshot;
  spec: AircraftSpec;
  panelHidden?: boolean;
  onToggleLight?: (key: keyof Snapshot["lights"]) => void;
  onToggleSpoiler?: () => void;
  onToggleRudder?: () => void;
  onToggleWar?: () => void;
  onRespawn?: () => void;
}) {
  const armed = spec.loadout.cannon > 0;
  const weaponIcon = { cannon: <Crosshair size={13} />, bomb: <Bomb size={13} />, missileIR: <Flame size={13} />, missileRAD: <RadioTower size={13} /> };
  const hpPct = snap.hp / snap.hpMax;
  // splash de aeronave perdida: espera 3 s para o piloto ver a explosão
  const [crashSplash, setCrashSplash] = useState(false);
  useEffect(() => {
    if (!snap.crashed) { setCrashSplash(false); return; }
    const t = window.setTimeout(() => setCrashSplash(true), 3000);
    return () => window.clearTimeout(t);
  }, [snap.crashed]);
  // quadro de placar/dano arrastável pela alça (posição salva no navegador)
  const [statusPos, setStatusPos] = useState<{ x: number; y: number } | null>(null);
  const [statusOpen, setStatusOpen] = useState(true);
  const statusDrag = useRef<{ dx: number; dy: number } | null>(null);
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem("sbvs-hud-status-pos") ?? "null") as { x: number; y: number } | null;
      if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) setStatusPos(v);
      if (localStorage.getItem("sbvs-hud-status-open") === "0") setStatusOpen(false);
    } catch { /* storage bloqueado */ }
  }, []);
  const onStatusPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    const box = ev.currentTarget.parentElement?.getBoundingClientRect();
    if (!box) return;
    statusDrag.current = { dx: ev.clientX - box.left, dy: ev.clientY - box.top };
    ev.currentTarget.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  };
  const onStatusPointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    const d = statusDrag.current;
    if (!d) return;
    const x = Math.min(Math.max(0, ev.clientX - d.dx), window.innerWidth - 80);
    const y = Math.min(Math.max(0, ev.clientY - d.dy), window.innerHeight - 60);
    setStatusPos({ x, y });
  };
  const onStatusPointerUp = () => {
    if (!statusDrag.current) return;
    statusDrag.current = null;
    setStatusPos((pos) => {
      try { if (pos) localStorage.setItem("sbvs-hud-status-pos", JSON.stringify(pos)); } catch { /* storage bloqueado */ }
      return pos;
    });
  };

  return (
    <>
      <GunsightHUD snap={snap} spec={spec} />
      <LightsPanel snap={snap} onToggleLight={onToggleLight} onToggleSpoiler={onToggleSpoiler} onToggleRudder={onToggleRudder} />
      <Warnings snap={snap} />
      {snap.brakeProg > 0.02 && snap.onGround && (
        <div className="pointer-events-none absolute left-1/2 top-[26%] z-20 flex -translate-x-1/2 items-center gap-2 rounded bg-slate-950/70 px-3 py-1.5">
          <span className="text-[10px] font-bold tracking-widest text-amber-300">FREIO {Math.round(snap.brakeProg * 100)}%</span>
          <div className="h-2 w-36 overflow-hidden rounded bg-slate-800">
            <div className="h-full bg-amber-400 transition-[width] duration-100" style={{ width: `${snap.brakeProg * 100}%` }} />
          </div>
        </div>
      )}
      {/* efeito de G: grey-out/blackout (+G) e red-out (-G), bordas primeiro */}
      {(() => {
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
      {panelHidden && <CompactStrip snap={snap} spec={spec} />}

      {/* joystick virtual do mouse (tecla O) */}
      {snap.mouse.on && !snap.crashed && (
        <div className="pointer-events-none absolute inset-0 z-10">
          <div className="absolute left-1/2 top-1/2 h-[18vh] w-[18vh] -translate-x-1/2 -translate-y-1/2 rounded-full border border-sky-300/40" style={{ boxShadow: "inset 0 0 30px rgba(125,211,252,0.08)" }}>
            <div className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-sky-300/20" />
            <div className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-sky-300/20" />
          </div>
          <div className="absolute left-1/2 top-1/2 h-3 w-3 rounded-full border-2 border-sky-300 bg-sky-300/30"
            style={{ transform: `translate(calc(-50% + ${snap.mouse.x * 20}vh), calc(-50% + ${snap.mouse.y * 20}vh))` }} />
          <div className="absolute left-1/2 top-[66%] -translate-x-1/2 rounded bg-slate-950/70 px-2 py-0.5 font-mono text-[9px] tracking-wider text-sky-300">
            MOUSE · {snap.mouse.y < -0.05 ? "↑" : snap.mouse.y > 0.05 ? "↓" : "·"}{Math.abs(Math.round(snap.mouse.y * 100))}% PROF · {Math.round(snap.mouse.x * 100)}% AIL · RODA=POTÊNCIA · {snap.invert ? "INVERTIDO" : "PADRÃO"}
          </div>
        </div>
      )}

      {/* faixa de armamento (somente militares) */}
      {armed && (
        <div className={`pointer-events-none absolute ${panelHidden ? "bottom-3" : "bottom-[248px]"} left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-md border border-emerald-900/70 bg-[#04120a]/85 px-3 py-1.5 font-mono text-[10px] text-emerald-300`}>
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

      {/* ====== PAINEL (P oculta) ====== */}
      {!panelHidden && (
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10">
        <div className="mx-auto flex max-w-6xl items-end justify-center gap-3 px-3 pb-2">
          {/* ---- SIX-PACK ANALÓGICO (C-172) ---- */}
          {spec.panel === "steam" && (
            <div className="flex items-end gap-2 rounded-t-xl border-x border-t-4 border-[#2a2118] bg-gradient-to-b from-[#241c14]/95 to-[#15100a]/95 px-4 pb-2 pt-3 shadow-2xl">
              <RoundDial label="VELOCÍMETRO" value={snap.ias} unit="kt" max={160} marks={{ vs: snap.vsKt, vr: snap.vrKt, vne: snap.vneKt }} />
              <Attitude pitch={snap.pitchDeg} roll={snap.rollDeg} size={118} />
              <RoundDial label="ALTÍMETRO" value={snap.altFt % 10000} unit="ft" max={10000} />
              <Compass heading={snap.headingDeg} size={112} />
              <RoundDial label="SUBIDA" value={Math.abs(snap.vsFpm) / 100} unit={snap.vsFpm >= 0 ? "↑" : "↓"} max={20} />
              <div className="flex flex-col gap-1.5 pb-2 pl-2">
                <Bar label="RPM" value={snap.rpm} color={snap.engineOn ? "#e8eef2" : "#ff5a4a"} />
                <Bar label="COMB" value={snap.fuelPct / 100} color={snap.fuelPct < 20 ? "#ff5a4a" : "#e0b23c"} warn={snap.fuelPct < 15} />
                <div className="flex gap-1.5 pt-1">
                  <GearLights snap={snap} />
                  <Lamp on={snap.flaps > 0} label={`FLAP ${snap.flaps * 30}°`} color="#ffd23c" />
                  <Lamp on={snap.brake} label="FREIO" color="#ff5a4a" />
                </div>
                <div className="pt-0.5 font-mono text-[9px] text-amber-200/80">ALT {fmt(snap.altFt)} ft · QNH {snap.qnhSet} (F3/F4) · VS {fmt(snap.vsFpm)} fpm</div>
              </div>
            </div>
          )}

          {/* ---- MFD MILITAR (caças) ---- */}
          {spec.panel === "mfd" && (
            <div className="flex items-stretch gap-3 rounded-t-xl border-x border-t-4 border-[#1a2a20] bg-gradient-to-b from-[#0a1410]/95 to-[#050a07]/95 px-4 pb-2 pt-3 shadow-2xl">
              <div className="flex flex-col justify-between">
                <Tape value={snap.ias} label="IAS" unit="NÓS" step={20} green marks={{ vs: snap.vsKt, vr: snap.vrKt, vne: snap.vneKt }} />
                <div className="pb-1 font-mono text-[10px] text-emerald-400">M {snap.mach.toFixed(2)} · {snap.gForce.toFixed(1)}G</div>
              </div>
              <div className="flex flex-col items-center gap-1">
                <Attitude pitch={snap.pitchDeg} roll={snap.rollDeg} size={158} digital />
                <Compass heading={snap.headingDeg} size={92} digital />
              </div>
              <div className="flex flex-col justify-between">
                <Tape value={snap.altFt} label="ALT" unit="PÉS" step={200} green />
                <div className="pb-1 font-mono text-[10px] text-emerald-400">VS {snap.vsFpm >= 0 ? "+" : ""}{fmt(snap.vsFpm)} · AGL {fmt(snap.aglFt)} · QNH {snap.qnhSet}</div>
              </div>
              <div className="flex flex-col items-center gap-1">
                <RadarScope snap={snap} />
                <div className="flex gap-1.5">
                  <GearLights snap={snap} />
                  <Lamp on={snap.flaps > 0} label="FLAP" color="#ffd23c" />
                  <Lamp on={snap.afterburner} label="PÓS-Comb" color="#ff8a3c" icon={<Flame size={11} />} />
                  <Lamp on={snap.brake} label="FREIO" color="#ff5a4a" />
                </div>
              </div>
              <div className="flex w-24 flex-col justify-center gap-1.5 border-l border-emerald-900/60 pl-3">
                <Bar label="POT" value={snap.throttle} color={snap.afterburner ? "#ff8a3c" : "#5aff8a"} />
                <Bar label="COMB" value={snap.fuelPct / 100} color={snap.fuelPct < 20 ? "#ff5a4a" : "#5aff8a"} warn={snap.fuelPct < 15} />
                <div className="mt-1 font-mono text-[9px] leading-4 text-emerald-500">
                  <div>TREM {snap.gear ? "BAIXO" : "CIMA"}</div>
                  <div>FLAPS {fmt(snap.flaps * 100)}%</div>
                  <div className={snap.lock ? "animate-pulse text-red-400" : ""}>{snap.lock ? "◈ TRAVA IR" : "◇ SEEKER"}</div>
                  <div className="text-emerald-300">CAM {snap.camera.toUpperCase()}</div>
                </div>
              </div>
            </div>
          )}

          {/* ---- GLASS COCKPIT (737) ---- */}
          {spec.panel === "glass" && (
            <div className="flex items-stretch gap-3 rounded-t-xl border-x border-t-4 border-[#1c2733] bg-gradient-to-b from-[#0b1119]/95 to-[#05080d]/95 px-4 pb-2 pt-3 shadow-2xl">
              <Tape value={snap.ias} label="IAS" unit="NÓS" step={20} marks={{ vs: snap.vsKt, vr: snap.vrKt, vne: snap.vneKt }} />
              <div className="flex flex-col items-center gap-1">
                <Attitude pitch={snap.pitchDeg} roll={snap.rollDeg} size={172} digital />
                <div className="font-mono text-[10px] text-sky-300">FD · AP OFF · A/THR OFF</div>
              </div>
              <Tape value={snap.altFt} label="ALT" unit="PÉS" step={200} />
              <div className="flex flex-col items-center justify-between">
                <Compass heading={snap.headingDeg} size={120} />
                <div className="flex gap-1.5 pb-1">
                  <GearLights snap={snap} />
                  <Lamp on={snap.flaps > 0} label={`FLAP ${snap.flaps * 30}`} color="#ffd23c" />
                  <Lamp on={snap.brake} label="PARK BRK" color="#ff5a4a" />
                </div>
              </div>
              <div className="flex w-28 flex-col justify-center gap-1.5 border-l border-slate-700/60 pl-3">
                <Bar label="N1" value={snap.rpm} color={snap.engineOn ? "#7dd3fc" : "#ff5a4a"} />
                <Bar label="FUEL" value={snap.fuelPct / 100} color={snap.fuelPct < 20 ? "#ff5a4a" : "#7dd3fc"} warn={snap.fuelPct < 15} />
                <div className="mt-1 font-mono text-[9px] leading-4 text-slate-400">
                  <div>VS {snap.vsFpm >= 0 ? "+" : ""}{fmt(snap.vsFpm)} fpm</div>
                  <div>M {snap.mach.toFixed(2)} · {snap.gForce.toFixed(1)}G</div>
                  <div>AGL {fmt(snap.aglFt)} ft · QNH {snap.qnhSet}</div>
                  <div className="text-sky-300">SBVS · ILS 27</div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      )}

      {/* status topo-esquerda */}
      <div className="pointer-events-none absolute z-10 rounded-md border border-slate-700/60 bg-slate-950/70 py-2 pl-5 pr-3 backdrop-blur-sm"
        style={statusPos ? { left: statusPos.x, top: statusPos.y } : { left: 12, top: 12 }}>
        <div title="Arrastar quadro" onPointerDown={onStatusPointerDown} onPointerMove={onStatusPointerMove} onPointerUp={onStatusPointerUp} onPointerCancel={onStatusPointerUp}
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
          <button title={statusOpen ? "Recolher" : "Expandir"}
            onClick={() => { const o = !statusOpen; setStatusOpen(o); try { localStorage.setItem("sbvs-hud-status-open", o ? "1" : "0"); } catch { /* storage bloqueado */ } }}
            className="pointer-events-auto ml-auto rounded p-0.5 text-slate-400 transition hover:bg-slate-800/70 hover:text-slate-200">
            {statusOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        </div>
        {statusOpen && (<>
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
        </>)}
      </div>

      {/* crash */}
      {snap.crashed && crashSplash && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center transition-opacity duration-700" style={{ background: "rgba(69,10,10,0.32)" }}>
          <div className="rounded-lg border-2 border-red-500/80 bg-slate-950/55 px-10 py-6 text-center shadow-2xl">
            <TriangleAlert size={40} className="mx-auto text-red-500" />
            <div className="mt-2 font-display text-3xl font-black tracking-widest text-red-400">AERONAVE PERDIDA</div>
            <div className="mt-1 font-mono text-sm text-slate-400">Renascimento automático… ou pressione <kbd className="rounded bg-slate-800 px-1.5 text-slate-200">ENTER</kbd></div>
            {onRespawn && (
              <button onClick={onRespawn} className="pointer-events-auto mt-3 rounded bg-red-600/90 px-4 py-1.5 text-xs font-bold tracking-wider text-white hover:bg-red-500">
                RENASCER AGORA
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}