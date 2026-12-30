// Testes puros: rotação/divisória do Inspector + exportar/importar dados p/ LLM.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeDeg360, clampOrientationDeg, clampOrientation, yawSliderValue, clampPanelWidth,
} from "../inspectorUi";
import { buildLlmSpecExport, applyLlmSpec, parseLlmSpecText, LLM_SPEC_SCHEMA } from "../llmSpec";
import type { CustomAircraftParams } from "../../../sim/aircraft";

// ---------------- orientação ----------------

test("normalizeDeg360: posição do slider 0–360", () => {
  assert.equal(normalizeDeg360(0), 0);
  assert.equal(normalizeDeg360(180), 180);
  assert.equal(normalizeDeg360(360), 0);
  assert.equal(normalizeDeg360(-90), 270);
  assert.equal(normalizeDeg360(540), 180);
  assert.equal(normalizeDeg360(-360), 0);
  assert.equal(normalizeDeg360(181.5), 181.5);
  assert.equal(normalizeDeg360(Number.NaN), 0);
});

test("clampOrientation: ±360 sem normalizar sinal (manifesto antigo intacto)", () => {
  assert.deepEqual(clampOrientation({ x: -90, y: 270, z: 180 }), { x: -90, y: 270, z: 180 });
  assert.deepEqual(clampOrientation({ x: 720, y: -720, z: Number.NaN }), { x: 360, y: -360, z: 0 });
  assert.deepEqual(clampOrientation(null), { x: 0, y: 0, z: 0 });
  assert.equal(clampOrientationDeg(-90), -90);
});

test("yawSliderValue: 360 fica no fim do slider, -90 vira 270", () => {
  assert.equal(yawSliderValue(360), 360);
  assert.equal(yawSliderValue(-90), 270);
  assert.equal(yawSliderValue(180), 180);
});

// ---------------- divisória ----------------

test("clampPanelWidth: limites desktop e mobile", () => {
  assert.equal(clampPanelWidth(440, 1600), 440);
  assert.equal(clampPanelWidth(100, 1600), 280); // mínimo
  assert.equal(clampPanelWidth(5000, 1600), 920); // máximo absoluto
  assert.equal(clampPanelWidth(900, 1000), 720); // teto 72% da janela
  assert.equal(clampPanelWidth(440, 375), 206); // mobile: teto de 55% manda, sem quebrar
  assert.equal(clampPanelWidth(Number.NaN, 1600), 440);
});

// ---------------- LLM: exportar ----------------

const baseCustom = (): CustomAircraftParams => ({
  name: "F-15 Eagle", short: "F-15", role: "Caça", nation: "EUA", panel: "mfd",
  afterburner: true, fixedGear: false, length: 19.4, span: 13, gearHeight: 1.8,
  hp: 140, mass: 30000, dryMass: 12700, fuelKg: 6100, wingArea: 56.5,
  thrust: 129000, abThrust: 212000, maxSpeed: 760, stallSpeed: 55,
  pitchRate: 1, rollRate: 3, yawRate: 0.55, gLimit: 9,
  loadout: { cannon: 940, bomb: 4, missileIR: 4, missileRAD: 4 },
  gunsight: true, propeller: false, supersonic: true,
  topKmh: 2665, ceilingFt: 65000,
  stats: { speed: 95, agility: 80, firepower: 85, armor: 60 },
  desc: "Caça de superioridade aérea.",
  // extras fora do formulário: não exportam, não apagam na importação
  cd0: 0.02, turnCoupling: 2.2, cm: { flare: 60, chaff: 60 },
  colors: { body: 0x8d99a6, accent: 0x4a5663, canopy: 0xd9b64a }, cockpit: [1, -5],
});

