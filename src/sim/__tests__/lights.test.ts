// Luzes externas: procedural = GLB/custom = NPC (item 14).
// Executar: node scripts/test-flight.mjs (inclui src/sim/__tests__)
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  BLOOM_THRESHOLD, LIGHT_HDR_PEAK, aircraftLightGroup, applyLightBrightness,
  beaconOnAt, clampLightBrightness, gearGatedLightOn, clampLightLens, getLightBrightness, lightHdrColor,
  lightHaloSize, setLightBrightness, strobeOnAt, type AircraftLightKind,
} from "../models";

const KINDS: AircraftLightKind[] = ["nav", "beacon", "strobe", "landing", "taxi"];

test("cor CSS vira HDR acima do limiar do bloom, com o pico do tipo", () => {
  for (const kind of KINDS) {
    for (const color of ["#ffffff", "#ff2a2a", "#22ff55", "#fff4e0", "#660000"]) {
      const c = lightHdrColor(kind, color);
      assert.equal(Math.max(...c), LIGHT_HDR_PEAK[kind], `${kind} ${color}`);
      assert.ok(Math.max(...c) > BLOOM_THRESHOLD, `${kind} ${color} abaixo do bloom`);
    }
  }
  assert.deepEqual(lightHdrColor("strobe", "#ffffff"), [8, 8, 8]); // igual ao procedural
  assert.deepEqual(lightHdrColor("nav", [7, 0.3, 0.2]), [7, 0.3, 0.2]); // tupla HDR passa direto
  assert.ok(Math.max(...lightHdrColor("beacon")) > BLOOM_THRESHOLD); // padrão vermelho
  assert.ok(Math.max(...lightHdrColor("nav", "#000000")) > BLOOM_THRESHOLD); // preto cai no padrão
});

test("halo escala com a envergadura na proporção do procedural", () => {
  assert.equal(lightHaloSize("nav", 10), 2.75); // meia-envergadura 5 × 0,55
  assert.equal(lightHaloSize("strobe", 10), 2.75 * 1.4);
  assert.equal(lightHaloSize("nav", 2), 1.5); // mínimo
  assert.equal(lightHaloSize("beacon", 10), 1.6);
  assert.equal(lightHaloSize("beacon", 100), 2.6); // teto
  assert.equal(lightHaloSize("landing", 10), 2.6);
  assert.ok(lightHaloSize("nav", 36) > lightHaloSize("nav", 10));
  assert.ok(lightHaloSize("strobe", 36) > lightHaloSize("nav", 36));
});

test("strobe é flash duplo forte e beacon é pulso, nos ritmos do procedural", () => {
  assert.equal(strobeOnAt(0), true);
  assert.equal(strobeOnAt(69), true);
  assert.equal(strobeOnAt(70), false);
  assert.equal(strobeOnAt(149), false);
  assert.equal(strobeOnAt(150), true); // segundo flash
  assert.equal(strobeOnAt(219), true);
  assert.equal(strobeOnAt(220), false);
  assert.equal(strobeOnAt(1500), true); // repete a cada 1,5 s
  assert.equal(beaconOnAt(0), true);
  assert.equal(beaconOnAt(139), true);
  assert.equal(beaconOnAt(140), false);
  assert.equal(beaconOnAt(1100), true);
});

test("grupo da luz: lente HDR + halo aditivo do tamanho certo", () => {
  setLightBrightness(1);
  const g = aircraftLightGroup({ kind: "strobe", color: "#ffffff", span: 10 });
  assert.equal(g.children.length, 2);
  const [lens, halo] = g.children as [THREE.Mesh, THREE.Sprite];
  assert.equal((lens.material as THREE.MeshBasicMaterial).color.r, 8);
  assert.ok(halo.isSprite);
  assert.equal(halo.scale.x, lightHaloSize("strobe", 10));
  assert.equal((halo.material as THREE.SpriteMaterial).blending, THREE.AdditiveBlending);
  assert.equal((halo.material as THREE.SpriteMaterial).color.r, 8);
});

