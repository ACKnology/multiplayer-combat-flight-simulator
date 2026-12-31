// Testes da ruptura ADS-B (Frente 8): portão paz/guerra, spec escalada,
// escolha de alternativa (pista + planeio), severidade, perfil e rádio.
// Executar: node scripts/test-flight.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ruptureDecision, scaledSpecFields, glideReachM, minRunwayM,
  chooseDiversion, ruptureSeverity, divertTargetAltY, divertSpeedMs,
  ruptureRadioScript, divergenceM,
} from "../adsbRupture";
import { createPartDamage, applyLocalizedHit } from "../partDamage";
import { byId } from "../aircraft";
import { deriveParams, stepFlight, type FlightState } from "../flightModel";
import { npcPilotCommand } from "../npcPilot";

test("modo paz protege por padrão: sem guerra não rompe", () => {
  assert.deepEqual(
    ruptureDecision({ enabled: true, warDeclared: false, alreadyRuptured: false, amount: 30 }),
    { rupture: false, reason: "paz" });
  assert.equal(ruptureDecision({ enabled: false, warDeclared: true, alreadyRuptured: false, amount: 30 }).reason, "desligado");
  assert.equal(ruptureDecision({ enabled: true, warDeclared: true, alreadyRuptured: true, amount: 30 }).reason, "ja-rompida");
  assert.equal(ruptureDecision({ enabled: true, warDeclared: true, alreadyRuptured: false, amount: 0 }).reason, "sem-dano");
  assert.equal(ruptureDecision({ enabled: true, warDeclared: true, alreadyRuptured: false, amount: 16 }).rupture, true);
});

test("spec escalada: widebody ×1,6 tem massa/área/estol do tamanho dele", () => {
  const b737 = byId("b737");
  const big = scaledSpecFields(b737, 1.6);
  assert.ok(Math.abs(big.span - b737.span * 1.6) < 1e-9);
  assert.ok(Math.abs(big.mass - b737.mass * 1.6 ** 3) < 1e-6);
  assert.ok(Math.abs(big.wingArea - b737.wingArea * 2.56) < 1e-9);
  // empuxo-peso preservado, estol sobe com √s
  assert.ok(Math.abs(big.thrust / big.mass - b737.thrust / b737.mass) < 1e-12);
  assert.ok(big.stallSpeed > b737.stallSpeed * 1.2);
  assert.equal(scaledSpecFields(b737, 1), b737);
});

test("alternativa: pista adequada e alcançável vencem a mais perto curta", () => {
  const cands = [
    { icao: "SBSP", ident: "17R", distM: 8000, runwayLenM: 1940, levelY: 0 },
    { icao: "SBGR", ident: "10L", distM: 22000, runwayLenM: 3700, levelY: 0 },
  ];
  const need = minRunwayM({ stallSpeed: 88, span: 57 }); // widebody escalado
  assert.ok(need > 1940, `need ${need}`);
  const withEngine = chooseDiversion(cands, { minRunwayM: need, glideReachM: null });
  assert.equal(withEngine?.cand.icao, "SBGR");
  assert.equal(withEngine?.adequate, true);
  // sem motor e sem alcance p/ Guarulhos: pouso forçado no alcançável
  const gliding = chooseDiversion(cands, { minRunwayM: need, glideReachM: 12000 });
  assert.equal(gliding?.cand.icao, "SBSP");
  assert.equal(gliding?.reachable, true);
  assert.equal(gliding?.adequate, false);
  assert.equal(chooseDiversion([], { minRunwayM: need, glideReachM: null }), null);
});

test("planeio: jato alto alcança longe, baixo nem tanto", () => {
  const spec = byId("b737");
  const hi = glideReachM(9000, spec);
  const lo = glideReachM(600, spec);
  assert.ok(hi > 70000, `hi ${hi}`);
  assert.ok(lo > 3000 && lo < 9000, `lo ${lo}`);
  assert.equal(glideReachM(0, spec), 0);
});

