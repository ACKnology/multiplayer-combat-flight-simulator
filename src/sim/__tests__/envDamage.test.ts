// Testes dos danos ambientais (Frente 9): granizo localizado por
// peça, estresse de CB, gelo/anti-gelo, raio, wind shear e perfil
// Open-Meteo × estimativa documentada.
// Executar: node scripts/test-flight.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createEnvDamage, envHazardAt, stepEnvDamage, airTempAt,
  convective01Of, NO_HAZARD, type EnvHazard,
} from "../envDamage";
import { createPartDamage } from "../partDamage";
import { DEFAULT_WX, type Weather } from "../weather";
import type { WxCell } from "../wxField";

const cell = (p: Partial<WxCell>): WxCell => ({
  x: 0, z: 0, rx: 1300, rz: 1300, baseM: 900, topM: 5600,
  kind: "cb", intensity: 0.95, fade: 1, seed: 7, ...p,
});
const wx = (p: Partial<Weather>): Weather => ({
  ...DEFAULT_WX, tempC: 24, humidity: 86, cloud: 0.9, precip: 25,
  code: 95, thunder: true, hail: 0.8, turbulence: 0.7,
  source: "simulated", ...p,
});
const hz = (p: Partial<EnvHazard>): EnvHazard => ({ ...NO_HAZARD, tempC: 10, ...p });
const step = (
  st: ReturnType<typeof createEnvDamage>,
  part: ReturnType<typeof createPartDamage>,
  h: EnvHazard, seconds: number,
  o: Partial<{ airspeedMs: number; stallSpeedMs: number; antiIce: boolean; onGround: boolean }> = {},
) => {
  let last = stepEnvDamage(st, part, h, 0.1, {
    airspeedMs: 90, stallSpeedMs: 30, antiIce: false, onGround: false, ...o,
  });
  for (let t = 0.1; t < seconds; t += 0.1) {
    last = stepEnvDamage(st, part, h, 0.1, {
      airspeedMs: 90, stallSpeedMs: 30, antiIce: false, onGround: false, ...o,
    });
  }
  return last;
};

test("perigo é localizado: dentro da célula cobra, fora não", () => {
  const cells = [cell({})];
  const inside = envHazardAt(cells, wx({}), { x: 0, y: 2000, z: 0 }, { elevM: 700 });
  const outside = envHazardAt(cells, wx({}), { x: 9000, y: 2000, z: 0 }, { elevM: 700 });
  assert.ok(inside.hail01 > 0.4, `granizo no núcleo ${inside.hail01}`);
  assert.ok(inside.cb01 > 0.5 && inside.turb01 > 0.5);
  assert.equal(outside.hail01, 0, "fora da célula: sem granizo, mesmo com trovoada regional");
  assert.equal(outside.cb01, 0);
  assert.equal(outside.inCloud01, 0);
  // acima do topo também sai do perigo
  const above = envHazardAt(cells, wx({}), { x: 0, y: 8000, z: 0 }, { elevM: 700 });
  assert.equal(above.cb01, 0);
  assert.equal(above.hail01, 0);
});

test("granizo cobra por peça: canopy e bordos primeiro, velocidade² manda", () => {
  const fast = createPartDamage(), slow = createPartDamage();
  step(createEnvDamage(1), fast, hz({ hail01: 1 }), 20, { airspeedMs: 140 });
  step(createEnvDamage(1), slow, hz({ hail01: 1 }), 20, { airspeedMs: 55 });
  assert.ok(fast.health.canopy < fast.health.fuselage, "canopy apanha mais que a fuselagem");
  assert.ok(fast.health.wingL < 1 && fast.health.elevator < 1, "bordos/superfícies avariam");
  assert.equal(fast.health.gear, 1, "trem recolhido não apanha granizo");
  assert.equal(fast.health.tank, 1, "tanque interno não é bordo de ataque");
  assert.ok(slow.health.canopy > fast.health.canopy + 0.15,
    `desacelerar salva: lento ${slow.health.canopy} × rápido ${fast.health.canopy}`);
  // exposição sustentada no núcleo rápido destrói o canopy (desprende)
  const st = createEnvDamage(1), part = createPartDamage();
  let detached: string[] = [];
  for (let t = 0; t < 90 && !detached.length; t += 0.5) {
    detached = stepEnvDamage(st, part, hz({ hail01: 1 }), 0.5, {
      airspeedMs: 150, stallSpeedMs: 30, antiIce: false, onGround: false,
    }).detached;
  }
  assert.deepEqual(detached, ["cockpit"]);
  // no solo, granizo amassa devagar (sem fluxo de ar)
  const ground = createPartDamage();
  step(createEnvDamage(1), ground, hz({ hail01: 1 }), 20, { airspeedMs: 0, onGround: true });
  assert.ok(ground.health.canopy > 0.95);
});

