// Testes da curvatura visual + ótica da precipitação — etapa 8.
// Executar: node scripts/test-flight.mjs (agrupa todos os __tests__/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALEXANDER_BAND, FOGBOW_CENTER_DEG, HALO_22_DEG,
  RAINBOW_PRIMARY_RED_DEG, RAINBOW_PRIMARY_VIOLET_DEG,
  RAINBOW_SECONDARY_RED_DEG, RAINBOW_SECONDARY_VIOLET_DEG,
  alexanderBandAt, curvatureDropM, horizonDipDeg, horizonDistanceM,
  precipOpticsIntensity, primaryBowAt, rainAhead01, rainbowTopDeg,
  secondaryBowAt, spectrumRgb,
} from "../horizonOptics";

const near = (a: number, b: number, tol: number, msg: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

test("curvatura: queda d²/2R nos marcos (10/50/100 km)", () => {
  near(curvatureDropM(10000), 7.85, 0.05, "10 km ≈ 7,8 m");
  near(curvatureDropM(50000), 196.2, 0.5, "50 km ≈ 196 m");
  near(curvatureDropM(100000), 784.8, 2, "100 km ≈ 785 m");
  near(curvatureDropM(0), 0, 1e-9, "no observador não cai nada");
  // quadrática: dobrar a distância quadruplica a queda
  near(curvatureDropM(40000) / curvatureDropM(20000), 4, 1e-9, "queda ∝ d²");
  // toggle desligado = plano clássico exato
  near(curvatureDropM(100000, 0), 0, 1e-9, "k=0 plano");
});

test("horizonte: distância e mergulho por altitude", () => {
  near(horizonDistanceM(0), 0, 1e-9, "solo: horizonte no pé");
  near(horizonDistanceM(1000) / 1000, 112.9, 0.5, "1 km → ~113 km");
  near(horizonDistanceM(10000) / 1000, 357.3, 1, "10 km → ~357 km");
  near(horizonDipDeg(0), 0, 1e-9, "solo: dip 0");
  near(horizonDipDeg(1000), 1.01, 0.03, "1 km → dip ~1,0°");
  near(horizonDipDeg(10000), 3.21, 0.03, "10 km → dip ~3,2°");
  // coerência: no horizonte, a queda da superfície = altitude do olho
  // (a tangente toca a esfera: d²/2R ≈ h, a menos do termo h²/2R)
  const d = horizonDistanceM(10000);
  near(curvatureDropM(d), 10000, 12, "queda no horizonte ≈ altitude");
});

test("arco primário: faixa 40,6–42,4°, violeta dentro, vermelho fora", () => {
  assert.equal(primaryBowAt(39).alpha > 0, true, "supranumerário fraco por dentro");
  assert.ok(primaryBowAt(39).alpha < 0.25, "supranumerário é fraco");
  assert.equal(primaryBowAt(45).alpha, 0, "fora da faixa não há arco");
  const inner = primaryBowAt(RAINBOW_PRIMARY_VIOLET_DEG + 0.1);
  const outer = primaryBowAt(RAINBOW_PRIMARY_RED_DEG - 0.1);
  assert.ok(inner.rgb[2] > inner.rgb[0], "dentro manda o azul/violeta");
  assert.ok(outer.rgb[0] > outer.rgb[2], "fora manda o vermelho");
  assert.ok(primaryBowAt(41.5).alpha > 0.8, "meio do arco é forte");
});

test("arco secundário: 50,4–53,6°, cores invertidas e mais fraco", () => {
  const inner = secondaryBowAt(RAINBOW_SECONDARY_RED_DEG + 0.15);
  const outer = secondaryBowAt(RAINBOW_SECONDARY_VIOLET_DEG - 0.15);
  assert.ok(inner.rgb[0] > inner.rgb[2], "secundário: vermelho por DENTRO");
  assert.ok(outer.rgb[2] > outer.rgb[0], "secundário: violeta por fora");
  assert.ok(
    secondaryBowAt(52).alpha < primaryBowAt(41.5).alpha * 0.5,
    "secundário bem mais fraco que o primário",
  );
  assert.equal(secondaryBowAt(47).alpha, 0, "banda de Alexandre sem arco");
});

test("banda escura de Alexandre entre os arcos", () => {
  near(alexanderBandAt(41.5), 0, 1e-9, "sobre o primário não escurece");
  near(alexanderBandAt(46.5), 1, 0.01, "meio da banda é o mais escuro");
  near(alexanderBandAt(52), 0, 1e-9, "sobre o secundário não escurece");
  assert.equal(ALEXANDER_BAND[0], RAINBOW_PRIMARY_RED_DEG);
  assert.equal(ALEXANDER_BAND[1], RAINBOW_SECONDARY_RED_DEG);
});

test("topo do arco desce com o Sol; Sol a 42°+ esconde o arco do solo", () => {
  near(rainbowTopDeg(0), 42.4, 0.01, "Sol no horizonte: arco cheio de 42°");
  near(rainbowTopDeg(20), 22.4, 0.01, "Sol a 20°: topo a 22°");
  assert.ok(rainbowTopDeg(45) < 0, "Sol alto: arco abaixo do horizonte");
  near(FOGBOW_CENTER_DEG, 40, 0.01, "fogbow centrado ~40°");
  near(HALO_22_DEG, 22, 0.01, "halo de gelo a 22° do Sol");
  const red = spectrumRgb(1);
  const violet = spectrumRgb(0);
  assert.ok(red[0] > 0.9 && red[2] < 0.2, "extremo vermelho");
  assert.ok(violet[2] > 0.9, "extremo violeta/azul");
});

const BASE = {
  sunElevDeg: 12, precipMmH: 0, rainAhead01: 0, cloudCover01: 0.45,
  humidity01: 0.8, visM: 20000, cirrus01: 0, aboveCloud01: 0, inCloud01: 0,
};

test("intensidade: arco exige chuva na direção certa e Sol baixo atrás", () => {
  const semChuva = precipOpticsIntensity(BASE);
  near(semChuva.primary, 0, 1e-9, "sem chuva não há arco");
  const comChuva = precipOpticsIntensity({ ...BASE, rainAhead01: 0.9 });
  assert.ok(comChuva.primary > 0.45, `chuva antissolar + Sol a 12° = arco (${comChuva.primary.toFixed(2)})`);
  assert.ok(comChuva.secondary > 0 && comChuva.darkBand > 0, "secundário e banda acompanham");
  const solAlto = precipOpticsIntensity({ ...BASE, rainAhead01: 0.9, sunElevDeg: 55 });
  near(solAlto.primary, 0, 1e-9, "Sol a 55°: arco abaixo do horizonte");
  const noite = precipOpticsIntensity({ ...BASE, rainAhead01: 0.9, sunElevDeg: -6 });
  near(noite.primary, 0, 1e-9, "de noite não há arco");
  const dentro = precipOpticsIntensity({ ...BASE, rainAhead01: 0.9, inCloud01: 1 });
  near(dentro.primary, 0, 1e-9, "dentro da nuvem não há arco");
  const geral = precipOpticsIntensity({ ...BASE, precipMmH: 6, cloudCover01: 0.85 });
  assert.ok(geral.primary > 0.1, "chuva geral com brecha também forma arco");
});

test("intensidade: glória só acima da nuvem; fogbow na névoa; halo no cirrus", () => {
  const gloria = precipOpticsIntensity({
    ...BASE, sunElevDeg: 28, aboveCloud01: 1, cloudCover01: 0.8,
  });
  assert.ok(gloria.glory > 0.6, `acima do mar de nuvens com Sol = glória (${gloria.glory.toFixed(2)})`);
  near(precipOpticsIntensity({ ...BASE, sunElevDeg: 28 }).glory, 0, 1e-9,
    "embaixo da nuvem não há glória");
  const fogbow = precipOpticsIntensity({
    ...BASE, sunElevDeg: 8, visM: 700, humidity01: 0.97, cloudCover01: 0.5,
  });
  assert.ok(fogbow.fogbow > 0.4, `névoa + Sol baixo atrás = fogbow (${fogbow.fogbow.toFixed(2)})`);
  near(precipOpticsIntensity({ ...BASE, sunElevDeg: 8, visM: 20000 }).fogbow, 0, 1e-9,
    "ar limpo não tem fogbow");
  const halo = precipOpticsIntensity({ ...BASE, sunElevDeg: 30, cirrus01: 0.8 });
  assert.ok(halo.halo > 0.6, `cirrus + Sol = halo de 22° (${halo.halo.toFixed(2)})`);
  near(precipOpticsIntensity({ ...BASE, sunElevDeg: 30 }).halo, 0, 1e-9,
    "sem cirrus não há halo");
});

test("chuva na direção antissolar: alinhamento e distância mandam", () => {
  // Sol no leste (+x): arco mora a oeste (−x)
  const cells = [
    { x: -9000, z: 0, radius: 2500, intensity: 0.9 }, // bem na direção
    { x: 9000, z: 0, radius: 2500, intensity: 1 }, // atrás (lado do Sol)
    { x: -400, z: 0, radius: 900, intensity: 1 }, // colada no observador
  ];
  const v = rainAhead01(cells, 0, 0, 1, 0);
  assert.ok(v > 0.7, `célula antissolar a 9 km conta (${v.toFixed(2)})`);
  near(rainAhead01([cells[1]], 0, 0, 1, 0), 0, 1e-9, "chuva do lado do Sol não forma arco");
  assert.ok(rainAhead01([cells[2]], 0, 0, 1, 0) < 0.1, "chuva colada não forma cortina");
  near(rainAhead01(cells, 0, 0, 0, 0), 0, 1e-9, "Sol a pino: sem azimute antissolar");
});
