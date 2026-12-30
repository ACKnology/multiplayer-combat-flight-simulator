// Física pelo formato: extração de geometria da malha + planeio sem motor.
// Executar: node scripts/test-flight.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { specFromCustom, computeMassKg } from "../aircraft";
import { geometryFromTriangles } from "../aircraftGeometry";
import { deriveParams, stepFlight, type FlightState, type FlightInput, type FlightEnv } from "../flightModel";

const env: FlightEnv = { rho: 1.225, wind: { x: 0, y: 0, z: 0 }, groundHeight: () => 0 };
const baseInp: FlightInput = {
  pitch: 0, roll: 0, yaw: 0, thrustN: 0, flaps: 0, spoiler: 0, gearPos: 0,
  brake: false, steer: 0, grip: 1, offroad: false, controlEff: 1, arcade: false,
};

/** Caixa fechada como 12 triângulos (x direita, y cima, z p/ trás). */
function box(tris: number[], x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
  const c: [number, number, number][] = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const faces = [
    [0, 1, 2, 0, 2, 3], [4, 6, 5, 4, 7, 6], [0, 4, 5, 0, 5, 1],
    [3, 2, 6, 3, 6, 7], [0, 3, 7, 0, 7, 4], [1, 5, 6, 1, 6, 2],
  ];
  for (const f of faces) for (const i of f) tris.push(...c[i]);
}

/** Malha sintética tipo F-15: fuselagem, asa, empenagem horizontal, derivas. */
function f15Mesh(): number[] {
  const tris: number[] = [];
  box(tris, -1.1, 1.1, -0.8, 0.9, -9.7, 9.7); // fuselagem
  box(tris, 0.8, 6.5, -0.15, 0.15, -1.2, 3.6); // asa direita
  box(tris, -6.5, -0.8, -0.15, 0.15, -1.2, 3.6); // asa esquerda
  box(tris, 0.8, 3.7, -0.12, 0.12, 7.4, 9.6); // estabilizador direito
  box(tris, -3.7, -0.8, -0.12, 0.12, 7.4, 9.6); // estabilizador esquerdo
  box(tris, 0.9, 1.12, 0.4, 3.0, 6.4, 9.6); // deriva direita
  box(tris, -1.12, -0.9, 0.4, 3.0, 6.4, 9.6); // deriva esquerda
  return tris;
}

const f15 = () => specFromCustom("custom-f15-formato", {
  name: "F-15", short: "F-15", length: 19.4, span: 13, mass: 20000, dryMass: 14300,
  fuelKg: 6100, wingArea: 56.5, thrust: 130000, abThrust: 210000, stallSpeed: 58,
  pitchRate: 1.1, rollRate: 3, yawRate: 0.6, gearHeight: 2.1, afterburner: true, gLimit: 9,
});
const f15Geo = () => {
  const spec = f15();
  const geo = geometryFromTriangles(f15Mesh(), spec,
    [{ x: -0.55, y: -0.3, z: 9.7 }, { x: 0.55, y: -0.3, z: 9.7 }], "sintetica");
  assert.ok(geo, "geometria extraída da malha sintética");
  return { spec, geo: geo! };
};
const quatPitch = (a: number) => ({ x: Math.sin(a / 2), y: 0, z: 0, w: Math.cos(a / 2) });

test("formato: CG, asa, empenagem, deriva e empuxo saem da malha", () => {
  const { geo } = f15Geo();
  // asa desenhada: 2 × 5,7 × 4,8 = 54,7 m² (ficha 56,5)
  assert.ok(Math.abs(geo.wingAreaMeasured - 54.7) < 6, `asa medida=${geo.wingAreaMeasured.toFixed(1)} m²`);
  assert.ok(geo.cgStation > 0.36 && geo.cgStation < 0.56, `CG=${(geo.cgStation * 100).toFixed(0)}% do comprimento`);
  assert.ok(geo.wingZ > 0, `centro de sustentação atrás do CG: ${geo.wingZ.toFixed(2)} m`);
  assert.ok(geo.tailArea > 5 && geo.tailArea < 20, `empenagem=${geo.tailArea.toFixed(1)} m²`);
  assert.ok(geo.tailZ > 5, `braço da empenagem=${geo.tailZ.toFixed(1)} m`);
  assert.ok(geo.finArea > 4, `derivas=${geo.finArea.toFixed(1)} m²`);
  assert.ok(geo.thrustY < 0, `linha de empuxo abaixo do CG: ${geo.thrustY.toFixed(2)} m`);
  assert.ok(geo.gyro.x > 0.8 && geo.gyro.y > 1.5, `inércia kx=${geo.gyro.x.toFixed(2)} ky=${geo.gyro.y.toFixed(2)}`);
});

