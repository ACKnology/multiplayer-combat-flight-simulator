import { describe, expect, test } from "bun:test";
import {
  apronFloodlights, floodlightAim, floodlightPoolRadiusM, TERMINAL,
} from "../apronFloodlights";

describe("refletores do pátio", () => {
  test("são quatro, altos, sobre o saguão", () => {
    const lights = apronFloodlights();
    expect(lights).toHaveLength(4);
    for (const f of lights) {
      expect(Math.abs(f.head.a - TERMINAL.a)).toBeLessThan(TERMINAL.w / 2);
      expect(Math.abs(f.head.o - TERMINAL.o)).toBeLessThan(TERMINAL.d / 2);
      expect(f.head.h).toBeGreaterThan(TERMINAL.h + 10); // mastro alto
    }
  });
  test("apontados para o pátio, nunca para a pista", () => {
    for (const f of apronFloodlights()) {
      const aim = floodlightAim(f);
      expect(aim.do).toBeLessThan(0); // do terminal em direção ao pátio
      expect(aim.dh).toBeLessThan(0); // feixe desce
      // alvo no pátio (o≈38), longe da pista (o bem negativo)
      expect(f.target.o).toBeGreaterThan(0);
      expect(f.target.o).toBeLessThan(90);
      // poça não alcança a pista: borda mais próxima ainda no pátio
      expect(f.target.o - floodlightPoolRadiusM(f)).toBeGreaterThan(-60);
    }
  });
  test("cones cobrem o pátio sem buraco grande", () => {
    const lights = apronFloodlights();
    const pools = lights.map((f) => ({
      a: f.target.a, r: floodlightPoolRadiusM(f),
    })).sort((x, y) => x.a - y.a);
    for (let i = 1; i < pools.length; i++) {
      const gap = pools[i].a - pools[i - 1].a;
      expect(gap).toBeLessThan(pools[i].r + pools[i - 1].r); // poças se tocam
    }
  });
});
