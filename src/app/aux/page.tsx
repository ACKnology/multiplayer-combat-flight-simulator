"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AUX_WEAPONS, formatAuxCode, normalizeAuxCode,
  type AuxPermissions, type AuxState,
} from "@/lib/auxDisplay";

/**
 * Display auxiliar: celular, tablet ou outro computador na MESMA sessão.
 * Sem login e sem virar outro jogador: código temporário de uso único
 * (QR/link ou digitado) + aprovação no computador principal.
 * Responsivo: celular em retrato empilha, paisagem/tablet/PC em grade.
 * Permissões vêm do principal: ver sempre; armamento (só selecionar,
 * nunca disparar) e piloto automático só se ele permitir. FMC/computador
 * de bordo é futuro — o espaço já fica reservado abaixo.
 */

const KEY = "sbvs-aux-device";

interface DeviceCred { deviceId: string; deviceSecret: string; name: string }

function detectKind(): { kind: string; label: string } {
  const ua = navigator.userAgent;
  const touch = navigator.maxTouchPoints > 0;
  const small = Math.min(screen.width, screen.height);
  if (/iPad|Tablet/i.test(ua) || (touch && small >= 600 && small < 1024)) return { kind: "tablet", label: "Tablet" };
  if (/Mobi|Android|iPhone/i.test(ua) || (touch && small < 600)) return { kind: "celular", label: "Celular" };
  return { kind: "computador", label: "Computador" };
}

async function api(body: Record<string, unknown>): Promise<Record<string, any>> {
  const r = await fetch("/api/aux", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await r.json().catch(() => ({}))) as Record<string, any>;
  if (!r.ok && !data.status) throw new Error(String(data.error ?? `aux respondeu ${r.status}`));
  return data;
}

const WEAPON_LABEL: Record<string, string> = {
  cannon: "CANHÃO", missileIR: "MÍSSIL IR", missileRAD: "MÍSSIL RADAR", bomb: "BOMBA",
};

function Horizon({ pitch, roll, heading }: { pitch: number; roll: number; heading: number }) {
  const pitchPx = Math.max(-60, Math.min(60, pitch)) * 1.6;
  return (
    <svg viewBox="0 0 200 200" className="h-full w-full" role="img" aria-label="Horizonte artificial">
      <defs><clipPath id="aux-horizon"><circle cx="100" cy="100" r="96" /></clipPath></defs>
      <g clipPath="url(#aux-horizon)">
        <g transform={`rotate(${-roll} 100 100) translate(0 ${pitchPx})`}>
          <rect x="-120" y="-220" width="440" height="320" fill="#1d6fb8" />
          <rect x="-120" y="100" width="440" height="320" fill="#7a4a21" />
          <line x1="-120" y1="100" x2="320" y2="100" stroke="#fff" strokeWidth="2" />
          {[-30, -20, -10, 10, 20, 30].map((d) => (
            <g key={d}>
              <line x1={d % 20 === 0 ? 70 : 82} y1={100 - d * 1.6} x2={d % 20 === 0 ? 130 : 118} y2={100 - d * 1.6} stroke="#fff" strokeWidth="1.5" />
              <text x="136" y={103 - d * 1.6} fill="#fff" fontSize="9" fontFamily="monospace">{Math.abs(d)}</text>
            </g>
          ))}
        </g>
      </g>
      <circle cx="100" cy="100" r="96" fill="none" stroke="#334155" strokeWidth="3" />
      {[-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60].map((d) => {
        const a = ((d - 90) * Math.PI) / 180;
        const r1 = 88, r2 = d === 0 ? 76 : 82;
        return <line key={d} x1={100 + r1 * Math.cos(a)} y1={100 + r1 * Math.sin(a)}
          x2={100 + r2 * Math.cos(a)} y2={100 + r2 * Math.sin(a)} stroke="#e2e8f0" strokeWidth="2" />;
      })}
      <polygon points="100,12 94,26 106,26" fill="#fbbf24" transform={`rotate(${roll} 100 100)`} />
      <path d="M55 100 H88 M112 100 H145" stroke="#fbbf24" strokeWidth="4" strokeLinecap="round" />
      <circle cx="100" cy="100" r="4" fill="#fbbf24" />
      <text x="100" y="192" textAnchor="middle" fill="#e2e8f0" fontSize="13" fontFamily="monospace" fontWeight="bold">
        {String(Math.round(((heading % 360) + 360) % 360)).padStart(3, "0")}°
      </text>
    </svg>
  );
}

