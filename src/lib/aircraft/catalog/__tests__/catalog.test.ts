// Testes do catálogo persistente (PRD 03). Executar: node scripts/test-catalog.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import { ArticulationEngine, suggestArticulations, toArticulationState, type ArticulationDef } from "../../articulation";
import {
  validateManifest, manifestFromLab, labConfigFromManifest, componentsFromArticulations,
  type AircraftAssetManifest,
} from "../manifest";
import { sanitizeFilename, inspectGlb, buildGlb, sniffImage } from "../files";
import { canActivate, planActivation, pickRollbackTarget, applyChanges, statusAfterValidation, type VersionLike } from "../versioning";
import { MemoryCatalogRepository } from "../repository";
import {
  createDraftVersion, validateVersion, activateVersion, rollbackVersion, getAircraftCatalog,
  readVersionFile, listCatalog, sha256Hex, CatalogError, type CatalogDeps,
} from "../service";
import { syntheticAircraftGlb, syntheticF16Manifest, SYNTHETIC_LAB, SYNTHETIC_NODES } from "../testModel";
import { MemoryStorage } from "../../../storage/memory";
import { FsStorage } from "../../../storage/fs";
import { assetKey, isValidKey } from "../../../storage/keys";
import { signV4 } from "../../../storage/s3";
import type { StorageDriver } from "../../../storage/types";

// ------------------------------------------------------------------ fixtures
function art(id: string, channel: ArticulationDef["channel"], objectName: string, extra: Partial<ArticulationDef> = {}): ArticulationDef {
  return {
    id, label: id, channel, object: `uuid-${id}`, objectName, axis: [1, 0, 0], reverse: false, neutral: 0,
    min: -20, max: 20, slew: 8, gain: 20, pivot: null, autoPivot: true, enabled: true, manual: null, ...extra,
  };
}
const LAB = SYNTHETIC_LAB;
function f16Manifest(overrides: Partial<AircraftAssetManifest> = {}): AircraftAssetManifest {
  return { ...syntheticF16Manifest(), ...overrides };
}
const enc = (o: unknown) => JSON.stringify(o);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0]);

// ------------------------------------------------------------------ manifesto
test("manifesto: manifestFromLab gera manifesto válido e embute o LabConfig sem formato paralelo", () => {
  const m = f16Manifest();
  const r = validateManifest(enc(m));
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.manifest!.lab.articulations.length, 8);
  assert.deepEqual(r.manifest!.components.aileronLeft, "Aileron_L");
  assert.deepEqual(r.manifest!.components.rudder, "Rudder");
  assert.deepEqual(r.manifest!.components.landingGear, "LandingGear");
  const back = labConfigFromManifest(r.manifest!);
  assert.equal(back.version, 1);
  assert.deepEqual(back.articulations.map((a) => a.objectName), LAB.articulations.map((a) => a.objectName));
  assert.equal(back.articulations[1].reverse, true, "sentido preservado");
});

test("manifesto: rejeita id inexistente, schema errado, chave __proto__ e caminho de modelo arbitrário", () => {
  const bad = { ...f16Manifest(), id: "f22", schema: "x", model: "../../etc/passwd" };
  const r = validateManifest(enc(bad));
  assert.equal(r.ok, false);
  const paths = r.errors.map((e) => e.path);
  assert.ok(paths.includes("id") && paths.includes("schema") && paths.includes("model"));
  const proto = validateManifest('{"__proto__":{"x":1},"schema":"sbvs.aircraft-manifest"}');
  assert.ok(proto.errors.some((e) => e.message === "chave proibida"));
  assert.equal(validateManifest("{nao é json").ok, false);
});

test("manifesto: tipos e faixas — vetor inválido, eixo nulo, cor, hardpoint desconhecido, FOV", () => {
  const m = f16Manifest();
  const bad = JSON.parse(enc(m));
  bad.lab.articulations[0].axis = [0, 0, 0];
  bad.hardpoints[0].kind = "laser";
  bad.lights[0].color = "red";
  bad.cockpit.fov = 300;
  bad.engines[0].position = [0, "x", 0];
  const r = validateManifest(bad);
  assert.equal(r.ok, false);
  const p = r.errors.map((e) => e.path);
  for (const x of ["lab.articulations[0].axis", "hardpoints[0].kind", "lights[0].color", "cockpit.fov", "engines[0].position"]) assert.ok(p.includes(x), x);
});

