// Testes puros: fase ADS-B, glide slope, sequência/cooldown, fila e voz.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AdsbTowerDirector, detectPhase, onGlideSlope,
  type AdsbTowerContact, type AdsbTowerContext,
} from "../adsbTower";
import { RadioQueue, RADIO_RATE, clampVoiceRate, pilotVoiceProfile, callsignHash } from "../radioQueue";
import { icaoCallsign, icaoSpeech } from "../phonetic";

const ELEV = 2461; // SBGR
const ctx: AdsbTowerContext = {
  towerName: "Guarulhos", runway: "10L", wind: "100°/08kt",
  appName: "Controle São Paulo", appFreq: "119.80", groundFreq: "121.70", elevFt: ELEV,
};
const contact = (o: Partial<AdsbTowerContact> = {}): AdsbTowerContact => ({
  hex: "abc123", callsign: "GLO1234", altFt: ELEV + 1500, gsKt: 150, vsFpm: -700,
  trackDeg: 100, onGround: false, distAirportKm: 8, bearingToAirportDeg: 100,
  runwayHeadingDeg: 100, wasAirborne: true, ageSec: 2, ...o,
});

// ---------------------------------------------------------------- fase
test("final: perto, baixo, descendo, rumo ao aeroporto", () => {
  assert.equal(detectPhase(contact(), ELEV), "final");
});
test("approach: mais longe/alto descendo em direção", () => {
  assert.equal(detectPhase(contact({ distAirportKm: 22, altFt: ELEV + 4500 }), ELEV), "approach");
});
test("sem inventar: afastando, alto demais, fix velho, parado no ar", () => {
  assert.equal(detectPhase(contact({ trackDeg: 280 }), ELEV), null); // rumo oposto, baixo descendo
  assert.equal(detectPhase(contact({ distAirportKm: 22, altFt: ELEV + 12000 }), ELEV), null);
  assert.equal(detectPhase(contact({ ageSec: 60 }), ELEV), null);
  assert.equal(detectPhase(contact({ gsKt: 20 }), ELEV), null);
  assert.equal(detectPhase(contact({ distAirportKm: 60 }), ELEV), null);
});
test("rollout/takeoff/climb detectáveis", () => {
  assert.equal(detectPhase(contact({ onGround: true, gsKt: 90, distAirportKm: 1.5, altFt: ELEV, vsFpm: 0 }), ELEV), "rollout");
  assert.equal(detectPhase(contact({ onGround: true, gsKt: 10, distAirportKm: 1.8, altFt: ELEV, vsFpm: 0, onRunway: true, wasAirborne: false }), ELEV), "takeoff");
  assert.equal(detectPhase(contact({ onGround: true, gsKt: 10, distAirportKm: 1.8, altFt: ELEV, vsFpm: 0, onRunway: false, wasAirborne: false }), ELEV), null); // táxi/pátio: não afirma
  assert.equal(detectPhase(contact({ altFt: ELEV + 1800, vsFpm: 1800, trackDeg: 280, distAirportKm: 6 }), ELEV), "climb");
});
test("histerese: aproximação não pisca na borda", () => {
  const edge = contact({ distAirportKm: 33, altFt: ELEV + 7000 });
  assert.equal(detectPhase(edge, ELEV, null), null);
  assert.equal(detectPhase(edge, ELEV, "approach"), "approach");
});

// ---------------------------------------------------------------- glide
test("glide slope só com alinhamento+descida+distância coerentes", () => {
  assert.equal(onGlideSlope(contact({ distAirportKm: 9, altFt: ELEV + 1550, vsFpm: -750 }), ELEV), true);
  assert.equal(onGlideSlope(contact({ distAirportKm: 9, altFt: ELEV + 4500, vsFpm: -750 }), ELEV), false); // alto demais
  assert.equal(onGlideSlope(contact({ distAirportKm: 9, altFt: ELEV + 1550, vsFpm: -100 }), ELEV), false); // não desce
  assert.equal(onGlideSlope(contact({ distAirportKm: 9, altFt: ELEV + 1550, trackDeg: 160 }), ELEV), false); // desalinhado
});

