// Testes da separação lógica de elemento/mesh (Inspector): nó novo nomeado
// por reparenting em runtime, persistido em LabConfig.separations.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  applySeparations, separateObjects, regroupSeparation, nodeRefOf,
  resolveNodeRef, findSeparatedNode, separationIdOf,
} from "../separation";
import { sanitizeSeparations, uniqueSeparationName, type SeparationDef } from "../separationDef";
import { manifestFromLab, validateManifest, labConfigFromManifest } from "../catalog/manifest";
import type { LabConfig } from "../articulation";

function mesh(name: string, x = 0): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  m.name = name;
  m.position.set(x, 0, 0);
  return m;
}

/** Fuselagem > TremEsq > (Perna, Porta grudada, Roda) + TremDir > Porta (homônima) */
function model(): THREE.Group {
  const root = new THREE.Group();
  root.name = "Aviao";
  const fus = new THREE.Group(); fus.name = "Fuselagem";
  const trem = new THREE.Group(); trem.name = "TremEsq"; trem.position.set(-2, -1, 0);
  trem.add(mesh("Perna", 0), mesh("Porta", 0.3), mesh("Roda", 0));
  const tremDir = new THREE.Group(); tremDir.name = "TremDir"; tremDir.position.set(2, -1, 0);
  tremDir.add(mesh("Porta", -0.3));
  fus.add(trem, tremDir);
  root.add(fus);
  root.updateMatrixWorld(true);
  return root;
}

const worldPos = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

test("separar um mesh: nó novo nomeado no mesmo pai, mesmo pivô, mundo intacto", () => {
  const root = model();
  const porta = root.getObjectByName("TremEsq")!.getObjectByName("Porta")!;
  const before = worldPos(porta);
  const def: SeparationDef = {
    id: "sep-1", name: "Porta do trem esquerda",
    sources: [nodeRefOf(root, porta)], parent: null,
  };
  const { applied, skipped } = applySeparations(root, [def]);
  assert.deepEqual(applied, ["sep-1"]);
  assert.deepEqual(skipped, []);
  const group = root.getObjectByName("Porta do trem esquerda")!;
  assert.equal(separationIdOf(group), "sep-1");
  assert.equal(group.parent?.name, "TremEsq");
  assert.equal(group.children[0], porta);
  assert.ok(worldPos(porta).distanceTo(before) < 1e-9, "mesh não se move no mundo");
  // pivô do nó novo = transformação antiga do mesh (articular gira igual)
  assert.ok(Math.abs(group.position.x - 0.3) < 1e-9);
  assert.ok(porta.position.length() < 1e-9);
});

test("aplicação idempotente e origem ausente é pulada sem quebrar", () => {
  const root = model();
  const porta = root.getObjectByName("TremEsq")!.getObjectByName("Porta")!;
  const def: SeparationDef = { id: "sep-1", name: "Porta separada", sources: [nodeRefOf(root, porta)], parent: null };
  applySeparations(root, [def]);
  const again = applySeparations(root, [def]);
  assert.deepEqual(again.applied, ["sep-1"]);
  let count = 0;
  root.traverse((o) => { if (o.name === "Porta separada") count++; });
  assert.equal(count, 1, "não duplica o nó novo");
  const missing: SeparationDef = {
    id: "sep-x", name: "Fantasma",
    sources: [{ name: "NaoExiste", ancestors: [], occurrence: 0 }], parent: null,
  };
  assert.deepEqual(applySeparations(root, [missing]).skipped, ["sep-x"]);
});

test("homônimos: ancestrais distinguem a Porta esquerda da direita", () => {
  const root = model();
  const esquerda = root.getObjectByName("TremEsq")!.getObjectByName("Porta")!;
  const ref = nodeRefOf(root, esquerda);
  assert.deepEqual(ref.ancestors, ["Fuselagem", "TremEsq"]);
  // recarrega um modelo novo (uuids novos): resolve pelo nome+ancestrais
  const root2 = model();
  const resolved = resolveNodeRef(root2, ref)!;
  assert.equal(resolved.parent?.name, "TremEsq");
  const def: SeparationDef = { id: "sep-2", name: "Porta E", sources: [ref], parent: null };
  applySeparations(root2, [def]);
  assert.equal(root2.getObjectByName("TremDir")!.getObjectByName("Porta")!.parent?.name, "TremDir");
});