test("manifesto: articulação habilitada sem nome de nó é erro (uuid não é estável)", () => {
  const m = f16Manifest();
  m.lab.articulations[0] = { ...m.lab.articulations[0], objectName: "" };
  assert.ok(validateManifest(m).errors.some((e) => e.path === "lab.articulations[0].objectName"));
});

test("manifesto: referências conferidas contra os nós reais do GLB", () => {
  const nodes = new Set<string>(SYNTHETIC_NODES);
  assert.equal(validateManifest(f16Manifest(), { nodeNames: nodes }).ok, true);
  const m = f16Manifest();
  m.lab.articulations[4] = { ...m.lab.articulations[4], objectName: "Leme_Inexistente" };
  m.hardpoints[0] = { ...m.hardpoints[0], node: "Pylon_X" };
  const r = validateManifest(m, { nodeNames: nodes });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.message.includes("Leme_Inexistente")));
  assert.ok(r.warnings.some((w) => w.message.includes("Pylon_X")), "nó de hardpoint ausente = aviso (usa a posição)");
});

test("manifesto: dimensões são informativas — nunca alteram parâmetros físicos", async () => {
  const { byId } = await import("@/sim/aircraft");
  const before = JSON.stringify(byId("f16"));
  validateManifest(f16Manifest({ dimensions: { length: 99, wingspan: 99, height: 99 } }));
  assert.equal(JSON.stringify(byId("f16")), before);
});

test("components derivados apenas das articulações habilitadas, sem colisão de chaves", () => {
  const c = componentsFromArticulations([
    { ...art("x", "aileron", "A"), label: "Aileron esquerdo" },
    { ...art("y", "aileron", "B"), label: "Aileron esquerdo" },
    { ...art("z", "rudder", "C", { enabled: false }), label: "Leme" },
  ]);
  assert.deepEqual(c, { aileronLeft: "A", aileronLeft2: "B" });
});

// ------------------------------------------------------------------ arquivos
test("sanitizeFilename: remove diretórios, traversal, unicode, controle e nomes reservados", () => {
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("C:\\Users\\x\\Avião Ñ.GLB"), "aviao-n.glb");
  assert.equal(sanitizeFilename("..\u0000.glb"), "glb");
  assert.equal(sanitizeFilename(".htaccess"), "htaccess");
  assert.equal(sanitizeFilename("con.png"), "f-con.png");
  assert.equal(sanitizeFilename("////"), null);
  assert.equal(sanitizeFilename("a".repeat(300) + ".png")!.length, 96);
  assert.ok(sanitizeFilename("a".repeat(300) + ".png")!.endsWith(".png"));
  assert.equal(sanitizeFilename("x<script>.glb"), "x-script.glb");
});

test("GLB: modelo sintético é válido e expõe os nós nomeados", () => {
  const r = inspectGlb(syntheticAircraftGlb());
  assert.equal(r.ok, true, r.errors.join("; "));
  for (const n of ["Aileron_L", "Aileron_R", "Elevator_L", "Elevator_R", "Rudder", "Flap_L", "Flap_R", "LandingGear"]) assert.ok(r.nodeNames.includes(n), n);
  assert.equal(r.meshCount, 4);
});

test("GLB: rejeita assinatura errada, versão 1, truncado, JSON ilegível e sem malhas", () => {
  assert.match(inspectGlb(new TextEncoder().encode("<html><script>alert(1)</script></html>")).errors[0], /assinatura/);
  const ok = syntheticAircraftGlb();
  const v1 = ok.slice();
  new DataView(v1.buffer).setUint32(4, 1, true);
  assert.match(inspectGlb(v1).errors[0], /versão/);
  assert.match(inspectGlb(ok.slice(0, ok.length - 8)).errors[0], /comprimento/);
  const broken = buildGlb({ asset: { version: "2.0" } });
  assert.ok(inspectGlb(broken).errors.some((e) => /malhas/.test(e)));
  const raw = ok.slice();
  raw[20] = 0x7b + 1; // corrompe o "{"
  assert.ok(inspectGlb(raw).errors.some((e) => /JSON/.test(e)));
});

