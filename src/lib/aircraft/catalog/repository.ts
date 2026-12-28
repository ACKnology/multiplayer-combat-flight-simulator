/**
 * Repositório do catálogo: interface + implementação em memória (testes).
 * A implementação Drizzle/PostgreSQL fica em drizzleRepository.ts (servidor).
 */
import type { StatusChange, VersionStatus } from "./versioning";
import type { CustomAircraftParams } from "@/sim/aircraft";

export interface CustomSpecRow { id: string; name: string; params: CustomAircraftParams; updatedAt: Date }

export interface AssetRow {
  id: number;
  aircraftId: string;
  name: string;
  format: string;
  activeVersion: number | null;
  storageKey: string | null;
  thumbnailKey: string | null;
  manifestKey: string | null;
  version: number;
  fileSize: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface VersionRow {
  id: number;
  assetId: number;
  version: number;
  status: VersionStatus;
  storageKey: string;
  manifestKey: string;
  thumbnailKey: string | null;
  checksum: string;
  fileSize: number;
  manifest: unknown;
  validation: { errors?: { path: string; message: string }[]; warnings?: { path: string; message: string }[] } | Record<string, never>;
  textures: string[];
  createdAt: Date;
  validatedAt: Date | null;
  activatedAt: Date | null;
}

export type NewVersion = Omit<VersionRow, "id" | "assetId" | "version" | "createdAt" | "validatedAt" | "activatedAt">;

export interface CatalogRepository {
  listAssets(): Promise<AssetRow[]>;
  getAsset(aircraftId: string): Promise<AssetRow | null>;
  ensureAsset(aircraftId: string, name: string): Promise<AssetRow>;
  listVersions(assetId: number): Promise<VersionRow[]>;
  getVersion(assetId: number, version: number): Promise<VersionRow | null>;
  /** aloca atomicamente o próximo número de versão e cria a linha */
  createVersion(assetId: number, data: (version: number) => NewVersion): Promise<VersionRow>;
  updateVersion(id: number, patch: Partial<Pick<VersionRow, "status" | "validation" | "validatedAt" | "manifest">>): Promise<void>;
  /** aplica as mudanças de status e atualiza o ponteiro da versão ativa numa transação */
  applyActivation(assetId: number, changes: StatusChange[], active: VersionRow | null): Promise<void>;
  /** exclui o registro do catálogo e todas as versões (arquivos são apagados pelo serviço) */
  deleteAsset(aircraftId: string): Promise<void>;
  /** exclui UMA versão (arquivos são apagados pelo serviço); se era a ativa, limpa o ponteiro */
  deleteVersion(assetId: number, version: number): Promise<void>;
  listCustomSpecs(): Promise<CustomSpecRow[]>;
  upsertCustomSpec(id: string, params: CustomAircraftParams): Promise<void>;
  deleteCustomSpec(id: string): Promise<void>;
}

export class MemoryCatalogRepository implements CatalogRepository {
  assets: AssetRow[] = [];
  versions: VersionRow[] = [];
  customSpecs: CustomSpecRow[] = [];
  private seq = 0;
  async listAssets() {
    return this.assets.map((a) => ({ ...a }));
  }
  async getAsset(aircraftId: string) {
    const a = this.assets.find((x) => x.aircraftId === aircraftId);
    return a ? { ...a } : null;
  }
  async ensureAsset(aircraftId: string, name: string) {
    let a = this.assets.find((x) => x.aircraftId === aircraftId);
    if (!a) {
      a = { id: ++this.seq, aircraftId, name, format: "glb", activeVersion: null, storageKey: null, thumbnailKey: null, manifestKey: null, version: 0, fileSize: 0, createdAt: new Date(), updatedAt: new Date() };
      this.assets.push(a);
    }
    return { ...a };
  }
  async listVersions(assetId: number) {
    return this.versions.filter((v) => v.assetId === assetId).sort((a, b) => a.version - b.version).map((v) => ({ ...v }));
  }
  async getVersion(assetId: number, version: number) {
    const v = this.versions.find((x) => x.assetId === assetId && x.version === version);
    return v ? { ...v } : null;
  }
  async createVersion(assetId: number, data: (version: number) => NewVersion) {
    const a = this.assets.find((x) => x.id === assetId);
    if (!a) throw new Error("asset inexistente");
    a.version += 1;
    const row: VersionRow = { ...data(a.version), id: ++this.seq, assetId, version: a.version, createdAt: new Date(), validatedAt: null, activatedAt: null };
    this.versions.push(row);
    return { ...row };
  }
  async updateVersion(id: number, patch: Partial<VersionRow>) {
    const v = this.versions.find((x) => x.id === id);
    if (v) Object.assign(v, patch);
  }
  async applyActivation(assetId: number, changes: StatusChange[], active: VersionRow | null) {
    for (const c of changes) {
      const v = this.versions.find((x) => x.assetId === assetId && x.version === c.version);
      if (!v) continue;
      v.status = c.status;
      if (c.activatedAt !== undefined) v.activatedAt = new Date(c.activatedAt);
    }
    const a = this.assets.find((x) => x.id === assetId)!;
    a.activeVersion = active?.version ?? null;
    a.storageKey = active?.storageKey ?? null;
    a.manifestKey = active?.manifestKey ?? null;
    a.thumbnailKey = active?.thumbnailKey ?? null;
    a.fileSize = active?.fileSize ?? 0;
    a.updatedAt = new Date();
  }
  async deleteVersion(assetId: number, version: number) {
    this.versions = this.versions.filter((v) => !(v.assetId === assetId && v.version === version));
    const a = this.assets.find((x) => x.id === assetId);
    if (a && a.activeVersion === version) {
      a.activeVersion = null; a.storageKey = null; a.manifestKey = null; a.thumbnailKey = null; a.fileSize = 0; a.updatedAt = new Date();
    }
  }
  async deleteAsset(aircraftId: string) {
    const a = this.assets.find((x) => x.aircraftId === aircraftId);
    if (!a) return;
    this.versions = this.versions.filter((v) => v.assetId !== a.id);
    this.assets = this.assets.filter((x) => x.id !== a.id);
  }
  async listCustomSpecs() {
    return this.customSpecs.map((c) => ({ ...c }));
  }
  async upsertCustomSpec(id: string, params: CustomAircraftParams) {
    const cur = this.customSpecs.find((c) => c.id === id);
    if (cur) { cur.name = params.name; cur.params = params; cur.updatedAt = new Date(); }
    else this.customSpecs.push({ id, name: params.name, params, updatedAt: new Date() });
  }
  async deleteCustomSpec(id: string) {
    this.customSpecs = this.customSpecs.filter((c) => c.id !== id);
  }
}
