// Testes do dano localizado completo (Frente 7): saúde contínua por
// peça, interpolação aerodinâmica, fogo/vazamento/G e multiplayer.
// Executar: node scripts/test-flight.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPartDamage, applyLocalizedHit, stepPartDamage, aeroFromHealth,
  thrustFactor, systems, hpScaleForVolume, encodeHitWeapon, parseHitWeapon,
} from "../partDamage";

const bullet = { dmg: 16, maxHp: 110, fuelFrac: 0.8 };

test("tiro no leme destrói o leme — e só o leme", () => {
  const st = createPartDamage();
  applyLocalizedHit(st, { part: "fin", ...bullet });
  assert.ok(st.health.rudder < 0.75, `leme ${st.health.rudder}`);
  assert.equal(st.health.elevator, 1);
  assert.equal(st.health.wingL, 1);
  assert.equal(st.health.engine, 1);
  // autoridade de guinada interpola, não some de uma vez
  const aero = aeroFromHealth(st);
  assert.ok(aero.rudEff < 0.85 && aero.rudEff > 0.4, `rudEff ${aero.rudEff}`);
  assert.equal(aero.elevEff, 1);
  // rajada no leme: desprende a peça certa
  let detached: string[] = [];
  for (let i = 0; i < 6 && !detached.length; i++) {
    detached = applyLocalizedHit(st, { part: "fin", ...bullet }).detached;
  }
  assert.deepEqual(detached, ["rudder"]);
  assert.ok(aeroFromHealth(st).rudEff <= 0.13);
});

test("tiro no profundor tira arfagem, não guinada", () => {
  const st = createPartDamage();
  for (let i = 0; i < 3; i++) applyLocalizedHit(st, { part: "stabL", ...bullet });
  const aero = aeroFromHealth(st);
  assert.ok(aero.elevEff < 0.55, `elevEff ${aero.elevEff}`);
  assert.equal(aero.rudEff, 1);
});

test("asa furada: sustentação assimétrica gradual + tanque vaza", () => {
  const st = createPartDamage();
  applyLocalizedHit(st, { part: "wingL", ...bullet });
  const aero = aeroFromHealth(st);
  assert.ok(aero.liftL < 0.95 && aero.liftL > 0.7, `liftL ${aero.liftL}`);
  assert.equal(aero.liftR, 1);
  assert.ok(st.health.tank < 1);
  // vazamento proporcional ao furo e à pressão; para ao esvaziar
  let fuel = 0.8;
  const ev1 = stepPartDamage(st, 1, { fuelFrac: fuel, gForce: 1, gLimit: 9, airspeed: 120 });
  assert.ok(ev1.leakRate > 0 && ev1.fuelLeakFrac > 0);
  const evDry = stepPartDamage(st, 1, { fuelFrac: 0, gForce: 1, gLimit: 9, airspeed: 120 });
  assert.equal(evDry.fuelLeakFrac, 0);
  const evLow = stepPartDamage(st, 1, { fuelFrac: 0.1, gForce: 1, gLimit: 9, airspeed: 120 });
  assert.ok(evLow.leakRate < ev1.leakRate, "pressão menor vaza menos");
  fuel -= ev1.fuelLeakFrac;
  assert.ok(fuel < 0.8);
});

test("motor atingido perde empuxo aos poucos; canopy vira arrasto", () => {
  const st = createPartDamage();
  applyLocalizedHit(st, { part: "engine", dmg: 30, maxHp: 110, fuelFrac: 0.8 });
  assert.ok(thrustFactor(st) < 0.75 && thrustFactor(st) > 0.3);
  const st2 = createPartDamage();
  for (let i = 0; i < 4; i++) applyLocalizedHit(st2, { part: "canopy", ...bullet });
  assert.equal(st2.health.canopy, 0);
  assert.ok(aeroFromHealth(st2).dragAdd > 0.008);
  assert.equal(systems(st2).radio, false);
});

test("fogo em tanque: espalha, consome e só explode no fim da cadeia", () => {
  const st = createPartDamage();
  // fura o tanque até acender (tiros na asa/fuselagem)
  for (let i = 0; i < 8 && st.fire.tank <= 0; i++) {
    applyLocalizedHit(st, { part: "fuselage", dmg: 30, maxHp: 110, fuelFrac: 0.9 });
  }
  assert.ok(st.fire.tank > 0, "tanque pegou fogo");
  let explodedAt = -1;
  let spread = false;
  for (let t = 0; t < 180; t++) {
    const ev = stepPartDamage(st, 1, { fuelFrac: 0.9, gForce: 1, gLimit: 9, airspeed: 100 });
    if (ev.spreadTo.length) spread = true;
    if (ev.exploded) { explodedAt = t; break; }
  }
  assert.ok(spread, "fogo se espalhou p/ vizinha");
  assert.ok(explodedAt > 10, `explosão só depois da cadeia (t=${explodedAt}s)`);
});

test("tanque seco não pega fogo nem explode; fogo sem combustível apaga", () => {
  const st = createPartDamage();
  for (let i = 0; i < 8; i++) applyLocalizedHit(st, { part: "fuselage", dmg: 30, maxHp: 110, fuelFrac: 0 });
  assert.equal(st.fire.tank, 0);
  st.fire.engine = 0.8;
  for (let t = 0; t < 30; t++) stepPartDamage(st, 1, { fuelFrac: 0, gForce: 1, gLimit: 9, airspeed: 100 });
  assert.equal(st.fire.engine, 0);
});

test("estrutura enfraquecida cede sob G; voo suave preserva", () => {
  const st = createPartDamage();
  for (let i = 0; i < 4; i++) applyLocalizedHit(st, { part: "wingR", ...bullet });
  const h0 = st.health.wingR;
  assert.ok(h0 > 0.3 && h0 < 0.75, `asa ${h0}`);
  stepPartDamage(st, 1, { fuelFrac: 0.5, gForce: 1.2, gLimit: 9, airspeed: 150 });
  assert.equal(st.health.wingR, h0, "1,2 G não machuca");
  let detached: string[] = [];
  for (let t = 0; t < 60 && !detached.length; t++) {
    detached = stepPartDamage(st, 0.5, { fuelFrac: 0.5, gForce: 7.5, gLimit: 9, airspeed: 200 }).detached;
  }
  assert.deepEqual(detached, ["wingR"]);
});

test("hp agregado: tiro em superfície de comando cobra menos que na asa", () => {
  assert.ok(hpScaleForVolume("fin") < 0.65);
  assert.ok(hpScaleForVolume("wingL") > 0.85);
  assert.ok(hpScaleForVolume(undefined) > 0.7);
});

test("sistemas: hidráulica e emergência emergem da saúde", () => {
  const st = createPartDamage();
  assert.equal(systems(st).emergency, false);
  for (let i = 0; i < 5; i++) applyLocalizedHit(st, { part: "engine", dmg: 30, maxHp: 110, fuelFrac: 0.5 });
  const sys = systems(st);
  assert.equal(sys.emergency, true);
  assert.ok(sys.hydraulics < 0.7);
});

test("multiplayer: peça viaja no weapon sem migração", () => {
  assert.equal(encodeHitWeapon("bullet", "fin"), "bullet:fin");
  assert.deepEqual(parseHitWeapon("bullet:fin"), { weapon: "bullet", part: "fin" });
  assert.deepEqual(parseHitWeapon("collision:wingL"), { weapon: "collision", part: "wingL" });
  assert.deepEqual(parseHitWeapon("bullet"), { weapon: "bullet" });
  assert.ok(encodeHitWeapon("collision", "nacelleL").length <= 24);
});
