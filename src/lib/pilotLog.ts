// Helpers puros do log de pilotos (janela /pilotos + testes).
export interface PilotSessionRow {
  id: number;
  playerId: string;
  callsign: string;
  aircraft: string;
  airport: string;
  ip: string;
  config: Record<string, unknown>;
  weather: Record<string, unknown>;
  connectedAt: string;
  lastSeenAt: string;
  disconnectedAt: string | null;
  durationSec: number | null;
}

export function formatDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return "—";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(r).padStart(2, "0")}s`;
  return `${r}s`;
}

/** Duração exibida: gravada ao sair; aberta = até agora (relógio do cliente). */
export function sessionDurationSec(row: PilotSessionRow, nowMs: number): number | null {
  if (row.durationSec != null) return row.durationSec;
  const start = Date.parse(row.connectedAt);
  if (!Number.isFinite(start)) return null;
  const end = row.disconnectedAt ? Date.parse(row.disconnectedAt) : nowMs;
  return Math.max(0, Math.round((end - start) / 1000));
}

export function weatherLabel(weather: Record<string, unknown>): string {
  if (!weather || weather.live === true) return "Real (ao vivo)";
  const sim = (weather.sim ?? {}) as Record<string, unknown>;
  const preset = typeof sim.preset === "string" && sim.preset ? sim.preset : "custom";
  return `Simulado · ${preset}`;
}

export function isOpen(row: PilotSessionRow): boolean {
  return !row.disconnectedAt;
}