test("severidade vem do dano localizado: leve estabiliza, fogo é emergência", () => {
  const leve = createPartDamage();
  applyLocalizedHit(leve, { part: "fin", dmg: 16, maxHp: 160, fuelFrac: 0.7 });
  assert.equal(ruptureSeverity(leve), "leve");
  const motor = createPartDamage();
  for (let i = 0; i < 5; i++) applyLocalizedHit(motor, { part: "nacelleL", dmg: 30, maxHp: 160, fuelFrac: 0.7 });
  assert.notEqual(ruptureSeverity(motor), "leve");
  const crit = createPartDamage();
  crit.fire.tank = 0.8;
  assert.equal(ruptureSeverity(crit), "critica");
});

test("perfil de desvio: rampa de 3° perto, sem mergulhar longe", () => {
  const perto = divertTargetAltY({ levelY: 0, distToThrM: 6000, currentY: 900, severity: "emergencia" });
  assert.ok(perto > 600 && perto < 760, `perto ${perto}`); // rampa 3° de 6 km + margens
  const longe = divertTargetAltY({ levelY: 0, distToThrM: 60000, currentY: 8000, severity: "leve" });
  assert.ok(longe <= 8000 && longe > 3000 && longe < 3800, `longe ${longe}`); // alvo é a rampa estendida
  const spec = byId("b737");
  const v = divertSpeedMs(spec, "emergencia");
  assert.ok(v > spec.stallSpeed * 1.4 && v <= 112, `v ${v}`);
});

test("rádio: Mayday pede direção, torre libera pista, tráfego abre, atirador é cobrado", () => {
  const lines = ruptureRadioScript({
    callsign: "GOL 1234", towerName: "Guarulhos", destIcao: "SBGR", ident: "10L",
    damageLabel: "fogo no tanque", severity: "emergencia",
    shooterCallsign: "VIPER 1", headingDeg: 95,
  });
  assert.match(lines[0].text, /Mayday, Mayday, Mayday/);
  assert.match(lines[0].text, /direção/);
  assert.match(lines[1].text, /rumo 095/);
  assert.match(lines[1].text, /pista 10L de SBGR liberada/);
  assert.match(lines[2].text, /Abram caminho/);
  assert.match(lines[3].text, /VIPER 1/);
  assert.match(lines[3].text, /Cessar fogo/);
  // dano leve = Pan-Pan, sem cobrança quando não há atirador identificado
  const leve = ruptureRadioScript({
    callsign: "AZUL 9", towerName: "Guarulhos", destIcao: "SBGR", ident: "10L",
    damageLabel: "leme", severity: "leve", shooterCallsign: null, headingDeg: 270,
  });
  assert.match(leve[0].text, /Pan-Pan/);
  assert.equal(leve.length, 3);
});

test("divergência cópia×fantasma cresce com a separação", () => {
  assert.equal(divergenceM({ x: 0, y: 0, z: 0 }, { x: 300, y: 400, z: 0 }), 500);
});

/**
 * Integração pura do desenho: cópia rompida (737 a 3.000 m, leme
 * avariado) voa pelo flightModel + piloto NPC até a pista e pousa —
 * sem seguir dado real nenhum. É o mesmo laço do liveTraffic, sem THREE.
 */
