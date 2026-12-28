// Testes do modelo de voo por pontos aerodinâmicos + contato com o solo.
// Executar: node scripts/test-flight.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { byId, computeMassKg, specFromCustom } from "../aircraft";
import {
  deriveParams, stepFlight, stallSpeedAt, clCurve, collisionDamage,
  type FlightState, type FlightInput, type FlightEnv, type FlightEvents,
} from "../flightModel";

const env: FlightEnv = { rho: 1.225, wind: { x: 0, y: 0, z: 0 }, groundHeight: () => 0 };
const baseInp: FlightInput = {
  pitch: 0, roll: 0, yaw: 0, thrustN: 0, flaps: 0, spoiler: 0, gearPos: 1,
  brake: false, steer: 0, grip: 1, offroad: false, controlEff: 1, arcade: false,
};
const quatPitch = (a: number) => ({ x: Math.sin(a / 2), y: 0, z: 0, w: Math.cos(a / 2) });
const bankOf = (st: FlightState) => {
  // rolagem a partir do vetor "direita" do corpo: + = asa direita p/ baixo
  const q = st.quat;
  const rx = 1 - 2 * (q.y * q.y + q.z * q.z);
  const ry = 2 * (q.x * q.y + q.z * q.w);
  return Math.atan2(-ry, rx);
};
const pitchOf = (st: FlightState) => {
  const q = st.quat;
  const fy = 2 * (q.y * q.z - q.x * q.w); // componente y do nariz (-z girado) com sinal
  return Math.asin(Math.max(-1, Math.min(1, -fy)));
};

function run(
  specId: string, st: FlightState, seconds: number,
  inp: (t: number, st: FlightState) => Partial<FlightInput>,
  massKg?: number,
): { st: FlightState; ev: FlightEvents; maxBank: number; leftGroundAt: number | null; dist: number } {
  const spec = byId(specId);
  const p = deriveParams(spec);
  const m = massKg ?? computeMassKg(spec, 1, spec.loadout).totalKg;
  let ev: FlightEvents | null = null;
  let maxBank = 0, leftGroundAt: number | null = null, liftoffDist = 0;
  const x0 = st.pos.x, z0 = st.pos.z;
  const dt = 1 / 60;
  for (let t = 0; t < seconds; t += dt) {
    ev = stepFlight(st, spec, p, m, { ...baseInp, ...inp(t, st) }, env, dt);
    maxBank = Math.max(maxBank, Math.abs(bankOf(st)));
    if (leftGroundAt === null && !ev.contact && st.pos.y > spec.gearHeight + 1.5) { leftGroundAt = t; liftoffDist = Math.hypot(st.pos.x - x0, st.pos.z - z0); }
  }
  return { st, ev: ev!, maxBank, leftGroundAt, dist: liftoffDist || Math.hypot(st.pos.x - x0, st.pos.z - z0) };
}
const airState = (v: number, alpha: number, y = 800): FlightState => ({
  pos: { x: 0, y, z: 0 }, vel: { x: 0, y: 0, z: -v },
  quat: quatPitch(alpha), omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
});
const groundState = (specId: string, v = 0): FlightState => ({
  pos: { x: 0, y: byId(specId).gearHeight, z: 0 }, vel: { x: 0, y: 0, z: -v },
  quat: { x: 0, y: 0, z: 0, w: 1 }, omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
});

test("sustentação ≈ peso em velocidade de cruzeiro (F-16)", () => {
  const spec = byId("f16");
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const { ev } = run("f16", airState(120, 0.11), 0.1, () => ({ thrustN: 9000, gearPos: 0 }));
  assert.ok(Math.abs(ev.liftN - m * 9.81) / (m * 9.81) < 0.18,
    `lift=${Math.round(ev.liftN)} peso=${Math.round(m * 9.81)}`);
});

test("abaixo da velocidade de estol não sustenta o peso", () => {
  const spec = byId("f16");
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const vs = stallSpeedAt(spec, p, m);
  assert.ok(vs > 45 && vs < 75, `Vs=${vs.toFixed(1)} m/s`);
  const { ev } = run("f16", airState(vs * 0.75, spec.aStall), 0.1, () => ({ gearPos: 0 }));
  assert.ok(ev.liftN < m * 9.81 * 0.8, `lift=${Math.round(ev.liftN)} peso=${Math.round(m * 9.81)}`);
});

test("estol: CL cai além do ângulo crítico", () => {
  const spec = byId("f16");
  const p = deriveParams(spec);
  const clAtStall = clCurve(spec.aStall, p.clmax, spec.aStall, p.a0, p.aWing);
  const clDeep = clCurve(spec.aStall + 0.35, p.clmax, spec.aStall, p.a0, p.aWing);
  assert.ok(clDeep < clAtStall * 0.75, `CL estol=${clAtStall.toFixed(2)} profundo=${clDeep.toFixed(2)}`);
});

test("aileron gera rolagem no ar", () => {
  const { st, maxBank } = run("f16", airState(130, 0.06), 1.2,
    () => ({ roll: 1, thrustN: 12000, gearPos: 0 }));
  assert.ok(maxBank > 0.5, `bank máx=${maxBank.toFixed(2)} rad`);
  assert.ok(st.omega.z < 0, "rolando p/ direita (omega.z<0)");
});

