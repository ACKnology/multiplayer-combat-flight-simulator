// Testes puros do modelo de nuvens: vento, deriva, interpolação entre
// leituras (sem teleporte), cobertura->quantidade/opacidade, tipo/altura.
// Executar: node scripts/test-flight.mjs (roda src/sim/__tests__ inteiro)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  windVector, deriveCloudState, targetCellCount, puffsPerCell, maxPuffs,
  CloudStateBlend, drift, recyclePoint, pickKind, cloudBaseFromLcl,
  deriveDeck, deckAlphaAt, layerFogDensity,
  type CloudWxInput,
} from "../cloudModel";

const wx = (p: Partial<CloudWxInput>): CloudWxInput => ({
  cloud: 0.3, precip: 0, snow: 0, code: 2, thunder: false,
  windMs: 5, windDir: 90, humidity: 60, tempC: 24, visM: 24000, ...p,
});
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

test("vento meteorológico -> vetor (x=leste, z=sul): de onde sopra", () => {
  // de norte (0°) sopra p/ sul (+z); de leste (90°) p/ oeste (-x)
  let v = windVector(0, 10);
  assert.ok(near(v.x, 0, 1e-9) && near(v.z, 10));
  v = windVector(90, 10);
  assert.ok(near(v.x, -10) && near(v.z, 0, 1e-9));
  v = windVector(180, 10); // de sul -> norte (-z)
  assert.ok(near(v.z, -10));
  v = windVector(270, 10); // de oeste -> leste (+x)
  assert.ok(near(v.x, 10));
  // em altitude: mais rápido que na superfície, mesma ordem de direção
  const aloft = windVector(90, 10, 2500);
  assert.ok(Math.hypot(aloft.x, aloft.z) > 14 && aloft.x < 0);
  // calmaria é calmaria (sem deriva inventada)
  const calm = windVector(123, 0, 1500);
  assert.ok(calm.x === 0 && calm.z === 0);
});

test("deriva contínua: 500 m entre leituras é deslocamento, não teleporte", () => {
  const st = deriveCloudState(wx({ windMs: 10, windDir: 270 })); // sopra p/ leste
  let p = { x: 0, z: 0 };
  // 60 s em passos de frame somam o mesmo que um passo só (linear em dt)
  for (let i = 0; i < 3600; i++) p = drift(p.x, p.z, st.wind, 1 / 60);
  const one = drift(0, 0, st.wind, 60);
  assert.ok(near(p.x, one.x, 1e-6) && near(p.z, one.z, 1e-6));
  assert.ok(p.x > 500, `deslocou ${p.x.toFixed(0)} m em 60 s rumo a leste`);
});

test("leitura nova interpola vento/cobertura/base sem salto", () => {
  const blend = new CloudStateBlend(deriveCloudState(wx({ cloud: 0.1, windMs: 2, windDir: 0 })));
  const before = { ...blend.current, wind: { ...blend.current.wind } };
  blend.setTarget(deriveCloudState(wx({ cloud: 0.95, windMs: 14, windDir: 180, code: 3, humidity: 95 })));
  // no instante da leitura, nada mudou ainda
  assert.equal(blend.current.cover, before.cover);
  assert.equal(blend.current.wind.z, before.wind.z);
  // 1 frame depois: mudança minúscula (sem salto de direção/velocidade)
  blend.step(1 / 60, 120);
  assert.ok(Math.abs(blend.current.cover - before.cover) < 0.001);
  assert.ok(Math.hypot(blend.current.wind.x - before.wind.x, blend.current.wind.z - before.wind.z) < 0.01);
  // posição derivando durante a transição: caminho contínuo, passo a passo
  let p = { x: 0, z: 0 }, maxStep = 0;
  for (let i = 0; i < 600; i++) {
    const s = blend.step(1, 120);
    const q = drift(p.x, p.z, s.wind, 1);
    maxStep = Math.max(maxStep, Math.hypot(q.x - p.x, q.z - p.z));
    p = q;
  }
  assert.ok(maxStep < 25, `maior passo de 1 s foi ${maxStep.toFixed(1)} m (vento, não teleporte)`);
  // após ~10 min está essencialmente na leitura nova
  assert.ok(Math.abs(blend.current.cover - 0.95) < 0.01);
  assert.ok(blend.current.wind.z < -12, "vento já sopra de sul p/ norte");
});

