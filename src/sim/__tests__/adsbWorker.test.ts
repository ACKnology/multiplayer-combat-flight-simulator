// Ordenação por distância do carregamento paralelo do ADS-B: a mesma
// conta roda na Web Worker (fetch+parse+sort fora da janela) e no
// fallback da thread principal — perto primeiro p/ o teto de modelos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sortByDistance } from "../adsbWorker";

test("sortByDistance: perto primeiro, sem mutar a lista original", () => {
  const list = [
    { hex: "longe", lat: -20, lon: -43 },
    { hex: "perto", lat: -22.9, lon: -43.2 },
    { hex: "medio", lat: -22, lon: -43.2 },
  ];
  const out = sortByDistance(list, -22.91, -43.16);
  assert.deepEqual(out.map((a) => a.hex), ["perto", "medio", "longe"]);
  assert.equal(list[0].hex, "longe");
});

test("sortByDistance: longitude pesa pelo cosseno da latitude", () => {
  // a 60° de latitude, 1° de longitude vale metade de 1° de latitude
  const list = [
    { hex: "lon", lat: 60, lon: 1.5 },
    { hex: "lat", lat: 61, lon: 0 },
  ];
  const out = sortByDistance(list, 60, 0);
  assert.equal(out[0].hex, "lon");
});