// ---------------------------------------------------------------- diretor
test("final: piloto chama, torre libera pouso; confirmação em 2 ticks", () => {
  const d = new AdsbTowerDirector();
  assert.deepEqual(d.tick([contact()], ctx, 0), []);
  const [ex] = d.tick([contact()], ctx, 2500);
  assert.equal(ex.first, "pilot");
  assert.match(ex.pilotText, /reta final pista 10L/);
  assert.match(ex.towerText, /autorizado pouso/);
  assert.match(ex.towerText, /vento 100°\/08kt/);
});
test("glide slope na chamada só quando sustentado", () => {
  const d = new AdsbTowerDirector();
  const c = contact({ distAirportKm: 9, altFt: ELEV + 1550, vsFpm: -750 });
  d.tick([c], ctx, 0);
  const [ex] = d.tick([c], ctx, 2500);
  assert.match(ex.pilotText, /no glide slope/);
  const d2 = new AdsbTowerDirector();
  const c2 = contact({ distAirportKm: 6, altFt: ELEV + 1900, vsFpm: -200 });
  d2.tick([c2], ctx, 0);
  const [ex2] = d2.tick([c2], ctx, 2500);
  assert.doesNotMatch(ex2.pilotText, /glide/);
});
test("aeronave na pista: torre manda liberar junto com o pouso liberado", () => {
  const d = new AdsbTowerDirector();
  const occupant = contact({ hex: "def456", callsign: "PT-SOL", onGround: true, gsKt: 15, distAirportKm: 1.5, altFt: ELEV, vsFpm: 0, onRunway: true, wasAirborne: false });
  d.tick([contact(), occupant], ctx, 0);
  const [ex] = d.tick([contact(), occupant], ctx, 2500);
  assert.match(ex.towerText, /autorizado pouso/);
  assert.match(ex.towerText, /PT-SOL, livre a pista imediatamente/);
});
test("jogador na pista também é mandado liberar; sem ocupante não inventa", () => {
  const d = new AdsbTowerDirector();
  const c2 = { ...ctx, playerOnRunway: true, playerCallsign: "FALCAO 49" };
  d.tick([contact()], c2, 0);
  const [ex] = d.tick([contact()], c2, 2500);
  assert.match(ex.towerText, /FALCAO 49, livre a pista/);
  const d2 = new AdsbTowerDirector();
  d2.tick([contact()], ctx, 0);
  const [ex2] = d2.tick([contact()], ctx, 2500);
  assert.doesNotMatch(ex2.towerText, /livre a pista/);
});
test("sequência por distância: segundo continua, não recebe pouso", () => {
  const d = new AdsbTowerDirector({ minIntervalMs: 0, perAircraftMs: 0 });
  const first = contact({ hex: "a1", callsign: "GLO1111", distAirportKm: 6, altFt: ELEV + 1000 });
  const second = contact({ hex: "b2", callsign: "AZU2222", distAirportKm: 10, altFt: ELEV + 1800 });
  d.tick([first, second], ctx, 0);
  const [ex1] = d.tick([first, second], ctx, 2500);
  assert.equal(ex1.callsign, "GLO1111");
  assert.match(ex1.towerText, /autorizado pouso/);
  const [ex2] = d.tick([first, second], ctx, 5000);
  assert.equal(ex2.callsign, "AZU2222");
  assert.equal(ex2.sequence, 2);
  assert.match(ex2.towerText, /número 2 na sequência/);
  assert.doesNotMatch(ex2.towerText, /autorizado pouso/);
});
test("cooldown: mesma fase não repete; intervalo global segura tagarelice", () => {
  const d = new AdsbTowerDirector();
  const c = contact({ distAirportKm: 22, altFt: ELEV + 4500 });
  d.tick([c], ctx, 0);
  const [ex] = d.tick([c], ctx, 2500);
  assert.equal(ex.phase, "approach");
  assert.ok(ex.readbackText && /Continue aproximação/.test(ex.readbackText));
  assert.deepEqual(d.tick([c], ctx, 60000), []); // cooldown da fase
});

