// Testes do sistema de dano realista (damageModel + perda aerodinâmica).
// Executar: node scripts/test-flight.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyImpact, aeroDamage, stepOverspeed, type OverspeedState, type PartId } from "../damageModel";
import { byId, computeMassKg } from "../aircraft";
import { deriveParams, stepFlight, type FlightState, type FlightInput } from "../flightModel";

test("toque normal é leve, sem quebra nem explosão", () => {
  const r = classifyImpact({ normalSpeed: 2, tangentialSpeed: 55, surface: "paved", contact: "gear" });
  assert.equal(r.cls, "leve");
  assert.equal(r.explode, false);
  assert.equal(r.wrecked, false);
  assert.deepEqual(r.parts, []);
});

test("pouso muito forte quebra peça e pode inutilizar sem explodir", () => {
  const r = classifyImpact({ normalSpeed: 7, tangentialSpeed: 25, surface: "paved", contact: "wingtipL" });
  assert.equal(r.cls, "moderado");
  assert.deepEqual(r.parts, ["wingL"]);
  assert.equal(r.explode, false);
  const forte = classifyImpact({ normalSpeed: 18, tangentialSpeed: 50, surface: "paved", contact: "belly", belly: true });
  assert.equal(forte.cls, "forte");
  assert.equal(forte.wrecked, true);
  assert.equal(forte.explode, false); // amassa/despedaça, não vira bomba
});

test("só impacto catastrófico em terra explode", () => {
  const r = classifyImpact({ normalSpeed: 60, tangentialSpeed: 80, surface: "dirt", contact: "nose" });
  assert.equal(r.cls, "catastrofico");
  assert.equal(r.explode, true);
  assert.equal(r.wrecked, true);
});

test("água nunca explode: splash proporcional, amerissagem suave sem fogo", () => {
  const suave = classifyImpact({ normalSpeed: 2.5, tangentialSpeed: 45, surface: "water", contact: "belly", belly: true });
  assert.equal(suave.explode, false);
  assert.equal(suave.wrecked, true);
  assert.ok(suave.splash > 0);
  const queda = classifyImpact({ normalSpeed: 70, tangentialSpeed: 90, surface: "water", contact: "nose" });
  assert.equal(queda.cls, "catastrofico");
  assert.equal(queda.explode, false); // nem mergulho vertical explode na água
  assert.ok(queda.splash > suave.splash);
});

test("colisão moderada com outra aeronave quebra a peça do lado do impacto", () => {
  const r = classifyImpact({ normalSpeed: 9, tangentialSpeed: 6, surface: "aircraft", contact: "sideR" });
  assert.equal(r.cls, "moderado");
  assert.deepEqual(r.parts, ["wingR"]);
  const encostao = classifyImpact({ normalSpeed: 2, tangentialSpeed: 2, surface: "aircraft", contact: "sideL" });
  assert.equal(encostao.cls, "leve");
  assert.deepEqual(encostao.parts, []);
});

test("overspeed prolongado arranca peça; alivia ao reduzir", () => {
  const st: OverspeedState = { stress: 0, warning: 0 };
  const lost = new Set<PartId>();
  let shed: PartId | null = null;
  for (let t = 0; t < 30 && !shed; t += 1 / 60) shed = stepOverspeed(st, 1.06, 1 / 60, lost);
  assert.ok(shed, "overspeed prolongado deve arrancar uma peça");
  assert.ok(st.warning > 0);
  const st2: OverspeedState = { stress: 0.5, warning: 0 };
  for (let t = 0; t < 5; t += 1 / 60) stepOverspeed(st2, 0.9, 1 / 60, lost);
  assert.ok(st2.stress < 0.5, "esforço alivia abaixo do limite");
  // muito acima quebra bem mais rápido que um pouco acima
  const rapido: OverspeedState = { stress: 0, warning: 0 };
  let tRapido = 0;
  while (!stepOverspeed(rapido, 1.3, 1 / 60, lost) && tRapido < 30) tRapido += 1 / 60;
  assert.ok(tRapido < 5, `overspeed forte quebrou em ${tRapido}s`);
});

test("perda aerodinâmica: asa fora = sustentação assimétrica e rolagem", () => {
  const d = aeroDamage(new Set<PartId>(["wingL"]));
  assert.ok(d.liftL < 0.3 && d.liftR === 1);
  assert.equal(aeroDamage(new Set<PartId>(["elevator"])).elevEff < 0.2, true);
  assert.equal(aeroDamage(new Set<PartId>(["rudder"])).rudEff < 0.2, true);
  assert.equal(aeroDamage(new Set<PartId>(["flapL"])).flapL, 0);

  // no modelo por pontos: sem asa esquerda, rola para a esquerda
  const spec = byId("f16");
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const st: FlightState = {
    pos: { x: 0, y: 900, z: 0 }, vel: { x: 0, y: 0, z: -120 },
    quat: { x: Math.sin(0.03), y: 0, z: 0, w: Math.cos(0.03) },
    omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
  };
  const inp: FlightInput = {
    pitch: 0, roll: 0, yaw: 0, thrustN: 40000, flaps: 0, spoiler: 0, gearPos: 0,
    brake: false, steer: 0, grip: 1, offroad: false, controlEff: 1, arcade: false,
    dmg: aeroDamage(new Set<PartId>(["wingL"])),
  };
  const env = { rho: 1.1, wind: { x: 0, y: 0, z: 0 }, groundHeight: () => 0 };
  for (let t = 0; t < 1.2; t += 1 / 60) stepFlight(st, spec, p, m, inp, env, 1 / 60);
  // omega.z > 0 = rolagem p/ esquerda (asa esquerda p/ baixo) neste referencial
  assert.ok(Math.abs(st.omega.z) > 0.08, `esperava rolagem por assimetria, omega.z=${st.omega.z}`);
});

