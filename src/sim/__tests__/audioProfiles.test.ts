import { describe, expect, test } from "bun:test";
import {
  DEFAULT_AUDIO_LAB, defaultProfileFor, normalizeAudioLab, profileForAircraft,
} from "../audioProfiles";
import { regimeWeights } from "../soundField";

const spec = (p: Record<string, unknown>) => p as never;

describe("perfis de som por aeronave", () => {
  test("padrão por modelo/turbina", () => {
    expect(defaultProfileFor(spec({ id: "f16", afterburner: true, propeller: false, mass: 12000 }))).toBe("fighter");
    expect(defaultProfileFor(spec({ id: "a10", afterburner: false, propeller: false, mass: 14000 }))).toBe("attack");
    expect(defaultProfileFor(spec({ id: "b737", afterburner: false, propeller: false, mass: 60000 }))).toBe("airliner");
    expect(defaultProfileFor(spec({ id: "c172", afterburner: false, propeller: true, mass: 1000 }))).toBe("piston");
    expect(defaultProfileFor(spec({ id: "atr72", afterburner: false, propeller: true, mass: 22000 }))).toBe("turboprop");
  });
  test("troca manual do laboratório vence o padrão", () => {
    const cfg = normalizeAudioLab({ profileByAircraft: { c172: "turboprop", x: "bogus" } });
    expect(profileForAircraft(cfg, spec({ id: "c172", propeller: true, mass: 1000 })).id).toBe("turboprop");
    expect(cfg.profileByAircraft.x).toBeUndefined();
  });
  test("normalize clampa volumes/pitch/crossfade", () => {
    const cfg = normalizeAudioLab({ master: 99, crossfade: 0, volume: { engine: -1 }, pitch: { wind: 9 } });
    expect(cfg.master).toBe(1.5);
    expect(cfg.crossfade).toBe(0.2);
    expect(cfg.volume.engine).toBe(0);
    expect(cfg.pitch.wind).toBe(1.4);
    expect(normalizeAudioLab(null)).toEqual(DEFAULT_AUDIO_LAB);
  });
  test("crossfade largo mistura antes; estreito, depois", () => {
    const wide = regimeWeights(0.45, false, true, 2);
    const narrow = regimeWeights(0.45, false, true, 0.2);
    expect(wide.military).toBeGreaterThan(narrow.military);
    const def = regimeWeights(0.6, false, true);
    expect(def.military).toBeCloseTo(0.5, 5);
  });
});
