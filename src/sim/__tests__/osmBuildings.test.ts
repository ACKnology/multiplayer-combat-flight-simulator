// Testes dos prédios destrutíveis do OSM (Frente 4 item 1 — etapa 6):
// parse do Overpass, altura real/estimada determinística, HP pela
// massa, estados, células, LOD por distância/altitude, simplificação
// de pegada e cápsulas de colisão da seção real.
// Executar junto dos demais testes puros (node:test), ex.:
//   node --test src/sim/__tests__/osmBuildings.test.ts (loader TS)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OSM_HIDE_AGL_M, OSM_SHOW_AGL_M, buildingCapsules, buildingHp,
  buildingState, cellBbox, cellOf, estimateHeightM, hash01,
  localRingMetrics, lodVisibleByAltitude, overpassQuery,
  parseOverpassBuildings, ringAreaCentroid, selectLod, simplifyRing,
  wallColor, type OsmFootprint,
} from "../osmBuildings";
import { segmentVsVolumes } from "../collisionVolumes";

// pegada retangular ~40×25 m no Rio (lat/lon reais de exemplo)
const ringRio = [
  { lat: -22.90680, lon: -43.17290 }, { lat: -22.90680, lon: -43.17251 },
  { lat: -22.90703, lon: -43.17251 }, { lat: -22.90703, lon: -43.17290 },
  { lat: -22.90680, lon: -43.17290 },
];

test("parse do Overpass: way válida, fechamento, filtros e lixo", () => {
  const json = {
    elements: [
      { type: "way", id: 111, geometry: ringRio, tags: { building: "commercial", height: "49", name: "Torre X" } },
      { type: "way", id: 111, geometry: ringRio, tags: { building: "yes" } }, // duplicado
      { type: "way", id: 222, geometry: ringRio, tags: { building: "no" } },
      { type: "way", id: 333, geometry: ringRio.slice(0, 3), tags: { building: "yes" } },
      { type: "node", id: 444, lat: 0, lon: 0, tags: { building: "yes" } },
      { type: "way", id: 555, geometry: [
        { lat: 0, lon: 0 }, { lat: 0, lon: 0.00003 }, { lat: 0.00003, lon: 0.00003 },
        { lat: 0.00003, lon: 0 }, { lat: 0, lon: 0 },
      ], tags: { building: "shed" } }, // ~11 m²: abaixo do mínimo
      null, { type: "way" },
    ],
  };
  const out = parseOverpassBuildings(json);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 111);
  assert.equal(out[0].ring.length, 4); // ponto repetido removido
  assert.equal(out[0].heightM, 49);
  assert.equal(out[0].heightFromTag, true);
  assert.equal(out[0].name, "Torre X");
  assert.deepEqual(parseOverpassBuildings(null), []);
  assert.deepEqual(parseOverpassBuildings({}), []);
  assert.deepEqual(parseOverpassBuildings({ elements: "x" }), []);
});

test("altura: height > levels > estimativa determinística por id", () => {
  assert.equal(estimateHeightM(1, "yes", 500, { height: "30 m" }).heightM, 30);
  assert.ok(Math.abs(estimateHeightM(1, "yes", 500, { height: "100 ft" }).heightM - 30.48) < 0.01);
  assert.equal(estimateHeightM(1, "yes", 500, { "building:levels": "10" }).heightM, 32.2);
  assert.equal(estimateHeightM(1, "yes", 500, { height: "abc", "building:levels": "4" }).fromTag, true);
  const a = estimateHeightM(987654, "apartments", 600, {});
  const b = estimateHeightM(987654, "apartments", 600, {});
  assert.equal(a.heightM, b.heightM); // mesma visita/cliente: mesma altura
  assert.equal(a.fromTag, false);
  // casa não vira torre; galpão enorme achata; pegada enxuta sobe
  assert.ok(estimateHeightM(42, "house", 120, {}).heightM < 7);
  const mall = estimateHeightM(42, "commercial", 9000, {}).heightM;
  const tower = estimateHeightM(42, "commercial", 300, {}).heightM;
  assert.ok(mall < tower, `mall=${mall} tower=${tower}`);
  assert.ok(estimateHeightM(7, "yes", 500, { height: "9999" }).heightM <= 420);
});

