// Base mundial OurAirports: parse, filtros, cabeceira sintetizada e
// busca por proximidade (streaming — cliente nunca baixa o mundo).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAirportIndex, nearbyAirports, parseCsv } from "../../lib/airportData";

const AIRPORTS = [
  "id,ident,type,name,latitude_deg,longitude_deg,elevation_ft,iso_country,municipality,gps_code,iata_code,local_code",
  '1,SBRJ,medium_airport,"Santos Dumont, Rio",-22.910397,-43.16282,11,BR,Rio de Janeiro,SBRJ,SDU,',
  "2,XXXX,closed,Fechado,-22.9,-43.1,10,BR,Rio,,,",
  "3,HELI,heliport,Heliporto,-22.9,-43.16,10,BR,Rio,,,",
  "4,SBXX,small_airport,Campo Sem Cabeceira,-23.0,-43.5,100,BR,Interior,SBXX,,",
].join("\n");

const RUNWAYS = [
  "id,airport_ref,airport_ident,length_ft,width_ft,surface,lighted,closed,le_ident,le_latitude_deg,le_longitude_deg,he_ident,he_latitude_deg,he_longitude_deg,le_heading_degT",
  "1,1,SBRJ,4341,138,ASP,1,0,02R,-22.916389,-43.1625,20L,-22.904722,-43.163333,",
  "2,2,XXXX,3000,100,ASP,0,0,09,-22.9,-43.11,27,-22.9,-43.09,",
  "3,4,SBXX,3281,98,GRS,0,0,18,,,36,,,180",
  "4,1,SBRJ,2000,75,ASP,0,1,02L,-22.915,-43.163,20R,-22.905,-43.164,",
].join("\n");

test("parseCsv respeita aspas com vírgula", () => {
  const rows = parseCsv(AIRPORTS);
  assert.equal(rows[0].name, "Santos Dumont, Rio");
});

test("índice filtra fechado/heliporto/pista fechada e sintetiza cabeceira", () => {
  const idx = buildAirportIndex(AIRPORTS, RUNWAYS);
  assert.equal(idx.sourceAirports, 4);
  assert.equal(idx.indexedAirports, 2); // SBRJ + SBXX
  const sbrj = idx.airports.find((a) => a.ident === "SBRJ")!;
  assert.equal(sbrj.runways.length, 1); // a fechada ficou fora
  assert.equal(sbrj.runways[0].le, "02R");
  const sbxx = idx.airports.find((a) => a.ident === "SBXX")!;
  const r = sbxx.runways[0];
  assert.ok(Math.abs(r.lengthM - 1000) < 2);
  // rumo 180: cabeceira 18 ao norte do centro, 36 ao sul
  assert.ok(r.leLat > sbxx.lat && r.heLat < sbxx.lat);
});

test("nearbyAirports ordena por distância e respeita raio/teto", () => {
  const idx = buildAirportIndex(AIRPORTS, RUNWAYS);
  const near = nearbyAirports(idx, -22.91, -43.16, 50, 10);
  assert.equal(near[0].ident, "SBRJ");
  assert.ok(near[0].distKm < 1);
  assert.equal(nearbyAirports(idx, -22.91, -43.16, 50, 1).length, 1);
  assert.equal(nearbyAirports(idx, 0, 0, 50, 10).length, 0);
});