test("GLB: bloqueia buffers externos, data URIs ativos, URIs absolutos e extensão obrigatória sem decoder", () => {
  const base = { asset: { version: "2.0" }, meshes: [{ primitives: [] }] };
  const ext = inspectGlb(buildGlb({ ...base, buffers: [{ uri: "https://evil/x.bin", byteLength: 4 }] }));
  assert.ok(ext.errors.some((e) => /buffer 0/.test(e)));
  const html = inspectGlb(buildGlb({ ...base, images: [{ uri: "data:text/html;base64,PHNjcmlwdD4=" }] }));
  assert.ok(html.errors.some((e) => /data URI/.test(e)));
  const abs = inspectGlb(buildGlb({ ...base, images: [{ uri: "file:///etc/passwd" }, { uri: "../x.png" }] }));
  assert.equal(abs.errors.filter((e) => /URI externo/.test(e)).length, 2);
  const draco = inspectGlb(buildGlb({ ...base, extensionsUsed: ["KHR_draco_mesh_compression"], extensionsRequired: ["KHR_draco_mesh_compression"] }));
  assert.ok(draco.errors.some((e) => /draco/i.test(e)));
  const rel = inspectGlb(buildGlb({ ...base, images: [{ uri: "textures/pintura.png" }] }));
  assert.deepEqual(rel.externalImageUris, ["textures/pintura.png"]);
});