test("TONNEAU NO SOLO é impossível (parado e rolando)", () => {
  const parado = run("f16", groundState("f16"), 3, () => ({ roll: 1, pitch: 1, thrustN: 0 }));
  assert.ok(parado.maxBank < 0.05, `parado bank=${parado.maxBank.toFixed(3)}`);
  assert.ok(parado.ev.contact);
  const rolando = run("f16", groundState("f16", 32), 4,
    () => ({ roll: 1, thrustN: 26000 }));
  assert.ok(rolando.maxBank < 0.14, `rolando bank=${rolando.maxBank.toFixed(3)}`);
});

test("decolagem F-16: só sai do solo com velocidade de sustentação", () => {
  let rotSpeed = 0;
  const r = run("f16", groundState("f16"), 40, (_t, st) => {
    const v = Math.hypot(st.vel.x, st.vel.z);
    if (v > 72 && rotSpeed === 0) rotSpeed = v;
    return { thrustN: 115000, flaps: 0.5, pitch: st.pos.y > 4 ? 0.3 : v > 72 ? 0.85 : 0 };
  });
  assert.ok(r.leftGroundAt !== null, "decolou");
  assert.ok(r.dist < 1600, `distância até sair do solo=${Math.round(r.dist)} m`);
});

test("puxar sem velocidade/empuxo não decola (peso de verdade)", () => {
  const r = run("f16", groundState("f16"), 10, () => ({ thrustN: 22000, pitch: 1 }));
  assert.equal(r.leftGroundAt, null);
  assert.ok(r.st.pos.y < byId("f16").gearHeight + 2.5, `y=${r.st.pos.y.toFixed(2)}`);
});

test("impacto vertical alto é detectado como toque duro; suave não", () => {
  const duro = run("f16", { ...airState(65, 0.08, 26), vel: { x: 0, y: -12, z: -65 } }, 4,
    () => ({ thrustN: 20000 }));
  assert.ok(duro.ev.contact);
  const suave = run("f16", { ...airState(68, 0.1, 14), vel: { x: 0, y: -1.8, z: -68 } }, 5,
    () => ({ thrustN: 26000, flaps: 0.5 }));
  assert.ok(suave.ev.contact, "pousou e ficou no solo");
  assert.ok(Math.abs(suave.st.vel.y) < 1);
});

test("colisão entre aeronaves: dano cresce com a velocidade relativa", () => {
  assert.ok(collisionDamage(3) < 20, "encostão de táxi machuca pouco");
  assert.ok(collisionDamage(12) > 100);
  assert.ok(collisionDamage(28) > 700, "colisão em voo destrói caça (hp~110)");
  assert.ok(collisionDamage(20) > collisionDamage(10));
});

test("táxi com bequilha: guinada suave, contínua, sem saltos", () => {
  const spec = byId("f16");
  const st = groundState("f16", 6);
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  let steer = 0, prevYawRate = 0, signFlips = 0, maxYawRate = 0, heading = 0;
  const dt = 1 / 60;
  for (let t = 0; t < 7; t += dt) {
    // mesmo amortecimento do engine: alvo proporcional c/ autoridade por velocidade
    const gs = Math.hypot(st.vel.x, st.vel.z);
    const target = 0.85 * Math.max(0.16, Math.min(1, 1.7 / (1 + gs / 7)));
    steer += Math.max(-2.4 * dt, Math.min(2.4 * dt, target - steer));
    steer += (target - steer) * Math.min(1, 6 * dt);
    stepFlight(st, spec, p, m, { ...baseInp, thrustN: 4200, steer }, env, dt);
    const yr = -st.omega.y; // + = guinando p/ direita
    if (t > 1 && Math.sign(yr) !== Math.sign(prevYawRate) && Math.abs(yr) > 0.02) signFlips++;
    prevYawRate = yr;
    maxYawRate = Math.max(maxYawRate, Math.abs(yr));
    heading += yr * dt;
  }
  assert.ok(heading > 0.45, `virou ${heading.toFixed(2)} rad no táxi`);
  assert.ok(maxYawRate < 0.65, `taxa de guinada máx=${maxYawRate.toFixed(2)} rad/s`);
  assert.equal(signFlips, 0, "sem oscilação/saltos de direção");
});

test("estabilidade longitudinal: perturbação de alfa volta p/ o trim", () => {
  const r = run("f16", airState(140, 0.3), 3, () => ({ thrustN: 16000, gearPos: 0 }));
  assert.ok(Math.abs(pitchOf(r.st)) < 0.3, `pitch final=${pitchOf(r.st).toFixed(2)}`);
});

test("custom-* (F-15 do Inspector): parâmetros e estol sensatos", () => {
  const spec = specFromCustom("custom-f15", {
    name: "F-15", short: "F-15", length: 19.4, span: 13, mass: 20000, dryMass: 14300,
    fuelKg: 6100, wingArea: 56.5, thrust: 130000, abThrust: 210000, stallSpeed: 58,
    pitchRate: 1.1, rollRate: 3.0, yawRate: 0.6, gearHeight: 2.1, afterburner: true,
  });
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const vs = stallSpeedAt(spec, p, m);
  assert.ok(vs > 45 && vs < 80, `Vs F-15=${vs.toFixed(1)} m/s (${Math.round(vs * 1.944)} kt)`);
  assert.ok(p.inertia.y > p.inertia.x && p.tailArea > 5);
});

