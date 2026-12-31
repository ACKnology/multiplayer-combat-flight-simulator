// Histórico do Inspector: descrição automática, agrupamento por dia e
// fallback local (o log principal é a tabela inspector_history no banco).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  describeSnapshotDiff, groupHistoryByDay, snapshotKey,
  loadLocalHistory, appendLocalHistory, type InspectorHistoryEntry,
} from "../inspectorHistory";

const entry = (createdAt: string, description: string): InspectorHistoryEntry => ({
  id: null, aircraftId: "b737", modelKey: "b737", kind: "alteracao",
  description, snapshot: {}, createdAt, source: "local",
});

test("describeSnapshotDiff nomeia separação, pose e câmera; igual = null", () => {
  const base = { lab: { articulations: [{ id: "a" }], separations: [] }, cockpit: { eye: [0, 1, 0] }, lights: [] };
  assert.equal(describeSnapshotDiff(base, JSON.parse(JSON.stringify(base))), null);
  const sep = { ...base, lab: { articulations: [{ id: "a" }], separations: [{ name: "porta-esq" }] } };
  assert.match(describeSnapshotDiff(base, sep)!, /Separação\/corte\/renomeação: porta-esq/);
  const pose = { ...base, lab: { articulations: [{ id: "a", neutral: 90 }], separations: [] } };
  assert.match(describeSnapshotDiff(base, pose)!, /Poses\/articulações/);
  const cam = { ...base, cockpit: { eye: [0, 1.2, 0.3] } };
  assert.match(describeSnapshotDiff(base, cam)!, /Câmera do cockpit/);
  assert.equal(describeSnapshotDiff(null, base), "Estado inicial do modelo");
  // updatedAt volátil não conta como alteração
  assert.equal(snapshotKey({ lab: { updatedAt: 1 } }), snapshotKey({ lab: { updatedAt: 2 } }));
});

test("groupHistoryByDay separa os dias, mais recente primeiro", () => {
  const groups = groupHistoryByDay([
    entry("2026-12-31T13:00:00", "hoje tarde"),
    entry("2026-12-31T09:00:00", "hoje manhã"),
    entry("2026-12-30T22:00:00", "ontem"),
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].day, "2026-12-31");
  assert.equal(groups[0].entries.length, 2);
  assert.equal(groups[1].day, "2026-12-30");
});

test("fallback local guarda e relê por modelo", () => {
  const key = `teste-${Date.now()}`;
  appendLocalHistory({ ...entry(new Date().toISOString(), "cortou mesh"), modelKey: key });
  const list = loadLocalHistory(key);
  assert.equal(list.length, 1);
  assert.equal(list[0].description, "cortou mesh");
  assert.equal(loadLocalHistory(`${key}-outro`).length, 0);
});

test("describeSnapshotDiff nomeia ordem/agrupamento em árvore", () => {
  const prev = {
    lab: { articulations: [{ id: "porta" }, { id: "trem" }], separations: [] },
    lights: [{ id: "nav-esq" }, { id: "beacon" }, { id: "nav-dir" }],
  };
  const grouped = {
    lab: { articulations: [{ id: "porta" }, { id: "trem", parentId: "porta", rangeStart: 0.5, rangeEnd: 1 }], separations: [] },
    lights: [{ id: "nav-esq" }, { id: "nav-dir" }, { id: "beacon" }],
  };
  const desc = describeSnapshotDiff(prev, grouped)!;
  assert.match(desc, /Ordem\/agrupamento em árvore: articulações, luzes/);
  assert.match(desc, /curso 0–100% redistribuído pela árvore/);
  assert.doesNotMatch(desc, /Luzes ajustado/);
});
