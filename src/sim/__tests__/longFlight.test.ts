// Testes do voo longo (Frente 10): wrap de longitude/tile no
// antimeridiano, GeoFrame reancorável (escala por latitude sem mover
// coordenadas), origem flutuante de render e destino no catálogo.
// Executar: node scripts/test-flight.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GeoFrame, ElevationCache, merc, unmerc, tileOf, tileUrls,
  normalizeLon, lonDeltaDeg, wrapTileX, clampTileY, mercDeltaX, scaleForLat,
} from "../geo";
import {
  shouldReanchor, renderShiftFor, greatCircleM, longFlightSummary,
  RENDER_SHIFT_MIN_M, RENDER_SHIFT_GRID_M,
} from "../longFlight";
import { AIRPORTS, airportByIcao } from "../airports";
import { weatherCellKey } from "../atmosphere";

const RIO = { lat: -22.81, lon: -43.250557 }; // SBGL
const HANEDA = { lat: 35.549678, lon: 139.786958 }; // RJTT

test("normalizeLon: extremos e múltiplas voltas caem em [-180, 180)", () => {
  assert.equal(normalizeLon(0), 0);
  assert.ok(Math.abs(normalizeLon(179.999) - 179.999) < 1e-9);
  assert.equal(normalizeLon(180), -180);
  assert.equal(normalizeLon(-180), -180);
  assert.equal(normalizeLon(190), -170);
  assert.equal(normalizeLon(-190), 170);
  assert.equal(normalizeLon(540), -180);
  assert.ok(Math.abs(normalizeLon(-540) + 180) < 1e-9);
  assert.ok(Math.abs(normalizeLon(360 * 1000 + 45) - 45) < 1e-9);
  assert.ok(Math.abs(normalizeLon(-360 * 1000 - 45) + 45) < 1e-9);
});

test("lonDeltaDeg: pelo caminho curto através do antimeridiano", () => {
  assert.ok(Math.abs(lonDeltaDeg(179, -179) - 2) < 1e-9);
  assert.ok(Math.abs(lonDeltaDeg(-179, 179) + 2) < 1e-9);
  assert.ok(Math.abs(lonDeltaDeg(RIO.lon, HANEDA.lon) + 176.96) < 0.1); // oeste, pelo Pacífico
});

test("merc/unmerc: longitude fora do intervalo é a mesma cópia do mundo", () => {
  assert.deepEqual(merc(35.5, 139.8), merc(35.5, 139.8 + 360));
  assert.deepEqual(merc(-22.8, -43.25), merc(-22.8, -43.25 - 720));
  const [lat, lon] = unmerc(1.4, 0.4); // mx desenrolado além do antimeridiano
  assert.ok(lon >= -180 && lon < 180);
  assert.ok(Math.abs(lon - (0.4 * 360 - 180)) < 1e-9);
  assert.ok(lat > 0);
});

test("wrapTileX/clampTileY/tileOf: índices sempre buscáveis", () => {
  assert.equal(wrapTileX(-1, 15), 32767);
  assert.equal(wrapTileX(32768, 15), 0);
  assert.equal(wrapTileX(32768 + 5, 15), 5);
  assert.equal(wrapTileX(-32769, 15), 32767);
  assert.equal(clampTileY(-3, 10), 0);
  assert.equal(clampTileY(5000, 10), 1023);
  for (const lon of [-180, -179.999, 179.999, 180, 540, -540]) {
    const t = tileOf(0, lon, 12);
    assert.ok(t.x >= 0 && t.x < 4096, `lon ${lon} -> x ${t.x}`);
    assert.ok(t.y >= 0 && t.y < 4096);
  }
  const pole = tileOf(89, 0, 10);
  assert.ok(pole.y >= 0 && pole.y < 1024);
});

