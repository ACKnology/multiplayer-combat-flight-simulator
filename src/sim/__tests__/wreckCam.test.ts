// Câmera livre dos destroços (respawn manual): orbit/zoom/pan puros.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  wreckCamStart, wreckOrbit, wreckWheelZoom, wreckPinchZoom, wreckPan,
  wreckCamOffset, WRECK_DIST_MIN, WRECK_DIST_MAX, WRECK_PAN_MAX,
} from "../wreckCam";

test("início enquadra os destroços: distância pelo tamanho, limitada", () => {
  assert.equal(wreckCamStart(10, 0).dist, 60);
  assert.equal(wreckCamStart(20, 0).dist, 120);
  assert.equal(wreckCamStart(80, 0).dist, 220);
  assert.deepEqual(wreckCamStart(20, 1.2).pan, { x: 0, y: 0, z: 0 });
});

test("orbit gira yaw/pitch e limita a elevação", () => {
  const c = wreckOrbit(wreckCamStart(20, 0), 100, 50);
  assert.ok(c.yaw < 0 && c.pitch > 0.38);
  assert.equal(wreckOrbit(c, 0, 100000).pitch <= 1.45, true);
  assert.equal(wreckOrbit(c, 0, -100000).pitch >= -0.12, true);
});

test("zoom de roda e pinch respeita mínimo/máximo", () => {
  let c = wreckCamStart(20, 0);
  for (let i = 0; i < 200; i++) c = wreckWheelZoom(c, -1);
  assert.equal(c.dist, WRECK_DIST_MIN);
  for (let i = 0; i < 200; i++) c = wreckWheelZoom(c, 1);
  assert.equal(c.dist, WRECK_DIST_MAX);
  const p = wreckPinchZoom(wreckCamStart(20, 0), 100, 200);
  assert.equal(p.dist, 60); // dedos afastando = aproxima
});

test("pan desloca o alvo no plano da tela e nunca foge demais", () => {
  const right = { x: 1, y: 0, z: 0 }, up = { x: 0, y: 1, z: 0 };
  let c = wreckPan(wreckCamStart(20, 0), 100, 0, right, up);
  assert.ok(c.pan.x < 0); // arrastar p/ direita leva a cena junto
  for (let i = 0; i < 500; i++) c = wreckPan(c, 500, 500, right, up);
  assert.ok(Math.hypot(c.pan.x, c.pan.y, c.pan.z) <= WRECK_PAN_MAX + 1e-9);
});

test("offset tem o comprimento da distância e sobe com o pitch", () => {
  const c = { ...wreckCamStart(20, 0.7), dist: 100, pitch: 0.5 };
  const o = wreckCamOffset(c);
  assert.ok(Math.abs(Math.hypot(o.x, o.y, o.z) - 100) < 1e-9);
  assert.ok(o.y > 0);
});
