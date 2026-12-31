// Gestos touch da câmera externa: arrastar orbita, pinch dá zoom.
import { test } from "node:test";
import assert from "node:assert/strict";
import { orbitDrag, pinchZoom, touchDist } from "../touchCam";

const cam = { yaw: 0, pitch: 0.2, distMul: 1 };

test("arrastar o dedo rotaciona ao redor (yaw/pitch com limites)", () => {
  const c = orbitDrag(cam, 100, 50);
  assert.ok(c.yaw < 0 && c.pitch > 0.2);
  assert.equal(orbitDrag(cam, 0, 100000).pitch, 1.42);
  assert.equal(orbitDrag(cam, 0, -100000).pitch, -0.7);
});

test("pinch out aproxima, pinch in afasta, com limites", () => {
  assert.ok(pinchZoom(cam, 100, 200).distMul < 1); // dedos afastando = zoom in
  assert.ok(pinchZoom(cam, 200, 100).distMul > 1);
  assert.equal(pinchZoom(cam, 10, 100000).distMul, 0.3);
  assert.equal(pinchZoom(cam, 100000, 10).distMul, 5.5);
  assert.deepEqual(pinchZoom(cam, 0, 100), cam);
});

test("distância entre toques", () => {
  assert.equal(touchDist({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
});
