import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseLandingRunway, touchdownAlong, approachCorrection01 } from "../adsbLanding";

const rwys = [
  { cx: 0, cz: 0, ux: 0, uz: -1, len: 1800, wid: 45, leId: "02", heId: "20" },
  { cx: 400, cz: 0, ux: 0, uz: -1, len: 1200, wid: 30, leId: "02R", heId: "20L" },
];

test("escolhe pista pela trajetória, não pela mais perto do ponto poluído", () => {
  // reportado sobre a pista da direita (x=380), mas voando no eixo da esquerda
  const c = chooseLandingRunway(rwys, { x: 380, z: 2600 }, { x: 0, z: -68 }, 240, -3.4);
  assert.ok(c);
  assert.equal(c.rwy.leId, "02R"); // eixo x=400 é o da trajetória x=380
  assert.ok(Math.abs(c.across) < 30);
});

test("coordenada poluída lateral ainda identifica a pista e o toque", () => {
  const c = chooseLandingRunway([rwys[0]], { x: 520, z: 3000 }, { x: -4, z: -70 }, 300, -3.6);
  assert.ok(c);
  assert.equal(c.across > 400, true);
  assert.ok(c.touchAlong < -500, "toque perto da cabeceira, não no final");
  assert.ok(c.distToTouch > 2000);
});

test("decolagem subindo não vira pouso forçado", () => {
  assert.equal(chooseLandingRunway(rwys, { x: 0, z: 0 }, { x: 0, z: -80 }, 120, 9), null);
});

test("correção cresce na descida", () => {
  assert.ok(approachCorrection01(60, 600) > approachCorrection01(600, 5000));
  assert.equal(touchdownAlong(1800), -900 + 306);
});
