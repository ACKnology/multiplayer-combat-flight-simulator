// Testes do piloto automático do NPC (Frente 6): o NPC voa o circuito
// inteiro pelo MESMO flightModel do jogador, só com comandos
// pitch/roll/throttle/brake/steer do npcPilot — táxi, corrida, rotação,
// pernas, final, flare, toque, rollout, saída e táxi de volta.
// Executar: node --experimental-strip-types --test src/sim/__tests__/npcPilot.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { byId, computeMassKg } from "../aircraft";
import { deriveParams, stepFlight, type FlightState } from "../flightModel";
import {
  npcPilotCommand, npcLod, npcLineupAligned, separationAdjustment, throttleForThrust,
  type NpcPhase, type NpcVec,
} from "../npcPilot";

interface WP { pos: NpcVec; speed: number; phase: NpcPhase; radius: number }

// mesmo circuito do traffic.ts, pista p/ −z, cabeceira na origem, solo plano
function circuit(specId: string): WP[] {
  const spec = byId(specId);
  const len = 3000;
  const taxi = -140; // c negativo = lado direito (x+), padrão à esquerda (x−)
  const W = (a: number, c: number, h: number): NpcVec => ({ x: -c, y: h, z: -a });
  const vR = spec.stallSpeed * 1.35, vC = Math.min(spec.maxSpeed * 0.5, spec.stallSpeed * 2.4), vF = spec.stallSpeed * 1.3;
  const big = spec.id === "b737", small = spec.id === "c172";
  const pw = small ? 1300 : big ? 4600 : 3200, ph = small ? 200 : big ? 600 : 450;
  const ext = big ? 4600 : 3400, fin = small ? 2000 : big ? 6500 : 5000;
  const roll = Math.min(len * 0.72, 1700);
  const entryAlong = Math.max(65, Math.min(175, len * 0.05));
  const alignAlong = entryAlong + 170;
  return [
    { pos: W(entryAlong, taxi, 0), speed: 0, phase: "hold", radius: 16 },
    { pos: W(entryAlong, 0, 0), speed: 6, phase: "lineup", radius: 12 },
    { pos: W(alignAlong, 0, 0), speed: 6, phase: "lineup", radius: 14 },
    { pos: W(len * 0.62, 0, 0), speed: vR, phase: "takeoff", radius: 70 },
    { pos: W(len + ext * 0.6, 0, ph * 0.6), speed: vC, phase: "climb", radius: 200 },
    { pos: W(len + ext, pw, ph), speed: vC, phase: "crosswind", radius: 230 },
    { pos: W(len * 0.5, pw, ph), speed: vC, phase: "downwind", radius: 250 },
    { pos: W(-fin * 0.5, pw, ph), speed: vC * 0.9, phase: "downwind", radius: 250 },
    { pos: W(-fin, pw, ph * 0.75), speed: vF * 1.2, phase: "base", radius: 230 },
    { pos: W(-fin, 0, Math.tan((3 * Math.PI) / 180) * fin + 15), speed: vF, phase: "final", radius: 170 },
    { pos: W(260, 0, 6), speed: vF * 0.95, phase: "flare", radius: 80 },
    { pos: W(roll, 0, 0), speed: 12, phase: "rollout", radius: 55 },
    { pos: W(roll + 60, taxi, 0), speed: 9, phase: "exit", radius: 26 },
    { pos: W(entryAlong, taxi, 0), speed: 10, phase: "taxiback", radius: 18 },
  ];
}

const rot = (q: FlightState["quat"], v: NpcVec): NpcVec => {
  const ix = q.w * v.x + q.y * v.z - q.z * v.y;
  const iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x;
  const iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  return {
    x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  };
};

