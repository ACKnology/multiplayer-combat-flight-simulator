import { describe, expect, test } from "bun:test";
import {
  noteListContact, pruneListIndex, type AdsbListIndex,
} from "../adsbListIndex";

describe("índice da lista ADS-B próxima (separado dos 500 km do mapa)", () => {
  test("dentro do raio entra, fora sai — lista nunca carrega o alcance inteiro", () => {
    const idx: AdsbListIndex = new Map();
    expect(noteListContact(idx, "perto", 30, 56, false, 1000)).toBe(true);
    expect(noteListContact(idx, "longe", 400, 56, false, 1000)).toBe(false);
    expect([...idx.keys()]).toEqual(["perto"]);
    // afastou além do raio no fix seguinte: sai do índice
    expect(noteListContact(idx, "perto", 80, 56, false, 5000)).toBe(false);
    expect(idx.size).toBe(0);
  });

  test("acompanhado/marcado fica mesmo fora do raio", () => {
    const idx: AdsbListIndex = new Map();
    expect(noteListContact(idx, "marcado", 480, 56, true, 1000)).toBe(true);
    expect(idx.has("marcado")).toBe(true);
  });

  test("raio configurável maior admite mais, sem tocar no mapa", () => {
    const idx: AdsbListIndex = new Map();
    expect(noteListContact(idx, "medio", 120, 56, false, 0)).toBe(false);
    expect(noteListContact(idx, "medio", 120, 200, false, 4000)).toBe(true);
  });

  test("poda remove quem sumiu do feed, protegido permanece", () => {
    const idx: AdsbListIndex = new Map();
    noteListContact(idx, "sumiu", 20, 56, false, 0);
    noteListContact(idx, "marcado", 20, 56, true, 0);
    noteListContact(idx, "fresco", 20, 56, false, 80_000);
    pruneListIndex(idx, 100_000, new Set(["marcado"]));
    expect([...idx.keys()].sort()).toEqual(["fresco", "marcado"]);
  });
});
