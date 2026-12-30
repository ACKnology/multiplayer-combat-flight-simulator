// Testes do trem por perna + contato pela pose real + apoio em qualquer
// atitude (Frente 1, itens 1–3 — etapa 2 de 30/12/2026).
// Executar junto dos demais testes puros (node:test), ex.:
//   node --test src/sim/__tests__/gearLegs.test.ts  (com loader TS do projeto)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createGearLegs, stepGearLegs, damageGearLeg, applyLegLoad,
  legCapacityFrac, legSupports, gearIndicator, GEAR_LEG_SHARE,
} from "../gearLegs";
import {
  deriveParams, stepFlight, buildContactPoints,
  type FlightSpec, type FlightState, type FlightInput, type FlightEnv,
} from "../flightModel";

// ---------- máquina de estados da perna ----------

test("comando baixa as três e todas travam (três verdes)", () => {
  const legs = createGearLegs(false);
  for (let t = 0; t < 6; t += 1 / 60) stepGearLegs(legs, true, 1 / 60);
  for (const id of ["nose", "left", "right"] as const) {
    assert.equal(legs[id].pos, 1);
    assert.equal(legs[id].locked, true);
    assert.equal(gearIndicator(legs[id], true), "green");
    assert.equal(legSupports(legs[id]), true);
  }
});

test("perna danificada desce mas NÃO trava (vermelho, sem apoio)", () => {
  const legs = createGearLegs(false);
  damageGearLeg(legs, "nose", 0.8); // saúde 0,2 < limiar da trava
  let failed = false;
  for (let t = 0; t < 8; t += 1 / 60) {
    const ev = stepGearLegs(legs, true, 1 / 60);
    if (ev.justFailedToLock.includes("nose")) failed = true;
  }
  assert.equal(failed, true);
  assert.ok(legs.nose.pos > 0.9 && legs.nose.pos < 1, `pos=${legs.nose.pos}`);
  assert.equal(legs.nose.locked, false);
  assert.equal(legSupports(legs.nose), false);
  assert.equal(gearIndicator(legs.nose, true), "red");
  assert.equal(legs.left.locked, true); // as outras travam normal
});

test("perna emperrada fica onde está", () => {
  const legs = createGearLegs(false);
  legs.left.pos = 0.4;
  damageGearLeg(legs, "left", 0.95); // saúde 0,05: atuador morto
  for (let t = 0; t < 4; t += 1 / 60) stepGearLegs(legs, true, 1 / 60);
  assert.equal(legs.left.pos, 0.4);
  assert.equal(legs.left.locked, false);
});

test("dano total colapsa a perna e ela dobra", () => {
  const legs = createGearLegs(true);
  assert.equal(damageGearLeg(legs, "right", 1), true);
  assert.equal(legs.right.collapsed, true);
  assert.equal(legSupports(legs.right), false);
  for (let t = 0; t < 3; t += 1 / 60) stepGearLegs(legs, true, 1 / 60);
  assert.ok(legs.right.pos < 0.3, `pos=${legs.right.pos}`);
  assert.equal(gearIndicator(legs.right, true), "red");
});

test("capacidade: íntegra aguenta múltiplos da carga de repouso; danificada, não", () => {
  assert.ok(legCapacityFrac("left", 1) > GEAR_LEG_SHARE.left * 3);
  assert.ok(legCapacityFrac("left", 0.2) < GEAR_LEG_SHARE.left * 1.6);
  assert.ok(legCapacityFrac("nose", 1) > legCapacityFrac("nose", 0.3));
});

test("colapso sob peso exige sobrecarga SUSTENTADA (pico do toque não derruba)", () => {
  const legs = createGearLegs(true);
  damageGearLeg(legs, "left", 0.75); // saúde 0,25, ainda travada
  const cap = legCapacityFrac("left", legs.left.health);
  // pico breve acima da capacidade: não colapsa
  assert.equal(applyLegLoad(legs, "left", cap * 1.3, 1 / 60), false);
  assert.equal(legs.left.collapsed, false);
  // carga sustentada acima da capacidade: colapsa
  let collapsed = false;
  for (let t = 0; t < 1 && !collapsed; t += 1 / 60) {
    collapsed = applyLegLoad(legs, "left", cap * 1.3, 1 / 60);
  }
  assert.equal(collapsed, true);
  assert.equal(legSupports(legs.left), false);
});

test("perna íntegra sob carga de repouso nunca colapsa", () => {
  const legs = createGearLegs(true);
  for (let t = 0; t < 10; t += 1 / 60) {
    assert.equal(applyLegLoad(legs, "left", GEAR_LEG_SHARE.left, 1 / 60), false);
    assert.equal(applyLegLoad(legs, "nose", GEAR_LEG_SHARE.nose, 1 / 60), false);
  }
});

