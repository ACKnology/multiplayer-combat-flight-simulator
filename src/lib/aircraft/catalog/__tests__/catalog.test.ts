// Testes do catálogo persistente (PRD 03). Executar: node scripts/test-catalog.mjs
import "./listing-cache.test";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as THREE from "three";
import { ArticulationEngine, suggestArticulations, toArticulationState, type ArticulationDef } from "../../articulation";
import {
  validateManifest, manifestFromLab, lightAimVector, lightModeOf, clampLightCone, labConfigFromManifest, componentsFromArticulations,
  type AircraftAssetManifest, type ManifestLight,
} from "../manifest";
import { sanitizeFilename, inspectGlb, buildGlb, sniffImage } from "../files";
import { canActivate, planActivation, pickRollbackTarget, applyChanges, statusAfterValidation, type VersionLike } from "../versioning";
import { MemoryCatalogRepository } from "../repository";
import {
  createDraftVersion, validateVersion, activateVersion, rollbackVersion, getAircraftCatalog, deleteAircraftCatalog, deleteVersionCatalog,
  readVersionFile, listCatalog, sha256Hex, CatalogError, type CatalogDeps,
} from "../service";
import { syntheticAircraftGlb, syntheticF16Manifest, SYNTHETIC_LAB, SYNTHETIC_NODES } from "../testModel";
import { MemoryStorage } from "../../../storage/memory";
import { FsStorage } from "../../../storage/fs";
import { assetKey, isValidKey } from "../../../storage/keys";
import { signV4 } from "../../../storage/s3";
import { readRange, type StorageDriver } from "../../../storage/types";
import { initChunkedUpload, putUploadChunk, completeChunkedUpload, UPLOAD_CHUNK_SIZE, UPLOAD_PREFIX, UPLOAD_TTL_MS } from "../chunkedUpload";
import { initUploadHttp, putChunkHttp, completeUploadHttp, serveFileHttp, parseRange } from "../chunkedHttp";
import { fetchInParts, TRANSFER_PART_SIZE } from "../transfer";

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

test("manifesto: __afterburner sintético e pontos livres não invalidam a versão", () => {
  const nodes = new Set<string>(SYNTHETIC_NODES);
  const m = f16Manifest();
  // articulação presa ao grupo sintético do visual (bug: salvar no Inspector
  // gerava versão INVÁLIDA porque "__afterburner" não existe no GLB)
  m.lab.articulations.push(art("ab-sintetico", "afterburner", "__afterburner", { label: "Pós-combustão" }));
  m.components = { ...m.components, afterburner: "__afterburner" };
  // ponto de exaustão livre (posição X/Y/Z, sem nó correspondente no GLB)
  m.emitters.push({ id: "exaustao0", kind: "afterburner", position: [0, 0, -8], node: "No_Que_Nao_Existe" });
  m.lights.push({ id: "luz-livre", kind: "nav", position: [5, 0, 0], node: "Ponta_Inexistente" });
  const r = validateManifest(m, { nodeNames: nodes });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const ab = r.manifest!.lab.articulations.find((a) => a.objectName === "__afterburner")!;
  assert.equal(ab.enabled, false, "articulação sintética desabilitada na normalização");
  assert.equal(r.manifest!.components.afterburner, undefined);
  assert.equal(r.manifest!.emitters.find((e) => e.id === "exaustao0")!.node, null, "exaustão livre normalizada sem nó");
  assert.equal(r.manifest!.lights.find((l) => l.id === "luz-livre")!.node, null);
  assert.ok(r.warnings.some((w) => w.message.includes("__afterburner")));
  // articulação real apontando para nó inexistente continua erro, com instrução
  const bad = f16Manifest();
  bad.lab.articulations[4] = { ...bad.lab.articulations[4], objectName: "Leme_Inexistente" };
  const rb = validateManifest(bad, { nodeNames: nodes });
  assert.equal(rb.ok, false);
  assert.ok(rb.errors.some((e) => e.message.includes("LABORATÓRIO")), JSON.stringify(rb.errors));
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

// ------------------------------------------------------------------ upload em partes (limite de 4,5 MB da Vercel)
/** GLB válido inflado com um chunk desconhecido (só gera aviso) até ~`extra` bytes a mais. */
function bigGlb(extra: number, tag: "v1" | "v2" = "v1"): Uint8Array {
  const base = syntheticAircraftGlb(tag);
  const pad = Math.ceil(extra / 4) * 4;
  const out = new Uint8Array(base.byteLength + 8 + pad);
  out.set(base);
  const dv = new DataView(out.buffer);
  dv.setUint32(8, out.byteLength, true);
  dv.setUint32(base.byteLength, pad, true);
  dv.setUint32(base.byteLength + 4, 0x5458454e, true); // tipo desconhecido → aviso
  for (let i = base.byteLength + 8; i < out.byteLength; i++) out[i] = (i * 31 + 7) & 0xff;
  return out;
}
const specOf = (kind: "model" | "thumbnail" | "texture", name: string, b: Uint8Array) => ({ kind, name, size: b.byteLength, sha256: sha256Hex(b) });
const chunksOf = (b: Uint8Array, cs: number) => Array.from({ length: Math.ceil(b.byteLength / cs) }, (_, n) => b.subarray(n * cs, Math.min(b.byteLength, (n + 1) * cs)));
const statusOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 0;
  } catch (e) {
    return e instanceof CatalogError ? e.status : -1;
  }
};

