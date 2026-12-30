// Testes dos efeitos calculados (Frente 3, itens 1–2 — etapa 3 de
// 30/12/2026): exaustão dinâmica e condensação pelo ponto de orvalho.
// Executar junto dos demais testes puros (node:test), ex.:
//   node --test src/sim/__tests__/effectsPhysics.test.ts  (com loader TS do projeto)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ambientAtAltitude, condensationStrengths, dewPointC, saturationVaporPressureHpa,
  type AmbientAir,
} from "../condensation";
import { exhaustClassFor, exhaustPlume, type ExhaustInput } from "../exhaust";

const amb = (tempC: number, rh01: number, h = 0, ambientTempC = tempC, pressureHpa = 1013): AmbientAir =>
  ambientAtAltitude({
    surfaceTempC: tempC, surfaceRh01: rh01, heightAboveSurfaceM: h,
    ambientTempC, ambientPressureHpa: pressureHpa,
  });

const HUMID = amb(25, 0.85); // spread ~2,7 °C
const DRY = amb(25, 0.3); // spread ~18,8 °C
const cond = (ambient: AmbientAir, gForce: number, alphaRad: number, mach: number, speedMs: number) =>
  condensationStrengths({ gForce, alphaRad, mach, speedMs, ambient });

// ---------------------------------------------------------- ponto de orvalho
test("orvalho Magnus: 25 °C/85% UR ≈ 22,3 °C; saturado = temperatura; seco afasta", () => {
  assert.ok(Math.abs(dewPointC(25, 0.85) - 22.3) < 0.2);
  assert.ok(Math.abs(dewPointC(20, 1) - 20) < 0.01);
  assert.ok(dewPointC(25, 0.3) < 7);
  assert.ok(saturationVaporPressureHpa(25) > 31 && saturationVaporPressureHpa(25) < 32);
});

test("ambiente no solo = meteorologia de superfície; altitude seca e abre o spread", () => {
  assert.ok(Math.abs(HUMID.rh01 - 0.85) < 1e-9);
  assert.ok(Math.abs(HUMID.spreadC - 2.7) < 0.2);
  const a3000 = amb(25, 0.85, 3000, 5.5, 701);
  const a8000 = amb(25, 0.85, 8000, -27, 356);
  assert.ok(a3000.rh01 < HUMID.rh01 && a3000.spreadC > HUMID.spreadC);
  assert.ok(a8000.rh01 < a3000.rh01 && a8000.spreadC > a3000.spreadC);
});

// ------------------------------------------------------------- condensação
test("dia seco: nada condensa, nem a 7G, nem alfa alto, nem Mach 1", () => {
  assert.equal(cond(DRY, 7, 0.2, 0.6, 204).wingtip, 0);
  assert.equal(cond(DRY, 7, 0.2, 0.6, 204).wingMist, 0);
  assert.equal(cond(DRY, 1.5, 0.25, 0.35, 120).wingtip, 0);
  assert.equal(cond(DRY, 1, 0.03, 0.99, 337).vaporCone, 0);
});

test("dia úmido: ponta condensa cedo (~4G) e forte a 7G; cruzeiro limpo não", () => {
  assert.equal(cond(HUMID, 1, 0.03, 0.8, 272).wingtip, 0);
  const g4 = cond(HUMID, 4, 0.12, 0.55, 187).wingtip;
  const g7 = cond(HUMID, 7, 0.2, 0.6, 204).wingtip;
  assert.ok(g4 > 0.25, `4G=${g4}`);
  assert.ok(g7 > 0.75, `7G=${g7}`);
  assert.ok(g7 > g4);
});

test("dia úmido: névoa sobre a asa só em curva forte (novo)", () => {
  assert.equal(cond(HUMID, 2.5, 0.08, 0.5, 170).wingMist, 0);
  assert.ok(cond(HUMID, 5, 0.15, 0.55, 187).wingMist > 0.1);
  assert.ok(cond(HUMID, 7, 0.2, 0.6, 204).wingMist > 0.45);
  // névoa é mais fraca que a fita de ponta na mesma curva
  const c = cond(HUMID, 7, 0.2, 0.6, 204);
  assert.ok(c.wingMist < c.wingtip);
});

test("alfa alto em baixa velocidade: núcleo do vórtice condensa no úmido, não no seco", () => {
  assert.ok(cond(HUMID, 1.5, 0.25, 0.35, 120).wingtip > 0.4);
  assert.ok(cond(HUMID, 1.2, 0.3, 0.29, 100).wingtip > 0.4);
});

test("cone transônico pelo orvalho: pico em Mach ~0,99 no úmido, some longe e no seco", () => {
  assert.ok(cond(HUMID, 1, 0.03, 0.99, 337).vaporCone > 0.85);
  assert.ok(cond(HUMID, 1, 0.03, 0.92, 313).vaporCone < cond(HUMID, 1, 0.03, 0.99, 337).vaporCone);
  assert.equal(cond(HUMID, 1, 0.03, 0.85, 289).vaporCone, 0);
  assert.equal(cond(HUMID, 1, 0.03, 1.15, 391).vaporCone, 0);
  // umidade média (55%): cone existe mas bem mais fraco que no úmido
  const mid = cond(amb(25, 0.55), 1, 0.03, 0.99, 337).vaporCone;
  assert.ok(mid > 0.3 && mid < 0.75, `mid=${mid}`);
});