test("freio de estacionamento segura parado com empuxo moderado", () => {
  const r = run("f16", groundState("f16"), 6, () => ({ thrustN: 26000, brake: true }));
  assert.ok(r.dist < 1.5, `deslocou ${r.dist.toFixed(2)} m com freio aplicado`);
});
test("frenagem no pouso para em distância realista", () => {
  const r = run("f16", groundState("f16", 62), 30,
    () => ({ thrustN: 2500, brake: true, spoiler: 1 }));
  assert.ok(Math.hypot(r.st.vel.x, r.st.vel.z) < 0.6, "parou");
  assert.ok(r.dist > 250 && r.dist < 1100, `distância de frenagem=${Math.round(r.dist)} m`);
});

test("FBW: centralizar o manche para a rolagem rápido (sem continuar girando)", () => {
  const st = airState(180, 0.04);
  run("f16", st, 0.8, () => ({ roll: 1, thrustN: 50000, gearPos: 0 }));
  const rateRolling = Math.abs(st.omega.z);
  assert.ok(rateRolling > 1.6, `taxa de rolagem comandada=${rateRolling.toFixed(2)} rad/s`);
  run("f16", st, 0.45, () => ({ roll: 0, thrustN: 50000, gearPos: 0 }));
  assert.ok(Math.abs(st.omega.z) < 0.35, `após centralizar omega.z=${st.omega.z.toFixed(2)} rad/s`);
});

test("FBW: resposta de arfagem imediata e para ao centralizar", () => {
  const st = airState(180, 0.04);
  const { ev } = run("f16", st, 0.6, () => ({ pitch: 1, thrustN: 60000, gearPos: 0 }));
  assert.ok(ev.gForce > 2.2, `resposta de G ao puxar=${ev.gForce.toFixed(1)}`);
  run("f16", st, 0.8, () => ({ pitch: 0, thrustN: 60000, gearPos: 0 }));
  assert.ok(Math.abs(st.omega.x) < 0.22, `após centralizar omega.x=${st.omega.x.toFixed(2)} rad/s`);
});

test("velocidade máxima: empuxo vence arrasto em velocidade de caça (F-16 e custom F-15)", () => {
  // equilíbrio empuxo=arrasto ao nível do mar, pós-combustão, CD total
  // aproximado do modelo (cd0 + perfil da asa + onda supersônica)
  const vmax = (T: number, S: number, cd: number) => Math.sqrt((2 * T) / (1.225 * S * cd));
  const f16 = byId("f16");
  assert.ok(vmax(f16.abThrust, f16.wingArea, f16.cd0 + 0.002 + 0.012) > 420, "F-16 AB > 420 m/s no nível do mar");
  const f15 = specFromCustom("custom-f15", {
    name: "F-15", short: "F-15", length: 19.4, span: 13, mass: 20000,
    dryMass: 13000, fuelKg: 6000, wingArea: 56, thrust: 130000, abThrust: 210000, maxSpeed: 740,
  });
  assert.equal(f15.supersonic, true);
  assert.equal(f15.afterburner, true);
  assert.ok(vmax(f15.abThrust, f15.wingArea, f15.cd0 + 0.002 + 0.012) > 380, "F-15 custom AB > 380 m/s");
  // relação empuxo/peso > 1 com massa média: subida quase vertical possível
  const m = computeMassKg(f15, 0.6, f15.loadout).totalKg;
  assert.ok(f15.abThrust / (m * 9.81) > 1, `T/W=${(f15.abThrust / (m * 9.81)).toFixed(2)}`);
});

test("recuperação de estol: nariz baixo + potência volta a voar", () => {
  const st = airState(52, 0.5); // lento e com alfa alto: estolado
  const { ev } = run("f16", st, 7, (t) => ({
    pitch: t < 1.2 ? -0.5 : 0, thrustN: 110000, gearPos: 0,
  }));
  assert.ok(ev.airspeed > 90, `velocidade após recuperação=${ev.airspeed.toFixed(0)} m/s`);
  assert.equal(ev.stalled, false);
});

test("FBW: puxar tudo atinge ~9G em velocidade adequada sem passar muito", () => {
  const st = airState(270, 0.03, 4000);
  let maxG = 0;
  const spec = byId("f16");
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 0.7, spec.loadout).totalKg;
  for (let t = 0; t < 3; t += 1 / 60) {
    const ev = stepFlight(st, spec, p, m,
      { ...baseInp, pitch: 1, thrustN: spec.abThrust, gearPos: 0 }, env, 1 / 60);
    maxG = Math.max(maxG, ev.gForce);
  }
  assert.ok(maxG > 8.2, `maxG=${maxG.toFixed(1)} (limite da spec ${spec.gLimit})`);
  assert.ok(maxG < 10.5, `maxG=${maxG.toFixed(1)} passou muito do limite`);
});