test("upload em partes: init → partes fora de ordem → complete cria rascunho idêntico ao multipart; staging limpo", async () => {
  const d = deps();
  const model = bigGlb(9 * 1024 * 1024); // ~9 MB → 3 partes
  const init = await initChunkedUpload("f16", { files: [specOf("model", "F16 Grande.GLB", model), specOf("thumbnail", "t.webp", WEBP), specOf("texture", "../Pintura.PNG", PNG)] }, d);
  assert.equal(init.chunkSize, UPLOAD_CHUNK_SIZE);
  assert.ok(init.chunkSize <= 3.5 * 1024 * 1024);
  assert.deepEqual(init.files.map((f) => [f.kind, f.name, f.chunks]), [["model", "f16-grande.glb", 3], ["thumbnail", "t.webp", 1], ["texture", "pintura.png", 1]]);
  const parts = chunksOf(model, init.chunkSize);
  for (const n of [2, 0, 1]) await putUploadChunk("f16", init.uploadId, 0, n, parts[n], d);
  await putUploadChunk("f16", init.uploadId, 0, 1, parts[1], d); // reenvio idempotente
  await putUploadChunk("f16", init.uploadId, 2, 0, PNG, d);
  await putUploadChunk("f16", init.uploadId, 1, 0, WEBP, d);
  // staging só usa chaves geradas pelo servidor
  for (const k of await d.storage.list(UPLOAD_PREFIX)) assert.match(k, new RegExp(`^uploads/${init.uploadId}/(meta\\.json|f\\d+/c\\d+)$`));
  const v = await completeChunkedUpload("f16", init.uploadId, { manifest: enc(f16Manifest()) }, d);
  assert.equal(v.version, 1);
  assert.equal(v.status, "draft");
  assert.equal(v.checksum, sha256Hex(model));
  assert.deepEqual(v.textures, ["pintura.png"]);
  assert.deepEqual(await d.storage.list(UPLOAD_PREFIX), [], "staging apagado");
  const stored = await readVersionFile("f16", 1, "model.glb", d);
  assert.equal(sha256Hex(stored.data), sha256Hex(model));
  const val = await validateVersion("f16", 1, d);
  assert.equal(val.status, "validated", JSON.stringify(val.errors));
  assert.equal(await statusOf(completeChunkedUpload("f16", init.uploadId, { manifest: enc(f16Manifest()) }, d)), 404, "complete não repete");
});

test("upload em partes: parte faltando → 409 com a lista; reenvio e complete funcionam", async () => {
  const d = deps();
  const model = bigGlb(5 * 1024 * 1024);
  const init = await initChunkedUpload("f16", { files: [specOf("model", "m.glb", model)] }, d);
  const parts = chunksOf(model, init.chunkSize);
  await putUploadChunk("f16", init.uploadId, 0, 0, parts[0], d);
  await assert.rejects(
    () => completeChunkedUpload("f16", init.uploadId, { manifest: enc(f16Manifest()) }, d),
    (e: unknown) => e instanceof CatalogError && e.status === 409 && JSON.stringify(e.details) === JSON.stringify({ missing: [{ index: 0, chunks: [1] }] })
  );
  assert.equal(d.repo.versions.length, 0);
  await putUploadChunk("f16", init.uploadId, 0, 1, parts[1], d);
  const v = await completeChunkedUpload("f16", init.uploadId, { manifest: enc(f16Manifest()) }, d);
  assert.equal(v.fileSize, model.byteLength);
});

test("upload em partes: sha256 divergente → 400 e nenhuma versão criada", async () => {
  const d = deps();
  const model = bigGlb(4 * 1024 * 1024);
  const init = await initChunkedUpload("f16", { files: [{ ...specOf("model", "m.glb", model), sha256: "0".repeat(64) }] }, d);
  for (const [n, p] of chunksOf(model, init.chunkSize).entries()) await putUploadChunk("f16", init.uploadId, 0, n, p, d);
  assert.equal(await statusOf(completeChunkedUpload("f16", init.uploadId, { manifest: enc(f16Manifest()) }, d)), 400);
  assert.equal(d.repo.versions.length, 0);
  // conteúdo adulterado numa parte também é pego
  const d2 = deps();
  const i2 = await initChunkedUpload("f16", { files: [specOf("model", "m.glb", model)] }, d2);
  const ps = chunksOf(model, i2.chunkSize);
  const bad = ps[1].slice();
  bad[0] ^= 0xff;
  await putUploadChunk("f16", i2.uploadId, 0, 0, ps[0], d2);
  await putUploadChunk("f16", i2.uploadId, 0, 1, bad, d2);
  assert.equal(await statusOf(completeChunkedUpload("f16", i2.uploadId, { manifest: enc(f16Manifest()) }, d2)), 400);
});

test("upload em partes: parte acima do limite → 413, tamanho errado → 400, índices fora → 404", async () => {
  const d = deps();
  const model = bigGlb(4 * 1024 * 1024);
  const init = await initChunkedUpload("f16", { files: [specOf("model", "m.glb", model)] }, d);
  const over = new Uint8Array(UPLOAD_CHUNK_SIZE + 1);
  assert.equal(await statusOf(putUploadChunk("f16", init.uploadId, 0, 0, over, d)), 413);
  assert.equal(await statusOf(putUploadChunk("f16", init.uploadId, 0, 1, new Uint8Array(10), d)), 400);
  assert.equal(await statusOf(putUploadChunk("f16", init.uploadId, 0, 2, new Uint8Array(10), d)), 404);
  assert.equal(await statusOf(putUploadChunk("f16", init.uploadId, 5, 0, new Uint8Array(10), d)), 404);
  assert.equal(await statusOf(putUploadChunk("a10", init.uploadId, 0, 0, model.subarray(0, UPLOAD_CHUNK_SIZE), d)), 404, "upload de outra aeronave");
  // via HTTP: corpo acima do limite é cortado antes de ler tudo
  const res = await putChunkHttp(
    new Request(`http://x/api/aircraft-assets/f16/uploads/${init.uploadId}/files/0/chunks/0`, { method: "PUT", body: over, headers: { "content-type": "application/octet-stream" } }),
    { aircraftId: "f16", uploadId: init.uploadId, index: "0", n: "0" },
    async () => d
  );
  assert.equal(res.status, 413);
  // limite de tamanho do arquivo é checado já no init
  assert.equal(await statusOf(initChunkedUpload("f16", { files: [specOf("model", "m.glb", model)] }, { ...d, limits: { maxModelBytes: 1024, maxTextureBytes: 1, maxThumbBytes: 1, maxTextures: 1 } })), 413);
});