test("cobertura -> quantidade e opacidade monotônicas, por qualidade", () => {
  for (const q of ["low", "medium", "high"] as const) {
    assert.equal(targetCellCount(q, 0), 0);
    assert.ok(targetCellCount(q, 0.15) < targetCellCount(q, 0.5));
    assert.ok(targetCellCount(q, 0.5) < targetCellCount(q, 1));
  }
  assert.ok(targetCellCount("low", 1) < targetCellCount("medium", 1));
  assert.ok(targetCellCount("medium", 1) < targetCellCount("high", 1));
  // teto de instâncias comporta o pior caso (tudo CB) em cada qualidade
  for (const q of ["low", "medium", "high"] as const) {
    assert.ok(targetCellCount(q, 1) * puffsPerCell(q, "cb") <= maxPuffs(q) * 1.35);
  }
  const clear = deriveCloudState(wx({ cloud: 0.05 }));
  const over = deriveCloudState(wx({ cloud: 0.95, code: 3 }));
  assert.ok(over.opacity > clear.opacity + 0.3);
});

test("tipo e altura por código/cobertura/umidade", () => {
  const storm = deriveCloudState(wx({ thunder: true, code: 95, cloud: 0.8, precip: 6 }));
  assert.ok(storm.weights.cb >= 0.45, "trovoada gera cumulonimbus");
  const fog = deriveCloudState(wx({ code: 45, cloud: 1, visM: 300, humidity: 98 }));
  assert.ok(fog.weights.stratus > 0.85 && fog.baseM <= 260, "nevoeiro = stratus baixo");
  const fair = deriveCloudState(wx({ code: 1, cloud: 0.25, humidity: 45, tempC: 28 }));
  assert.ok(fair.weights.cumulus > 0.6 && fair.baseM > 1200, "tempo bom: cumulus com base alta (LCL)");
  const over = deriveCloudState(wx({ code: 3, cloud: 0.92, humidity: 85 }));
  assert.ok(over.weights.stratus > 0.5 && over.baseM <= 950, "encoberto: stratus, teto baixo");
  const clear = deriveCloudState(wx({ code: 0, cloud: 0.05 }));
  assert.ok(clear.weights.cirrus >= clear.weights.cumulus, "quase limpo: cirrus domina o pouco que há");
  // pesos sempre somam 1; base explícita da fonte manda sobre a estimativa
  for (const s of [storm, fog, fair, over, clear]) {
    const sum = s.weights.cumulus + s.weights.stratus + s.weights.cirrus + s.weights.cb;
    assert.ok(near(sum, 1, 1e-9));
  }
  assert.equal(deriveCloudState(wx({ cloudBaseM: 777 })).baseM, 777);
  // LCL: ar úmido = base baixa; ar seco = base alta
  assert.ok(cloudBaseFromLcl(25, 90) < cloudBaseFromLcl(25, 40));
});

test("reciclagem upwind e escolha de tipo pelos pesos", () => {
  // vento soprando p/ leste (+x): nuvem nova nasce a oeste do jogador
  const p = recyclePoint(1000, 2000, 18000, { x: 8, z: 0 }, 0, 0.95);
  assert.ok(p.x < 1000 - 15000 && near(p.z, 2000, 1e-6));
  assert.equal(pickKind({ cumulus: 0, stratus: 0, cirrus: 0, cb: 1 }, 0.99), "cb");
  assert.equal(pickKind({ cumulus: 1, stratus: 0, cirrus: 0, cb: 0 }, 0), "cumulus");
});