test("exportar p/ LLM: instruções, unidades e todos os campos do formulário", () => {
  const doc = buildLlmSpecExport(baseCustom()) as {
    schema: string; instrucoes: string[]; unidades: Record<string, string>; dados: Record<string, unknown>;
  };
  assert.equal(doc.schema, LLM_SPEC_SCHEMA);
  const instr = doc.instrucoes.join(" ");
  assert.match(instr, /dados REAIS/);
  assert.match(instr, /SOMENTE os campos/);
  assert.match(instr, /unidades/);
  assert.match(instr, /SOMENTE com o JSON/);
  assert.match(doc.unidades.thrust, /N/);
  assert.match(doc.unidades.ceilingFt, /ft/);
  for (const k of ["name", "short", "role", "nation", "fuelKg", "hp", "gLimit", "pitchRate", "rollRate",
    "yawRate", "mass", "dryMass", "wingArea", "thrust", "abThrust", "maxSpeed", "stallSpeed", "length",
    "span", "gearHeight", "ceilingFt", "topKmh", "loadout", "stats", "panel", "afterburner", "fixedGear",
    "propeller", "supersonic", "gunsight", "desc"]) {
    assert.ok(k in doc.dados, `campo ${k} no export`);
  }
  assert.ok(!("cd0" in doc.dados) && !("colors" in doc.dados), "extras fora do export");
});

// ---------------- LLM: importar ----------------

test("importar: envelope completo aplica e preserva extras", () => {
  const cur = baseCustom();
  const doc = buildLlmSpecExport({ ...cur, mass: 30845, nation: "Estados Unidos" });
  const r = applyLlmSpec(cur, JSON.stringify(doc));
  assert.equal(r.error, undefined);
  assert.equal(r.custom.mass, 30845);
  assert.equal(r.custom.nation, "Estados Unidos");
  assert.equal(r.custom.cd0, 0.02);
  assert.deepEqual(r.custom.cm, { flare: 60, chaff: 60 });
  assert.deepEqual(r.custom.colors, cur.colors);
  assert.ok(r.applied.length > 20);
});

test("importar: um campo ruim não invalida o resto", () => {
  const cur = baseCustom();
  const r = applyLlmSpec(cur, JSON.stringify({
    name: "MiG-29", mass: "muito pesado", thrust: 99999999, fuelKg: null,
    maxSpeed: "680", wingArea: "38,0", panel: "analógico", afterburner: "sim",
    loadout: { missileIR: 6, bomb: -2, laser: 1 }, stats: { speed: 88, armor: 250 },
    campoInventado: 42,
  }));
  assert.equal(r.error, undefined);
  assert.equal(r.custom.name, "MiG-29");
  assert.equal(r.custom.maxSpeed, 680); // string numérica aceita
  assert.equal(r.custom.wingArea, 38); // vírgula decimal aceita
  assert.equal(r.custom.panel, "steam"); // sinônimo PT
  assert.equal(r.custom.afterburner, true);
  assert.equal(r.custom.loadout?.missileIR, 6);
  assert.equal(r.custom.stats?.speed, 88);
  // ignorados mantêm o valor atual
  assert.equal(r.custom.mass, cur.mass);
  assert.equal(r.custom.thrust, cur.thrust);
  assert.equal(r.custom.fuelKg, cur.fuelKg);
  assert.equal(r.custom.loadout?.bomb, cur.loadout?.bomb);
  assert.equal(r.custom.stats?.armor, cur.stats?.armor);
  const ignoredFields = r.ignored.map((i) => i.field);
  for (const f of ["mass", "thrust", "fuelKg", "loadout.bomb", "loadout.laser", "stats.armor", "campoInventado"]) {
    assert.ok(ignoredFields.includes(f), `${f} ignorado com aviso`);
  }
  assert.ok(r.ignored.every((i) => i.reason.length > 0));
});

test("importar: aceita markdown e texto em volta; JSON inválido não aplica nada", () => {
  const cur = baseCustom();
  const fenced = "Aqui está:\n```json\n{\"name\":\"Su-35\",\"topKmh\":2400}\n```\nEspero ter ajudado!";
  const r1 = applyLlmSpec(cur, fenced);
  assert.equal(r1.custom.name, "Su-35");
  assert.equal(r1.custom.topKmh, 2400);

  const r2 = applyLlmSpec(cur, "não é json nenhum");
  assert.ok(r2.error);
  assert.equal(r2.custom, cur);
  const vazio = parseLlmSpecText("");
  assert.ok("error" in vazio && vazio.error === "texto vazio");
});