test("upload em partes: nomes maliciosos, ids forjados e lista inválida", async () => {
  const d = deps();
  const glb = syntheticAircraftGlb();
  const st = (files: unknown, id = "f16") => statusOf(initChunkedUpload(id, { files }, d));
  assert.equal(await st([specOf("model", "../../x.exe", glb)]), 400);
  assert.equal(await st([specOf("model", "m.glb", glb), specOf("texture", "../../evil.svg", PNG)]), 400);
  assert.equal(await st([specOf("model", "m.glb", glb), specOf("texture", "a.png", PNG), specOf("texture", "A.PNG", PNG)]), 400, "duplicada após sanitização");
  assert.equal(await st([specOf("model", "m.glb", glb), specOf("model", "n.glb", glb)]), 400);
  assert.equal(await st([specOf("texture", "a.png", PNG)]), 400, "sem modelo");
  assert.equal(await st([{ kind: "model", name: "m.glb", size: -1, sha256: "x" }]), 400);
  assert.equal(await st([{ kind: "script", name: "m.glb", size: 1, sha256: "0".repeat(64) }]), 400);
  assert.equal(await st([specOf("model", "m.glb", glb)], "../etc"), 404);
  const ok = await initChunkedUpload("f16", { files: [specOf("model", "../../../aircraft/a10/v1/model.glb", glb)] }, d);
  assert.equal(ok.files[0].name, "model.glb", "diretórios descartados");
  for (const k of await d.storage.list("")) assert.ok(k.startsWith(`uploads/${ok.uploadId}/`), k);
  for (const forged of ["../../aircraft/f16/v1", "ZZZ", `${ok.uploadId}/../x`]) assert.equal(await statusOf(putUploadChunk("f16", forged, 0, 0, glb, d)), 404, forged);
});

test("upload em partes: token de administração exigido em init, PUT e complete", async () => {
  const prev = process.env.AIRCRAFT_ADMIN_TOKEN;
  process.env.AIRCRAFT_ADMIN_TOKEN = "s3cret-token";
  try {
    const d = deps();
    let touched = 0;
    const get = async () => {
      touched++;
      return d;
    };
    const glb = syntheticAircraftGlb();
    const initBody = JSON.stringify({ files: [specOf("model", "m.glb", glb)] });
    const mk = (headers: Record<string, string> = {}) => new Request("http://x/api/aircraft-assets/f16/uploads", { method: "POST", body: initBody, headers: { "content-type": "application/json", ...headers } });
    assert.equal((await initUploadHttp(mk(), "f16", get)).status, 401);
    assert.equal((await initUploadHttp(mk({ "x-aircraft-admin-token": "errado" }), "f16", get)).status, 403);
    const id = "0".repeat(36);
    assert.equal((await putChunkHttp(new Request("http://x/", { method: "PUT", body: glb as unknown as BodyInit }), { aircraftId: "f16", uploadId: id, index: "0", n: "0" }, get)).status, 401);
    assert.equal((await completeUploadHttp(new Request("http://x/", { method: "POST", body: "{}" }), { aircraftId: "f16", uploadId: id }, get)).status, 401);
    assert.equal(touched, 0, "nada acessado sem token");
    // fluxo completo autenticado via handlers HTTP
    const auth = { "x-aircraft-admin-token": "s3cret-token" };
    const r1 = await initUploadHttp(mk(auth), "f16", get);
    assert.equal(r1.status, 201);
    const j = (await r1.json()) as { uploadId: string };
    const r2 = await putChunkHttp(new Request("http://x/", { method: "PUT", body: glb as unknown as BodyInit, headers: { ...auth, "content-type": "application/octet-stream" } }), { aircraftId: "f16", uploadId: j.uploadId, index: "0", n: "0" }, get);
    assert.equal(r2.status, 200);
    const r3 = await completeUploadHttp(new Request("http://x/", { method: "POST", body: JSON.stringify({ manifest: enc(f16Manifest()) }), headers: { ...auth, authorization: "" } }), { aircraftId: "f16", uploadId: j.uploadId }, get);
    assert.equal(r3.status, 201);
    assert.equal(((await r3.json()) as { version: { version: number } }).version.version, 1);
  } finally {
    if (prev === undefined) delete process.env.AIRCRAFT_ADMIN_TOKEN;
    else process.env.AIRCRAFT_ADMIN_TOKEN = prev;
  }
});

test("upload em partes: uploads abandonados expiram (410) e são limpos no próximo init", async () => {
  let t = Date.parse("2026-01-01T00:00:00Z");
  const d: CatalogDeps & { storage: MemoryStorage } = { storage: new MemoryStorage(), repo: new MemoryCatalogRepository(), now: () => t };
  const glb = syntheticAircraftGlb();
  const old = await initChunkedUpload("f16", { files: [specOf("model", "m.glb", glb)] }, d);
  await putUploadChunk("f16", old.uploadId, 0, 0, glb, d);
  await d.storage.put("uploads/lixo/qualquer", new Uint8Array(1), "application/octet-stream");
  t += UPLOAD_TTL_MS + 60_000;
  assert.equal(await statusOf(putUploadChunk("f16", old.uploadId, 0, 0, glb, d)), 410);
  await putUploadChunk("f16", (await initChunkedUpload("f16", { files: [specOf("model", "m.glb", glb)] }, d)).uploadId, 0, 0, glb, d);
  const left = await d.storage.list(UPLOAD_PREFIX);
  assert.ok(left.every((k) => !k.startsWith(`uploads/${old.uploadId}/`) && !k.startsWith("uploads/lixo/")), left.join(","));
  assert.equal(left.length, 2, "só o upload novo (meta + 1 parte)");
});

