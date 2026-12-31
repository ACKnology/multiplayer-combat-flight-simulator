import { test } from "node:test";
import assert from "node:assert/strict";
import { pullOffset, setPolygonOffsetSign } from "../depthMode";

// three >= r183 (projeto: 0.186) já inverte polygonOffset com
// reverse-Z; inverter aqui também empurrava pista/pátio p/ baixo do
// terreno (aeroporto sumia na v2.30+). Sinal é sempre o clássico.
test("pullOffset é sempre negativo, com ou sem reverse-Z", () => {
  setPolygonOffsetSign(false);
  assert.equal(pullOffset(2), -2);
  setPolygonOffsetSign(true);
  assert.equal(pullOffset(2), -2);
  assert.equal(pullOffset(6), -6);
});
