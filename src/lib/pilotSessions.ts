// Gravação do log de pilotos no Postgres (tabela pilot_sessions).
// Tudo tolerante a falha: se a tabela ainda não existir (deploy antes do
// drizzle push) ou o banco falhar, o jogo segue — log nunca derruba voo.
import { db } from "@/db";
import { pilotSessions } from "@/db/schema";
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";

const clean = (v: unknown, max = 4096): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  try {
    const s = JSON.stringify(v);
    return s.length <= max ? (JSON.parse(s) as Record<string, unknown>) : { truncated: true };
  } catch { return {}; }
};

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim()
    || req.headers.get("x-real-ip") || "";
}

/** Abre a sessão na 1ª sincronização e mantém last_seen (no máx. 1×/10 s). */
export async function recordPilotSession(args: {
  playerId: string; callsign: string; aircraft: string; airport: string;
  ip: string; session?: { config?: unknown; weather?: unknown } | null;
  speedKt?: number;
}): Promise<void> {
  try {
    const now = new Date();
    const open = await db.select({ id: pilotSessions.id, lastSeenAt: pilotSessions.lastSeenAt })
      .from(pilotSessions)
      .where(and(eq(pilotSessions.playerId, args.playerId), isNull(pilotSessions.disconnectedAt)))
      .orderBy(desc(pilotSessions.id)).limit(1);
    if (open.length) {
      if (now.getTime() - new Date(open[0].lastSeenAt).getTime() >= 10_000) {
        const kt = Math.max(0, Math.min(2000, args.speedKt ?? 0));
        await db.update(pilotSessions).set({
          lastSeenAt: now,
          maxSpeedKt: sql`GREATEST(${pilotSessions.maxSpeedKt}, ${kt})`,
          speedSamples: sql`${pilotSessions.speedSamples} + 1`,
          speedSumKt: sql`${pilotSessions.speedSumKt} + ${kt}`,
        }).where(eq(pilotSessions.id, open[0].id));
        if (kt > 0) void bumpAgg(args.callsign, "sessions", 0, kt).catch(() => undefined);
      }
      return;
    }
    await db.insert(pilotSessions).values({
      playerId: args.playerId, callsign: args.callsign, aircraft: args.aircraft,
      airport: args.airport, ip: args.ip.slice(0, 64),
      config: clean(args.session?.config), weather: clean(args.session?.weather),
      connectedAt: now, lastSeenAt: now,
    });
    void touchDims(args.callsign, args.aircraft, args.airport).catch(() => undefined);
    void recordSimEvents([{ kind: "connect", playerId: args.playerId, callsign: args.callsign,
      aircraft: args.aircraft, airport: args.airport, detail: { ip: args.ip } }]);
  } catch { /* tabela ausente/banco fora: log é opcional, voo não */ }
}

/** Fecha a sessão aberta do piloto (saída limpa via DELETE /api/players). */
export async function closePilotSession(playerId: string): Promise<void> {
  try {
    const open = await db.select().from(pilotSessions)
      .where(and(eq(pilotSessions.playerId, playerId), isNull(pilotSessions.disconnectedAt)))
      .orderBy(desc(pilotSessions.id)).limit(1);
    await db.update(pilotSessions).set({
      disconnectedAt: new Date(),
      durationSec: sql`GREATEST(0, EXTRACT(EPOCH FROM (now() - ${pilotSessions.connectedAt}))::int)`,
    }).where(and(eq(pilotSessions.playerId, playerId), isNull(pilotSessions.disconnectedAt)));
    if (open.length) {
      const dur = Math.max(0, Math.round((Date.now() - new Date(open[0].connectedAt).getTime()) / 1000));
      void bumpAgg(open[0].callsign, "durationSec", dur).catch(() => undefined);
      void db.update(dimPilot)
        .set({ totalDurationSec: sql`${dimPilot.totalDurationSec} + ${dur}` })
        .where(eq(dimPilot.callsign, open[0].callsign)).catch(() => undefined);
    }
    if (open.length) void recordSimEvents([{ kind: "disconnect", playerId,
      callsign: open[0].callsign, aircraft: open[0].aircraft, airport: open[0].airport,
      detail: { durationSec: Math.max(0, Math.round((Date.now() - new Date(open[0].connectedAt).getTime()) / 1000)) } }]);
  } catch { /* idem */ }
}