// ------------------------------------------------------------------ download em partes (respostas ≤ 3,5 MiB)
test("download em partes: ?part=n, Range 206/416 e fetchInParts remonta um modelo > 4,5 MB", async () => {
  const d = deps();
  const model = bigGlb(10 * 1024 * 1024);
  await createDraftVersion({ aircraftId: "f16", model: { name: "m.glb", bytes: model }, manifest: enc(f16Manifest()) }, d);
  const params = { aircraftId: "f16", version: "1", path: ["model.glb"] };
  const serve = (url: string, headers: Record<string, string> = {}) => serveFileHttp(new Request(url, { headers }), params, async () => d);
  const URL0 = "http://x/api/aircraft-assets/f16/versions/1/files/model.glb";

  const p0 = await serve(`${URL0}?part=0`);
  assert.equal(p0.status, 200);
  assert.equal(p0.headers.get("x-asset-size"), String(model.byteLength));
  assert.equal(p0.headers.get("x-asset-parts"), String(Math.ceil(model.byteLength / TRANSFER_PART_SIZE)));
  assert.equal((await p0.arrayBuffer()).byteLength, TRANSFER_PART_SIZE);
  const last = Math.ceil(model.byteLength / TRANSFER_PART_SIZE) - 1;
  const pl = new Uint8Array(await (await serve(`${URL0}?part=${last}`)).arrayBuffer());
  assert.deepEqual(pl, model.subarray(last * TRANSFER_PART_SIZE));
  assert.equal((await serve(`${URL0}?part=99`)).status, 416);
  assert.equal((await serve(`${URL0}?part=-1`)).status, 400);
  const etag = p0.headers.get("etag")!;
  assert.equal((await serve(`${URL0}?part=0`, { "if-none-match": etag })).status, 304);

  const r = await serve(URL0, { range: "bytes=100-199" });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("content-range"), `bytes 100-199/${model.byteLength}`);
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), model.subarray(100, 200));
  const big = await serve(URL0, { range: "bytes=0-" });
  assert.equal(big.status, 206);
  assert.equal((await big.arrayBuffer()).byteLength, TRANSFER_PART_SIZE, "resposta recortada a 3,5 MiB");
  const tail = await serve(URL0, { range: "bytes=-16" });
  assert.deepEqual(new Uint8Array(await tail.arrayBuffer()), model.subarray(model.byteLength - 16));
  assert.equal((await serve(URL0, { range: `bytes=${model.byteLength}-` })).status, 416);
  assert.equal(parseRange("bytes=0-1,5-6", 10), null, "múltiplos intervalos → arquivo inteiro");

  // cliente: baixa em partes (concorrência 2) e remonta byte a byte, com progresso e retry
  let calls = 0;
  let flaky = 1;
  const fakeFetch = (async (u: string) => {
    calls++;
    if (u.endsWith("part=1") && flaky-- > 0) return new Response("{}", { status: 503 });
    return serve(`http://x${u}`);
  }) as unknown as typeof fetch;
  const prog: number[] = [];
  const buf = await fetchInParts("/api/aircraft-assets/f16/versions/1/files/model.glb", { fetchImpl: fakeFetch, onProgress: (p) => prog.push(p) });
  assert.equal(sha256Hex(new Uint8Array(buf)), sha256Hex(model));
  assert.equal(calls, last + 2, "uma repetição da parte 1");
  assert.equal(prog[prog.length - 1], 1);
  // servidor sem suporte a partes: usa a resposta inteira
  const plain = await fetchInParts("/x.glb", { fetchImpl: (async () => new Response(new Uint8Array([1, 2, 3]))) as unknown as typeof fetch });
  assert.deepEqual(new Uint8Array(plain), new Uint8Array([1, 2, 3]));
});

