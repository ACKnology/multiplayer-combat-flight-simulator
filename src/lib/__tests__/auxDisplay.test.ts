import { describe, expect, test } from "bun:test";
import {
  auxCodeFromBytes, buildAuxState, formatAuxCode, isValidAuxCode,
  normalizeAuxCode, sanitizeAuxCommand, sanitizeAuxPermissions,
} from "../auxDisplay";

describe("código de pareamento", () => {
  test("8 caracteres sem ambíguos, formato XXXX-XXXX", () => {
    const code = auxCodeFromBytes(new Uint8Array([0, 5, 9, 13, 17, 21, 25, 29, 33]));
    expect(code).toHaveLength(8);
    expect(isValidAuxCode(code)).toBe(true);
    expect(formatAuxCode(code)).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(normalizeAuxCode(formatAuxCode(code).toLowerCase())).toBe(code);
  });
  test("recusa curto/com 0/O/1/I/L", () => {
    expect(isValidAuxCode("ABC-123")).toBe(false);
    expect(isValidAuxCode("ABCD-0000")).toBe(false);
    expect(isValidAuxCode("ABCI-L234")).toBe(false);
  });
});

describe("permissões e lista branca de comandos", () => {
  const viewOnly = sanitizeAuxPermissions({});
  const full = sanitizeAuxPermissions({ weapon: true, autopilot: true });

  test("padrão é só ver", () => {
    expect(viewOnly).toEqual({ view: true, weapon: false, autopilot: false });
  });
  test("só ver não seleciona armamento nem autopilot", () => {
    expect(sanitizeAuxCommand("weapon", { weapon: "bomb" }, viewOnly)).toHaveProperty("error");
    expect(sanitizeAuxCommand("autopilot", { on: true, headingDeg: 90 }, viewOnly)).toHaveProperty("error");
  });
  test("ninguém pilota/dispara pelo display, nem com todas as permissões", () => {
    for (const action of ["stick", "throttle", "engine", "brake", "fire", "fire_once", "gear", "respawn", "war"]) {
      expect(sanitizeAuxCommand(action, {}, full)).toHaveProperty("error");
    }
  });
  test("armamento válido só da lista; autopilot com limites", () => {
    expect(sanitizeAuxCommand("weapon", { weapon: "missileIR" }, full))
      .toEqual({ action: "weapon", args: { weapon: "missileIR" } });
    expect(sanitizeAuxCommand("weapon", { weapon: "nuclear" }, full)).toHaveProperty("error");
    expect(sanitizeAuxCommand("autopilot",
      { on: true, headingDeg: 720, altitudeFt: 999999, speedKt: 5 }, full))
      .toEqual({ action: "autopilot", args: { on: true, headingDeg: 359.9, altitudeFt: 60000, speedKt: 40 } });
    expect(sanitizeAuxCommand("autopilot", { on: false }, full))
      .toEqual({ action: "autopilot", args: { on: false } });
  });
});

describe("estado enxuto", () => {
  test("telemetria/armas/radar/mapa a partir do mcpState", () => {
    const state = buildAuxState({
      ready: true,
      aircraft: {
        callsign: "CHRIS1", spec: { name: "F-16" }, lat: -22.91, lon: -43.16,
        autopilot: { on: true, headingDeg: 90, altitudeFt: 5000, speedKt: 250 },
        control: { paused: false, latched: [] },
        telemetry: {
          ias: 240, speedKt: 255, mach: 0.4, altFt: 5000, aglFt: 4800, vsFpm: 0,
          headingDeg: 90, pitchDeg: 2, rollDeg: -5, throttle: 0.6, rpm: 85,
          engineOn: true, fuelPct: 72, fuelKg: 2100, gear: false, gearPos: 0,
          flaps: 0, gForce: 1, qnhSet: 1013, hp: 100, hpMax: 100, wx: { wind: "120°/8kt" },
        },
      },
      war: {
        declared: false, weapon: "missileIR",
        ammo: { cannon: 500, bomb: 2, missileIR: 4, missileRAD: 2 },
        countermeasures: { flare: 30, chaff: 30 }, lock: null, threat: null,
      },
      airport: { icao: "SBRJ" },
      radar: {
        self: { x: 0, z: 0, hdg: 90 },
        contacts: [{ id: "a", x: 1852, z: -1852, altFt: 6000, gsKt: 200, hdg: 180, callsign: "AZU1", type: "A320", kind: "traffic" }],
      },
      map: {
        self: { lat: -22.91, lon: -43.16, hdg: 90 }, trail: [], adsb: [], traffic: [], players: [],
        runways: [], icao: "SBRJ",
      },
    }, { callsign: "", aircraft: "", airport: "" });
    expect(state.inFlight).toBe(true);
    expect(state.telemetry?.fuelPct).toBe(72);
    expect(state.weapons?.selected).toBe("missileIR");
    expect(state.autopilot?.on).toBe(true);
    expect(state.radar?.contacts[0]).toMatchObject({ dxNm: 1, dyNm: 1, callsign: "AZU1" });
    expect(state.map?.icao).toBe("SBRJ");
  });
  test("sem voo: estado vazio, sem quebrar", () => {
    const state = buildAuxState(null, { callsign: "X", aircraft: "Y", airport: "SBRJ" });
    expect(state.inFlight).toBe(false);
    expect(state.telemetry).toBeNull();
  });
});
