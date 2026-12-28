/**
 * Cache PERSISTENTE no navegador dos arquivos do catálogo (GLB + texturas
 * externas) — Cache Storage, por cima do download em partes de 3,5 MiB.
 *
 * Por que não só o cache HTTP: o servidor já manda `immutable` + ETag por
 * versão, mas o download em partes (`?part=n`) depende de o navegador manter
 * TODAS as partes no cache HTTP (evicção parcial = baixar de novo) e o
 * arquivo montado não fica guardado. Aqui o arquivo INTEIRO montado fica no
 * Cache Storage e só baixa de novo quando a versão ativa muda.
 *
 * Chave: aeronave + versão + checksum (quando conhecido) + arquivo. Versão do
 * catálogo é imutável no servidor, então versão nova = chave nova = nunca
 * serve bytes velhos depois que a ativa muda; o checksum na chave protege
 * ainda o caso patológico de número de versão reaproveitado após exclusão.
 * Metadados leves (tamanho, checksum, data) vão nos cabeçalhos da resposta
 * guardada — nenhum índice separado para dessincronizar.
 *
 * Falha graciosa em tudo: sem Cache Storage (contexto inseguro, navegador
 * antigo), quota cheia ou erro de leitura/escrita → baixa pela rede como
 * antes, sem quebrar progresso nem texturas externas.
 */
import { fetchInParts } from "./transfer";

export const GLB_CACHE_NAME = "sbvs-glb-v1";
/** Teto do cache: acima disso, arquivos mais antigos (de outras aeronaves) saem. */
export const GLB_CACHE_MAX_BYTES = 512 * 1024 * 1024;
export const GLB_CACHE_MAX_FILES = 32;
/** Arquivo único maior que isto não é guardado (não vale expulsar o resto). */
export const GLB_CACHE_MAX_FILE_BYTES = 256 * 1024 * 1024;

export interface CatalogFileRef {
  aircraftId: string;
  version: number;
  /** caminho dentro da versão: "model.glb", "textures/x.png", … */
  file: string;
}

const CATALOG_FILE_RE = /^\/api\/aircraft-assets\/([^/]+)\/versions\/(\d+)\/files\/(.+)$/;