test("área/centróide do anel e HP pela massa", () => {
  const { areaM2, lat, lon } = ringAreaCentroid(ringRio.slice(0, 4));
  assert.ok(areaM2 > 900 && areaM2 < 1100, `area=${areaM2}`);
  assert.ok(Math.abs(lat + 22.906915) < 0.0002 && Math.abs(lon + 43.172705) < 0.0002);
  const casa = buildingHp(120, 4), bloco = buildingHp(800, 30), torre = buildingHp(900, 120);
  assert.ok(casa >= 45 && casa < bloco && bloco < torre && torre <= 1400,
    `casa=${casa} bloco=${bloco} torre=${torre}`);
  // calibração com os prédios existentes: edifício ~170, arranha-céu ~420
  assert.ok(bloco > 200 && bloco < 520, `bloco=${bloco}`);
});

test("máquina de estados íntegro/avariado/colapsado", () => {
  assert.equal(buildingState(1), "intacto");
  assert.equal(buildingState(0.55), "intacto");
  assert.equal(buildingState(0.54), "avariado");
  assert.equal(buildingState(0.01), "avariado");
  assert.equal(buildingState(0), "colapsado");
});

test("células: mesmo ponto mesma célula, bbox contém o ponto, query certa", () => {
  const a = cellOf(-22.9068, -43.1729), b = cellOf(-22.9068, -43.1729);
  assert.equal(a.key, b.key);
  const bb = cellBbox(-22.9068, -43.1729);
  assert.equal(bb.key, a.key);
  assert.ok(bb.south <= -22.9068 && -22.9068 < bb.north);
  assert.ok(bb.west <= -43.1729 && -43.1729 < bb.east);
  const q = overpassQuery(bb.south, bb.west, bb.north, bb.east);
  assert.match(q, /way\["building"\]\(/);
  assert.match(q, /out geom/);
  // célula vizinha ao norte tem outra chave
  assert.notEqual(cellOf(bb.north + 0.001, -43.1729).key, a.key);
});

test("LOD: raio, teto, torre longe ganha de casinha longe, determinístico", () => {
  const cands = [
    { id: 1, distM: 300, heightM: 10, areaM2: 400 },
    { id: 2, distM: 2400, heightM: 8, areaM2: 150 },
    { id: 3, distM: 2400, heightM: 120, areaM2: 900 },
    { id: 4, distM: 9000, heightM: 200, areaM2: 900 },
  ];
  const sel = selectLod(cands, 3200, 10);
  assert.deepEqual(sel.map((c) => c.id), [1, 3, 2]); // 4 fora do raio
  assert.deepEqual(selectLod(cands, 3200, 2).map((c) => c.id), [1, 3]); // teto
  assert.deepEqual(selectLod(cands, 3200, 10).map((c) => c.id), [1, 3, 2]); // estável
});

test("altitude com histerese: some subindo, volta descendo", () => {
  assert.equal(lodVisibleByAltitude(false, OSM_SHOW_AGL_M - 1), true);
  assert.equal(lodVisibleByAltitude(false, OSM_SHOW_AGL_M + 100), false);
  assert.equal(lodVisibleByAltitude(true, OSM_HIDE_AGL_M - 100), true);
  assert.equal(lodVisibleByAltitude(true, OSM_HIDE_AGL_M + 1), false);
});

test("simplificação limita vértices e métricas locais batem", () => {
  const circle = Array.from({ length: 90 }, (_, i) => {
    const a = (i / 90) * Math.PI * 2;
    return { x: Math.cos(a) * 30, z: Math.sin(a) * 30 };
  });
  const simp = simplifyRing(circle, 28);
  assert.ok(simp.length <= 28 && simp.length >= 12, `n=${simp.length}`);
  const m = localRingMetrics(simp);
  assert.ok(Math.abs(m.areaM2 - Math.PI * 900) < 260, `area=${m.areaM2}`);
  assert.ok(Math.hypot(m.centroid.x, m.centroid.z) < 2);
  const rect = [{ x: -20, z: -10 }, { x: 20, z: -10 }, { x: 20, z: 10 }, { x: -20, z: 10 }];
  const rm = localRingMetrics(rect);
  assert.equal(rm.areaM2, 800);
  assert.equal(rm.halfX, 20); assert.equal(rm.halfZ, 10);
});

test("cápsulas da pegada: tiro na seção acerta, ao lado da quina não", () => {
  // prédio em L: caixa envolvente cobriria o vazio do L; cápsulas não
  const L = [
    { x: -20, z: -20 }, { x: 20, z: -20 }, { x: 20, z: 0 },
    { x: 0, z: 0 }, { x: 0, z: 20 }, { x: -20, z: 20 },
  ];
  const m = localRingMetrics(L);
  const vols = buildingCapsules(L, m.centroid, 40);
  assert.ok(vols.length >= 4 && vols.every((v) => v.part === "building"));
  const pose = { pos: { x: m.centroid.x, y: 20, z: m.centroid.z }, quat: { x: 0, y: 0, z: 0, w: 1 } };
  // tiro horizontal atravessando a perna inferior do L (z=-10)
  const hit = segmentVsVolumes({ x: -60, y: 20, z: -10 }, { x: 60, y: 20, z: -10 }, vols, pose, 0.6);
  assert.ok(hit && hit.part === "building", "deveria acertar a seção");
  // tiro pelo vazio do L (x=12, z=12): dentro da caixa, fora da pegada
  const miss = segmentVsVolumes({ x: 12, y: 20, z: 40 }, { x: 12, y: 20, z: 4 }, vols, pose, 0.6);
  assert.equal(miss, null);
  // tiro acima do teto não acerta
  const over = segmentVsVolumes({ x: -60, y: 55, z: -10 }, { x: 60, y: 55, z: -10 }, vols, pose, 0.6);
  assert.equal(over, null);
});

test("hash e cor de parede determinísticos", () => {
  assert.equal(hash01(12345, 7), hash01(12345, 7));
  assert.notEqual(hash01(12345, 7), hash01(12346, 7));
  assert.ok(hash01(999) >= 0 && hash01(999) < 1);
  assert.deepEqual(wallColor(555, "residential"), wallColor(555, "residential"));
  const fp: OsmFootprint = {
    id: 1, ring: ringRio.slice(0, 4), heightM: 20, heightFromTag: false,
    kind: "yes", name: "",
  };
  assert.equal(fp.heightM, 20);
});

test("cobertura do aeroporto: reserva só some com terminal+hangares OSM de verdade", async () => {
  const { airportDetailCoverage } = await import("../osmBuildings");
  const b = (kind: string, name: string, areaM2: number, detail = true, alive = true) =>
    ({ kind, name, areaM2, detail, alive });
  // regressão: 2 prédios quaisquer da área NÃO escondem a reserva
  assert.equal(airportDetailCoverage([b("yes", "", 900), b("commercial", "Loja", 1500)]).ready, false);
  // terminal sozinho também não (hangares continuariam sumidos)
  assert.equal(airportDetailCoverage([b("transportation", "Terminal", 6000)]).ready, false);
  // terminal + 2 hangares: cobertura real, reserva pode sumir
  assert.equal(airportDetailCoverage([
    b("transportation", "Terminal de Passageiros", 6000),
    b("hangar", "Hangar 1", 2400), b("hangar", "Hangar 2", 2400),
  ]).ready, true);
  // prédio destruído/fora da área detalhada não conta
  assert.equal(airportDetailCoverage([
    b("transportation", "Terminal", 6000, true, false),
    b("hangar", "Hangar 1", 2400), b("hangar", "Hangar 2", 2400, false),
  ]).ready, false);
});
