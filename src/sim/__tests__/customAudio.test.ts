import { describe, expect, test } from "bun:test";
import {
  base64ToBytes, bytesToBase64, clampSelection, encodeWav,
  renderLoopChannels, waveformPeaks, MAX_LOOP_SEC,
} from "../customAudio";
import { crossoverGains, crossoverScale, DEFAULT_AUDIO_LAB, normalizeAudioLab } from "../audioProfiles";

describe("corte de loop do laboratório", () => {
  test("seleção saneada: dentro da duração, mínimo e teto", () => {
    expect(clampSelection(-1, 99, 10)).toEqual({ start: 0, end: 10 });
    const tiny = clampSelection(5, 5.001, 10);
    expect(tiny.end - tiny.start).toBeCloseTo(0.05, 5);
    expect(clampSelection(0, 999, 999).end).toBe(MAX_LOOP_SEC);
  });
  test("crossfade assado encurta e emenda sem salto", () => {
    const sr = 1000;
    const ch = new Float32Array(4000).map((_, i) => Math.sin(i / 50));
    const [loop] = renderLoopChannels([ch], sr, 1, 3, 0.5);
    expect(loop.length).toBe(1500);
    // fim do loop perto do começo (emenda do crossfade)
    expect(Math.abs(loop[loop.length - 1] - loop[0])).toBeLessThan(0.2);
  });
  test("sem crossfade, corte é o trecho exato", () => {
    const ch = new Float32Array([0, 0.1, 0.2, 0.3, 0.4, 0.5]);
    const [loop] = renderLoopChannels([ch], 10, 0.1, 0.4, 0);
    [...loop].forEach((v, i) => expect(v).toBeCloseTo([0.1, 0.2, 0.3][i], 6));
  });
  test("waveform peaks por coluna", () => {
    const peaks = waveformPeaks([new Float32Array([0, 1, -1, 0.5])], 2);
    expect(peaks[0]).toEqual({ min: 0, max: 1 });
    expect(peaks[1]).toEqual({ min: -1, max: 0.5 });
  });
  test("WAV 16-bit com cabeçalho e base64 ida/volta", () => {
    const wav = encodeWav([new Float32Array([0, 0.5, -0.5])], 8000);
    const v = new DataView(wav);
    expect(String.fromCharCode(...new Uint8Array(wav, 0, 4))).toBe("RIFF");
    expect(v.getUint32(24, true)).toBe(8000);
    expect(wav.byteLength).toBe(44 + 3 * 2);
    const bytes = new Uint8Array(wav);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });
});

describe("crossover procedural x arquivo", () => {
  test("extremos e meio equal-power", () => {
    expect(crossoverGains(0)).toEqual({ procedural: 1, sample: 0 });
    expect(crossoverGains(1).procedural).toBeCloseTo(0, 9);
    expect(crossoverGains(1).sample).toBe(1);
    const mid = crossoverGains(0.5);
    expect(mid.procedural ** 2 + mid.sample ** 2).toBeCloseTo(1, 9);
  });
  test("no padrão, escala é o comportamento histórico", () => {
    for (const ch of ["engine", "wind", "rain"] as const) {
      const hist = ch === "engine" ? 0.38 : ch === "wind" ? 0.55 : 0.4;
      const s = crossoverScale(DEFAULT_AUDIO_LAB.sampleMix[ch], DEFAULT_AUDIO_LAB.sampleMix[ch], hist);
      expect(s.procedural).toBeCloseTo(hist, 9);
      expect(s.sample).toBeCloseTo(1, 9);
    }
  });
  test("0 = só procedural natural; 1 = só arquivo", () => {
    expect(crossoverScale(0, 0.72, 0.38)).toEqual({ procedural: 1, sample: 0 });
    const full = crossoverScale(1, 0.72, 0.38);
    expect(full.procedural).toBeCloseTo(0, 9);
    expect(full.sample).toBeGreaterThan(1);
  });
  test("config antiga sem sampleMix/impact ganha padrão", () => {
    const cfg = normalizeAudioLab({ volume: { engine: 1 } });
    expect(cfg.sampleMix).toEqual(DEFAULT_AUDIO_LAB.sampleMix);
    expect(cfg.volume.impact).toBe(1);
    expect(normalizeAudioLab({ sampleMix: { wind: 9 } }).sampleMix.wind).toBe(1);
  });
});