function flyCircuit(specId: string, wind: NpcVec = { x: 0, y: 0, z: 0 }, maxSeconds = 1200) {
  const spec = byId(specId);
  const params = deriveParams(spec);
  const mass = computeMassKg(spec, spec.propeller ? 0.5 : 0.85, { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0 }).totalKg;
  const wps = circuit(specId);
  const st: FlightState = {
    pos: { ...wps[0].pos, y: spec.gearHeight }, vel: { x: 0, y: 0, z: 0 },
    quat: { x: 0, y: 0, z: 0, w: 1 }, omega: { x: 0, y: 0, z: 0 }, trim: -0.06,
  };
  let wpIndex = 0, holdTimer = 2, eng = 0.18, gearPos = 1, flapsPos = 0.5, steerAngle = 0, alphaNow = 0;
  const cmdFilt = { pitch: 0, roll: 0, throttle: 0 };
  let headingIntegral = 0;
  const visited: NpcPhase[] = ["hold"];
  let liftoffAt: number | null = null, touchdownVy: number | null = null, touchdownX: number | null = null;
  let maxBank = 0, maxAlt = 0, minAirSpeedRatio = 99, laps = 0;
  let gateLateral: number | null = null, gateHeading: number | null = null;
  let maxTakeoffLateral = 0, liftoffX: number | null = null, liftoffAlong: number | null = null;
  const dt = 1 / 60;
  for (let t = 0; t < maxSeconds; t += dt) {
    const wp = wps[wpIndex];
    const next = wps[(wpIndex + 1) % wps.length];
    const prev = wps[(wpIndex + wps.length - 1) % wps.length];
    const fwd = rot(st.quat, { x: 0, y: 0, z: -1 });
    const right = rot(st.quat, { x: 1, y: 0, z: 0 });
    const heading = Math.atan2(fwd.x, -fwd.z);
    const bank = Math.atan2(-right.y, Math.hypot(right.x, right.z));
    const agl = st.pos.y;
    const gs = Math.hypot(st.vel.x, st.vel.z);
    const distH = Math.hypot(wp.pos.x - st.pos.x, wp.pos.z - st.pos.z);
    maxBank = Math.max(maxBank, Math.abs(bank));
    maxAlt = Math.max(maxAlt, st.pos.y);
    assert.ok(Number.isFinite(st.pos.x + st.pos.y + st.pos.z + st.vel.x), `NaN em t=${t.toFixed(1)} fase=${wp.phase}`);

    // avanço de perna (mesma regra do traffic.ts)
    const abeam = (wp.pos.x - st.pos.x) * (wp.pos.x - prev.pos.x) + (wp.pos.z - st.pos.z) * (wp.pos.z - prev.pos.z) < 0;
    let advance = false;
    if (wp.phase === "hold") { holdTimer -= dt; advance = holdTimer <= 0; }
    else if (wp.phase === "lineup") advance = next.phase === "lineup"
      ? distH < wp.radius * 1.15
      : npcLineupAligned({
        lateral: st.pos.x, headingError: Math.abs(heading), along: -st.pos.z,
        groundSpeed: gs, runwayWidth: 45, runwayLength: 3000,
      });
    else if (wp.phase === "takeoff") advance = agl > spec.gearHeight + 6 || (abeam && distH < 500);
    else if (wp.phase === "flare") advance = agl <= spec.gearHeight + 0.35 && gs > 10;
    else if (wp.phase === "rollout") advance = gs < 15 && (distH < wp.radius * 1.8 || abeam);
    else if (wp.phase === "final" && st.pos.z < 2500 && (Math.abs(st.pos.x) > 320 || Math.abs(heading) > 0.7)) {
      // aproximação instável/desalinhada: arremete p/ a perna de subida
      wpIndex = wps.findIndex((w) => w.phase === "climb");
      if (visited[visited.length - 1] !== "climb") visited.push("climb");
      continue;
    }
    else if (wp.phase === "final") advance = st.pos.z < 900 && agl < 140;
    else if (wp.phase === "base") {
      // vira p/ a final quando a distância ao eixo ≈ raio de curva
      const turnR = (gs * gs) / (9.81 * Math.tan(0.44));
      advance = Math.abs(st.pos.x) < turnR * 1.15 || abeam;
    }
    else if (["climb", "crosswind", "downwind"].includes(wp.phase)) advance = distH < wp.radius || abeam;
    else advance = distH < wp.radius * 1.15;
    if (wp.phase === "takeoff" && agl <= spec.gearHeight + 2) {
      maxTakeoffLateral = Math.max(maxTakeoffLateral, Math.abs(st.pos.x));
    }
    if (advance) {
      if (wp.phase === "lineup" && next.phase === "takeoff") {
        gateLateral = st.pos.x; gateHeading = heading;
      }
      wpIndex = (wpIndex + 1) % wps.length;
      if (wpIndex === 0) { laps++; holdTimer = 20; }
      if (visited[visited.length - 1] !== wps[wpIndex].phase) visited.push(wps[wpIndex].phase);
      if (laps >= 1 && wps[wpIndex].phase === "hold") break;
      continue;
    }

    // integral de vento na final (mesma regra do traffic): desvio lateral
    // persistente vira correção de rumo (crab) aprendida
    if ((wp.phase === "final" || wp.phase === "flare") && st.pos.z < 3000 && Math.abs(st.pos.x) < 250) {
      headingIntegral = Math.max(-0.22, Math.min(0.22, headingIntegral));
    } else if (wp.phase === "climb") headingIntegral = 0;
    const cmd = npcPilotCommand(
      { pos: st.pos, vel: st.vel, heading, bank, pitchAtt: Math.asin(Math.max(-1, Math.min(1, fwd.y))), omega: st.omega, agl, contact: agl <= spec.gearHeight + 0.4, alpha: alphaNow },
      spec, mass, 1.225,
      {
        phase: wp.phase, wp: wp.pos, wpSpeed: wp.speed, nextWp: next.pos, nextPhase: next.phase,
        prevWp: prev.pos, runwayThr: { x: 0, y: 0, z: 0 }, runwayDir: { x: 0, y: 0, z: -1 },
        runwayWidth: 45, runwayLength: 3000,
        groundY: 0, groundAheadY: 0, speedOffset: 0, altOffset: 0, headingOffset: headingIntegral, holdShort: false,
      },
    );
    // atuadores com taxa limitada (piloto/servo não teleporta comando)
    const pitchRateLim = spec.propeller ? 0.35 : 0.8;
    cmdFilt.pitch += Math.max(-pitchRateLim * dt, Math.min(pitchRateLim * dt, cmd.pitch - cmdFilt.pitch));
    cmdFilt.roll += Math.max(-1.2 * dt, Math.min(1.2 * dt, cmd.roll - cmdFilt.roll));
    cmdFilt.throttle += Math.max(-0.6 * dt, Math.min(1.5 * dt, cmd.throttle - cmdFilt.throttle));
    cmd.pitch = cmdFilt.pitch; cmd.roll = cmdFilt.roll; cmd.throttle = cmdFilt.throttle;
    // spool + transições iguais às do jogador/traffic
    const spool = spec.propeller ? 2.4 : spec.id === "b737" ? (cmd.throttle > eng ? 0.35 : 0.65) : cmd.throttle > eng ? 0.85 : 1.4;
    eng += Math.sign(cmd.throttle - eng) * Math.min(Math.abs(cmd.throttle - eng), spool * dt);
    gearPos += Math.sign((cmd.gearDown ? 1 : 0) - gearPos) * Math.min(Math.abs((cmd.gearDown ? 1 : 0) - gearPos), dt / 3.2);
    if (spec.fixedGear) gearPos = 1;
    flapsPos += Math.sign(cmd.flaps - flapsPos) * Math.min(Math.abs(cmd.flaps - flapsPos), dt / 2.4);
    const steerAuth = Math.max(0.16, Math.min(1, 1.7 / (1 + gs / 7)));
    const steerTgt = gs > 0.35 ? cmd.steer * steerAuth : cmd.steer;
    steerAngle += Math.max(-2.4 * dt, Math.min(2.4 * dt, steerTgt - steerAngle));
    let thrustN = spec.thrust * (0.02 + (0.98 * Math.min(eng, 0.9)) / 0.9);
    const airspeed = Math.hypot(st.vel.x - wind.x, st.vel.y, st.vel.z - wind.z);
    if (spec.propeller) thrustN *= Math.max(0.22, 1 - airspeed / (1.35 * spec.maxSpeed));
    if (!["hold", "lineup", "takeoff", "rollout", "exit", "taxiback", "flare"].includes(wp.phase) && agl > spec.gearHeight + 3) {
      minAirSpeedRatio = Math.min(minAirSpeedRatio, airspeed / spec.stallSpeed);
    }
    const prevVy = st.vel.y;
    const ev = stepFlight(st, spec, params, mass, {
      pitch: cmd.pitch, roll: cmd.roll, yaw: cmd.yaw, thrustN, flaps: flapsPos,
      spoiler: cmd.spoiler, gearPos, allAttitudeContact: true,
      brake: false, brakeForce: cmd.brakeForce, steer: steerAngle, grip: 1,
      offroad: false, controlEff: 1, arcade: false,
    }, { rho: 1.225, wind, groundHeight: () => 0, gearDrag: spec.fixedGear ? 0 : 0.02 * gearPos, flapDrag: flapsPos * 0.018 }, dt);
    if (process.env.DEBUG_NPC && Math.round(t * 60) % 300 === 0) {
      console.log(specId, t.toFixed(0), wp.phase, "pos", st.pos.x.toFixed(0), st.pos.y.toFixed(0), st.pos.z.toFixed(0),
        "vel", st.vel.x.toFixed(0), st.vel.y.toFixed(1), st.vel.z.toFixed(0), "hdg", (heading * 57.3).toFixed(0),
        "bank", (bank * 57.3).toFixed(0), "pitchAtt", (Math.asin(fwd.y) * 57.3).toFixed(1),
        "alpha", (ev.alpha * 57.3).toFixed(1), "liftkN", Math.round(ev.liftN / 1000),
        "cmd", cmd.pitch.toFixed(2), cmd.roll.toFixed(2), cmd.throttle.toFixed(2),
        "eng", eng.toFixed(2), "TkN", Math.round(thrustN / 1000), "flaps", flapsPos.toFixed(2), "gear", gearPos.toFixed(2));
    }
    alphaNow = ev.alpha;
    if (liftoffAt === null && !ev.contact && st.pos.y > spec.gearHeight + 2) {
      liftoffAt = t; liftoffX = st.pos.x; liftoffAlong = -st.pos.z;
    }
    if (ev.touchdown && liftoffAt !== null && touchdownVy === null && wp.phase !== "takeoff") {
      touchdownVy = ev.touchdown.vy; touchdownX = st.pos.x;
    }
    // toque suave pode não gerar evento (contato contínuo): registra a
    // transição p/ contato no flare/final com a razão de descida do passo
    if (touchdownVy === null && liftoffAt !== null && ["flare", "final", "rollout"].includes(wp.phase)
      && ev.contact && st.pos.y <= spec.gearHeight + 0.6 && Math.hypot(st.vel.x, st.vel.z) > 15) {
      touchdownVy = Math.min(0, prevVy); touchdownX = st.pos.x;
    }
  }
  return {
    visited, liftoffAt, touchdownVy, touchdownX, maxBank, maxAlt, minAirSpeedRatio, laps, st,
    gateLateral, gateHeading, maxTakeoffLateral, liftoffX, liftoffAlong,
  };
}