/** Fecha sessões abandonadas (aba fechada sem DELETE): saiu = último sinal. */
export async function closeStalePilotSessions(): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - 45_000);
    await db.update(pilotSessions).set({
      disconnectedAt: pilotSessions.lastSeenAt,
      durationSec: sql`GREATEST(0, EXTRACT(EPOCH FROM (${pilotSessions.lastSeenAt} - ${pilotSessions.connectedAt}))::int)`,
    }).where(and(isNull(pilotSessions.disconnectedAt), lt(pilotSessions.lastSeenAt, cutoff)));
  } catch { /* idem */ }
}

export async function listPilotSessions(limit = 200) {
  await closeStalePilotSessions();
  return db.select().from(pilotSessions)
    .orderBy(desc(pilotSessions.connectedAt))
    .limit(Math.min(500, Math.max(1, limit)));
}

import { simEvents } from "@/db/schema";

export const SIM_EVENT_KINDS = ["connect", "disconnect", "shot", "hit", "explosion", "crash", "splash", "kill", "death", "war", "peace", "help", "radio", "clearance_request", "clearance_granted", "protocol", "landing_attempt"] as const;
export type SimEventKind = (typeof SIM_EVENT_KINDS)[number];

export async function recordSimEvents(rows: {
  kind: string; playerId: string; callsign: string; aircraft: string; airport: string;
  detail?: unknown;
}[]): Promise<void> {
  const valid = rows.filter((r) => (SIM_EVENT_KINDS as readonly string[]).includes(r.kind)).slice(0, 60);
  if (!valid.length) return;
  try {
    await db.insert(simEvents).values(valid.map((r) => ({
      kind: r.kind, playerId: r.playerId.slice(0, 64), callsign: r.callsign.slice(0, 24),
      aircraft: r.aircraft.slice(0, 24), airport: r.airport.slice(0, 8),
      detail: clean(r.detail, 2048),
    })));
    await maintainWarehouse(valid);
  } catch { /* tabela ausente: dashboard espera, voo não */ }
}

/** Retenção: eventos 30 dias, sessões encerradas 90 dias (poda ocasional). */
export async function prunePilotLog(): Promise<void> {
  try {
    await db.delete(simEvents).where(lt(simEvents.createdAt, new Date(Date.now() - 30 * 86400_000)));
    await db.delete(pilotSessions).where(and(
      lt(pilotSessions.connectedAt, new Date(Date.now() - 90 * 86400_000)),
      lt(pilotSessions.lastSeenAt, new Date(Date.now() - 90 * 86400_000)),
    ));
  } catch { /* idem */ }
}

export async function listSimEvents(limit = 300, kind?: string, callsign?: string) {
  const where = and(
    kind && (SIM_EVENT_KINDS as readonly string[]).includes(kind) ? eq(simEvents.kind, kind) : undefined,
    callsign ? eq(simEvents.callsign, callsign.slice(0, 24)) : undefined,
  );
  return db.select().from(simEvents).where(where)
    .orderBy(desc(simEvents.id))
    .limit(Math.min(1000, Math.max(1, limit)));
}

// ---------------------------------------------------------------------------
// Warehouse leve: dimensões + agregado diário mantidos incrementalmente na
// escrita (lote assíncrono, fora do frame). Leitura do dashboard = agregado.
// ---------------------------------------------------------------------------
import { aggPilotDaily, dimAircraft, dimAirport, dimPilot, factLandingAttempt } from "@/db/schema";

const dayUtc = () => new Date().toISOString().slice(0, 10);

type AggCol = "sessions" | "durationSec" | "shots" | "hits" | "kills" | "deaths"
  | "crashes" | "explosions" | "takeoffs" | "landings" | "goArounds"
  | "unauthorized" | "radioCalls";

async function bumpAgg(callsign: string, col: AggCol, by = 1, maxSpeedKt = 0): Promise<void> {
  if (!callsign) return;
  const day = dayUtc();
  await db.insert(aggPilotDaily)
    .values({ day, callsign, [col]: by, maxSpeedKt })
    .onConflictDoUpdate({
      target: [aggPilotDaily.day, aggPilotDaily.callsign],
      set: {
        [col]: sql`${aggPilotDaily[col]} + ${by}`,
        ...(maxSpeedKt > 0
          ? { maxSpeedKt: sql`GREATEST(${aggPilotDaily.maxSpeedKt}, ${maxSpeedKt})` } : {}),
      },
    });
}