test("turbulência de CB: estresse estrutural cresce com a velocidade", () => {
  const fast = createPartDamage(), slow = createPartDamage();
  const evFast = step(createEnvDamage(2), fast, hz({ cb01: 1, turb01: 0.95 }), 30, { airspeedMs: 160 });
  step(createEnvDamage(2), slow, hz({ cb01: 1, turb01: 0.95 }), 30, { airspeedMs: 62 });
  assert.ok(fast.health.wingL < 0.92, `asa fadigada ${fast.health.wingL}`);
  assert.ok(slow.health.wingL > fast.health.wingL + 0.04,
    "velocidade de penetração preserva a estrutura");
  assert.ok(evFast.gustG > 1.5, "rajada vira G extra p/ o passo estrutural");
  // turbulência moderada não fadiga (só sacode)
  const mild = createPartDamage();
  step(createEnvDamage(2), mild, hz({ cb01: 0.4, turb01: 0.45 }), 60, { airspeedMs: 120 });
  assert.equal(mild.health.wingL, 1);
});

test("gelo acumula em nuvem úmida fria, degrada aero e anti-gelo limpa", () => {
  // perigo amostrado: nuvem a 3200 m AGL com superfície 18 °C =
  // ~−3 °C no nível (lapse estimado) → forma gelo
  const cells = [cell({ kind: "stratus", baseM: 2600, topM: 4200, intensity: 0.7 })];
  const h = envHazardAt(cells, wx({ tempC: 18, thunder: false, code: 3, hail: 0, precip: 2 }),
    { x: 0, y: 3200, z: 0 }, { elevM: 0 });
  assert.ok(h.tempC < 0 && h.tempC > -8, `temp no nível ${h.tempC}`);
  assert.ok(h.icing01 > 0.3, `potencial de gelo ${h.icing01}`);
  assert.equal(h.profileEstimated, true, "sem perfil: estimativa declarada");
  // nuvem quente não forma gelo
  const warm = envHazardAt(cells, wx({ tempC: 30, thunder: false, code: 3, hail: 0 }),
    { x: 0, y: 2800, z: 0 }, { elevM: 0 });
  assert.ok(warm.icing01 < 0.1, `nuvem quente sem gelo (${warm.icing01}, ${warm.tempC} °C)`);

  const st = createEnvDamage(3), part = createPartDamage();
  const ev = step(st, part, hz({ icing01: 0.9, inCloud01: 1, tempC: -4 }), 60);
  assert.ok(st.ice01 > 0.45, `gelo acumulado ${st.ice01}`);
  assert.ok(ev.liftFactor < 0.85 && ev.dragAdd > 0.008, "sustentação cai, arrasto sobe");
  assert.ok(ev.stallSpeedFactor > 1.18, "velocidade de estol sobe");
  // anti-gelo ligado: derrete mesmo ainda em nuvem
  const before = st.ice01;
  step(st, part, hz({ icing01: 0.9, inCloud01: 1, tempC: -4 }), 40, { antiIce: true });
  assert.ok(st.ice01 < before - 0.2, `anti-gelo derrete ${before}→${st.ice01}`);
  // ar quente fora da nuvem também limpa
  step(st, part, hz({ icing01: 0, inCloud01: 0, tempC: 12 }), 30);
  assert.ok(st.ice01 < 0.05, `ar quente limpa (${st.ice01})`);
});

test("raio derruba rádio/sistemas por um tempo, sem explodir", () => {
  const st = createEnvDamage(4), part = createPartDamage();
  let struck = false;
  for (let t = 0; t < 600 && !struck; t += 0.5) {
    struck = stepEnvDamage(st, part, hz({ lightning01: 1, cb01: 1 }), 0.5, {
      airspeedMs: 90, stallSpeedMs: 30, antiIce: false, onGround: false,
    }).lightningStrike;
  }
  assert.ok(struck, "exposição sustentada no núcleo acaba em descarga");
  assert.ok(st.radioOutT > 0 && st.systemsOutT > 0, "rádio/sistemas fora");
  assert.ok(part.health.fuselage < 1 && part.health.fuselage > 0.85,
    "marca a estrutura, não destrói");
  assert.equal(part.exploded, false);
  // longe da célula, sem exposição: nunca cai raio
  const calm = createEnvDamage(4), part2 = createPartDamage();
  const ev = step(calm, part2, hz({ lightning01: 0 }), 300);
  assert.equal(ev.lightningStrike, false);
  // rádio volta sozinho
  let back = false;
  for (let t = 0; t < 60 && !back; t += 0.5) {
    back = stepEnvDamage(st, part, hz({}), 0.5, {
      airspeedMs: 90, stallSpeedMs: 30, antiIce: false, onGround: false,
    }).warnings.includes("radioBack");
  }
  assert.ok(back && st.radioOutT === 0);
});