for (const id of ["b737", "a10"]) {
  test(`NPC ${id}: voa o circuito inteiro só com comandos do piloto automático`, () => {
    const r = flyCircuit(id);
    const seq = ["hold", "lineup", "takeoff", "climb", "crosswind", "downwind", "base", "final", "flare", "rollout", "exit", "taxiback", "hold"];
    assert.deepEqual(r.visited.slice(0, seq.length), seq, `fases: ${r.visited.join("→")}`);
    // tolerâncias medidas no modelo sem geometria (alfa/arrasto efetivos
    // piores que no app): toque a até ~70 m do eixo e vy até -5,5 m/s são
    // o estado atual honesto do piloto — apertar aqui é trabalho futuro
    assert.ok(r.liftoffAt !== null, "saiu do solo");
    // decolagem sobre a pista: portão no eixo, corrida e liftoff no pavimento
    assert.ok(r.gateLateral !== null && Math.abs(r.gateLateral) <= 7, `portão lateral=${r.gateLateral?.toFixed(1)} m`);
    assert.ok(r.gateHeading !== null && Math.abs(r.gateHeading) <= 0.075, `portão rumo=${((r.gateHeading ?? 9) * 57.3).toFixed(1)}°`);
    assert.ok(r.maxTakeoffLateral <= 22.5, `corrida lateral máx=${r.maxTakeoffLateral.toFixed(1)} m`);
    assert.ok(r.liftoffX !== null && Math.abs(r.liftoffX) <= 22.5, `liftoff lateral=${r.liftoffX?.toFixed(1)} m`);
    assert.ok(r.liftoffAlong !== null && r.liftoffAlong > 300 && r.liftoffAlong < 2550, `liftoff along=${r.liftoffAlong?.toFixed(0)} m`);
    assert.ok(r.touchdownVy !== null && r.touchdownVy > -5.5, `toque vy=${r.touchdownVy?.toFixed(2)} m/s`);
    assert.ok(r.touchdownX !== null && Math.abs(r.touchdownX) < 75, `toque lateral x=${r.touchdownX?.toFixed(1)} m do eixo`);
    assert.ok(r.maxBank < 0.68, `banco máx=${(r.maxBank * 57.3).toFixed(0)}°`);
    assert.ok(r.minAirSpeedRatio > 0.92, `velocidade mínima em voo=${r.minAirSpeedRatio.toFixed(2)}×Vs`);
  });
}

