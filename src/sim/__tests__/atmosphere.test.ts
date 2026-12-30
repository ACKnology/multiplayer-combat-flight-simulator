// Testes da fundação atmosférica (Frente 2, fase 1 — etapa 4 de
// 30/12/2026): densidade, extinção observador->objeto, cor do Sol
// Rayleigh/Mie/ozônio, céu/airlight e meteorologia do observador.
// Executar junto dos demais testes puros (node:test), ex.:
//   node --test src/sim/__tests__/atmosphere.test.ts  (com loader TS do projeto)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  airDensityKgM3, airMass, applyAirlight, atmosphereParamsFromWeather,
  blendWeather, celestialTransmittance, fogExp2Density, haversineM,
  linkeTurbidity, relativeDensity, segmentExtinction, shouldRefetchObserverWeather,
  skyRadiance, sunColor, sunColorLut, weatherCellKey, type AtmosphereParams,
} from "../atmosphere";

// dia típico: 25 °C, visibilidade no teto do modelo (24 km), pouca nuvem
const DAY: AtmosphereParams = {
  tempC: 25, pressureHpa: 1013, humidity: 60, visM: 24000, precipMmH: 0, cloud01: 0.1,
};
const FOG: AtmosphereParams = { ...DAY, humidity: 98, visM: 800, cloud01: 0.9 };

test("densidade cai com a altitude e responde a T/P reais", () => {
  assert.ok(Math.abs(airDensityKgM3(0, { ...DAY, tempC: 15 }) - 1.225) < 0.01);
  assert.ok(relativeDensity(5000, DAY) < relativeDensity(0, DAY));
  assert.ok(relativeDensity(11000, DAY) < 0.32 && relativeDensity(11000, DAY) > 0.2);
  assert.ok(relativeDensity(0, { ...DAY, tempC: 35 }) < relativeDensity(0, { ...DAY, tempC: 5 }));
  assert.ok(relativeDensity(0, { ...DAY, pressureHpa: 1030 }) > relativeDensity(0, { ...DAY, pressureHpa: 990 }));
});

test("extinção: distância e altitude decidem; azul some primeiro", () => {
  const t10 = segmentExtinction(0, 0, 10000, DAY);
  const t50 = segmentExtinction(0, 0, 50000, DAY);
  assert.ok(t10.luminance > 0.35 && t10.luminance < 0.75, `T10=${t10.luminance}`);
  assert.ok(t50.luminance < t10.luminance && t50.luminance < 0.12);
  assert.ok(t10.transmittance[0] > t10.transmittance[2]);
  const cruise = segmentExtinction(11000, 11000, 50000, DAY);
  assert.ok(cruise.luminance > 0.7, `cruzeiro=${cruise.luminance}`);
  const climb = segmentExtinction(0, 11000, 30000, DAY);
  assert.ok(climb.luminance > t50.luminance && climb.luminance < cruise.luminance);
  assert.equal(segmentExtinction(0, 0, 0, DAY).luminance, 1);
});

test("nevoeiro/umidade/precipitação aumentam turbidez e extinção", () => {
  assert.ok(linkeTurbidity(FOG) > linkeTurbidity(DAY) * 5);
  assert.ok(segmentExtinction(0, 0, 1000, FOG).luminance < 0.1);
  const rain = { ...DAY, precipMmH: 10 };
  assert.ok(segmentExtinction(0, 0, 5000, rain).luminance <
    segmentExtinction(0, 0, 5000, DAY).luminance);
  const humidNoVis = { ...DAY, visM: 0, humidity: 95 };
  const dryNoVis = { ...DAY, visM: 0, humidity: 30 };
  assert.ok(linkeTurbidity(humidNoVis) > linkeTurbidity(dryNoVis));
  assert.ok(fogExp2Density(FOG) > fogExp2Density(DAY));
});

test("cor do Sol: alto branco-quente, baixo dourado/vermelho, altitude clareia", () => {
  const noon = sunColor(35, 0, DAY);
  assert.ok(noon.rgb[0] > noon.rgb[1] && noon.rgb[1] > noon.rgb[2]);
  assert.ok(noon.rgb[2] / noon.rgb[0] > 0.45, "meio-dia ainda tem azul");
  const golden = sunColor(5, 0, DAY);
  assert.ok(golden.rgb[2] / golden.rgb[0] < 0.25, "5° já é dourado");
  assert.ok(golden.intensity < noon.intensity);
  const sunset = sunColor(0, 0, DAY);
  assert.ok(sunset.rgb[0] > sunset.rgb[1] * 4, "0° é vermelho");
  assert.ok(sunset.intensity < 0.05);
  const high = sunColor(0, 11000, DAY);
  assert.ok(high.intensity > sunset.intensity * 10);
  assert.ok(high.rgb[2] / high.rgb[0] > 0.4);
  assert.ok(airMass(5, 0, DAY) > airMass(35, 0, DAY) * 3);
  assert.ok(airMass(5, 11000, DAY) < airMass(5, 0, DAY) * 0.5);
});

