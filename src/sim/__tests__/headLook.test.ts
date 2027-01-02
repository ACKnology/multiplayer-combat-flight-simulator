// Testes da cabeça do piloto no cockpit (W/S/A/D — headLook).
// W = olhar p/ cima · S = lean p/ frente (painel) · A/D = olhar lados.
// Executar: node scripts/test-flight.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  headLookTarget, stepHeadLook,
  HEAD_YAW_MAX, HEAD_PITCH_UP_MAX, HEAD_PITCH_DOWN_MAX, HEAD_LEAN_MAX_M,
  type HeadLookKeys, type HeadLookState,
} from "../headLook";

const none: HeadLookKeys = { left: false, right: false, up: false, lean: false };
const keys = (p: Partial<HeadLookKeys>): HeadLookKeys => ({ ...none, ...p });
const centro: HeadLookState = { yaw: 0, pitch: 0, lean: 0 };

/** simula segurar/soltar teclas por `seconds` em passos de 60 fps */
function hold(state: HeadLookState, k: HeadLookKeys, seconds: number): HeadLookState {
  const dt = 1 / 60;
  let s = state;
  for (let t = 0; t < seconds; t += dt) s = stepHeadLook(s, headLookTarget(k), dt);
  return s;
}

test("alvos: W cima, A esquerda, D direita, S lean (sem pitch), nada = centro", () => {
  assert.deepEqual(headLookTarget(none), centro);
  assert.deepEqual(headLookTarget(keys({ up: true })), { yaw: 0, pitch: HEAD_PITCH_UP_MAX, lean: 0 });
  assert.deepEqual(headLookTarget(keys({ left: true })), { yaw: HEAD_YAW_MAX, pitch: 0, lean: 0 });
  assert.deepEqual(headLookTarget(keys({ right: true })), { yaw: -HEAD_YAW_MAX, pitch: 0, lean: 0 });
  // S NÃO olha p/ baixo: pitch continua 0, só o lean vai a 1
  assert.deepEqual(headLookTarget(keys({ lean: true })), { yaw: 0, pitch: 0, lean: 1 });
});

test("combinações: diagonal W+A, lean+olhar S+W/S+A/S+D, A+D cancelam", () => {
  assert.deepEqual(
    headLookTarget(keys({ up: true, left: true })),
    { yaw: HEAD_YAW_MAX, pitch: HEAD_PITCH_UP_MAX, lean: 0 },
  );
  assert.deepEqual(
    headLookTarget(keys({ lean: true, up: true })),
    { yaw: 0, pitch: HEAD_PITCH_UP_MAX, lean: 1 },
  );
  assert.deepEqual(
    headLookTarget(keys({ lean: true, left: true })),
    { yaw: HEAD_YAW_MAX, pitch: 0, lean: 1 },
  );
  assert.deepEqual(
    headLookTarget(keys({ lean: true, right: true, up: true })),
    { yaw: -HEAD_YAW_MAX, pitch: HEAD_PITCH_UP_MAX, lean: 1 },
  );
  assert.deepEqual(headLookTarget(keys({ left: true, right: true })), centro);
});

test("limites razoáveis: pitch cima ~43°, yaw histórico, lean ~32 cm", () => {
  const deg = (r: number) => (r * 180) / Math.PI;
  assert.ok(deg(HEAD_PITCH_UP_MAX) >= 35 && deg(HEAD_PITCH_UP_MAX) <= 50);
  assert.equal(HEAD_YAW_MAX, 1.12);
  assert.ok(HEAD_LEAN_MAX_M >= 0.2 && HEAD_LEAN_MAX_M <= 0.4, `${HEAD_LEAN_MAX_M} m`);
});

