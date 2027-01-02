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

import {
  assumeLandingApproach, feedReturnDecision, gateFixJump, groundTurnRateCap,
} from "../adsbLanding";

test("assume a aproximação final alinhada e baixa; não assume longe/alto/subindo", () => {
  assert.equal(assumeLandingApproach({ distToTouchM: 3000, acrossM: 120, aglM: 300, gsMs: 68, vsMs: -3.5 }), true);
  assert.equal(assumeLandingApproach({ distToTouchM: 12000, acrossM: 0, aglM: 900, gsMs: 75, vsMs: -4 }), false);
  assert.equal(assumeLandingApproach({ distToTouchM: 3000, acrossM: 0, aglM: 300, gsMs: 68, vsMs: 6 }), false);
  assert.equal(assumeLandingApproach({ distToTouchM: 3000, acrossM: 2000, aglM: 300, gsMs: 68, vsMs: -3 }), false);
});

test("arremetida/decolagem fresca devolve ao feed; fix velho ou no solo não", () => {
  const base = { seenAgeSec: 1, onGround: false, gsMs: 72, vsMs: 5, altAboveLevelM: 120, distFromAssumedM: 800 };
  assert.equal(feedReturnDecision(base), "goaround");
  assert.equal(feedReturnDecision({ ...base, seenAgeSec: 20 }), null);
  assert.equal(feedReturnDecision({ ...base, onGround: true }), null);
  assert.equal(feedReturnDecision({ ...base, vsMs: -3.5, altAboveLevelM: 200 }), null); // descendo p/ pousar
  assert.equal(feedReturnDecision({ ...base, gsMs: 38, vsMs: -2, altAboveLevelM: 900, distFromAssumedM: 15000 }), "abandon");
});

test("salto implausível no táxi é truncado; movimento plausível passa", () => {
  const jump = gateFixJump({ dx: 900, dz: 0, dtSec: 4, gsMs: 8, onGround: true });
  assert.equal(jump.gated, true);
  assert.ok(Math.hypot(jump.dx, jump.dz) < 160);
  const ok = gateFixJump({ dx: 30, dz: 10, dtSec: 4, gsMs: 8, onGround: true });
  assert.equal(ok.gated, false);
  const air = gateFixJump({ dx: 5000, dz: 0, dtSec: 4, gsMs: 70, onGround: false });
  assert.equal(air.gated, true);
  assert.ok(Math.hypot(air.dx, air.dz) < 600);
});

test("giro no solo tem teto que cai com a velocidade", () => {
  assert.ok(groundTurnRateCap(5) <= 0.5);
  assert.ok(groundTurnRateCap(11) < groundTurnRateCap(5));
  assert.ok(groundTurnRateCap(70) <= 0.1);
});
