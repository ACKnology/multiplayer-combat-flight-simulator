/** Repositório do catálogo em PostgreSQL (Drizzle). Somente servidor. */
import { and, asc, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { aircraftAssets, aircraftAssetVersions, customAircraft } from "@/db/schema";
import type { AssetRow, CatalogRepository, CustomSpecRow, NewVersion, VersionRow } from "./repository";
import type { CustomAircraftParams } from "@/sim/aircraft";
import type { StatusChange } from "./versioning";

type Db = NodePgDatabase<Record<string, never>>;

const toVersion = (r: typeof aircraftAssetVersions.$inferSelect): VersionRow => ({
  ...r,
  status: r.status as VersionRow["status"],
  validation: (r.validation ?? {}) as VersionRow["validation"],
  textures: Array.isArray(r.textures) ? (r.textures as string[]) : [],
});

export class DrizzleCatalogRepository implements CatalogRepository {
  constructor(private db: Db) {}

  async listAssets(): Promise<AssetRow[]> {
    return this.db.select().from(aircraftAssets).orderBy(asc(aircraftAssets.aircraftId));
  }
  async getAsset(aircraftId: string) {
    const [a] = await this.db.select().from(aircraftAssets).where(eq(aircraftAssets.aircraftId, aircraftId)).limit(1);
    return a ?? null;
  }
  async ensureAsset(aircraftId: string, name: string) {
    await this.db.insert(aircraftAssets).values({ aircraftId, name }).onConflictDoNothing({ target: aircraftAssets.aircraftId });
    const a = await this.getAsset(aircraftId);
    if (!a) throw new Error("falha ao criar registro de aeronave importada");
    return a;
  }
  async listVersions(assetId: number) {
    const rows = await this.db.select().from(aircraftAssetVersions).where(eq(aircraftAssetVersions.assetId, assetId)).orderBy(asc(aircraftAssetVersions.version));
    return rows.map(toVersion);
  }
  async getVersion(assetId: number, version: number) {
    const [r] = await this.db.select().from(aircraftAssetVersions).where(and(eq(aircraftAssetVersions.assetId, assetId), eq(aircraftAssetVersions.version, version))).limit(1);
    return r ? toVersion(r) : null;
  }
  async createVersion(assetId: number, data: (version: number) => NewVersion) {
    return this.db.transaction(async (tx) => {
      // alocação atômica do número da versão (sequência por aeronave)
      const [{ version }] = await tx
        .update(aircraftAssets)
        .set({ version: sql`${aircraftAssets.version} + 1`, updatedAt: new Date() })
        .where(eq(aircraftAssets.id, assetId))
        .returning({ version: aircraftAssets.version });
      const d = data(version);
      const [row] = await tx
        .insert(aircraftAssetVersions)
        .values({ ...d, assetId, version, manifest: d.manifest as object, validation: d.validation as object, textures: d.textures })
        .returning();
      return toVersion(row);
    });
  }
  async updateVersion(id: number, patch: Partial<Pick<VersionRow, "status" | "validation" | "validatedAt" | "manifest">>) {
    await this.db
      .update(aircraftAssetVersions)
      .set({ ...patch, ...(patch.manifest !== undefined ? { manifest: patch.manifest as object } : {}), ...(patch.validation !== undefined ? { validation: patch.validation as object } : {}) })
      .where(eq(aircraftAssetVersions.id, id));
  }
  async applyActivation(assetId: number, changes: StatusChange[], active: VersionRow | null) {
    await this.db.transaction(async (tx) => {
      for (const c of changes) {
        await tx
          .update(aircraftAssetVersions)
          .set({ status: c.status, ...(c.activatedAt !== undefined ? { activatedAt: new Date(c.activatedAt) } : {}) })
          .where(and(eq(aircraftAssetVersions.assetId, assetId), eq(aircraftAssetVersions.version, c.version)));
      }
      await tx
        .update(aircraftAssets)
        .set({
          activeVersion: active?.version ?? null,
          storageKey: active?.storageKey ?? null,
          manifestKey: active?.manifestKey ?? null,
          thumbnailKey: active?.thumbnailKey ?? null,
          fileSize: active?.fileSize ?? 0,
          updatedAt: new Date(),
        })
        .where(eq(aircraftAssets.id, assetId));
    });
  }
  async deleteVersion(assetId: number, version: number) {
    await this.db.transaction(async (tx) => {
      await tx.delete(aircraftAssetVersions).where(and(eq(aircraftAssetVersions.assetId, assetId), eq(aircraftAssetVersions.version, version)));
      // se era a ativa, limpa o ponteiro (nunca aponta para versão apagada)
      await tx.update(aircraftAssets)
        .set({ activeVersion: null, storageKey: null, manifestKey: null, thumbnailKey: null, fileSize: 0, updatedAt: new Date() })
        .where(and(eq(aircraftAssets.id, assetId), eq(aircraftAssets.activeVersion, version)));
    });
  }
  async deleteAsset(aircraftId: string) {
    // versões caem por cascade (FK onDelete cascade)
    await this.db.delete(aircraftAssets).where(eq(aircraftAssets.aircraftId, aircraftId));
  }
  async listCustomSpecs(): Promise<CustomSpecRow[]> {
    const rows = await this.db.select().from(customAircraft).orderBy(asc(customAircraft.name));
    return rows.map((r) => ({ id: r.id, name: r.name, params: (r.params ?? {}) as CustomAircraftParams, updatedAt: r.updatedAt }));
  }
  async upsertCustomSpec(id: string, params: CustomAircraftParams) {
    await this.db
      .insert(customAircraft)
      .values({ id, name: params.name, params: params as object })
      .onConflictDoUpdate({ target: customAircraft.id, set: { name: params.name, params: params as object, updatedAt: new Date() } });
  }
  async deleteCustomSpec(id: string) {
    await this.db.delete(customAircraft).where(eq(customAircraft.id, id));
  }
}
