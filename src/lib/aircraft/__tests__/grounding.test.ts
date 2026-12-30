import { test } from "node:test";
import assert from "node:assert/strict";
import { contactY, groundOffsetY, scaleFactorForMeasure } from "../grounding";

test("pousar no plano: modelo centrado na origem sobe até a base encostar em y=0", () => {
  // caixa de -2 a +3 (aeronave no meio da grid) → desloca +2
  assert.equal(groundOffsetY(-2, 5, null), 2);
  // já pousado (base em 0) → não mexe
  assert.equal(groundOffsetY(0, 5, null), 0);
  // flutuando (base em +1,5) → desce
  assert.equal(groundOffsetY(1.5, 5, null), -1.5);
});

test("pousar no plano: roda do trem identificável é o contato", () => {
  // fuselagem desce até -2,2 mas a roda apoia em -2,0 → contato é a roda
  assert.equal(contactY(-2.2, 5, -2.0), -2.0);
  assert.equal(groundOffsetY(-2.2, 5, -2.0), 2.0);
  // nó "gear" alto (compartimento no dorso) é ignorado: usa a base
  assert.equal(contactY(-2, 5, 2.5), -2);
});

test("medida real: 1,5 m no modelo virando 6 m reais escala ×4", () => {
  assert.equal(scaleFactorForMeasure(1.5, 6), 4);
  assert.equal(scaleFactorForMeasure(15, 15), 1);
  assert.equal(scaleFactorForMeasure(0, 6), null);
  assert.equal(scaleFactorForMeasure(1.5, 0), null);
  assert.equal(scaleFactorForMeasure(Number.NaN, 6), null);
});