test("touchdown captura velocidade PRÉ-contato e o ponto que tocou (nariz/barriga)", () => {
  // queda vertical de nariz, gs~0: antes vy era lido após os subpassos
  // amortecerem e o engine nem classificava — a aeronave fincava inteira
  const spec = byId("f16");
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const drop = (quat: FlightState["quat"], vy: number, y: number) => {
    const st: FlightState = {
      pos: { x: 0, y, z: 0 }, vel: { x: 0, y: vy, z: 0 },
      quat, omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
    };
    for (let t = 0; t < 2; t += 1 / 60) {
      const ev = stepFlight(st, spec, p, m, { ...baseInp, gearPos: 0 }, env, 1 / 60);
      if (ev.touchdown) return ev.touchdown;
    }
    return null;
  };
  // nariz p/ baixo (pitch -80°): primeiro contato é a ponta do nariz
  const nose = drop(quatPitch(-1.4), -35, 14);
  assert.ok(nose, "sem touchdown de nariz");
  assert.equal(nose!.kind, "nose");
  assert.ok(nose!.vy < -28, `vy de impacto subestimado: ${nose!.vy}`);
  assert.ok(nose!.speed > 28 && nose!.gs < 6);
  // barriga nivelada caindo a -22 m/s, gs baixo
  const belly = drop({ x: 0, y: 0, z: 0, w: 1 }, -22, 6);
  assert.ok(belly, "sem touchdown de barriga");
  assert.ok(belly!.vy < -17, `vy de barriga subestimado: ${belly!.vy}`);
  assert.ok(belly!.kind === "belly" || belly!.kind === "wingtip");
});

// ------------------------------------------------ item 11: manobrabilidade de combate
function maxGPull(spec: ReturnType<typeof byId>, V: number, fuelFrac = 1) {
  const p = deriveParams(spec);
  const m = computeMassKg(spec, fuelFrac, spec.loadout).totalKg;
  const st = airState(V, 0.04, 4000);
  let maxG = 0;
  for (let t = 0; t < 3; t += 1 / 60) {
    const ev = stepFlight(st, spec, p, m, { ...baseInp, pitch: 1, thrustN: spec.abThrust, gearPos: 0 }, env, 1 / 60);
    maxG = Math.max(maxG, ev.gForce);
  }
  return maxG;
}

test("caça puxa G de combate em velocidade adequada (limitador de alfa não trava em ~2G)", () => {
  // antes o teto de alfa era 0,27 rad (15°) e o F-16 só fazia 3,5G a 180 m/s
  assert.ok(maxGPull(byId("f16"), 180) > 6, `F-16@180 maxG=${maxGPull(byId("f16"), 180).toFixed(1)}`);
  assert.ok(maxGPull(byId("f16"), 240) > 8.2);
  assert.ok(maxGPull(byId("f16"), 300) < 10.5, "não passa muito do limite de 9G");
  // Cessna continua limitado realista
  assert.ok(maxGPull(byId("c172"), 60) < 4.3, `C172 maxG=${maxGPull(byId("c172"), 60).toFixed(1)}`);
});

test("custom F-15 pesado com área/massa herdadas de caça leve ganha coerência e puxa G", () => {
  // cenário do relato: F-15 de 22 t salvo com os 28 m²/9,5 t do F-16
  const spec = specFromCustom("custom-f15-herdado", {
    name: "F-15", short: "F-15", length: 19.4, span: 13, mass: 9500, dryMass: 14300,
    fuelKg: 6100, wingArea: 28, thrust: 130000, abThrust: 210000, stallSpeed: 62,
    pitchRate: 1.15, gLimit: 9, afterburner: true,
  });
  assert.ok(spec.wingArea > 42, `área efetiva=${spec.wingArea.toFixed(1)} m² (declarada 28)`);
  assert.ok(spec.mass >= 14300, `massa de referência=${spec.mass}`);
  assert.ok(maxGPull(spec, 150) > 4.8, `F-15@150 maxG=${maxGPull(spec, 150).toFixed(1)} (antes ~2,5)`);
  assert.ok(maxGPull(spec, 180) > 6.5, `F-15@180 maxG=${maxGPull(spec, 180).toFixed(1)} (antes ~3,5)`);
  assert.ok(maxGPull(spec, 240) > 8.2, "atinge o limite da spec em velocidade");
});

test("guinada/derrapada de caça: beta controlado com leme e recuperação ao centralizar", () => {
  const spec = byId("f16");
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 0.7, spec.loadout).totalKg;
  for (const [V, minBeta, maxBeta] of [[120, 0.14, 0.34], [180, 0.12, 0.3], [240, 0.09, 0.24]] as const) {
    const st = airState(V, 0.06, 4000);
    let beta = 0, peak = 0;
    for (let t = 0; t < 2.5; t += 1 / 60) {
      const ev = stepFlight(st, spec, p, m, { ...baseInp, yaw: 1, thrustN: spec.thrust, gearPos: 0 }, env, 1 / 60);
      beta = ev.beta; peak = Math.max(peak, Math.abs(ev.beta));
    }
    assert.ok(Math.abs(beta) > minBeta, `V=${V} derrapada fraca: beta=${(beta * 57.3).toFixed(1)}°`);
    assert.ok(peak < maxBeta, `V=${V} beta descontrolado: ${(peak * 57.3).toFixed(1)}°`);
    // centralizou: beta volta p/ perto de zero em 1 s, sem girar sozinho
    for (let t = 0; t < 1; t += 1 / 60) {
      const ev = stepFlight(st, spec, p, m, { ...baseInp, thrustN: spec.thrust, gearPos: 0 }, env, 1 / 60);
      beta = ev.beta;
    }
    assert.ok(Math.abs(beta) < 0.09, `V=${V} não recuperou: beta=${(beta * 57.3).toFixed(1)}°`);
    assert.ok(Math.abs(st.omega.y) < 0.2, `V=${V} omega.y=${st.omega.y.toFixed(2)}`);
  }
  // glissada (leme + aileron contrário) também segura beta sem despencar
  const st = airState(150, 0.06, 4000);
  let beta = 0;
  for (let t = 0; t < 2.5; t += 1 / 60) {
    const ev = stepFlight(st, spec, p, m, { ...baseInp, yaw: 1, roll: -0.5, thrustN: spec.thrust, gearPos: 0 }, env, 1 / 60);
    beta = ev.beta;
  }
  assert.ok(Math.abs(beta) > 0.1 && Math.abs(beta) < 0.32, `glissada beta=${(beta * 57.3).toFixed(1)}°`);
});