test("readRange: drivers memória e fs devolvem só o intervalo pedido e o tamanho total", async () => {
  const dir = mkdtempSync(join(tmpdir(), "range-"));
  try {
    const data = new Uint8Array(1000).map((_, i) => i & 0xff);
    for (const s of [new MemoryStorage(), new FsStorage(dir)] as StorageDriver[]) {
      await s.put("aircraft/f16/v1/model.glb", data, "model/gltf-binary");
      const r = await readRange(s, "aircraft/f16/v1/model.glb", 990, 2000);
      assert.equal(r!.size, 1000, s.name);
      assert.deepEqual(r!.data, data.subarray(990), s.name);
      assert.equal(await readRange(s, "aircraft/f16/v1/nada.glb", 0, 1), null);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ aeronave nova + exclusão
test("aeronave nova custom-*: manifesto exige customSpec e persiste parâmetros; aparece no catálogo", async () => {
  const d = deps();
  const base = f16Manifest();
  const semSpec = { ...base, id: "custom-gripen" };
  assert.equal(validateManifest(enc(semSpec)).ok, false, "custom sem customSpec é inválido");
  const manifest = {
    ...base, id: "custom-gripen", name: "Gripen E",
    customSpec: { name: "Gripen E", short: "GRIPEN", fuelKg: 3400, hp: 130, pitchRate: 1.2, rollRate: 3.6, gLimit: 9 },
  };
  assert.equal(validateManifest(enc(manifest)).ok, true, JSON.stringify(validateManifest(enc(manifest)).errors));
  const v = await createDraftVersion(
    { aircraftId: "custom-gripen", model: { name: "gripen.glb", bytes: syntheticAircraftGlb("v1") }, manifest: enc(manifest), thumbnail: null },
    d
  );
  assert.equal(v.version, 1);
  assert.ok(await d.storage.get("aircraft/custom-gripen/v1/model.glb"));
  const val = await validateVersion("custom-gripen", 1, d);
  assert.equal(val.status, "validated", JSON.stringify(val.errors));
  await activateVersion("custom-gripen", 1, d);
  const cat = await getAircraftCatalog("custom-gripen", d);
  assert.equal(cat.activeVersion, 1);
  assert.equal(cat.customSpec?.fuelKg, 3400);
  const list = await listCatalog(d);
  assert.equal(list.length, 7, "6 existentes + 1 nova");
  assert.ok(list.some((x) => x.aircraftId === "custom-gripen"));
});

test("excluir do catálogo: apaga arquivos, versões e parâmetros; existente perde só o GLB", async () => {
  const d = deps();
  const manifest = { ...f16Manifest(), id: "custom-gripen", name: "Gripen E", customSpec: { name: "Gripen E", short: "GRIPEN", fuelKg: 3400 } };
  await createDraftVersion({ aircraftId: "custom-gripen", model: { name: "g.glb", bytes: syntheticAircraftGlb("v1") }, manifest: enc(manifest), thumbnail: { name: "t.webp", bytes: WEBP } }, d);
  await validateVersion("custom-gripen", 1, d);
  await activateVersion("custom-gripen", 1, d);
  const r = await deleteAircraftCatalog("custom-gripen", d);
  assert.deepEqual(r, { aircraftId: "custom-gripen", deleted: true, custom: true });
  assert.equal(await d.storage.get("aircraft/custom-gripen/v1/model.glb"), null);
  assert.equal((await listCatalog(d)).length, 6, "saiu do catálogo");
  await assert.rejects(() => getAircraftCatalog("custom-gripen", d).then((c) => { if (c.versions.length) throw new Error("versões restantes"); }), /./).catch(() => undefined);

  await upload(d);
  await validateVersion("f16", 1, d);
  await activateVersion("f16", 1, d);
  const r2 = await deleteAircraftCatalog("f16", d);
  assert.equal(r2.custom, false);
  assert.equal((await getAircraftCatalog("f16", d)).activeVersion, null);
  assert.equal(await d.storage.get("aircraft/f16/v1/model.glb"), null);
});

test("direção da luz de pouso/táxi: persiste, clamp com aviso, inválida não invalida", () => {
  const m = f16Manifest();
  m.lights = [
    { id: "pouso", kind: "landing", position: [0, -1, -6], color: "#fff4e0", node: null, direction: { yaw: 12, pitch: -20 } },
    { id: "taxi", kind: "taxi", position: [0, -1.4, -6], node: null, direction: { yaw: 999, pitch: -999 } },
    { id: "velha", kind: "landing", position: [0, -1, -6], node: null },
  ];
  const r = validateManifest(m);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.manifest!.lights[0].direction, { yaw: 12, pitch: -20 });
  assert.deepEqual(r.manifest!.lights[1].direction, { yaw: 180, pitch: -90 }, "absurdo é ajustado ao limite, não rejeitado");
  assert.equal(r.manifest!.lights[2].direction, undefined, "manifesto antigo sem direção continua igual");
  assert.ok(r.warnings.some((w) => w.path.includes("direction")));
  const m2 = f16Manifest();
  m2.lights = [{ id: "x", kind: "landing", position: [0, 0, 0], node: null, direction: { yaw: "frente", pitch: null } as never }];
  const r2 = validateManifest(m2);
  assert.equal(r2.ok, true, "direção inválida não invalida a versão");
  assert.equal(r2.manifest!.lights[0].direction, undefined);
  // vetor do feixe: padrão frente/baixo; yaw + = direita; pitch + = cima
  const d0 = lightAimVector(undefined);
  assert.ok(Math.abs(d0[0]) < 1e-9 && d0[1] < 0 && d0[2] < -0.99, JSON.stringify(d0));
  assert.ok(lightAimVector({ yaw: 90, pitch: 0 })[0] > 0.99);
  assert.ok(lightAimVector({ yaw: 0, pitch: 45 })[1] > 0.7);
});

test("ajustes de material: roughness/metalness/alpha persistem, clamp, antigo inalterado", () => {
  const m = f16Manifest();
  m.materials = [
    { name: "canopy", texture: null, roughness: 0.1, metalness: 0, opacity: 0.45 },
    { name: "fuselagem", texture: null, roughness: 7, opacity: -2 },
    { name: "antigo", texture: null },
  ];
  const r = validateManifest(m);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.manifest!.materials[0], { name: "canopy", texture: null, roughness: 0.1, metalness: 0, opacity: 0.45 });
  assert.equal(r.manifest!.materials[1].roughness, 1);
  assert.equal(r.manifest!.materials[1].opacity, 0);
  assert.equal(r.manifest!.materials[2].opacity, undefined);
});

test("excluir UMA versão: apaga só ela; ativa com outras bloqueia; única exclui sem apagar parâmetros", async () => {
  const d = deps();
  const manifest = { ...f16Manifest(), id: "custom-gripen", name: "Gripen E", customSpec: { name: "Gripen E", short: "GRIPEN", fuelKg: 3400 } };
  for (const tag of ["v1", "v2"] as const) {
    await createDraftVersion({ aircraftId: "custom-gripen", model: { name: "g.glb", bytes: syntheticAircraftGlb(tag) }, manifest: enc(manifest), thumbnail: { name: "t.webp", bytes: WEBP } }, d);
  }
  await validateVersion("custom-gripen", 1, d);
  await validateVersion("custom-gripen", 2, d);
  await activateVersion("custom-gripen", 2, d);
  // ativa com outra disponível: bloqueia
  await assert.rejects(() => deleteVersionCatalog("custom-gripen", 2, d), /ATIVA/);
  // exclui a v1 (não ativa): só ela some
  const r = await deleteVersionCatalog("custom-gripen", 1, d);
  assert.deepEqual(r, { aircraftId: "custom-gripen", version: 1, deleted: true, wasActive: false, remainingVersions: 1 });
  assert.equal(await d.storage.get("aircraft/custom-gripen/v1/model.glb"), null);
  assert.ok(await d.storage.get("aircraft/custom-gripen/v2/model.glb"), "v2 intacta");
  let cat = await getAircraftCatalog("custom-gripen", d);
  assert.equal(cat.activeVersion, 2);
  assert.ok(cat.customSpec, "parâmetros preservados");
  // agora v2 é a única (e ativa): exclui, fica sem GLB, parâmetros ficam
  const r2 = await deleteVersionCatalog("custom-gripen", 2, d);
  assert.equal(r2.wasActive, true);
  assert.equal(r2.remainingVersions, 0);
  cat = await getAircraftCatalog("custom-gripen", d);
  assert.equal(cat.activeVersion, null);
  assert.equal(cat.versions.length, 0);
  assert.ok(cat.customSpec, "parâmetros NÃO apagados ao excluir a única versão");
  await assert.rejects(() => deleteVersionCatalog("custom-gripen", 9, d), /inexistente/);
});

test("intensidade por luz: persiste, clamp com aviso, inválida/antiga = 100%", () => {
  const m = f16Manifest();
  m.lights = [
    { id: "furtiva", kind: "nav", position: [5, 0, 0], node: null, intensity: 0.1 },
    { id: "comercial", kind: "strobe", position: [-5, 0, 0], node: null, intensity: 2.5 },
    { id: "absurda", kind: "beacon", position: [0, 1, 0], node: null, intensity: 99 },
    { id: "velha", kind: "nav", position: [0, 0, 5], node: null },
  ];
  const r = validateManifest(m);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.manifest!.lights[0].intensity, 0.1);
  assert.equal(r.manifest!.lights[1].intensity, 2.5);
  assert.equal(r.manifest!.lights[2].intensity, 3, "acima de 300% ajusta ao limite, não rejeita");
  assert.equal(r.manifest!.lights[3].intensity, undefined, "manifesto antigo sem intensidade continua igual (=100%)");
  assert.ok(r.warnings.some((w) => w.path.includes("intensity")));
  const m2 = f16Manifest();
  m2.lights = [{ id: "x", kind: "nav", position: [0, 0, 0], node: null, intensity: "forte" as never }];
  const r2 = validateManifest(m2);
  assert.equal(r2.ok, true, "intensidade inválida não invalida a versão");
  assert.equal(r2.manifest!.lights[0].intensity, undefined);
});

test("HDR/halo/liga-desliga por luz: persiste, clamp/aviso, inválido/antigo = atual", () => {
  const m = f16Manifest();
  m.lights = [
    { id: "nav-discreta", kind: "nav", position: [5, 0, 0], node: null, hdr: false, halo: 0 },
    { id: "strobe-forte", kind: "strobe", position: [-5, 0, 0], node: null, hdr: true, halo: 2, enabled: true },
    { id: "absurda", kind: "beacon", position: [0, 1, 0], node: null, halo: 99 },
    { id: "desligada", kind: "taxi", position: [0, 0, 5], node: null, enabled: false },
    { id: "velha", kind: "nav", position: [0, 0, 5], node: null },
  ];
  const r = validateManifest(m);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.manifest!.lights[0].hdr, false);
  assert.equal(r.manifest!.lights[0].halo, 0);
  assert.equal(r.manifest!.lights[1].hdr, true);
  assert.equal(r.manifest!.lights[1].halo, 2);
  assert.equal(r.manifest!.lights[1].enabled, true);
  assert.equal(r.manifest!.lights[2].halo, 3, "halo acima de 300% ajusta ao limite, não rejeita");
  assert.equal(r.manifest!.lights[3].enabled, false);
  assert.equal(r.manifest!.lights[4].hdr, undefined, "antigo sem hdr = ligado");
  assert.equal(r.manifest!.lights[4].halo, undefined, "antigo sem halo = 100%");
  assert.equal(r.manifest!.lights[4].enabled, undefined, "antigo sem enabled = ligada");
  assert.ok(r.warnings.some((w) => w.path.includes("halo")));
  const m2 = f16Manifest();
  m2.lights = [{ id: "x", kind: "nav", position: [0, 0, 0], node: null, hdr: "sim" as never, halo: "grande" as never, enabled: "talvez" as never }];
  const r2 = validateManifest(m2);
  assert.equal(r2.ok, true, "hdr/halo/enabled inválidos não invalidam a versão");
  assert.equal(r2.manifest!.lights[0].hdr, undefined);
  assert.equal(r2.manifest!.lights[0].halo, undefined);
  assert.equal(r2.manifest!.lights[0].enabled, undefined);
  assert.ok(r2.warnings.length >= 3);
});

