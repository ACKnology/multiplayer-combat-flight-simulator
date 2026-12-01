// E2E do upload/download EM PARTES (limite de 4,5 MB da Vercel) contra um servidor em execução.
// Uso: BASE=http://localhost:3000 [ADMIN_TOKEN=...] [MB=12] node scripts/e2e-catalog-chunked.mjs
// Envia um GLB sintético de ~MB megabytes ao F-16C pelo fluxo init → PUT partes → complete,
// valida a versão e baixa o modelo em partes (?part=n), conferindo sha256. Nenhuma requisição
// ou resposta ultrapassa 3,5 MiB de corpo. Não ativa a versão.
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const root = resolve(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "catalog-e2e-chunked-"));
const out = join(dir, "fixture.mjs");
await build({
  stdin: {
    contents: `export * from "@/lib/aircraft/catalog/testModel"; export { fetchInParts, TRANSFER_PART_SIZE } from "@/lib/aircraft/catalog/transfer";`,
    resolveDir: root, loader: "ts",
  },
  bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "warning",
  alias: { "@": join(root, "src") }, external: ["three"],
});
const { syntheticAircraftGlb, syntheticF16Manifest, fetchInParts, TRANSFER_PART_SIZE } = await import(out);

const BASE = process.env.BASE ?? "http://localhost:3000";
const H = process.env.ADMIN_TOKEN ? { "x-aircraft-admin-token": process.env.ADMIN_TOKEN } : {};
const MB = Number(process.env.MB ?? 12);
const sha = (b) => createHash("sha256").update(b).digest("hex");

// GLB válido + chunk de tipo desconhecido (só gera aviso) até ~MB
const base = syntheticAircraftGlb("v1");
const pad = Math.ceil((MB * 1024 * 1024) / 4) * 4;
const glb = new Uint8Array(base.byteLength + 8 + pad);
glb.set(base);
const dv = new DataView(glb.buffer);
dv.setUint32(8, glb.byteLength, true);
dv.setUint32(base.byteLength, pad, true);
dv.setUint32(base.byteLength + 4, 0x5458454e, true);
for (let i = base.byteLength + 8; i < glb.byteLength; i++) glb[i] = (i * 31 + 7) & 0xff;
console.log(`modelo sintético: ${(glb.byteLength / 1048576).toFixed(2)} MB, sha256 ${sha(glb).slice(0, 12)}…`);

let maxReq = 0;
async function call(method, path, body, headers = {}) {
  if (body) maxReq = Math.max(maxReq, typeof body === "string" ? Buffer.byteLength(body) : body.byteLength);
  const r = await fetch(BASE + path, { method, headers: { ...H, ...headers }, body });
  const t = await r.text();
  let d;
  try { d = JSON.parse(t); } catch { d = t; }
  return { status: r.status, d };
}

const t0 = Date.now();
const init = await call("POST", "/api/aircraft-assets/f16/uploads", JSON.stringify({ files: [{ kind: "model", name: "F16 Grande.glb", size: glb.byteLength, sha256: sha(glb) }] }), { "content-type": "application/json" });
assert.equal(init.status, 201, JSON.stringify(init.d));
const { uploadId, chunkSize, files } = init.d;
console.log(`init: upload ${uploadId}, ${files[0].chunks} partes de ${chunkSize} bytes`);
const order = [...Array(files[0].chunks).keys()].reverse(); // fora de ordem de propósito
for (const n of order) {
  const part = glb.subarray(n * chunkSize, Math.min(glb.byteLength, (n + 1) * chunkSize));
  const r = await call("PUT", `/api/aircraft-assets/f16/uploads/${uploadId}/files/0/chunks/${n}`, part, { "content-type": "application/octet-stream" });
  assert.equal(r.status, 200, JSON.stringify(r.d));
}
const done = await call("POST", `/api/aircraft-assets/f16/uploads/${uploadId}/complete`, JSON.stringify({ manifest: JSON.stringify(syntheticF16Manifest()) }), { "content-type": "application/json" });
assert.equal(done.status, 201, JSON.stringify(done.d));
const v = done.d.version;
console.log(`complete: versão ${v.version} (${v.status}), ${v.fileSize} bytes em ${Date.now() - t0} ms; maior corpo enviado ${maxReq} bytes`);
assert.equal(v.checksum, sha(glb));
assert.ok(maxReq <= TRANSFER_PART_SIZE);

const val = await call("POST", `/api/aircraft-assets/f16/versions/${v.version}/validate`);
assert.equal(val.status, 200, JSON.stringify(val.d));
assert.equal(val.d.result.status, "validated", JSON.stringify(val.d.result.errors));
console.log(`validate: ${val.d.result.status} (${val.d.result.warnings.length} aviso(s))`);

let maxResp = 0;
const counting = async (u, init) => {
  const r = await fetch(u.startsWith("http") ? u : BASE + u, init);
  const len = Number(r.headers.get("content-length") ?? 0);
  maxResp = Math.max(maxResp, len);
  return r;
};
const t1 = Date.now();
const buf = await fetchInParts(`/api/aircraft-assets/f16/versions/${v.version}/files/model.glb`, { fetchImpl: counting });
assert.equal(sha(new Uint8Array(buf)), sha(glb));
console.log(`download em partes: ${buf.byteLength} bytes em ${Date.now() - t1} ms, sha256 confere; maior resposta ${maxResp} bytes`);
assert.ok(maxResp <= TRANSFER_PART_SIZE);

const rr = await fetch(`${BASE}/api/aircraft-assets/f16/versions/${v.version}/files/model.glb`, { headers: { range: "bytes=1000-1999" } });
assert.equal(rr.status, 206);
assert.equal(rr.headers.get("content-range"), `bytes 1000-1999/${glb.byteLength}`);
assert.equal(sha(new Uint8Array(await rr.arrayBuffer())), sha(glb.subarray(1000, 2000)));
console.log("Range: 206 confere");

const noTok = await fetch(`${BASE}/api/aircraft-assets/f16/uploads`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
console.log(`init sem token: HTTP ${noTok.status}`);
console.log("E2E OK");
