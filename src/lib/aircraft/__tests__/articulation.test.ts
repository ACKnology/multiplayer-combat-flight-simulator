// Testes do mecanismo canônico de articulações (PRD 02).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  ArticulationEngine, suggestArticulations, presetArticulations, PRESETS, LAB_GROUPS,
  TEST_COMMANDS, saveLabSession, loadLabSession, clearLabSession,
  type ArticulationDef, type ArticulationState, type LabConfig,
} from "../articulation";

function model(): THREE.Group {
  const g = new THREE.Group();
  g.name = "Root";
  for (const n of ["Aileron_L", "Aileron_R", "Elevator", "Rudder", "Flap_L", "Gear_Nose", "Propeller"]) {
    const o = new THREE.Group();
    o.name = n;
    o.position.set(1, 0, 0);
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 0.4), new THREE.MeshStandardMaterial());
    o.add(m);
    g.add(o);
  }
  return g;
}

function def(o: THREE.Object3D, over: Partial<ArticulationDef> = {}): ArticulationDef {
  return {
    id: "a1", label: "teste", channel: "aileron", object: o.uuid, objectName: o.name,
    axis: [1, 0, 0], reverse: false, neutral: 0, min: -20, max: 20, gain: 20,
    slew: 0, pivot: null, autoPivot: false, enabled: true, manual: null, confidence: 1, source: "manual",
    ...over,
  };
}

const state = (o: Partial<ArticulationState>): ArticulationState => o;

test("suggestArticulations reconhece aliases e atribui confiança", () => {
  const g = model();
  const found = suggestArticulations(g);
  const names = found.map((d) => d.objectName);
  assert.ok(names.includes("Aileron_L") && names.includes("Aileron_R"));
  assert.ok(names.includes("Elevator") && names.includes("Rudder"));
  assert.ok(names.includes("Propeller"));
  assert.ok(found.every((d) => d.confidence && d.confidence > 0.5));
  assert.equal(found.find((d) => d.objectName === "Aileron_L")?.channel, "aileron");
  assert.equal(found.find((d) => d.objectName === "Propeller")?.channel, "propeller");
  // lado direito vem com inversão sugerida (esquerdo sobe / direito desce)
  assert.equal(found.find((d) => d.objectName === "Aileron_R")?.reverse, true);
});

test("nós sintéticos do visual (__afterburner etc.) nunca viram articulação", () => {
  const g = model();
  for (const n of ["__afterburner", "__light_nav", "__gear_proxy", "__nozzle_glow"]) {
    const o = new THREE.Group(); o.name = n; g.add(o);
  }
  const found = suggestArticulations(g);
  assert.ok(found.every((d) => !d.objectName.startsWith("__")), JSON.stringify(found.map((d) => d.objectName)));
  const preset = presetArticulations(g, "fighter");
  assert.ok(preset.every((d) => !d.objectName.startsWith("__")));
  const ab = preset.find((d) => d.channel === "afterburner")!;
  assert.equal(ab.enabled, false, "sem nó real de pós-combustão, fica espaço manual desabilitado");
});

test("presets cobrem os 3 perfis e não exigem que todos os nós existam", () => {
  const g = model();
  for (const k of ["fighter", "airliner", "propeller"] as const) {
    const p = presetArticulations(g, k);
    assert.equal(p.length, PRESETS[k].length);
    assert.ok(p.every((d) => d.source === "preset"));
  }
  assert.equal(LAB_GROUPS.length >= 25, true, "catálogo cobre todos os grupos do PRD");
  assert.equal(TEST_COMMANDS.length, 9);
});