// ---------------------------------------------------------------- fila
test("fila: jogador > torre > ADS-B, PTT segura, expira, dedupe, clear", () => {
  const q = new RadioQueue<string>();
  q.enqueue({ id: "a1", priority: "adsb", payload: "adsb1", expiresAt: 100000, tag: "adsb" });
  q.enqueue({ id: "t1", priority: "tower", payload: "torre", expiresAt: 100000 });
  q.enqueue({ id: "p1", priority: "player", payload: "jogador", expiresAt: 100000 });
  assert.equal(q.enqueue({ id: "a1", priority: "adsb", payload: "dup", expiresAt: 100000 }), false);
  assert.equal(q.next(0, { pttOpen: true }), null); // PTT aberto: segura tudo
  assert.equal(q.next(0)?.payload, "jogador");
  assert.equal(q.next(0)?.payload, "torre");
  assert.equal(q.next(0)?.payload, "adsb1");
  q.enqueue({ id: "old", priority: "adsb", payload: "velha", expiresAt: 1000, tag: "adsb" });
  assert.equal(q.next(2000), null); // expirada cai
  q.enqueue({ id: "a2", priority: "adsb", payload: "adsb2", expiresAt: 100000, tag: "adsb" });
  q.enqueue({ id: "t2", priority: "tower", payload: "torre2", expiresAt: 100000 });
  assert.equal(q.clear({ priority: "adsb" }), 1);
  assert.equal(q.next(0)?.payload, "torre2");
});

// ---------------------------------------------------------------- voz
const V = (name: string, lang = "pt-BR") => ({ name, lang, voiceURI: name });
test("voz piloto: natural masculina preferida, estável, cadência normal", () => {
  const voices = [
    V("Microsoft Francisca Online (Natural) - Portuguese (Brazil)"),
    V("Microsoft Antonio Online (Natural) - Portuguese (Brazil)"),
    V("Microsoft Daniel Desktop - Portuguese (Brazil)"),
    V("Google português do Brasil"),
  ];
  const a = pilotVoiceProfile("GLO1234", voices);
  const b = pilotVoiceProfile("GLO1234", voices);
  assert.deepEqual(a, b); // estável por indicativo
  assert.equal(a.source, "natural-masculina");
  assert.match(a.voiceURI!, /Antonio/);
  assert.equal(a.rate, RADIO_RATE);
  assert.equal(a.pitch, 1); // sem pitch shift
});
test("voz piloto: sem natural masculina usa natural pt com pitch baixo; sem natural, fluida existente", () => {
  const onlyGoogle = pilotVoiceProfile("AZU2222", [V("Google português do Brasil"), V("Microsoft Daniel Desktop - Portuguese (Brazil)")]);
  assert.equal(onlyGoogle.source, "natural-pt"); // não cai na robótica Desktop
  assert.equal(onlyGoogle.pitch, 1);
  assert.equal(onlyGoogle.rate, RADIO_RATE);
  const roboticOnly = pilotVoiceProfile("AZU2222", [V("Microsoft Daniel Desktop - Portuguese (Brazil)"), V("eSpeak Portuguese")]);
  assert.equal(roboticOnly.source, "fluida-existente");
  assert.equal(roboticOnly.voiceURI, null);
  assert.equal(roboticOnly.rate, RADIO_RATE);
});
test("pitch sempre 1, sem pitch shift (voz de gente normal)", () => {
  const pitches = new Set(["GLO1", "AZU2", "TAM3", "PT-SOL", "GLO9999"].map((c) => pilotVoiceProfile(c, []).pitch));
  assert.deepEqual([...pitches], [1]);
  assert.ok(RADIO_RATE <= 1.2);
  assert.equal(callsignHash("glo1234"), callsignHash("GLO1234"));
});

// ---------------------------------------------------------------- fonética
test("pista com lado e matrícula faladas direito", () => {
  assert.equal(icaoSpeech("pista 10L"), "pista um zero esquerda");
  assert.equal(icaoSpeech("pista 28R"), "pista dois oito direita");
  assert.equal(icaoCallsign("PT-SOL"), "Papa Tango Sierra Oscar Lima");
});

test("velocidade da voz: slider respeitado, valor antigo 2.0 volta ao normal", () => {
  assert.equal(clampVoiceRate(0.8), 0.8);
  assert.equal(clampVoiceRate(1.0), 1.0);
  assert.equal(clampVoiceRate(1.35), 1.35);
  assert.equal(clampVoiceRate(0.5), 0.8); // abaixo da faixa: piso
  assert.equal(clampVoiceRate(2.0), RADIO_RATE); // salvo antigo: cadência normal
  assert.equal(clampVoiceRate(undefined), RADIO_RATE);
  assert.equal(clampVoiceRate(Number.NaN), RADIO_RATE);
});