test("LUT da cor do Sol acompanha a função analítica", () => {
  for (const el of [0, 5, 17.3, 45]) {
    const a = sunColor(el, 0, DAY), b = sunColorLut(el, 0, DAY);
    assert.ok(Math.abs(a.rgb[0] - b.rgb[0]) < 0.03, `el=${el}`);
    assert.ok(Math.abs(a.intensity - b.intensity) < 0.03);
  }
});

test("céu: zênite azul escurece com altitude, horizonte segue claro", () => {
  const sea = skyRadiance(0.02, 0, 35, 0, DAY);
  assert.ok(sea.zenith[2] > sea.zenith[0] * 1.8, "zênite azul");
  assert.ok(sea.horizon[1] > sea.zenith[1], "horizonte mais claro que zênite");
  const high = skyRadiance(0.02, 0, 35, 12000, DAY);
  assert.ok(high.zenith[2] < sea.zenith[2] * 0.55, "deep blue em altitude");
  assert.ok(high.horizon[2] > high.zenith[2] * 1.6, "horizonte continua claro");
  const duskSun = skyRadiance(0.02, 0.98, 1, 0, { ...DAY, cloud01: 0 });
  const duskOpp = skyRadiance(0.02, -0.9, 1, 0, { ...DAY, cloud01: 0 });
  assert.ok(duskSun.airlight[0] / duskSun.airlight[2] > duskOpp.airlight[0] / duskOpp.airlight[2]);
  const over = skyRadiance(0.5, 0, 35, 0, { ...DAY, cloud01: 1 });
  assert.ok(Math.abs(over.zenith[0] - over.zenith[2]) < 0.05);
});

test("astro esmaece e avermelha perto do horizonte; airlight mistura", () => {
  const zen = celestialTransmittance(1, 0, DAY);
  const hor = celestialTransmittance(0.02, 0, DAY);
  assert.ok(zen[1] > 0.65);
  assert.ok(hor[1] < 0.1 && hor[0] > hor[2]);
  assert.deepEqual(celestialTransmittance(-0.2, 0, DAY), [0, 0, 0]);
  const mixed = applyAirlight([1, 0, 0], [0.5, 0.6, 0.8], [0.5, 0.5, 0.5]);
  assert.deepEqual(mixed, [0.75, 0.3, 0.4]);
});

test("parâmetros vêm da meteorologia do simulador (mesma fonte)", () => {
  const p = atmosphereParamsFromWeather({
    tempC: 30, pressureHpa: 1008, humidity: 80, visM: 9000, precip: 2, snow: 0, cloud: 0.4,
  });
  assert.equal(p.tempC, 30);
  assert.equal(p.precipMmH, 2);
  assert.equal(p.cloud01, 0.4);
});

test("meteorologia do observador: busca por distância/idade, célula e blend", () => {
  const fix = { lat: -22.8, lon: -43.2, atMs: 1_000_000 };
  assert.equal(shouldRefetchObserverWeather(null, -22.8, -43.2, fix.atMs), true);
  assert.equal(shouldRefetchObserverWeather(fix, -22.81, -43.21, fix.atMs + 60_000), false);
  assert.equal(shouldRefetchObserverWeather(fix, -22.8, -43.2, fix.atMs + 11 * 60_000), true);
  assert.equal(shouldRefetchObserverWeather(fix, -22.53, -43.2, fix.atMs + 60_000), true);
  assert.ok(haversineM(-22.8, -43.2, -22.53, -43.2) > 29000);
  assert.equal(weatherCellKey(-22.81, -43.21), weatherCellKey(-22.79, -43.19));
  const a = { tempC: 20, windDir: 350, summary: "a" };
  const b = { tempC: 30, windDir: 10, summary: "b" };
  const mid = blendWeather(a, b, 0.5);
  assert.equal(mid.tempC, 25);
  assert.equal(mid.windDir, 0);
  assert.equal(mid.summary, "b");
  assert.equal(blendWeather(a, b, 0).tempC, 20);
  assert.equal(blendWeather(a, b, 1).tempC, 30);
});