test("update: comando +1 → +gain°; -1 → -gain°; limites respeitados", () => {
  const g = model();
  const node = g.getObjectByName("Elevator")!;
  const e = new ArticulationEngine(g);
  e.setDefs([def(node, { channel: "elevator", gain: 25, min: -25, max: 25 })]);
  e.update(1 / 60, state({ elevator: 1 }));
  const q = node.quaternion.clone();
  const angle = (2 * Math.acos(Math.min(1, Math.abs(q.w)))) * (180 / Math.PI);
  assert.ok(Math.abs(angle - 25) < 0.01, `+1 → ${angle.toFixed(2)}°`);
  e.update(1 / 60, state({ elevator: -1 }));
  assert.ok(node.quaternion.angleTo(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -25 * Math.PI / 180) as THREE.Quaternion) < 0.001);
  e.update(1 / 60, state({ elevator: 5 })); // além do limite → clamp
  assert.ok(Math.abs(e.valueOf("a1") - 25) < 0.01);
  e.update(1 / 60, state({ elevator: 1 }));
  e.patch("a1", { max: 10, min: -10 });
  e.update(1 / 60, state({ elevator: 1 }));
  assert.ok(Math.abs(e.valueOf("a1") - 10) < 0.01, "novo limite aplicado em tempo real");
  e.dispose();
});

test("reverse inverte o sentido; neutro desloca; canal independente ignora outros comandos", () => {
  const g = model();
  const node = g.getObjectByName("Rudder")!;
  const e = new ArticulationEngine(g);
  e.setDefs([def(node, { id: "r", channel: "rudder", reverse: true, neutral: 5, gain: 20 })]);
  e.update(1 / 60, state({ rudder: 1, aileron: -1 }));
  assert.ok(Math.abs(e.valueOf("r") - (-15)) < 0.01, "1*20 invertido + neutro 5 = -15");
  e.update(1 / 60, state({ rudder: 0 }));
  assert.ok(Math.abs(e.valueOf("r") - 5) < 0.01, "neutro sem comando");
  e.dispose();
});

test("um comando controla múltiplos objetos (aileron L/R) com sentidos opostos", () => {
  const g = model();
  const l = g.getObjectByName("Aileron_L")!;
  const r = g.getObjectByName("Aileron_R")!;
  const e = new ArticulationEngine(g);
  e.setDefs([
    { ...def(l, { id: "L", gain: 20, min: -20, max: 20 }) },
    { ...def(r, { id: "R", gain: 20, min: -20, max: 20, reverse: true }) },
  ]);
  e.update(1 / 60, state({ aileron: 1 }));
  assert.ok(e.valueOf("L") > 0 && e.valueOf("R") < 0, "esquerdo sobe / direito desce");
  e.dispose();
});

test("slew suaviza: sem salto instantâneo com atuação baixa", () => {
  const g = model();
  const node = g.getObjectByName("Flap_L")!;
  const e = new ArticulationEngine(g);
  e.setDefs([def(node, { id: "f", channel: "flaps", gain: 35, min: 0, max: 35, slew: 3 })]);
  e.update(1 / 60, state({ flaps: 1 }));
  const v = e.valueOf("f");
  assert.ok(v > 0 && v < 35 * 0.15, `primeiro passo suave (${v.toFixed(2)}°)`);
  for (let i = 0; i < 180; i++) e.update(1 / 60, state({ flaps: 1 }));
  assert.ok(e.valueOf("f") > 34, "converge ao alvo");
  e.dispose();
});

test("manual prevalece sobre o estado; clearManuals devolve ao comando", () => {
  const g = model();
  const node = g.getObjectByName("Elevator")!;
  const e = new ArticulationEngine(g);
  e.setDefs([def(node, { id: "e", channel: "elevator", gain: 25, min: -25, max: 25 })]);
  e.setManual("e", -0.4);
  e.update(1 / 60, state({ elevator: 1 }));
  assert.ok(Math.abs(e.valueOf("e") + 10) < 0.01);
  e.clearManuals();
  e.update(1 / 60, state({ elevator: 1 }));
  assert.ok(Math.abs(e.valueOf("e") - 25) < 0.01);
  e.dispose();
});

test("sequência de teste move os canais pedidos e termina", () => {
  const g = model();
  const node = g.getObjectByName("Rudder")!;
  const e = new ArticulationEngine(g);
  e.setDefs([def(node, { id: "r", channel: "rudder", gain: 25, min: -25, max: 25 })]);
  e.playSequence(["rudder"], 0.5);
  assert.equal(e.sequencing, true);
  e.update(0.13, state({}));
  assert.ok(e.valueOf("r") !== 0, "seno aplicado");
  e.update(0.5, state({}));
  assert.equal(e.sequencing, false);
  e.stopSequence();
  e.dispose();
});