test("vários meshes num mesmo nó novo + desfazer restaura pai/índice/transformação", () => {
  const root = model();
  const trem = root.getObjectByName("TremEsq")!;
  const perna = trem.getObjectByName("Perna")!;
  const roda = trem.getObjectByName("Roda")!;
  const before = [worldPos(perna), worldPos(roda)];
  const op = separateObjects([perna, roda], "Conjunto do trem", trem, "sep-3")!;
  assert.equal(op.group.children.length, 2);
  assert.ok(worldPos(perna).distanceTo(before[0]) < 1e-9);
  assert.ok(worldPos(roda).distanceTo(before[1]) < 1e-9);
  op.undo();
  assert.equal(perna.parent, trem);
  assert.equal(roda.parent, trem);
  assert.deepEqual(trem.children.map((c) => c.name), ["Perna", "Porta", "Roda"]);
  assert.equal(root.getObjectByName("Conjunto do trem"), undefined);
});

test("reagrupar dissolve o nó novo preservando o mundo; undo reconstrói", () => {
  const root = model();
  const porta = root.getObjectByName("TremEsq")!.getObjectByName("Porta")!;
  const def: SeparationDef = { id: "sep-4", name: "Porta separada", sources: [nodeRefOf(root, porta)], parent: null };
  applySeparations(root, [def]);
  const group = findSeparatedNode(root, def)!;
  const before = worldPos(porta);
  const r = regroupSeparation(group)!;
  assert.equal(porta.parent?.name, "TremEsq");
  assert.ok(worldPos(porta).distanceTo(before) < 1e-9);
  assert.equal(root.getObjectByName("Porta separada"), undefined);
  r.undo();
  assert.equal(porta.parent?.name, "Porta separada");
  assert.ok(worldPos(porta).distanceTo(before) < 1e-9);
});

test("saneamento tolerante: antigo sem campo, entradas inválidas, ids duplicados", () => {
  assert.deepEqual(sanitizeSeparations(undefined), []);
  assert.deepEqual(sanitizeSeparations("lixo"), []);
  const out = sanitizeSeparations([
    { id: "a", name: " Porta ", sources: [{ name: "Porta", ancestors: ["Trem"], occurrence: 0 }], parent: null },
    { id: "a", name: "Outra", sources: [{ name: "Roda" }] },
    { name: "", sources: [{ name: "X" }] },
    { name: "Sem origem", sources: [] },
    null,
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].name, "Porta");
  assert.notEqual(out[0].id, out[1].id);
  assert.equal(uniqueSeparationName("Porta", ["Porta", "Porta 2"]), "Porta 3");
  assert.equal(uniqueSeparationName("  ", []), "Elemento separado");
});

test("manifesto: separação sobrevive ao round-trip e articulação no nó novo é válida", () => {
  const lab: LabConfig = {
    version: 1, aircraftId: "f16", name: "F-16", preset: "none", vehicleType: "aircraft",
    articulations: [{
      id: "a1", label: "Porta do trem", channel: "gear", object: "", objectName: "Porta do trem esquerda",
      axis: [1, 0, 0], reverse: false, neutral: 0, min: 0, max: 90, slew: 0, gain: 90,
      pivot: null, autoPivot: false, enabled: true, manual: null,
    }],
    separations: [{
      id: "sep-9", name: "Porta do trem esquerda",
      sources: [{ name: "Porta", ancestors: ["Fuselagem", "TremEsq"], occurrence: 0 }],
      parent: null,
    }],
    clip: { idx: -1, speed: 1, loop: true }, updatedAt: 0,
  };
  const manifest = manifestFromLab({
    aircraftId: "f16", name: "F-16", lab, scale: 1,
    orientation: { x: 0, y: 0, z: 0 },
    dimensions: { length: 15, wingspan: 10, height: 5 },
  });
  assert.equal(manifest.lab.separations?.[0].name, "Porta do trem esquerda");
  // GLB não tem o nó novo (nasce na carga), mas tem o mesh de origem
  const nodeNames = new Set(["Aviao", "Fuselagem", "TremEsq", "Perna", "Porta", "Roda"]);
  const v = validateManifest(JSON.parse(JSON.stringify(manifest)), { nodeNames });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const back = labConfigFromManifest(v.manifest!);
  assert.equal(back.separations?.[0].sources[0].name, "Porta");
  // manifesto antigo, sem separations: continua válido
  const old = JSON.parse(JSON.stringify(manifest));
  delete old.lab.separations;
  old.lab.articulations = [];
  const vOld = validateManifest(old, { nodeNames });
  assert.equal(vOld.ok, true, JSON.stringify(vOld.errors));
  assert.deepEqual(vOld.manifest!.lab.separations, []);
});

