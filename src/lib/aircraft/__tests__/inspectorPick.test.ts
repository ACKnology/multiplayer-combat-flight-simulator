import { test } from "node:test";
import assert from "node:assert/strict";
import { findArticulationForChain, isClickGesture, pickAnchorId, resolvePickTag } from "../inspectorPick";

test("clique sem arrastar seleciona; arrastar (orbit) não", () => {
  assert.equal(isClickGesture(100, 100, 0, 102, 101, 200), true);
  assert.equal(isClickGesture(100, 100, 0, 100, 100, 50), true);
  // arrasto de orbit: andou muito
  assert.equal(isClickGesture(100, 100, 0, 180, 100, 200), false);
  assert.equal(isClickGesture(100, 100, 0, 100, 130, 200), false);
  // apertou e segurou (não é clique)
  assert.equal(isClickGesture(100, 100, 0, 101, 100, 5000), false);
  assert.equal(isClickGesture(Number.NaN, 0, 0, 0, 0, 0), false);
});

test("etiqueta do marcador: primeira válida subindo os ancestrais", () => {
  assert.deepEqual(resolvePickTag([null, undefined, { kind: "light", index: 2 }]), { kind: "light", index: 2 });
  assert.deepEqual(resolvePickTag([{ kind: "exhaust", index: 0 }]), { kind: "exhaust", index: 0 });
  assert.deepEqual(resolvePickTag([{ kind: "cockpit" }]), { kind: "cockpit" });
  assert.equal(resolvePickTag([null, { kind: "light" }, { kind: "outra", index: 1 }]), null);
  assert.equal(resolvePickTag([{ kind: "light", index: -1 }]), null);
  assert.equal(resolvePickTag([]), null);
});

test("peça clicada acha a articulação subindo pelos ancestrais (a mais próxima)", () => {
  const defs = [
    { id: "trem", object: "uuid-gear", objectName: "MainGear_L" },
    { id: "porta", object: "", objectName: "GearDoor_L" },
    { id: "aileron", object: "uuid-ail", objectName: "Aileron_L" },
  ];
  // malha filha do nó do trem
  assert.equal(
    findArticulationForChain(defs, [
      { uuid: "uuid-mesh", name: "tire_mesh" },
      { uuid: "uuid-gear", name: "MainGear_L" },
      { uuid: "uuid-root", name: "F15" },
    ])?.id,
    "trem",
  );
  // sem uuid na def (config de arquivo): casa pelo nome
  assert.equal(findArticulationForChain(defs, [{ uuid: "x", name: "GearDoor_L" }])?.id, "porta");
  // duas articulações na cadeia: vale a mais próxima da peça
  assert.equal(
    findArticulationForChain(defs, [
      { uuid: "uuid-ail", name: "Aileron_L" },
      { uuid: "uuid-gear", name: "MainGear_L" },
    ])?.id,
    "aileron",
  );
  // peça sem articulação: null (seleciona o nó na hierarquia)
  assert.equal(findArticulationForChain(defs, [{ uuid: "u", name: "Fuselage" }]), null);
});

test("âncora do quadrinho no painel por tipo de seleção", () => {
  assert.equal(pickAnchorId({ kind: "light", index: 3 }), "insp-light-3");
  assert.equal(pickAnchorId({ kind: "exhaust", index: 1 }), "insp-exhaust-1");
  assert.equal(pickAnchorId({ kind: "cockpit" }), "insp-cockpit-camera");
  assert.equal(pickAnchorId({ kind: "articulation", id: "art-9" }), "insp-art-art-9");
  assert.equal(pickAnchorId({ kind: "node", nodeUuid: "abc" }), "insp-node-abc");
});