// ------------------------------------------------ item 13: teto de serviço atingível
import { jetThrustFactor } from "../flightModel";
import { airDensity, DEFAULT_WX } from "../weather";

test("F-15 custom sustenta voo perto do teto de 65.000 ft, sem parede invisível", () => {
  const spec = specFromCustom("custom-f15-teto", {
    name: "F-15", short: "F-15", length: 19.4, span: 13, mass: 20000, dryMass: 14300,
    fuelKg: 6100, wingArea: 56.5, thrust: 130000, abThrust: 210000, maxSpeed: 740,
    stallSpeed: 58, pitchRate: 1.1, gLimit: 9, ceilingFt: 65000, afterburner: true,
  });
  assert.equal(spec.ceilingFt, 65000);
  const p = deriveParams(spec);
  // excesso de empuxo (subida sustentada) na melhor velocidade, meio tanque
  const bestRoc = (alt: number, fuel: number) => {
    const atm = airDensity(alt, 0, DEFAULT_WX);
    const m = computeMassKg(spec, fuel, spec.loadout).totalKg, W = m * 9.81;
    let best = -99;
    for (let V = 150; V <= 620; V += 10) {
      const q = 0.5 * atm.rho * V * V, CL = W / (q * spec.wingArea);
      if (CL > p.clmax * 0.92) continue;
      const mach = V / atm.a;
      const CD = spec.cd0 + 0.012 + 0.002 + p.kInd * CL * CL;
      const D = q * spec.wingArea * CD;
      const T = spec.abThrust * jetThrustFactor(atm.sigma, mach);
      best = Math.max(best, ((T - D) * V) / W);
    }
    return best;
  };
  assert.ok(bestRoc(15000, 0.5) > 15, `subida@15km=${bestRoc(15000, 0.5).toFixed(1)} m/s`);
  assert.ok(bestRoc(18000, 0.5) > 5, `subida@18km=${bestRoc(18000, 0.5).toFixed(1)} m/s`);
  assert.ok(bestRoc(19812, 0.5) > 0.5, `subida@19,8km (65k ft)=${bestRoc(19812, 0.5).toFixed(1)} m/s`);
  // rarefação coerente: densidade cai com altitude, sem congelar/desabar
  const r10 = airDensity(10000, 0, DEFAULT_WX).rho;
  const r20 = airDensity(19812, 0, DEFAULT_WX).rho;
  const r30 = airDensity(30000, 0, DEFAULT_WX).rho;
  assert.ok(r10 > r20 && r20 > r30 && r20 > 0.07 && r20 < 0.11, `rho20km=${r20.toFixed(3)}`);
  // controle no teto: puxar gera G de verdade (não perde o profundor)
  const atm = airDensity(19812, 0, DEFAULT_WX);
  const m = computeMassKg(spec, 0.5, spec.loadout).totalKg;
  const st = airState(460, 0.1, 19812);
  const T = spec.abThrust * jetThrustFactor(atm.sigma, 460 / atm.a);
  let maxG = 0;
  for (let t = 0; t < 3; t += 1 / 60) {
    const ev = stepFlight(st, spec, p, m, { ...baseInp, pitch: 0.6, thrustN: T, gearPos: 0 },
      { rho: atm.rho, wind: { x: 0, y: 0, z: 0 }, groundHeight: () => 0 }, 1 / 60);
    maxG = Math.max(maxG, ev.gForce);
  }
  assert.ok(maxG > 2.5, `maxG no teto=${maxG.toFixed(1)}`);
});

test("custom caça com teto herdado baixo ganha teto coerente com o desempenho", () => {
  const spec = specFromCustom("custom-f15-teto-baixo", {
    name: "F-15", short: "F-15", length: 19.4, span: 13, dryMass: 14300, fuelKg: 6100,
    thrust: 130000, abThrust: 210000, maxSpeed: 740, ceilingFt: 50000, afterburner: true,
  });
  assert.ok(spec.ceilingFt >= 60000, `teto efetivo=${spec.ceilingFt}`);
  // avião lento sem pós-combustão mantém o teto dele
  const lento = specFromCustom("custom-lento", {
    name: "Lento", short: "Lento", thrust: 3000, abThrust: 3000, maxSpeed: 80, ceilingFt: 12000,
  });
  assert.equal(lento.ceilingFt, 12000);
});

