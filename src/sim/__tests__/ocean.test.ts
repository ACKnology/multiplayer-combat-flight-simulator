// Oceano realista: modos A/B e curvas que o shader espelha.
// Executar: node scripts/test-flight.mjs (inclui src/sim/__tests__)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_OCEAN_MODE, OCEAN_EDGE_FADE_END_M, OCEAN_EDGE_FADE_START_M, OCEAN_NORMAL_PERIOD_M,
  OCEAN_NORMAL_REPEAT, OCEAN_PLANE_RADIUS_M, OCEAN_SNAP_M,
  oceanAlpha, oceanDepthK, oceanEdgeFade, oceanFoamK, oceanFresnel, oceanMaterialParams,
  oceanRippleFade, sanitizeOceanMode,
} from "../ocean";

test("padrão é o realista; valor salvo inválido cai no padrão", () => {
  assert.equal(DEFAULT_OCEAN_MODE, "realista");
  assert.equal(sanitizeOceanMode("realista"), "realista");
  assert.equal(sanitizeOceanMode("fosco"), "fosco");
  assert.equal(sanitizeOceanMode("espelho"), "espelho");
  assert.equal(sanitizeOceanMode("satelite"), "satelite");
  assert.equal(sanitizeOceanMode(undefined), "realista");
  assert.equal(sanitizeOceanMode("vidro"), "realista");
  assert.equal(sanitizeOceanMode(42), "realista");
});

test("realista não é espelho: fosco, sem metal, ambiente quase nulo", () => {
  const r = oceanMaterialParams("realista");
  assert.ok(r.roughness >= 0.35 && r.roughness <= 0.6, `${r.roughness}`);
  assert.equal(r.metalness, 0);
  assert.ok(r.envMapIntensity <= 0.15, `${r.envMapIntensity}`);
  assert.equal(r.planeVisible, true);
  // o clássico reclamado pelo Chris continua disponível p/ comparar
  const e = oceanMaterialParams("espelho");
  assert.equal(e.roughness, 0.07);
  assert.equal(e.metalness, 0.1);
  assert.equal(e.opacity, 0.5);
  // fosco da etapa 8 e sem-plano (satélite é a água)
  assert.equal(oceanMaterialParams("fosco").roughness, 0.45);
  assert.equal(oceanMaterialParams("fosco").opacity, 0.42);
  assert.equal(oceanMaterialParams("satelite").planeVisible, false);
});

test("cor/alfa por distância da costa: raso claro e transparente, fundo opaco", () => {
  assert.equal(oceanDepthK(0), 0);
  assert.equal(oceanDepthK(900), 1);
  assert.ok(oceanDepthK(200) > 0 && oceanDepthK(200) < oceanDepthK(600));
  const raso = oceanAlpha(0, 1);
  const fundo = oceanAlpha(4000, 1);
  assert.ok(raso < 0.45, `raso ${raso}`);
  assert.ok(fundo > 0.85, `fundo ${fundo}`);
  // sobre terra o plano some (não invade a praia)
  assert.equal(oceanAlpha(0, 0), 0);
  assert.equal(oceanAlpha(4000, 0), 0);
  // transição contínua na borda da máscara, sem degrau p/ piscar
  const a = oceanAlpha(100, 0.3), b = oceanAlpha(100, 0.31);
  assert.ok(Math.abs(b - a) < 0.02, `${a} -> ${b}`);
});

test("Fresnel: céu só de raspão, olhando p/ baixo quase nada", () => {
  assert.ok(oceanFresnel(1) < 0.03, `${oceanFresnel(1)}`); // olhando p/ baixo
  assert.ok(oceanFresnel(0.5) < 0.06, `${oceanFresnel(0.5)}`);
  assert.ok(oceanFresnel(0.05) > 0.7, `${oceanFresnel(0.05)}`); // horizonte
  assert.ok(oceanFresnel(0) <= 1);
});

test("espuma só na linha de contato e some de longe", () => {
  assert.ok(oceanFoamK(10, 1, 500) > 0.5);
  assert.equal(oceanFoamK(500, 1, 500), 0); // mar aberto: sem espuma
  assert.equal(oceanFoamK(10, 0, 500), 0); // sobre terra: sem espuma
  assert.equal(oceanFoamK(10, 1, 20000), 0); // de altitude não cintila
});

test("ondulação detalhada some com a distância; snap não faz o padrão nadar", () => {
  assert.equal(oceanRippleFade(0), 1);
  assert.ok(oceanRippleFade(3000) < 1 && oceanRippleFade(3000) > 0);
  assert.equal(oceanRippleFade(20000), 0);
  // snap múltiplo exato do período do normal map e da grade das ondas
  assert.equal(OCEAN_SNAP_M % OCEAN_NORMAL_PERIOD_M, 0);
  assert.equal(140000 / OCEAN_NORMAL_REPEAT, OCEAN_NORMAL_PERIOD_M);
});

test("borda do plano do mar some em degradê radial, sem retângulo", () => {
  assert.equal(oceanEdgeFade(0), 1);
  assert.equal(oceanEdgeFade(OCEAN_EDGE_FADE_START_M), 1);
  assert.equal(oceanEdgeFade(OCEAN_EDGE_FADE_END_M), 0);
  assert.equal(oceanEdgeFade(OCEAN_PLANE_RADIUS_M), 0);
  // degradê longo e contínuo: nenhum degrau p/ desenhar borda
  let prev = 1;
  for (let d = OCEAN_EDGE_FADE_START_M; d <= OCEAN_EDGE_FADE_END_M; d += 500) {
    const f = oceanEdgeFade(d);
    assert.ok(f <= prev && prev - f < 0.08, `${d}: ${prev} -> ${f}`);
    prev = f;
  }
  // o fade termina antes da borda física do disco
  assert.ok(OCEAN_EDGE_FADE_END_M < OCEAN_PLANE_RADIUS_M);
});
