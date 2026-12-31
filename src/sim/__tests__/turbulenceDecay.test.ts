import { describe, expect, test } from "bun:test";
import { regionalTurbFactor, groundTurbFactor, cbStressRate } from "../envDamage";

describe("turbulência realista (Chris, 31/12/2026)", () => {
  test("regional cheia na camada limite, ~zero a 35–40 mil pés", () => {
    expect(regionalTurbFactor(0)).toBe(1);
    expect(regionalTurbFactor(900)).toBe(1);
    expect(regionalTurbFactor(2500)).toBeLessThan(0.4);
    expect(regionalTurbFactor(4500)).toBeLessThan(0.12);
    // 35 mil pés ≈ 10.668 m; 40 mil ≈ 12.192 m: sem piso eterno
    expect(regionalTurbFactor(10668)).toBeLessThan(0.01);
    expect(regionalTurbFactor(12192)).toBeLessThan(0.005);
  });
  test("parada no solo = zero; rolando pequeno; no ar cheio", () => {
    expect(groundTurbFactor(true, 0)).toBe(0);
    expect(groundTurbFactor(true, 2)).toBe(0);
    expect(groundTurbFactor(true, 30)).toBeCloseTo(0.15);
    expect(groundTurbFactor(false, 0)).toBe(1);
  });
  test("dano de CB: núcleo cobra perceptível, borda quase nada", () => {
    expect(cbStressRate(0.3, 0.2)).toBe(0);
    expect(cbStressRate(0.6, 0.5)).toBeGreaterThan(0.001);
    // núcleo 20 s a speedK=1: asa perde >15%, sem morte instantânea
    const core20s = cbStressRate(1, 1) * 20;
    expect(core20s).toBeGreaterThan(0.15);
    expect(core20s).toBeLessThan(0.4);
  });
});