test("sem estol parado no solo/táxi lento (vento de través/trás não é estol)", async () => {
  const { stallWarning } = await import("../flightModel");
  const base = { aStall: 0.42, stallSpeed: 62 };
  // parado: alfa lixo perto de π, escoamento frontal ~0/negativo
  assert.equal(stallWarning({ ...base, alpha: 3.0, forwardAirspeed: 0, contact: true }), false);
  assert.equal(stallWarning({ ...base, alpha: 3.0, forwardAirspeed: -6, contact: false }), false);
  assert.equal(stallWarning({ ...base, alpha: 1.2, forwardAirspeed: 5, contact: false }), false, "táxi lento");
  assert.equal(stallWarning({ ...base, alpha: 0.6, forwardAirspeed: 50, contact: true }), false, "corrida no solo");
  // em voo de verdade, alfa acima do crítico: estol
  assert.equal(stallWarning({ ...base, alpha: 0.6, forwardAirspeed: 50, contact: false }), true);
  assert.equal(stallWarning({ ...base, alpha: 0.2, forwardAirspeed: 50, contact: false }), false);
  // integração: parado no solo com vento forte de través/trás não estola
  const spec = byId("f16");
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  for (const wind of [{ x: 14, y: 0, z: 0 }, { x: 0, y: 0, z: -14 }, { x: -10, y: 3, z: -10 }]) {
    const st = groundState("f16", 0);
    let ev: FlightEvents | null = null;
    for (let t = 0; t < 1; t += 1 / 60) {
      ev = stepFlight(st, spec, p, m, { ...baseInp, brake: true }, { ...env, wind }, 1 / 60);
      assert.equal(ev.stalled, false, `vento ${JSON.stringify(wind)} parado não pode estolar`);
    }
    assert.equal(ev!.contact, true);
  }
  // táxi lento (8 m/s) também não
  const st = groundState("f16", 8);
  const { ev } = run("f16", st, 0.5, () => ({ thrustN: 20000 }));
  assert.equal(ev.stalled, false);
});

test("mãos fora não trepa nem estola: FBW busca alfa de 1G e turbina acelera", () => {
  const st = airState(180, 0.04, 1000);
  const { ev } = run("f16", st, 10, () => ({ thrustN: byId("f16").abThrust, gearPos: 0 }), computeMassKg(byId("f16"), 0.6, byId("f16").loadout).totalKg);
  assert.ok(ev.alpha < 0.09, `alfa mãos-fora=${(ev.alpha * 57.3).toFixed(1)}° (antes assentava ~6,4° com 2,7× o peso)`);
  assert.ok(Math.hypot(st.vel.x, st.vel.y, st.vel.z) > 215, `AB acelera: V=${Math.hypot(st.vel.x, st.vel.y, st.vel.z).toFixed(0)}`);
  assert.equal(ev.stalled, false);
});

test("embicar sai do estol rápido (sem estol embicado)", () => {
  const st: FlightState = { pos: { x: 0, y: 1000, z: 0 }, vel: { x: 0, y: -10, z: -45 }, quat: quatPitch(0.5), omega: { x: 0, y: 0, z: 0 }, trim: -0.085 };
  const spec = byId("f16");
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 0.6, spec.loadout).totalKg;
  let ev: FlightEvents | null = null;
  let stalledAfter1s = false;
  for (let t = 0; t < 3; t += 1 / 60) {
    ev = stepFlight(st, spec, p, m, { ...baseInp, thrustN: spec.abThrust, gearPos: 0, pitch: t < 1.5 ? -1 : 0 }, env, 1 / 60);
    if (t > 1 && ev.stalled) stalledAfter1s = true;
  }
  assert.equal(stalledAfter1s, false, "embicou: estol tem que sair em <1 s");
  assert.ok(Math.hypot(st.vel.x, st.vel.y, st.vel.z) > 65, "velocidade volta");
});

import { fuelFlowKgPerSec } from "../aircraft";
test("consumo: arcade rápido, realista com autonomia de verdade", () => {
  const f16 = byId("f16");
  const cruise = { thrustN: 15000, afterburner: false, throttle: 0.6, rpmFrac: 1 };
  const realH = f16.fuelKg / fuelFlowKgPerSec(f16, { ...cruise, arcade: false }) / 3600;
  assert.ok(realH > 2 && realH < 3.5, `cruzeiro realista ${realH.toFixed(2)} h`);
  const arcMin = f16.fuelKg / fuelFlowKgPerSec(f16, { ...cruise, arcade: true }) / 60;
  assert.ok(arcMin > 12 && arcMin < 22, `cruzeiro arcade ${arcMin.toFixed(1)} min`);
  const abMin = f16.fuelKg / fuelFlowKgPerSec(f16, { thrustN: f16.abThrust, afterburner: true, throttle: 1, rpmFrac: 1, arcade: false }) / 60;
  assert.ok(abMin > 4 && abMin < 10, `PC realista ${abMin.toFixed(1)} min`);
  assert.equal(fuelFlowKgPerSec(f16, { ...cruise, rpmFrac: 0, arcade: false }), 0);
});

// ------------------------------------------------ lote 28/12: estol à toa / trim / plano inclinado
const f15Custom = () => specFromCustom("custom-f15-lote", {
  name: "F-15", short: "F-15", length: 19.4, span: 13, mass: 20000, dryMass: 14300,
  fuelKg: 6100, wingArea: 56.5, thrust: 130000, abThrust: 210000, stallSpeed: 58,
  pitchRate: 1.1, rollRate: 3, yawRate: 0.6, gearHeight: 2.1, afterburner: true, gLimit: 9,
});

