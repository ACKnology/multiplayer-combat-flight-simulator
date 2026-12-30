/**
 * Lista da primeira tela /aircraft ("AERONAVES DISPONÍVEIS") — lógica PURA.
 *
 * Junta, só com metadados leves (nenhum thumbnail, nenhum GLB, nenhum HEAD):
 *  - Personalizadas: entradas `custom-*` do catálogo real (`loadCatalog`),
 *    mesmo sem `customSpec` (fallback igual ao do hangar: customSpec da
 *    entrada → customSpec do manifesto ativo → nome da entrada).
 *  - GLB no servidor: entradas NÃO personalizadas com versão ATIVA com
 *    manifesto no catálogo. GLB estático do Registry (public/aircraft/*)
 *    NUNCA entra: sem consultar o servidor não dá para saber se o arquivo
 *    existe (no repo só há aircraft.json, sem model.glb — ex.: o
 *    "172 Skyhawk GLB" é fallback procedural) e listar o que não carrega
 *    engana; HEAD em massa para descobrir isso custaria uma requisição por
 *    aeronave a cada abertura da tela. Quem tem GLB de verdade tem versão
 *    ativa no catálogo e aparece por ela.
 *  - Procedurais: entradas procedurais do Registry, uma vez cada (o
 *    equivalente procedural do GLB estático sem arquivo aparece aqui, sem
 *    duplicar). Se a mesma aeronave também tem GLB ativo no servidor, ela
 *    aparece nos dois grupos com selos distintos (fontes visuais distintas:
 *    "GLB vN" × "Procedural") — não é duplicata, é escolha de fonte.
 */

export type AircraftListGroup = "custom" | "glb" | "procedural";
export type AircraftListFilter = "all" | AircraftListGroup;

export const AIRCRAFT_GROUP_LABEL: Record<AircraftListGroup, string> = {
  custom: "Personalizadas",
  glb: "GLB no servidor",
  procedural: "Procedurais",
};
export const AIRCRAFT_GROUP_ORDER: AircraftListGroup[] = ["custom", "glb", "procedural"];

/** Entrada do Registry reduzida ao que a lista usa (estrutural, sem importar o Registry). */
export interface ListingRegistryEntry {
  id: string;
  name: string;
  manufacturer?: string;
  model?: string;
  variant?: string;
  category?: string;
  icaoType?: string;
  origin: "procedural" | "glb";
}

/** Entrada do catálogo reduzida ao que a lista usa (estrutural, sem importar o cliente). */
export interface ListingCatalogEntry {
  aircraftId: string;
  name?: string;
  customSpec?: { name?: string; short?: string } | null;
  activeVersion: number | null;
  updatedAt?: string | null;
  active?: {
    checksum?: string;
    fileSize?: number;
    manifest?: { name?: string; customSpec?: { name?: string; short?: string } | null } | null;
  } | null;
}

export interface AircraftListItem {
  /** chave estável p/ seleção/React: `${group}:${aircraftId}` */
  key: string;
  group: AircraftListGroup;
  /** id no catálogo (custom/glb) ou no Registry (procedural) */
  aircraftId: string;
  /** id da entrada do Registry correspondente, quando existe (procedural ou GLB de aeronave conhecida) */
  registryId: string | null;
  name: string;
  /** linha leve de detalhe (fabricante/modelo ou versão/tamanho) */
  detail: string;
  badges: string[];
  /** tem GLB ativo no servidor (personalizada ou não) */
  hasActiveGlb: boolean;
  activeVersion: number | null;
  fileSize: number | null;
  updatedAt: string | null;
  /** texto normalizado de busca (nome, ids, fabricante, modelo, selos) */
  searchText: string;
}

export interface AircraftListSection {
  group: AircraftListGroup;
  label: string;
  items: AircraftListItem[];
}

