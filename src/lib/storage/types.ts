/**
 * Camada de abstração de armazenamento de objetos (PRD 03 §2).
 *
 * Contrato mínimo e estável — qualquer driver (PostgreSQL, S3-compatível,
 * filesystem de desenvolvimento, memória para testes) implementa a mesma
 * interface. As chaves são SEMPRE geradas pelo servidor (ver keys.ts); o cliente
 * nunca envia caminhos de armazenamento.
 */
export interface StoredObject {
  key: string;
  data: Uint8Array;
  contentType: string;
  size: number;
  /** sha256 hex do conteúdo, quando conhecido pelo driver */
  sha256: string | null;
}

export interface ObjectInfo {
  key: string;
  contentType: string;
  size: number;
  sha256: string | null;
}

export interface RangeRead {
  data: Uint8Array;
  /** tamanho TOTAL do objeto */
  size: number;
  contentType: string;
  sha256: string | null;
}

export interface StorageDriver {
  /** identificação para diagnóstico ("postgres", "s3", "fs", "memory") */
  readonly name: string;
  /** true quando o driver sobrevive a reinícios/novas instâncias */
  readonly persistent: boolean;
  put(key: string, data: Uint8Array, contentType: string, sha256?: string | null): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  head(key: string): Promise<ObjectInfo | null>;
  /**
   * Lê somente os bytes [start, end) do objeto (opcional; ver `readRange`, que cai
   * para get+slice quando o driver não implementa). Usado para servir modelos
   * grandes em partes (limite de 4,5 MB por resposta de Function na Vercel).
   */
  getRange?(key: string, start: number, end: number): Promise<RangeRead | null>;
  /** remove o objeto (no-op se não existir) */
  delete(key: string): Promise<void>;
  /** lista chaves sob um prefixo (ordem lexicográfica) */
  list(prefix: string): Promise<string[]>;
  /** verificação leve de disponibilidade */
  health(): Promise<{ ok: boolean; detail?: string }>;
}

export class StorageUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageUnavailableError";
  }
}

/**
 * Leitura parcial [start, end) com recorte aos limites do objeto. Usa `getRange`
 * do driver quando existe; senão lê o objeto inteiro e recorta.
 */
export async function readRange(d: StorageDriver, key: string, start: number, end: number): Promise<RangeRead | null> {
  if (d.getRange) return d.getRange(key, start, end);
  const o = await d.get(key);
  if (!o) return null;
  const s = Math.max(0, Math.min(start, o.size));
  const e = Math.max(s, Math.min(end, o.size));
  return { data: o.data.subarray(s, e), size: o.size, contentType: o.contentType, sha256: o.sha256 };
}
