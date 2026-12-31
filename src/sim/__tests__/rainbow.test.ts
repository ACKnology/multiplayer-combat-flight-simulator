// Arco-íris: ordem física das cores e gradiente contínuo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { primaryBowAt, secondaryBowAt, spectrumRgb } from "../horizonOptics";

test("primário: violeta dentro, vermelho fora, ordem completa", () => {
  const inner = primaryBowAt(40.7).rgb; // logo por dentro
  const outer = primaryBowAt(42.3).rgb; // logo por fora
  assert.ok(inner[2] > inner[0], `dentro azul/violeta domina ${inner}`);
  assert.ok(outer[0] > 0.9 && outer[0] > outer[1] && outer[0] > outer[2],
    `fora vermelho domina ${outer}`);
  // meio do arco passa por verde/amarelo
  const mid = primaryBowAt(41.5).rgb;
  assert.ok(mid[1] > 0.6, `meio esverdeado/amarelado ${mid}`);
});

test("espectro contínuo: sem degrau, anil e amarelo presentes", () => {
  let prev = spectrumRgb(0);
  for (let t = 0.01; t <= 1; t += 0.01) {
    const c = spectrumRgb(t);
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(c[i] - prev[i]) < 0.09, `degrau em t=${t.toFixed(2)}`);
    }
    prev = c;
  }
  const indigo = spectrumRgb(0.14);
  assert.ok(indigo[2] > 0.8 && indigo[0] < 0.4, `anil ${indigo}`);
  const yellow = spectrumRgb(0.64);
  assert.ok(yellow[0] > 0.85 && yellow[1] > 0.8 && yellow[2] < 0.25, `amarelo ${yellow}`);
  const orange = spectrumRgb(0.8);
  assert.ok(orange[0] > 0.9 && orange[1] > 0.35 && orange[1] < 0.65, `laranja ${orange}`);
});

test("secundário invertido e bem mais fraco; bordas suaves", () => {
  const inner = secondaryBowAt(50.6).rgb; // vermelho por dentro
  const outer = secondaryBowAt(53.4).rgb; // violeta por fora
  assert.ok(inner[0] > inner[2], `secundário dentro avermelhado ${inner}`);
  assert.ok(outer[2] > outer[0], `secundário fora azul/violeta ${outer}`);
  assert.ok(secondaryBowAt(52).alpha < primaryBowAt(41.5).alpha * 0.45,
    "secundário bem mais fraco que o primário");
  // bordas do primário nascem/morrem suaves, sem corte duro
  assert.ok(primaryBowAt(40.62).alpha < 0.25);
  assert.ok(primaryBowAt(42.38).alpha < 0.25);
  assert.ok(primaryBowAt(41.5).alpha > 0.9);
});
