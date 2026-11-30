/**
 * Seleção do driver de armazenamento por variáveis de ambiente.
 *
 *   AIRCRAFT_STORAGE_DRIVER = postgres (padrão) | s3 | fs
 *
 * - postgres: usa DATABASE_URL (recurso real do deploy Arena.ai).
 * - s3: exige AIRCRAFT_S3_ENDPOINT, AIRCRAFT_S3_BUCKET, AIRCRAFT_S3_REGION,
 *       AIRCRAFT_S3_ACCESS_KEY_ID, AIRCRAFT_S3_SECRET_ACCESS_KEY
 *       (opcionais: AIRCRAFT_S3_PREFIX, AIRCRAFT_S3_PATH_STYLE=false).
 * - fs: SOMENTE desenvolvimento; exige AIRCRAFT_STORAGE_FS_DIR e é recusado em
 *       produção (o filesystem da instância não é persistente).
 */
import type { StorageDriver } from "./types";
import { StorageUnavailableError } from "./types";

let cached: Promise<StorageDriver> | null = null;

export function storageDriverName(): string {
  return (process.env.AIRCRAFT_STORAGE_DRIVER || "postgres").trim().toLowerCase();
}

async function create(): Promise<StorageDriver> {
  const kind = storageDriverName();
  if (kind === "s3") {
    const need = ["AIRCRAFT_S3_ENDPOINT", "AIRCRAFT_S3_BUCKET", "AIRCRAFT_S3_REGION", "AIRCRAFT_S3_ACCESS_KEY_ID", "AIRCRAFT_S3_SECRET_ACCESS_KEY"];
    const missing = need.filter((k) => !process.env[k]);
    if (missing.length) throw new StorageUnavailableError(`driver s3 sem configuração: ${missing.join(", ")}`);
    const { S3Storage } = await import("./s3");
    return new S3Storage({
      endpoint: process.env.AIRCRAFT_S3_ENDPOINT!,
      bucket: process.env.AIRCRAFT_S3_BUCKET!,
      region: process.env.AIRCRAFT_S3_REGION!,
      accessKeyId: process.env.AIRCRAFT_S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.AIRCRAFT_S3_SECRET_ACCESS_KEY!,
      prefix: process.env.AIRCRAFT_S3_PREFIX || undefined,
      pathStyle: process.env.AIRCRAFT_S3_PATH_STYLE !== "false",
    });
  }
  if (kind === "fs") {
    const dir = process.env.AIRCRAFT_STORAGE_FS_DIR;
    if (!dir) throw new StorageUnavailableError("driver fs exige AIRCRAFT_STORAGE_FS_DIR (somente desenvolvimento)");
    if (process.env.NODE_ENV === "production") throw new StorageUnavailableError("driver fs recusado em produção: o filesystem local não é persistente");
    const { FsStorage } = await import("./fs");
    return new FsStorage(dir);
  }
  if (kind !== "postgres") throw new StorageUnavailableError(`AIRCRAFT_STORAGE_DRIVER desconhecido: ${kind}`);
  if (!process.env.DATABASE_URL) throw new StorageUnavailableError("DATABASE_URL ausente — armazenamento PostgreSQL indisponível");
  const [{ db }, { PostgresStorage }] = await Promise.all([import("@/db"), import("./postgres")]);
  return new PostgresStorage(db as never);
}

/** Driver configurado (memoizado). Falha de configuração não é cacheada. */
export function getStorage(): Promise<StorageDriver> {
  if (!cached) {
    cached = create().catch((e) => {
      cached = null;
      throw e;
    });
  }
  return cached;
}

/** Somente testes. */
export function __setStorageForTests(d: StorageDriver | null) {
  cached = d ? Promise.resolve(d) : null;
}

export * from "./types";