function Radar({ state }: { state: AuxState }) {
  const [range, setRange] = useState(20);
  const radar = state.radar;
  const hdg = (radar?.selfHdg ?? state.telemetry?.headingDeg ?? 0) * Math.PI / 180;
  const pts = (radar?.contacts ?? []).map((c) => {
    // dx = leste, dy = norte (NM) → tela com proa p/ cima
    const fwd = c.dxNm * Math.sin(hdg) + c.dyNm * Math.cos(hdg);
    const right = c.dxNm * Math.cos(hdg) - c.dyNm * Math.sin(hdg);
    return { ...c, x: 100 + (right / range) * 92, y: 100 - (fwd / range) * 92, dist: Math.hypot(c.dxNm, c.dyNm) };
  }).filter((c) => c.dist <= range * 1.05);
  const color = (kind: string) => kind === "hostile" ? "#f87171" : kind === "player" ? "#38bdf8" : kind === "missile" ? "#facc15" : "#4ade80";
  return (
    <div>
      <svg viewBox="0 0 200 200" className="w-full" role="img" aria-label="Radar">
        <circle cx="100" cy="100" r="96" fill="#020617" stroke="#1e3a2f" strokeWidth="2" />
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <circle key={f} cx="100" cy="100" r={92 * f} fill="none" stroke="#14532d" strokeWidth="0.7" />
        ))}
        <line x1="100" y1="8" x2="100" y2="192" stroke="#14532d" strokeWidth="0.7" />
        <line x1="8" y1="100" x2="192" y2="100" stroke="#14532d" strokeWidth="0.7" />
        <text x="100" y="16" textAnchor="middle" fill="#4ade80" fontSize="8" fontFamily="monospace">
          {String(Math.round(state.telemetry?.headingDeg ?? 0)).padStart(3, "0")}°
        </text>
        {pts.map((c) => (
          <g key={c.id}>
            <circle cx={c.x} cy={c.y} r="2.6" fill={color(c.kind)} />
            <text x={c.x + 4} y={c.y - 3} fill={color(c.kind)} fontSize="6.5" fontFamily="monospace">
              {c.callsign}{c.type ? ` ${c.type}` : ""}
            </text>
            <text x={c.x + 4} y={c.y + 5} fill="#86efac" fontSize="6" fontFamily="monospace">
              {Math.round(c.altFt / 100)} · {c.gsKt}kt
            </text>
          </g>
        ))}
        <polygon points="100,92 94,108 106,108" fill="#fbbf24" />
      </svg>
      <div className="mt-1 flex items-center justify-center gap-1">
        {[5, 10, 20, 40].map((r) => (
          <button key={r} onClick={() => setRange(r)}
            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${range === r ? "border-emerald-500 bg-emerald-500/20 text-emerald-200" : "border-slate-700 text-slate-500"}`}>
            {r} NM
          </button>
        ))}
      </div>
    </div>
  );
}

function MapTiles({ state }: { state: AuxState }) {
  const map = state.map;
  const [zoom, setZoom] = useState(11);
  if (!map) return <p className="p-4 text-center text-xs text-slate-500">Sem posição ainda — entre no voo no principal.</p>;
  const n = 2 ** zoom;
  const px = ((map.lon + 180) / 360) * n * 256;
  const latRad = (map.lat * Math.PI) / 180;
  const py = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n * 256;
  const project = (lat: number, lon: number) => {
    const x = ((lon + 180) / 360) * n * 256;
    const lr = (lat * Math.PI) / 180;
    const y = ((1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2) * n * 256;
    return { left: `calc(50% + ${x - px}px)`, top: `calc(50% + ${y - py}px)` };
  };
  const tiles = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const tx = Math.floor(px / 256) + dx;
      const ty = Math.floor(py / 256) + dy;
      tiles.push(
        // eslint-disable-next-line @next/next/no-img-element
        <img key={`${tx}-${ty}`} alt="" draggable={false}
          src={`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${ty}/${tx}`}
          className="absolute h-64 w-64 max-w-none select-none"
          style={{ left: `calc(50% + ${tx * 256 - px}px)`, top: `calc(50% + ${ty * 256 - py}px)` }} />,
      );
    }
  }
  return (
    <div>
      <div className="relative h-64 overflow-hidden rounded bg-slate-900 sm:h-72">
        {tiles}
        <svg className="pointer-events-none absolute inset-0 h-full w-full">
          {map.runways.map((r, i) => {
            const a = project(r.lat1, r.lon1), b = project(r.lat2, r.lon2);
            return <line key={i} x1={a.left} y1={a.top} x2={b.left} y2={b.top}
              stroke={r.active ? "#fbbf24" : "#e2e8f0"} strokeWidth="3" opacity="0.85" />;
          })}
        </svg>
        {map.traffic.map((c) => {
          const p = project(c.lat, c.lon);
          return (
            <div key={c.id} className="absolute -translate-x-1/2 -translate-y-1/2 text-center" style={p}>
              <div className="text-[10px] leading-none text-emerald-300" style={{ transform: `rotate(${c.hdg}deg)` }}>▲</div>
              <div className="whitespace-nowrap font-mono text-[8px] font-bold text-emerald-200 [text-shadow:0_1px_2px_#000]">{c.cs}</div>
            </div>
          );
        })}
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center">
          <div className="text-lg leading-none text-amber-300 [text-shadow:0_1px_3px_#000]"
            style={{ transform: `rotate(${map.hdg}deg)` }}>▲</div>
          <div className="whitespace-nowrap font-mono text-[9px] font-black text-amber-200 [text-shadow:0_1px_2px_#000]">
            {state.callsign}
          </div>
        </div>
        <div className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[9px] text-slate-300">
          {map.lat.toFixed(4)}°, {map.lon.toFixed(4)}° · {map.icao}
        </div>
      </div>
      <div className="mt-1 flex items-center justify-center gap-1">
        {[9, 11, 13].map((z) => (
          <button key={z} onClick={() => setZoom(z)}
            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${zoom === z ? "border-sky-500 bg-sky-500/20 text-sky-200" : "border-slate-700 text-slate-500"}`}>
            {z === 9 ? "LONGE" : z === 11 ? "MÉDIO" : "PERTO"}
          </button>
        ))}
      </div>
    </div>
  );
}

