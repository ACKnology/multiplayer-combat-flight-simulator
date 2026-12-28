import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applySimPreset, boomDelaySec, editSimWeather, flybyAheadM, indicatedAltFt,
  lightningEnvelope, machConeAudible, normalizeSimWeather, simWeatherToWeather,
  speedMarksKt, vaporConeStrength,
} from "../climate";
import { labelOpacity, labelWorldHeight } from "../models";

test("boom: atraso = distância/343 (300 m ≈ 0,9 s; 3000 m ≈ 8,7 s)", () => {
  assert.ok(Math.abs(boomDelaySec(300) - 0.875) < 0.01);
  assert.ok(Math.abs(boomDelaySec(3000) - 8.746) < 0.01);
  assert.equal(boomDelaySec(0), 0);
});

test("cone de Mach: frente/lado inaudível, atrás audível, subsônico sempre", () => {
  const vel = { x: 0, y: 0, z: -340 }; // Mach 1 p/ −Z
  assert.equal(machConeAudible(1.2, { x: 0, y: 0, z: -800 }, vel), false); // à frente
  assert.equal(machConeAudible(1.2, { x: 800, y: 0, z: 0 }, vel), false); // abeam, fora do cone
  assert.equal(machConeAudible(1.2, { x: 200, y: 0, z: 900 }, vel), true); // atrás, dentro
  assert.equal(machConeAudible(0.8, { x: 0, y: 0, z: -800 }, vel), true); // subsônico
});

test("QNH: erro zero no ambiente; ±10 hPa ≈ ±280 ft", () => {
  assert.equal(indicatedAltFt(5000, 1013, 1013), 5000);
  assert.equal(indicatedAltFt(5000, 1013, 1023), 5280);
  assert.equal(indicatedAltFt(5000, 1013, 1003), 4720);
});

test("preset -> mexer num parâmetro vira personalizado", () => {
  const p = applySimPreset("tempestade");
  assert.equal(p.preset, "tempestade");
  const e = editSimWeather(p, { windKt: 40 });
  assert.equal(e.preset, "custom");
  assert.equal(e.windKt, 40);
  assert.equal(e.cloudKind, "cb"); // resto do preset preservado
});

test("normalização tolerante: prefs antigas/lixo não quebram e clampam", () => {
  const n = normalizeSimWeather({ windKt: 9999, qnh: "x", cloudCover: 7, preset: "zzz" });
  assert.equal(n.windKt, 120);
  assert.equal(n.qnh, 1016); // cai no preset limpo
  assert.equal(n.cloudCover, 1);
  assert.equal(n.preset, "custom");
  assert.equal(normalizeSimWeather(null).preset, "custom");
  assert.equal(normalizeSimWeather("lixo").windKt, applySimPreset("limpo").windKt);
});

test("conversão p/ Weather: overcast fechado, tempestade com raios, furacão", () => {
  const over = simWeatherToWeather(applySimPreset("nublado"));
  assert.equal(over.cloud, 1);
  assert.equal(over.source, "simulated");
  const storm = simWeatherToWeather(applySimPreset("tempestade"));
  assert.equal(storm.thunder, true);
  assert.ok((storm.lightningPerMin ?? 0) > 0);
  assert.ok(storm.precip > 10);
  const fur = simWeatherToWeather(applySimPreset("furacao"));
  assert.ok(fur.windMs > 30 && fur.pressureHpa < 975);
  const hail = simWeatherToWeather(applySimPreset("granizo"));
  assert.ok((hail.hail ?? 0) > 0.5);
  const snow = simWeatherToWeather(applySimPreset("neve"));
  assert.ok(snow.snow > 0 && snow.tempC < 0);
});

test("marcas de velocidade: flap baixa Vs, massa/G sobem, Vr=1,1Vs, Vne cai c/ altitude", () => {
  const base = { stallSpeedMs: 55, massKg: 10000, refMassKg: 10000, flaps: 0, gearDown: false, gForce: 1, maxSpeedMs: 600, sigma: 1 };
  const clean = speedMarksKt(base);
  assert.ok(Math.abs(clean.vrKt - clean.vsKt * 1.1) < 0.01);
  assert.ok(speedMarksKt({ ...base, flaps: 1 }).vsKt < clean.vsKt);
  assert.ok(speedMarksKt({ ...base, massKg: 14000 }).vsKt > clean.vsKt);
  assert.ok(speedMarksKt({ ...base, gForce: 4 }).vsKt > clean.vsKt * 1.9);
  assert.ok(speedMarksKt({ ...base, sigma: 0.4 }).vneKt < clean.vneKt);
});

test("vapor Prandtl–Glauert: pico perto de Mach 1, some longe, umidade manda", () => {
  assert.ok(vaporConeStrength(0.99, 0.8) > 0.6);
  assert.equal(vaporConeStrength(0.7, 0.8), 0);
  assert.equal(vaporConeStrength(1.5, 0.8), 0);
  assert.ok(vaporConeStrength(0.99, 0.2) < vaporConeStrength(0.99, 0.9));
});

test("envelope do raio: pulsos sobem e apagam (dispersão em sequência)", () => {
  assert.equal(lightningEnvelope(-0.1), 0);
  assert.ok(lightningEnvelope(0.03) > 0.8);
  assert.ok(lightningEnvelope(0.1) < lightningEnvelope(0.03));
  assert.ok(lightningEnvelope(0.34) > 0.5);
  assert.equal(lightningEnvelope(1.2), 0);
});

test("flyby: distância = velocidade × tempo (2–10 s, padrão 3)", () => {
  assert.equal(flybyAheadM(100, 3), 300);
  assert.equal(flybyAheadM(100, 10), 1000);
  assert.equal(flybyAheadM(100, 99), 1000); // clamp 10 s
  assert.equal(flybyAheadM(10, 3), 160); // mínimo legível
});

test("rótulo: altura mundial ∝ distância e FOV, inverso do viewport, com clamp", () => {
  const near = labelWorldHeight(500, 60, 900, 36);
  const far = labelWorldHeight(5000, 60, 900, 36);
  assert.ok(Math.abs(far / near - 10) < 0.01); // mesmo tamanho em px
  assert.ok(labelWorldHeight(500, 30, 900, 36) < near); // tele: menor no mundo
  assert.ok(labelWorldHeight(500, 60, 450, 36) > near); // viewport menor: maior
  assert.equal(labelWorldHeight(1e7, 60, 900, 36), 850);
  assert.equal(labelOpacity(5), 0);
  assert.equal(labelOpacity(1000), 1);
  assert.equal(labelOpacity(40000), 0);
});