test("mãos fora em cruzeiro (F-15 custom): não trepa, não sangra, não estola", () => {
  const spec = f15Custom();
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const st = airState(150, 0.03, 1500);
  let ev: FlightEvents | null = null, maxAlpha = 0, stallT = 0;
  for (let t = 0; t < 12; t += 1 / 60) {
    ev = stepFlight(st, spec, p, m, { ...baseInp, thrustN: spec.thrust, gearPos: 0 }, env, 1 / 60);
    maxAlpha = Math.max(maxAlpha, ev.alpha); if (ev.stalled) stallT += 1 / 60;
  }
  assert.equal(stallT, 0);
  assert.ok(maxAlpha < 0.12, `alfa máx mãos-fora=${(maxAlpha * 57.3).toFixed(1)}°`);
  assert.ok(ev!.airspeed > 165, `militar acelera nivelado: V=${ev!.airspeed.toFixed(0)}`);
  assert.ok(Math.abs(st.vel.y) < 8, `sem trepada mãos-fora: vy=${st.vel.y.toFixed(1)}`);
  assert.ok(Math.abs(pitchOf(st)) < 0.2, `pitch=${(pitchOf(st) * 57.3).toFixed(1)}°`);
});

test("decolagem com PC e mãos fora após rotação: não cabra até estolar", () => {
  // antes: pitch 20°→50° mãos fora, V 84→65 (trim de alfa de 1G)
  const spec = f15Custom();
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const st: FlightState = {
    pos: { x: 0, y: spec.gearHeight, z: 0 }, vel: { x: 0, y: 0, z: 0 },
    quat: { x: 0, y: 0, z: 0, w: 1 }, omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
  };
  let maxPitchAfterRelease = 0, ev: FlightEvents | null = null;
  for (let t = 0; t < 26; t += 1 / 60) {
    ev = stepFlight(st, spec, p, m, {
      ...baseInp, thrustN: spec.abThrust, flaps: 0.5,
      gearPos: t > 14 ? 0 : 1, pitch: t > 9 && t < 10.2 ? 0.7 : 0,
    }, env, 1 / 60);
    if (t > 11) maxPitchAfterRelease = Math.max(maxPitchAfterRelease, pitchOf(st));
  }
  assert.ok(maxPitchAfterRelease < 0.45, `pitch máx mãos-fora=${(maxPitchAfterRelease * 57.3).toFixed(0)}° (antes 50°)`);
  assert.ok(ev!.airspeed > 150, `velocidade constrói: V=${ev!.airspeed.toFixed(0)} (antes sangrava p/ 65)`);
  assert.equal(ev!.stalled, false);
});

test("mush embicado: nivelar (mãos fora) baixa o alfa e ganha velocidade; embicar sai mais rápido", () => {
  const spec = f15Custom();
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const mush = (): FlightState => ({
    pos: { x: 0, y: 1000, z: 0 }, vel: { x: 0, y: -18, z: -62 },
    quat: quatPitch(0), omega: { x: 0, y: 0, z: 0 }, trim: -0.25, // compensador saturado cabrado (estado antigo)
  });
  // nivelando: proteção de alfa/energia do FBW recupera sozinha
  const st = mush();
  let ev: FlightEvents | null = null, alphaAfter2s = 0;
  for (let t = 0; t < 6; t += 1 / 60) {
    ev = stepFlight(st, spec, p, m, { ...baseInp, thrustN: spec.thrust, gearPos: 0 }, env, 1 / 60);
    if (Math.abs(t - 2) < 1 / 60) alphaAfter2s = ev.alpha;
  }
  assert.ok(alphaAfter2s < 0.17, `alfa após 2 s nivelando=${(alphaAfter2s * 57.3).toFixed(1)}° (antes ~13-16°)`);
  assert.ok(ev!.airspeed > 92, `velocidade volta: V=${ev!.airspeed.toFixed(0)}`);
  assert.equal(ev!.stalled, false);
  assert.ok(st.trim > -0.16, `compensador desarma do saturado: trim=${st.trim.toFixed(2)}`);
  // embicando (pitch −0,6 por 1 s): alfa cai abaixo de 6° rápido
  const st2 = mush();
  let alphaAfter1s = 0;
  for (let t = 0; t < 3; t += 1 / 60) {
    ev = stepFlight(st2, spec, p, m, { ...baseInp, thrustN: spec.thrust, gearPos: 0, pitch: t < 1 ? -0.6 : 0 }, env, 1 / 60);
    if (Math.abs(t - 1) < 1 / 60) alphaAfter1s = ev.alpha;
  }
  assert.ok(alphaAfter1s < 0.11, `alfa após embicar 1 s=${(alphaAfter1s * 57.3).toFixed(1)}°`);
  assert.ok(ev!.airspeed > 85, `V após embicar=${ev!.airspeed.toFixed(0)}`);
});

