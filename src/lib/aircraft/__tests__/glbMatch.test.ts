import assert from "node:assert/strict";
import { matchGlb, parseModelText, proceduralForType } from "../glbMatch";
const cat = [
  { aircraftId: "b737", name: "Boeing 737-800", wingspan: 35.8 },
  { aircraftId: "custom-airbus-a319-latam", name: "Airbus A319 LATAM", wingspan: 34.1 },
  { aircraftId: "custom-airbus-a320-azul", name: "Airbus A320neo Azul", wingspan: 35.8 },
  { aircraftId: "custom-embraer-e195-e2-azul", name: "Embraer E195-E2 Azul", wingspan: 35.1 },
  { aircraftId: "custom-boeing-737-max-8-gol", name: "Boeing 737 MAX 8 Gol", wingspan: 35.9 },
  { aircraftId: "c172", name: "Cessna 172 Skyhawk", wingspan: 11 },
];
// A319 usa o A319, nunca o B737 havendo Airbus
let m = matchGlb(cat, { icaoType: "A319", proceduralSpec: "b737", operator: "LATAM Brasil", liveryId: "latam" });
assert.equal(m?.candidate.aircraftId, "custom-airbus-a319-latam"); assert.equal(m?.exact, true);
// B38M casa o MAX 8 pelo nome, pintura Gol
m = matchGlb(cat, { icaoType: "B38M", proceduralSpec: "b737", operator: "Gol Linhas Aéreas", liveryId: "gol" });
assert.equal(m?.candidate.aircraftId, "custom-boeing-737-max-8-gol"); assert.equal(m?.exact, true);
// E195 (E1) sem exato: família E-Jet (E195-E2) como aproximação indicada
m = matchGlb(cat, { icaoType: "E195", proceduralSpec: "b737", operator: "Azul Linhas Aéreas", liveryId: "azul" });
assert.equal(m?.candidate.aircraftId, "custom-embraer-e195-e2-azul"); assert.equal(m?.approximation, true);
// A321 sem exato: A320 da família, não B737
m = matchGlb(cat, { icaoType: "A321", proceduralSpec: "b737" });
assert.ok(m?.candidate.aircraftId.includes("airbus")); assert.equal(m?.approximation, true);
// descrição resolve sem código ICAO
m = matchGlb(cat, { description: "BOEING 737-8 MAX", proceduralSpec: "b737" });
assert.equal(m?.candidate.aircraftId, "custom-boeing-737-max-8-gol");
// sem catálogo compatível: null (procedural placeholder)
assert.equal(matchGlb([], { icaoType: "A319" }), null);
assert.equal(parseModelText("custom-embraer-e195-e2-azul").icao, "E295");
assert.deepEqual(proceduralForType("E75L"), { spec: "b737", scale: 0.87 });
console.log("glbMatch ok");