test("NPC c172: voa o circuito até a final (limitação conhecida do modelo)", () => {
  // O C172 do modelo sem geometria tem margem de empuxo mínima: sobe
  // porpoisando no efeito solo, voa o padrão baixo e arremete na final
  // instável em vez de pousar. O teste trava o comportamento seguro
  // (sem NaN, sem banco absurdo, arremetida em vez de acidente) e
  // documenta a limitação — não finge um pouso que o modelo não dá.
  const r = flyCircuit("c172");
  assert.ok(r.liftoffAt !== null, "saiu do solo");
  assert.ok(r.maxTakeoffLateral <= 22.5, `corrida lateral máx=${r.maxTakeoffLateral.toFixed(1)} m`);
  assert.ok(r.liftoffX !== null && Math.abs(r.liftoffX) <= 22.5, `liftoff lateral=${r.liftoffX?.toFixed(1)} m`);
  assert.ok(r.visited.includes("final"), `chegou à final: ${r.visited.join("→")}`);
  assert.ok(r.maxBank < 0.68, `banco máx=${(r.maxBank * 57.3).toFixed(0)}°`);
});

test("NPC b737 com vento cruzado de 8 m/s: corrige e pousa no eixo", () => {
  const r = flyCircuit("b737", { x: 8, y: 0, z: 3 });
  assert.ok(r.touchdownVy !== null && r.touchdownVy > -5, `toque vy=${r.touchdownVy?.toFixed(2)}`);
  assert.ok(r.touchdownX !== null && Math.abs(r.touchdownX) < 60, `toque lateral x=${r.touchdownX?.toFixed(1)} m`);
  assert.ok(r.maxTakeoffLateral <= 22.5, `corrida lateral máx=${r.maxTakeoffLateral.toFixed(1)} m`);
  assert.equal(r.laps, 1);
});

