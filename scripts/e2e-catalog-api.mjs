// E2E da API do catálogo (PRD 03) contra um servidor em execução.
// Uso: BASE=http://localhost:3000 [ADMIN_TOKEN=...] node scripts/e2e-catalog-api.mjs [etapa]
// etapas: upload-v1 (padrão: tudo) | check | upload-v2 | rollback | write-glb <arquivo>
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const root = resolve(import.meta.dirname, "..");
const out = join(mkdtempSync(join(tmpdir(), "catalog-e2e-")), "fixture.mjs");
await build({
  entryPoints: [join(root, "src/lib/aircraft/catalog/testModel.ts")],
  bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "warning",
  alias: { "@": join(root, "src") }, external: ["three"],
});
const { syntheticAircraftGlb, syntheticF16Manifest } = await import(out);

const BASE = process.env.BASE ?? "http://localhost:3000";
const H = process.env.ADMIN_TOKEN ? { "x-aircraft-admin-token": process.env.ADMIN_TOKEN } : {};
const step = process.argv[2] ?? "all";
// WebP 1×1 válido (miniatura de teste)
const WEBP = Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64");

async function j(method, path, body) {
  const r = await fetch(BASE + path, { method, headers: H, body });
  const t = await r.text();
  let d;
  try { d = JSON.parse(t); } catch { d = t; }
  return { status: r.status, d };
}

async function upload(tag) {
  const fd = new FormData();
  fd.set("model", new Blob([syntheticAircraftGlb(tag)], { type: "model/gltf-binary" }), "F16 Sintetico.glb");
  fd.set("manifest", JSON.stringify(syntheticF16Manifest(`F-16C sintético ${tag}`)));
  fd.set("thumbnail", new Blob([WEBP], { type: "image/webp" }), "thumbnail.webp");
  const up = await j("POST", "/api/aircraft-assets/f16/versions", fd);
  assert.equal(up.status, 201, JSON.stringify(up.d));
  const v = up.d.version.version;
  console.log(`upload ${tag} → versão ${v} (${up.d.version.status})`);
  const val = await j("POST", `/api/aircraft-assets/f16/versions/${v}/validate`);
  assert.equal(val.status, 200, JSON.stringify(val.d));
  assert.equal(val.d.result.status, "validated", JSON.stringify(val.d.result.errors));
  console.log(`validar v${v} → ${val.d.result.status} (${val.d.result.warnings.length} avisos)`);
  const act = await j("POST", `/api/aircraft-assets/f16/versions/${v}/activate`);
  assert.equal(act.status, 200, JSON.stringify(act.d));
  assert.equal(act.d.result.activeVersion, v);
  console.log(`ativar v${v} → ativa = ${act.d.result.activeVersion}`);
  return v;
}

async function check() {
  const c = await j("GET", "/api/aircraft-assets");
  assert.equal(c.status, 200, JSON.stringify(c.d));
  const f16 = c.d.aircraft.find((a) => a.aircraftId === "f16");
  console.log(`catálogo: driver=${c.d.storage.driver} persistente=${c.d.storage.persistent} · F-16 ativa=v${f16.activeVersion} · versões=${f16.versions.map((v) => `${v.version}:${v.status}`).join(",")}`);
  assert.ok(f16.activeVersion, "F-16 deveria ter versão ativa");
  const r = await fetch(`${BASE}/api/aircraft-assets/f16/versions/${f16.activeVersion}/files/model.glb`);
  assert.equal(r.status, 200);
  const buf = new Uint8Array(await r.arrayBuffer());
  assert.equal(new TextDecoder().decode(buf.slice(0, 4)), "glTF");
  assert.equal(r.headers.get("etag"), `"${f16.active.checksum}"`);
  console.log(`model.glb servido: ${buf.length} bytes, ${r.headers.get("content-type")}, cache=${r.headers.get("cache-control")}`);
  const r304 = await fetch(`${BASE}/api/aircraft-assets/f16/versions/${f16.activeVersion}/files/model.glb`, { headers: { "if-none-match": r.headers.get("etag") } });
  assert.equal(r304.status, 304);
  const bad = await fetch(`${BASE}/api/aircraft-assets/f16/versions/${f16.activeVersion}/files/..%2F..%2Fa10%2Fv1%2Fmodel.glb`);
  assert.ok(bad.status === 404 || bad.status === 400, `traversal deveria falhar (${bad.status})`);
  return f16;
}

async function negative() {
  const fd = new FormData();
  fd.set("model", new Blob([Buffer.from("<script>alert(1)</script>")]), "x.glb");
  fd.set("manifest", "{}");
  const r = await j("POST", "/api/aircraft-assets/f16/versions", fd);
  assert.equal(r.status, 400, JSON.stringify(r.d));
  const r2 = await j("POST", "/api/aircraft-assets/f22/versions", fd);
  assert.equal(r2.status, 404);
  console.log("rejeições: GLB falso → 400, aeronave inexistente → 404");
}

if (step === "write-glb") {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.argv[3], syntheticAircraftGlb(process.argv[4] === "v2" ? "v2" : "v1"));
  console.log(`GLB sintético gravado em ${process.argv[3]}`);
  process.exit(0);
}
if (step === "upload-v1" || step === "all") {
  await negative();
  await upload("v1");
}
if (step === "check" || step === "all") await check();
if (step === "upload-v2" || step === "all") await upload("v2");
if (step === "rollback" || step === "all") {
  const r = await j("POST", "/api/aircraft-assets/f16/rollback");
  assert.equal(r.status, 200, JSON.stringify(r.d));
  console.log(`rollback → ativa = v${r.d.result.activeVersion}`);
}
console.log("OK");
