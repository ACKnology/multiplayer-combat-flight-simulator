// Testes puros da lista /aircraft (item 5) e do cache de GLB (item 6).
// Rodam junto com catalog.test.ts (importado por ele): node scripts/test-catalog.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  buildAircraftListing,
  filterAircraftListing,
  listingCounts,
  matchesSearch,
  type ListingCatalogEntry,
  type ListingRegistryEntry,
} from "../listing";
import {
  fetchCatalogFileCached,
  glbCacheKey,
  invalidateGlbCache,
  parseCatalogFileUrl,
  parseGlbCacheKey,
  planGlbCachePrune,
  rememberActiveVersion,
  rememberCatalogChecksum,
  type GlbCacheStore,
} from "../glbCache";

// ------------------------------------------------------------------ lista
const REGISTRY: ListingRegistryEntry[] = [
  { id: "f16", name: "F-16C Fighting Falcon", manufacturer: "Lockheed Martin", model: "F-16C", origin: "procedural" },
  { id: "c172", name: "Cessna 172 Skyhawk", manufacturer: "Cessna", model: "172", origin: "procedural" },
  { id: "b737", name: "Boeing 737-800", manufacturer: "Boeing", model: "737-800", origin: "procedural" },
  // GLB estáticos do Registry (sem arquivo garantido no servidor)
  { id: "glb-c172", name: "Cessna 172 Skyhawk", manufacturer: "Cessna", model: "172P", origin: "glb" },
  { id: "glb-b789", name: "Boeing 787-9 Dreamliner", manufacturer: "Boeing", model: "787-9", origin: "glb" },
];

const manifest = (name: string, customSpec?: { name: string; short: string }) =>
  ({ name, customSpec }) as ListingCatalogEntry["active"] extends { manifest?: infer M } | null | undefined ? M : never;

const CATALOG: ListingCatalogEntry[] = [
  // F-15 personalizado SEM customSpec na entrada (só no manifesto): não pode sumir
  {
    aircraftId: "custom-f15",
    name: "F-15 Eagle",
    activeVersion: 3,
    updatedAt: "2026-12-28T10:00:00Z",
    active: { checksum: "abc", fileSize: 42 * 1024 * 1024, manifest: manifest("F-15 Eagle", { name: "F-15 Eagle", short: "F-15" }) },
  },
  // personalizada sem customSpec em lugar nenhum e sem GLB ativo: aparece mesmo assim
  { aircraftId: "custom-xpto", name: "Avião do Chris", activeVersion: null, active: null },
  // aeronave conhecida com GLB ativo no servidor
  {
    aircraftId: "f16",
    name: "F-16C Fighting Falcon",
    activeVersion: 2,
    active: { checksum: "def", fileSize: 10 * 1024 * 1024, manifest: manifest("F-16C") },
  },
  // conhecida SEM versão ativa: não vira GLB; a procedural já cobre
  { aircraftId: "c172", name: "Cessna 172 Skyhawk", activeVersion: null, active: null },
];

test("lista: personalizada sem customSpec aparece (fallback do hangar) e GLB estático sem arquivo não", () => {
  const items = buildAircraftListing(REGISTRY, CATALOG);
  const f15 = items.find((i) => i.aircraftId === "custom-f15");
  assert.ok(f15, "F-15 personalizado presente");
  assert.equal(f15.group, "custom");
  assert.equal(f15.hasActiveGlb, true);
  assert.equal(f15.activeVersion, 3);
  assert.ok(items.some((i) => i.aircraftId === "custom-xpto" && i.group === "custom" && !i.hasActiveGlb));
  // 172 Skyhawk GLB pré-definido sem arquivo NÃO aparece como GLB; procedural uma vez só
  assert.ok(!items.some((i) => i.aircraftId === "glb-c172"));
  assert.ok(!items.some((i) => i.aircraftId === "glb-b789"));
  assert.equal(items.filter((i) => i.aircraftId === "c172").length, 1);
  assert.equal(items.find((i) => i.aircraftId === "c172")?.group, "procedural");
});

test("lista: grupos na ordem, alfabética dentro do grupo, GLB só com versão ativa", () => {
  const items = buildAircraftListing(REGISTRY, CATALOG);
  assert.deepEqual(
    items.map((i) => `${i.group}:${i.aircraftId}`),
    ["custom:custom-xpto", "custom:custom-f15", "glb:f16", "procedural:b737", "procedural:c172", "procedural:f16"]
  );
  // f16 aparece como GLB v2 e como procedural (fontes distintas, selos distintos)
  assert.deepEqual(items.find((i) => i.key === "glb:f16")?.badges, ["GLB v2"]);
  assert.deepEqual(items.find((i) => i.key === "procedural:f16")?.badges, ["PROCEDURAL"]);
});