test("importar: avisos de coerência sem bloquear", () => {
  const cur = baseCustom();
  const r = applyLlmSpec(cur, JSON.stringify({ dryMass: 40000, mass: 30000, stallSpeed: 390, maxSpeed: 300 }));
  assert.equal(r.custom.dryMass, 40000);
  assert.ok(r.warnings.some((w) => /massa seca/.test(w)));
  assert.ok(r.warnings.some((w) => /estol/.test(w)));
});

// ---------------- LLM: filtro de limpeza ----------------

import { cleanLlmSpecText } from "../llmSpec";

test("limpeza: JSON já limpo passa intacto, sem notas nem cleanedText", () => {
  const cur = baseCustom();
  const clean = JSON.stringify({ name: "F-15 Eagle", mass: 30845, desc: "Caça — superioridade aérea." });
  const c = cleanLlmSpecText(clean);
  assert.equal(c.changed, false);
  assert.deepEqual(c.notes, []);
  const r = applyLlmSpec(cur, clean);
  assert.equal(r.error, undefined);
  assert.equal(r.cleanedText, undefined);
  assert.deepEqual(r.cleaningNotes, []);
  assert.equal(r.custom.mass, 30845);
});

test("limpeza: conversa + markdown + aspas curvas + vírgula final", () => {
  const cur = baseCustom();
  const dirty = "Claro! Aqui estão os dados reais:\n```json\n{“name”: “Su-35”, “mass”: 34500, “nation”: “Rússia”,}\n```\nEspero ter ajudado 😊";
  const r = applyLlmSpec(cur, dirty);
  assert.equal(r.error, undefined);
  assert.equal(r.custom.name, "Su-35");
  assert.equal(r.custom.mass, 34500);
  assert.equal(r.custom.nation, "Rússia");
  assert.ok(r.cleanedText && r.cleanedText.startsWith("{") && !r.cleanedText.includes("```"));
  assert.ok(r.cleaningNotes.some((n) => /markdown/.test(n)));
  assert.ok(r.cleaningNotes.some((n) => /aspas curvas/.test(n)));
  assert.ok(r.warnings.some((w) => /^Limpeza:/.test(w)));
  // o JSON limpo relê sem nova limpeza
  assert.equal(cleanLlmSpecText(r.cleanedText!).changed, false);
});

test("limpeza: BOM, zero-width, controle e mojibake", () => {
  const cur = baseCustom();
  const dirty = "\uFEFF{\u200B\"name\": \"F-15\", \"nation\": \"Estados Unidos\", \"desc\": \"CaÃ§a de superioridade aÃ©rea.\u0007\", \"mass\": 30845}";
  const r = applyLlmSpec(cur, dirty);
  assert.equal(r.error, undefined);
  assert.equal(r.custom.desc, "Caça de superioridade aérea.");
  assert.equal(r.custom.mass, 30845);
  assert.ok(r.cleaningNotes.some((n) => /invisível|BOM/.test(n)));
  assert.ok(r.cleaningNotes.some((n) => /mojibake/.test(n)));
});

test("limpeza: comentários, chaves sem aspas, aspas simples e True/None", () => {
  const cur = baseCustom();
  const dirty = "{ // dados\n name: 'MiG-29', mass: 18100, /* nota */ afterburner: True, fuelKg: None, stats: { speed: 90, }, }";
  const r = applyLlmSpec(cur, dirty);
  assert.equal(r.error, undefined);
  assert.equal(r.custom.name, "MiG-29");
  assert.equal(r.custom.mass, 18100);
  assert.equal(r.custom.afterburner, true);
  assert.equal(r.custom.stats?.speed, 90);
  assert.ok(r.ignored.some((i) => i.field === "fuelKg")); // None -> null -> ignorado com aviso
});

