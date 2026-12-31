// Testes da calibração por poses (interface simplificada do Inspector).
// Destino no repo: src/lib/aircraft/__tests__/poseCalibration.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calibrationFromPoses, calibrationFromRest, POSE_LABELS, angleForCmd, posesFromDef, cmdStart, cmdEnd,
} from "../poseCalibration";
import type { LabChannel } from "../articulation";

/** ida e volta: poses marcadas → def → ângulos nos comandos extremos */
function roundTrip(channel: LabChannel, startDeg: number, endDeg: number) {
  const cal = calibrationFromPoses(channel, startDeg, endDeg);
  const def = { channel, ...cal };
  assert.equal(angleForCmd(def, cmdStart(channel)), startDeg, `${channel} pose inicial`);
  assert.equal(angleForCmd(def, cmdEnd(channel)), endDeg, `${channel} pose final`);
  assert.deepEqual(posesFromDef(def), [startDeg, endDeg]);
  return cal;
}

test("trem que nasce BAIXADO: recolhido=+90°, baixado=0° (caso do Chris)", () => {
  // comando gear: 0=recolhido, 1=baixado; repouso do GLB = baixado (0°)
  const cal = roundTrip("gear", 90, 0);
  assert.deepEqual(cal, { neutral: 90, min: -90, max: 0, gain: 90, reverse: true });
});

test("trem que nasce RECOLHIDO: recolhido=0°, baixado=+90° (preset antigo)", () => {
  const cal = roundTrip("gear", 0, 90);
  assert.deepEqual(cal, { neutral: 0, min: 0, max: 90, gain: 90, reverse: false });
});

test("trem que nasce recolhido e baixa girando para o outro lado (-90°)", () => {
  const cal = roundTrip("gear", 0, -90);
  assert.deepEqual(cal, { neutral: 0, min: -90, max: 0, gain: 90, reverse: true });
});

test("flap com deflexão negativa: recolhido=0°, baixado=-35°", () => {
  const cal = roundTrip("flaps", 0, -35);
  assert.deepEqual(cal, { neutral: 0, min: -35, max: 0, gain: 35, reverse: true });
  // meio curso interpola linearmente
  assert.equal(angleForCmd({ channel: "flaps", ...cal }, 0.5), -17.5);
});

test("aileron bipolar assimétrico: esquerda=-25°, direita=+15°", () => {
  const cal = roundTrip("aileron", -25, 15);
  assert.deepEqual(cal, { neutral: -5, min: -20, max: 20, gain: 20, reverse: false });
  // comando zero fica no neutro deslocado (assimetria preservada)
  assert.equal(angleForCmd({ channel: "aileron", ...cal }, 0), -5);
});

test("aileron do lado direito (sentido espelhado): esquerda=+20°, direita=-20°", () => {
  const cal = roundTrip("aileron", 20, -20);
  assert.deepEqual(cal, { neutral: 0, min: -20, max: 20, gain: 20, reverse: true });
});

test("poses iguais geram ganho zero sem quebrar (peça parada)", () => {
  const cal = roundTrip("doors", 0, 0);
  assert.equal(cal.gain, 0);
  assert.equal(angleForCmd({ channel: "doors", ...cal }, 1), 0);
});

test("ângulos não finitos são rejeitados", () => {
  assert.throws(() => calibrationFromPoses("gear", Number.NaN, 0));
  assert.throws(() => calibrationFromPoses("gear", 0, Number.POSITIVE_INFINITY));
});

test("generalismo REPOUSO/ACIONADO: trem que nasce baixado (repouso = comando final)", () => {
  // repouso 0° no comando final; acionado (recolhido) marcado em +90°
  const cal = calibrationFromRest("gear", "end", 90);
  assert.deepEqual(cal, { neutral: 90, min: -90, max: 0, gain: 90, reverse: true });
  assert.equal(angleForCmd({ channel: "gear", ...cal }, 1), 0);
  assert.equal(angleForCmd({ channel: "gear", ...cal }, 0), 90);
});

test("generalismo REPOUSO/ACIONADO: porta de carro que abre fechada (repouso = inicial)", () => {
  const cal = calibrationFromRest("doors", "start", 70);
  assert.deepEqual(cal, { neutral: 0, min: 0, max: 70, gain: 70, reverse: false });
});

test("rótulos genéricos em todos os canais, incl. trem por perna e carro", () => {
  for (const ch of ["gear", "gearNose", "gearLeft", "gearRight", "doors", "hood", "custom"] as LabChannel[]) {
    assert.deepEqual(POSE_LABELS[ch], ["REPOUSO", "ACIONADO"], ch);
  }
  assert.deepEqual(POSE_LABELS.steering, ["ACIONADO −", "ACIONADO +"]);
});