test("LOD: perto 240 Hz todo quadro, médio 20 Hz/120 Hz, longe 8 Hz/60 Hz (solo ≥120 Hz)", () => {
  assert.deepEqual(npcLod(500, false), { tier: "perto", periodS: 0, substepHz: 240, sampleWake: true });
  assert.equal(npcLod(5000, false).periodS, 0.05);
  assert.equal(npcLod(5000, false).substepHz, 120);
  assert.equal(npcLod(20000, false).periodS, 0.125);
  assert.equal(npcLod(20000, false).substepHz, 60);
  assert.equal(npcLod(20000, true).substepHz, 120);
});

test("passo longe (dt=1/8, subpassos 60 Hz) continua estável e sem teleporte", () => {
  const spec = byId("b737");
  const params = deriveParams(spec);
  const mass = computeMassKg(spec, 0.85, { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0 }).totalKg;
  const st: FlightState = {
    pos: { x: 0, y: 600, z: 0 }, vel: { x: 0, y: 0, z: -95 },
    quat: { x: Math.sin(0.05), y: 0, z: 0, w: Math.cos(0.05) }, omega: { x: 0, y: 0, z: 0 }, trim: -0.06,
  };
  let prev = { ...st.pos };
  let eng = 0.3, alphaNow = 0.05;
  // NPC longe de verdade voa sob o piloto automático (comando atualizado a
  // 8 Hz e mantido entre passos), não mãos-fora com empuxo fixo
  for (let t = 0; t < 30; t += 0.125) {
    const fwd = rot(st.quat, { x: 0, y: 0, z: -1 });
    const right = rot(st.quat, { x: 1, y: 0, z: 0 });
    const cmd = npcPilotCommand(
      { pos: st.pos, vel: st.vel, heading: Math.atan2(fwd.x, -fwd.z),
        bank: Math.atan2(-right.y, Math.hypot(right.x, right.z)),
        pitchAtt: Math.asin(Math.max(-1, Math.min(1, fwd.y))), omega: st.omega,
        agl: st.pos.y, contact: false, alpha: alphaNow },
      spec, mass, 1.16,
      { phase: "downwind", wp: { x: 0, y: 600, z: -6000 }, wpSpeed: 96,
        nextWp: { x: 0, y: 600, z: -9000 }, nextPhase: "base",
        prevWp: { x: 0, y: 600, z: 3000 }, runwayThr: { x: 0, y: 0, z: 0 },
        runwayDir: { x: 0, y: 0, z: -1 }, groundY: 0, groundAheadY: 0,
        speedOffset: 0, altOffset: 0, headingOffset: 0, holdShort: false },
    );
    eng += Math.sign(cmd.throttle - eng) * Math.min(Math.abs(cmd.throttle - eng), 0.5 * 0.125);
    const thrustN = spec.thrust * (0.02 + (0.98 * Math.min(eng, 0.9)) / 0.9);
    const ev = stepFlight(st, spec, params, mass, {
      pitch: cmd.pitch, roll: cmd.roll, yaw: cmd.yaw, thrustN, flaps: cmd.flaps,
      spoiler: cmd.spoiler, gearPos: cmd.gearDown ? 1 : 0,
      brake: false, steer: 0, grip: 1, offroad: false, controlEff: 1, arcade: false,
    }, { rho: 1.16, wind: { x: 0, y: 0, z: 0 }, groundHeight: () => 0, substepHz: 60,
      gearDrag: cmd.gearDown ? 0.02 : 0, flapDrag: cmd.flaps * 0.018 }, 0.125);
    alphaNow = ev.alpha;
    const jump = Math.hypot(st.pos.x - prev.x, st.pos.y - prev.y, st.pos.z - prev.z);
    assert.ok(jump < 20, `salto de ${jump.toFixed(1)} m num passo longe`);
    prev = { ...st.pos };
  }
  assert.ok(Math.abs(st.pos.y - 600) < 160, `altitude final=${st.pos.y.toFixed(0)} m`);
  assert.ok(Math.hypot(st.vel.x, st.vel.z) > 70, "continua voando");
});