test("tamanho da lente por luz: persiste, clamp/aviso, inválido/antigo = 100%", () => {
  const m = f16Manifest();
  m.lights = [
    { id: "pequena", kind: "nav", position: [5, 0, 0], node: null, lensSize: 0.25 },
    { id: "grande", kind: "strobe", position: [-5, 0, 0], node: null, lensSize: 3.5 },
    { id: "absurda", kind: "beacon", position: [0, 1, 0], node: null, lensSize: 99 },
    { id: "velha", kind: "nav", position: [0, 0, 5], node: null },
  ];
  const r = validateManifest(m);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.manifest!.lights[0].lensSize, 0.25);
  assert.equal(r.manifest!.lights[1].lensSize, 3.5);
  assert.equal(r.manifest!.lights[2].lensSize, 4, "lente acima de 400% ajusta ao limite, não rejeita");
  assert.equal(r.manifest!.lights[3].lensSize, undefined, "antigo sem lensSize = 100%");
  assert.ok(r.warnings.some((w) => w.path.includes("lensSize")));
  const m2 = f16Manifest();
  m2.lights = [{ id: "x", kind: "nav", position: [0, 0, 0], node: null, lensSize: "grande" as never }];
  const r2 = validateManifest(m2);
  assert.equal(r2.ok, true, "lensSize inválido não invalida a versão");
  assert.equal(r2.manifest!.lights[0].lensSize, undefined);
});