// ---------- seleção de pontos de contato (pose real) ----------

const spec: FlightSpec = {
  length: 15.06, span: 9.96, gearHeight: 1.75, mass: 12000,
  wingArea: 27.9, stallSpeed: 62, pitchRate: 1.1, rollRate: 3, yawRate: 0.6,
  gLimit: 9, cd0: 0.02, aStall: 0.42, rollStab: 0.4, tailStrike: 0.25,
  propeller: false, supersonic: true,
};
const params = deriveParams(spec);
const env: FlightEnv = { rho: 1.225, wind: { x: 0, y: 0, z: 0 }, groundHeight: () => 0 };
const baseInp: FlightInput = {
  pitch: 0, roll: 0, yaw: 0, thrustN: 0, flaps: 0, spoiler: 0, gearPos: 1,
  brake: true, steer: 0, grip: 1, offroad: false, controlEff: 1, arcade: false,
};

test("contato só da perna baixada E travada (fim da roda invisível)", () => {
  const legs = createGearLegs(true);
  legs.nose.locked = false; legs.nose.pos = 0.93; // desceu, não travou
  legs.right.collapsed = true; legs.right.locked = false; legs.right.pos = 0.18;
  const pts = buildContactPoints(spec, params, { gearPos: 0.7, gearLegs: legs, allAttitudeContact: true });
  const kinds = pts.map((c) => c.kind);
  assert.ok(!kinds.includes("nose"), "bequilha sem trava não apoia");
  assert.ok(!kinds.includes("mainR"), "principal colapsado não apoia");
  assert.ok(kinds.includes("mainL"), "principal travado apoia");
});

test("modo clássico mantém os três pontos juntos com gearPos > 0,7", () => {
  const pts = buildContactPoints(spec, params, { gearPos: 0.8 });
  const kinds = pts.map((c) => c.kind);
  assert.ok(kinds.includes("nose") && kinds.includes("mainL") && kinds.includes("mainR"));
  assert.ok(!kinds.includes("canopy"), "clássico não tem pontos de dorso");
});

test("qualquer atitude: dorso/canopy/deriva existem e canopy/deriva cedem mais", () => {
  const pts = buildContactPoints(spec, params, { gearPos: 0, gearLegs: createGearLegs(false), allAttitudeContact: true });
  const by = (k: string) => pts.find((c) => c.kind === k);
  assert.ok(by("canopy") && by("fin") && by("dorsal") && by("side"));
  assert.ok(by("canopy")!.strengthFrac < by("dorsal")!.strengthFrac);
  assert.ok(by("fin")!.strengthFrac < by("dorsal")!.strengthFrac);
  assert.ok(by("canopy")!.r.y > 0 && by("fin")!.r.y > by("canopy")!.r.y);
});

// ---------- emergência: embicar / tombar / dorso ----------

const pitchOf = (st: FlightState) => {
  const q = st.quat;
  const fy = 2 * (q.y * q.z - q.x * q.w);
  return Math.asin(Math.max(-1, Math.min(1, -fy)));
};
const bankOf = (st: FlightState) => {
  const q = st.quat;
  const rx = 1 - 2 * (q.y * q.y + q.z * q.z);
  const ry = 2 * (q.x * q.y + q.z * q.w);
  return Math.atan2(-ry, rx);
};
const groundState = (v = 0): FlightState => ({
  pos: { x: 0, y: spec.gearHeight, z: 0 }, vel: { x: 0, y: 0, z: -v },
  quat: { x: 0, y: 0, z: 0, w: 1 }, omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
});

test("sem bequilha: embica e apoia no nariz/barriga, sem afundar", () => {
  const legs = createGearLegs(true);
  damageGearLeg(legs, "nose", 1);
  const st = groundState(0);
  let ev = stepFlight(st, spec, params, 12000, { ...baseInp, gearLegs: legs, allAttitudeContact: true }, env, 1 / 60);
  for (let t = 0; t < 5; t += 1 / 60) {
    stepGearLegs(legs, true, 1 / 60);
    ev = stepFlight(st, spec, params, 12000, { ...baseInp, gearLegs: legs, allAttitudeContact: true }, env, 1 / 60);
  }
  assert.ok(pitchOf(st) < -0.04, `pitch=${pitchOf(st).toFixed(3)} rad (nariz p/ baixo)`);
  assert.ok(ev.noseContact || ev.bellyContact, "nariz/barriga apoiando");
  assert.ok(st.pos.y > 0.5 && st.pos.y < spec.gearHeight + 0.3, `y=${st.pos.y.toFixed(2)}`);
});