test("formato: planeio sem motor de caça — desce estável, não cai como pedra", () => {
  const { spec, geo } = f15Geo();
  const p = deriveParams(spec, geo);
  const m = computeMassKg(spec, 0.7, spec.loadout).totalKg;
  const st: FlightState = {
    pos: { x: 0, y: 3000, z: 0 }, vel: { x: 0, y: 0, z: -120 },
    quat: quatPitch(0.05), omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
  };
  let ev = null as ReturnType<typeof stepFlight> | null;
  let mark: { y: number; z: number } | null = null;
  let stallT = 0;
  for (let t = 0; t < 45; t += 1 / 60) {
    ev = stepFlight(st, spec, p, m, { ...baseInp, thrustN: 0 }, env, 1 / 60);
    if (ev.stalled) stallT += 1 / 60;
    if (Math.abs(t - 30) < 1 / 60) mark = { y: st.pos.y, z: st.pos.z };
  }
  const glide = Math.abs(st.pos.z - mark!.z) / Math.max(1, mark!.y - st.pos.y);
  console.log(`[formato] planeio F-15 sem motor: razão ${glide.toFixed(1)}:1, V=${ev!.airspeed.toFixed(0)} m/s, vy=${st.vel.y.toFixed(1)} m/s, alfa=${(ev!.alpha * 57.3).toFixed(1)}°`);
  assert.equal(stallT, 0, "sem estol no planeio mãos-fora");
  assert.ok(glide > 4 && glide < 25, `razão de planeio de caça plausível: ${glide.toFixed(1)}:1`);
  assert.ok(ev!.airspeed > 65, `mantém velocidade de planeio: ${ev!.airspeed.toFixed(0)} m/s`);
  assert.ok(st.vel.y < -2 && st.vel.y > -30, `descida estável: vy=${st.vel.y.toFixed(1)} m/s`);
});

test("formato: embicado sem motor acelera; puxar levanta o nariz em recuperação", () => {
  const { spec, geo } = f15Geo();
  const p = deriveParams(spec, geo);
  const m = computeMassKg(spec, 0.7, spec.loadout).totalKg;
  // embicado: gravidade troca altitude por velocidade mesmo sem empuxo
  const dive: FlightState = {
    pos: { x: 0, y: 2000, z: 0 }, vel: { x: 0, y: -25, z: -70 },
    quat: quatPitch(-0.35), omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
  };
  let ev = null as ReturnType<typeof stepFlight> | null;
  for (let t = 0; t < 5; t += 1 / 60) {
    ev = stepFlight(dive, spec, p, m, { ...baseInp, thrustN: 0, pitch: t < 1 ? -0.4 : 0 }, env, 1 / 60);
  }
  console.log(`[formato] mergulho sem motor: V 74→${ev!.airspeed.toFixed(0)} m/s em 5 s`);
  assert.ok(ev!.airspeed > 100, `embicado acelera sem motor: V=${ev!.airspeed.toFixed(0)}`);
  assert.equal(ev!.stalled, false);
  // recuperação lenta: puxar o manche gira o nariz p/ cima (omega.x > 0)
  const slow: FlightState = {
    pos: { x: 0, y: 1500, z: 0 }, vel: { x: 0, y: -14, z: -62 },
    quat: quatPitch(-0.1), omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
  };
  let maxOmegaX = 0;
  for (let t = 0; t < 2; t += 1 / 60) {
    stepFlight(slow, spec, p, m, { ...baseInp, thrustN: 0, pitch: 0.8 }, env, 1 / 60);
    maxOmegaX = Math.max(maxOmegaX, slow.omega.x);
  }
  assert.ok(maxOmegaX > 0.08, `profundor levanta o nariz: omega.x máx=${maxOmegaX.toFixed(2)} rad/s`);
});

test("formato: parado no solo não estola; malha degenerada devolve null", () => {
  const { spec, geo } = f15Geo();
  const p = deriveParams(spec, geo);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const st: FlightState = {
    pos: { x: 0, y: spec.gearHeight, z: 0 }, vel: { x: 0, y: 0, z: 0 },
    quat: { x: 0, y: 0, z: 0, w: 1 }, omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
  };
  let ev = null as ReturnType<typeof stepFlight> | null;
  for (let t = 0; t < 1; t += 1 / 60) {
    ev = stepFlight(st, spec, p, m, { ...baseInp, gearPos: 1, brake: true }, env, 1 / 60);
  }
  assert.equal(ev!.stalled, false);
  assert.equal(geometryFromTriangles([0, 0, 0, 1, 0, 0, 0, 1, 0], spec), null);
});
