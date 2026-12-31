// Testes do campo meteorológico único — etapa 9 (radar WX orgânico,
// sombra de nuvem, cortina/virga, precipitação localizada).
// Executar: node scripts/test-flight.mjs (agrupa todos os __tests__/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  beamHeightM, cellPrecipRateMmH, cloudShadowOf, dbzColor,
  freezingLevelM, groundEchoDbz, localPrecipAt, pathAttenuationDb,
  precipCurtainOf, precipKindOf, precipRateAt, reflectivityDbz,
  specificAttenuationDbPerKm, tiltFactor,
  type WxCell, type WxPrecipInput,
} from "../wxField";

const near = (a: number, b: number, tol: number, msg: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

const cell = (p: Partial<WxCell>): WxCell => ({
  x: 0, z: 0, rx: 1300, rz: 1300, baseM: 900, topM: 5600,
  kind: "cb", intensity: 0.95, fade: 1, seed: 7, ...p,
});
const wx = (p: Partial<WxPrecipInput>): WxPrecipInput => ({
  precipMmH: 25, snowCmH: 0, hail01: 0.25, thunder: true, code: 95,
  humidity01: 0.86, tempC: 24, windX: 6, windZ: 2, ...p,
});
const DRY = wx({ precipMmH: 0, hail01: 0, thunder: false, code: 1, humidity01: 0.45 });

test("dBZ por taxa (Marshall–Palmer): verde→amarelo→vermelho", () => {
  near(reflectivityDbz(1), 23, 0.2, "1 mm/h ≈ 23 dBZ");
  near(reflectivityDbz(6), 35.4, 0.3, "6 mm/h ≈ 35 dBZ");
  near(reflectivityDbz(25), 45.4, 0.3, "25 mm/h ≈ 45 dBZ");
  assert.ok(reflectivityDbz(0) < 0, "sem chuva, sem eco");
  // granizo reflete muito mais; neve, menos
  assert.ok(reflectivityDbz(14, "hail", 1) > reflectivityDbz(14) + 10);
  assert.ok(reflectivityDbz(4, "snow") < reflectivityDbz(4));
  // paleta: bordas verdes, meio amarelo, núcleo vermelho/magenta
  const green = dbzColor(24), yellow = dbzColor(37), red = dbzColor(50), mag = dbzColor(63);
  assert.ok(green.g > green.r && green.a > 0.3, "verde nas bordas");
  assert.ok(yellow.r > 200 && yellow.g > 140 && yellow.b < 60, "amarelo no meio");
  assert.ok(red.r > 200 && red.g < 90, "vermelho no núcleo");
  assert.ok(mag.r > 180 && mag.b > 120, "magenta no extremo");
  assert.equal(dbzColor(5).a, 0, "abaixo do limiar some");
});

test("célula só precipita com potencial regional; cirrus nunca", () => {
  assert.ok(cellPrecipRateMmH(cell({}), wx({})) > 18, "CB de tempestade despeja");
  assert.equal(cellPrecipRateMmH(cell({}), DRY), 0, "CB sem potencial não chove");
  assert.equal(
    cellPrecipRateMmH(cell({ kind: "cumulus", intensity: 0.2, topM: 2200 }), DRY), 0,
    "cumulus de tempo bom: nuvem sem precipitação, radar não vê",
  );
  assert.equal(cellPrecipRateMmH(cell({ kind: "cirrus", baseM: 7500, topM: 8200 }), wx({})), 0);
  const strat = cellPrecipRateMmH(cell({ kind: "stratus", intensity: 0.6, topM: 1600 }), wx({ precipMmH: 8, thunder: false, code: 63, hail01: 0 }));
  assert.ok(strat > 1.5 && strat < 8, `stratus chove moderado (${strat})`);
  // campo: núcleo forte, borda fraca, longe zero (mancha, não bolotinha)
  const cells = [cell({})];
  const core = precipRateAt(cells, wx({}), 0, 0);
  const edge = precipRateAt(cells, wx({}), 1300, 0);
  assert.ok(core > edge * 3 && edge > 0.3, `degradê ${core}→${edge}`);
  assert.equal(precipRateAt(cells, wx({}), 9000, 0), 0);
  assert.equal(precipRateAt(cells, DRY, 0, 0), 0, "tempo seco: campo zerado");
});

test("tilt e eco de solo: feixe alto limpa, baixo suja perto", () => {
  const low = cell({ kind: "stratus", baseM: 500, topM: 1300, intensity: 0.6 });
  // tilt p/ cima a 30 km passa por cima da chuva baixa
  assert.ok(tiltFactor(low, 30000, 6, 1200) < tiltFactor(low, 30000, 0, 1200));
  assert.ok(tiltFactor(cell({}), 20000, 2, 2500) > 0.7, "CB alto aparece em tilt normal");
  near(beamHeightM(0, 5, 1000), 1000, 1e-9, "feixe nasce na aeronave");
  assert.ok(beamHeightM(50000, 0, 1000) > 1150, "curvatura levanta o feixe longe");
  const echoLow = groundEchoDbz(5000, -2, 500, 0.9);
  const echoHigh = groundEchoDbz(5000, 4, 4000, 0.9);
  assert.ok(echoLow > 18 && echoHigh < 0, `eco de solo ${echoLow} vs ${echoHigh}`);
});

test("atenuação: área cega atrás de célula muito forte", () => {
  const strong = [cell({ x: 6000, rx: 1800, rz: 1800 })];
  const behind = pathAttenuationDb(strong, wx({}), 0, 0, 14000, 0);
  const aside = pathAttenuationDb(strong, wx({}), 0, 0, 0, 14000);
  assert.ok(behind > 7, `atrás do núcleo perde ${behind.toFixed(1)} dB`);
  assert.ok(aside < 1, "de lado não atenua");
  assert.ok(specificAttenuationDbPerKm(40) > 2, "chuva pesada em banda X atenua forte");
  assert.equal(pathAttenuationDb(strong, DRY, 0, 0, 14000, 0), 0, "sem chuva, sem atenuação");
});

test("sombra da nuvem: projeção oposta ao Sol, some à noite", () => {
  // Sol a leste e alto (x+): sombra cai p/ oeste (x−), perto da célula
  const noon = cloudShadowOf(cell({ baseM: 1000 }), { x: 0.3, y: 0.95, z: 0 });
  assert.ok(noon && noon.x < -200 && noon.x > -900, `meio-dia desloca pouco (${noon?.x})`);
  // Sol baixo a oeste: sombra longa p/ leste, mais difusa/fraca
  const evening = cloudShadowOf(cell({ baseM: 1000 }), { x: -0.94, y: 0.17, z: 0 });
  assert.ok(evening && evening.x > 3500, `Sol baixo alonga (${evening?.x})`);
  assert.ok(evening!.rx > noon!.rx && evening!.alpha < noon!.alpha, "longa, difusa e fraca");
  assert.equal(cloudShadowOf(cell({}), { x: 0.5, y: -0.2, z: 0 }), null, "noite: sem sombra");
  // espessura ótica: CB forte, cirrus quase nada
  const cb = cloudShadowOf(cell({}), { x: 0.2, y: 0.98, z: 0 })!;
  const cir = cloudShadowOf(cell({ kind: "cirrus", baseM: 7800, topM: 8400, rx: 3200, rz: 2000 }), { x: 0.2, y: 0.98, z: 0 });
  assert.ok(cb.alpha > 0.55, `CB escurece forte (${cb.alpha})`);
  assert.ok(!cir || cir.alpha < 0.08, "cirrus quase nada");
});

test("cortina, virga e cisalhamento", () => {
  const wet = precipCurtainOf(cell({}), wx({ windX: 14 }))!;
  assert.ok(wet.reachesGround && wet.groundRateMmH > 10, "ar úmido: chuva chega ao solo");
  assert.ok(wet.shearX > 150, `pé arrastado pelo vento (${wet.shearX} m)`);
  // ar seco abaixo + chuva fraca de cumulus alto = virga
  const virga = precipCurtainOf(
    cell({ kind: "cumulus", intensity: 0.5, baseM: 2400, topM: 3600 }),
    wx({ precipMmH: 2, thunder: false, code: 80, hail01: 0, humidity01: 0.34 }),
  )!;
  assert.ok(!virga.reachesGround && virga.bottomM > 400 && virga.groundRateMmH === 0,
    `virga evapora a ${Math.round(virga.bottomM)} m`);
  assert.equal(precipCurtainOf(cell({ kind: "cumulus", intensity: 0.2 }), DRY), null,
    "sem precipitação, sem cortina");
  // tipos pelo perfil/código
  assert.equal(precipKindOf(cell({}), wx({ hail01: 0.9 })), "hail");
  assert.equal(precipKindOf(cell({ kind: "stratus", topM: 1500 }), wx({ snowCmH: 3, precipMmH: 0, thunder: false, code: 73, tempC: -3, hail01: 0 })), "snow");
  assert.equal(precipKindOf(cell({ kind: "stratus", baseM: 500, topM: 1400 }), wx({ code: 66, tempC: 0.4, thunder: false, hail01: 0 })), "freezing");
  near(freezingLevelM(19.5), 3000, 1, "freezing level pelo lapse rate");
});

test("precipitação localizada: dentro liga, fora zero", () => {
  const cells = [cell({})];
  const inside = localPrecipAt(cells, wx({}), 200, 300, 0);
  const outside = localPrecipAt(cells, wx({}), 6000, 300, 0);
  assert.ok(inside.inCurtain && inside.intensity01 > 0.8, "dentro da cortina chove forte");
  assert.ok(inside.turb01 > 0.4, "turbulência dentro da cortina do CB");
  assert.equal(outside.intensity01, 0, "fora: sem chuva mesmo em tempestade regional");
  assert.equal(localPrecipAt(cells, wx({}), 0, 9000, 0).intensity01, 0, "acima do topo, nada");
  // virga: abaixo do pé evaporado não chove; dentro dela, sim
  const vCells = [cell({ kind: "cumulus", intensity: 0.5, baseM: 2400, topM: 3600 })];
  const vWx = wx({ precipMmH: 2, thunder: false, code: 80, hail01: 0, humidity01: 0.34 });
  assert.equal(localPrecipAt(vCells, vWx, 0, 150, 0).intensity01, 0, "sob a virga, seco");
  assert.ok(localPrecipAt(vCells, vWx, 0, 1900, 0).intensity01 > 0, "dentro da virga, precipita");
  // deck stratiforme fechado: garoa ampla sob a camada
  const deck = { coverage: 0.95, alpha: 0.9, baseM: 600, topM: 1200 };
  const under = localPrecipAt([], wx({ precipMmH: 6, thunder: false, code: 63, hail01: 0 }), 5000, 200, 5000, deck);
  assert.ok(under.intensity01 > 0.3 && under.kind === "rain", "sob o deck fechado chove amplo");
});
