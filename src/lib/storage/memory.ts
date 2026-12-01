/** Driver em memória — usado nos testes de contrato e como referência. NÃO persistente. */
import type { ObjectInfo, RangeRead, StorageDriver, StoredObject } from "./types";

export class MemoryStorage implements StorageDriver {
  readonly name = "memory";
  readonly persistent = false;
  private objects = new Map<string, StoredObject>();
  /** injeção de falha para testes (simula indisponibilidade) */
  failing = false;

  private check() {
    if (this.failing) throw new Error("armazenamento indisponível (simulado)");
  }
  async put(key: string, data: Uint8Array, contentType: string, sha256: string | null = null) {
    this.check();
    this.objects.set(key, { key, data: new Uint8Array(data), contentType, size: data.byteLength, sha256 });
  }
  async get(key: string) {
    this.check();
    const o = this.objects.get(key);
    return o ? { ...o, data: new Uint8Array(o.data) } : null;
  }
  async head(key: string): Promise<ObjectInfo | null> {
    this.check();
    const o = this.objects.get(key);
    return o ? { key, contentType: o.contentType, size: o.size, sha256: o.sha256 } : null;
  }
  async getRange(key: string, start: number, end: number): Promise<RangeRead | null> {
    this.check();
    const o = this.objects.get(key);
    if (!o) return null;
    const s = Math.max(0, Math.min(start, o.size));
    const e = Math.max(s, Math.min(end, o.size));
    return { data: o.data.slice(s, e), size: o.size, contentType: o.contentType, sha256: o.sha256 };
  }
  async delete(key: string) {
    this.check();
    this.objects.delete(key);
  }
  async list(prefix: string) {
    this.check();
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
  async health() {
    return this.failing ? { ok: false, detail: "falha simulada" } : { ok: true };
  }
}
