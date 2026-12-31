// Advecção unificada: perto segue a trajetória, longe anda com o vento.
import { test } from "node:test";
import assert from "node:assert/strict";
import { entrainK, relaxVel, windDisplacement, ADVECT_TAU } from "../advection";
import { stepWetness, dropFlowDir, dropFlowSpeed01 } from "../windshieldRain";

const wind = { x: 30, z: 0 }; // vento forte de altitude

test("logo atrás da aeronave o vento quase não deslocou a esteira", () => {
  // 2 s atrás (aeronave a 250 m/s = 500 m atrás): sem entrainment
  // seriam 60 m p/ o lado (curva imediata); com tau do contrail, <8 m.
  const d = windDisplacement(wind, 2, ADVECT_TAU.contrail);
  assert.ok(d.x < 8, `deslocamento ${d.x}`);
  assert.ok(d.x > 0);
});

test("lá para trás o material anda com o vento cheio", () => {
  const d120 = windDisplacement(wind, 120, ADVECT_TAU.contrail);
  const d60 = windDisplacement(wind, 60, ADVECT_TAU.contrail);
  // entre 60 e 120 s o deslocamento é ~vento × tempo
  assert.ok(Math.abs((d120.x - d60.x) - 30 * 60) < 30 * 2);
  assert.equal(entrainK(60, ADVECT_TAU.contrail) > 0.99, true);
});

test("fumaça nasce p/ trás e relaxa p/ o MESMO vento do contrail", () => {
  // jato p/ trás (−z) + vento p/ +x: no fim, fumaça e contrail
  // derivam na mesma direção (a do vento)
  let v = { x: 0, z: -50 };
  for (let i = 0; i < 900; i++) v = relaxVel(v.x, v.z, wind, 1 / 60, ADVECT_TAU.damageSmoke);
  assert.ok(Math.abs(v.x - 30) < 1.5 && Math.abs(v.z) < 1.5, JSON.stringify(v));
  const d = windDisplacement(wind, 30, ADVECT_TAU.damageSmoke, { x: 0, z: -50 });
  assert.ok(d.x > 700); // dominado pelo vento, não pelo jato inicial
});

test("para-brisa: molha com chuva, seca em voo sem chuva", () => {
  let wet = 0;
  for (let i = 0; i < 300; i++) wet = stepWetness(wet, 0.8, 60, 1 / 60);
  assert.ok(wet > 0.85, `wet ${wet}`);
  for (let i = 0; i < 600; i++) wet = stepWetness(wet, 0, 120, 1 / 60);
  assert.ok(wet < 0.35, `wet ${wet}`);
  // parado sem chuva seca bem mais devagar
  let wet2 = 1;
  for (let i = 0; i < 600; i++) wet2 = stepWetness(wet2, 0, 0, 1 / 60);
  assert.ok(wet2 > 0.8);
});

test("gotas: gravidade p/ baixo parado, fluxo p/ trás em voo", () => {
  assert.equal(dropFlowDir(0), -1);
  assert.equal(dropFlowDir(120), 1);
  assert.ok(Math.abs(dropFlowDir(26)) < 0.2); // transição ~pendurada
  assert.ok(dropFlowSpeed01(120) > dropFlowSpeed01(26));
});
