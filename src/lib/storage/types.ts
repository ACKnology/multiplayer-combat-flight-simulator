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

export interface StorageDriver {
  /** identificação para diagnóstico ("postgres", "s3", "fs", "memory") */
  readonly name: string;
  /** true quando o driver sobrevive a reinícios/novas instâncias */
  readonly persistent: boolean;
  put(key: string, data: Uint8Array, contentType: string, sha256?: string | null): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  head(key: string): Promise<ObjectInfo | null>;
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