test("lista: busca F-15 filtra (com/sem hífen) e filtros contam certo", () => {
  const items = buildAircraftListing(REGISTRY, CATALOG);
  for (const q of ["F-15", "f15", "f 15", "eagle"]) {
    const sections = filterAircraftListing(items, q, "all");
    assert.deepEqual(sections.flatMap((s) => s.items.map((i) => i.aircraftId)), ["custom-f15"], `busca ${q}`);
  }
  assert.equal(matchesSearch("cessna 172 skyhawk", "céssna"), true);
  // filtro GLB inclui personalizada com GLB ativo, exclui sem GLB ativo e procedural
  assert.deepEqual(
    filterAircraftListing(items, "", "glb").flatMap((s) => s.items.map((i) => i.aircraftId)),
    ["custom-f15", "f16"]
  );
  assert.deepEqual(
    filterAircraftListing(items, "", "custom").flatMap((s) => s.items.map((i) => i.aircraftId)),
    ["custom-xpto", "custom-f15"]
  );
  assert.deepEqual(listingCounts(items), { all: 6, custom: 2, glb: 2, procedural: 3 });
});

test("lista: 60 aeronaves ordenam e filtram sem duplicar ids", () => {
  const many: ListingCatalogEntry[] = Array.from({ length: 60 }, (_, n) => ({
    aircraftId: `custom-a${String(n).padStart(2, "0")}`,
    name: `Aeronave ${String(59 - n).padStart(2, "0")}`,
    activeVersion: 1,
    active: { checksum: `c${n}`, fileSize: 1024, manifest: manifest(`Aeronave ${59 - n}`) },
  }));
  const items = buildAircraftListing(REGISTRY, many);
  const customs = items.filter((i) => i.group === "custom");
  assert.equal(customs.length, 60);
  assert.equal(new Set(items.map((i) => i.key)).size, items.length);
  assert.equal(customs[0].name, "Aeronave 00");
  assert.equal(customs[59].name, "Aeronave 59");
});