test("corte: os DOIS nomes (A que fica + B que sai) persistem ao recarregar", () => {
  const mk = () => {
    const root = new THREE.Group(); root.name = "Aviao";
    const asa = mesh("Asa", 0); root.add(asa); root.updateMatrixWorld(true);
    return { root, asa };
  };
  const { root, asa } = mk();
  const def: SeparationDef = {
    id: "cut-1", name: "Asa esquerda",
    sources: [nodeRefOf(root, asa)], parent: null,
    cut: { normal: [1, 0, 0], constant: 0, nameB: "Ponta da asa" },
  };
  // recarrega: modelo novo do GLB + definição saneada (sessão/catálogo)
  const fresh = mk().root;
  const [saved] = sanitizeSeparations(JSON.parse(JSON.stringify([def])));
  assert.equal(saved.name, "Asa esquerda");
  assert.equal(saved.cut?.nameB, "Ponta da asa");
  assert.deepEqual(applySeparations(fresh, [saved]).applied, ["cut-1"]);
  assert.ok(fresh.getObjectByName("Asa esquerda"), "parte A com o nome dado");
  assert.ok(fresh.getObjectByName("Ponta da asa"), "parte B com o nome dado");
  assert.equal(fresh.getObjectByName("Asa"), undefined, "mesh original virou as duas partes");
  // reaplicar (já aplicado) mantém os dois nomes, sem duplicar
  applySeparations(fresh, [saved]);
  let a = 0, b = 0;
  fresh.traverse((o) => { if (o.name === "Asa esquerda") a++; if (o.name === "Ponta da asa") b++; });
  assert.equal(a, 2); // grupo A + mesh filho homônimo
  assert.equal(b, 2); // grupo B + mesh filho homônimo
});

test("separar nomeando as duas partes: que sai + que fica persistem ao recarregar", () => {
  const root = model();
  const trem = root.getObjectByName("TremEsq")!;
  const porta = trem.getObjectByName("Porta")!;
  const def: SeparationDef = {
    id: "sep-rest", name: "Porta do trem esquerda",
    sources: [nodeRefOf(root, porta)], parent: null,
    restName: "Trem esquerdo completo", restTarget: nodeRefOf(root, trem),
  };
  const fresh = model();
  const [saved] = sanitizeSeparations(JSON.parse(JSON.stringify([def])));
  assert.equal(saved.restName, "Trem esquerdo completo");
  assert.equal(saved.restTarget?.name, "TremEsq");
  applySeparations(fresh, [saved]);
  assert.ok(fresh.getObjectByName("Porta do trem esquerda"), "parte que sai");
  assert.ok(fresh.getObjectByName("Trem esquerdo completo"), "objeto que fica renomeado");
  assert.equal(fresh.getObjectByName("TremEsq"), undefined);
  // a porta separada continua dentro do restante renomeado
  assert.equal(fresh.getObjectByName("Porta do trem esquerda")!.parent?.name, "Trem esquerdo completo");
});