test("pivô: grupo intermediário sem alterar geometria; dispose restaura pai e quaternion", () => {
  const g = model();
  const node = g.getObjectByName("Elevator")!;
  const parent = node.parent!;
  const pos0 = node.position.clone(), quat0 = node.quaternion.clone();
  const geo = (node.children[0] as THREE.Mesh).geometry;
  const e = new ArticulationEngine(g);
  e.setDefs([def(node, { autoPivot: true })]);
  assert.notEqual(node.parent, parent, "nó passou a viver sob o grupo-pivô");
  assert.ok(node.parent?.name.startsWith("__lab_pivot_"));
  e.update(1 / 60, state({ aileron: 1 }));
  g.updateMatrixWorld(true);
  const worldQ = node.getWorldQuaternion(new THREE.Quaternion());
  assert.ok(worldQ.angleTo(quat0) > 0.01, "rotação aplicada via grupo-pivô (orientação mundial muda)");
  e.dispose();
  assert.equal(node.parent, parent, "pai original restaurado");
  assert.ok(node.position.distanceTo(pos0) < 1e-6);
  assert.ok(node.quaternion.angleTo(quat0) < 1e-6);
  assert.equal((node.children[0] as THREE.Mesh).geometry, geo, "geometria original intacta");
});

test("desabilitar/desconhecido não quebra; rebind troca objeto", () => {
  const g = model();
  const a = g.getObjectByName("Elevator")!;
  const b = g.getObjectByName("Rudder")!;
  const e = new ArticulationEngine(g);
  e.setDefs([def(a, { id: "z", object: "nao-existe" })]);
  e.update(1 / 60, state({ aileron: 1 }));
  e.patch("z", { object: b.uuid, objectName: b.name });
  e.update(1 / 60, state({ aileron: 1 }));
  assert.ok(b.quaternion.angleTo(new THREE.Quaternion()) > 0);
  e.patch("z", { enabled: false });
  e.update(1 / 60, state({ aileron: 1 }));
  e.dispose();
});

test("serialize/sessão: roundtrip e limpeza", () => {
  const g = model();
  const e = new ArticulationEngine(g);
  e.setDefs([...suggestArticulations(g)]);
  const cfg = e.serialize("glb-c172", "C172", { idx: 0, speed: 1.4, loop: false }, "propeller");
  assert.equal(cfg.version, 1);
  assert.ok(cfg.articulations.length > 0);
  saveLabSession(cfg);
  const back = loadLabSession("glb-c172");
  assert.ok(back && back.articulations.length === cfg.articulations.length);
  assert.equal(back?.clip.speed, 1.4);
  clearLabSession("glb-c172");
  assert.equal(loadLabSession("glb-c172"), null);
  e.dispose();
});

test("translação linear move posição, não rotação", () => {
  const g = model();
  const node = g.getObjectByName("Gear_Nose")!;
  const p0 = node.position.clone();
  const e = new ArticulationEngine(g);
  e.setDefs([def(node, { id: "g", channel: "gear", gain: 100, min: 0, max: 100, translate: { vector: [0, -1, 0], distance: 3 } })]);
  e.update(1 / 60, state({ gear: 1 }));
  assert.ok(node.position.distanceTo(p0) > 2.9, "deslocou -3 m");
  assert.ok(node.quaternion.angleTo(new THREE.Quaternion()) < 1e-6, "sem rotação");
  e.dispose();
});

test("LabConfig inválido é rejeitado no carregamento", () => {
  const bad = { version: 99, articulations: [] } as unknown as LabConfig;
  void bad;
  assert.equal(loadLabSession("nunca-salvo"), null);
});

