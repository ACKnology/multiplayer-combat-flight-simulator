// Modo SLEW: estado de saída consistente (velocidade viável, altitude
// limitada, trem/flaps/manete coerentes, vetor no rumo certo).
import { test } from "node:test";
import assert from "node:assert/strict";
import { slewExitState } from "../slew";

// F-16 aprox.: estol 62 m/s, máx 600 m/s, teto 50 mil ft
const F16 = { stallSpeedMs: 62, maxSpeedMs: 600, ceilingFt: 50000, groundAltFt: 100, fixedGear: false };

test("cruzeiro: velocidade/altitude/rumo pedidos são respeitados", () => {
  const s = slewExitState({ speedKt: 350, altFt: 10000, headingDeg: 90 }, F16);
  assert.equal(Math.round(s.speedKt), 350);
  assert.equal(s.altFt, 10000);
  assert.equal(s.headingDeg, 90);
  assert.ok(s.vx > 0 && Math.abs(s.vz) < 0.01); // rumo 090 = leste (+x)
  assert.equal(s.gearDown, false);
  assert.equal(s.flaps, 0);
  assert.ok(s.throttle > 0.3 && s.throttle < 0.9);
  assert.equal(s.speedAdjusted, false);
});

test("velocidade baixa demais no ar sobe p/ 1,3x o estol (sem sair estolando)", () => {
  const s = slewExitState({ speedKt: 60, altFt: 5000, headingDeg: 0 }, F16);
  assert.ok(s.speedKt >= 62 * 1.3 * 1.94384 - 0.5);
  assert.equal(s.speedAdjusted, true);
  assert.ok(s.vz < 0 && Math.abs(s.vx) < 0.01); // rumo 000 = norte (−z)
});

test("altitude é limitada ao solo e ao teto", () => {
  assert.equal(slewExitState({ speedKt: 300, altFt: -500, headingDeg: 0 }, F16).altFt, 100);
  assert.equal(slewExitState({ speedKt: 300, altFt: 90000, headingDeg: 0 }, F16).altFt, 50000);
});

test("no solo pode sair parado, trem baixado e manete zero", () => {
  const s = slewExitState({ speedKt: 0, altFt: 100, headingDeg: 270 }, F16);
  assert.equal(s.onGround, true);
  assert.equal(s.speedKt, 0);
  assert.equal(s.gearDown, true);
  assert.equal(s.throttle, 0);
});

test("rumo normaliza e yaw aponta o nariz p/ o rumo", () => {
  const s = slewExitState({ speedKt: 300, altFt: 8000, headingDeg: 450 }, F16);
  assert.equal(s.headingDeg, 90);
  assert.ok(Math.abs(s.yawRad + Math.PI / 2) < 1e-9);
});