test("tileUrls: tile desenrolado além do antimeridiano busca o tile real", () => {
  for (const x of [-2, -1, 32768, 32769, 65536 + 3]) {
    for (const url of tileUrls("esri", 15, x, 16000)) {
      assert.ok(!/\/-?\d{6,}(\/|$)/.test(url.replace("32767", "")), url);
    }
    const proxy = tileUrls("osm", 15, x, -1)[1];
    const parts = proxy.split("/").map(Number);
    const px = parts[parts.length - 2], py = parts[parts.length - 1];
    assert.ok(px >= 0 && px < 32768 && py >= 0 && py < 32768, proxy);
  }
  assert.ok(tileUrls("terrarium", 12, 4096, 2000)[0].includes("/12/0/2000"));
  assert.ok(tileUrls("blackmarble", 8, 256, 128)[0].endsWith("/8/128/0.png"));
});

test("mercDeltaX: cópia mais perto, sem salto de uma volta ao mundo", () => {
  assert.ok(Math.abs(mercDeltaX(0.01, 0.99) - 0.02) < 1e-9);
  assert.ok(Math.abs(mercDeltaX(0.99, 0.01) + 0.02) < 1e-9);
  assert.ok(Math.abs(mercDeltaX(2.01, 0.99) - 0.02) < 1e-9);
});

test("ElevationCache: amostra e chave com wrap além do antimeridiano", () => {
  const cache = new ElevationCache();
  const data = new Float32Array(65536).fill(123);
  // injeta o tile real z12 x=4095 (borda leste) como se tivesse baixado
  const store = (cache as unknown as { data: Map<string, Float32Array> }).data;
  store.set("12/4095/2000", data); // borda leste (antes do antimeridiano)
  store.set("12/0/2000", data); // borda oeste (depois do antimeridiano)
  assert.ok(cache.has(12, 4095, 2000));
  assert.ok(cache.has(12, -1, 2000)); // desenrolado p/ oeste = mesmo tile
  assert.ok(cache.settled(12, 8191, 2000)); // desenrolado p/ leste idem
  // mx desenrolado > 1 (já cruzou): amostra o tile com wrap, sem null
  const e = cache.sample(1 + 0.5 / 4096, 2000.5 / 4096);
  assert.ok(e !== null && Math.abs(e - 123) < 1);
  const e2 = cache.sample(-0.5 / 4096, 2000.5 / 4096);
  assert.ok(e2 !== null && Math.abs(e2 - 123) < 1);
});

test("GeoFrame clássico perto da origem: ida e volta exatas", () => {
  const f = new GeoFrame(RIO.lat, RIO.lon);
  const w = f.toWorld(RIO.lat, RIO.lon);
  assert.ok(Math.hypot(w.x, w.z) < 1e-6);
  const [lat, lon] = f.toLatLon(10000, -5000);
  const back = f.toWorld(lat, lon);
  assert.ok(Math.hypot(back.x - 10000, back.z + 5000) < 1e-3);
  assert.equal(f.reanchored, false);
});

test("escala fixa Rio→Tóquio erra ~12%; reancorar corrige sem mover o ponto", () => {
  const f = new GeoFrame(RIO.lat, RIO.lon);
  const errBefore = f.scaleErrorAt(HANEDA.lat);
  assert.ok(errBefore > 0.1 && errBefore < 0.15, `erro ${errBefore}`);
  // aeronave "chega" a Haneda nas coordenadas de mundo do mapeamento fixo
  const w = f.toWorld(HANEDA.lat, HANEDA.lon);
  const [latBefore, lonBefore] = f.toLatLon(w.x, w.z);
  f.reanchorAt(w.x, w.z);
  const [latAfter, lonAfter] = f.toLatLon(w.x, w.z);
  assert.ok(Math.abs(latAfter - latBefore) < 1e-9);
  assert.ok(Math.abs(lonDeltaDeg(lonBefore, lonAfter)) < 1e-9);
  assert.ok(Math.abs(f.scaleErrorAt(HANEDA.lat)) < 1e-9);
  assert.equal(f.anchorX, w.x);
  assert.equal(f.anchorZ, w.z);
  // pista 34L/16R (3.000 m publicados) volta ao tamanho real no mundo
  const rjtt = airportByIcao("RJTT");
  const rwy = rjtt.runways[1];
  const a = f.toWorld(rwy.le.lat, rwy.le.lon), b = f.toWorld(rwy.he.lat, rwy.he.lon);
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  assert.ok(Math.abs(len / rwy.lengthM - 1) < 0.03, `pista ${len} m vs ${rwy.lengthM}`);
  // reset de respawn restaura o mapeamento original exato
  f.resetToOrigin();
  assert.equal(f.anchorX, 0);
  assert.equal(f.S, scaleForLat(RIO.lat));
  assert.equal(f.reanchored, false);
});

