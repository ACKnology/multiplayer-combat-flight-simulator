/**
 * Driver de filesystem LOCAL — SOMENTE desenvolvimento e SOMENTE por opt-in explícito
 * (AIRCRAFT_STORAGE_DRIVER=fs + AIRCRAFT_STORAGE_FS_DIR). O filesystem de uma
 * instância de deploy não é considerado persistente (PRD 03 §2).
 */
import { mkdir, readFile, rm, writeFile, readdir, stat, rename, open } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import type { ObjectInfo, RangeRead, StorageDriver, StoredObject } from "./types";
import { contentTypeOf } from "./keys";

export class FsStorage implements StorageDriver {
  readonly name = "fs";
  readonly persistent = false;
  private root: string;
  constructor(dir: string) {
    this.root = resolve(dir);
  }
  private path(key: string) {
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error("chave fora da raiz do armazenamento");
    return p;
  }
  async put(key: string, data: Uint8Array, _contentType: string) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, data);
    await rename(tmp, p);
  }
  async get(key: string): Promise<StoredObject | null> {
    try {
      const data = new Uint8Array(await readFile(this.path(key)));
      return { key, data, contentType: contentTypeOf(key), size: data.byteLength, sha256: createHash("sha256").update(data).digest("hex") };
    } catch {
      return null;
    }
  }
  async head(key: string): Promise<ObjectInfo | null> {
    try {
      const s = await stat(this.path(key));
      return { key, contentType: contentTypeOf(key), size: s.size, sha256: null };
    } catch {
      return null;
    }
  }
  async getRange(key: string, start: number, end: number): Promise<RangeRead | null> {
    let fh;
    try {
      fh = await open(this.path(key), "r");
    } catch {
      return null;
    }
    try {
      const size = (await fh.stat()).size;
      const s = Math.max(0, Math.min(start, size));
      const e = Math.max(s, Math.min(end, size));
      const buf = Buffer.alloc(e - s);
      let off = 0;
      while (off < buf.length) {
        const { bytesRead } = await fh.read(buf, off, buf.length - off, s + off);
        if (!bytesRead) break;
        off += bytesRead;
      }
      return { data: new Uint8Array(buf.buffer, buf.byteOffset, off), size, contentType: contentTypeOf(key), sha256: null };
    } finally {
      await fh.close();
    }
  }
  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }
  async list(prefix: string) {
    const out: string[] = [];
    const walk = async (d: string) => {
      let ents;
      try {
        ents = await readdir(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        const full = join(d, e.name);
        if (e.isDirectory()) await walk(full);
        else if (!e.name.includes(".tmp-")) out.push(full.slice(this.root.length + 1).split(sep).join("/"));
      }
    };
    await walk(this.root);
    return out.filter((k) => k.startsWith(prefix)).sort();
  }
  async health() {
    try {
      await mkdir(this.root, { recursive: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }
}
