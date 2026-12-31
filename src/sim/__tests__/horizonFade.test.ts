// Degradê do solo p/ o horizonte: o quadrado dos tiles nunca aparece.
// Executar: node scripts/test-flight.mjs (inclui src/sim/__tests__)
import { test } from "node:test";
import assert from "node:assert/strict";
import { groundHorizonFade, horizonFadeRange } from "../horizonRender";

test("fade radial: 0 perto, 1 no fim, contínuo sem degrau", () => {
  const { startM, endM } = horizonFadeRange(36900000, false); // Rio ~-23°
  assert.equal(groundHorizonFade(0, startM, endM), 0);
  assert.equal(groundHorizonFade(startM, startM, endM), 0);
  assert.equal(groundHorizonFade(endM, startM, endM), 1);
  assert.equal(groundHorizonFade(endM + 50000, startM, endM), 1);
  let prev = 0;
  for (let d = startM; d <= endM; d += 1000) {
    const f = groundHorizonFade(d, startM, endM);
    assert.ok(f >= prev && f - prev < 0.08, `${d}: ${prev} -> ${f}`);
    prev = f;
  }
});

test("fade termina antes da borda quadrada dos tiles em qualquer latitude", () => {
  // menor distância até a borda = 2 tiles z10 = S/512 (anel z10)
  for (const lat of [0, 23, 45, 60, 75]) {
    const S = 40075016 * Math.cos((lat * Math.PI) / 180);
    const { startM, endM } = horizonFadeRange(S, false);
    assert.ok(endM < S / 512, `lat ${lat}: fim ${endM} >= borda ${S / 512}`);
    assert.ok(startM < endM && startM > 0);
    assert.equal(groundHorizonFade(S / 512, startM, endM), 1);
  }
});

test("procedural: fade termina antes da borda do plano de 60 km", () => {
  const { startM, endM } = horizonFadeRange(36900000, true);
  assert.ok(endM < 30000);
  assert.equal(groundHorizonFade(30000, startM, endM), 1);
});