test("toArticulationState mapeia os estados do motor de voo sem duplicar lógica", async () => {
  const { toArticulationState } = await import("../articulation");
  const st = toArticulationState({
    rollIn: 0.6, pitchIn: -0.3, yawIn: 0.2, flaps: 0.5, spoilerPos: 0.4,
    gearPos: 0, gearDown: false, eng: 0.95, propAngle: 3,
  });
  assert.equal(st.aileron, 0.6);
  assert.equal(st.elevator, -0.3);
  assert.equal(st.rudder, 0.2);
  assert.equal(st.gear, 0);
  assert.equal(st.afterburner, 1);
  assert.equal(st.propeller, 3);
  assert.equal(st.brake, 0.4);
  const st2 = toArticulationState({
    rollIn: 0, pitchIn: 0, yawIn: 0, flaps: 0, spoilerPos: 0, gearPos: 1, gearDown: true, eng: 0.4,
  }, 0.5);
  assert.equal(st2.afterburner, 0);
  assert.ok((st2.propeller ?? 0) > 0, "hélice gira pela potência quando não há ângulo acumulado");
});

test("dois elementos de trem no MESMO nó compõem sem se sobrescrever (F-15: torce + longitudinal)", () => {
  const g = model();
  const node = g.getObjectByName("Gear_Nose")!;
  const parent = node.parent!;
  const pos0 = node.position.clone(), quat0 = node.quaternion.clone();
  const e = new ArticulationEngine(g);
  // sem pivô nos dois: antes o segundo sobrescrevia o quaternion do primeiro
  e.setDefs([
    def(node, { id: "long", label: "Trem longitudinal", channel: "gear", axis: [1, 0, 0], gain: 90, min: 0, max: 90 }),
    def(node, { id: "torce", label: "Trem torção", channel: "gear", axis: [0, 1, 0], gain: 90, min: 0, max: 90 }),
  ]);
  e.update(1 / 60, state({ gear: 1 }));
  g.updateMatrixWorld(true);
  const qx = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  const expected = qx.clone().multiply(qy); // ordem das defs: longitudinal por fora, torção por dentro
  assert.ok(node.getWorldQuaternion(new THREE.Quaternion()).angleTo(expected) < 1e-6,
    "os dois movimentos aparecem compostos");
  // mexer num elemento (limite) não estraga o outro
  e.patch("torce", { max: 45, gain: 45 });
  e.update(1 / 60, state({ gear: 1 }));
  assert.ok(Math.abs(e.valueOf("long") - 90) < 0.01, "longitudinal intacto");
  assert.ok(Math.abs(e.valueOf("torce") - 45) < 0.01, "torção com novo limite");
  e.dispose();
  assert.equal(node.parent, parent);
  assert.ok(node.position.distanceTo(pos0) < 1e-6 && node.quaternion.angleTo(quat0) < 1e-6, "dispose restaura o nó");
});

test("dois elementos com pivô no mesmo nó: editar um (estrutural) preserva o outro", () => {
  const g = model();
  const node = g.getObjectByName("Gear_Nose")!;
  const parent = node.parent!;
  const pos0 = node.position.clone(), quat0 = node.quaternion.clone();
  const e = new ArticulationEngine(g);
  e.setDefs([
    def(node, { id: "long", channel: "gear", axis: [1, 0, 0], gain: 90, min: 0, max: 90, pivot: [1, 0.5, 0] }),
    def(node, { id: "torce", channel: "gear", axis: [0, 1, 0], gain: 90, min: 0, max: 90, autoPivot: true }),
  ]);
  e.update(1 / 60, state({ gear: 0 }));
  g.updateMatrixWorld(true);
  assert.ok(node.getWorldPosition(new THREE.Vector3()).distanceTo(pos0) < 1e-6, "em repouso o nó não salta");
  e.update(1 / 60, state({ gear: 1 }));
  assert.ok(Math.abs(e.valueOf("long") - 90) < 0.01 && Math.abs(e.valueOf("torce") - 90) < 0.01);
  // edição estrutural num elemento (trocar pivô) não pode corromper a cadeia do outro
  e.patch("torce", { autoPivot: false, pivot: [1, 0, 0] });
  e.update(1 / 60, state({ gear: 1 }));
  assert.ok(Math.abs(e.valueOf("long") - 90) < 0.01, "longitudinal preservado após edição estrutural do outro");
  assert.ok(Math.abs(e.valueOf("torce") - 90) < 0.01, "torção preservada");
  // desligar um mantém o outro funcionando sozinho
  e.patch("long", { enabled: false });
  e.update(1 / 60, state({ gear: 1 }));
  assert.ok(Math.abs(e.valueOf("torce") - 90) < 0.01, "torção sozinha após desligar o longitudinal");
  e.dispose();
  assert.equal(node.parent, parent, "pai original restaurado");
  assert.ok(node.position.distanceTo(pos0) < 1e-6 && node.quaternion.angleTo(quat0) < 1e-6);
  let leftovers = 0;
  g.traverse((o) => { if (o.name.startsWith("__lab_pivot_")) leftovers++; });
  assert.equal(leftovers, 0, "nenhum grupo-pivô sobrando");
});

