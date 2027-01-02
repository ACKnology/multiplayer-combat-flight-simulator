import { describe, expect, test } from "bun:test";
import { formatDuration, sessionDurationSec, weatherLabel, type PilotSessionRow } from "../pilotLog";

const row = (p: Partial<PilotSessionRow>): PilotSessionRow => ({
  id: 1, playerId: "x", callsign: "CHRIS", aircraft: "f16", airport: "SBRJ",
  ip: "203.0.113.7", config: {}, weather: { live: true },
  connectedAt: "2027-01-02T03:00:00.000Z", lastSeenAt: "2027-01-02T03:10:00.000Z",
  disconnectedAt: null, durationSec: null, ...p,
});

describe("log de pilotos", () => {
  test("duração formatada", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(125)).toBe("2m 05s");
    expect(formatDuration(3725)).toBe("1h 02m");
    expect(formatDuration(null)).toBe("—");
  });
  test("sessão aberta conta até agora; fechada usa a gravada", () => {
    const now = Date.parse("2027-01-02T03:30:00.000Z");
    expect(sessionDurationSec(row({}), now)).toBe(1800);
    expect(sessionDurationSec(row({ durationSec: 600, disconnectedAt: "2027-01-02T03:10:00.000Z" }), now)).toBe(600);
  });
  test("clima real × simulado com preset", () => {
    expect(weatherLabel({ live: true })).toContain("Real");
    expect(weatherLabel({ live: false, sim: { preset: "tempestade" } })).toBe("Simulado · tempestade");
    expect(weatherLabel({ live: false })).toBe("Simulado · custom");
  });
});
