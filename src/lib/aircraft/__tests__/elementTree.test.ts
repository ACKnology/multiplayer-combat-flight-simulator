// Testes da árvore de elementos do Inspector (ordem + agrupamento).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  flattenTree, moveTreeItem, moveTreeItemBy, ungroupTreeItem, removeTreeItem,
  sanitizeTree, subtreeIds, treeRootId, distributeCourseRanges, ensureUniqueTreeIds, type TreeItem,
} from "../elementTree";

const item = (id: string, parentId: string | null = null): TreeItem => ({ id, parentId });
const ids = (xs: TreeItem[]) => xs.map((x) => x.id);

test("reordenar arrastando para cima/baixo troca entre irmãos (luzes semelhantes juntas)", () => {
  const lights = [item("nav-esq"), item("beacon"), item("nav-dir"), item("strobe")];
  const moved = moveTreeItem(lights, "nav-dir", "beacon", "before");
  assert.deepEqual(ids(moved), ["nav-esq", "nav-dir", "beacon", "strobe"]);
  const byKey = moveTreeItemBy(moved, "nav-dir", -1);
  assert.deepEqual(ids(byKey), ["nav-dir", "nav-esq", "beacon", "strobe"]);
  assert.deepEqual(ids(moveTreeItemBy(byKey, "nav-dir", -1)), ids(byKey), "já é o primeiro: não muda");
});

test("soltar sobre outro agrupa em árvore; subárvore vai junto e indenta", () => {
  let arts = [item("porta"), item("trem"), item("trava"), item("flap")];
  arts = moveTreeItem(arts, "trem", "porta", "inside");
  arts = moveTreeItem(arts, "trava", "trem", "inside");
  assert.deepEqual(ids(arts), ["porta", "trem", "trava", "flap"]);
  const flat = flattenTree(arts);
  assert.deepEqual(flat.map((f) => f.depth), [0, 1, 2, 0]);
  assert.equal(flat[0].hasChildren, true);
  assert.deepEqual(subtreeIds(arts, "porta"), ["porta", "trem", "trava"]);
  assert.equal(treeRootId(arts, "trava"), "porta");
  // não agrupa dentro do próprio descendente nem em si mesmo
  assert.deepEqual(ids(moveTreeItem(arts, "porta", "trava", "inside")), ids(arts));
  assert.deepEqual(ids(moveTreeItem(arts, "porta", "porta", "inside")), ids(arts));
  // reordenar a raiz leva a árvore inteira
  assert.deepEqual(ids(moveTreeItem(arts, "flap", "porta", "before")), ["flap", "porta", "trem", "trava"]);
});

test("desagrupar vira irmão do pai; remover promove os filhos", () => {
  let arts = [item("porta"), item("trem", "porta"), item("trava", "trem"), item("flap")];
  arts = ungroupTreeItem(arts, "trem");
  assert.deepEqual(ids(arts), ["porta", "trem", "trava", "flap"]);
  assert.equal(arts.find((x) => x.id === "trem")?.parentId, null);
  assert.equal(arts.find((x) => x.id === "trava")?.parentId, "trem");
  const removed = removeTreeItem(arts, "trem");
  assert.deepEqual(ids(removed), ["porta", "trava", "flap"]);
  assert.equal(removed.find((x) => x.id === "trava")?.parentId, null);
});

test("saneamento: pai inexistente, auto-pai e ciclo viram raiz", () => {
  const bad = [item("a", "sumiu"), item("b", "b"), item("c", "d"), item("d", "c")];
  const clean = sanitizeTree(bad);
  assert.equal(clean.find((x) => x.id === "a")?.parentId, null);
  assert.equal(clean.find((x) => x.id === "b")?.parentId, null);
  // ciclo c↔d quebrado (pelo menos um vira raiz) e a árvore achata sem travar
  assert.equal(flattenTree(bad).length, 4);
});

test("curso 0–100% distribuído pelos elementos da árvore, em ordem", () => {
  const ranges = distributeCourseRanges(["porta", "trem", "trava", "luz"]);
  assert.deepEqual(ranges.get("porta"), { rangeStart: 0, rangeEnd: 0.25 });
  assert.deepEqual(ranges.get("trem"), { rangeStart: 0.25, rangeEnd: 0.5 });
  assert.deepEqual(ranges.get("luz"), { rangeStart: 0.75, rangeEnd: 1 });
  assert.deepEqual(distributeCourseRanges(["solo"]).get("solo"), { rangeStart: 0, rangeEnd: 1 });
});

test("ids duplicados ganham sufixo; pai aponta para a primeira ocorrência", () => {
  const out = ensureUniqueTreeIds([item("luz0"), item("luz0"), item("filha", "luz0")]);
  assert.deepEqual(ids(out), ["luz0", "luz0-2", "filha"]);
  assert.equal(out[2].parentId, "luz0");
});