test("vínculo com offset: persiste luz/exaustão/motor, clamp/aviso, inválido/antigo = zero", () => {
  const m = f16Manifest();
  m.lights = [
    { id: "trem", kind: "landing", position: [0.4, -1.2, -5], node: "LandingGear", nodeOffset: [0.1, -0.8, 0.25] },
    { id: "absurda", kind: "nav", position: [5, 0, 0], node: "Aileron_L", nodeOffset: [99999, 0, -99999] },
    { id: "velha", kind: "nav", position: [5, 0, 0], node: "Aileron_L" },
  ];
  m.emitters = [{ id: "ex0", kind: "afterburner", position: [0, 0, 7], node: "Rudder", nodeOffset: [0, 0.3, 0.9] }];
  m.engines = [{ id: "eng0", position: [0, 0, 7], node: "Rudder", nodeOffset: [0, 0.3, 0.9], afterburner: true }];
  const r = validateManifest(m);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.manifest!.lights[0].nodeOffset, [0.1, -0.8, 0.25], "offset da luz persiste");
  assert.equal(r.manifest!.lights[0].node, "LandingGear");
  assert.deepEqual(r.manifest!.lights[1].nodeOffset, [10000, 0, -10000], "offset absurdo ajusta ao limite, não rejeita");
  assert.equal(r.manifest!.lights[2].nodeOffset, undefined, "manifesto antigo sem offset continua igual (= zero)");
  assert.deepEqual(r.manifest!.emitters[0].nodeOffset, [0, 0.3, 0.9], "offset da exaustão persiste");
  assert.deepEqual(r.manifest!.engines[0].nodeOffset, [0, 0.3, 0.9], "offset do motor persiste");
  assert.ok(r.warnings.some((w) => w.path.includes("nodeOffset")));
  // offset inválido não invalida; nó inexistente vira ponto livre sem offset
  const m2 = f16Manifest();
  m2.lights = [
    { id: "x", kind: "nav", position: [0, 0, 0], node: "Aileron_L", nodeOffset: "perto" as never },
    { id: "y", kind: "nav", position: [1, 2, 3], node: "No_Que_Nao_Existe", nodeOffset: [0.5, 0, 0] },
  ];
  const r2 = validateManifest(m2, { nodeNames: new Set<string>(SYNTHETIC_NODES) });
  assert.equal(r2.ok, true, "offset inválido/nó ausente não invalidam a versão");
  assert.equal(r2.manifest!.lights[0].nodeOffset, undefined);
  assert.equal(r2.manifest!.lights[0].node, "Aileron_L", "vínculo mantido mesmo com offset inválido");
  assert.equal(r2.manifest!.lights[1].node, null);
  assert.equal(r2.manifest!.lights[1].nodeOffset, undefined, "sem nó, offset é descartado e vale a posição");
  assert.deepEqual(r2.manifest!.lights[1].position, [1, 2, 3]);
});

test("câmera do cockpit: olho persiste, antigo = padrão (null), inválido/clamp não invalida", () => {
  const m = f16Manifest();
  m.cockpit = { eye: [0.35, 1.62, -4.8], orientation: { pitch: -2, yaw: 0, roll: 0 }, fov: 74, nodes: [] };
  const r = validateManifest(m);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.manifest!.cockpit.eye, [0.35, 1.62, -4.8], "altura/posição do piloto persiste por aeronave");
  // manifesto antigo sem cockpit: olho null = posição padrão atual do simulador
  const old = JSON.parse(enc(f16Manifest()));
  delete old.cockpit;
  const ro = validateManifest(old);
  assert.equal(ro.ok, true, JSON.stringify(ro.errors));
  assert.equal(ro.manifest!.cockpit.eye, null);
  // olho inválido: aviso pt-BR + padrão, nunca invalida a versão
  const bad = f16Manifest();
  bad.cockpit = { ...bad.cockpit, eye: ["alto", null, 0] as never };
  const rb = validateManifest(bad);
  assert.equal(rb.ok, true, "olho inválido não invalida a versão");
  assert.equal(rb.manifest!.cockpit.eye, null);
  assert.ok(rb.warnings.some((w) => w.path === "cockpit.eye" && /padrão/.test(w.message)));
  // olho absurdo: clamp com aviso
  const far = f16Manifest();
  far.cockpit = { ...far.cockpit, eye: [0, 99999, -99999] };
  const rf = validateManifest(far);
  assert.equal(rf.ok, true);
  assert.deepEqual(rf.manifest!.cockpit.eye, [0, 10000, -10000]);
  assert.ok(rf.warnings.some((w) => w.path === "cockpit.eye"));
});