function Card({ title, children, className = "", onClose, hidden = false }: {
  title: string; children: React.ReactNode; className?: string; onClose?: () => void; hidden?: boolean;
}) {
  if (hidden) return null;
  return (
    <section className={`rounded-xl border border-slate-800 bg-slate-950/80 p-3 ${className}`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-[10px] font-black tracking-[0.25em] text-slate-500">{title}</h2>
        {onClose && (
          <button onClick={onClose} aria-label={`Fechar ${title}`} title="Fechar janela"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-slate-700 text-sm font-black leading-none text-slate-400 transition hover:border-red-500 hover:text-red-300">
            ×
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

function Big({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="rounded-lg bg-slate-900 px-2 py-1.5 text-center">
      <div className="text-[8px] font-black tracking-widest text-slate-500">{label}</div>
      <div className="font-mono text-lg font-black leading-6 text-slate-100">
        {value}{unit && <span className="ml-0.5 text-[9px] font-bold text-slate-500">{unit}</span>}
      </div>
    </div>
  );
}

export default function AuxDisplayPage() {
  const [cred, setCred] = useState<DeviceCred | null>(null);
  const [status, setStatus] = useState<string>("sem-codigo");
  const [state, setState] = useState<AuxState | null>(null);
  const [permissions, setPermissions] = useState<AuxPermissions>({ view: true, weapon: false, autopilot: false });
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [closedCards, setClosedCards] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [hostStale, setHostStale] = useState(false);
  const apInit = useRef(false);
  const [apHdg, setApHdg] = useState("90");
  const [apAlt, setApAlt] = useState("5000");
  const [apSpd, setApSpd] = useState("250");

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const qCode = params.get("code");
    if (qCode) setCode(formatAuxCode(qCode));
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as DeviceCred | null;
      if (saved?.deviceId && saved?.deviceSecret) { setCred(saved); setStatus("conectando"); }
    } catch { /* ignore */ }
    setName(detectKind().label);
  }, []);

  const poll = useCallback(async (c: DeviceCred) => {
    const data = await api({ op: "device-state", deviceId: c.deviceId, deviceSecret: c.deviceSecret });
    setStatus(String(data.status ?? "revoked"));
    if (data.permissions) setPermissions(data.permissions as AuxPermissions);
    if (data.state) setState(data.state as AuxState);
    const seen = data.hostSeenAt ? new Date(data.hostSeenAt).getTime() : 0;
    setHostStale(!seen || Date.now() - seen > 8000);
    if (data.status === "revoked" || data.status === "denied") {
      localStorage.removeItem(KEY);
      setCred(null);
    }
  }, []);

  useEffect(() => {
    if (!cred) return;
    let alive = true;
    const loop = async () => {
      while (alive) {
        try { await poll(cred); setError(""); }
        catch (e) { if (alive) setError(String(e instanceof Error ? e.message : e)); }
        await new Promise((res) => setTimeout(res, 500));
      }
    };
    void loop();
    return () => { alive = false; };
  }, [cred, poll]);

  useEffect(() => {
    if (!apInit.current && state?.autopilot) {
      apInit.current = true;
      if (state.autopilot.headingDeg !== null) setApHdg(String(state.autopilot.headingDeg));
      if (state.autopilot.altitudeFt !== null) setApAlt(String(state.autopilot.altitudeFt));
      if (state.autopilot.speedKt !== null) setApSpd(String(state.autopilot.speedKt));
    }
  }, [state]);

  const claim = async () => {
    setBusy(true); setError("");
    try {
      const { kind } = detectKind();
      const data = await api({ op: "claim", code: normalizeAuxCode(code), name, kind });
      const c: DeviceCred = { deviceId: data.deviceId, deviceSecret: data.deviceSecret, name: data.name };
      localStorage.setItem(KEY, JSON.stringify(c));
      setCred(c);
      setStatus("pending");
      // código já foi consumido: limpa da barra de endereço
      history.replaceState(null, "", "/aux");
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
    setBusy(false);
  };

  const command = async (action: string, args: Record<string, unknown>, okText: string) => {
    if (!cred) return;
    setNotice("");
    try {
      await api({ op: "device-command", deviceId: cred.deviceId, deviceSecret: cred.deviceSecret, action, args });
      setNotice(okText);
    } catch (e) {
      setNotice(String(e instanceof Error ? e.message : e));
    }
  };

  const t = state?.telemetry ?? null;
  const w = state?.weapons ?? null;
  const ap = state?.autopilot ?? null;
  const ammoOf = (weapon: string) => w ? (w.ammo as Record<string, number>)[weapon] ?? 0 : 0;

  return (
    <main className="min-h-screen bg-slate-950 text-slate-200">
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-950/90 px-3 py-2 backdrop-blur">
        <span className="text-sm font-black tracking-widest text-sky-300">DISPLAY AUXILIAR</span>
        {state && <span className="font-mono text-xs text-slate-400">{state.callsign} · {state.aircraft} · {state.airport}</span>}
        <span className={`ml-auto flex items-center gap-1.5 text-[10px] font-black ${status === "approved" && !hostStale ? "text-emerald-300" : "text-amber-300"}`}>
          <span className={`h-2 w-2 rounded-full ${status === "approved" && !hostStale ? "bg-emerald-400" : "bg-amber-400 animate-pulse"}`} />
          {status === "approved" ? (hostStale ? "principal sem sinal" : state?.inFlight ? "ao vivo" : "aguardando voo")
            : status === "pending" ? "aguardando aprovação"
            : status === "conectando" ? "conectando…" : "não pareado"}
        </span>
      </header>

      {status !== "approved" ? (
        <div className="mx-auto max-w-md p-4">
          <Card title="PAREAR COM O COMPUTADOR PRINCIPAL">
            {status === "pending" || status === "conectando" ? (
              <div className="space-y-2 text-center">
                <div className="text-4xl">📱</div>
                <p className="text-sm font-bold text-amber-200">Aguardando aprovação no principal…</p>
                <p className="text-xs leading-5 text-slate-400">
                  No computador do simulador, aprove <b className="text-slate-200">{cred?.name ?? name}</b> no
                  painel DISPLAY AUXILIAR. Sem essa aprovação nada aparece aqui — é a sua segurança.
                </p>
                <button onClick={() => { localStorage.removeItem(KEY); setCred(null); setStatus("sem-codigo"); }}
                  className="rounded border border-slate-700 px-3 py-1.5 text-xs font-bold text-slate-400">
                  Cancelar e usar outro código
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs leading-5 text-slate-400">
                  Sem login e sem virar outro jogador. No principal, ligue o
                  <b className="text-slate-200"> DISPLAY AUXILIAR</b> no hangar (ou durante o voo) e
                  digite aqui o código temporário — ou abra pelo QR. Depois aprove este aparelho lá.
                </p>
                <label className="block">
                  <span className="text-[10px] font-black tracking-widest text-slate-500">CÓDIGO DE PAREAMENTO</span>
                  <input value={code} onChange={(e) => setCode(formatAuxCode(e.target.value))}
                    placeholder="XXXX-XXXX" autoCapitalize="characters" autoComplete="off"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-3 text-center font-mono text-2xl font-black tracking-[0.3em] text-sky-200 outline-none focus:border-sky-500" />
                </label>
                <label className="block">
                  <span className="text-[10px] font-black tracking-widest text-slate-500">NOME DESTE APARELHO (p/ você reconhecer lá)</span>
                  <input value={name} onChange={(e) => setName(e.target.value.slice(0, 40))}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 outline-none focus:border-sky-500" />
                </label>
                <button disabled={busy || normalizeAuxCode(code).length !== 8} onClick={() => void claim()}
                  className="w-full rounded-lg bg-sky-600 py-3 text-sm font-black tracking-widest text-white transition hover:bg-sky-500 disabled:opacity-40">
                  PEDIR PAREAMENTO
                </button>
                <p className="text-[10px] leading-4 text-slate-500">
                  Código vale 5 minutos e uma vez só. Este aparelho fica reconhecido nesta sessão;
                  o principal pode revogar a qualquer momento.
                </p>
              </div>
            )}
            {error && <p className="mt-2 text-xs font-bold text-red-400">{error}</p>}
          </Card>
        </div>
      ) : (
        <>
        {closedCards.length > 0 && (
          <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-1.5 px-3 pt-3">
            <span className="text-[9px] font-black tracking-widest text-slate-500">JANELAS FECHADAS:</span>
            {closedCards.map((t) => (
              <button key={t} onClick={() => setClosedCards((c) => c.filter((x) => x !== t))}
                className="rounded border border-slate-700 px-2 py-1 text-[9px] font-bold text-slate-300 transition hover:border-sky-500 hover:text-sky-200">
                + {t}
              </button>
            ))}
            <button onClick={() => setClosedCards([])}
              className="rounded border border-sky-800 px-2 py-1 text-[9px] font-bold text-sky-300 transition hover:border-sky-500">
              MOSTRAR TODAS
            </button>
          </div>
        )}
        <div className="mx-auto grid max-w-[1600px] grid-cols-1 gap-3 p-3 sm:grid-cols-2 xl:grid-cols-4">
          <Card title="HORIZONTE ARTIFICIAL" hidden={closedCards.includes("HORIZONTE ARTIFICIAL")} onClose={() => setClosedCards((c) => [...c, "HORIZONTE ARTIFICIAL"])}>
            <div className="mx-auto aspect-square max-w-[320px]">
              <Horizon pitch={t?.pitchDeg ?? 0} roll={t?.rollDeg ?? 0} heading={t?.headingDeg ?? 0} />
            </div>
            <div className="mt-2 grid grid-cols-3 gap-1.5">
              <Big label="IAS" value={String(t?.iasKt ?? 0)} unit="kt" />
              <Big label="ALTITUDE" value={(t?.altFt ?? 0).toLocaleString("pt-BR")} unit="ft" />
              <Big label="VERTICAL" value={String(t?.vsFpm ?? 0)} unit="fpm" />
            </div>
          </Card>

          <Card title="TELEMETRIA" hidden={closedCards.includes("TELEMETRIA")} onClose={() => setClosedCards((c) => [...c, "TELEMETRIA"])}>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              <Big label="SOLO GS" value={String(t?.gsKt ?? 0)} unit="kt" />
              <Big label="MACH" value={(t?.mach ?? 0).toFixed(2)} />
              <Big label="AGL" value={(t?.aglFt ?? 0).toLocaleString("pt-BR")} unit="ft" />
              <Big label="MANETE" value={`${Math.round((t?.throttle ?? 0) * 100)}`} unit="%" />
              <Big label="RPM" value={String(t?.rpm ?? 0)} unit="%" />
              <Big label="G" value={(t?.gForce ?? 1).toFixed(1)} />
              <Big label="QNH" value={String(t?.qnh ?? 1013)} unit="hPa" />
              <Big label="TREM" value={t?.gear ? "BAIXADO" : "RECOLHIDO"} />
              <Big label="FLAPS" value={`${Math.round((t?.flaps ?? 0) * 100)}`} unit="%" />
            </div>
            <div className="mt-2">
              <div className="flex justify-between text-[10px] font-black tracking-widest text-slate-500">
                <span>COMBUSTÍVEL</span>
                <span className="font-mono text-slate-300">{t?.fuelPct ?? 0}%{t?.fuelKg !== null && t?.fuelKg !== undefined ? ` · ${t.fuelKg.toLocaleString("pt-BR")} kg` : ""}</span>
              </div>
              <div className="mt-1 h-3 overflow-hidden rounded bg-slate-800">
                <div className={`h-full transition-all ${(t?.fuelPct ?? 0) < 15 ? "bg-red-500" : (t?.fuelPct ?? 0) < 30 ? "bg-amber-400" : "bg-emerald-500"}`}
                  style={{ width: `${Math.max(0, Math.min(100, t?.fuelPct ?? 0))}%` }} />
              </div>
              <p className="mt-1.5 font-mono text-[10px] text-slate-500">
                vento {t?.wind || "—"} · motor {t?.engineOn ? "ligado" : "desligado"}{t?.afterburner ? " · pós-combustão" : ""}
                {t?.stall ? " · ⚠ ESTOL" : ""}{t?.onGround ? " · no solo" : ""}
              </p>
            </div>
          </Card>

          <Card title="RADAR" hidden={closedCards.includes("RADAR")} onClose={() => setClosedCards((c) => [...c, "RADAR"])}>
            {state ? <Radar state={state} /> : <p className="p-4 text-center text-xs text-slate-500">Aguardando voo…</p>}
          </Card>

          <Card title="MAPA" hidden={closedCards.includes("MAPA")} onClose={() => setClosedCards((c) => [...c, "MAPA"])}>
            {state ? <MapTiles state={state} /> : <p className="p-4 text-center text-xs text-slate-500">Aguardando voo…</p>}
          </Card>

          <Card title="ARMAMENTO" hidden={closedCards.includes("ARMAMENTO")} onClose={() => setClosedCards((c) => [...c, "ARMAMENTO"])}>
            <div className="grid grid-cols-2 gap-1.5">
              {AUX_WEAPONS.map((weapon) => {
                const selected = w?.selected === weapon;
                const ammo = ammoOf(weapon);
                return (
                  <button key={weapon}
                    disabled={!permissions.weapon || ammo <= 0}
                    onClick={() => void command("weapon", { weapon }, `${WEAPON_LABEL[weapon]} selecionado`)}
                    className={`rounded-lg border px-2 py-2.5 text-left transition ${selected ? "border-amber-400 bg-amber-400/15" : "border-slate-700 bg-slate-900"} disabled:opacity-40`}>
                    <span className={`block text-[11px] font-black ${selected ? "text-amber-200" : "text-slate-300"}`}>
                      {selected ? "● " : ""}{WEAPON_LABEL[weapon]}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">munição {ammo}</span>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 font-mono text-[10px] leading-4 text-slate-500">
              flare {w?.cm.flare ?? 0} · chaff {w?.cm.chaff ?? 0}
              {w?.warDeclared ? " · ⚔ guerra declarada" : " · paz"}
              {w?.lock ? ` · trava: ${w.lock.name} ${(w.lock.dist / 1852).toFixed(1)} NM` : ""}
              {w?.threat ? ` · ⚠ ameaça ${w.threat}` : ""}
            </p>
            <p className="mt-1 text-[10px] text-slate-500">
              {permissions.weapon
                ? "Você pode selecionar o armamento aqui. Disparar, só no principal."
                : "Seleção pelo display não permitida pelo principal (só ver)."}
            </p>
          </Card>

          <Card title="PILOTO AUTOMÁTICO" hidden={closedCards.includes("PILOTO AUTOMÁTICO")} onClose={() => setClosedCards((c) => [...c, "PILOTO AUTOMÁTICO"])}>
            <p className="mb-2 font-mono text-[11px] text-slate-400">
              {ap?.on
                ? `ligado · proa ${ap.headingDeg ?? "—"}° · alt ${ap.altitudeFt?.toLocaleString("pt-BR") ?? "—"} ft · vel ${ap.speedKt ?? "—"} kt`
                : "desligado"}
              {ap?.localOverride ? " · jogador local no comando (F8 libera)" : ""}
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              {([["PROA °", apHdg, setApHdg], ["ALT ft", apAlt, setApAlt], ["VEL kt", apSpd, setApSpd]] as const).map(([label, value, set]) => (
                <label key={label} className="block">
                  <span className="text-[8px] font-black tracking-widest text-slate-500">{label}</span>
                  <input value={value} inputMode="numeric" disabled={!permissions.autopilot}
                    onChange={(e) => set(e.target.value.replace(/[^\d]/g, "").slice(0, 5))}
                    className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-2 text-center font-mono text-sm font-bold text-slate-100 outline-none focus:border-sky-500 disabled:opacity-40" />
                </label>
              ))}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <button disabled={!permissions.autopilot}
                onClick={() => void command("autopilot", {
                  on: true, headingDeg: Number(apHdg), altitudeFt: Number(apAlt), speedKt: Number(apSpd),
                }, "Piloto automático acionado")}
                className="rounded-lg bg-sky-600 py-2.5 text-xs font-black tracking-widest text-white transition hover:bg-sky-500 disabled:opacity-40">
                ACIONAR
              </button>
              <button disabled={!permissions.autopilot}
                onClick={() => void command("autopilot", { on: false }, "Piloto automático desligado")}
                className="rounded-lg border border-slate-700 py-2.5 text-xs font-black tracking-widest text-slate-300 transition hover:border-slate-500 disabled:opacity-40">
                DESLIGAR
              </button>
            </div>
            <p className="mt-1.5 text-[10px] leading-4 text-slate-500">
              {permissions.autopilot
                ? "Alvos apenas: qualquer comando no principal vence na hora."
                : "Piloto automático pelo display não permitido pelo principal (só ver)."}
            </p>
          </Card>

          <Card title="COMPUTADOR DE BORDO / FMC" hidden={closedCards.includes("COMPUTADOR DE BORDO / FMC")} onClose={() => setClosedCards((c) => [...c, "COMPUTADOR DE BORDO / FMC"])} className="sm:col-span-2 xl:col-span-2">
            <p className="text-xs leading-5 text-slate-500">
              Em breve: rota, waypoints e performance aqui, com a mesma aprovação e permissões.
              Por enquanto este espaço mostra o resumo do voo:
              <span className="font-mono text-slate-300"> {state?.callsign} · {state?.aircraft} · {state?.airport}
              {t?.lat !== null && t?.lat !== undefined ? ` · ${t.lat.toFixed(3)}°, ${t.lon?.toFixed(3)}°` : ""}</span>
            </p>
            {notice && <p className="mt-2 rounded bg-sky-950/60 px-2 py-1.5 text-xs font-bold text-sky-200">{notice}</p>}
            {error && <p className="mt-2 text-xs font-bold text-red-400">{error}</p>}
          </Card>
        </div>
        </>
      )}
    </main>
  );
}