test("sem bequilha na frenagem: embica, arrasta e para (sem explodir no modelo)", () => {
  const legs = createGearLegs(true);
  damageGearLeg(legs, "nose", 1);
  const st = groundState(30);
  let sawScrape = false;
  let ev = stepFlight(st, spec, params, 12000, { ...baseInp, gearLegs: legs, allAttitudeContact: true }, env, 1 / 60);
  for (let t = 0; t < 12; t += 1 / 60) {
    stepGearLegs(legs, true, 1 / 60);
    ev = stepFlight(st, spec, params, 12000, { ...baseInp, gearLegs: legs, allAttitudeContact: true }, env, 1 / 60);
    if (ev.scrapeSpeed > 3) sawScrape = true;
  }
  assert.ok(Math.hypot(st.vel.x, st.vel.z) < 3, `gs=${Math.hypot(st.vel.x, st.vel.z).toFixed(1)}`);
  assert.ok(pitchOf(st) < -0.03, `pitch=${pitchOf(st).toFixed(3)}`);
  assert.ok(sawScrape, "arrastou o nariz/barriga (faísca/dano progressivo no engine)");
});

test("sem um principal: tomba p/ o lado até a ponta da asa apoiar", () => {
  const legs = createGearLegs(true);
  damageGearLeg(legs, "left", 1);
  const st = groundState(0);
  let ev = stepFlight(st, spec, params, 12000, { ...baseInp, gearLegs: legs, allAttitudeContact: true }, env, 1 / 60);
  for (let t = 0; t < 6; t += 1 / 60) {
    stepGearLegs(legs, true, 1 / 60);
    ev = stepFlight(st, spec, params, 12000, { ...baseInp, gearLegs: legs, allAttitudeContact: true }, env, 1 / 60);
  }
  assert.ok(bankOf(st) < -0.06, `bank=${bankOf(st).toFixed(3)} rad (asa esquerda p/ baixo)`);
  assert.ok(ev.wingtipContact || ev.bellyContact, "ponta da asa/lateral apoiando");
  assert.ok(st.pos.y > 0.4, `y=${st.pos.y.toFixed(2)} (não afundou)`);
});

test("pouso de dorso: apoia em canopy/deriva/dorso e assenta invertido", () => {
  const legs = createGearLegs(false);
  const st: FlightState = {
    pos: { x: 0, y: 2.4, z: 0 }, vel: { x: 0, y: -1, z: -8 },
    quat: { x: 0, y: 0, z: 1, w: 0 }, // rolado 180°: dorso p/ baixo
    omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
  };
  let ev = stepFlight(st, spec, params, 12000, { ...baseInp, gearPos: 0, gearLegs: legs, allAttitudeContact: true }, env, 1 / 60);
  let sawTop = false;
  for (let t = 0; t < 8; t += 1 / 60) {
    ev = stepFlight(st, spec, params, 12000, { ...baseInp, gearPos: 0, gearLegs: legs, allAttitudeContact: true }, env, 1 / 60);
    if (ev.topContact) sawTop = true;
  }
  assert.ok(sawTop, "dorso/canopy/deriva tocaram o solo");
  assert.ok(st.pos.y > 0.3 && st.pos.y < 2.2, `y=${st.pos.y.toFixed(2)} (assentado, sem atravessar o solo)`);
  const upY = 1 - 2 * (st.quat.x ** 2 + st.quat.z ** 2);
  assert.ok(upY < -0.3, `upY=${upY.toFixed(2)} (continua de dorso)`);
  assert.ok(Math.hypot(st.vel.x, st.vel.y, st.vel.z) < 4, "parou de arrastar");
});

test("três pernas travadas: repouso normal, cargas nas frações esperadas", () => {
  const legs = createGearLegs(true);
  const st = groundState(0);
  let ev = stepFlight(st, spec, params, 12000, { ...baseInp, gearLegs: legs, allAttitudeContact: true }, env, 1 / 60);
  for (let t = 0; t < 4; t += 1 / 60) {
    ev = stepFlight(st, spec, params, 12000, { ...baseInp, gearLegs: legs, allAttitudeContact: true }, env, 1 / 60);
  }
  assert.ok(Math.abs(pitchOf(st)) < 0.03 && Math.abs(bankOf(st)) < 0.03);
  assert.ok(ev.legContact.nose && ev.legContact.left && ev.legContact.right);
  assert.ok(ev.legLoads.left > 0.25 && ev.legLoads.left < 0.6, `carga esq=${ev.legLoads.left.toFixed(2)}`);
  assert.ok(ev.legLoads.nose > 0.04 && ev.legLoads.nose < 0.35, `carga bequilha=${ev.legLoads.nose.toFixed(2)}`);
});
