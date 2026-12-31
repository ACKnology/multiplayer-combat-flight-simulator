// Testes do céu vivo (relógio astronômico + Lua física) — etapa 7.
// Executar: node scripts/test-flight.mjs (agrupa todos os __tests__/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  moonBrightLimbAngle, moonEquatorial, moonlightFactor, moonPhaseName,
  moonPosition, refractionDeg, sunEquatorial, sunPosition,
} from "../astro";

const near = (a: number, b: number, tol: number, msg: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);
const D = (s: string) => Date.parse(s);
const RIO = { lat: -22.9, lon: -43.2 };

test("Sol: declinação nos solstícios e equinócios de 2026", () => {
  near(sunEquatorial(D("2026-06-21T08:24:00Z")).decDeg, 23.44, 0.02, "solstício de junho");
  near(sunEquatorial(D("2026-12-21T20:50:00Z")).decDeg, -23.44, 0.02, "solstício de dezembro");
  near(sunEquatorial(D("2026-03-20T14:46:00Z")).decDeg, 0, 0.05, "equinócio de março");
  near(sunEquatorial(D("2026-09-23T00:05:00Z")).decDeg, 0, 0.05, "equinócio de setembro");
});

test("Sol: observador manda — mesmo instante, Rio de dia e Tóquio de noite", () => {
  const ms = D("2026-12-30T15:00:00Z"); // meio-dia no Rio
  const rio = sunPosition(ms, RIO.lat, RIO.lon);
  const tokyo = sunPosition(ms, 35.7, 139.7);
  assert.ok(rio.altDeg > 80, `Sol alto no Rio (${rio.altDeg.toFixed(1)}°)`);
  assert.ok(tokyo.altDeg < -20, `noite em Tóquio (${tokyo.altDeg.toFixed(1)}°)`);
  // vetor unitário coerente com alt/az
  near(Math.hypot(...rio.vec), 1, 1e-9, "vetor do Sol unitário");
  near(Math.asin(rio.vec[1]) * 180 / Math.PI, rio.apparentAltDeg, 0.01, "vec.y = elevação aparente");
});

test("Lua: fase em datas conhecidas (cheia/nova/eclipses)", () => {
  // Lua cheia de 04/12/2025 (superlua, perigeu) e nova de 20/12/2025
  const full = moonPosition(D("2025-12-04T23:14:00Z"), RIO.lat, RIO.lon);
  assert.ok(full.illum > 0.99, `cheia illum ${full.illum.toFixed(4)}`);
  assert.ok(full.distKm < 365000, `superlua perto (${Math.round(full.distKm)} km)`);
  const nova = moonPosition(D("2025-12-20T01:43:00Z"), RIO.lat, RIO.lon);
  assert.ok(nova.illum < 0.01, `nova illum ${nova.illum.toFixed(4)}`);
  // eclipse solar total de 08/04/2024: conjunção quase exata
  const eclipse = moonPosition(D("2024-04-08T18:17:00Z"), 25, -104);
  assert.ok(Math.abs(eclipse.elongationDeg) < 1, `elongação no eclipse ${eclipse.elongationDeg.toFixed(2)}°`);
  assert.ok(eclipse.illum < 0.001, "eclipse = Lua nova");
  // eclipse lunar de 14/03/2025: oposição quase exata
  const lunar = moonPosition(D("2025-03-14T06:59:00Z"), RIO.lat, RIO.lon);
  assert.ok(Math.abs(Math.abs(lunar.elongationDeg) - 180) < 1, `oposição ${lunar.elongationDeg.toFixed(2)}°`);
  assert.ok(lunar.illum > 0.999, "eclipse lunar = Lua cheia");
});

test("Lua: quarto, distância e diâmetro angular plausíveis o mês todo", () => {
  // varre um mês sinódico: illum cobre 0..1, distância 356–407 mil km
  let minIllum = 1, maxIllum = 0;
  for (let d = 0; d < 30; d++) {
    const m = moonPosition(D("2026-01-01T00:00:00Z") + d * 86400000, RIO.lat, RIO.lon);
    minIllum = Math.min(minIllum, m.illum);
    maxIllum = Math.max(maxIllum, m.illum);
    assert.ok(m.distKm > 350000 && m.distKm < 410000, `distância ${Math.round(m.distKm)} km`);
    assert.ok(m.angularDiameterDeg > 0.48 && m.angularDiameterDeg < 0.57,
      `diâmetro ${m.angularDiameterDeg.toFixed(3)}°`);
    assert.ok(m.parallaxDeg > 0.88 && m.parallaxDeg < 1.03, `paralaxe ${m.parallaxDeg.toFixed(2)}°`);
  }
  assert.ok(minIllum < 0.05 && maxIllum > 0.95, `illum ${minIllum.toFixed(2)}..${maxIllum.toFixed(2)}`);
});

test("Lua: paralaxe topocêntrica desloca a posição aparente (~1° máx.)", () => {
  // mesma Lua, observadores opostos: alturas diferem mais que a
  // geometria geocêntrica pura explicaria perto do horizonte
  const ms = D("2025-12-04T23:14:00Z");
  const geo = moonEquatorial(ms);
  const topo = moonPosition(ms, RIO.lat, RIO.lon);
  const dRa = Math.abs(((topo.raDeg - geo.raDeg + 540) % 360) - 180);
  const dDec = Math.abs(topo.decDeg - geo.decDeg);
  assert.ok(Math.hypot(dRa, dDec) < 1.1, `deslocamento ${Math.hypot(dRa, dDec).toFixed(2)}°`);
  assert.ok(Math.hypot(dRa, dDec) > 0.05, "paralaxe não é zero");
});

test("luar: cheia alta ilumina, nova/baixa não; quarto é bem mais fraco", () => {
  near(moonlightFactor(1, 60), 1, 0.01, "cheia alta");
  assert.equal(moonlightFactor(0, 60), 0);
  assert.equal(moonlightFactor(1, -5), 0);
  const quarter = moonlightFactor(0.5, 60);
  assert.ok(quarter > 0.15 && quarter < 0.4, `quarto ${quarter.toFixed(2)} (real ~0,1; comprimido)`);
  assert.ok(moonlightFactor(1, 5) < moonlightFactor(1, 40), "altura importa");
});

test("nomes de fase e limbo claro apontando p/ o Sol", () => {
  assert.equal(moonPhaseName(0), "Lua nova");
  assert.equal(moonPhaseName(90), "Quarto crescente");
  assert.equal(moonPhaseName(180), "Lua cheia");
  assert.equal(moonPhaseName(-90), "Quarto minguante");
  // Lua a leste, Sol a oeste e abaixo (crescente ao entardecer no sul):
  // limbo claro p/ o lado do Sol — ângulo longe de zero e finito
  const ang = moonBrightLimbAngle([0.7, 0.7, 0], [-0.9, -0.2, 0]);
  assert.ok(Number.isFinite(ang) && Math.abs(ang) > 0.5, `ângulo do limbo ${ang.toFixed(2)} rad`);
  // cheia (Sol oposto): sem direção definida, volta 0 sem NaN
  assert.equal(moonBrightLimbAngle([0, 1, 0], [0, -1, 0]), 0);
});

test("refração: ~0,57° no horizonte, some em altitude e no zênite", () => {
  near(refractionDeg(0, 0), 0.57, 0.06, "horizonte");
  assert.ok(refractionDeg(0, 11000) < 0.2, "em altitude refrai menos");
  assert.ok(refractionDeg(80, 0) < 0.01, "zênite quase nada");
  assert.equal(refractionDeg(-5, 0), 0);
});