test("altitude: mesmo 5G condensa menos (ar seco/rarefeito abre o spread)", () => {
  const sea = cond(HUMID, 5, 0.15, 0.55, 187).wingtip;
  const high = cond(amb(25, 0.85, 8000, -27, 356), 5, 0.15, 0.55, 187).wingtip;
  assert.ok(high < sea);
  assert.equal(high, 0);
});

// ---------------------------------------------------------------- exaustão
const fighter = (patch: Partial<ExhaustInput> = {}): ExhaustInput => ({
  engineOn: true, rpm: 1, eng: 0.9, afterburnerActive: false,
  propeller: false, afterburner: true, spanM: 9.96, thrustN: 76000,
  exhaustCount: 1, ambient: amb(25, 0.6), rhoKgM3: 1.18, ...patch,
});

test("classe da turbina pela ficha: pistão, caça c/ PC, bypass grande, jato comum", () => {
  assert.equal(exhaustClassFor({ propeller: true, afterburner: false, spanM: 11, thrustN: 2550 }), "piston");
  assert.equal(exhaustClassFor({ propeller: false, afterburner: true, spanM: 9.96, thrustN: 76000 }), "fighter");
  assert.equal(exhaustClassFor({ propeller: false, afterburner: false, spanM: 35.8, thrustN: 215000 }), "bypass");
  assert.equal(exhaustClassFor({ propeller: false, afterburner: false, spanM: 17.53, thrustN: 80000 }), "jet");
});

test("regime manda na temperatura e na força: marcha lenta < militar < pós-combustão", () => {
  const idle = exhaustPlume(fighter({ eng: 0, rpm: 0.18 }));
  const mil = exhaustPlume(fighter());
  const ab = exhaustPlume(fighter({ eng: 1, afterburnerActive: true }));
  assert.equal(Math.round(idle.exitTempC), 420);
  assert.equal(Math.round(mil.exitTempC), 720);
  assert.equal(Math.round(ab.exitTempC), 1750);
  assert.ok(idle.strength > 0.1 && idle.strength < 0.35, `idle=${idle.strength}`);
  assert.ok(mil.strength > 1 && ab.strength >= mil.strength);
  assert.ok(ab.lengthM >= mil.lengthM && mil.lengthM > idle.lengthM);
  assert.ok(ab.speedScale > mil.speedScale && mil.speedScale > idle.speedScale);
  // pico perto do bocal quando a pluma é longa; raio abre ao longo dela
  assert.ok(mil.peakFrac < 0.2 && mil.radiusEndM > mil.radiusM * 2);
});

test("motor desligado/planando = zero (força e comprimento)", () => {
  const off = exhaustPlume(fighter({ engineOn: false, eng: 0, rpm: 0.02 }));
  assert.equal(off.strength, 0);
  assert.equal(off.lengthM, 0);
  const spoolingDown = exhaustPlume(fighter({ engineOn: false, eng: 0, rpm: 0.1 }));
  assert.equal(spoolingDown.strength, 0);
});

test("dia frio = contraste maior; altitude/ar rarefeito = mais fraco", () => {
  const cold = exhaustPlume(fighter({ ambient: amb(-10, 0.6), rhoKgM3: 1.34 })).strength;
  const hot = exhaustPlume(fighter({ ambient: amb(40, 0.6), rhoKgM3: 1.13 })).strength;
  assert.ok(cold > hot, `frio=${cold} quente=${hot}`);
  const sea = exhaustPlume(fighter()).strength;
  const high = exhaustPlume(fighter({
    ambient: amb(25, 0.85, 8000, -27, 356), rhoKgM3: 0.5,
  })).strength;
  assert.ok(high < sea * 0.6, `altitude=${high} mar=${sea}`);
});

test("bypass sai mais frio/fraco que caça; pistão é pluma pequena e sutil", () => {
  const bypass = exhaustPlume(fighter({
    afterburner: false, spanM: 35.8, thrustN: 215000, exhaustCount: 2,
  }));
  assert.equal(bypass.exhaustClass, "bypass");
  assert.equal(Math.round(bypass.exitTempC), 480);
  assert.ok(bypass.strength < exhaustPlume(fighter()).strength);
  const piston = exhaustPlume(fighter({
    propeller: true, afterburner: false, spanM: 11, thrustN: 2550,
  }));
  assert.equal(piston.exhaustClass, "piston");
  assert.ok(piston.strength < 0.5 && piston.lengthM < 4 && piston.radiusM < 0.1);
});

test("umidade do ambiente entra na conta (ar úmido: contraste um pouco menor)", () => {
  const dryAir = exhaustPlume(fighter({ ambient: amb(30, 0.15), rhoKgM3: 1.16 })).strength;
  const wetAir = exhaustPlume(fighter({ ambient: amb(30, 0.95), rhoKgM3: 1.16 })).strength;
  assert.ok(wetAir < dryAir);
});
