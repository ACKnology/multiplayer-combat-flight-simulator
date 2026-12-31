// Gelo visual: cresce gradual com o gelo físico, some ao derreter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { blobScale, iceVisualParams } from "../iceGrowth";

test("sem gelo, invisível; formando, aparece translúcido", () => {
  assert.equal(iceVisualParams(0).visible, false);
  const p = iceVisualParams(0.05);
  assert.equal(p.visible, true);
  assert.ok(p.opacity < 0.45 && p.rime01 === 0); // clear ice
});

test("cresce gradual: espessura, opacidade, cobertura e rime sobem", () => {
  let prev = iceVisualParams(0.02);
  for (const ice of [0.1, 0.3, 0.6, 1]) {
    const p = iceVisualParams(ice);
    assert.ok(p.thickness > prev.thickness);
    assert.ok(p.opacity > prev.opacity);
    assert.ok(p.coverage >= prev.coverage);
    prev = p;
  }
  assert.equal(iceVisualParams(1).rime01, 1);
});

test("grumo só aparece depois do limiar e derrete de volta", () => {
  assert.equal(blobScale(0.1, 0.4), 0);
  assert.ok(blobScale(0.5, 0.4) > 0);
  assert.ok(blobScale(0.9, 0.4) > blobScale(0.5, 0.4));
  assert.equal(blobScale(0, 0.4), 0);
});
