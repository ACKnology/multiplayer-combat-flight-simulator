// Item 8: guerra declarada pausa TODA recuperação do cenário;
// cessar-fogo retoma de onde parou (tempo em guerra não conta).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { RecoveryClock } from "../recovery";
import { DamageRegistry } from "../damage";

test("relógio de recuperação congela em guerra e retoma de onde parou", () => {
  const c = new RecoveryClock();
  assert.equal(c.effectiveNow(1000), 1000);
  c.setWar(true, 1000);
  assert.equal(c.effectiveNow(1000), 1000);
  assert.equal(c.effectiveNow(61_000), 1000); // 60 s de guerra não contam
  c.setWar(false, 61_000);
  assert.equal(c.effectiveNow(61_000), 1000); // retoma de onde parou
  assert.equal(c.effectiveNow(62_500), 2500);
  // segunda guerra acumula
  c.setWar(true, 62_500);
  c.setWar(false, 72_500);
  assert.equal(c.effectiveNow(72_500), 2500);
});

test("prédio destruído NÃO se recompõe durante a guerra; recompõe após cessar-fogo + resto do prazo", () => {
  const reg = new DamageRegistry();
  const b = reg.add({
    id: "bld", name: "PRÉDIO", kind: "building",
    center: new THREE.Vector3(), radius: 10, hp: 100, respawnMs: 150_000,
  });
  reg.damage(b, 999, new THREE.Vector3(), "bomb", true, 0);
  assert.equal(b.alive, false);
  reg.recovery.setWar(true, 120_000); // guerra aos 120 s (faltavam 30 s)
  reg.update(10_000_000); // muito tempo depois, ainda em guerra
  assert.equal(b.alive, false, "recompôs durante a guerra!");
  reg.recovery.setWar(false, 10_000_000); // cessar-fogo: faltam os 30 s
  reg.update(10_029_000);
  assert.equal(b.alive, false);
  reg.update(10_031_000);
  assert.equal(b.alive, true);
  assert.equal(b.hp, b.maxHp);
});

test("destruído DURANTE a guerra só começa a contar o prazo no cessar-fogo", () => {
  const reg = new DamageRegistry();
  const sam = reg.add({
    id: "sam", name: "SAM", kind: "structure",
    center: new THREE.Vector3(), radius: 5, hp: 50, respawnMs: 90_000,
  });
  reg.recovery.setWar(true, 0);
  reg.damage(sam, 999, new THREE.Vector3(), "bomb", true, 500_000);
  reg.update(5_000_000);
  assert.equal(sam.alive, false);
  reg.recovery.setWar(false, 5_000_000);
  reg.update(5_089_000);
  assert.equal(sam.alive, false);
  reg.update(5_091_000);
  assert.equal(sam.alive, true);
});

test("fora de guerra, recuperação segue como antes (~150 s)", () => {
  const reg = new DamageRegistry();
  const b = reg.add({
    id: "b2", name: "PRÉDIO", kind: "building",
    center: new THREE.Vector3(), radius: 10, hp: 100, respawnMs: 150_000,
  });
  reg.damage(b, 999, new THREE.Vector3(), "bomb", true, 1000);
  reg.update(150_000);
  assert.equal(b.alive, false);
  reg.update(151_500);
  assert.equal(b.alive, true);
});