test("wind shear: outflow + downdraft da célula perto do solo", () => {
  const cells = [cell({ baseM: 700, topM: 6000 })];
  // na final, a 250 m AGL e 900 m do centro: shear forte
  const near = envHazardAt(cells, wx({}), { x: 900, y: 250, z: 0 }, { elevM: 700 });
  assert.ok(near.shear01 > 0.35, `shear ${near.shear01}`);
  assert.ok(near.shearWind.x > 1, "outflow afasta do centro da célula");
  assert.ok(near.shearWind.y < 0, "downdraft empurra p/ baixo");
  // alto, o mesmo ponto horizontal não tem shear de microburst
  const high = envHazardAt(cells, wx({}), { x: 900, y: 2400, z: 0 }, { elevM: 700 });
  assert.equal(high.shear01, 0);
  // longe da célula, final limpa
  const far = envHazardAt(cells, wx({}), { x: 9000, y: 250, z: 0 }, { elevM: 700 });
  assert.equal(far.shear01, 0);
  // aviso de shear sai uma vez por cooldown
  const st = createEnvDamage(5), part = createPartDamage();
  const ev1 = stepEnvDamage(st, part, near, 0.1, {
    airspeedMs: 65, stallSpeedMs: 30, antiIce: false, onGround: false,
  });
  const ev2 = stepEnvDamage(st, part, near, 0.1, {
    airspeedMs: 65, stallSpeedMs: 30, antiIce: false, onGround: false,
  });
  assert.ok(ev1.warnings.includes("shear"));
  assert.ok(!ev2.warnings.includes("shear"), "cooldown evita spam");
});

test("perfil Open-Meteo manda na temperatura/freezing; sem perfil, lapse declarado", () => {
  const withProfile = wx({
    tempC: 28, freezingLevelM: 4200, capeJkg: 2200, liftedIndex: -6,
    convectiveInhibition: 20,
    profile: [
      { pressureHpa: 1000, heightM: 100, tempC: 27, rh01: 0.8, cloud01: 0.2, windMs: 5, windDir: 90 },
      { pressureHpa: 850, heightM: 1500, tempC: 18, rh01: 0.85, cloud01: 0.6, windMs: 9, windDir: 110 },
      { pressureHpa: 700, heightM: 3100, tempC: 7, rh01: 0.9, cloud01: 0.8, windMs: 14, windDir: 130 },
      { pressureHpa: 500, heightM: 5700, tempC: -9, rh01: 0.7, cloud01: 0.5, windMs: 22, windDir: 150 },
    ],
  });
  const air = airTempAt(withProfile, 2400, 700); // 3100 m MSL = nível 700
  assert.ok(Math.abs(air.tempC - 7) < 0.6, `temp do perfil ${air.tempC}`);
  assert.equal(air.freezingLevelMslM, 4200);
  assert.equal(air.estimated, false);
  assert.ok(convective01Of(withProfile) > 0.75, "CAPE alto + LI negativo = convecção forte");
  // tampa forte segura a convecção mesmo com CAPE
  const capped = wx({ capeJkg: 1800, liftedIndex: -3, convectiveInhibition: 400, thunder: false });
  assert.ok(convective01Of(capped) < convective01Of(withProfile) - 0.25);
  // sem perfil: lapse de 6,5 °C/km e freezing estimado da superfície
  const est = airTempAt(wx({ tempC: 26 }), 2000, 700);
  assert.ok(Math.abs(est.tempC - 13) < 0.01);
  assert.equal(est.estimated, true);
  assert.ok(Math.abs(est.freezingLevelMslM - (700 + 4000)) < 1);
  // clima simulado sem CAPE: estimativa do pedido (trovoada+granizo)
  assert.ok(convective01Of(wx({})) > 0.7);
  assert.equal(convective01Of(wx({ thunder: false, hail: 0, turbulence: 0, code: 0 })), 0);
});

test("integração: atravessar o núcleo avaria; desviar preserva", () => {
  const cells = [cell({})];
  const through = createPartDamage(), around = createPartDamage();
  const stA = createEnvDamage(6), stB = createEnvDamage(6);
  // 25 s dentro do núcleo a 120 m/s × 25 s a 6 km da célula
  for (let t = 0; t < 25; t += 0.5) {
    const hIn = envHazardAt(cells, wx({}), { x: 0, y: 2600, z: 0 }, { elevM: 700 });
    stepEnvDamage(stA, through, hIn, 0.5, {
      airspeedMs: 120, stallSpeedMs: 32, antiIce: false, onGround: false,
    });
    const hOut = envHazardAt(cells, wx({}), { x: 6000, y: 2600, z: 0 }, { elevM: 700 });
    stepEnvDamage(stB, around, hOut, 0.5, {
      airspeedMs: 120, stallSpeedMs: 32, antiIce: false, onGround: false,
    });
  }
  assert.ok(through.health.canopy < 0.85, `canopy avariado ${through.health.canopy}`);
  assert.ok(through.health.wingL < 1);
  assert.equal(around.health.canopy, 1, "desviar da célula = sem dano");
  assert.equal(around.health.wingL, 1);
});