test("rota Rio→Haneda pelo Pacífico: continuidade, wrap e reancoragens", () => {
  const f = new GeoFrame(RIO.lat, RIO.lon);
  // pontos ao longo do grande círculo (slerp), ~185 km por passo
  const D2R = Math.PI / 180;
  const vec = (lat: number, lon: number) => [
    Math.cos(lat * D2R) * Math.cos(lon * D2R),
    Math.cos(lat * D2R) * Math.sin(lon * D2R),
    Math.sin(lat * D2R),
  ] as const;
  const A = vec(RIO.lat, RIO.lon), B = vec(HANEDA.lat, HANEDA.lon);
  const omega = Math.acos(Math.min(1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2]));
  const steps = 100;
  let prev = f.toWorld(RIO.lat, RIO.lon);
  let crossedAntimeridian = false;
  let prevLon = RIO.lon;
  let maxStep = 0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const k0 = Math.sin((1 - t) * omega) / Math.sin(omega);
    const k1 = Math.sin(t * omega) / Math.sin(omega);
    const x = k0 * A[0] + k1 * B[0], y = k0 * A[1] + k1 * B[1], z = k0 * A[2] + k1 * B[2];
    const lat = Math.atan2(z, Math.hypot(x, y)) / D2R;
    const lon = Math.atan2(y, x) / D2R;
    assert.ok(lon >= -180 && lon < 180);
    if (Math.abs(lon - prevLon) > 180) crossedAntimeridian = true;
    prevLon = lon;
    // aeronave voa em coordenadas de mundo contínuas rumo ao ponto
    // geográfico: o alvo no mundo nunca salta uma volta ao planeta
    const w = f.toWorld(lat, lon);
    const step = Math.hypot(w.x - prev.x, w.z - prev.z);
    maxStep = Math.max(maxStep, step);
    assert.ok(step < 400_000, `salto de ${Math.round(step / 1000)} km no passo ${i}`);
    prev = w;
    // tiles ao redor sempre buscáveis, mesmo com mx desenrolado
    const [mx] = f.toMerc(w.x, w.z);
    const tx = Math.floor(mx * 32768);
    const proxy = tileUrls("esri", 15, tx, 16000)[1];
    const px = Number(proxy.split("/").slice(-2)[0]);
    assert.ok(px >= 0 && px < 32768, proxy);
    // reancora como o motor faria
    if (shouldReanchor({
      scaleErr: f.scaleErrorAt(lat),
      distFromAnchorM: Math.hypot(w.x - f.anchorX, w.z - f.anchorZ),
    })) {
      f.reanchorAt(w.x, w.z);
      assert.ok(Math.abs(f.scaleErrorAt(lat)) < 1e-9);
    }
  }
  assert.ok(crossedAntimeridian, "a rota tinha que cruzar o antimeridiano");
  assert.ok(f.reanchors >= 3, `reancoragens: ${f.reanchors}`);
  // chegada: Haneda no mundo está onde a aeronave está (sem salto final)
  const dest = f.toWorld(HANEDA.lat, HANEDA.lon);
  assert.ok(Math.hypot(dest.x - prev.x, dest.z - prev.z) < 1000);
  const [latEnd, lonEnd] = f.toLatLon(prev.x, prev.z);
  assert.ok(Math.abs(latEnd - HANEDA.lat) < 0.01);
  assert.ok(Math.abs(lonDeltaDeg(lonEnd, HANEDA.lon)) < 0.01);
});