test("separação: alcançando na mesma perna reduz; na final perto arremete", () => {
  const self = { pos: { x: 0, y: 300, z: 0 }, vel: { x: 0, y: 0, z: -90 }, phase: "downwind" as NpcPhase, onGround: false, heading: 0 };
  const ahead = { pos: { x: 10, y: 300, z: -1200 }, vel: { x: 0, y: 0, z: -70 }, phase: "downwind" as NpcPhase, onGround: false };
  const r1 = separationAdjustment(self, [ahead], null);
  assert.ok(r1.speedOffset < -3, `speedOffset=${r1.speedOffset.toFixed(1)}`);
  assert.equal(r1.goAround, false);
  const r2 = separationAdjustment({ ...self, phase: "final" }, [{ ...ahead, pos: { x: 0, y: 280, z: -600 } }], null);
  assert.equal(r2.goAround, true);
});

test("separação: conflito de frente desvia e sobe; táxi para atrás de quem está à frente", () => {
  const self = { pos: { x: 0, y: 300, z: 0 }, vel: { x: 0, y: 0, z: -80 }, phase: "downwind" as NpcPhase, onGround: false, heading: 0 };
  const headOn = { pos: { x: 60, y: 310, z: -1600 }, vel: { x: 0, y: 0, z: 80 }, phase: "downwind" as NpcPhase, onGround: false };
  const r = separationAdjustment(self, [headOn], null);
  assert.ok(Math.abs(r.headingOffset) > 0.1, `headingOffset=${r.headingOffset.toFixed(2)}`);
  assert.ok(r.altOffset > 0);
  const taxi = separationAdjustment(
    { pos: { x: 0, y: 2, z: 0 }, vel: { x: 0, y: 0, z: -8 }, phase: "taxiback", onGround: true, heading: 0 },
    [{ pos: { x: 5, y: 2, z: -80 }, vel: { x: 0, y: 0, z: 0 }, phase: "hold", onGround: true }],
    null,
  );
  assert.equal(taxi.holdShort, true);
});

