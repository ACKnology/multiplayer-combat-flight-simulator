// Testes dos satélites reais (parse TLE, curadoria, propagação
// Kepler+J2, sombra da Terra, brilho) — etapa 7.
// Executar: node scripts/test-flight.mjs (agrupa todos os __tests__/*.test.ts)
//
// TLE reais do CelesTrak baixados em 30/12/2026 (época 26364 = 30/12).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  curateSatellites, horizonDipDeg, orbitShape, parseTle, propagate,
  satelliteBrightness, satelliteView, sunlightFactor,
} from "../satellites";

const TLE = `ISS (ZARYA)
1 25544U 98067A   26364.53800415  .00009054  00000+0  16600-3 0  9990
2 25544  51.6326  48.2203 0006411 184.6044 175.4887 15.50065009602192
POISK
1 36086U 09060A   26364.53800415  .00009054  00000+0  16600-3 0  9998
2 36086  51.6326  48.2203 0006411 184.6044 175.4887 15.50065009587333
CSS (TIANHE)
1 48274U 21035A   26364.59728766  .00254299  00000+0  30229-2 0  9995
2 48274  41.4653 208.3876 0007586 164.5718 195.5353 15.59473442323847
HST
1 20580U 90037B   26364.57943048  .00004288  00000+0  12455-3  0  9996
2 20580  28.4714 176.2575 0002193 159.4666 200.6019 15.32722845818710
ATLAS CENTAUR 2
1 00694U 63047A   26364.29519314  .00000600  00000+0  59183-4  0  9999
2 00694  30.3556 342.2697 0543956 167.6714 193.7802 14.13008155173458`;

const near = (a: number, b: number, tol: number, msg: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);
const RIO = { lat: -22.9, lon: -43.2 };

test("parse TLE: campos, época e magnitude padrão dos conhecidos", () => {
  const els = parseTle(TLE);
  assert.equal(els.length, 5);
  const iss = els[0];
  assert.equal(iss.name, "ISS (ZARYA)");
  assert.equal(iss.norad, 25544);
  near(iss.inclDeg, 51.6326, 1e-9, "inclinação ISS");
  near(iss.ecc, 0.0006411, 1e-9, "excentricidade ISS");
  // época 26364.53800415 = 30/12/2026 ~12:54 UTC
  const epoch = new Date(iss.epochMs);
  assert.equal(epoch.getUTCFullYear(), 2026);
  assert.equal(epoch.getUTCMonth(), 11);
  assert.equal(epoch.getUTCDate(), 30);
  near(epoch.getUTCHours() + epoch.getUTCMinutes() / 60, 12.91, 0.05, "hora da época");
  assert.equal(iss.stdMag, -1.8);
  assert.equal(els[2].stdMag, -0.5); // CSS
  assert.equal(els[3].stdMag, 1.5); // HST
});

test("curadoria: dedupe de módulo acoplado, ISS/CSS/HST primeiro", () => {
  const cur = curateSatellites(parseTle(TLE + "\n" + TLE)); // duplicado de propósito
  const names = cur.map((e) => e.name);
  assert.deepEqual(names.slice(0, 3), ["ISS (ZARYA)", "CSS (TIANHE)", "HST"]);
  assert.ok(!names.includes("POISK"), "módulo acoplado não empilha ponto");
  assert.equal(new Set(cur.map((e) => e.norad)).size, cur.length, "sem NORAD repetido");
});

test("órbita da ISS: altitude, período e velocidade reais", () => {
  const iss = parseTle(TLE)[0];
  const shape = orbitShape(iss);
  near(shape.periodMin, 92.9, 0.3, "período ISS (min)");
  assert.ok(shape.perigeeAltKm > 390 && shape.apogeeAltKm < 445,
    `altitude ${shape.perigeeAltKm.toFixed(0)}–${shape.apogeeAltKm.toFixed(0)} km`);
  const st = propagate(iss, iss.epochMs);
  assert.ok(st.altKm > 390 && st.altKm < 445, `alt na época ${st.altKm.toFixed(0)} km`);
  near(Math.hypot(...st.vel), 7.66, 0.05, "velocidade orbital km/s");
  // latitude geocêntrica nunca passa da inclinação
  for (let i = 0; i < 50; i++) {
    const s = propagate(iss, iss.epochMs + (i / 50) * shape.periodMin * 60000);
    const latGc = Math.asin(s.pos[2] / Math.hypot(...s.pos)) * 180 / Math.PI;
    assert.ok(Math.abs(latGc) <= iss.inclDeg + 0.01, `lat ${latGc.toFixed(1)}°`);
  }
});

