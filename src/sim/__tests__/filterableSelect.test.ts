// Combo com filtro ao digitar (pedido do Chris): "gear" acha qualquer
// item que contenha "gear" em qualquer parte do nome.
import { test } from "node:test";
import assert from "node:assert/strict";
import { filterOptions, normalizeSearchText } from "../../lib/filterableSelect";

const nodes = [
  { value: "1", label: "Pivot_Landing_Gear_L (Main_Gear)" },
  { value: "2", label: "Nose_Gear_Door" },
  { value: "3", label: "Aileron_Left" },
  { value: "4", label: "Luz de navegação" },
  { value: "", label: "— prender a um nó do GLB —" },
];

test("digitar gear mostra só itens que contêm gear, em qualquer parte", () => {
  assert.deepEqual(filterOptions(nodes, "gear").map((o) => o.value), ["1", "2"]);
  assert.deepEqual(filterOptions(nodes, "GEAR").map((o) => o.value), ["1", "2"]);
  assert.deepEqual(filterOptions(nodes, "landing").map((o) => o.value), ["1"]);
  assert.deepEqual(filterOptions(nodes, "xyz"), []);
});

test("termo vazio devolve tudo; acento não atrapalha", () => {
  assert.equal(filterOptions(nodes, "").length, nodes.length);
  assert.equal(filterOptions(nodes, "  ").length, nodes.length);
  assert.deepEqual(filterOptions(nodes, "navegacao").map((o) => o.value), ["4"]);
  assert.equal(normalizeSearchText("  Pivô "), "pivo");
});