test("limpeza: entidades HTML e texto ao redor sem cerca", () => {
  const cur = baseCustom();
  const dirty = "Segue o JSON:\n{&quot;name&quot;: &quot;Rafale&quot;, &quot;topKmh&quot;: 2222}\nQualquer dúvida, avise!";
  const r = applyLlmSpec(cur, dirty);
  assert.equal(r.error, undefined);
  assert.equal(r.custom.name, "Rafale");
  assert.equal(r.custom.topKmh, 2222);
  assert.ok(r.cleaningNotes.some((n) => /entidades HTML/.test(n)));
  assert.ok(r.cleaningNotes.some((n) => /fora do JSON/.test(n)));
});

test("limpeza: irrecuperável explica em PT e não aplica nada", () => {
  const cur = baseCustom();
  const cortado = applyLlmSpec(cur, "{\"name\": \"F-15\", \"mass\": 308");
  assert.ok(cortado.error && /cortado|incompleto/.test(cortado.error));
  assert.equal(cortado.custom, cur);
  const semJson = applyLlmSpec(cur, "desculpe, não encontrei os dados dessa aeronave.");
  assert.ok(semJson.error && /não encontrei/.test(semJson.error));
  assert.equal(semJson.cleanedText, undefined); // não apaga a caixa à toa
});

test("limpeza: entidades numéricas &#x20; + barra de continuação + aspas duplamente escapadas (amostra real)", () => {
  const cur = baseCustom();
  // padrão real colado pelo usuário: cada linha termina com barra de
  // continuação e começa com &#x20; (espaço); aspas internas vêm como \\"
  const dirty = String.raw`{\
&#x20; "schema": "sbvs.aircraft-llm-spec",\
&#x20; "versao": 1,\
&#x20; "instrucoes": [\
&#x20;   "Preencha SOMENTE os campos do objeto \\"dados\\", mantendo as chaves."\
&#x20; ],\\
&#32; "dados": {\
&#x20;&#x20; "name": "McDonnell Douglas F-15C Eagle",\
&#x20;&#x20; "short": "F-15C",\
&#x20;&#x20; "mass": 30844,\
&#x20;&#x20; "ceilingFt": 65000,\
&#x20;&#x20; "desc": "Caça de superioridade aérea &amp; interceptação."\
&#x20; }\
}`;
  const r = applyLlmSpec(cur, dirty);
  assert.equal(r.error, undefined);
  assert.equal(r.custom.name, "McDonnell Douglas F-15C Eagle");
  assert.equal(r.custom.mass, 30844);
  assert.equal(r.custom.ceilingFt, 65000);
  assert.equal(r.custom.desc, "Caça de superioridade aérea & interceptação.");
  // a caixa é substituída pelo JSON limpo: sem entidade, sem barra no fim
  // da linha, parseável e já formatado
  assert.ok(r.cleanedText);
  assert.ok(!r.cleanedText!.includes("&#x20;") && !r.cleanedText!.includes("&#32;"));
  assert.ok(!/\\[ \t]*$/m.test(r.cleanedText!));
  const reparsed = JSON.parse(r.cleanedText!) as { dados: { name: string } };
  assert.equal(reparsed.dados.name, "McDonnell Douglas F-15C Eagle");
  assert.ok(r.cleaningNotes.some((n) => /entidade/.test(n)));
  assert.ok(r.cleaningNotes.some((n) => /continuação/.test(n)));
  // o JSON limpo relê sem nova limpeza
  assert.equal(cleanLlmSpecText(r.cleanedText!).changed, false);
});

test("limpeza: JSON limpo com \\\\ legítimo e texto tipo entidade passa intacto", () => {
  const clean = JSON.stringify({ name: "F-15", desc: "pasta C:\\ &#x20; literal" });
  const c = cleanLlmSpecText(clean);
  assert.equal(c.changed, false);
  assert.deepEqual(c.notes, []);
  assert.equal(c.text, clean);
});