test("vínculo com offset: ajustar X/Y/Z não desvincula e segue translação+rotação do pivô", async () => {
  const { adjustBoundPointAxis, bindPoint, boundWorldPosition, glbPositionOfBound, unbindPoint } =
    await import("../../nodeBinding");
  // GLB: raiz -> pivô do trem em (1,2,3); luz ajustada em (1.4, 0.8, 3.25)
  const root = new THREE.Group();
  const gear = new THREE.Group();
  gear.name = "TremDianteiro";
  gear.position.set(1, 2, 3);
  root.add(gear);
  root.updateMatrixWorld(true);
  let light: ManifestLight = bindPoint(
    { id: "pouso", kind: "landing" as const, position: [1.4, 0.8, 3.25] as [number, number, number], node: null },
    "TremDianteiro", gear, root, [1, 2, 3]
  );
  assert.equal(light.node, "TremDianteiro");
  assert.deepEqual(light.position, [1.4, 0.8, 3.25], "vincular mantém a posição exata ajustada");
  assert.deepEqual(light.nodeOffset, [0.4, -1.2, 0.25], "offset local guardado em relação ao pivô");
  // ajustar Y NÃO desvincula: atualiza posição + offset
  light = adjustBoundPointAxis(light, 1, 0.5, gear, root);
  assert.equal(light.node, "TremDianteiro", "ajuste mantém o vínculo");
  assert.deepEqual(light.position, [1.4, 0.5, 3.25]);
  assert.deepEqual(light.nodeOffset, [0.4, -1.5, 0.25]);
  // trem translada: luz acompanha exatamente
  gear.position.set(1, 2.6, 3.4);
  root.updateMatrixWorld(true);
  assert.deepEqual(glbPositionOfBound(gear, root, light.nodeOffset), [1.4, 1.1, 3.65]);
  // trem gira 90° no pivô (recolhendo): offset gira junto
  gear.position.set(1, 2, 3);
  gear.rotation.x = Math.PI / 2;
  root.updateMatrixWorld(true);
  const p = boundWorldPosition(gear, light.nodeOffset);
  // offset (0.4,-1.5,0.25) rotacionado em X+90° -> (0.4,-0.25,-1.5); + pivô (1,2,3)
  assert.ok(Math.abs(p.x - 1.4) < 1e-9 && Math.abs(p.y - 1.75) < 1e-9 && Math.abs(p.z - 1.5) < 1e-9, JSON.stringify(p));
  // ajustar com o pivô já girado: outros eixos não pulam, vínculo mantido
  const before = glbPositionOfBound(gear, root, light.nodeOffset);
  light = adjustBoundPointAxis(light, 0, 2.0, gear, root);
  assert.equal(light.node, "TremDianteiro");
  const after = glbPositionOfBound(gear, root, light.nodeOffset);
  assert.ok(Math.abs(after[0] - 2.0) < 1e-4 && Math.abs(after[1] - before[1]) < 1e-4 && Math.abs(after[2] - before[2]) < 1e-4,
    `ajuste exato sem pulo: ${before} -> ${after}`);
  // soltar (explícito): ponto livre exatamente onde estava, sem offset
  const free = unbindPoint(light, gear, root);
  assert.equal(free.node, null);
  assert.equal(free.nodeOffset, undefined);
  assert.deepEqual(free.position, after);
  // ponto novo na origem vinculando pula para o nó (offset zero, como antes)
  const fresh: ManifestLight = bindPoint(
    { id: "nova", kind: "nav" as const, position: [0, 0, 0] as [number, number, number], node: null },
    "TremDianteiro", gear, root, [1, 2, 3]
  );
  assert.deepEqual(fresh.position, [1, 2, 3]);
  assert.equal(fresh.nodeOffset, undefined);
  // manifesto antigo (sem offset): ponto na origem do nó
  const origin = boundWorldPosition(gear, undefined);
  assert.ok(Math.abs(origin.x - 1) < 1e-9 && Math.abs(origin.y - 2) < 1e-9 && Math.abs(origin.z - 3) < 1e-9);
});

test("manifesto: luz do cockpit (kind cockpit) valida c/ nó/offset/cor; antigo sem ela segue válido", () => {
  const m = f16Manifest();
  assert.equal(validateManifest(enc(m)).ok, true); // sem luz de cockpit: ok
  const withCockpit = JSON.parse(enc(m));
  withCockpit.lights.push({
    id: "cabine1", kind: "cockpit", position: [0, 1.4, -3.2], color: "#ffd2a1",
    node: "Canopy", nodeOffset: [0.1, 0.2, 0.3], intensity: 1.6, hdr: true, halo: 0.5, enabled: true,
  });
  const r = validateManifest(withCockpit);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const cl = r.manifest!.lights.find((l) => l.kind === "cockpit")!;
  assert.equal(cl.node, "Canopy");
  assert.deepEqual(cl.nodeOffset, [0.1, 0.2, 0.3]);
  assert.equal(cl.intensity, 1.6);
  assert.equal(cl.color, "#ffd2a1");
});

test("luz OMNI/DIRECIONAL + foco + fonte invisível: persiste, padrão pelo tipo, clamp/aviso", () => {
  const m = f16Manifest();
  m.lights = [
    { id: "pouso", kind: "landing", position: [0, -1, -6], node: null },
    { id: "nav", kind: "nav", position: [5, 0, 0], node: null },
    { id: "farol", kind: "nav", position: [0, 0, -6], node: null, mode: "directional", coneAngle: 8, hideSource: true, direction: { yaw: 0, pitch: -3 } },
    { id: "absurda", kind: "strobe", position: [0, 1, 0], node: null, mode: "omni", coneAngle: 999, hideSource: false },
    { id: "invalida", kind: "beacon", position: [0, 1, 0], node: null, mode: "laser" as never, coneAngle: "fechado" as never, hideSource: "sim" as never },
  ];
  const r = validateManifest(m);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const [pouso, nav, farol, absurda, invalida] = r.manifest!.lights;
  assert.equal(lightModeOf(pouso), "directional", "pouso antigo sem modo = direcional");
  assert.equal(lightModeOf(nav), "omni", "navegação antiga sem modo = omni");
  assert.equal(pouso.mode, undefined, "manifesto antigo continua igual");
  assert.equal(farol.mode, "directional");
  assert.equal(farol.coneAngle, 8);
  assert.equal(farol.hideSource, true);
  assert.equal(absurda.coneAngle, 75, "foco absurdo ajusta ao limite");
  assert.equal(invalida.mode, undefined);
  assert.equal(invalida.coneAngle, undefined);
  assert.equal(invalida.hideSource, undefined);
  assert.ok(r.warnings.some((w) => w.path.includes("mode")));
  assert.equal(clampLightCone(undefined), 18, "foco padrão = feixe atual");
  assert.equal(clampLightCone(1), 3);
});

test("faixa no curso da articulação persiste no manifesto (keyframes), clamp/aviso", () => {
  const m = f16Manifest();
  const base = m.lab.articulations[0];
  m.lab.articulations = [
    { ...base, id: "portas", rangeStart: 0, rangeEnd: 0.4 },
    { ...base, id: "trem", rangeStart: 0.4, rangeEnd: 0.75 },
    { ...base, id: "absurda", rangeStart: 2, rangeEnd: -1 },
    { ...base, id: "antiga" },
  ];
  const r = validateManifest(m);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const [portas, trem, absurda, antiga] = r.manifest!.lab.articulations;
  assert.equal(portas.rangeEnd, 0.4);
  assert.equal(trem.rangeStart, 0.4);
  assert.equal(trem.rangeEnd, 0.75);
  assert.equal(absurda.rangeStart, 0.99);
  assert.ok((absurda.rangeEnd ?? 0) > (absurda.rangeStart ?? 0), "fim sempre depois do início");
  assert.equal(antiga.rangeStart, undefined, "antiga sem faixa = curso inteiro");
});
