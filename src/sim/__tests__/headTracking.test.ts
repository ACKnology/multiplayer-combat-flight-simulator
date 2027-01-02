// Testes do head tracking (lógica pura, sem câmera/DOM).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_HEAD_TRACKING_SETTINGS,
  estimateHeadPoseFromPoints,
  headTrackingTarget,
  sanitizeHeadPoseSample,
  sanitizeHeadTrackingSettings,
  smoothHeadPose,
  type HeadPoseSample,
} from "../headTracking";

const neutral: HeadPoseSample = {
  yaw: 0, pitch: 0, scale: 0.3, centerX: 0.5, centerY: 0.5, source: "mediapipe",
};

test("padrão desligado e ajustes são saneados/limitados", () => {
  assert.equal(DEFAULT_HEAD_TRACKING_SETTINGS.enabled, false);
  const s = sanitizeHeadTrackingSettings({
    enabled: true, sensitivity: 99, smoothing: -2, yawLimitDeg: 500,
    pitchLimitDeg: 1, zoom: 99,
  });
  assert.deepEqual(s, {
    enabled: true, sensitivity: 2.2, smoothing: 0, invertX: false,
    invertY: false, yawLimitDeg: 80, pitchLimitDeg: 15, zoom: 2,
  });
});

test("calibração: neutro fica centro; esquerda/cima e aproximação respondem", () => {
  assert.deepEqual(headTrackingTarget(neutral, neutral, null), {
    active: true, yaw: 0, pitch: 0, lean: 0, x: 0, y: 0,
  });
  const moved = headTrackingTarget(
    { ...neutral, yaw: 0.35, pitch: 0.25, scale: 0.39, centerX: 0.56, centerY: 0.46 },
    neutral,
    null,
  );
  assert.ok(moved.yaw > 0.4 && moved.pitch > 0.28, JSON.stringify(moved));
  assert.ok(moved.lean > 0.55 && moved.lean < 0.75, JSON.stringify(moved));
  assert.ok(moved.x > 0 && moved.y > 0);
});

test("limites, inversões e zoom desligado são respeitados", () => {
  const extreme = { ...neutral, yaw: 2, pitch: -2, scale: 0.9 };
  const limited = headTrackingTarget(extreme, neutral, {
    yawLimitDeg: 30, pitchLimitDeg: 20, zoom: 0,
  });
  assert.ok(Math.abs(limited.yaw - Math.PI / 6) < 1e-9);
  assert.ok(Math.abs(limited.pitch + Math.PI / 9) < 1e-9);
  assert.equal(limited.lean, 0);
  const inverted = headTrackingTarget(
    { ...neutral, yaw: 0.3, pitch: 0.3 }, neutral,
    { invertX: true, invertY: true },
  );
  assert.ok(inverted.yaw < 0 && inverted.pitch < 0);
});

test("geometria: nariz p/ direita da imagem olha esquerda; nariz acima olha cima", () => {
  const base = {
    leftCheek: { x: 0.35, y: 0.5 }, rightCheek: { x: 0.65, y: 0.5 },
    leftEye: { x: 0.43, y: 0.42 }, rightEye: { x: 0.57, y: 0.42 },
    forehead: { x: 0.5, y: 0.3 }, chin: { x: 0.5, y: 0.68 },
    source: "mediapipe" as const,
  };
  const left = estimateHeadPoseFromPoints({ ...base, nose: { x: 0.56, y: 0.5 } });
  const up = estimateHeadPoseFromPoints({ ...base, nose: { x: 0.5, y: 0.40 } });
  const down = estimateHeadPoseFromPoints({ ...base, nose: { x: 0.5, y: 0.56 } });
  assert.ok(left && left.yaw > 0.25 && Math.abs(left.scale - 0.3) < 1e-9);
  assert.ok(up && up.pitch > 0);
  assert.ok(down && down.pitch < 0);
});

test("suavização reduz salto e amostra inválida é rejeitada", () => {
  const next = { ...neutral, yaw: 1, scale: 0.6 };
  const smooth = smoothHeadPose(neutral, next, 1);
  assert.ok(smooth.yaw > 0 && smooth.yaw < 0.3);
  assert.equal(sanitizeHeadPoseSample({ ...neutral, scale: 0 }), null);
  assert.equal(sanitizeHeadPoseSample(null), null);
});