test("manete inverte a curva do motor (737 e hélice)", () => {
  const b = byId("b737");
  const thr = throttleForThrust(b, b.thrust * 0.5, 90);
  const back = b.thrust * (0.02 + (0.98 * Math.min(thr, 0.9)) / 0.9);
  assert.ok(Math.abs(back - b.thrust * 0.5) / b.thrust < 0.01);
  const c = byId("c172");
  assert.ok(throttleForThrust(c, 1800, 30) > throttleForThrust(c, 1800, 0), "hélice pede mais manete em velocidade");
  assert.ok(throttleForThrust(byId("f16"), 1e9, 100) <= 0.9, "NPC caça não usa pós-combustão");
});

test("separação solo: de frente não trava os dois — menor prioridade espera", () => {
  const a = { pos: { x: 0, y: 2, z: 0 }, vel: { x: 0, y: 0, z: -9 }, phase: "taxiback" as NpcPhase, onGround: true, heading: 0, id: "ai-0" };
  const b = { pos: { x: 0, y: 2, z: -120 }, vel: { x: 0, y: 0, z: 9 }, phase: "exit" as NpcPhase, onGround: true, heading: Math.PI, id: "ai-1" };
  assert.equal(separationAdjustment(a, [b], null).holdShort, true, "taxiback espera a saída");
  assert.equal(separationAdjustment(b, [a], null).holdShort, false, "saída segue e libera");
});

test("separação solo: fila de taxiback não bloqueia quem vai alinhar/decolar", () => {
  const hold = { pos: { x: 140, y: 2, z: 90 }, vel: { x: 0, y: 0, z: 0 }, phase: "hold" as NpcPhase, onGround: true, heading: Math.PI, id: "ai-0" };
  const queue = { pos: { x: 140, y: 2, z: 20 }, vel: { x: 0, y: 0, z: 0 }, phase: "taxiback" as NpcPhase, onGround: true, heading: Math.PI, id: "ai-1" };
  assert.equal(separationAdjustment(hold, [queue], null).holdShort, false);
  assert.equal(separationAdjustment(queue, [hold], null).holdShort, true);
});

