import { describe, expect, test } from "bun:test";
import { parseMcpWeather, applySimPreset } from "../climate";
import { parseInjectFailure, injectFailure, clearFailures, failureFactors, type FailureState } from "../failures";
import { createMcpArbitration, decideMcpCommand, localOverride, pauseMcp } from "../mcpArbitration";
import { MCP_TOOLS } from "../../lib/mcpRelayTools";

const current = applySimPreset("limpo");

describe("set_weather parse", () => {
  test("preset + parcial", () => {
    const r = parseMcpWeather({ preset: "storm", windKt: 30 }, current);
    expect(r.errors).toEqual([]);
    expect(r.settings?.windKt).toBe(30);
    expect(r.live).toBe(false);
  });
  test("parcial edita o atual, umidade explícita", () => {
    const r = parseMcpWeather({ humidityPct: 33, cloudBaseFt: 2000 }, current);
    expect(r.errors).toEqual([]);
    expect(r.settings?.humidity).toBe(33);
    expect(Math.round(r.settings!.cloudBaseM)).toBe(610);
  });
  test("fora de faixa e campo desconhecido = erro claro", () => {
    expect(parseMcpWeather({ windKt: 999 }, current).errors.length).toBeGreaterThan(0);
    expect(parseMcpWeather({ vento: 10 }, current).errors.length).toBeGreaterThan(0);
  });
  test("live conflita com manual; live sozinho ok", () => {
    expect(parseMcpWeather({ live: true, windKt: 10 }, current).errors.length).toBeGreaterThan(0);
    expect(parseMcpWeather({ live: true }, current).live).toBe(true);
  });
  test("precipType neve zera chuva", () => {
    const r = parseMcpWeather({ precipType: "snow", precipIntensity: 0.5 }, current);
    expect(r.settings?.rainMmH).toBe(0);
    expect(r.settings?.snowCmH).toBe(3);
  });
});

describe("defeitos injetados", () => {
  test("parse + fatores + limpar um/todos", () => {
    expect("error" in parseInjectFailure({ kind: "engine", intensity: 0.5 })).toBe(false);
    const st: FailureState = {};
    injectFailure(st, "engine", 0.5, 1000);
    injectFailure(st, "gear_jammed", 1, 2000);
    const f = failureFactors(st);
    expect(f.thrust).toBeCloseTo(0.5);
    expect(f.gearJammed).toBe(true);
    expect(clearFailures(st, "engine")).toEqual(["engine"]);
    expect(clearFailures(st)).toEqual(["gear_jammed"]);
  });
  test("kind/intensidade inválidos", () => {
    expect("error" in parseInjectFailure({ kind: "asa" })).toBe(true);
    expect("error" in parseInjectFailure({ kind: "engine", intensity: 2 })).toBe(true);
  });
});

describe("arbitragem clima/defeitos/tráfego", () => {
  test("local trava clima; F8 pausa comando, speak segue", () => {
    const arb = createMcpArbitration();
    expect(decideMcpCommand(arb, "weather", undefined, 1000).allowed).toBe(true);
    localOverride(arb, ["weather"], 2000);
    expect(decideMcpCommand(arb, "weather", undefined, 3000).allowed).toBe(false);
    expect(decideMcpCommand(arb, "inject_failure", undefined, 3000).allowed).toBe(true);
    pauseMcp(arb, 3500);
    expect(decideMcpCommand(arb, "spawn_npc", undefined, 4000).allowed).toBe(false);
    expect(decideMcpCommand(arb, "speak", undefined, 4000).allowed).toBe(true);
  });
});

describe("catálogo MCP", () => {
  test("ferramentas novas presentes e mapeadas", () => {
    const names = MCP_TOOLS.map((t) => t.name);
    for (const n of ["set_weather", "get_failures", "inject_failure", "clear_failures", "spawn_npc", "command_npc", "remove_npc", "speak"]) {
      expect(names).toContain(n);
    }
    const sw = MCP_TOOLS.find((t) => t.name === "set_weather")!;
    expect(sw.commands({ windKt: 10 })[0].action).toBe("weather");
  });
});