/** Minúsculas, sem acento, pontuação vira espaço. */
export function normalizeSearch(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Casa a busca: cada termo precisa aparecer no texto normalizado OU na forma
 * compacta (sem espaços), para "F-15", "f15" e "f 15" acharem "F-15 Eagle".
 */
export function matchesSearch(searchText: string, query: string): boolean {
  const q = normalizeSearch(query);
  if (!q) return true;
  const compact = searchText.replace(/ /g, "");
  return q.split(" ").every((term) => searchText.includes(term) || compact.includes(term));
}

const byName = (a: AircraftListItem, b: AircraftListItem) =>
  a.name.localeCompare(b.name, "pt-BR", { numeric: true, sensitivity: "base" }) || a.aircraftId.localeCompare(b.aircraftId);

export function formatFileSize(bytes: number | null | undefined): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v.toLocaleString("pt-BR", { maximumFractionDigits: v >= 100 ? 0 : 1 })} ${units[u]}`;
}

function makeItem(partial: Omit<AircraftListItem, "key" | "searchText">, extraSearch: (string | undefined)[]): AircraftListItem {
  const searchText = normalizeSearch(
    [partial.name, partial.aircraftId, partial.registryId ?? "", partial.detail, ...partial.badges, ...extraSearch.filter(Boolean)].join(" ")
  );
  return { ...partial, key: `${partial.group}:${partial.aircraftId}`, searchText };
}

/**
 * Monta a lista completa (grupos na ordem Personalizadas → GLB → Procedurais,
 * alfabética dentro de cada grupo). Não faz rede: só cruza os metadados dados.
 */
export function buildAircraftListing(registry: ListingRegistryEntry[], catalog: ListingCatalogEntry[]): AircraftListItem[] {
  const procedural = new Map<string, ListingRegistryEntry>();
  for (const r of registry) {
    // GLB estático do Registry fica fora (ver cabeçalho); procedural uma vez por id.
    if (r.origin === "procedural" && !procedural.has(r.id)) procedural.set(r.id, r);
  }

  const items: AircraftListItem[] = [];
  const seenCatalog = new Set<string>();
  for (const e of catalog) {
    if (!e.aircraftId || seenCatalog.has(e.aircraftId)) continue;
    seenCatalog.add(e.aircraftId);
    const isCustom = e.aircraftId.startsWith("custom-");
    const hasActiveGlb = e.activeVersion !== null && Boolean(e.active?.manifest);
    // Não personalizada sem GLB ativo não é listável como GLB (e a procedural
    // equivalente, se existir, já entra pelo Registry — sem duplicar).
    if (!isCustom && !hasActiveGlb) continue;

    const reg = procedural.get(e.aircraftId) ?? null;
    // Fallback de nome igual ao do hangar: sem customSpec, usa o do manifesto
    // ativo e, em último caso, o nome da entrada — a personalizada nunca some.
    const name =
      e.customSpec?.name || e.active?.manifest?.customSpec?.name || e.name || e.active?.manifest?.name || reg?.name || e.aircraftId;
    const size = formatFileSize(e.active?.fileSize);
    const detail = hasActiveGlb
      ? [`GLB ativo v${e.activeVersion}`, size].filter(Boolean).join(" · ")
      : "sem GLB ativo no servidor";
    items.push(
      makeItem(
        {
          group: isCustom ? "custom" : "glb",
          aircraftId: e.aircraftId,
          registryId: reg?.id ?? null,
          name,
          detail,
          badges: isCustom
            ? hasActiveGlb
              ? ["PERSONALIZADA", `GLB v${e.activeVersion}`]
              : ["PERSONALIZADA", "SEM GLB ATIVO"]
            : [`GLB v${e.activeVersion}`],
          hasActiveGlb,
          activeVersion: hasActiveGlb ? e.activeVersion : null,
          fileSize: e.active?.fileSize ?? null,
          updatedAt: e.updatedAt ?? null,
        },
        [e.customSpec?.short, e.active?.manifest?.customSpec?.short, reg?.manufacturer, reg?.model, reg?.icaoType]
      )
    );
  }

  for (const r of procedural.values()) {
    items.push(
      makeItem(
        {
          group: "procedural",
          aircraftId: r.id,
          registryId: r.id,
          name: r.name,
          detail: [r.manufacturer, r.model, r.variant].filter(Boolean).join(" · "),
          badges: ["PROCEDURAL"],
          hasActiveGlb: false,
          activeVersion: null,
          fileSize: null,
          updatedAt: null,
        },
        [r.category, r.icaoType]
      )
    );
  }

  const groupRank = (g: AircraftListGroup) => AIRCRAFT_GROUP_ORDER.indexOf(g);
  return items.sort((a, b) => groupRank(a.group) - groupRank(b.group) || byName(a, b));
}

/** Um item passa no filtro? "GLB" inclui personalizada com GLB ativo. */
export function matchesFilter(item: AircraftListItem, filter: AircraftListFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "custom":
      return item.group === "custom";
    case "glb":
      return item.hasActiveGlb;
    case "procedural":
      return item.group === "procedural";
  }
}

/** Aplica busca + filtro e devolve as seções agrupadas (vazias omitidas). */
export function filterAircraftListing(items: AircraftListItem[], query: string, filter: AircraftListFilter): AircraftListSection[] {
  const picked = items.filter((i) => matchesFilter(i, filter) && matchesSearch(i.searchText, query));
  return AIRCRAFT_GROUP_ORDER.map((group) => ({
    group,
    label: AIRCRAFT_GROUP_LABEL[group],
    items: picked.filter((i) => i.group === group),
  })).filter((s) => s.items.length > 0);
}

/** Contagens dos botões de filtro (sobre a lista inteira, sem a busca). */
export function listingCounts(items: AircraftListItem[]): Record<AircraftListFilter, number> {
  return {
    all: items.length,
    custom: items.filter((i) => matchesFilter(i, "custom")).length,
    glb: items.filter((i) => matchesFilter(i, "glb")).length,
    procedural: items.filter((i) => matchesFilter(i, "procedural")).length,
  };
}
