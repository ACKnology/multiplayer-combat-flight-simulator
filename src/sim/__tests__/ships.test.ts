// Navios AIS real + sintético: parse/dedupe por MMSI, classificação,
// extrapolação e seleção real×sintético (regra do Chris 02/01/2027).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bboxAround, classifyShipType, extrapolateShip, mergeRealSynthetic,
  parseOpenWatersShips, syntheticPortShips, PORTS, type ShipContact,
} from "../../lib/shipData";

const GEOJSON = {
  type: "FeatureCollection",
  attribution: { udp: "Open Waters AIS (https://openwaters.io/ais/)" },
  features: [
    {
      type: "Feature", id: 710033540,
      geometry: { type: "Point", coordinates: [-43.14, -23.03] },
      properties: {
        mmsi: 710033540, kind: "vessel", name: "CMA CGM SANTOS", type: 74,
        cog: 182.2, sog: 0.2, heading: 237, nav_status: 1,
        length: 228, beam: 37, position_at: "2027-01-02T05:28:17Z",
      },
    },
    {
      // mesmo MMSI, posição mais nova: vence, sem duplicar
      type: "Feature", id: 710033540,
      geometry: { type: "Point", coordinates: [-43.15, -23.04] },
      properties: {
        mmsi: 710033540, kind: "vessel", name: "CMA CGM SANTOS", type: 74,
        cog: 180, sog: 8, heading: 181, nav_status: 0,
        length: 228, beam: 37, position_at: "2027-01-02T05:29:17Z",
      },
    },
    {
      // auxílio à navegação não é navio
      type: "Feature", id: 997100001,
      geometry: { type: "Point", coordinates: [-43.1, -22.95] },
      properties: { mmsi: 997100001, kind: "aton", name: "BOIA", position_at: "2027-01-02T05:29:00Z" },
    },
    {
      // sem nome/tipo/dimensões: nome pelo MMSI, tamanho típico
      type: "Feature", id: 538012956,
      geometry: { type: "Point", coordinates: [-43.15, -23.26] },
      properties: { mmsi: 538012956, kind: "vessel", sog: 1, position_at: "2027-01-02T05:21:30Z" },
    },
  ],
};

test("parse Open Waters: dedupe por MMSI (mais novo vence), fora aton", () => {
  const ships = parseOpenWatersShips(GEOJSON);
  assert.equal(ships.length, 2);
  const cma = ships.find((s) => s.mmsi === 710033540)!;
  assert.equal(cma.lat, -23.04);
  assert.equal(cma.kind, "cargo");
  assert.equal(cma.lengthM, 228);
  assert.equal(cma.real, true);
  const anon = ships.find((s) => s.mmsi === 538012956)!;
  assert.equal(anon.name, "MMSI 538012956");
  assert.ok(anon.lengthM > 0 && anon.beamM > 0);
});

test("classificação ITU por família visual", () => {
  assert.equal(classifyShipType(70), "cargo");
  assert.equal(classifyShipType(85), "tanker");
  assert.equal(classifyShipType(60), "passenger");
  assert.equal(classifyShipType(30), "fishing");
  assert.equal(classifyShipType(52), "tug");
  assert.equal(classifyShipType(36), "sailing");
  assert.equal(classifyShipType(37), "pleasure");
  assert.equal(classifyShipType(0), "other");
});

const base: ShipContact = {
  id: "ais-1", mmsi: 1, name: "TESTE", typeCode: 70, kind: "cargo",
  lat: -23, lon: -43, headingDeg: 90, cogDeg: 90, sogKt: 10,
  navStatus: 0, lengthM: 180, beamM: 28, real: true, positionAtMs: 1_000_000,
};

test("extrapolação: andando segue COG/SOG; ancorado fica", () => {
  const moved = extrapolateShip(base, base.positionAtMs + 60_000);
  assert.ok(moved.lon > base.lon); // rumo 90 = leste
  assert.ok(Math.abs(moved.lat - base.lat) < 0.001);
  const anchored = extrapolateShip({ ...base, navStatus: 1 }, base.positionAtMs + 3600_000);
  assert.equal(anchored.lat, base.lat);
  assert.equal(anchored.lon, base.lon);
  // teto de 30 min: posição de 2h atrás não anda 2h
  const capped = extrapolateShip(base, base.positionAtMs + 2 * 3600_000);
  const halfHour = extrapolateShip(base, base.positionAtMs + 30 * 60_000);
  assert.equal(capped.lon, halfHour.lon);
});

test("bbox ao redor cruza o antimeridiano em duas caixas", () => {
  assert.equal(bboxAround(-23, -43, 150).length, 1);
  const boxes = bboxAround(-17, 179.5, 150);
  assert.equal(boxes.length, 2);
  assert.ok(boxes.every((b) => b[1] >= -180 && b[3] <= 180));
});

test("sintético de porto: determinístico, identificado, ancorado + canal", () => {
  const rio = PORTS.find((p) => p.name === "Rio de Janeiro")!;
  const a = syntheticPortShips(rio, 1_700_000_000_000);
  const b = syntheticPortShips(rio, 1_700_000_000_000);
  assert.deepEqual(a, b);
  assert.equal(a.length, rio.traffic);
  assert.ok(a.every((s) => !s.real && s.name.startsWith("SIM ")));
  assert.ok(a.some((s) => s.navStatus === 1 && s.sogKt === 0));
  assert.ok(a.some((s) => s.sogKt >= 8));
});

test("seleção: cobertura real dispensa sintético; sem AIS, porto assume", () => {
  const now = Date.now();
  const realMany: ShipContact[] = [0, 1, 2, 3].map((i) => ({
    ...base, id: `ais-${i}`, mmsi: i, lat: -22.95 - i * 0.05, lon: -43.15, positionAtMs: now,
  }));
  const withReal = mergeRealSynthetic(realMany, -22.91, -43.16, 150, 60, now);
  assert.ok(withReal.length >= 3 && withReal.every((s) => s.real));
  const noReal = mergeRealSynthetic([], -22.91, -43.16, 150, 60, now);
  assert.ok(noReal.length > 0 && noReal.every((s) => !s.real));
  // oceano aberto longe de porto e sem AIS: vazio, honesto
  const openOcean = mergeRealSynthetic([], -30, -20, 150, 60, now);
  assert.equal(openOcean.length, 0);
});