test("cópia rompida estabiliza, desvia e pousa pela física (piloto NPC)", () => {
  const spec = byId("b737");
  const params = deriveParams(spec);
  const massKg = spec.dryMass + spec.fuelKg * 0.6;
  const dmg = createPartDamage();
  applyLocalizedHit(dmg, { part: "fin", dmg: 22, maxHp: 160, fuelFrac: 0.6 });
  assert.equal(ruptureSeverity(dmg), "leve");
  // começa a 14 km da cabeceira (origem), rumo leste (+x), pista p/ leste
  const st: FlightState = {
    pos: { x: -14000, y: 760, z: 900 }, vel: { x: 105, y: 0, z: 0 },
    quat: { x: 0, y: -Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, // nariz +x
    omega: { x: 0, y: 0, z: 0 }, trim: -0.06,
  };
  const thr = { x: 0, y: 0, z: 0 }, dir = { x: 1, y: 0, z: 0 };
  const fix = { x: -8000, y: 540, z: 0 };
  let phase: "divert" | "final" | "flare" | "rollout" = "divert";
  let eng = 0.55, gearPos = 0, flapsPos = 0, contact = false, alpha = 0;
  let touchedVy = 0, minY = Infinity;
  const dt = 1 / 20;
  for (let t = 0; t < 420 && phase !== "rollout"; t += dt) {
    const q = st.quat;
    const right = { x: 1 - 2 * (q.y ** 2 + q.z ** 2), y: 2 * (q.x * q.y + q.w * q.z), z: 2 * (q.x * q.z - q.w * q.y) };
    const fwd = { x: -2 * (q.x * q.z + q.w * q.y), y: -2 * (q.y * q.z - q.w * q.x), z: -(1 - 2 * (q.x ** 2 + q.y ** 2)) };
    const heading = Math.atan2(fwd.x, -fwd.z);
    const bank = Math.atan2(-right.y, Math.hypot(right.x, right.z));
    const along = st.pos.x, lateral = st.pos.z;
    const distThr = Math.hypot(st.pos.x, st.pos.z);
    if (phase === "divert" && along > -8200 && Math.abs(lateral) < 1400) phase = "final";
    if (phase === "final" && st.pos.y < spec.gearHeight + 14 && along > -900) phase = "flare";
    const wp = phase === "divert" ? fix : { x: 300, y: 0, z: 0 };
    const cmd = npcPilotCommand(
      {
        pos: st.pos, vel: st.vel, heading,
        bank, pitchAtt: Math.asin(Math.max(-1, Math.min(1, fwd.y))),
        omega: st.omega, agl: st.pos.y, contact, alpha,
      },
      spec, massKg, 1.1,
      {
        phase: phase === "divert" ? "downwind" : phase,
        wp, wpSpeed: divertSpeedMs(spec, "leve"),
        nextWp: { x: 300, y: 0, z: 0 }, prevWp: { x: st.pos.x - st.vel.x * 10, y: st.pos.y, z: st.pos.z - st.vel.z * 10 },
        nextPhase: "final", runwayThr: thr, runwayDir: dir,
        groundY: 0, groundAheadY: 0,
        speedOffset: 0, altOffset: 0, headingOffset: 0, holdShort: false,
      },
    );
    eng += Math.sign(cmd.throttle - eng) * Math.min(Math.abs(cmd.throttle - eng), 0.5 * dt);
    gearPos += Math.sign((cmd.gearDown ? 1 : 0) - gearPos) * Math.min(Math.abs((cmd.gearDown ? 1 : 0) - gearPos), dt / 3.2);
    flapsPos += Math.sign(cmd.flaps - flapsPos) * Math.min(Math.abs(cmd.flaps - flapsPos), dt / 2.4);
    const thrustN = spec.thrust * (0.02 + (0.98 * Math.min(eng, 0.9)) / 0.9);
    const ev = stepFlight(st, spec, params, massKg, {
      pitch: cmd.pitch, roll: cmd.roll, yaw: cmd.yaw, thrustN,
      flaps: flapsPos, spoiler: cmd.spoiler, gearPos, allAttitudeContact: true,
      brake: false, brakeForce: cmd.brakeForce, steer: cmd.steer, grip: 1,
      offroad: false, controlEff: 0.9, arcade: false,
      dmg: { liftL: 1, liftR: 1, elevEff: 1, rudEff: 0.55, flapL: 1, flapR: 1 },
    }, {
      rho: 1.1, wind: { x: 0, y: 0, z: 0 }, groundHeight: () => 0,
      gearDrag: 0.02 * gearPos, flapDrag: flapsPos * 0.018, damageDrag: 0.004,
      substepHz: 120,
    }, dt);
    alpha = ev.alpha; contact = ev.contact;
    minY = Math.min(minY, st.pos.y);
    if (ev.touchdown) { touchedVy = ev.touchdown.vy; phase = "rollout"; }
    assert.ok(Number.isFinite(st.pos.x + st.pos.y + st.pos.z), "estado finito");
    void distThr;
  }
  assert.equal(phase, "rollout", `fase final ${phase} pos ${JSON.stringify(st.pos)} vel ${JSON.stringify(st.vel)}`);
  assert.ok(Math.abs(st.pos.z) < 220, `lateral no toque ${st.pos.z}`);
  assert.ok(touchedVy > -7, `vy do toque ${touchedVy}`);
  assert.ok(minY > -5);
});