/** Extrai aeronave/versão/arquivo de uma URL do catálogo; null fora do catálogo. */
export function parseCatalogFileUrl(url: string): CatalogFileRef | null {
  const path = url.split(/[?#]/)[0];
  const m = CATALOG_FILE_RE.exec(path);
  if (!m) return null;
  try {
    return { aircraftId: decodeURIComponent(m[1]), version: Number(m[2]), file: decodeURIComponent(m[3]) };
  } catch {
    return null;
  }
}

/**
 * Chave do Cache Storage (URL sintética same-origin, nunca requisitada).
 * Determinística e testável: mesma aeronave/versão/checksum/arquivo → mesma
 * chave; qualquer mudança → chave diferente.
 */
export function glbCacheKey(ref: CatalogFileRef, checksum?: string | null): string {
  const seg = (s: string) => s.split("/").map(encodeURIComponent).join("/");
  return `/__sbvs_glb_cache__/${encodeURIComponent(ref.aircraftId)}/v${ref.version}/${checksum ? encodeURIComponent(checksum) : "sem-checksum"}/${seg(ref.file)}`;
}

/** Inverso de `glbCacheKey` (para invalidação/poda); null se não for chave nossa. */
export function parseGlbCacheKey(key: string): (CatalogFileRef & { checksum: string | null }) | null {
  const path = key.replace(/^https?:\/\/[^/]+/, "").split(/[?#]/)[0];
  const m = /^\/__sbvs_glb_cache__\/([^/]+)\/v(\d+)\/([^/]+)\/(.+)$/.exec(path);
  if (!m) return null;
  try {
    return {
      aircraftId: decodeURIComponent(m[1]),
      version: Number(m[2]),
      checksum: m[3] === "sem-checksum" ? null : decodeURIComponent(m[3]),
      file: m[4].split("/").map(decodeURIComponent).join("/"),
    };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ loja (injetável p/ testes)
export interface GlbCacheEntryMeta {
  key: string;
  size: number;
  cachedAt: number;
}
export interface GlbCacheStore {
  get(key: string): Promise<Uint8Array | null>;
  set(key: string, bytes: Uint8Array, meta: { checksum?: string | null; contentType: string }): Promise<void>;
  delete(key: string): Promise<boolean>;
  entries(): Promise<GlbCacheEntryMeta[]>;
}

const contentTypeOf = (file: string) =>
  file.endsWith(".glb") ? "model/gltf-binary" : file.endsWith(".png") ? "image/png" : file.endsWith(".webp") ? "image/webp" : file.endsWith(".jpg") || file.endsWith(".jpeg") ? "image/jpeg" : "application/octet-stream";

/** Loja real sobre Cache Storage; null quando indisponível (fallback gracioso). */
export function browserGlbCacheStore(): GlbCacheStore | null {
  if (typeof caches === "undefined" || typeof Response === "undefined") return null;
  const open = () => caches.open(GLB_CACHE_NAME);
  // Cache Storage exige URL absoluta; a chave lógica é caminho same-origin.
  const abs = (key: string) => new URL(key, location.origin).href;
  return {
    async get(key) {
      const hit = await (await open()).match(abs(key));
      if (!hit) return null;
      return new Uint8Array(await hit.arrayBuffer());
    },
    async set(key, bytes, meta) {
      const headers: Record<string, string> = {
        "content-type": meta.contentType,
        "x-sbvs-size": String(bytes.byteLength),
        "x-sbvs-cached-at": String(Date.now()),
      };
      if (meta.checksum) headers["x-sbvs-checksum"] = meta.checksum;
      await (await open()).put(abs(key), new Response(bytes.slice().buffer as ArrayBuffer, { headers }));
    },
    async delete(key) {
      return (await open()).delete(abs(key));
    },
    async entries() {
      const cache = await open();
      const reqs = await cache.keys();
      const out: GlbCacheEntryMeta[] = [];
      for (const r of reqs) {
        const hit = await cache.match(r);
        out.push({
          key: new URL(r.url).pathname,
          size: Number(hit?.headers.get("x-sbvs-size") ?? 0) || 0,
          cachedAt: Number(hit?.headers.get("x-sbvs-cached-at") ?? 0) || 0,
        });
      }
      return out;
    },
  };
}

// ------------------------------------------------------------------ registro de checksums/versões ativas
/**
 * O download (importedVisual) só conhece a URL; quem conhece checksum e
 * versão ativa é o cliente do catálogo. Ele registra aqui (metadado leve, em
 * memória) ao ler o catálogo/montar referências, e o cache usa na chave.
 */
const knownChecksums = new Map<string, string>();
const knownActiveVersion = new Map<string, number>();
const checksumId = (r: CatalogFileRef) => `${r.aircraftId}\n${r.version}\n${r.file}`;

export function rememberCatalogChecksum(aircraftId: string, version: number, file: string, checksum: string | null | undefined): void {
  if (checksum) knownChecksums.set(checksumId({ aircraftId, version, file }), checksum);
}
export function rememberActiveVersion(aircraftId: string, version: number | null): void {
  if (version === null) knownActiveVersion.delete(aircraftId);
  else knownActiveVersion.set(aircraftId, version);
}
export function knownChecksumFor(ref: CatalogFileRef): string | null {
  return knownChecksums.get(checksumId(ref)) ?? null;
}

// ------------------------------------------------------------------ invalidação (memória + persistente)
type InvalidateListener = (aircraftId: string, scope: { version?: number; keepVersion?: number }) => void;
const listeners = new Set<InvalidateListener>();
/** importedVisual assina para limpar também os caches em memória da sessão. */
export function onGlbCacheInvalidate(cb: InvalidateListener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export interface InvalidateOptions {
  store?: GlbCacheStore | null;
  /** versão específica; omitida = todas as versões da aeronave */
  version?: number;
  /** mantém as entradas desta versão (ex.: a recém-ativada) */
  keepVersion?: number;
}

/**
 * Remove do cache persistente os arquivos da aeronave (ou de uma versão) e
 * avisa os caches em memória. Nunca lança: invalidação é higiene, a chave por
 * versão+checksum já impede servir bytes velhos.
 */
export async function invalidateGlbCache(aircraftId: string, opts: InvalidateOptions = {}): Promise<number> {
  for (const cb of listeners) {
    try {
      cb(aircraftId, { version: opts.version, keepVersion: opts.keepVersion });
    } catch {
      /* ouvinte quebrado não bloqueia */
    }
  }
  if (opts.version === undefined && opts.keepVersion === undefined) {
    knownActiveVersion.delete(aircraftId);
    for (const k of [...knownChecksums.keys()]) if (k.startsWith(`${aircraftId}\n`)) knownChecksums.delete(k);
  }
  const store = opts.store === undefined ? browserGlbCacheStore() : opts.store;
  if (!store) return 0;
  let removed = 0;
  try {
    for (const e of await store.entries()) {
      const ref = parseGlbCacheKey(e.key);
      if (!ref || ref.aircraftId !== aircraftId) continue;
      if (opts.version !== undefined && ref.version !== opts.version) continue;
      if (opts.keepVersion !== undefined && ref.version === opts.keepVersion) continue;
      if (await store.delete(e.key)) removed++;
    }
  } catch {
    /* cache indisponível/cheio: segue sem invalidar o persistente */
  }
  return removed;
}

// ------------------------------------------------------------------ poda
/**
 * Decide o que sai para caber nos tetos: primeiro versões velhas do MESMO
 * arquivo quando a guardada é a ativa; depois os mais antigos de outras
 * aeronaves. Nunca remove `keepKey`. Pura e testável.
 */
export function planGlbCachePrune(
  entries: GlbCacheEntryMeta[],
  keepKey: string,
  opts: { maxBytes?: number; maxFiles?: number; activeVersionOf?: (aircraftId: string) => number | null } = {}
): string[] {
  const maxBytes = opts.maxBytes ?? GLB_CACHE_MAX_BYTES;
  const maxFiles = opts.maxFiles ?? GLB_CACHE_MAX_FILES;
  const keep = parseGlbCacheKey(keepKey);
  const doomed = new Set<string>();
  if (keep && opts.activeVersionOf?.(keep.aircraftId) === keep.version) {
    for (const e of entries) {
      if (e.key === keepKey) continue;
      const r = parseGlbCacheKey(e.key);
      if (r && r.aircraftId === keep.aircraftId && r.file === keep.file && r.version !== keep.version) doomed.add(e.key);
    }
  }
  let total = entries.filter((e) => !doomed.has(e.key)).reduce((a, e) => a + e.size, 0);
  let count = entries.length - doomed.size;
  const oldestFirst = entries
    .filter((e) => e.key !== keepKey && !doomed.has(e.key))
    .sort((a, b) => a.cachedAt - b.cachedAt);
  for (const e of oldestFirst) {
    if (total <= maxBytes && count <= maxFiles) break;
    doomed.add(e.key);
    total -= e.size;
    count--;
  }
  return [...doomed];
}

async function pruneAfterPut(store: GlbCacheStore, keepKey: string): Promise<void> {
  const entries = await store.entries();
  const doomed = planGlbCachePrune(entries, keepKey, { activeVersionOf: (id) => knownActiveVersion.get(id) ?? null });
  for (const k of doomed) await store.delete(k).catch(() => false);
}

// ------------------------------------------------------------------ download com cache
export interface CachedFetchOptions {
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
  /** checksum esperado (senão usa o registrado pelo cliente do catálogo) */
  checksum?: string | null;
  store?: GlbCacheStore | null;
  /** injetável p/ testes; padrão: download em partes de 3,5 MiB */
  fetchParts?: (url: string, o: { onProgress?: (p: number) => void; signal?: AbortSignal }) => Promise<ArrayBuffer>;
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  try {
    if (typeof crypto === "undefined" || !crypto.subtle) return null;
    const h = await crypto.subtle.digest("SHA-256", bytes.slice().buffer as ArrayBuffer);
    return Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/**
 * Baixa um arquivo do catálogo usando o cache persistente: acerto devolve os
 * bytes guardados (progresso 1, zero rede); falta baixa em partes, confere o
 * checksum quando conhecido (divergente = erro, nada é guardado), guarda e
 * poda. Fora do catálogo ou sem Cache Storage, é só o download em partes.
 */
export async function fetchCatalogFileCached(url: string, opts: CachedFetchOptions = {}): Promise<ArrayBuffer> {
  const fetchParts = opts.fetchParts ?? fetchInParts;
  const ref = parseCatalogFileUrl(url);
  const store = opts.store === undefined ? browserGlbCacheStore() : opts.store;
  if (!ref || !store) return fetchParts(url, { onProgress: opts.onProgress, signal: opts.signal });

  const checksum = opts.checksum ?? knownChecksumFor(ref);
  const key = glbCacheKey(ref, checksum);

  try {
    const hit = await store.get(key);
    if (hit && hit.byteLength > 0) {
      opts.onProgress?.(1);
      return hit.slice().buffer as ArrayBuffer;
    }
  } catch {
    /* leitura do cache falhou: baixa pela rede */
  }

  const buf = await fetchParts(url, { onProgress: opts.onProgress, signal: opts.signal });
  const bytes = new Uint8Array(buf);

  if (checksum && bytes.byteLength > 0) {
    const actual = await sha256Hex(bytes);
    if (actual && actual !== checksum.toLowerCase()) {
      throw new Error(`checksum do modelo diverge (esperado ${checksum.slice(0, 12)}…, recebido ${actual.slice(0, 12)}…)`);
    }
  }

  if (!opts.signal?.aborted && bytes.byteLength > 0 && bytes.byteLength <= GLB_CACHE_MAX_FILE_BYTES) {
    const meta = { checksum, contentType: contentTypeOf(ref.file) };
    try {
      await store.set(key, bytes, meta);
      await pruneAfterPut(store, key).catch(() => undefined);
    } catch {
      // Quota cheia: expulsa os mais antigos até liberar o tamanho deste
      // arquivo e tenta 1 vez; se ainda falhar, segue sem cache — o
      // download já deu certo.
      try {
        const entries = await store.entries();
        let freed = 0;
        for (const e of entries.filter((x) => x.key !== key).sort((a, b) => a.cachedAt - b.cachedAt)) {
          if (freed >= bytes.byteLength) break;
          if (await store.delete(e.key).catch(() => false)) freed += e.size;
        }
        await store.set(key, bytes, meta);
      } catch {
        /* sem cache persistente desta vez */
      }
    }
  }
  return buf;
}
