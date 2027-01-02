// Escala dinâmica de resolução + modo de etiquetas 3D (Chris,
// 02/01/2027): teto do preset respeitado, piso de qualidade nunca
// cruzado, histerese sem oscilar, etiquetas desligadas por padrão.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DynamicResolution, dynResPixelRatio, qualityPixelRatioCap, DYN_RES_LEVELS,
} from "../dynamicResolution";
import {
  normalizeLabelMode, nextLabelMode, planeLabelsOn, shipLabelsOn,
} from "../labelMode";

/** Roda quadros de dtMs constante por durMs a partir de t0; devolve mudanças. */
function run(c: DynamicResolution, dtMs: number, durMs: number, t0: number): { changes: number; t: number } {
  let changes = 0;
  let t = t0;
  const end = t0 + durMs;
  while (t < end) {
    t += dtMs;
    if (c.update(dtMs, t)) changes++;
  }
  return { changes, t };
}

test("teto do preset: high 2, medium 1,5, low 1, limitado pela tela", () => {
  assert.equal(qualityPixelRatioCap("high", 3), 2);
  assert.equal(qualityPixelRatioCap("medium", 3), 1.5);
  assert.equal(qualityPixelRatioCap("low", 3), 1);
  assert.equal(qualityPixelRatioCap("high", 1), 1);
  assert.equal(qualityPixelRatioCap("high", 0), 1);
});

test("piso de qualidade: 50% do teto, nunca abaixo de 0,5 absoluto", () => {
  assert.equal(dynResPixelRatio(2, 0.5), 1); // high desce até 1,0
  assert.equal(dynResPixelRatio(1.5, 0.5), 0.75); // medium até 0,75
  assert.equal(dynResPixelRatio(1, 0.5), 0.5); // low até 0,5
  assert.equal(dynResPixelRatio(0.8, 0.5), 0.5); // piso absoluto segura
  assert.equal(dynResPixelRatio(2, 1), 2); // teto nunca é passado
  assert.equal(dynResPixelRatio(2, 0.1), 1); // fração absurda para no piso
});

test("quadro lento desce de nível; muito lento desce dois", () => {
  const c = new DynamicResolution();
  run(c, 16, 3000, 0); // aquecimento + regime bom
  assert.equal(c.fraction, 1);
  const r = run(c, 22, 3000, 3000); // ~45 fps: desce
  assert.ok(r.changes >= 1);
  assert.ok(c.fraction < 1);

  const c2 = new DynamicResolution();
  run(c2, 16, 3000, 0);
  run(c2, 40, 1500, 3000); // ~25 fps: desce dois níveis de uma vez
  assert.ok(c2.fraction <= DYN_RES_LEVELS[2]);
});

test("não desce abaixo do piso nem com quadro péssimo sustentado", () => {
  const c = new DynamicResolution();
  run(c, 50, 60000, 0);
  assert.equal(c.fraction, DYN_RES_LEVELS[DYN_RES_LEVELS.length - 1]);
});

test("sobe só com folga sustentada (histerese, sem oscilar)", () => {
  const c = new DynamicResolution();
  run(c, 16, 3000, 0);
  const down = run(c, 25, 4000, 3000);
  const low = c.fraction;
  assert.ok(low < 1);
  // folga curta não sobe
  run(c, 10, 1000, down.t);
  assert.equal(c.fraction, low);
  // folga sustentada sobe um nível por vez, sem voltar de uma vez
  const up = run(c, 10, 8000, down.t + 1000);
  assert.ok(c.fraction > low);
  assert.ok(up.changes >= 1);
  // regime no orçamento (60 fps cravado) não fica ligando/desligando
  const steady = run(c, 16.7, 20000, down.t + 9000);
  assert.equal(steady.changes, 0);
});

test("quadro absurdo (aba oculta/carga) não conta como lentidão", () => {
  const c = new DynamicResolution();
  run(c, 16, 3000, 0);
  assert.equal(c.update(5000, 9000), false);
  assert.equal(c.update(0, 9100), false);
  assert.equal(c.fraction, 1);
});

test("reset volta à resolução cheia", () => {
  const c = new DynamicResolution();
  run(c, 40, 10000, 0);
  assert.ok(c.fraction < 1);
  c.reset();
  assert.equal(c.fraction, 1);
});

test("etiquetas: padrão desligado, modos navios/aviões/ambos", () => {
  assert.equal(normalizeLabelMode(undefined), "off");
  assert.equal(normalizeLabelMode(null), "off");
  assert.equal(normalizeLabelMode("lixo"), "off");
  assert.equal(normalizeLabelMode("ships"), "ships");
  assert.equal(planeLabelsOn("off"), false);
  assert.equal(shipLabelsOn("off"), false);
  assert.equal(planeLabelsOn("planes"), true);
  assert.equal(shipLabelsOn("planes"), false);
  assert.equal(planeLabelsOn("ships"), false);
  assert.equal(shipLabelsOn("ships"), true);
  assert.equal(planeLabelsOn("both"), true);
  assert.equal(shipLabelsOn("both"), true);
  // tecla T cicla e volta ao desligado
  assert.equal(nextLabelMode("off"), "both");
  assert.equal(nextLabelMode("both"), "planes");
  assert.equal(nextLabelMode("planes"), "ships");
  assert.equal(nextLabelMode("ships"), "off");
});
