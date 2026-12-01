/**
 * Handlers HTTP do upload em partes e do download em partes (PRD 03).
 * Independentes do Next: as rotas só repassam `Request` + params, e os testes
 * chamam estes handlers com MemoryStorage. Dependências são obtidas DEPOIS do
 * controle de acesso (mesma ordem das rotas existentes).
 */
import { checkAdmin, errorResponse, NO_STORE, parseVersion } from "./httpCore";
import { completeChunkedUpload, initChunkedUpload, putUploadChunk, UPLOAD_CHUNK_SIZE } from "./chunkedUpload";
import { CatalogError, readVersionFile, readVersionFileRange, type CatalogDeps } from "./service";
import { TRANSFER_PART_SIZE } from "./transfer";

type GetDeps = () => Promise<CatalogDeps>;

const deny = (req: Request) => {
  const a = checkAdmin(req);
  return a.ok ? null : Response.json({ ok: false, error: a.error }, { status: a.status });
};

/** Lê o corpo como bytes sem nunca acumular mais que `max` (+1 para detectar excesso). */
export async function readBodyCapped(req: Request, max: number): Promise<Uint8Array> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > max) throw new CatalogError(413, `corpo acima de ${max} bytes`);
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new CatalogError(413, `corpo acima de ${max} bytes`);
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

async function readJson(req: Request, max: number): Promise<unknown> {
  const bytes = await readBodyCapped(req, max);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new CatalogError(400, "corpo JSON inválido");
  }
}

/** POST /:aircraftId/uploads — { files: [{ kind, name, size, sha256 }] } */
export async function initUploadHttp(req: Request, aircraftId: string, getDeps: GetDeps): Promise<Response> {
  const d = deny(req);
  if (d) return d;
  try {
    const body = await readJson(req, 256 * 1024);
    const result = await initChunkedUpload(aircraftId, body, await getDeps());
    return Response.json({ ok: true, ...result }, { status: 201, headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}

const parseIndex = (s: string, what: string) => {
  if (!/^(0|[1-9]\d{0,5})$/.test(s)) throw new CatalogError(404, `${what} inválido`);
  return Number(s);
};

/** PUT /:aircraftId/uploads/:uploadId/files/:index/chunks/:n — application/octet-stream ≤ chunkSize */
export async function putChunkHttp(req: Request, p: { aircraftId: string; uploadId: string; index: string; n: string }, getDeps: GetDeps): Promise<Response> {
  const d = deny(req);
  if (d) return d;
  try {
    const ct = req.headers.get("content-type") ?? "";
    if (ct && !ct.startsWith("application/octet-stream")) throw new CatalogError(415, "use application/octet-stream");
    const index = parseIndex(p.index, "arquivo");
    const n = parseIndex(p.n, "parte");
    const bytes = await readBodyCapped(req, UPLOAD_CHUNK_SIZE);
    const r = await putUploadChunk(p.aircraftId, p.uploadId, index, n, bytes, await getDeps());
    return Response.json({ ok: true, ...r }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}

/** POST /:aircraftId/uploads/:uploadId/complete — { manifest } → nova versão draft (201) */
export async function completeUploadHttp(req: Request, p: { aircraftId: string; uploadId: string }, getDeps: GetDeps): Promise<Response> {
  const d = deny(req);
  if (d) return d;
  try {
    const body = await readJson(req, 1024 * 1024);
    const version = await completeChunkedUpload(p.aircraftId, p.uploadId, body, await getDeps());
    return Response.json({ ok: true, version }, { status: 201, headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}

/** Interpreta um único intervalo `bytes=a-b`, `bytes=a-` ou `bytes=-n`. null = cabeçalho ignorado. */
export function parseRange(h: string | null, size: number): { start: number; end: number } | "unsatisfiable" | null {
  if (!h) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null; // múltiplos intervalos / inválido → arquivo inteiro
  let start: number;
  let end: number; // exclusivo
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return "unsatisfiable";
    start = Math.max(0, size - n);
    end = size;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size : Math.min(size, Number(m[2]) + 1);
    if (m[2] !== "" && Number(m[2]) < start) return null;
  }
  if (start >= size) return "unsatisfiable";
  return { start, end };
}

/**
 * GET /:id/versions/:v/files/<arquivo>
 *  - sem parâmetros: arquivo inteiro (compatível; na Vercel só funciona até 4,5 MB);
 *  - `?part=n`: n-ésima parte de 3,5 MiB, 200 + `x-asset-size`/`x-asset-parts`/`x-asset-range`
 *    (URL única por parte → cacheável pela CDN);
 *  - `Range: bytes=…`: 206 com `Content-Range`, recortado a 3,5 MiB por resposta.
 */
export async function serveFileHttp(req: Request, p: { aircraftId: string; version: string; path: string[] }, getDeps: GetDeps): Promise<Response> {
  try {
    const file = (p.path ?? []).join("/");
    const version = parseVersion(p.version);
    const url = new URL(req.url);
    const partParam = url.searchParams.get("part");
    const rangeHdr = req.headers.get("range");
    const base = (contentType: string, etag: string, status: string, cache = "public, max-age=31536000, immutable"): Record<string, string> => ({
      "content-type": contentType,
      etag,
      "cache-control": cache,
      "accept-ranges": "bytes",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": `inline; filename="${file.split("/").pop()}"`,
      "x-asset-status": status,
    });
    const body = (d: Uint8Array) => new Uint8Array(d) as unknown as BodyInit;
    const deps = await getDeps();

    if (partParam !== null) {
      if (!/^(0|[1-9]\d{0,5})$/.test(partParam)) throw new CatalogError(400, "parte inválida");
      const n = Number(partParam);
      const start = n * TRANSFER_PART_SIZE;
      const f = await readVersionFileRange(p.aircraftId, version, file, start, start + TRANSFER_PART_SIZE, deps);
      const etag = `"${f.etag}-p${n}"`;
      const headers = {
        ...base(f.contentType, etag, f.status),
        "x-asset-size": String(f.size),
        "x-asset-parts": String(Math.max(1, Math.ceil(f.size / TRANSFER_PART_SIZE))),
        "x-asset-range": `${f.start}-${f.end}`,
      };
      if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
      return new Response(body(f.data), { headers: { ...headers, "content-length": String(f.data.byteLength) } });
    }

    if (rangeHdr) {
      // tamanho total primeiro (leitura mínima de 0 bytes)
      const probe = await readVersionFileRange(p.aircraftId, version, file, 0, 0, deps);
      const r = parseRange(rangeHdr, probe.size);
      if (r === "unsatisfiable") return new Response(null, { status: 416, headers: { "content-range": `bytes */${probe.size}`, ...NO_STORE } });
      if (r) {
        const end = Math.min(r.end, r.start + TRANSFER_PART_SIZE);
        const f = await readVersionFileRange(p.aircraftId, version, file, r.start, end, deps);
        // privado: a CDN não deve reutilizar um 206 para outro intervalo da mesma URL
        const headers = base(f.contentType, `"${f.etag}"`, f.status, "private, max-age=31536000, immutable");
        return new Response(body(f.data), {
          status: 206,
          headers: { ...headers, "content-range": `bytes ${f.start}-${f.end - 1}/${f.size}`, "content-length": String(f.data.byteLength) },
        });
      }
    }

    const f = await readVersionFile(p.aircraftId, version, file, deps);
    const etag = `"${f.etag}"`;
    const headers = base(f.contentType, etag, f.status);
    if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(body(f.data), { headers: { ...headers, "content-length": String(f.data.byteLength) } });
  } catch (e) {
    return errorResponse(e);
  }
}