test("cratera/buraco rolando NÃO explode: quebra trem, no máximo amassa", () => {
  for (const gs of [30, 55, 75, 100, 130]) {
    const r = classifyImpact({ normalSpeed: Math.min(gs * 0.16, 16), tangentialSpeed: gs, surface: "paved", contact: "gear" });
    assert.equal(r.explode, false, `gs=${gs} explodiu`);
  }
  const asa = classifyImpact({ normalSpeed: 25 * 0.18, tangentialSpeed: 25, surface: "paved", contact: "wingtipR" });
  assert.equal(asa.explode, false); // asa no solo a 90 km/h não é bomba
  const mergulho = classifyImpact({ normalSpeed: 65, tangentialSpeed: 90, surface: "dirt", contact: "nose" });
  assert.equal(mergulho.explode, true); // catastrófico de verdade explode
});

// ------------------------------------------------ itens 7: despedaçar + combustível
import { BREAKUP_PARTS, explosionSize, explosionThreshold } from "../damageModel";

test("impacto duro no solo DESPEDAÇA por completo, exploda ou não", () => {
  const forte = classifyImpact({ normalSpeed: 24, tangentialSpeed: 8, surface: "dirt", contact: "nose", fuelKg: 3200, span: 10 });
  assert.equal(forte.cls, "forte");
  assert.equal(forte.wrecked, true);
  assert.equal(forte.explode, false);
  for (const p of ["wingL", "wingR", "cockpit", "gearL", "gearR", "elevator", "rudder"] as const) {
    assert.ok(forte.breakup.includes(p), `faltou ${p} no despedaçamento`);
    assert.ok(forte.parts.includes(p));
  }
  assert.ok(forte.fire > 0.5, `fogo do destroço fraco: ${forte.fire}`);
  // queda vertical de barriga (gs baixo) também despedaça
  const barriga = classifyImpact({ normalSpeed: 20, tangentialSpeed: 3, surface: "dirt", contact: "belly", belly: true, fuelKg: 3200, span: 10 });
  assert.equal(barriga.wrecked, true);
  assert.deepEqual(barriga.breakup, [...BREAKUP_PARTS]);
});

test("explosão proporcional a combustível × velocidade, qualquer aeronave", () => {
  // caça rápido e cheio: explosãozona
  const caca = classifyImpact({ normalSpeed: 85, tangentialSpeed: 60, surface: "dirt", contact: "nose", fuelKg: 3200, span: 10 });
  assert.equal(caca.explode, true);
  assert.ok(caca.blastSize > 50, `bola pequena p/ caça cheio rápido: ${caca.blastSize}`);
  // Cessna lento com pouco combustível: despedaça/pega fogo, sem espetáculo
  const cessna = classifyImpact({ normalSpeed: 26, tangentialSpeed: 30, surface: "dirt", contact: "nose", fuelKg: 60, span: 11 });
  assert.equal(cessna.wrecked, true);
  assert.equal(cessna.explode, false);
  assert.ok(cessna.fire < caca.fire);
  // nem mergulho forte de Cessna seco vira bola espetacular
  const cessnaForte = classifyImpact({ normalSpeed: 55, tangentialSpeed: 35, surface: "dirt", contact: "nose", fuelKg: 40, span: 11 });
  assert.equal(cessnaForte.explode, false);
  // mesmo impacto, mais combustível = bola maior (737 cheio >> Cessna)
  assert.ok(explosionSize(35.8, 16500, 70) > explosionSize(11, 160, 70) * 3);
  assert.ok(explosionThreshold(16500, "nose") < explosionThreshold(160, "nose"));
  // caça quase seco no mesmo mergulho explode menos/não explode
  const seco = classifyImpact({ normalSpeed: 60, tangentialSpeed: 40, surface: "dirt", contact: "nose", fuelKg: 80, span: 10 });
  assert.equal(seco.explode, false);
});

test("pancada moderada perde peça e integridade, sem explodir nem despedaçar tudo", () => {
  const r = classifyImpact({ normalSpeed: 11, tangentialSpeed: 20, surface: "paved", contact: "nose", fuelKg: 3200, span: 10 });
  assert.equal(r.cls, "moderado");
  assert.deepEqual(r.parts, ["cockpit"]);
  assert.equal(r.wrecked, false);
  assert.equal(r.explode, false);
  assert.ok(r.hpFrac > 0.4 && r.hpFrac < 0.75);
  assert.deepEqual(r.breakup, []);
});

test("água forte despedaça no splash, sem fogo nem explosão", () => {
  const r = classifyImpact({ normalSpeed: 40, tangentialSpeed: 60, surface: "water", contact: "nose", fuelKg: 3200, span: 10 });
  assert.equal(r.explode, false);
  assert.equal(r.fire, 0);
  assert.ok(r.breakup.length >= 7);
  assert.ok(r.splash > 0.8);
});