// ------------------------------------------------------------------ cache
class MemoryStore implements GlbCacheStore {
  map = new Map<string, { bytes: Uint8Array; cachedAt: number }>();
  failSet = false;
  async get(key: string) {
    return this.map.get(key)?.bytes ?? null;
  }
  async set(key: string, bytes: Uint8Array, _meta?: { checksum?: string | null; contentType: string }) {
    void _meta;
    if (this.failSet) throw new Error("quota");
    this.map.set(key, { bytes: bytes.slice(), cachedAt: Date.now() + this.map.size });
  }
  async delete(key: string) {
    return this.map.delete(key);
  }
  async entries() {
    return [...this.map.entries()].map(([key, v]) => ({ key, size: v.bytes.byteLength, cachedAt: v.cachedAt }));
  }
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const URL_V1 = "/api/aircraft-assets/custom-f15/versions/1/files/model.glb";
const URL_V2 = "/api/aircraft-assets/custom-f15/versions/2/files/model.glb";

test("cache: chave por aeronave+versão+checksum+arquivo, ida e volta", () => {
  const ref = parseCatalogFileUrl("/api/aircraft-assets/custom-f15/versions/3/files/textures/asa%20esq.png?part=1");
  assert.deepEqual(ref, { aircraftId: "custom-f15", version: 3, file: "textures/asa esq.png" });
  assert.equal(parseCatalogFileUrl("/aircraft/c172/model.glb"), null);
  const k1 = glbCacheKey({ aircraftId: "custom-f15", version: 1, file: "model.glb" }, "aaa");
  assert.notEqual(k1, glbCacheKey({ aircraftId: "custom-f15", version: 2, file: "model.glb" }, "aaa"));
  assert.notEqual(k1, glbCacheKey({ aircraftId: "custom-f15", version: 1, file: "model.glb" }, "bbb"));
  assert.deepEqual(parseGlbCacheKey(k1), { aircraftId: "custom-f15", version: 1, checksum: "aaa", file: "model.glb" });
});

test("cache: segunda abertura vem do cache (zero rede); versão nova baixa de novo", async () => {
  const store = new MemoryStore();
  const bytes1 = new TextEncoder().encode("GLB-V1");
  const bytes2 = new TextEncoder().encode("GLB-V2-MUDOU");
  let downloads = 0;
  const fetchParts = async (url: string) => {
    downloads++;
    return (url === URL_V2 ? bytes2 : bytes1).slice().buffer as ArrayBuffer;
  };
  rememberCatalogChecksum("custom-f15", 1, "model.glb", sha(bytes1));
  rememberCatalogChecksum("custom-f15", 2, "model.glb", sha(bytes2));
  rememberActiveVersion("custom-f15", 1);

  const progress: number[] = [];
  const a = await fetchCatalogFileCached(URL_V1, { store, fetchParts, onProgress: (p) => progress.push(p) });
  assert.deepEqual(new Uint8Array(a), bytes1);
  const b = await fetchCatalogFileCached(URL_V1, { store, fetchParts, onProgress: (p) => progress.push(p) });
  assert.deepEqual(new Uint8Array(b), bytes1);
  assert.equal(downloads, 1, "segunda vez sem rede");
  assert.equal(progress[progress.length - 1], 1);

  // ativa muda → chave muda → baixa a nova, nunca serve a velha
  rememberActiveVersion("custom-f15", 2);
  const c = await fetchCatalogFileCached(URL_V2, { store, fetchParts });
  assert.deepEqual(new Uint8Array(c), bytes2);
  assert.equal(downloads, 2);
  // e a v1 do mesmo arquivo foi podada (guardada é a ativa)
  assert.equal(store.map.size, 1);
});

test("cache: checksum divergente não guarda nem serve; sem Cache Storage baixa direto", async () => {
  const store = new MemoryStore();
  const bytes = new TextEncoder().encode("GLB");
  await assert.rejects(
    fetchCatalogFileCached(URL_V1, { store, checksum: "0".repeat(64), fetchParts: async () => bytes.slice().buffer as ArrayBuffer }),
    /checksum/
  );
  assert.equal(store.map.size, 0);
  const direct = await fetchCatalogFileCached(URL_V1, { store: null, fetchParts: async () => bytes.slice().buffer as ArrayBuffer });
  assert.deepEqual(new Uint8Array(direct), bytes);
  // fora do catálogo: direto, sem tocar na loja
  const other = await fetchCatalogFileCached("/aircraft/c172/model.glb", { store, fetchParts: async () => bytes.slice().buffer as ArrayBuffer });
  assert.deepEqual(new Uint8Array(other), bytes);
  assert.equal(store.map.size, 0);
});

test("cache: quota cheia/erro de escrita não quebra o download", async () => {
  const store = new MemoryStore();
  store.failSet = true;
  const bytes = new TextEncoder().encode("GLB-GRANDE");
  const out = await fetchCatalogFileCached(URL_V1, { store, checksum: sha(bytes), fetchParts: async () => bytes.slice().buffer as ArrayBuffer });
  assert.deepEqual(new Uint8Array(out), bytes);
});

test("cache: invalidação por versão, mantendo a ativa, e total (excluir)", async () => {
  const store = new MemoryStore();
  const put = (id: string, v: number, file = "model.glb") =>
    store.set(glbCacheKey({ aircraftId: id, version: v, file }, `sum${v}`), new Uint8Array([1, 2, 3]), { contentType: "model/gltf-binary" });
  await put("custom-f15", 1);
  await put("custom-f15", 2);
  await put("custom-f15", 2, "textures/a.png");
  await put("f16", 1);

  await invalidateGlbCache("custom-f15", { store, version: 1 }); // excluir/salvar v1
  assert.equal(store.map.size, 3);
  await invalidateGlbCache("custom-f15", { store, keepVersion: 2 }); // ativar v2: nada sai
  assert.equal(store.map.size, 3);
  await invalidateGlbCache("custom-f15", { store }); // excluir a aeronave
  assert.deepEqual([...store.map.keys()].map((k) => parseGlbCacheKey(k)?.aircraftId), ["f16"]);
});

test("cache: poda por teto expulsa os mais antigos e nunca o recém-guardado", () => {
  const entry = (id: string, size: number, at: number) => ({
    key: glbCacheKey({ aircraftId: id, version: 1, file: "model.glb" }, "s"),
    size,
    cachedAt: at,
  });
  const keep = entry("custom-novo", 60, 99);
  const doomed = planGlbCachePrune([entry("a", 60, 1), entry("b", 60, 2), keep], keep.key, { maxBytes: 100, maxFiles: 10 });
  assert.deepEqual(doomed, [entry("a", 60, 1).key, entry("b", 60, 2).key]);
});