async function touchDims(callsign: string, aircraft: string, airport: string): Promise<void> {
  const now = new Date();
  await Promise.all([
    db.insert(dimPilot).values({ callsign, sessions: 1 })
      .onConflictDoUpdate({ target: dimPilot.callsign,
        set: { lastSeenAt: now, sessions: sql`${dimPilot.sessions} + 1` } }),
    aircraft ? db.insert(dimAircraft).values({ aircraft, sessions: 1 })
      .onConflictDoUpdate({ target: dimAircraft.aircraft,
        set: { lastSeenAt: now, sessions: sql`${dimAircraft.sessions} + 1` } }) : Promise.resolve(),
    airport ? db.insert(dimAirport).values({ airport, sessions: 1 })
      .onConflictDoUpdate({ target: dimAirport.airport,
        set: { lastSeenAt: now, sessions: sql`${dimAirport.sessions} + 1` } }) : Promise.resolve(),
  ]);
  await bumpAgg(callsign, "sessions");
}

const EVENT_AGG: Record<string, AggCol> = {
  shot: "shots", hit: "hits", kill: "kills", death: "deaths",
  crash: "crashes", splash: "crashes", explosion: "explosions",
  radio: "radioCalls", help: "radioCalls", clearance_request: "radioCalls",
};

async function maintainWarehouse(rows: {
  kind: string; playerId: string; callsign: string; aircraft: string; airport: string;
  detail?: unknown;
}[]): Promise<void> {
  for (const r of rows) {
    const d = (r.detail ?? {}) as Record<string, unknown>;
    const col = EVENT_AGG[r.kind];
    if (col) await bumpAgg(r.callsign, col, r.kind === "shot" ? Math.max(1, Number(d.count) || 1) : 1);
    if (r.kind === "protocol") {
      const action = String(d.action ?? "");
      if (action.startsWith("decolou")) {
        await bumpAgg(r.callsign, "takeoffs");
        if (r.aircraft) await db.update(dimAircraft)
          .set({ takeoffs: sql`${dimAircraft.takeoffs} + 1` })
          .where(eq(dimAircraft.aircraft, r.aircraft));
        if (r.airport) await db.update(dimAirport)
          .set({ takeoffs: sql`${dimAirport.takeoffs} + 1` })
          .where(eq(dimAirport.airport, r.airport));
      }
      if (action.startsWith("pousou")) await bumpAgg(r.callsign, "landings");
      if (action.endsWith("_sem_autorizacao")) await bumpAgg(r.callsign, "unauthorized");
    }
    if (r.kind === "landing_attempt") {
      const outcome = String(d.outcome ?? "touchdown");
      await db.insert(factLandingAttempt).values({
        playerId: r.playerId.slice(0, 64), callsign: r.callsign, aircraft: r.aircraft,
        airport: r.airport, outcome: outcome.slice(0, 16),
        speedKt: Number.isFinite(Number(d.speedKt)) ? Number(d.speedKt) : null,
        vsFpm: Number.isFinite(Number(d.vsFpm)) ? Number(d.vsFpm) : null,
        authorized: typeof d.authorized === "boolean" ? d.authorized : null,
      });
      if (outcome === "go_around") {
        await bumpAgg(r.callsign, "goArounds");
        if (r.airport) await db.update(dimAirport)
          .set({ goArounds: sql`${dimAirport.goArounds} + 1` })
          .where(eq(dimAirport.airport, r.airport));
      }
      if (outcome === "success") {
        if (r.aircraft) await db.update(dimAircraft)
          .set({ landings: sql`${dimAircraft.landings} + 1` })
          .where(eq(dimAircraft.aircraft, r.aircraft));
        if (r.airport) await db.update(dimAirport)
          .set({ landings: sql`${dimAirport.landings} + 1` })
          .where(eq(dimAirport.airport, r.airport));
      }
    }
  }
}

export async function listWarehouse() {
  const [agg, pilots, aircraft, airports, landings] = await Promise.all([
    db.select().from(aggPilotDaily).orderBy(desc(aggPilotDaily.day)).limit(200),
    db.select().from(dimPilot).orderBy(desc(dimPilot.sessions)).limit(50),
    db.select().from(dimAircraft).orderBy(desc(dimAircraft.sessions)).limit(50),
    db.select().from(dimAirport).orderBy(desc(dimAirport.sessions)).limit(50),
    db.select().from(factLandingAttempt).orderBy(desc(factLandingAttempt.id)).limit(100),
  ]);
  return { agg, pilots, aircraft, airports, landings };
}