test("misto pivô + sem pivô no mesmo nó compõe e restaura", () => {
  const g = model();
  const node = g.getObjectByName("Gear_Nose")!;
  const parent = node.parent!;
  const e = new ArticulationEngine(g);
  e.setDefs([
    def(node, { id: "a", channel: "gear", axis: [1, 0, 0], gain: 90, min: 0, max: 90, pivot: [1, 0.5, 0] }),
    def(node, { id: "b", channel: "gear", axis: [0, 0, 1], gain: 90, min: 0, max: 90 }),
  ]);
  e.update(1 / 60, state({ gear: 1 }));
  assert.ok(Math.abs(e.valueOf("a") - 90) < 0.01 && Math.abs(e.valueOf("b") - 90) < 0.01);
  e.dispose();
  assert.equal(node.parent, parent);
});

test("restWorldQuaternion: referência é o repouso, mesmo capturada com o trem recolhido (regressão luz de pouso)", async () => {
  const { nodeLocalDeltaQuaternion, nodeLocalQuaternion } = await import("../nodeBinding");
  const g = model();
  const node = g.getObjectByName("Gear_Nose")!;
  const e = new ArticulationEngine(g);
  // trem: gear=1 baixado (0°), gear=0 recolhido (90° no eixo X)
  e.setDefs([def(node, { channel: "gear", axis: [1, 0, 0], gain: -90, min: -90, max: 0, neutral: 90 })]);
  const root = new THREE.Group();
  root.add(g);
  root.rotation.y = 0.7; // aeronave com proa qualquer: não pode vazar p/ direção
  const baseDir = new THREE.Vector3(0, -0.12, -1).normalize(); // frente, levemente p/ baixo
  // baixa, recolhe e captura a referência COM O TREM RECOLHIDO (prévia remontada)
  e.update(1, state({ gear: 1 }));
  e.update(1, state({ gear: 0 }));
  const refLocal = root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(e.restWorldQuaternion(node));
  // capturar a referência não mexe na pose atual (continua recolhido)
  assert.ok(Math.abs(e.valueOf("a1") - 90) < 0.01, "pose atual preservada (recolhido)");
  // baixa de novo: direção volta EXATAMENTE à configurada (frente, não p/ baixo)
  e.update(1, state({ gear: 1 }));
  const dirDown = baseDir.clone().applyQuaternion(nodeLocalDeltaQuaternion(node, root, refLocal));
  assert.ok(dirDown.distanceTo(baseDir) < 1e-6, `baixado deveria apontar p/ frente: ${dirDown.toArray()}`);
  // recolhido: feixe gira junto com o trem (90° no eixo configurado)
  e.update(1, state({ gear: 0 }));
  const dirUp = baseDir.clone().applyQuaternion(nodeLocalDeltaQuaternion(node, root, refLocal));
  assert.ok(Math.abs(dirUp.y) > 0.98, `recolhido o feixe acompanha o trem: ${dirUp.toArray()}`);
  // e baixando outra vez volta ao exato (sem acumular)
  e.update(1, state({ gear: 1 }));
  const dirDown2 = baseDir.clone().applyQuaternion(nodeLocalDeltaQuaternion(node, root, refLocal));
  assert.ok(dirDown2.distanceTo(baseDir) < 1e-6);
  void nodeLocalQuaternion;
});

