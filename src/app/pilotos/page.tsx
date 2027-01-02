"use client";
// Dashboard/log de pilotos e eventos (Chris, 02/01/2027): janela separada,
// dados do banco (pilot_sessions + sim_events) via /api/pilot-log.
// Sessões: entrou/saiu, duração, callsign, aeronave, aeroporto, IP,
// configuração do voo e clima real/simulado. Linha do tempo: conexões,
// tiros, explosões, crashes, splash, kills e mortes, com filtros.
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Download, RefreshCw, ScrollText } from "lucide-react";
import {
  formatDuration, isOpen, sessionDurationSec, weatherLabel, type PilotSessionRow,
} from "@/lib/pilotLog";

export const dynamic = "force-dynamic";

interface SimEventRow {
  id: number; kind: string; callsign: string; aircraft: string;
  airport: string; detail: Record<string, unknown>; createdAt: string;
}

const KIND_LABEL: Record<string, string> = {
  connect: "🟢 Entrou", disconnect: "⚪ Saiu", shot: "🔫 Tiro",
  explosion: "💥 Explosão", crash: "🛩 Crash", splash: "🌊 Splash",
  kill: "🎯 Kill", death: "☠ Morte", hit: "💢 Acerto",
  war: "⚔ Declarou guerra", peace: "🕊 Cessar-fogo", help: "🆘 Pediu help",
  radio: "🎙 Rádio", clearance_request: "📻 Pediu autorização",
  clearance_granted: "✅ Autorização recebida", protocol: "📋 Protocolo",
  landing_attempt: "🛬 Tentativa de pouso",
};

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });

function detailText(e: SimEventRow): string {
  const d = e.detail ?? {};
  const parts: string[] = [];
  if (d.weapon) parts.push(String(d.weapon) + (Number(d.count) > 1 ? ` ×${d.count}` : ""));
  if (d.target) parts.push(`alvo ${d.target}`);
  if (d.cause) parts.push(String(d.cause));
  if (d.by) parts.push(`por ${d.by}`);
  if (d.durationSec != null) parts.push(`sessão ${formatDuration(Number(d.durationSec))}`);
  if (d.ip) parts.push(String(d.ip));
  if (d.request) parts.push(String(d.request));
  if (d.clearance) parts.push(String(d.clearance));
  if (d.action) parts.push(String(d.action).replaceAll("_", " "));
  if (d.text) parts.push(`“${d.text}”`);
  if (d.outcome) parts.push(String(d.outcome).replaceAll("_", " ")
    + (d.speedKt != null ? ` · ${d.speedKt} kt` : "")
    + (d.authorized === false ? " · sem autorização" : ""));
  return parts.join(" · ");
}

