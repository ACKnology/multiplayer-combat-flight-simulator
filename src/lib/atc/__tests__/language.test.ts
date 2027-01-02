// Testes do idioma do ATC (pt/en/es/mixed) e da voz de quem fala.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  atcSpeakerVoice, atcStationName, normalizeAtcLanguageMode,
  resolveAtcLanguage, translateRadioText,
} from "../language";
import { digitsToWords, icaoCallsign, icaoSpeech } from "../phonetic";
import { speechUrgency } from "../../radio/text";

test("modo fixo vale p/ todo mundo; inválido cai p/ português", () => {
  assert.equal(resolveAtcLanguage("en", "SBSP:tower"), "en");
  assert.equal(resolveAtcLanguage("es", "TAM3589"), "es");
  assert.equal(normalizeAtcLanguageMode("mixed"), "mixed");
  assert.equal(normalizeAtcLanguageMode("fr"), "pt");
  assert.equal(normalizeAtcLanguageMode(undefined), "pt");
});

test("misturado: consistente por estação/aeronave, alternando os três", () => {
  const keys = ["SBSP:tower", "SBSP:ground", "SBGL:tower", "a1b2c3", "TAM3589", "GOL1234", "AZU9876", "PT-SOL", "FALCAO 49", "e4f5a6"];
  const langs = keys.map((k) => resolveAtcLanguage("mixed", k));
  // mesma identidade = mesmo idioma sempre (não troca na conversa)
  for (const k of keys) assert.equal(resolveAtcLanguage("mixed", k), resolveAtcLanguage("mixed", k));
  // os três idiomas aparecem entre estações/aeronaves
  assert.deepEqual([...new Set(langs)].sort(), ["en", "es", "pt"]);
});

test("nome da estação no idioma dela, nome próprio intacto", () => {
  assert.equal(atcStationName("tower", "Guarulhos", "São Paulo Aproximação", "en"), "Guarulhos Tower");
  assert.equal(atcStationName("ground", "Guarulhos", "", "en"), "Guarulhos Ground");
  assert.equal(atcStationName("ground", "Guarulhos", "", "es"), "Rodaje Guarulhos");
  assert.equal(atcStationName("tower", "Guarulhos", "", "pt"), "Torre Guarulhos");
});

test("frases do tráfego traduzidas, callsign/pista intactos", () => {
  assert.equal(
    translateRadioText("TAM3589, vento 090°/12kt, pista 09L, autorizado pouso.", "en"),
    "TAM3589, wind 090°/12kt, runway 09L, cleared to land.",
  );
  assert.equal(
    translateRadioText("GOL1234, vento 090°/12kt, pista 09L, autorizado alinhar e decolar.", "es"),
    "GOL1234, viento 090°/12kt, pista 09L, autorizado a despegar.",
  );
  assert.equal(translateRadioText("texto livre", "en"), "texto livre");
  assert.equal(translateRadioText("autorizado pouso", "pt"), "autorizado pouso");
});

test("dígitos e fonética por idioma", () => {
  assert.equal(digitsToWords("49", "en"), "four niner");
  assert.equal(digitsToWords("49", "es"), "cuatro nueve");
  assert.equal(icaoCallsign("TAM3589", "en"), "Tango Alfa Mike three five eight niner");
  assert.equal(icaoSpeech("QNH 1013, pista 09L, 118.10", "en"), "Q N H one zero one three, pista zero niner left, one one eight decimal one zero");
  assert.equal(icaoSpeech("QNH 1013", "es"), "Q N H uno cero uno tres");
});

test("voz masc./fem. consistente por estação/aeronave, tom na faixa", () => {
  const keys = ["SBSP:tower", "SBGL:tower", "TAM3589", "GOL1234", "AZU9876", "PT-SOL", "a1b2c3", "e4f5a6"];
  const voices = keys.map(atcSpeakerVoice);
  for (const k of keys) assert.deepEqual(atcSpeakerVoice(k), atcSpeakerVoice(k));
  assert.deepEqual([...new Set(voices.map((v) => v.gender))].sort(), ["female", "male"]);
  for (const v of voices) {
    if (v.gender === "male") assert.ok(v.pitchFactor >= 0.86 && v.pitchFactor <= 0.96);
    else assert.ok(v.pitchFactor >= 1.04 && v.pitchFactor <= 1.14);
  }
});

test("urgência vira emoção; fraseologia calma não", () => {
  assert.equal(speechUrgency("MAYDAY, MAYDAY — TAM3589 com fogo no motor!"), "urgent");
  assert.equal(speechUrgency("GOL1234, GO AROUND! Runway occupied."), "urgent");
  assert.equal(speechUrgency("AZU9876, autorizado a aterrizar."), "calm");
});