test("segurar S avança suave (sem teleporte), encosta no máximo e não inclina", () => {
  const umFrame = hold(centro, keys({ lean: true }), 1 / 60);
  assert.ok(umFrame.lean > 0 && umFrame.lean < 0.25, `1 frame: ${umFrame.lean}`);
  const segurado = hold(centro, keys({ lean: true }), 2);
  assert.ok(Math.abs(segurado.lean - 1) < 0.001 && segurado.lean <= 1);
  assert.equal(segurado.pitch, 0);
  assert.equal(segurado.yaw, 0);
});

test("segurar W sobe suave e encosta no teto sem passar", () => {
  const umFrame = hold(centro, keys({ up: true }), 1 / 60);
  assert.ok(umFrame.pitch > 0 && umFrame.pitch < HEAD_PITCH_UP_MAX * 0.25, `1 frame: ${umFrame.pitch}`);
  const segurado = hold(centro, keys({ up: true }), 2);
  assert.ok(Math.abs(segurado.pitch - HEAD_PITCH_UP_MAX) < 0.001);
  assert.ok(segurado.pitch <= HEAD_PITCH_UP_MAX && segurado.lean === 0);
});

test("S+W+A move os três eixos ao mesmo tempo", () => {
  const s = hold(centro, keys({ lean: true, up: true, left: true }), 0.25);
  assert.ok(s.lean > 0.7, `lean ${s.lean}`);
  assert.ok(s.pitch > HEAD_PITCH_UP_MAX * 0.7, `pitch ${s.pitch}`);
  assert.ok(s.yaw > HEAD_YAW_MAX * 0.7, `yaw ${s.yaw}`);
});

test("soltar tudo volta ao centro/posição normal rápido (<1 s), sem teleporte", () => {
  const extremo = hold(centro, keys({ lean: true, up: true, right: true }), 2);
  const umFrame = hold(extremo, none, 1 / 60);
  // um frame de retorno anda só uma fração do caminho (não zera de uma vez)
  assert.ok(umFrame.lean > 0.8, `lean ${umFrame.lean}`);
  assert.ok(umFrame.pitch > HEAD_PITCH_UP_MAX * 0.8, `pitch ${umFrame.pitch}`);
  assert.ok(Math.abs(umFrame.yaw) > HEAD_YAW_MAX * 0.8, `yaw ${umFrame.yaw}`);
  const meio = hold(extremo, none, 0.5);
  assert.ok(meio.lean < 0.05 && meio.pitch < 0.05 && Math.abs(meio.yaw) < 0.05, JSON.stringify(meio));
  const um = hold(extremo, none, 1);
  assert.ok(um.lean < 0.005 && um.pitch < 0.005 && Math.abs(um.yaw) < 0.005, JSON.stringify(um));
});

test("soltar só o S segurando A+W desfaz o lean e mantém o olhar", () => {
  const tudo = hold(centro, keys({ lean: true, up: true, left: true }), 2);
  const s = hold(tudo, keys({ up: true, left: true }), 0.5);
  assert.ok(s.lean < 0.05, `lean ${s.lean}`);
  assert.ok(Math.abs(s.pitch - HEAD_PITCH_UP_MAX) < 0.01, `pitch ${s.pitch}`);
  assert.ok(Math.abs(s.yaw - HEAD_YAW_MAX) < 0.01, `yaw ${s.yaw}`);
});

test("estado fora dos limites é trazido de volta e dt inválido não move", () => {
  const s = stepHeadLook({ yaw: 5, pitch: -5, lean: 5 }, centro, 1 / 60);
  assert.ok(s.yaw <= HEAD_YAW_MAX && s.pitch >= -HEAD_PITCH_DOWN_MAX && s.lean <= 1);
  const parado = { yaw: 0.3, pitch: 0.2, lean: 0.4 };
  assert.deepEqual(stepHeadLook(parado, { yaw: 1, pitch: 1, lean: 1 }, 0), parado);
  assert.deepEqual(stepHeadLook(parado, { yaw: 1, pitch: 1, lean: 1 }, -1), parado);
});