test("sniffImage identifica pelos bytes, não pela extensão", () => {
  assert.equal(sniffImage(PNG), "png");
  assert.equal(sniffImage(WEBP), "webp");
  assert.equal(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "jpeg");
  assert.equal(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>")), null);
});

test("checksum sha256 (vetor conhecido)", () => {
  assert.equal(sha256Hex(new TextEncoder().encode("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

// ------------------------------------------------------------------ chaves / isolamento
test("chaves: layout lógico estável e isolamento entre aeronaves", () => {
  assert.equal(assetKey("f16", 3, "model.glb"), "aircraft/f16/v3/model.glb");
  assert.equal(assetKey("c172", 1, "textures/pintura.png"), "aircraft/c172/v1/textures/pintura.png");
  assert.throws(() => assetKey("f22", 1, "model.glb"));
  assert.throws(() => assetKey("f16", 0, "model.glb"));
  assert.throws(() => assetKey("f16", 1, "../a10/v1/model.glb"));
  assert.throws(() => assetKey("f16", 1, "textures/../../x.png"));
  assert.throws(() => assetKey("f16", 1, "script.js"));
  assert.equal(isValidKey("aircraft/f16/v1/model.glb"), true);
  assert.equal(isValidKey("aircraft/f16/v1/../../a10/v1/model.glb"), false);
});

// ------------------------------------------------------------------ versionamento
test("versionamento: versão inválida/rascunho não pode ser ativada", () => {
  assert.equal(canActivate({ version: 1, status: "invalid", activatedAt: null }).ok, false);
  assert.equal(canActivate({ version: 1, status: "draft", activatedAt: null }).ok, false);
  assert.equal(canActivate({ version: 1, status: "validated", activatedAt: null }).ok, true);
  assert.equal(statusAfterValidation(false), "invalid");
  assert.equal(statusAfterValidation(true), "validated", "validar nunca promove direto a ativo");
  assert.throws(() => planActivation([{ version: 1, status: "invalid", activatedAt: null }], 1, 1));
});

test("versionamento: ativar rebaixa a anterior e rollback volta para ela", () => {
  let vs: VersionLike[] = [
    { version: 1, status: "validated", activatedAt: null },
    { version: 2, status: "validated", activatedAt: null },
    { version: 3, status: "invalid", activatedAt: null },
  ];
  vs = applyChanges(vs, planActivation(vs, 1, 100));
  assert.equal(vs[0].status, "active");
  assert.equal(pickRollbackTarget(vs), null, "sem anterior ainda");
  vs = applyChanges(vs, planActivation(vs, 2, 200));
  assert.deepEqual(vs.map((v) => v.status), ["validated", "active", "invalid"]);
  const back = pickRollbackTarget(vs);
  assert.equal(back?.version, 1);
  vs = applyChanges(vs, planActivation(vs, 1, 300));
  assert.deepEqual(vs.map((v) => v.status), ["active", "validated", "invalid"]);
  assert.equal(pickRollbackTarget(vs)?.version, 2, "rollback alterna para a última ativa");
  assert.deepEqual(planActivation(vs, 1, 400), [], "ativar a já ativa é idempotente");
});

// ------------------------------------------------------------------ contrato de armazenamento
async function contract(d: StorageDriver) {
  const k = "aircraft/f16/v1/model.glb";
  const data = new Uint8Array([1, 2, 3, 4, 5]);
  assert.equal(await d.get(k), null);
  await d.put(k, data, "model/gltf-binary", "abc");
  const got = await d.get(k);
  assert.deepEqual([...got!.data], [1, 2, 3, 4, 5]);
  assert.equal(got!.size, 5);
  assert.equal((await d.head(k))!.size, 5);
  await d.put("aircraft/f16/v1/manifest.json", new Uint8Array([123, 125]), "application/json");
  await d.put("aircraft/a10/v1/model.glb", new Uint8Array([9]), "model/gltf-binary");
  assert.deepEqual(await d.list("aircraft/f16/"), ["aircraft/f16/v1/manifest.json", "aircraft/f16/v1/model.glb"]);
  await d.put(k, new Uint8Array([7]), "model/gltf-binary");
  assert.deepEqual([...(await d.get(k))!.data], [7], "sobrescrita");
  await d.delete(k);
  assert.equal(await d.get(k), null);
  await d.delete(k); // idempotente
  assert.equal((await d.health()).ok, true);
}

test("contrato de armazenamento: driver em memória", async () => {
  await contract(new MemoryStorage());
});

test("contrato de armazenamento: driver de filesystem (dev) + bloqueio de traversal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sbvs-fs-"));
  try {
    const d = new FsStorage(dir);
    await contract(d);
    await assert.rejects(() => d.put("../../fora.txt", new Uint8Array([1]), "text/plain"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("S3 SigV4: vetor oficial da AWS (GET Object com Range)", () => {
  const url = new URL("https://examplebucket.s3.amazonaws.com/test.txt");
  const { signature } = signV4({
    method: "GET", url, region: "us-east-1",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    headers: {
      host: "examplebucket.s3.amazonaws.com", range: "bytes=0-9",
      "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "x-amz-date": "20130524T000000Z",
    },
  });
  assert.equal(signature, "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
});

// ------------------------------------------------------------------ serviço (fluxo completo, em memória)
function deps(): CatalogDeps & { storage: MemoryStorage; repo: MemoryCatalogRepository } {
  let t = 1000;
  return { storage: new MemoryStorage(), repo: new MemoryCatalogRepository(), now: () => (t += 1000) };
}
const upload = (d: CatalogDeps, tag: "v1" | "v2" = "v1", manifest: AircraftAssetManifest = f16Manifest()) =>
  createDraftVersion({ aircraftId: "f16", model: { name: "F16 Final.GLB", bytes: syntheticAircraftGlb(tag) }, manifest: enc(manifest), thumbnail: { name: "t.webp", bytes: WEBP } }, d);

test("serviço: upload → rascunho → validar → ativar; v2 → ativar → rollback para v1", async () => {
  const d = deps();
  const v1 = await upload(d);
  assert.equal(v1.version, 1);
  assert.equal(v1.status, "draft");
  assert.equal((await getAircraftCatalog("f16", d)).activeVersion, null, "rascunho não ativa nada");
  assert.ok(await d.storage.get("aircraft/f16/v1/model.glb"));
  assert.ok(await d.storage.get("aircraft/f16/v1/thumbnail.webp"));
  const val = await validateVersion("f16", 1, d);
  assert.equal(val.status, "validated", JSON.stringify(val.errors));
  await activateVersion("f16", 1, d);
  let cat = await getAircraftCatalog("f16", d);
  assert.equal(cat.activeVersion, 1);
  assert.equal(cat.active!.manifest!.id, "f16");
  assert.equal(cat.active!.checksum, sha256Hex(syntheticAircraftGlb("v1")));

  await upload(d, "v2");
  await validateVersion("f16", 2, d);
  await activateVersion("f16", 2, d);
  cat = await getAircraftCatalog("f16", d);
  assert.equal(cat.activeVersion, 2);
  assert.ok(await d.storage.get("aircraft/f16/v1/model.glb"), "versão anterior preservada");
  await rollbackVersion("f16", d);
  cat = await getAircraftCatalog("f16", d);
  assert.equal(cat.activeVersion, 1);
  assert.deepEqual(cat.versions.map((v) => `${v.version}:${v.status}`), ["2:validated", "1:active"]);
  const list = await listCatalog(d);
  assert.equal(list.length, 6, "catálogo cobre as 6 aeronaves físicas");
  assert.equal(list.find((x) => x.aircraftId === "a10")!.activeVersion, null);
});

test("serviço: versão inválida nunca substitui a ativa", async () => {
  const d = deps();
  await upload(d);
  await validateVersion("f16", 1, d);
  await activateVersion("f16", 1, d);
  const broken = f16Manifest();
  broken.lab.articulations[0] = { ...broken.lab.articulations[0], objectName: "NaoExiste" };
  await upload(d, "v2", broken);
  const v = await validateVersion("f16", 2, d);
  assert.equal(v.status, "invalid");
  assert.ok(v.errors.some((e) => e.message.includes("NaoExiste")));
  await assert.rejects(() => activateVersion("f16", 2, d), (e: unknown) => e instanceof CatalogError && e.status === 409);
  assert.equal((await getAircraftCatalog("f16", d)).activeVersion, 1);
});

test("serviço: integridade — checksum divergente no armazenamento invalida a versão", async () => {
  const d = deps();
  await upload(d);
  const obj = await d.storage.get("aircraft/f16/v1/model.glb");
  const tampered = obj!.data.slice();
  tampered[tampered.length - 1] ^= 0xff;
  await d.storage.put("aircraft/f16/v1/model.glb", tampered, "model/gltf-binary");
  const v = await validateVersion("f16", 1, d);
  assert.equal(v.status, "invalid");
  assert.ok(v.errors.some((e) => /checksum/.test(e.message)));
});

test("serviço: rejeições imediatas — extensão, assinatura, tamanho, textura falsa, aeronave inexistente", async () => {
  const d = deps();
  const m = enc(f16Manifest());
  const st = async (p: Promise<unknown>) => {
    try {
      await p;
      return 0;
    } catch (e) {
      return e instanceof CatalogError ? e.status : -1;
    }
  };
  assert.equal(await st(createDraftVersion({ aircraftId: "f16", model: { name: "x.exe", bytes: syntheticAircraftGlb() }, manifest: m }, d)), 400);
  assert.equal(await st(createDraftVersion({ aircraftId: "f16", model: { name: "x.glb", bytes: new TextEncoder().encode("MZ executável") }, manifest: m }, d)), 400);
  assert.equal(await st(createDraftVersion({ aircraftId: "f16", model: { name: "x.glb", bytes: syntheticAircraftGlb() }, manifest: m }, { ...d, limits: { maxModelBytes: 100, maxTextureBytes: 1, maxThumbBytes: 1, maxTextures: 1 } })), 413);
  assert.equal(await st(createDraftVersion({ aircraftId: "f16", model: { name: "x.glb", bytes: syntheticAircraftGlb() }, manifest: m, textures: [{ name: "a.png", bytes: new TextEncoder().encode("<svg/>") }] }, d)), 400);
  assert.equal(await st(createDraftVersion({ aircraftId: "../etc", model: { name: "x.glb", bytes: syntheticAircraftGlb() }, manifest: m }, d)), 404);
  assert.equal(await st(createDraftVersion({ aircraftId: "f16", model: { name: "x.glb", bytes: syntheticAircraftGlb() }, manifest: "{" }, d)), 400);
  assert.equal(d.repo.versions.length, 0, "nada registrado");
});

test("serviço: falha de armazenamento → 503, versão marcada inválida, ativa intacta", async () => {
  const d = deps();
  await upload(d);
  await validateVersion("f16", 1, d);
  await activateVersion("f16", 1, d);
  d.storage.failing = true;
  await assert.rejects(() => upload(d, "v2"), (e: unknown) => e instanceof CatalogError && e.status === 503);
  d.storage.failing = false;
  const cat = await getAircraftCatalog("f16", d);
  assert.equal(cat.activeVersion, 1);
  assert.equal(cat.versions.find((v) => v.version === 2)!.status, "invalid");
});

test("serviço: leitura de arquivo isolada por versão/aeronave e texturas sanitizadas", async () => {
  const d = deps();
  await createDraftVersion({
    aircraftId: "f16", model: { name: "m.glb", bytes: syntheticAircraftGlb() }, manifest: enc(f16Manifest()),
    textures: [{ name: "../../Pintura Nova.PNG", bytes: PNG }],
  }, d);
  const f = await readVersionFile("f16", 1, "textures/pintura-nova.png", d);
  assert.equal(f.contentType, "image/png");
  const m = await readVersionFile("f16", 1, "model.glb", d);
  assert.equal(m.etag, sha256Hex(syntheticAircraftGlb()));
  await assert.rejects(() => readVersionFile("f16", 1, "textures/outra.png", d));
  await assert.rejects(() => readVersionFile("a10", 1, "model.glb", d));
  await assert.rejects(() => readVersionFile("f16", 1, "../a10/v1/model.glb", d));
});

// ------------------------------------------------------------------ integração com o mecanismo do PRD 02
test("articulações do manifesto respondem aos estados do motor (flaps/trem/ailerons) pelo mesmo ArticulationEngine", () => {
  const root = new THREE.Group();
  for (const n of ["Aileron_L", "Aileron_R", "Flap_L", "LandingGear"]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 0.2, 0.5));
    m.name = n;
    root.add(m);
  }
  const lab = labConfigFromManifest(syntheticF16Manifest());
  const e = new ArticulationEngine(root);
  e.setDefs(lab.articulations);
  const st = { rollIn: 1, pitchIn: 0, yawIn: 0, flaps: 1, spoilerPos: 0, gearPos: 0, gearDown: false, eng: 0.5 };
  for (let i = 0; i < 240; i++) e.update(1 / 60, toArticulationState(st, 1 / 60));
  const rot = (n: string) => THREE.MathUtils.radToDeg(2 * Math.acos(Math.min(1, Math.abs(root.getObjectByName(n)!.parent!.quaternion.w))));
  assert.ok(rot("Flap_L") > 30, `flap deflete (${rot("Flap_L").toFixed(1)}°)`);
  assert.ok(rot("Aileron_L") > 15 && rot("Aileron_R") > 15, "ailerons defletem");
  const gearWrap = root.getObjectByName("LandingGear")!.parent!;
  assert.ok(gearWrap.position.y > 1, "trem recolhido (translação para cima)");
  e.dispose();
  assert.equal(root.getObjectByName("Flap_L")!.parent, root, "dispose restaura a hierarquia");
});

test("preset do laboratório: flaps (máx negativo) deflete com comando positivo", () => {
  const root = new THREE.Group();
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 0.2, 0.5));
  m.name = "Flap_L";
  root.add(m);
  const defs = suggestArticulations(root);
  assert.equal(defs.length, 1);
  const e = new ArticulationEngine(root);
  e.setDefs(defs);
  for (let i = 0; i < 240; i++) e.update(1 / 60, { flaps: 1 });
  assert.ok(Math.abs(e.valueOf(defs[0].id)) > 30, `valor ${e.valueOf(defs[0].id)}`);
});