test("aproximação mãos fora não colapsa p/ o mush profundo", () => {
  // antes: F-15 flaps 1, 25% potência: V 75→36, alfa 21°, vy −34
  const spec = f15Custom();
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const st = airState(75, 0.08, 1000);
  let ev: FlightEvents | null = null, maxAlpha = 0;
  for (let t = 0; t < 15; t += 1 / 60) {
    ev = stepFlight(st, spec, p, m, { ...baseInp, thrustN: 32000, flaps: 1, gearPos: 1 }, env, 1 / 60);
    maxAlpha = Math.max(maxAlpha, ev.alpha);
  }
  assert.ok(maxAlpha < 0.24, `alfa máx aproximação=${(maxAlpha * 57.3).toFixed(1)}° (antes 21°)`);
  assert.ok(ev!.airspeed > 42, `V final=${ev!.airspeed.toFixed(0)} (antes 36)`);
  assert.equal(ev!.stalled, false);
});

test("trim do piloto (Insert/Home): trajetória compensada p/ cima/baixo, neutro nivela", () => {
  const spec = f15Custom();
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const vyFor = (trimPilot: number) => {
    const st = airState(150, 0.03, 1500);
    for (let t = 0; t < 10; t += 1 / 60) {
      stepFlight(st, spec, p, m, { ...baseInp, thrustN: 45000, gearPos: 0, trimPilot }, env, 1 / 60);
    }
    return st.vel.y;
  };
  const vyUp = vyFor(0.5), vyLevel = vyFor(0), vyDown = vyFor(-0.5);
  assert.ok(Math.abs(vyLevel) < 3, `trim neutro nivela: vy=${vyLevel.toFixed(1)}`);
  assert.ok(vyUp > vyLevel + 6, `trim cabrar sobe: vy=${vyUp.toFixed(1)}`);
  assert.ok(vyDown < vyLevel - 6, `trim picar desce: vy=${vyDown.toFixed(1)}`);
});

test("plano inclinado: sem freio desce a rampa, com freio segura, plano não muda", () => {
  const spec = byId("f16");
  const p = deriveParams(spec);
  const m = computeMassKg(spec, 1, spec.loadout).totalKg;
  const onSlope = (deg: number, brake: boolean, side = false, secs = 8) => {
    const tan = Math.tan((deg * Math.PI) / 180);
    // longitudinal: morro sobe p/ −z (nariz morro acima), descer = +z
    const slopeEnv: FlightEnv = {
      ...env, groundHeight: side ? (x) => tan * x : (_x, z) => -tan * z,
    };
    const st: FlightState = {
      pos: { x: 0, y: spec.gearHeight, z: 0 }, vel: { x: 0, y: 0, z: 0 },
      quat: { x: 0, y: 0, z: 0, w: 1 }, omega: { x: 0, y: 0, z: 0 }, trim: -0.085,
    };
    for (let t = 0; t < secs; t += 1 / 60) {
      stepFlight(st, spec, p, m, { ...baseInp, brake, offroad: false }, slopeEnv, 1 / 60);
    }
    return st;
  };
  // plano: nada se move (com ou sem freio)
  assert.ok(Math.hypot(onSlope(0, false).pos.z, onSlope(0, true).pos.z) < 0.05, "plano parado");
  // sem freio em rampa de 10°: acelera morro abaixo (g·sinθ − rolamento)
  const free = onSlope(10, false, false, 6);
  assert.ok(free.pos.z > 4 && free.vel.z > 1.2,
    `sem freio desce: dz=${free.pos.z.toFixed(1)} m vz=${free.vel.z.toFixed(1)} m/s`);
  // com freio de estacionamento segura até rampa forte (20°)
  const held = onSlope(20, true);
  assert.ok(Math.abs(held.pos.z) < 1.8 && Math.abs(held.vel.z) < 0.2,
    `freio segura 20°: dz=${held.pos.z.toFixed(2)} vz=${held.vel.z.toFixed(2)}`);
  // encosta de lado com freio: não escorrega lateralmente
  const side = onSlope(15, true, true);
  assert.ok(Math.abs(side.pos.x) < 1.8 && Math.abs(side.vel.x) < 0.2,
    `lateral segura: dx=${side.pos.x.toFixed(2)} vx=${side.vel.x.toFixed(2)}`);
});

test("slopeSlideAccel (destroço/peça): atrito estático segura encosta suave, íngreme desliza", async () => {
  const { slopeSlideAccel, terrainGradient } = await import("../flightModel");
  const flat = slopeSlideAccel(0, 0, 0, 0, 0.45);
  assert.equal(flat.sliding, false);
  // 10° (tan 0,18 < μ 0,45): parado fica
  assert.equal(slopeSlideAccel(0, -Math.tan(0.1745), 0, 0, 0.45).sliding, false);
  // 30° (tan 0,58 > μ): desliza morro abaixo (+z quando o terreno sobe p/ −z)
  const steep = slopeSlideAccel(0, -Math.tan(0.5236), 0, 0, 0.45);
  assert.equal(steep.sliding, true);
  assert.ok(steep.az > 3, `aceleração morro abaixo=${steep.az.toFixed(1)} m/s²`);
  // já deslizando: atrito cinético reduz a aceleração líquida
  const moving = slopeSlideAccel(0, -Math.tan(0.5236), 0, 5, 0.45);
  assert.ok(moving.az > 0 && moving.az < steep.az, `líquida c/ atrito=${moving.az.toFixed(2)}`);
  // gradiente de plano inclinado conhecido
  const g = terrainGradient((x, z) => 0.3 * x - 0.2 * z, 10, 20);
  assert.ok(Math.abs(g.gx - 0.3) < 1e-9 && Math.abs(g.gz + 0.2) < 1e-9);
});
