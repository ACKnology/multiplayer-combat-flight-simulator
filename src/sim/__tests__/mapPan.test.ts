// Centro inicial e arrasto do Mapa Real: abrir centra na aeronave (nunca
// numa cidade fixa) e arrastar é relativo, sem salto para São Paulo.
// Executar: node scripts/test-flight.mjs (inclui src/sim/__tests__)
import { test } from "node:test";
import assert from "node:assert/strict";
import { initialMapCenter, panCenter } from "../../lib/mapPan";

// São João da Barra/RJ (perto de Atafona) — bem longe de São Paulo
const SELF = { lat: -21.64, lon: -41.05 };
const SAO_PAULO = { lat: -23.43, lon: -46.47 };

test("abrir o mapa centra na aeronave, não em São Paulo", () => {
  assert.deepEqual(initialMapCenter(SELF, null), SELF);
  assert.notDeepEqual(initialMapCenter(SELF, null), SAO_PAULO);
});

test("acompanhando voo ADS-B, o centro inicial é o voo acompanhado", () => {
  const followed = { lat: -22.81, lon: -43.25 };
  assert.deepEqual(initialMapCenter(SELF, followed), followed);
});

test("sem posição conhecida não inventa centro", () => {
  assert.equal(initialMapCenter(null, null), null);
  assert.equal(initialMapCenter(undefined, undefined), null);
  assert.equal(initialMapCenter({ lat: NaN, lon: 0 }, null), null);
});

test("arrasto zero não move o centro (sem salto ao pegar o mapa)", () => {
  const c = panCenter(SELF, 0, 0, 12);
  assert.ok(Math.abs(c.lat - SELF.lat) < 1e-9, `${c.lat}`);
  assert.ok(Math.abs(c.lon - SELF.lon) < 1e-9, `${c.lon}`);
});

test("arrasto pequeno move pouco, a partir de onde está", () => {
  // 100px para a direita em z12: centro anda ~0,034° para oeste, e só isso
  const c = panCenter(SELF, 100, 0, 12);
  assert.ok(c.lon < SELF.lon && SELF.lon - c.lon < 0.05, `${c.lon}`);
  assert.ok(Math.abs(c.lat - SELF.lat) < 1e-9);
  // longe de São Paulo: nada de saltar 5° de longitude
  assert.ok(Math.abs(c.lon - SAO_PAULO.lon) > 4);
});

test("direções do pan: arrastar p/ baixo traz o norte; p/ esquerda, o leste", () => {
  const down = panCenter(SELF, 0, 200, 12);
  assert.ok(down.lat > SELF.lat, `${down.lat}`); // centro vai para o norte
  const left = panCenter(SELF, -200, 0, 12);
  assert.ok(left.lon > SELF.lon, `${left.lon}`); // centro vai para leste
});

test("pan é reversível e proporcional ao zoom", () => {
  const moved = panCenter(SELF, 300, -150, 12);
  const back = panCenter(moved, -300, 150, 12);
  assert.ok(Math.abs(back.lat - SELF.lat) < 1e-9);
  assert.ok(Math.abs(back.lon - SELF.lon) < 1e-9);
  // mesmo arrasto em zoom maior move menos graus
  const z10 = panCenter(SELF, 100, 0, 10);
  const z14 = panCenter(SELF, 100, 0, 14);
  assert.ok(SELF.lon - z10.lon > (SELF.lon - z14.lon) * 10);
});

test("longitude normalizada ao cruzar o antimeridiano", () => {
  const c = panCenter({ lat: 0, lon: 179.9 }, -5000, 0, 8);
  assert.ok(c.lon >= -180 && c.lon < 180, `${c.lon}`);
});