export default function PilotosPage() {
  const [sessions, setSessions] = useState<PilotSessionRow[]>([]);
  const [events, setEvents] = useState<SimEventRow[]>([]);
  const [pending, setPending] = useState(false);
  const [warehouse, setWarehouse] = useState<{
    agg: Record<string, unknown>[]; pilots: Record<string, unknown>[];
    aircraft: Record<string, unknown>[]; airports: Record<string, unknown>[];
    landings: Record<string, unknown>[];
  } | null>(null);
  const [kind, setKind] = useState("");
  const [pilot, setPilot] = useState("");
  const [now, setNow] = useState(Date.now());
  const [openId, setOpenId] = useState<number | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (kind) q.set("kind", kind);
    if (pilot.trim()) q.set("callsign", pilot.trim().toUpperCase());
    const token = localStorage.getItem("sbvs-pilot-log-token");
    if (token) q.set("token", token);
    try {
      const r = await fetch(`/api/pilot-log?${q}`, { cache: "no-store" });
      const j = await r.json();
      setSessions(j.sessions ?? []);
      setEvents(j.events ?? []);
      setPending(Boolean(j.pending));
      setWarehouse(j.warehouse ?? null);
    } catch { /* mantém o que tem */ }
  }, [kind, pilot]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { setNow(Date.now()); void load(); }, 15000);
    return () => clearInterval(t);
  }, [load]);

  const stats = useMemo(() => ({
    online: sessions.filter(isOpen).length,
    total: sessions.length,
    shots: events.filter((e) => e.kind === "shot").length,
    explosions: events.filter((e) => e.kind === "explosion").length,
    crashes: events.filter((e) => e.kind === "crash" || e.kind === "splash").length,
    kills: events.filter((e) => e.kind === "kill").length,
  }), [sessions, events]);

  const behavior = useMemo(() => {
    type Behavior = { callsign: string; shot: number; hit: number; kill: number; war: number;
      peace: number; help: number; radio: number; clearance_request: number;
      clearance_granted: number; authorized: number; unauthorized: number; responded: number };
    const map = new Map<string, Behavior>();
    for (const e of events) {
      if (!e.callsign) continue;
      const b = map.get(e.callsign) ?? { callsign: e.callsign, shot: 0, hit: 0, kill: 0, war: 0,
        peace: 0, help: 0, radio: 0, clearance_request: 0, clearance_granted: 0,
        authorized: 0, unauthorized: 0, responded: 0 };
      if (e.kind in b && e.kind !== "callsign")
        b[e.kind as keyof Omit<Behavior, "callsign">] += Number(e.detail?.count ?? 1);
      const action = String(e.detail?.action ?? "");
      if (action.endsWith("_autorizado")) b.authorized++;
      if (action.endsWith("_sem_autorizacao")) b.unauthorized++;
      if (action === "respondeu_atc") b.responded++;
      map.set(e.callsign, b);
    }
    return [...map.values()].sort((a, b) => a.callsign.localeCompare(b.callsign));
  }, [events]);

  // o que os pilotos mais procuram/usam (das sessões e eventos carregados)
  const usage = useMemo(() => {
    const top = (vals: string[]) => {
      const m = new Map<string, number>();
      for (const v of vals) if (v) m.set(v, (m.get(v) ?? 0) + 1);
      return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    };
    return {
      aircraft: top(sessions.map((s) => s.aircraft)),
      airports: top(sessions.map((s) => s.airport)),
      hours: top(sessions.map((s) => `${String(new Date(s.connectedAt).getHours()).padStart(2, "0")}h`)),
      features: top(sessions.flatMap((s) => {
        const c = s.config ?? {};
        return [
          s.weather?.live ? "clima real" : `clima simulado (${String((s.weather?.sim as { preset?: string } | null)?.preset ?? "custom")})`,
          c.arcade ? "arcade" : "realista",
          c.spawn === "runway" ? "nasce na pista" : "nasce no pátio",
          c.timeMode === "custom" ? "hora customizada" : "hora real",
          c.importedVisual ? "modelo GLB importado" : "modelo procedural",
        ];
      })),
      actions: top(events.map((e) => KIND_LABEL[e.kind] ?? e.kind)),
    };
  }, [sessions, events]);

  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ sessions, events }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "sbvs-log-pilotos.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const card = "rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-center";
  const th = "px-2 py-1.5 text-left text-[9px] font-bold tracking-widest text-slate-500";
  const td = "px-2 py-1.5 text-[11px] text-slate-300";

  return (
    <main className="min-h-screen bg-slate-950 text-slate-200">
      <header className="sticky top-0 z-10 border-b border-slate-800 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-3">
          <Link href="/"
            className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[10px] font-bold tracking-widest text-slate-300 transition hover:border-amber-500/60 hover:text-amber-300">
            <ArrowLeft size={12} /> HANGAR
          </Link>
          <h1 className="flex items-center gap-2 font-display text-sm font-black tracking-[0.25em] text-slate-100">
            <ScrollText size={16} className="text-amber-300" /> LOG DE PILOTOS E EVENTOS
          </h1>
          <span className="ml-auto flex gap-1.5">
            <button onClick={() => void load()}
              className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[10px] font-bold tracking-widest text-slate-300 hover:border-amber-500/60">
              <RefreshCw size={11} /> ATUALIZAR
            </button>
            <button onClick={exportJson}
              className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[10px] font-bold tracking-widest text-slate-300 hover:border-amber-500/60">
              <Download size={11} /> EXPORTAR
            </button>
          </span>
        </div>
      </header>

      <div className="mx-auto max-w-6xl space-y-5 px-4 py-5">
        {pending && (
          <p className="rounded border border-amber-800 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-300">
            Tabelas do log ainda não criadas no banco — aparecem sozinhas após o próximo deploy (drizzle push).
          </p>
        )}

        <div className="grid grid-cols-3 gap-2 md:grid-cols-6">
          {([["ONLINE AGORA", stats.online], ["SESSÕES", stats.total], ["TIROS", stats.shots],
            ["EXPLOSÕES", stats.explosions], ["CRASH/SPLASH", stats.crashes], ["KILLS", stats.kills]] as const).map(([l, v]) => (
            <div key={l} className={card}>
              <div className="font-display text-xl font-black text-amber-300">{v}</div>
              <div className="text-[9px] font-bold tracking-widest text-slate-500">{l}</div>
            </div>
          ))}
        </div>

        <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <h2 className="mb-2 font-display text-xs font-bold tracking-[0.25em] text-slate-400">SESSÕES DE PILOTOS</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse">
              <thead><tr>
                <th className={th}>PILOTO</th><th className={th}>AERONAVE</th><th className={th}>AEROPORTO</th>
                <th className={th}>IP</th><th className={th}>ENTROU</th><th className={th}>SAIU</th>
                <th className={th}>DURAÇÃO</th><th className={th}>CLIMA</th><th className={th}></th>
              </tr></thead>
              <tbody>
                {sessions.map((s) => (
                  <Fragment key={s.id}>
                    <tr className="border-t border-slate-800/70">
                      <td className={`${td} font-bold text-slate-100`}>
                        {isOpen(s) ? "🟢 " : ""}{s.callsign}
                      </td>
                      <td className={td}>{s.aircraft}</td>
                      <td className={td}>{s.airport}</td>
                      <td className={`${td} font-mono text-[10px]`}>{s.ip || "—"}</td>
                      <td className={td}>{fmtTime(s.connectedAt)}</td>
                      <td className={td}>{s.disconnectedAt ? fmtTime(s.disconnectedAt) : "voando"}</td>
                      <td className={td}>{formatDuration(sessionDurationSec(s, now))}</td>
                      <td className={td}>{weatherLabel(s.weather)}</td>
                      <td className={td}>
                        <button onClick={() => setOpenId(openId === s.id ? null : s.id)}
                          className="text-[9px] font-bold tracking-widest text-amber-300 hover:text-amber-200">
                          {openId === s.id ? "FECHAR ▴" : "DETALHES ▾"}
                        </button>
                      </td>
                    </tr>
                    {openId === s.id && (
                      <tr key={`${s.id}-d`} className="border-t border-slate-800/40 bg-slate-900/40">
                        <td colSpan={9} className="px-3 py-2">
                          <div className="grid gap-3 md:grid-cols-2">
                            <div>
                              <div className="mb-1 text-[9px] font-bold tracking-widest text-slate-500">CONFIGURAÇÃO DO VOO</div>
                              <pre className="overflow-x-auto text-[10px] leading-4 text-slate-400">{JSON.stringify(s.config, null, 1)}</pre>
                            </div>
                            <div>
                              <div className="mb-1 text-[9px] font-bold tracking-widest text-slate-500">CLIMA</div>
                              <pre className="overflow-x-auto text-[10px] leading-4 text-slate-400">{JSON.stringify(s.weather, null, 1)}</pre>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
                {!sessions.length && (
                  <tr><td colSpan={9} className={`${td} text-slate-500`}>Nenhuma sessão registrada ainda — entra num voo e ela aparece aqui.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <h2 className="mb-3 font-display text-xs font-bold tracking-[0.25em] text-slate-400">MAIS PROCURADOS / USADOS</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {([["AERONAVES", usage.aircraft], ["AEROPORTOS", usage.airports], ["HORÁRIOS", usage.hours],
              ["RECURSOS", usage.features], ["AÇÕES", usage.actions]] as const).map(([label, rows]) => (
              <div key={label}>
                <div className="mb-1.5 text-[9px] font-bold tracking-widest text-slate-500">{label}</div>
                <ul className="space-y-1">
                  {rows.map(([name, n]) => (
                    <li key={name} className="flex items-baseline justify-between gap-2 text-[11px]">
                      <span className="truncate text-slate-300">{name}</span>
                      <span className="font-mono font-bold text-amber-300">{n}</span>
                    </li>
                  ))}
                  {!rows.length && <li className="text-[11px] text-slate-600">—</li>}
                </ul>
              </div>
            ))}
          </div>
        </section>

        {warehouse && (
          <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <h2 className="mb-3 font-display text-xs font-bold tracking-[0.25em] text-slate-400">
              WAREHOUSE — AGREGADO DIÁRIO E DIMENSÕES
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse">
                <thead><tr>
                  <th className={th}>DIA</th><th className={th}>PILOTO</th><th className={th}>SESSÕES</th>
                  <th className={th}>TEMPO</th><th className={th}>VEL. MÁX</th><th className={th}>TIROS</th>
                  <th className={th}>KILLS/MORTES</th><th className={th}>DECOL./POUSO</th>
                  <th className={th}>ARREMETIDAS</th><th className={th}>SEM AUT.</th><th className={th}>RÁDIO</th>
                </tr></thead>
                <tbody>
                  {warehouse.agg.slice(0, 30).map((a, i) => (
                    <tr key={i} className="border-t border-slate-800/70">
                      <td className={td}>{String(a.day)}</td>
                      <td className={`${td} font-bold text-slate-100`}>{String(a.callsign)}</td>
                      <td className={td}>{String(a.sessions)}</td>
                      <td className={td}>{formatDuration(Number(a.durationSec))}</td>
                      <td className={td}>{Math.round(Number(a.maxSpeedKt))} kt</td>
                      <td className={td}>{String(a.shots)}</td>
                      <td className={td}>{String(a.kills)}/{String(a.deaths)}</td>
                      <td className={td}>{String(a.takeoffs)}/{String(a.landings)}</td>
                      <td className={td}>{String(a.goArounds)}</td>
                      <td className={`${td} ${Number(a.unauthorized) ? "font-bold text-red-400" : ""}`}>{String(a.unauthorized)}</td>
                      <td className={td}>{String(a.radioCalls)}</td>
                    </tr>
                  ))}
                  {!warehouse.agg.length && (
                    <tr><td colSpan={11} className={`${td} text-slate-500`}>Agregado ainda vazio — enche com as próximas sessões.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              {([["PILOTOS (dim)", warehouse.pilots, (r: Record<string, unknown>) =>
                  `${r.callsign} · ${r.sessions} sessões · ${formatDuration(Number(r.totalDurationSec))}`],
                ["AERONAVES (dim)", warehouse.aircraft, (r: Record<string, unknown>) =>
                  `${r.aircraft} · ${r.sessions} sessões · ${r.takeoffs} decol. · ${r.landings} pousos`],
                ["AEROPORTOS (dim)", warehouse.airports, (r: Record<string, unknown>) =>
                  `${r.airport} · ${r.sessions} sessões · ${r.takeoffs} decol. · ${r.landings} pousos · ${r.goArounds} arrem.`],
              ] as const).map(([label, rows, fmt]) => (
                <div key={label}>
                  <div className="mb-1.5 text-[9px] font-bold tracking-widest text-slate-500">{label}</div>
                  <ul className="space-y-1">
                    {rows.slice(0, 8).map((r, i) => (
                      <li key={i} className="truncate text-[11px] text-slate-300">{fmt(r)}</li>
                    ))}
                    {!rows.length && <li className="text-[11px] text-slate-600">—</li>}
                  </ul>
                </div>
              ))}
            </div>
            {!!warehouse.landings.length && (
              <p className="mt-3 text-[10px] leading-4 text-slate-500">
                Últimas tentativas de pouso: {warehouse.landings.slice(0, 8).map((l) =>
                  `${l.callsign} ${String(l.outcome).replaceAll("_", " ")} em ${l.airport}`
                  + (l.speedKt != null ? ` a ${Math.round(Number(l.speedKt))} kt` : "")).join(" · ")}
              </p>
            )}
          </section>
        )}

        <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <h2 className="mb-2 font-display text-xs font-bold tracking-[0.25em] text-slate-400">COMPORTAMENTO POR PILOTO</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse">
              <thead><tr>
                <th className={th}>PILOTO</th><th className={th}>TIROS</th><th className={th}>ACERTOS/KILLS</th>
                <th className={th}>GUERRA/PAZ</th><th className={th}>HELP</th><th className={th}>RÁDIO</th>
                <th className={th}>PEDIU AUT.</th><th className={th}>RECEBEU AUT.</th>
                <th className={th}>DECOL./POUSO AUT.</th><th className={th}>SEM AUT.</th><th className={th}>RESP. ATC</th>
              </tr></thead>
              <tbody>
                {behavior.map((b) => (
                  <tr key={b.callsign} className="border-t border-slate-800/70">
                    <td className={`${td} font-bold text-slate-100`}>{b.callsign}</td>
                    <td className={td}>{b.shot}</td><td className={td}>{b.hit}/{b.kill}</td>
                    <td className={td}>{b.war}/{b.peace}</td><td className={td}>{b.help}</td>
                    <td className={td}>{b.radio}</td><td className={td}>{b.clearance_request}</td>
                    <td className={td}>{b.clearance_granted}</td><td className={td}>{b.authorized}</td>
                    <td className={`${td} ${b.unauthorized ? "font-bold text-red-400" : ""}`}>{b.unauthorized}</td>
                    <td className={td}>{b.responded}</td>
                  </tr>
                ))}
                {!behavior.length && (
                  <tr><td colSpan={11} className={`${td} text-slate-500`}>Sem eventos de comportamento ainda.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 className="font-display text-xs font-bold tracking-[0.25em] text-slate-400">LINHA DO TEMPO</h2>
            <select value={kind} onChange={(e) => setKind(e.target.value)}
              className="ml-auto rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] font-bold text-amber-200 outline-none"
              aria-label="Filtrar por tipo de evento">
              <option value="">Todos os tipos</option>
              {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <input value={pilot} onChange={(e) => setPilot(e.target.value)} placeholder="CALLSIGN"
              className="w-32 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] font-bold uppercase text-amber-200 outline-none placeholder:text-slate-600"
              aria-label="Filtrar por piloto" />
          </div>
          <ul className="divide-y divide-slate-800/70">
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 py-1.5">
                <span className="font-mono text-[10px] text-slate-500">{fmtTime(e.createdAt)}</span>
                <span className="text-[11px] font-bold text-slate-200">{KIND_LABEL[e.kind] ?? e.kind}</span>
                <span className="text-[11px] font-bold text-amber-300">{e.callsign}</span>
                <span className="text-[10px] text-slate-500">{e.aircraft} · {e.airport}</span>
                <span className="text-[11px] text-slate-400">{detailText(e)}</span>
              </li>
            ))}
            {!events.length && <li className="py-2 text-[11px] text-slate-500">Nenhum evento com esse filtro.</li>}
          </ul>
        </section>
      </div>
    </main>
  );
}