test("tamanho da lente por luz: bolinha maior/menor, clamp 10-400%, antigo = 100%", () => {
  assert.equal(clampLightLens(undefined), 1);
  assert.equal(clampLightLens(Number.NaN), 1);
  assert.equal(clampLightLens(0), 0.1);
  assert.equal(clampLightLens(99), 4);
  const raio = (lensScale?: number) => {
    const g = aircraftLightGroup({ kind: "nav", color: "#ff2a2a", span: 10, bulbRadius: 0.11, lensScale });
    const geo = (g.children[0] as THREE.Mesh).geometry as THREE.SphereGeometry;
    return geo.parameters.radius;
  };
  assert.ok(Math.abs(raio() - 0.11) < 1e-9, "sem lensSize = raio atual");
  assert.ok(Math.abs(raio(2) - 0.22) < 1e-9, "200% dobra a bolinha");
  assert.ok(Math.abs(raio(0.1) - 0.011) < 1e-9, "10% encolhe a bolinha");
  assert.ok(Math.abs(raio(99) - 0.44) < 1e-9, "acima de 400% ajusta ao limite");
});

test("brilho: padrão 1 (forte atual), clamp e reaplicação às luzes existentes/futuras", () => {
  assert.equal(clampLightBrightness(undefined), 1);
  assert.equal(clampLightBrightness(Number.NaN), 1);
  assert.equal(clampLightBrightness(0), 0.1);
  assert.equal(clampLightBrightness(99), 2);
  const scene = new THREE.Group();
  const nav = aircraftLightGroup({ kind: "nav", color: "#ff2a2a", span: 10, brightness: 1 });
  scene.add(nav);
  const lensColor = () => ((nav.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color;
  assert.equal(Math.max(lensColor().r, lensColor().g, lensColor().b), 7);
  applyLightBrightness(scene, 0.5);
  assert.equal(getLightBrightness(), 0.5);
  assert.equal(Math.max(lensColor().r, lensColor().g, lensColor().b), 3.5);
  // luz criada depois (NPC/GLB novo) já nasce no brilho vigente
  const strobe = aircraftLightGroup({ kind: "strobe", color: "#ffffff", span: 10 });
  assert.equal(((strobe.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.r, 4);
  applyLightBrightness(scene, 1); // restaura p/ não vazar p/ outros testes
  assert.equal(Math.max(lensColor().r, lensColor().g, lensColor().b), 7);
});

test("intensidade por luz multiplica o brilho global (furtiva fraca x comercial forte)", async () => {
  const { clampLightIntensity } = await import("../models");
  assert.equal(clampLightIntensity(undefined), 1);
  assert.equal(clampLightIntensity(Number.NaN), 1);
  assert.equal(clampLightIntensity(-1), 0);
  assert.equal(clampLightIntensity(99), 3);
  setLightBrightness(1);
  const scene = new THREE.Group();
  const fraca = aircraftLightGroup({ kind: "nav", color: "#ff2a2a", span: 10, intensity: 0.1 });
  const forte = aircraftLightGroup({ kind: "nav", color: "#ff2a2a", span: 10, intensity: 2.5 });
  const padrao = aircraftLightGroup({ kind: "nav", color: "#ff2a2a", span: 10 });
  scene.add(fraca, forte, padrao);
  const pico = (g: THREE.Group) => {
    const c = ((g.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color;
    return Math.max(c.r, c.g, c.b);
  };
  assert.ok(Math.abs(pico(fraca) - 0.7) < 1e-6, `furtiva 10% de 7 = 0,7, veio ${pico(fraca)}`);
  assert.ok(Math.abs(pico(forte) - 17.5) < 1e-6, `comercial 250% de 7 = 17,5, veio ${pico(forte)}`);
  assert.equal(pico(padrao), 7); // sem intensidade = 100%, comportamento atual
  // halo acompanha a mesma intensidade
  const hc = ((fraca.children[1] as THREE.Sprite).material as THREE.SpriteMaterial).color;
  const haloPico = Math.max(hc.r, hc.g, hc.b);
  assert.ok(Math.abs(haloPico - 0.7) < 1e-6);
  // mexer no brilho global mantém a proporção de cada luz
  applyLightBrightness(scene, 0.5);
  assert.ok(Math.abs(pico(fraca) - 0.35) < 1e-6);
  assert.ok(Math.abs(pico(forte) - 8.75) < 1e-6);
  assert.equal(pico(padrao), 3.5);
  applyLightBrightness(scene, 1); // restaura p/ não vazar p/ outros testes
});

test("HDR/halo por luz: navegação sem HDR/halo, strobe com tudo; antigo = atual", async () => {
  const { clampLightHalo, lightLensColor } = await import("../models");
  assert.equal(clampLightHalo(undefined), 1);
  assert.equal(clampLightHalo(Number.NaN), 1);
  assert.equal(clampLightHalo(-1), 0);
  assert.equal(clampLightHalo(99), 3);
  // sem HDR: pico 1, abaixo do bloom (sem flash); com HDR: pico do tipo
  assert.equal(Math.max(...lightLensColor("nav", "#ff2a2a", false)), 1);
  assert.ok(Math.max(...lightLensColor("nav", "#ff2a2a", false)) < BLOOM_THRESHOLD);
  assert.equal(Math.max(...lightLensColor("strobe", "#ffffff", true)), 8);
  assert.equal(Math.max(...lightLensColor("strobe", "#ffffff")), 8); // ausente = ligado
  setLightBrightness(1);
  const nav = aircraftLightGroup({ kind: "nav", color: "#ff2a2a", span: 10, hdr: false, haloScale: 0 });
  assert.equal(nav.children.length, 1, "halo 0% = sem sprite de halo");
  const nc = ((nav.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color;
  assert.equal(Math.max(nc.r, nc.g, nc.b), 1);
  const strobe = aircraftLightGroup({ kind: "strobe", color: "#ffffff", span: 10, hdr: true, haloScale: 2 });
  assert.equal(strobe.children.length, 2);
  assert.equal(((strobe.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.r, 8);
  assert.equal((strobe.children[1] as THREE.Sprite).scale.x, lightHaloSize("strobe", 10) * 2);
  const padrao = aircraftLightGroup({ kind: "nav", color: "#ff2a2a", span: 10 });
  assert.equal(padrao.children.length, 2, "sem hdr/halo = comportamento atual");
  assert.equal((padrao.children[1] as THREE.Sprite).scale.x, lightHaloSize("nav", 10));
  // intensidade e brilho global continuam multiplicando com HDR desligado
  const fraca = aircraftLightGroup({ kind: "nav", color: "#ff2a2a", span: 10, hdr: false, haloScale: 0.5, intensity: 0.5 });
  const fc = ((fraca.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color;
  assert.equal(Math.max(fc.r, fc.g, fc.b), 0.5);
  assert.equal((fraca.children[1] as THREE.Sprite).scale.x, lightHaloSize("nav", 10) * 0.5);
});

test("Inspector: prévia das luzes em tempo real na vista normal (regressão)", async () => {
  // Causa do relato: na vista normal só havia esferinha fixa de marcador;
  // LIGADA/HDR/HALO/INTENSIDADE só apareciam com TESTAR LUZES ligado.
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/components/AircraftInspector.tsx", "utf8");
  const preview = src.slice(src.indexOf("Prévia das luzes no display 3D"), src.indexOf("const exportJson"));
  assert.ok(preview.includes("aircraftLightGroup({"), "prévia desenha lente+halo de verdade");
  assert.ok(preview.includes("hdr: l.hdr") && preview.includes("haloScale: clampLightHalo(l.halo)"), "HDR e halo propagam");
  assert.ok(preview.includes("intensity: clampLightIntensity(l.intensity)"), "intensidade propaga");
  assert.ok(preview.includes("l.enabled === false"), "desligada vira marcador apagado");
  assert.ok(preview.includes("if (!testLights)"), "prévia ativa sem TESTAR LUZES; teste não duplica");
  assert.ok(preview.includes("[lights, exhausts, testLights,"), "efeito reage a cada ajuste");
});

test("luz/exaustão presa a nó acompanha o nó em tempo real (Inspector e voo)", async () => {
  const { readFileSync } = await import("node:fs");
  const insp = readFileSync("src/components/AircraftInspector.tsx", "utf8");
  // prévia, TESTAR LUZES e TESTAR EXAUSTÃO: seguidores por quadro
  assert.ok((insp.match(/followers\.push/g) ?? []).length >= 5, "seguidores nos três modos");
  // com offset local: posição = origem do nó + offset (segue translação e rotação do pivô)
  assert.ok(insp.includes("boundWorldPosition(node, l.nodeOffset)"), "TESTAR LUZES segue nó+offset");
  assert.ok(insp.includes("boundWorldPosition(node, x.nodeOffset)"), "TESTAR EXAUSTÃO segue nó+offset");
  assert.ok(insp.includes("adjustPoint(x, ai,"), "ajustar X/Y/Z mantém o vínculo (não desvincula)");
  assert.ok(!insp.includes("node: null };\n                                })"), "ajuste não zera mais o nó");
  assert.ok(insp.includes("SOLTAR DO NÓ"), "desvincular só pelo botão explícito");
  const flight = readFileSync("src/lib/aircraft/importedVisual.ts", "utf8");
  assert.ok(flight.includes("boundFollowers"), "voo registra luzes/exaustões presas a nó");
  assert.ok(flight.includes("livePoint(f.position, f.node, f.nodeOffset)"), "update reposiciona pelo nó+offset");
  assert.ok(flight.includes("aim.position.copy(pt)"), "feixe de pouso/táxi acompanha");
  assert.ok(flight.includes("exhausts[i].copy(pt)"), "âncora de exaustão (heat haze/rastro) acompanha");
});

test("Inspector esconde as luzes próprias do modelo (desligada não continua acesa)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/components/AircraftInspector.tsx", "utf8");
  assert.ok(src.includes('o.name.startsWith("__light_")'), "luzes do manifesto escondidas");
  assert.ok(src.includes("hiddenOwn"), "visibilidade restaurada ao sair");
  assert.ok(src.includes("proc.nav"), "luzes procedurais escondidas");
});

test("direção da luz vinculada: referência é a pose de repouso (regressão trem recolhido)", async () => {
  const { readFileSync } = await import("node:fs");
  const insp = readFileSync("src/components/AircraftInspector.tsx", "utf8");
  assert.ok(insp.includes("restLocalQuatOf(e.model, e.art, node)"), "TESTAR LUZES usa repouso, não pose do instante");
  assert.ok(insp.includes("nodeLocalDeltaQuaternion"), "delta no referencial do modelo");
  assert.ok(!insp.includes("nodeDeltaQuaternion(node, refQuat)"), "sem captura da pose atual");
  const flight = readFileSync("src/lib/aircraft/importedVisual.ts", "utf8");
  assert.ok(flight.includes("restLocalQuat"), "voo também referencia o repouso");
  assert.ok(flight.includes("nodeLocalDeltaQuaternion(n, root, f.refLocalQuat)"), "delta local no voo");
  const engine = readFileSync("src/sim/engine.ts", "utf8");
  assert.ok(engine.includes("sp.userData.aim = a"), "feixe segue o ponto vinculado a cada quadro");
  assert.ok(engine.includes("a.coneAngle"), "foco configurado vira ângulo do spot");
});

test("OMNI/DIRECIONAL, foco e fonte invisível no Inspector e no voo", async () => {
  const { readFileSync } = await import("node:fs");
  const insp = readFileSync("src/components/AircraftInspector.tsx", "utf8");
  assert.ok(insp.includes("DIRECIONAL") && insp.includes("OMNI"), "escolha de modo por luz");
  assert.ok(insp.includes("FOCO °"), "foco ajustável");
  assert.ok(insp.includes("FONTE INVISÍVEL"), "fonte invisível por luz");
  assert.ok(insp.includes("discreetMarker"), "marcador discreto de edição");
  assert.ok(insp.includes('lightModeOf(l) === "directional"'), "seta/feixe para qualquer direcional");
  const flight = readFileSync("src/lib/aircraft/importedVisual.ts", "utf8");
  assert.ok(flight.includes("hideSource"), "voo esconde a fonte");
  assert.ok(flight.includes('mode === "directional"'), "efeito direcional qualquer tipo");
});

test("faixa no curso (keyframes) no laboratório: início/fim + prévia arrastando o curso", async () => {
  const { readFileSync } = await import("node:fs");
  const lab = readFileSync("src/components/AnimationLab.tsx", "utf8");
  assert.ok(lab.includes("FAIXA NO CURSO"), "início/fim por elemento");
  assert.ok(lab.includes("CURSO DO ACIONAMENTO"), "prévia arrastando o curso");
  assert.ok(lab.includes("travelToCmd"), "curso vira comando do canal p/ todos os elementos");
});

test("pouso/táxi apaga com o trem recolhido e volta ao baixar, respeitando o interruptor", () => {
  for (const kind of ["landing", "taxi"] as const) {
    assert.equal(gearGatedLightOn(kind, true, 1), true, `${kind} trem baixado`);
    assert.equal(gearGatedLightOn(kind, true, 0), false, `${kind} trem recolhido apaga`);
    assert.equal(gearGatedLightOn(kind, true, 0.5), false, `${kind} meio do curso ainda recolhido`);
    assert.equal(gearGatedLightOn(kind, true, 0.51), true, `${kind} baixando volta`);
    assert.equal(gearGatedLightOn(kind, false, 1), false, `${kind} interruptor desligado não religa`);
    assert.equal(gearGatedLightOn(kind, false, 0), false);
    assert.equal(gearGatedLightOn(kind, true, 0, true), true, `${kind} trem fixo nunca apaga`);
  }
  for (const kind of ["nav", "beacon", "strobe", "cockpit"] as const) {
    assert.equal(gearGatedLightOn(kind, true, 0), true, `${kind} não depende do trem`);
    assert.equal(gearGatedLightOn(kind, false, 1), false);
  }
});
