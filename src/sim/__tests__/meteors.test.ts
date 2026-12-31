// Testes das efemérides de meteoros (chuvas/esporádicos/bólido/cor).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  METEOR_SHOWERS, meteorColor, meteorKinematics, meteorMagnitude,
  meteorRates, meteorVisibility, showerActivity,
} from "../meteors";

const D = (s: string) => Date.parse(s);
const RIO = { latDeg: -22.9, lonDeg: -43.2 };
const darkSky = {
  observerAltM: 0, dark01: 1, cloud01: 0,
  moonIllum: 0, moonAltDeg: -20, lightPollution01: 0.05,
};
const byId = (id: string) => METEOR_SHOWERS.find((s) => s.id === id)!;

test("Perseidas: atividade máxima no pico de agosto, ~zero em janeiro", () => {
  const per = byId("PER");
  assert.ok(showerActivity(per, D("2026-08-12T18:00:00Z")) > 0.95);
  assert.ok(showerActivity(per, D("2026-01-15T00:00:00Z")) < 0.001);
  const gem = byId("GEM");
  assert.ok(showerActivity(gem, D("2026-12-14T08:00:00Z")) > 0.95);
});

test("taxa: radiante alto rende muito mais que radiante baixo/fora", () => {
  // Perseidas no pico, madrugada no hemisfério norte (radiante alto)
  const north = meteorRates({ ms: D("2026-08-13T08:00:00Z"), latDeg: 40, lonDeg: -100, ...darkSky });
  const perNorth = north.showers.find((s) => s.shower.id === "PER")!;
  assert.ok(perNorth.radiantAltDeg > 35, `radiante ${perNorth.radiantAltDeg.toFixed(0)}°`);
  assert.ok(perNorth.ratePerHour > 35, `taxa ${perNorth.ratePerHour.toFixed(1)}/h`);
  assert.equal(north.dominant?.shower.id, "PER");
  // mesma data no Rio: radiante de Perseu baixo no norte — taxa bem menor
  const rio = meteorRates({ ms: D("2026-08-13T08:00:00Z"), ...RIO, ...darkSky });
  const perRio = rio.showers.find((s) => s.shower.id === "PER")!;
  assert.ok(perRio.ratePerHour < perNorth.ratePerHour * 0.6,
    `Rio ${perRio.ratePerHour.toFixed(1)}/h vs norte ${perNorth.ratePerHour.toFixed(1)}/h`);
});

test("Geminídeas em dezembro no Rio dominam a noite", () => {
  const r = meteorRates({ ms: D("2026-12-15T04:00:00Z"), ...RIO, ...darkSky });
  assert.equal(r.dominant?.shower.id, "GEM");
  assert.ok(r.totalPerHour > 15, `total ${r.totalPerHour.toFixed(1)}/h`);
});

test("visibilidade: dia, overcast, Lua cheia e cidade cortam a contagem", () => {
  const base = { ms: D("2026-08-13T08:00:00Z"), latDeg: 40, lonDeg: -100, ...darkSky };
  const clear = meteorVisibility(base, 2.2);
  assert.ok(clear > 0.8);
  assert.ok(meteorVisibility({ ...base, dark01: 0 }, 2.2) < 0.01, "dia = nada");
  assert.ok(meteorVisibility({ ...base, cloud01: 1 }, 2.2) < 0.01, "overcast = nada");
  const fullMoon = meteorVisibility({ ...base, moonIllum: 1, moonAltDeg: 60 }, 2.2);
  assert.ok(fullMoon < clear * 0.35, `Lua cheia ${fullMoon.toFixed(2)} vs ${clear.toFixed(2)}`);
  const city = meteorVisibility({ ...base, lightPollution01: 1 }, 2.2);
  assert.ok(city < clear * 0.3, `cidade ${city.toFixed(2)}`);
  // subir acima da poluição recupera
  const high = meteorVisibility({ ...base, lightPollution01: 1, observerAltM: 10000 }, 2.2);
  assert.ok(high > city * 2, `altitude recupera ${high.toFixed(2)} vs ${city.toFixed(2)}`);
});

test("esporádicos existem o ano todo, mais depois da meia-noite", () => {
  const evening = meteorRates({ ms: D("2026-03-20T00:00:00Z"), ...RIO, ...darkSky });
  const dawn = meteorRates({ ms: D("2026-03-20T08:00:00Z"), ...RIO, ...darkSky });
  assert.ok(evening.sporadicPerHour > 1);
  assert.ok(dawn.sporadicPerHour > evening.sporadicPerHour);
});

test("cor: verde-azulada característica, nunca branco genérico", () => {
  for (const v of [20, 35, 59, 71]) {
    for (let i = 0; i < 20; i++) {
      const c = meteorColor(v, i / 20);
      const [r, g, b] = c.trail;
      assert.ok(!(r > 0.9 && g > 0.9 && b > 0.9), `branco genérico v=${v} r=${i / 20}`);
      // canal verde é o dominante na maioria das composições
      if (c.composition === "magnesio" || c.composition === "oxigenio") {
        assert.ok(g >= r && g >= b, `verde domina ${c.trail}`);
        assert.ok(b > 0.4, `toque azulado ${c.trail}`);
      }
    }
  }
  // rápido = mais azul que lento, mesma composição
  const slow = meteorColor(20, 0.1).trail;
  const fast = meteorColor(71, 0.1).trail;
  assert.ok(fast[2] > slow[2], `rápido mais azul ${fast} vs ${slow}`);
  // bólido satura o verde-azulado
  const bol = meteorColor(59, 0.1, true).trail;
  assert.ok(bol[1] > 0.9 && bol[2] > 0.6, `bólido verde-azulado ${bol}`);
});

test("magnitude e cinemática: bólido brilha e deixa rastro persistente", () => {
  assert.ok(meteorMagnitude(2.2, 0.5, true) <= -4);
  assert.ok(meteorMagnitude(2.2, 0.99) < meteorMagnitude(2.2, 0.1));
  const bol = meteorKinematics(59, true);
  const normal = meteorKinematics(59, false);
  assert.ok(bol.durationSec > normal.durationSec);
  assert.ok(bol.trainSec > 3);
  assert.equal(normal.trainSec, 0);
  assert.ok(meteorKinematics(71).arcDeg > meteorKinematics(20).arcDeg);
});