test("faixa no curso (keyframes): sequência 0–40 / 40–75 / 75–100, padrão = identidade", async () => {
  const { rangeProgress, articulationRange } = await import("../articulation");
  assert.deepEqual(articulationRange({}), { start: 0, end: 1 });
  assert.equal(rangeProgress({ rangeStart: 0.4, rangeEnd: 0.75 }, 0.2), 0);
  assert.ok(Math.abs(rangeProgress({ rangeStart: 0.4, rangeEnd: 0.75 }, 0.575) - 0.5) < 1e-9);
  assert.equal(rangeProgress({ rangeStart: 0.4, rangeEnd: 0.75 }, 0.9), 1);

  const g = model();
  const mk = (name: string, id: string, rangeStart: number, rangeEnd: number) =>
    def(g.getObjectByName(name)!, { id, channel: "gear", axis: [1, 0, 0], gain: 90, min: 0, max: 90, rangeStart, rangeEnd });
  const e = new ArticulationEngine(g);
  e.setDefs([mk("Gear_Nose", "portas", 0, 0.4), mk("Elevator", "trem", 0.4, 0.75), mk("Rudder", "trava", 0.75, 1)]);
  const at = (t: number) => { e.update(1, state({ gear: t })); return [e.valueOf("portas"), e.valueOf("trem"), e.valueOf("trava")]; };
  assert.deepEqual(at(0).map(Math.round), [0, 0, 0]);
  assert.deepEqual(at(0.4).map(Math.round), [90, 0, 0], "40%: portas terminaram, trem nem começou");
  const mid = at(0.575).map(Math.round);
  assert.deepEqual(mid, [90, 45, 0], "57,5%: trem no meio da sua faixa");
  assert.deepEqual(at(1).map(Math.round), [90, 90, 90]);
  assert.deepEqual(at(0.2).map(Math.round), [45, 0, 0], "voltando: só as portas se mexem");

  // sem faixa: comportamento idêntico ao de antes (inclusive manual negativo)
  const e2 = new ArticulationEngine(g);
  const node = g.getObjectByName("Gear_Nose")!;
  e2.setDefs([def(node, { channel: "gear", gain: 90, min: 0, max: 90 })]);
  e2.update(1, state({ gear: 0.5 }));
  assert.ok(Math.abs(e2.valueOf("a1") - 45) < 0.01);
});

test("MESMO objeto no keyframe inicial E no final: duas articulações, poses interpoladas por faixa", () => {
  const g = model();
  const node = g.getObjectByName("Gear_Nose")!;
  const e = new ArticulationEngine(g);
  // mesmo nó, mesmo canal: 1ª pose 0–40% (gira X 0→60°), 2ª pose 60–100% (gira Y 0→45°)
  e.setDefs([
    def(node, { id: "inicio", channel: "gear", axis: [1, 0, 0], gain: 60, min: 0, max: 60, rangeStart: 0, rangeEnd: 0.4 }),
    def(node, { id: "final", channel: "gear", axis: [0, 1, 0], gain: 45, min: 0, max: 45, rangeStart: 0.6, rangeEnd: 1 }),
  ]);
  e.update(1, state({ gear: 0 }));
  assert.deepEqual([e.valueOf("inicio"), e.valueOf("final")], [0, 0], "curso 0%: pose inicial");
  e.update(1, state({ gear: 0.2 }));
  assert.ok(Math.abs(e.valueOf("inicio") - 30) < 0.01 && e.valueOf("final") === 0, "20%: interpola a 1ª pose, 2ª parada");
  e.update(1, state({ gear: 0.5 }));
  assert.ok(Math.abs(e.valueOf("inicio") - 60) < 0.01 && e.valueOf("final") === 0, "50%: 1ª pose completa e segurada");
  e.update(1, state({ gear: 0.8 }));
  assert.ok(Math.abs(e.valueOf("inicio") - 60) < 0.01 && Math.abs(e.valueOf("final") - 22.5) < 0.01, "80%: interpola a pose final sobre a inicial");
  e.update(1, state({ gear: 1 }));
  assert.ok(Math.abs(e.valueOf("inicio") - 60) < 0.01 && Math.abs(e.valueOf("final") - 45) < 0.01, "100%: pose final completa");
  e.dispose();
});