test("deck stratus: encoberto fecha o céu, tempo bom não ganha camada", () => {
  const over = deriveCloudState(wx({ code: 3, cloud: 0.95, humidity: 88 }));
  assert.ok(over.deck.coverage >= 0.97 && over.deck.alpha > 0.9, "overcast = cobertura total");
  // sem buracos: alpha 1 para qualquer valor de ruído
  for (let n = 0; n <= 1.0001; n += 0.05) assert.equal(deckAlphaAt(n, over.deck.coverage), 1);
  const fair = deriveCloudState(wx({ code: 1, cloud: 0.2, humidity: 45, tempC: 28 }));
  assert.ok(fair.deck.alpha < 0.05, "cumulus ralo: sem deck, só células");
  const broken = deriveCloudState(wx({ code: 3, cloud: 0.8, humidity: 80 }));
  assert.ok(broken.deck.coverage > 0.3 && broken.deck.coverage < 0.9, "quebrado: deck com buracos");
  assert.equal(deckAlphaAt(0.5, 0), 0);
  // cobertura maior => alpha maior no mesmo ponto de ruído
  assert.ok(deckAlphaAt(0.5, 0.7) > deckAlphaAt(0.5, 0.4));
  // base/topo coerentes: topo acima da base, espessura plausível
  for (const s of [over, broken]) {
    assert.ok(s.deck.topM > s.deck.baseM);
    assert.ok(s.deck.topM - s.deck.baseM >= 200 && s.deck.topM - s.deck.baseM <= 720);
  }
  assert.ok(deriveDeck(0.95, 0.1, 800).coverage >= 0.97, "cover alto fecha mesmo com peso stratus baixo");
});

test("névoa interna da camada: dentro fecha, acima/abaixo abre, transição suave", () => {
  const deck = deriveCloudState(wx({ code: 3, cloud: 0.95, humidity: 88 })).deck;
  const mid = (deck.baseM + deck.topM) / 2;
  assert.ok(layerFogDensity(mid, deck) > 0.85, "miolo da camada = instrumento");
  assert.equal(layerFogDensity(deck.baseM - 400, deck), 0, "abaixo da base: limpo");
  assert.equal(layerFogDensity(deck.topM + 400, deck), 0, "acima do topo: mar de nuvens, céu aberto");
  // subida contínua atravessando a camada: sem salto entre passos de 10 m
  let prev = 0, maxJump = 0;
  for (let y = deck.baseM - 300; y <= deck.topM + 300; y += 10) {
    const d = layerFogDensity(y, deck);
    maxJump = Math.max(maxJump, Math.abs(d - prev));
    prev = d;
  }
  assert.ok(maxJump < 0.12, `maior salto ${maxJump.toFixed(3)} em 10 m`);
  // leitura nova move base/topo/cobertura do deck interpolando, sem salto
  const blend = new CloudStateBlend(deriveCloudState(wx({ code: 1, cloud: 0.2 })));
  const base0 = blend.current.deck.baseM;
  blend.setTarget(deriveCloudState(wx({ code: 3, cloud: 0.95, humidity: 92 })));
  blend.step(1 / 60, 120);
  assert.ok(Math.abs(blend.current.deck.baseM - base0) < 1, "base não salta na leitura nova");
  assert.ok(blend.current.deck.coverage < 0.3, "cobertura fecha aos poucos");
});

test("teto das nuvens: acima dele o céu abre, mesmo na maior tempestade (60 mil pés)", async () => {
  const { cloudCeilingM, aboveCloudK, MAX_CLOUD_TOP_M, deriveCloudState } = await import("../cloudModel");
  const base = { cloud: 1, precip: 45, snow: 0, code: 95, thunder: true, windMs: 37, windDir: 120, humidity: 95, tempC: 27, visM: 1800 };
  // furacão simulado: topo explícito 11 km manda
  const hurricane = deriveCloudState({ ...base, cloudKind: "cb", cloudBaseM: 350, cloudTopM: 11000 });
  assert.equal(cloudCeilingM(hurricane, 11000), 11000);
  // tempestade real (sem topo explícito): CB sobe base + ~5,2 km e para aí
  const storm = deriveCloudState({ ...base, cloud: 0.9 });
  const stormTop = cloudCeilingM(storm);
  assert.ok(stormTop <= storm.baseM + 5200 && stormTop > 3000, `teto da tempestade ${stormTop}`);
  // nem topo explícito absurdo passa do teto absoluto
  assert.equal(cloudCeilingM(hurricane, 30000), MAX_CLOUD_TOP_M);
  // 60 mil pés ≈ 18.288 m: bem acima de qualquer teto -> céu totalmente aberto
  assert.equal(aboveCloudK(18288, MAX_CLOUD_TOP_M), 1);
  assert.equal(aboveCloudK(18288, 11000), 1);
  // dentro/abaixo da camada o cinza continua valendo; furar o topo é suave
  assert.equal(aboveCloudK(500, 11000), 0);
  const mid = aboveCloudK(11000, 11000);
  assert.ok(mid > 0 && mid < 1, "transição ao furar o topo");
  assert.equal(aboveCloudK(12000, 11000), 1);
});
