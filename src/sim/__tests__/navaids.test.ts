// Radiofaróis OurAirports: parse, filtros, frequência legível,
// busca por proximidade e densidade por zoom da camada do mapa.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildNavaidIndex, formatNavaidFreq, navaidsForZoom, nearbyNavaids,
} from "../../lib/navaidData";

const NAVAIDS = [
  "id,filename,ident,name,type,frequency_khz,latitude_deg,longitude_deg,elevation_ft,iso_country,dme_frequency_khz,dme_channel,dme_latitude_deg,dme_longitude_deg,dme_elevation_ft,slaved_variation_deg,magnetic_variation_deg,usage_type,power,associated_airport",
  "1,Rio_VOR-DME_BR,RYO,Rio de Janeiro,VOR-DME,115300,-22.82,-43.25,30,BR,115300,102X,,,,,,BOTH,HIGH,SBGL",
  "2,SantosDumont_NDB_BR,SDU,Santos Dumont,NDB,373,-22.91,-43.16,11,BR,,,,,,,,TERM,LOW,SBRJ",
  "3,Longe_VORTAC_BR,LGE,Longe,VORTAC,113100,-15.87,-47.92,3497,BR,113100,80X,,,,,,HI,HIGH,SBBR",
  "4,Quebrado_ILS_BR,ILS,Quebrado,ILS,110300,-22.9,-43.2,10,BR,,,,,,,,,,SBRJ",
  "5,SemCoord_VOR_BR,SCD,Sem Coordenada,VOR,112000,,,10,BR,,,,,,,,,,",
].join("\n");

test("índice filtra tipo fora da fonte (ILS) e sem coordenadas", () => {
  const idx = buildNavaidIndex(NAVAIDS);
  assert.equal(idx.sourceNavaids, 5);
  assert.equal(idx.indexedNavaids, 3);
  assert.equal(idx.byType["VOR-DME"], 1);
  assert.equal(idx.byType.NDB, 1);
  const ryo = idx.navaids.find((n) => n.ident === "RYO")!;
  assert.equal(ryo.associatedAirport, "SBGL");
  assert.equal(ryo.dmeChannel, "102X");
});

test("frequência legível: VHF em MHz, NDB em kHz, vazia é travessão", () => {
  assert.equal(formatNavaidFreq({ type: "VOR-DME", frequencyKhz: 115300 }), "115.30 MHz");
  assert.equal(formatNavaidFreq({ type: "VORTAC", frequencyKhz: 113100 }), "113.10 MHz");
  assert.equal(formatNavaidFreq({ type: "NDB", frequencyKhz: 373 }), "373 kHz");
  assert.equal(formatNavaidFreq({ type: "NDB-DME", frequencyKhz: 530 }), "530 kHz");
  assert.equal(formatNavaidFreq({ type: "VOR", frequencyKhz: 0 }), "—");
});

test("nearbyNavaids ordena por distância e respeita raio/teto", () => {
  const idx = buildNavaidIndex(NAVAIDS);
  const near = nearbyNavaids(idx, -22.91, -43.16, 50, 10);
  assert.equal(near[0].ident, "SDU");
  assert.ok(near[0].distKm < 1);
  assert.equal(nearbyNavaids(idx, -22.91, -43.16, 50, 1).length, 1);
  assert.equal(nearbyNavaids(idx, 0, 0, 50, 10).length, 0);
});

test("densidade por zoom: longe só VOR de rota, perto tudo", () => {
  const idx = buildNavaidIndex(NAVAIDS);
  const all = nearbyNavaids(idx, -22.91, -43.16, 2000, 10);
  const far = navaidsForZoom(all, 7).map((n) => n.ident);
  assert.deepEqual(far.sort(), ["LGE", "RYO"]); // NDB fora no zoom longe
  const mid = navaidsForZoom(all, 9).map((n) => n.ident);
  assert.ok(!mid.includes("SDU")); // NDB LOW só aparece aproximando
  const near = navaidsForZoom(all, 12).map((n) => n.ident);
  assert.equal(near.length, 3);
  assert.equal(navaidsForZoom(all, 12, 2).length, 2); // teto corta os longe
});