test("shouldReanchor: limiares de escala e distância", () => {
  assert.equal(shouldReanchor({ scaleErr: 0, distFromAnchorM: 0 }), false);
  assert.equal(shouldReanchor({ scaleErr: 0.029, distFromAnchorM: 100_000 }), false);
  assert.equal(shouldReanchor({ scaleErr: 0.03, distFromAnchorM: 0 }), true);
  assert.equal(shouldReanchor({ scaleErr: -0.05, distFromAnchorM: 0 }), true);
  assert.equal(shouldReanchor({ scaleErr: 0, distFromAnchorM: 900_000 }), true);
  assert.equal(shouldReanchor({ scaleErr: NaN, distFromAnchorM: 0 }), false);
});

test("renderShiftFor: zero no voo local, grade longe da origem", () => {
  assert.deepEqual(renderShiftFor(0, 0), { x: 0, z: 0 });
  assert.deepEqual(renderShiftFor(RENDER_SHIFT_MIN_M - 1, -20000), { x: 0, z: 0 });
  const s = renderShiftFor(-8_000_000, 3_500_000); // ordem de grandeza Rio→Tóquio
  assert.equal(Math.abs(s.x % RENDER_SHIFT_GRID_M), 0);
  assert.equal(Math.abs(s.z % RENDER_SHIFT_GRID_M), 0);
  // câmera em espaço de render volta p/ perto do zero da GPU
  assert.ok(Math.abs(-8_000_000 - s.x) <= RENDER_SHIFT_GRID_M / 2);
  assert.ok(Math.abs(3_500_000 - s.z) <= RENDER_SHIFT_GRID_M / 2);
  assert.deepEqual(renderShiftFor(NaN, 0), { x: 0, z: 0 });
});

test("greatCircleM: antimeridiano é vizinhança, Rio–Haneda ~18,5 mil km", () => {
  const hop = greatCircleM(0, 179.5, 0, -179.5);
  assert.ok(Math.abs(hop - 111_195) < 2000, `${hop}`);
  const rioTokyo = greatCircleM(RIO.lat, RIO.lon, HANEDA.lat, HANEDA.lon);
  assert.ok(rioTokyo > 18_000_000 && rioTokyo < 19_000_000, `${rioTokyo}`);
});

test("weatherCellKey: células vizinhas dos dois lados do antimeridiano", () => {
  assert.equal(weatherCellKey(10, 179.9), weatherCellKey(10, 179.9 - 360));
  assert.notEqual(weatherCellKey(10, 179.9), weatherCellKey(10, 0));
});

test("catálogo: Haneda RJTT completo e coerente", () => {
  const rjtt = airportByIcao("RJTT");
  assert.equal(rjtt.iata, "HND");
  assert.equal(rjtt.runways.length, 4);
  assert.ok(rjtt.runways.some((r) => r.le.ident === rjtt.active || r.he.ident === rjtt.active));
  for (const r of rjtt.runways) {
    const d = greatCircleM(r.le.lat, r.le.lon, r.he.lat, r.he.lon);
    assert.ok(Math.abs(d / r.lengthM - 1) < 0.05, `${r.le.ident}: ${d} vs ${r.lengthM}`);
  }
  assert.equal(new Set(AIRPORTS.map((a) => a.icao)).size, AIRPORTS.length);
});

test("longFlightSummary: legível e com longitude normalizada", () => {
  const txt = longFlightSummary({
    lat: 35.55, lon: 139.79 + 360, anchorLat: 35.5, scaleErr: 0.001,
    reanchors: 5, renderShiftM: 8_700_000, nearestIcao: "RJTT", nearestDistM: 42_000,
  });
  assert.ok(txt.includes("139.79°E"), txt);
  assert.ok(txt.includes("RJTT"), txt);
  assert.ok(txt.includes("5 reancoragens"), txt);
});
