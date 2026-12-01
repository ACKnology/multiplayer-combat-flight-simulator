/**
 * Transferência em partes (PRD 03) — código isomórfico, sem Node nem DOM além de
 * `fetch`. Na Vercel, tanto o CORPO da requisição quanto a RESPOSTA de uma
 * Function são limitados a 4,5 MB; por isso uploads e downloads grandes do
 * catálogo trafegam em partes de no máximo `TRANSFER_PART_SIZE`.
 */

/** 3,5 MiB: abaixo de 4,5 MB com folga para cabeçalhos/multipart. */
export const TRANSFER_PART_SIZE = 3.5 * 1024 * 1024;

/** Acima deste total o cliente usa o upload em partes em vez do multipart único. */
export const CHUNKED_UPLOAD_THRESHOLD = TRANSFER_PART_SIZE;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Erro HTTP com status (para decidir se vale repetir). */
export class TransferError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "TransferError";
  }
}

/** Repete `fn` até `attempts` vezes em falhas de rede, 408, 429 e 5xx (backoff exponencial). */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseDelayMs = 400): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const st = e instanceof TransferError ? e.status : 0;
      const retriable = st === 0 || st === 408 || st === 429 || st >= 500;
      if (!retriable || i === attempts - 1) break;
      if (e instanceof Error && e.name === "AbortError") break;
      await sleep(baseDelayMs * 2 ** i);
    }
  }
  throw last;
}

/** Executa tarefas com concorrência limitada; a primeira falha interrompe as demais. */
export async function runPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed: unknown = null;
  const lane = async () => {
    while (failed === null && next < items.length) {
      const it = items[next++];
      try {
        await worker(it);
      } catch (e) {
        if (failed === null) failed = e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, lane));
  if (failed !== null) throw failed;
}

export interface PartsFetchOptions {
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** concorrência das partes (padrão 2) */
  concurrency?: number;
}

const withPart = (url: string, n: number) => `${url}${url.includes("?") ? "&" : "?"}part=${n}`;

/**
 * Baixa um arquivo do catálogo em partes (`?part=n`, cada uma ≤ 3,5 MiB) e
 * concatena. A parte 0 informa o tamanho total (`x-asset-size`). Se o servidor
 * não suportar partes (sem o cabeçalho), usa a resposta inteira.
 * Cada parte é repetida até 3 vezes.
 */
export async function fetchInParts(url: string, o: PartsFetchOptions = {}): Promise<ArrayBuffer> {
  const f = o.fetchImpl ?? fetch;
  const get = async (n: number) => {
    const r = await f(withPart(url, n), { signal: o.signal });
    if (!r.ok) throw new TransferError(r.status, `HTTP ${r.status} ao baixar o modelo`);
    return r;
  };
  const first = await withRetry(() => get(0));
  const totalHdr = first.headers.get("x-asset-size");
  const partsHdr = first.headers.get("x-asset-parts");
  const firstBuf = new Uint8Array(await first.arrayBuffer());
  if (totalHdr === null || partsHdr === null) {
    o.onProgress?.(1);
    return firstBuf.buffer.slice(firstBuf.byteOffset, firstBuf.byteOffset + firstBuf.byteLength) as ArrayBuffer;
  }
  const total = Number(totalHdr);
  const parts = Number(partsHdr);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(parts) || parts < 1 || total < 0) throw new Error("cabeçalhos de partes inválidos");
  const out = new Uint8Array(total);
  const partSize = parts > 1 ? firstBuf.byteLength : total;
  if (firstBuf.byteLength > total) throw new Error("parte maior que o arquivo");
  out.set(firstBuf, 0);
  let done = firstBuf.byteLength;
  o.onProgress?.(total ? done / total : 1);
  const rest = Array.from({ length: parts - 1 }, (_, i) => i + 1);
  await runPool(rest, o.concurrency ?? 2, async (n) => {
    const buf = await withRetry(async () => new Uint8Array(await (await get(n)).arrayBuffer()));
    const off = n * partSize;
    const want = Math.min(partSize, total - off);
    if (buf.byteLength !== want) throw new Error(`parte ${n} com ${buf.byteLength} bytes (esperado ${want})`);
    out.set(buf, off);
    done += buf.byteLength;
    o.onProgress?.(done / total);
  });
  if (done !== total) throw new Error("download incompleto");
  return out.buffer;
}