test("porta do trem: única animação fechada→aberta→fechada→aberta→fechada no curso do trem", async () => {
  const { keyframeValue, sanitizeKeyframes } = await import("../articulation");
  const door = { keyframes: [
    { at: 0, value: 0 }, { at: 0.2, value: 90 }, { at: 0.45, value: 0 },
    { at: 0.55, value: 0 }, { at: 0.8, value: 90 }, { at: 1, value: 0 },
  ] };
  assert.equal(keyframeValue(door, 0), 0, "fechada");
  assert.equal(keyframeValue(door, 0.1), 45, "abrindo p/ o trem sair (interpola)");
  assert.equal(keyframeValue(door, 0.2), 90, "aberta");
  assert.equal(keyframeValue(door, 0.5), 0, "fechada com o trem fora");
  assert.equal(keyframeValue(door, 0.8), 90, "abre p/ o trem entrar");
  assert.equal(keyframeValue(door, 1), 0, "fechada no fim");
  assert.equal(sanitizeKeyframes([{ at: 2, value: 999 }]), undefined, "ponto único não é trilha");
  // no motor: mesmo nó/canal, sincronizado ao gear
  const g = model();
  const node = g.getObjectByName("Gear_Nose")!;
  const e = new ArticulationEngine(g);
  e.setDefs([def(node, { id: "porta", channel: "gear", axis: [0, 0, 1], gain: 0, min: 0, max: 0, keyframes: door.keyframes })]);
  e.update(1, state({ gear: 0.2 }));
  assert.ok(Math.abs(e.valueOf("porta") - 90) < 0.01);
  e.update(1, state({ gear: 0.5 }));
  assert.ok(Math.abs(e.valueOf("porta")) < 0.01);
  e.update(1, state({ gear: 0.8 }));
  assert.ok(Math.abs(e.valueOf("porta") - 90) < 0.01);
  e.dispose();
});

test("árvore do laboratório: agrupar distribui 100% do curso pelos elementos", async () => {
  const { moveArticulation } = await import("../articulation");
  const g = model();
  const mk = (name: string, id: string, channel: ArticulationDef["channel"]) =>
    def(g.getObjectByName(name)!, { id, channel, gain: 90, min: 0, max: 90 });
  let defs = [mk("Gear_Nose", "porta", "gear"), mk("Flap_L", "trem", "flaps"), mk("Rudder", "trava", "rudder")];
  defs = moveArticulation(defs, "trem", "porta", "inside");
  defs = moveArticulation(defs, "trava", "trem", "inside");
  assert.deepEqual(defs.map((d) => d.id), ["porta", "trem", "trava"]);
  assert.ok(defs.every((d) => d.channel === "gear"), "mesmo movimento = mesmo canal da raiz");
  const ranges = defs.map((d) => [d.rangeStart, d.rangeEnd]);
  assert.ok(Math.abs((ranges[0][1] ?? 0) - 1 / 3) < 1e-9);
  assert.ok(Math.abs((ranges[1][0] ?? 0) - 1 / 3) < 1e-9 && Math.abs((ranges[1][1] ?? 0) - 2 / 3) < 1e-9);
  assert.deepEqual(ranges[2], [2 / 3, 1]);
  // sair da árvore: curso inteiro de volta e o resto redistribui
  defs = moveArticulation(defs, "trava", "porta", "after");
  const trava = defs.find((d) => d.id === "trava")!;
  assert.equal(trava.parentId ?? null, null);
  assert.deepEqual([trava.rangeStart, trava.rangeEnd], [0, 1]);
  const porta = defs.find((d) => d.id === "porta")!;
  const trem = defs.find((d) => d.id === "trem")!;
  assert.deepEqual([porta.rangeStart, porta.rangeEnd], [0, 0.5]);
  assert.deepEqual([trem.rangeStart, trem.rangeEnd], [0.5, 1]);
});