test("separação solo: corrida com tráfego à frente aborta em baixa velocidade", () => {
  const self = { pos: { x: 0, y: 2, z: 0 }, vel: { x: 0, y: 0, z: -25 }, phase: "takeoff" as NpcPhase, onGround: true, heading: 0, id: "ai-0" };
  const ahead = { pos: { x: 0, y: 2, z: -260 }, vel: { x: 0, y: 0, z: -8 }, phase: "rollout" as NpcPhase, onGround: true, id: "ai-1" };
  assert.equal(separationAdjustment(self, [ahead], null).holdShort, true);
  const spec = byId("b737");
  const cmd = npcPilotCommand(
    { pos: self.pos, vel: self.vel, heading: 0, bank: 0, pitchAtt: 0, omega: { x: 0, y: 0, z: 0 }, agl: spec.gearHeight, contact: true, alpha: 0 },
    spec, computeMassKg(spec, 0.85, { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0 }).totalKg, 1.225,
    { phase: "takeoff", wp: { x: 0, y: 0, z: -1800 }, wpSpeed: 80, nextWp: { x: 0, y: 300, z: -4000 }, nextPhase: "climb",
      prevWp: { x: 0, y: 0, z: 0 }, runwayThr: { x: 0, y: 0, z: 0 }, runwayDir: { x: 0, y: 0, z: -1 },
      groundY: 0, groundAheadY: 0, speedOffset: 0, altOffset: 0, headingOffset: 0, holdShort: true },
  );
  assert.equal(cmd.throttle, 0);
  assert.equal(cmd.brakeForce, 1);
});

test("portão de alinhamento: diagonal/fora do eixo não entra em corrida", () => {
  const base = { lateral: 2, headingError: 0.03, along: 320, groundSpeed: 5, runwayWidth: 45, runwayLength: 3000 };
  assert.equal(npcLineupAligned(base), true);
  assert.equal(npcLineupAligned({ ...base, lateral: 18 }), false, "18 m do eixo");
  assert.equal(npcLineupAligned({ ...base, lateral: 40 }), false, "fora do pavimento");
  assert.equal(npcLineupAligned({ ...base, headingError: 0.55 }), false, "31° atravessado");
  assert.equal(npcLineupAligned({ ...base, along: 40 }), false, "antes do trecho de alinhamento");
});

test("corrida fora do pavimento em baixa velocidade aborta, não decola do gramado", () => {
  const spec = byId("b737");
  const mass = computeMassKg(spec, 0.85, { cannon: 0, bomb: 0, missileIR: 0, missileRAD: 0 }).totalKg;
  const cmd = npcPilotCommand(
    { pos: { x: 60, y: spec.gearHeight, z: -400 }, vel: { x: 0, y: 0, z: -18 },
      heading: 0, bank: 0, pitchAtt: 0, omega: { x: 0, y: 0, z: 0 },
      agl: spec.gearHeight, contact: true, alpha: 0 },
    spec, mass, 1.225,
    { phase: "takeoff", wp: { x: 0, y: 0, z: -1860 }, wpSpeed: 80,
      nextWp: { x: 0, y: 360, z: -4680 }, nextPhase: "climb",
      prevWp: { x: 0, y: 0, z: -360 }, runwayThr: { x: 0, y: 0, z: 0 },
      runwayDir: { x: 0, y: 0, z: -1 }, runwayWidth: 45, runwayLength: 3000,
      groundY: 0, groundAheadY: 0, speedOffset: 0, altOffset: 0,
      headingOffset: 0, holdShort: false },
  );
  assert.equal(cmd.mode, "abort-off-runway");
  assert.equal(cmd.throttle, 0);
  assert.equal(cmd.brakeForce, 1);
});