test("propagação: volta perto do ponto após 1 período (J2 desloca o nodo)", () => {
  const iss = parseTle(TLE)[0];
  const shape = orbitShape(iss);
  const a = propagate(iss, iss.epochMs);
  const b = propagate(iss, iss.epochMs + shape.periodMin * 60000);
  const dist = Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1], b.pos[2] - a.pos[2]);
  // sem J2 seria ~0; precessão nodal da ISS ~5°/dia desloca dezenas de km
  assert.ok(dist > 5 && dist < 120, `deslocamento em 1 órbita: ${dist.toFixed(0)} km`);
  // 1 dia depois continua em órbita sã (sem explodir numericamente)
  const c = propagate(iss, iss.epochMs + 86400000);
  assert.ok(c.altKm > 380 && c.altKm < 450, `alt +1 dia ${c.altKm.toFixed(0)} km`);
});

test("sombra da Terra: fração da órbita eclipsada plausível", () => {
  const iss = parseTle(TLE)[0];
  const shape = orbitShape(iss);
  let shadow = 0;
  const N = 200;
  for (let i = 0; i < N; i++) {
    const t = iss.epochMs + (i / N) * shape.periodMin * 60000;
    if (sunlightFactor(propagate(iss, t).pos, t) < 0.5) shadow++;
  }
  const frac = shadow / N;
  // ISS passa ~35–40% da órbita em eclipse (depende do ângulo beta)
  assert.ok(frac > 0.15 && frac < 0.5, `fração em sombra ${frac.toFixed(2)}`);
});

test("passe sobre o Rio em 24 h: elevação alta e magnitude de ISS", () => {
  const iss = parseTle(TLE)[0];
  let best = satelliteView(iss, iss.epochMs, RIO.lat, RIO.lon);
  for (let t = 0; t < 24 * 3600; t += 30) {
    const v = satelliteView(iss, iss.epochMs + t * 1000, RIO.lat, RIO.lon);
    if (v.altDeg > best.altDeg) best = v;
  }
  assert.ok(best.altDeg > 60, `melhor elevação ${best.altDeg.toFixed(0)}°`);
  assert.ok(best.rangeKm < 900, `distância no passe ${best.rangeKm.toFixed(0)} km`);
  assert.ok(best.mag < -1, `magnitude no passe ${best.mag.toFixed(1)} (ISS brilha mais que Vênus)`);
  near(Math.hypot(...best.vec), 1, 1e-9, "vetor de direção unitário");
});

test("brilho: dia esconde, crepúsculo revela brilhante, sombra apaga", () => {
  const base = { altDeg: 45, sunlight: 1, cloudCover01: 0 };
  assert.equal(satelliteBrightness({ ...base, mag: -2, dark01: 0 }), 0, "de dia some");
  assert.ok(satelliteBrightness({ ...base, mag: -2, dark01: 0.45 }) > 0.3,
    "ISS aparece no crepúsculo");
  assert.equal(satelliteBrightness({ ...base, mag: 4, dark01: 0.45 }), 0,
    "fraco só em noite fechada");
  assert.ok(satelliteBrightness({ ...base, mag: 4, dark01: 1 }) > 0.3, "fraco à noite aparece");
  assert.equal(satelliteBrightness({ ...base, mag: -2, dark01: 1, sunlight: 0 }), 0,
    "na sombra da Terra some no meio do céu");
  assert.equal(satelliteBrightness({ ...base, mag: -2, dark01: 1, cloudCover01: 1 }), 0,
    "overcast esconde");
  assert.equal(satelliteBrightness({ ...base, mag: -2, dark01: 1, altDeg: -5 }), 0,
    "abaixo do horizonte não desenha");
});

test("depressão do horizonte cresce com a altitude do observador", () => {
  near(horizonDipDeg(0), 0, 0.01, "no solo");
  near(horizonDipDeg(11000), 3.36, 0.1, "a 11 km");
});