test("renomear qualquer nó (renameOnly) persiste ao recarregar, sem separar", () => {
  const root = model();
  const roda = root.getObjectByName("TremEsq")!.getObjectByName("Roda")!;
  const def: SeparationDef = {
    id: "ren-1", name: "Roda dianteira esquerda",
    sources: [nodeRefOf(root, roda)], parent: null, renameOnly: true,
  };
  const fresh = model();
  const [saved] = sanitizeSeparations(JSON.parse(JSON.stringify([def])));
  assert.equal(saved.renameOnly, true);
  assert.deepEqual(applySeparations(fresh, [saved]).applied, ["ren-1"]);
  const renamed = fresh.getObjectByName("Roda dianteira esquerda")!;
  assert.equal(renamed.parent?.name, "TremEsq", "só renomeou, não separou");
  assert.equal(fresh.getObjectByName("TremDir")!.getObjectByName("Porta")!.name, "Porta");
  // reaplicar é idempotente
  assert.deepEqual(applySeparations(fresh, [saved]).applied, ["ren-1"]);
});

test("contorno desenhado: laço/janela separam dentro × fora e persistem ao recarregar", async () => {
  const { splitGeometryByRegion, pointInPolygon2D } = await import("../separation");
  // polígono côncavo (L): dentro dos braços, fora do entalhe
  const lShape: [number, number][] = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
  assert.equal(pointInPolygon2D(0.5, 0.5, lShape), true);
  assert.equal(pointInPolygon2D(1.5, 1.5, lShape), false);
  assert.equal(pointInPolygon2D(3, 0.5, lShape), false);

  const mk = () => {
    const root = new THREE.Group(); root.name = "Aviao";
    const asa = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2, 4, 4, 4), new THREE.MeshStandardMaterial());
    asa.name = "Asa"; root.add(asa); root.updateMatrixWorld(true);
    return { root, asa };
  };
  // janela sobre a metade direita (x > 0, vista de frente: u=X, v=Y)
  const region = {
    kind: "rect" as const,
    origin: [0, 0, 0] as [number, number, number],
    u: [1, 0, 0] as [number, number, number],
    v: [0, 1, 0] as [number, number, number],
    polygon: [[0.1, -2], [2, -2], [2, 2], [0.1, 2]] as [number, number][],
    nameB: "Ponta da asa",
  };
  const halves = splitGeometryByRegion(mk().asa.geometry, region)!;
  assert.ok(halves, "janela divide a malha");
  const triCount = (g: THREE.BufferGeometry) => g.getAttribute("position").count / 3;
  assert.ok(triCount(halves[0]) > 0 && triCount(halves[1]) > 0, "fora e dentro têm triângulos");
  // contorno que pega tudo ou nada não separa
  assert.equal(splitGeometryByRegion(mk().asa.geometry, { ...region, polygon: [[-9, -9], [9, -9], [9, 9], [-9, 9]] }), null);
  assert.equal(splitGeometryByRegion(mk().asa.geometry, { ...region, polygon: [[9, 9], [10, 9], [10, 10], [9, 10]] }), null);

  const { root, asa } = mk();
  const def: SeparationDef = {
    id: "reg-1", name: "Asa esquerda",
    sources: [nodeRefOf(root, asa)], parent: null, region,
  };
  const fresh = mk().root;
  const [saved] = sanitizeSeparations(JSON.parse(JSON.stringify([def])));
  assert.equal(saved.region?.kind, "rect");
  assert.equal(saved.region?.nameB, "Ponta da asa");
  assert.deepEqual(applySeparations(fresh, [saved]).applied, ["reg-1"]);
  assert.ok(fresh.getObjectByName("Asa esquerda"), "parte A (fora da janela)");
  assert.ok(fresh.getObjectByName("Ponta da asa"), "parte B (dentro da janela)");
  assert.equal(fresh.getObjectByName("Asa"), undefined);
  // região inválida (polígono degenerado) é descartada no saneamento
  const [bad] = sanitizeSeparations([{ ...def, region: { ...region, polygon: [[0, 0], [1, 0]] } }]);
  assert.equal(bad.region, undefined);
});
