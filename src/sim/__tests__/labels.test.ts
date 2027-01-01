// Etiquetas de aeronave: UMA por aeronave, sem acumular na
// reutilização de modelo (pool ADS-B), troca p/ GLB ou respawn.
// Regressão do relato do Chris (01/01/2027): a etiqueta viajava
// dentro do grupo devolvido ao pool e somava uma a cada reuso.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  attachSingleLabel, isAircraftLabel, makeLabel, stripAircraftLabels,
} from "../models";

const countLabels = (root: THREE.Object3D) => {
  let n = 0;
  root.traverse((o) => { if (o !== root && isAircraftLabel(o)) n++; });
  return n;
};

test("attachSingleLabel garante exatamente uma etiqueta", () => {
  const g = new THREE.Group();
  attachSingleLabel(g, makeLabel("AAA", "#fff", "B738"));
  attachSingleLabel(g, makeLabel("BBB", "#fff", "A320"));
  attachSingleLabel(g, makeLabel("CCC", "#fff", "E195"));
  assert.equal(countLabels(g), 1);
});

test("modelo reciclado do pool não traz etiqueta da aeronave anterior", () => {
  const g = new THREE.Group();
  // aeronave anterior sai: etiqueta removida antes do pool
  attachSingleLabel(g, makeLabel("VELHO", "#fcd34d", "B738"));
  stripAircraftLabels(g);
  assert.equal(countLabels(g), 0);
  // mesmo se algo escapar, pendurar a nova limpa as antigas
  g.add(makeLabel("RESIDUO1"));
  g.add(makeLabel("RESIDUO2"));
  attachSingleLabel(g, makeLabel("NOVO", "#fcd34d", "A319"));
  assert.equal(countLabels(g), 1);
});

test("mover a etiqueta p/ outro grupo (GLB) não duplica nem descarta a que fica", () => {
  const procedural = new THREE.Group();
  const glb = new THREE.Group();
  const label = makeLabel("XYZ", "#86efac", "B738");
  attachSingleLabel(procedural, label);
  glb.add(makeLabel("RESIDUO"));
  label.removeFromParent();
  stripAircraftLabels(procedural);
  attachSingleLabel(glb, label);
  assert.equal(countLabels(procedural), 0);
  assert.equal(countLabels(glb), 1);
  assert.ok(label.parent === glb);
  assert.ok(label.material.map, "material da etiqueta preservado na troca");
});

test("stripAircraftLabels limpa etiquetas aninhadas", () => {
  const g = new THREE.Group();
  const inner = new THREE.Group();
  inner.add(makeLabel("A"));
  g.add(inner);
  g.add(makeLabel("B"));
  assert.equal(stripAircraftLabels(g), 2);
  assert.equal(countLabels(g), 0);
});
