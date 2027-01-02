import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { normalizeMetric, sanitizeBinding, stickTilt } from "../metricBinding";
import { ArticulationEngine, type ArticulationDef } from "../articulation";

test("manche: eixo cheio inclina o cone inteiro, diagonal cheia não passa dele", () => {
  assert.equal(stickTilt(1, 0, 22).tiltDeg, 22);
  assert.equal(stickTilt(0, -1, 22).tiltDeg, 22);
  const diag = stickTilt(1, 1, 22);
  assert.ok(Math.abs(diag.tiltDeg - 22) < 1e-9, `diagonal ${diag.tiltDeg}`);
  assert.ok(Math.abs(Math.hypot(diag.pitch, diag.roll) - 1) < 1e-9);
  assert.equal(stickTilt(0, 0, 22).tiltDeg, 0);
  assert.ok(Math.abs(stickTilt(0.5, 0, 22).tiltDeg - 11) < 1e-9);
});

test("manche: topo vai para a direção comandada, sem torção", () => {
  const up = new THREE.Vector3(0, 1, 0);
  const lean = (pitch: number, roll: number) => {
    const t = stickTilt(pitch, roll, 22);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...t.axis), (t.tiltDeg * Math.PI) / 180);
    return up.clone().applyQuaternion(q);
  };
  const back = lean(1, 0); // puxar: topo para o piloto (+Z)
  assert.ok(back.z > 0.3 && Math.abs(back.x) < 1e-9);
  const right = lean(0, 1); // direita: topo para +X
  assert.ok(right.x > 0.3 && Math.abs(right.z) < 1e-9);
  const diag = lean(1, 1); // diagonal: +X e +Z iguais
  assert.ok(Math.abs(diag.x - diag.z) < 1e-9 && diag.x > 0.2);
  // eixo sempre horizontal = rotação mínima, sem torcer em torno do manche
  assert.equal(stickTilt(0.7, -0.4, 22).axis[1], 0);
});

test("métrica: curso de entrada satura nos limites de atuação", () => {
  const lever = { kind: "metric", metric: "throttleLever", inputMin: 0, inputMax: 1 } as const;
  assert.equal(normalizeMetric(lever, -0.5), 0);
  assert.equal(normalizeMetric(lever, 0.25), 0.25);
  assert.equal(normalizeMetric(lever, 2), 1);
  const asi = { kind: "metric", metric: "airspeedKt", inputMin: 0, inputMax: 200 } as const;
  assert.equal(normalizeMetric(asi, 100), 0.5);
  assert.equal(normalizeMetric(asi, 999), 1);
  const pedals = { kind: "metric", metric: "rudderPedals", inputMin: -1, inputMax: 1 } as const;
  assert.equal(normalizeMetric(pedals, 0), 0);
  assert.equal(normalizeMetric(pedals, 5), 1);
  // métrica preparada sem fonte: repouso
  assert.equal(normalizeMetric({ kind: "metric", metric: "mixture" }, NaN), 0);
});

test("vínculo saneado: inválido cai, manche força métrica do manche", () => {
  assert.equal(sanitizeBinding(null), undefined);
  assert.equal(sanitizeBinding({ kind: "metric", metric: "nope" }), undefined);
  assert.deepEqual(sanitizeBinding({ kind: "stick2d", metric: "x", maxTiltDeg: 999 }),
    { kind: "stick2d", metric: "stickPitch", maxTiltDeg: 60 });
  assert.deepEqual(sanitizeBinding({ kind: "metric", metric: "mixture", inputMin: 1, inputMax: 0 }),
    { kind: "metric", metric: "mixture" });
});

test("engine: manche 2 eixos gira no pivô da base e manete segue a métrica", () => {
  const root = new THREE.Group();
  const stick = new THREE.Group();
  stick.name = "stick";
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.4, 0.05));
  grip.position.y = 0.2;
  stick.add(grip);
  const lever = new THREE.Group();
  lever.name = "throttle_lever";
  root.add(stick, lever);
  const base: ArticulationDef = {
    id: "a", label: "Manche", channel: "custom", object: stick.uuid, objectName: "stick",
    axis: [1, 0, 0], reverse: false, neutral: 0, min: -22, max: 22, slew: 0, gain: 22,
    pivot: null, autoPivot: false, enabled: true, manual: null,
    binding: { kind: "stick2d", metric: "stickPitch", maxTiltDeg: 22 },
  };
  const leverDef: ArticulationDef = {
    ...base, id: "b", label: "Manete", object: lever.uuid, objectName: "throttle_lever",
    min: 0, max: 40, gain: 40, binding: { kind: "metric", metric: "throttleLever", inputMin: 0, inputMax: 1 },
  };
  const eng = new ArticulationEngine(root);
  eng.setDefs([base, leverDef]);
  eng.update(0.016, { metrics: { stickPitch: 1, stickRoll: 1, throttleLever: 0.5 } });
  // base do manche não descola; topo inclina na diagonal
  assert.deepEqual(stick.position.toArray(), [0, 0, 0]);
  const top = grip.getWorldPosition(new THREE.Vector3());
  assert.ok(top.x > 0.05 && top.z > 0.05, `topo ${top.toArray()}`);
  assert.ok(Math.abs(eng.valueOf("a") - 22) < 1e-6);
  assert.ok(Math.abs(eng.valueOf("b") - 20) < 1e-6);
  eng.dispose();
});
