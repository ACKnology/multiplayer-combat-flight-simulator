// Testes da esteira de turbulência + contrail — etapa 10
// (circulação pela sustentação, velocidade induzida Biot–Savart,
// visibilidade por condensação no núcleo, Schmidt–Appleman,
// persistência por supersaturação de gelo, perfil estimado).
// Executar: node scripts/test-flight.mjs (agrupa todos os __tests__/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  circulation, contrailAlpha, contrailPersistence, coreRadiusAt,
  engineEfficiency, estimateUpperAir, gammaAtAge, inducedVelocityAt,
  rhWaterFromIce, schmidtAppleman, vortexDecayTauS, wakeCategory,
  wakeVisibility, windProfile, type WakeSegment,
} from "../wake";

const near = (a: number, b: number, tol: number, msg: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

const seg = (p: Partial<WakeSegment>): WakeSegment => ({
  cx: 0, cy: 100, cz: 0, rx: 1, ry: 0, rz: 0, ax: 0, ay: 0, az: -1,
  halfSep: 10, halfLen: 200, gamma: 300, coreR: 1.4, groundY: null, ...p,
});

test("circulação nasce da sustentação: pesado-lento-flap >> leve-rápido", () => {
  const b737 = circulation({ liftN: 62000 * 9.81, rhoKgM3: 1.15, speedMs: 72, spanM: 35.8, flaps01: 1 });
  near(b737.gamma, 319, 6, "B737 aproximação Γ≈320 m²/s");
  near(b737.sinkMs, 2.2, 0.15, "descida do par ≈2,2 m/s");
  const b737Fast = circulation({ liftN: 62000 * 9.81, rhoKgM3: 1.15, speedMs: 180, spanM: 35.8 });
  assert.ok(b737Fast.gamma < b737.gamma * 0.45, "mesmo ar, mais rápido = circulação bem menor");
  const b737Cruise = circulation({ liftN: 62000 * 9.81, rhoKgM3: 0.38, speedMs: 240, spanM: 35.8 });
  near(b737Cruise.gamma, 237, 12, "cruzeiro: velocidade derruba, ar rarefeito devolve");
  const c172 = circulation({ liftN: 1050 * 9.81, rhoKgM3: 1.15, speedMs: 30, spanM: 11, flaps01: 1 });
  near(c172.gamma, 42, 3, "C172 Γ≈42");
  assert.ok(b737.gamma > c172.gamma * 6, "ordem de grandeza entre médio e leve");
  const wide = circulation({ liftN: 300000 * 9.81, rhoKgM3: 1.15, speedMs: 75, spanM: 64, flaps01: 1 });
  assert.ok(wide.gamma > 750, `widebody pesado Γ=${Math.round(wide.gamma)}`);
  // flap concentra o carregamento: mesmo peso/velocidade, Γ maior
  const clean = circulation({ liftN: 62000 * 9.81, rhoKgM3: 1.15, speedMs: 72, spanM: 35.8, flaps01: 0 });
  assert.ok(b737.gamma > clean.gamma * 1.15, "flap aumenta a circulação");
  // G de manobra entra pela sustentação (caça a 5G)
  const f16 = circulation({ liftN: 5 * 9500 * 9.81, rhoKgM3: 1.0, speedMs: 150, spanM: 9.96 });
  near(f16.gamma, 397, 10, "F-16 a 5G Γ≈400");
  assert.equal(wakeCategory(1050), "leve");
  assert.equal(wakeCategory(62000), "medio");
  assert.equal(wakeCategory(300000), "pesado");
});

test("decaimento: forte dura minutos, turbulência quebra mais rápido", () => {
  const tauHeavy = vortexDecayTauS(800, 0);
  const tauLight = vortexDecayTauS(42, 0);
  assert.ok(tauHeavy > tauLight * 2, "pesado persiste mais");
  assert.ok(vortexDecayTauS(320, 1) < vortexDecayTauS(320, 0) * 0.7, "turbulência encurta");
  near(gammaAtAge(320, 0, 100), 320, 0.01, "idade zero = Γ cheio");
  assert.ok(gammaAtAge(320, 60, 100) > 320 * 0.55, "1 min atrás ainda é perigoso");
  assert.ok(gammaAtAge(320, 180, 100) < 320 * 0.1, "3 min: quase dissipado");
  assert.ok(coreRadiusAt(1, 60) > 4, "núcleo alarga por difusão");
});

test("velocidade induzida: desce entre os núcleos, sobe fora, imagem no solo", () => {
  const between = inducedVelocityAt(0, 100, 0, [seg({})]);
  // dois núcleos quase infinitos a 10 m: v ≈ −2·Γ/(2π·10) ≈ −9,5 m/s
  near(between.y, -9.35, 0.4, "downwash entre núcleos");
  near(between.x, 0, 0.01, "simétrico no centro");
  const outside = inducedVelocityAt(25, 100, 0, [seg({})]);
  assert.ok(outside.y > 1.2, `upwash fora do par: ${outside.y.toFixed(2)}`);
  const onCore = inducedVelocityAt(10, 100, 0, [seg({})]);
  assert.ok(Math.abs(onCore.y) < Math.abs(between.y) * 0.4, "sobre o núcleo o vertical cai (quem manda é o giro)");
  const below = inducedVelocityAt(0, 82, 0, [seg({})]);
  assert.ok(below.y < -1.5 && below.y > between.y, "abaixo do par ainda desce, mais fraco");
  const far = inducedVelocityAt(0, 100, 900, [seg({})]);
  near(far.strengthMs, 0, 0.01, "longe do trecho: nada");
  // efeito solo: imagem freia a descida perto do chão
  const low = seg({ cy: 12, groundY: 0 });
  const withImage = inducedVelocityAt(0, 12, 0, [low]);
  const noImage = inducedVelocityAt(0, 12, 0, [seg({ cy: 12, groundY: null })]);
  assert.ok(withImage.y > noImage.y + 0.8, "imagem no solo reduz o downwash");
  // própria aeronave fora da conta
  const own = inducedVelocityAt(0, 100, 0, [seg({ src: "player" })], "player");
  near(own.strengthMs, 0, 0.01, "não sente a própria esteira");
});

test("corda do vórtice só condensa com ar úmido (spread pequeno)", () => {
  const b737 = circulation({ liftN: 62000 * 9.81, rhoKgM3: 1.15, speedMs: 72, spanM: 35.8, flaps01: 1 });
  const humid = wakeVisibility({ gamma: b737.gamma, coreRadiusM: b737.coreRadius0, spreadC: 1 });
  assert.ok(humid.visibility01 > 0.55, `dia úmido desenha a corda: ${humid.visibility01.toFixed(2)}`);
  const dry = wakeVisibility({ gamma: b737.gamma, coreRadiusM: b737.coreRadius0, spreadC: 6 });
  assert.equal(dry.visibility01, 0, "dia seco: esteira invisível (tranco continua)");
  const fighter = wakeVisibility({ gamma: 397, coreRadiusM: 0.4, spreadC: 8 });
  assert.ok(fighter.visibility01 > 0.3, "caça a 5G condensa até com spread grande");
  const cessna = wakeVisibility({ gamma: 42, coreRadiusM: 0.35, spreadC: 1 });
  assert.ok(cessna.visibility01 < humid.visibility01 * 0.4, "leve quase nunca desenha");
});

test("Schmidt–Appleman: limiares típicos por pressão e eficiência", () => {
  const fl350 = schmidtAppleman({ tempC: -54, pressureHpa: 250, rhWater01: 0.6, efficiency: 0.36 });
  near(fl350.thresholdC, -47.6, 0.6, "FL350 bypass forma abaixo de ≈−47,6 °C");
  assert.ok(fl350.forms, "ISA do FL350 (−54) forma");
  const fl300 = schmidtAppleman({ tempC: -44, pressureHpa: 300, rhWater01: 0.6, efficiency: 0.36 });
  near(fl300.thresholdC, -45.8, 0.6, "FL300 limiar ≈−45,8 °C");
  assert.ok(!fl300.forms, "ISA do FL300 (−44) não forma");
  const fighter = schmidtAppleman({ tempC: -54, pressureHpa: 250, rhWater01: 0.6, efficiency: 0.24 });
  assert.ok(fighter.thresholdC < fl350.thresholdC - 1, "caça menos eficiente precisa de ar mais frio");
  const ab = schmidtAppleman({ tempC: -54, pressureHpa: 250, rhWater01: 0.6, efficiency: engineEfficiency("fighter", true) });
  assert.ok(ab.thresholdC < fighter.thresholdC - 1, "pós-combustão esfria o limiar ainda mais");
  const ground = schmidtAppleman({ tempC: -10, pressureHpa: 1013, rhWater01: 0.6, efficiency: 0.36 });
  near(ground.thresholdC, -32.7, 1.2, "no solo só abaixo de ≈−33 °C");
  assert.ok(!ground.forms, "−10 °C no solo não faz contrail");
  const dry = schmidtAppleman({ tempC: -54, pressureHpa: 250, rhWater01: 0, efficiency: 0.36 });
  assert.ok(dry.thresholdC < fl350.thresholdC - 2, "ar seco exige mais frio que ar úmido");
  near(engineEfficiency("bypass", false), 0.36, 0.001, "bypass η");
  near(rhWaterFromIce(1, -50), 0.62, 0.05, "gelo 100% a −50 °C ≈ água 62%");
});

test("perfil estimado: úmido+cirrus supersatura no FL350, seco não", () => {
  const humid = estimateUpperAir({
    altMslM: 10668, surfaceTempC: 30, surfaceRh01: 0.85,
    cloud01: 0.7, cloudHigh01: 0.7, cirrus01: 0.7, qnhHpa: 1013,
  });
  near(humid.tempC, -52.9, 1.2, "trópicos FL350 ≈ −53 °C (não −40 do lapse de superfície)");
  assert.ok(humid.rhIce01 >= 1, `camada supersaturada: ${Math.round(humid.rhIce01 * 100)}%`);
  const dry = estimateUpperAir({
    altMslM: 10668, surfaceTempC: 30, surfaceRh01: 0.3,
    cloud01: 0.05, cloudHigh01: 0.05, qnhHpa: 1013,
  });
  assert.ok(dry.rhIce01 < 0.55, `seco sem nuvem alta: ${Math.round(dry.rhIce01 * 100)}%`);
  const low = estimateUpperAir({
    altMslM: 3000, surfaceTempC: 30, surfaceRh01: 0.85, cloud01: 0.7, qnhHpa: 1013,
  });
  assert.ok(low.tempC > -8, "baixo é quente: Schmidt barra a formação");
  // forma no FL350 úmido, não forma no FL300 do mesmo dia
  const mk = (alt: number) => {
    const u = estimateUpperAir({
      altMslM: alt, surfaceTempC: 30, surfaceRh01: 0.85,
      cloud01: 0.7, cloudHigh01: 0.7, cirrus01: 0.7, qnhHpa: 1013,
    });
    return schmidtAppleman({
      tempC: u.tempC, pressureHpa: u.pressureHpa,
      rhWater01: u.rhWater01, efficiency: 0.36,
    });
  };
  assert.ok(mk(10668).forms, "FL350 forma");
  assert.ok(!mk(9144).forms, "FL300 não forma no mesmo dia");
});

test("persistência: supersaturado vira cirrus, seco sublima rápido", () => {
  const persist = contrailPersistence(1.08);
  assert.ok(persist.persistent && persist.lifeS > 1200, `persistente ${Math.round(persist.lifeS)} s`);
  assert.ok(persist.widthGrowthMs > 2, "alarga rápido p/ cirrus");
  const mid = contrailPersistence(0.7);
  assert.ok(!mid.persistent && mid.lifeS > 35 && mid.lifeS < 90, `intermediário ${Math.round(mid.lifeS)} s`);
  const dry = contrailPersistence(0.4);
  assert.ok(dry.lifeS < 25, `seco some em ${Math.round(dry.lifeS)} s`);
  // alpha: nasce, dilui ao alargar, morre no fim da vida
  const young = contrailAlpha({ ageS: 10, lifeS: 600, widthM: 30, width0M: 22, strength01: 0.9 });
  const old = contrailAlpha({ ageS: 300, lifeS: 600, widthM: 320, width0M: 22, strength01: 0.9 });
  assert.ok(young > 0.3 && old < young * 0.45, "risco jovem denso, cirrus velho diluído");
  near(contrailAlpha({ ageS: 600, lifeS: 600, widthM: 400, width0M: 22, strength01: 0.9 }), 0, 0.001, "fim da vida = zero");
});

test("vento em altitude acelera e gira (cisalhamento p/ deriva)", () => {
  const surf = { x: 6, z: 0 };
  const low = windProfile(surf, 100, -1);
  const high = windProfile(surf, 10668, -1);
  assert.ok(Math.hypot(low.x, low.z) < 7.5, "perto do solo ≈ vento de superfície");
  assert.ok(Math.hypot(high.x, high.z) > 14, "em cruzeiro o vento de altitude manda");
  assert.ok(high.z < 0, "hemisfério sul: backing (gira p/ o outro lado)");
  const north = windProfile(surf, 10668, 1);
  assert.ok(north.z > 0, "hemisfério norte: veer");
});
