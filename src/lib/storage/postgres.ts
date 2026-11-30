/**
 * Driver PostgreSQL (PADRÃO). Único recurso persistente comprovadamente disponível
 * no deploy Arena.ai (DATABASE_URL do template Next.js + PostgreSQL).
 * Binários são gravados em blocos `bytea` (CHUNK_SIZE) dentro de uma transação:
 * um upload interrompido nunca deixa objeto parcial visível.
 */
import { and, asc, eq, like } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { storageChunks, storageObjects } from "@/db/schema";
import type { ObjectInfo, StorageDriver, StoredObject } from "./types";
import { StorageUnavailableError } from "./types";

export const PG_CHUNK_SIZE = 4 * 1024 * 1024;

type Db = NodePgDatabase<Record<string, never>>;

const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    throw new StorageUnavailableError(`PostgreSQL: ${e instanceof Error ? e.message : String(e)}`);
  }
};

export class PostgresStorage implements StorageDriver {
  readonly name = "postgres";
  readonly persistent = true;
  constructor(private db: Db) {}

  put(key: string, data: Uint8Array, contentType: string, sha256: string | null = null) {
    return wrap(async () => {
      const chunks = Math.max(1, Math.ceil(data.byteLength / PG_CHUNK_SIZE));
      await this.db.transaction(async (tx) => {
        await tx.delete(storageChunks).where(eq(storageChunks.key, key));
        for (let i = 0; i < chunks; i++) {
          const part = data.subarray(i * PG_CHUNK_SIZE, Math.min(data.byteLength, (i + 1) * PG_CHUNK_SIZE));
          await tx.insert(storageChunks).values({ key, seq: i, data: Buffer.from(part.buffer, part.byteOffset, part.byteLength) });
        }
        await tx
          .insert(storageObjects)
          .values({ key, contentType, size: data.byteLength, sha256, chunks })
          .onConflictDoUpdate({ target: storageObjects.key, set: { contentType, size: data.byteLength, sha256, chunks, createdAt: new Date() } });
      });
    });
  }

  get(key: string): Promise<StoredObject | null> {
    return wrap(async () => {
      const [obj] = await this.db.select().from(storageObjects).where(eq(storageObjects.key, key)).limit(1);
      if (!obj) return null;
      const rows = await this.db.select().from(storageChunks).where(eq(storageChunks.key, key)).orderBy(asc(storageChunks.seq));
      if (rows.length !== obj.chunks) return null; // objeto incompleto/corrompido = inexistente
      const out = new Uint8Array(obj.size);
      let off = 0;
      for (const r of rows) {
        const b = r.data as Buffer;
        if (off + b.byteLength > obj.size) return null;
        out.set(b, off);
        off += b.byteLength;
      }
      if (off !== obj.size) return null;
      return { key, data: out, contentType: obj.contentType, size: obj.size, sha256: obj.sha256 ?? null };
    });
  }

  head(key: string): Promise<ObjectInfo | null> {
    return wrap(async () => {
      const [obj] = await this.db.select().from(storageObjects).where(eq(storageObjects.key, key)).limit(1);
      return obj ? { key, contentType: obj.contentType, size: obj.size, sha256: obj.sha256 ?? null } : null;
    });
  }

  delete(key: string) {
    return wrap(async () => {
      await this.db.transaction(async (tx) => {
        await tx.delete(storageChunks).where(eq(storageChunks.key, key));
        await tx.delete(storageObjects).where(eq(storageObjects.key, key));
      });
    });
  }

  list(prefix: string) {
    return wrap(async () => {
      const esc = prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
      const rows = await this.db.select({ key: storageObjects.key }).from(storageObjects).where(and(like(storageObjects.key, `${esc}%`))).orderBy(asc(storageObjects.key));
      return rows.map((r) => r.key);
    });
  }

  async health() {
    try {
      await this.db.select({ key: storageObjects.key }).from(storageObjects).limit(1);
      return { ok: true };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }
}
