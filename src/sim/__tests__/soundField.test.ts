// Testes do campo sonoro — Frente 5 (som das outras aeronaves,
// impacto/crack, regimes do híbrido) + anti-pipoco do boom (ADS-B).
// Executar: node scripts/test-flight.mjs (agrupa todos os __tests__/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  absorptionCutoffHz, airAbsorptionDbPerKm, closestApproach, crackIntensity,
  directivity, dopplerFactor, emitterGain, impactTimbre, inferEngine01,
  phaseEngine01, regimePitch, regimeWeights, selectEmitters, shouldBoom,
  speedOfSoundMs,
} from "../soundField";

const near = (a: number, b: number, tol: number, msg: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

test("absorção atmosférica: agudo morre primeiro, ar seco absorve mais", () => {
  assert.ok(airAbsorptionDbPerKm(8000, 20, 0.7) > airAbsorptionDbPerKm(1000, 20, 0.7) * 8,
    "8 kHz absorve uma ordem de grandeza mais que 1 kHz");
  assert.ok(airAbsorptionDbPerKm(4000, 20, 0.1) > airAbsorptionDbPerKm(4000, 20, 0.9),
    "dia seco perde o agudo antes do dia úmido");
  near(absorptionCutoffHz(30, 20, 0.7), 16000, 1, "perto: espectro inteiro");
  const cut1km = absorptionCutoffHz(1000, 20, 0.7);
  const cut4km = absorptionCutoffHz(4000, 20, 0.7);
  assert.ok(cut1km > 2000 && cut1km < 9000, `1 km corta em ~${Math.round(cut1km)} Hz`);
  assert.ok(cut4km < cut1km * 0.6, "4 km: só grave/médio sobra (rugido abafado)");
  assert.ok(absorptionCutoffHz(3000, 20, 0.1) < absorptionCutoffHz(3000, 20, 0.9),
    "mesma distância, ar seco soa mais abafado");
});

test("Doppler: aproximando sobe, afastando cai, parado é 1", () => {
  const toSrc = { x: 1, y: 0, z: 0 };
  const still = { x: 0, y: 0, z: 0 };
  near(dopplerFactor(still, still, toSrc), 1, 0.001, "parado");
  const approaching = dopplerFactor({ x: -80, y: 0, z: 0 }, still, toSrc);
  const receding = dopplerFactor({ x: 80, y: 0, z: 0 }, still, toSrc);
  assert.ok(approaching > 1.25, `vindo a 80 m/s: ×${approaching.toFixed(2)}`);
  assert.ok(receding < 0.85, `indo a 80 m/s: ×${receding.toFixed(2)}`);
  // ouvinte se movendo conta igual (torre fixa × câmera voando)
  assert.ok(dopplerFactor(still, { x: 80, y: 0, z: 0 }, toSrc) > 1.25, "ouvinte aproxima");
  near(speedOfSoundMs(20), 343, 2, "c a 20 °C ≈ 343 m/s");
});

test("diretividade: escape atrás, fan na frente, hélice uniforme", () => {
  const rear = directivity(-1, false), front = directivity(1, false), side = directivity(0, false);
  assert.ok(rear.roar > side.roar && side.roar > front.roar, "rugido do jato é atrás");
  assert.ok(front.whine > side.whine && side.whine > rear.whine, "assovio do fan é na frente");
  const propFront = directivity(1, true), propRear = directivity(-1, true);
  assert.ok(Math.abs(propFront.roar - propRear.roar) < 0.05, "hélice irradia parecido p/ frente/trás");
});

test("ganho do emissor: 737 audível longe, C172 só perto, cone cala", () => {
  const b737 = { thrustN: 215000, eng01: 0.9, aspect: -0.6 };
  const c172 = { thrustN: 2550, eng01: 0.9, aspect: -0.6, propeller: true };
  assert.ok(emitterGain({ ...b737, distM: 400 }) > 0.25, "737 a 400 m na torre: forte");
  assert.ok(emitterGain({ ...b737, distM: 3000 }) > 0.02, "737 a 3 km: ainda presente");
  assert.ok(emitterGain({ ...c172, distM: 400 }) < emitterGain({ ...b737, distM: 400 }) * 0.5,
    "C172 na mesma distância é bem mais fraco");
  assert.ok(emitterGain({ ...c172, distM: 3000 }) < 0.012, "C172 a 3 km: fora do pool");
  assert.equal(emitterGain({ ...b737, distM: 100, eng01: 0 }), 0, "motor desligado não soa");
  assert.equal(emitterGain({ ...b737, distM: 100, coneGain: 0 }), 0, "na frente do cone de Mach: silêncio");
  assert.ok(emitterGain({ ...b737, distM: 500, afterburner: true })
    > emitterGain({ ...b737, distM: 500 }) * 1.3, "pós-combustão é mais alto");
  assert.ok(emitterGain({ ...b737, distM: 500, aspect: -1 })
    > emitterGain({ ...b737, distM: 500, aspect: 1 }), "atrás do escape soa mais que na frente");
});

test("pool com histerese: quem soa não pisca p/ fora por empate", () => {
  const cands = [
    { id: "a", score: 0.30 }, { id: "b", score: 0.20 },
    { id: "c", score: 0.19 }, { id: "d", score: 0.005 },
  ];
  assert.deepEqual(selectEmitters(cands, 2, new Set()), ["a", "b"], "duas mais audíveis");
  // c passa b por pouco, mas b já soa: histerese segura b (sem pipoco)
  const flipped = [
    { id: "a", score: 0.30 }, { id: "b", score: 0.20 }, { id: "c", score: 0.22 },
  ];
  assert.deepEqual(selectEmitters(flipped, 2, new Set(["a", "b"])), ["a", "b"], "histerese segura");
  // c fica MUITO mais audível: aí troca
  const loud = [
    { id: "a", score: 0.30 }, { id: "b", score: 0.20 }, { id: "c", score: 0.45 },
  ];
  assert.deepEqual(selectEmitters(loud, 2, new Set(["a", "b"])), ["c", "a"], "troca quando merece");
  assert.deepEqual(selectEmitters(cands, 0, new Set()), [], "pool zero = silêncio");
});

test("regimes do híbrido: crossfade idle→militar→AB soma 1", () => {
  assert.deepEqual(regimeWeights(0, false, true), { idle: 0, military: 0, ab: 0 }, "parado");
  assert.deepEqual(regimeWeights(0.8, false, false), { idle: 0, military: 0, ab: 0 }, "desligado");
  const idle = regimeWeights(0.2, false, true);
  assert.ok(idle.idle > 0.95, "idle puro em marcha lenta");
  const mid = regimeWeights(0.6, false, true);
  near(mid.idle + mid.military + mid.ab, 1, 0.001, "crossfade soma 1");
  assert.ok(mid.idle > 0.2 && mid.military > 0.2, "meio do caminho mistura os dois loops");
  const mil = regimeWeights(0.95, false, true);
  assert.ok(mil.military > 0.95, "militar puro sem AB");
  const ab = regimeWeights(1, true, true);
  assert.ok(ab.ab > 0.95, "AB puro no talo");
  assert.ok(regimePitch(1, 1) > regimePitch(0.2, 1), "pitch sobe com RPM");
  assert.ok(regimePitch(0.6, 1.3) > regimePitch(0.6, 0.8), "Doppler multiplica o pitch");
});

test("regime inferido: fase do NPC e leitura física do ADS-B", () => {
  assert.ok(phaseEngine01("takeoff").eng01 > 0.9, "decolagem = potência");
  assert.ok(phaseEngine01("final").eng01 < 0.45, "final = reduzido");
  assert.ok(phaseEngine01("rollout").reverse01 > 0.7, "rollout = reverso");
  assert.ok(phaseEngine01("hold").eng01 <= 0.25, "ponto de espera = idle");
  const climb = inferEngine01({ onGround: false, speedMs: 90, vsMs: 12, accelMs2: 0 });
  const descent = inferEngine01({ onGround: false, speedMs: 70, vsMs: -4, accelMs2: 0 });
  assert.ok(climb.eng01 > descent.eng01 + 0.3, "subindo denuncia manete");
  const rollout = inferEngine01({ onGround: true, speedMs: 55, vsMs: 0, accelMs2: -1.8 });
  assert.ok(rollout.reverse01 > 0.6, "desacelerando rápido no solo = reverso");
  const takeoffRoll = inferEngine01({ onGround: true, speedMs: 60, vsMs: 0, accelMs2: 2.2 });
  assert.ok(takeoffRoll.eng01 > 0.9 && takeoffRoll.reverse01 === 0, "corrida de decolagem ≠ reverso");
  const parked = inferEngine01({ onGround: true, speedMs: 0, vsMs: 0, accelMs2: 0 });
  assert.ok(parked.eng01 <= 0.25, "parado no pátio = idle");
});

test("impacto por peça + crack do projétil que passa perto", () => {
  assert.ok(impactTimbre("canopy").brightness > impactTimbre("fuselage").brightness,
    "canopy estilhaça agudo, fuselagem é baque surdo");
  assert.ok(impactTimbre("wingL").ringHz > impactTimbre("engine").ringHz,
    "chapa fina da asa ressoa mais agudo que o motor denso");
  assert.ok(impactTimbre(undefined).bodyHz < 150, "sem peça = condução grave pelo casco");
  const miss = closestApproach({ x: -100, y: 0, z: 30 }, { x: 100, y: 0, z: 30 }, { x: 0, y: 0, z: 0 });
  near(miss.distM, 30, 0.01, "distância lateral do tiro");
  near(miss.t, 0.5, 0.01, "ponto de maior aproximação no meio do segmento");
  assert.ok(crackIntensity(15, 900) > 0.7, "bala supersônica a 15 m: crack seco forte");
  assert.ok(crackIntensity(120, 900) < crackIntensity(15, 900) * 0.3, "longe o crack some");
  assert.equal(crackIntensity(15, 250), 0, "subsônico não tem crack");
  assert.equal(crackIntensity(400, 900), 0, "a 400 m não se ouve crack");
});

test("anti-pipoco do boom: jitter não dispara, passagem real sim", () => {
  const base = {
    wasAhead: true, ahead: false, aheadForMs: 5000, nowMs: 100000,
    lastBoomAtMs: 0, lastGlobalBoomAtMs: 0, mach: 1.3, distM: 2000,
  };
  assert.equal(shouldBoom(base), true, "passagem supersônica real dispara");
  assert.equal(shouldBoom({ ...base, aheadForMs: 300 }), false,
    "jitter de track (à frente por 0,3 s) não dispara");
  assert.equal(shouldBoom({ ...base, lastBoomAtMs: 90000 }), false,
    "mesmo contato de novo em 10 s: cooldown segura");
  assert.equal(shouldBoom({ ...base, lastGlobalBoomAtMs: 98000 }), false,
    "outro boom há 2 s: cooldown global segura a salva");
  assert.equal(shouldBoom({ ...base, mach: 1.01 }), false,
    "Mach limítrofe (spike de velocidade do feed) não dispara");
  assert.equal(shouldBoom({ ...base, distM: 15000 }), false, "longe demais não dispara");
});
