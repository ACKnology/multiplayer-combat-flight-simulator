/**
 * Prédios destrutíveis do OpenStreetMap (Frente 4 item 1 — etapa 6).
 *
 * Módulo PURO (sem THREE, sem rede): parse das pegadas do Overpass,
 * altura (tag real ou estimativa determinística por id), saúde pela
 * massa do prédio, máquina de estados íntegro→avariado→colapsado,
 * células geográficas de busca/cache, seleção LOD por distância/
 * altitude e cápsulas de colisão da pegada (mesmo sistema da etapa 5:
 * `segmentVsVolumes`/`contactBetweenVolumes` testam o prédio como
 * qualquer conjunto de volumes). A parte visual/rede fica em
 * cityBuildings.ts; a rota proxy+cache em /api/buildings.
 *
 * Determinismo: mesma pegada do OSM ⇒ mesma altura estimada, mesma cor,
 * mesmo HP em qualquer cliente/visita (hash do id, nada de Math.random)
 * — é o que permite o dano ser um evento no multiplayer e todos verem
 * o mesmo entulho.
 */
import type { CapsuleVolume } from "./collisionVolumes";

/** Recuperação do prédio colapsado: mesmo precedente das crateras de
 *  pista e dos prédios do aeroporto (150 s no relógio de recuperação,
 *  que PAUSA em guerra declarada — recovery.ts). Constante única p/
 *  mudar fácil; Infinity = só no fim da sessão. */
export const OSM_BUILDING_RESPAWN_MS = 150000;

/** Lado da célula de busca/cache (m). ~1,2 km: uma célula urbana densa
 *  tem centenas de pegadas; buscar por célula evita baixar a cidade
 *  inteira e o cache do servidor reutiliza entre jogadores/visitas. */
export const OSM_CELL_M = 1200;

/** Teto de prédios ATIVOS (com malha + Damageable) por qualidade. */
export const OSM_MAX_ACTIVE: Record<"low" | "medium" | "high", number> = {
  low: 260, medium: 480, high: 760,
};

/** Raio de spawn ao redor da aeronave por qualidade (m). Além disso o
 *  satélite/OSM do solo já conta a cidade; prédio 3D é p/ voo baixo. */
export const OSM_SPAWN_RADIUS_M: Record<"low" | "medium" | "high", number> = {
  low: 1600, medium: 2400, high: 3200,
};

/** Acima desta altura sobre o solo (m) os prédios somem (histerese):
 *  em altitude a textura do satélite basta (argumento do Chris) e o
 *  orçamento de FPS volta p/ o resto. Reaparecem descendo abaixo de
 *  OSM_SHOW_AGL_M. */
export const OSM_HIDE_AGL_M = 1400;
export const OSM_SHOW_AGL_M = 1050;

/** Pegada mínima p/ virar prédio (m²): abaixo é casinha/garagem que o
 *  satélite já mostra e só gastaria instância. */
export const OSM_MIN_AREA_M2 = 55;
/** Pegada máxima (m²): acima é terminal/estádio — continua valendo,
 *  mas a extrusão simplifica o polígono (teto de vértices). */
export const OSM_MAX_VERTS = 28;

export interface OsmFootprint {
  /** id da way no OSM (estável entre clientes) */
  id: number;
  /** anel externo em lat/lon (sem repetir o último ponto) */
  ring: { lat: number; lon: number }[];
  /** altura final (m): tag real ou estimativa determinística */
  heightM: number;
  /** true se a altura veio de tag (height/building:levels) */
  heightFromTag: boolean;
  /** tipo OSM (residential, commercial, yes...) */
  kind: string;
  name: string;
}

/** Hash determinístico 0..1 a partir do id (splitmix-ish). */
export function hash01(id: number, salt = 0): number {
  let h = (Math.floor(Math.abs(id)) ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

function parseHeightTag(v: string | undefined): number | null {
  if (!v) return null;
  const m = /^\s*([\d]+(?:[.,]\d+)?)\s*(m|ft|')?\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return null;
  return m[2] && m[2].toLowerCase() !== "m" ? n * 0.3048 : n;
}

/**
 * Altura do prédio: `height` > `building:levels`×3,1 m > estimativa
 * por tipo/área com variação determinística por id. Casa térrea não
 * vira torre e galpão grande não vira arranha-céu: a área grande com
 * tipo baixo achata; área pequena em zona densa pode subir.
 */
export function estimateHeightM(
  id: number, kind: string, areaM2: number, tags: Record<string, string>,
): { heightM: number; fromTag: boolean } {
  const h = parseHeightTag(tags.height) ?? parseHeightTag(tags["building:height"]);
  if (h) return { heightM: clamp(h, 2.5, 420), fromTag: true };
  const levels = Number(tags["building:levels"]);
  if (Number.isFinite(levels) && levels > 0) {
    return { heightM: clamp(levels * 3.1 + 1.2, 3, 420), fromTag: true };
  }
  const r = hash01(id, 7);
  const k = kind.toLowerCase();
  let base: number;
  if (/house|detached|bungalow|hut|shed|garage|roof/.test(k)) base = 3.2 + r * 2.4;
  else if (/transportation|terminal|airport/.test(k)) base = 10 + r * 5; // terminal: baixo e largo
  else if (/warehouse|industrial|hangar|barn|greenhouse/.test(k)) base = 8 + r * 6;
  else if (/church|chapel|cathedral|mosque|temple/.test(k)) base = 12 + r * 16;
  else if (/hospital|school|university|public|government|train_station/.test(k)) base = 10 + r * 14;
  else if (/commercial|retail|office|hotel/.test(k)) base = 12 + r * 34;
  else if (/apartments|residential/.test(k)) base = 9 + r * 30;
  else base = 7 + r * 22; // "yes" e demais: bloco urbano genérico
  // pegada enorme tende a ser baixa (shopping, galpão, terminal);
  // pegada enxuta em área densa tende a ser torre
  const areaK = areaM2 > 4000 ? 0.45 : areaM2 > 1800 ? 0.65 : areaM2 < 220 ? 1.35 : 1;
  return { heightM: clamp(base * areaK, 3, 180), fromTag: false };
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Área (m²) e centróide de um anel lat/lon (aprox. local equiretangular). */
export function ringAreaCentroid(ring: { lat: number; lon: number }[]) {
  const lat0 = ring.reduce((s, p) => s + p.lat, 0) / ring.length;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110540;
  let a2 = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const px = p.lon * kx, py = p.lat * ky, qx = q.lon * kx, qy = q.lat * ky;
    const cross = px * qy - qx * py;
    a2 += cross;
    cx += (px + qx) * cross;
    cy += (py + qy) * cross;
  }
  const area = Math.abs(a2) / 2;
  if (Math.abs(a2) < 1e-6) return { areaM2: 0, lat: lat0, lon: ring[0]?.lon ?? 0 };
  return { areaM2: area, lat: cy / (3 * a2) / ky, lon: cx / (3 * a2) / kx };
}

/**
 * Parse da resposta do Overpass (`out geom`): ways com `building`,
 * anel fechado, área mínima. Relações (multipolígonos) ficam de fora
 * nesta etapa — a maioria dos prédios é way simples; documentado como
 * limitação. Entrada inválida ⇒ lista vazia (fallback gracioso).
 */
export function parseOverpassBuildings(json: unknown): OsmFootprint[] {
  const els = (json as { elements?: unknown[] } | null)?.elements;
  if (!Array.isArray(els)) return [];
  const out: OsmFootprint[] = [];
  const seen = new Set<number>();
  for (const raw of els) {
    const e = raw as {
      type?: string; id?: number;
      geometry?: { lat: number; lon: number }[];
      tags?: Record<string, string>;
    };
    if (e?.type !== "way" || typeof e.id !== "number" || seen.has(e.id)) continue;
    const tags = e.tags ?? {};
    const kind = tags.building;
    if (!kind || kind === "no" || kind === "construction" || kind === "ruins") continue;
    if (!Array.isArray(e.geometry) || e.geometry.length < 4) continue;
    let ring = e.geometry.filter(
      (p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon),
    );
    // anel fechado repete o 1º ponto no fim: tira a repetição
    if (ring.length > 1) {
      const a = ring[0], b = ring[ring.length - 1];
      if (Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9) ring = ring.slice(0, -1);
    }
    if (ring.length < 3) continue;
    const { areaM2 } = ringAreaCentroid(ring);
    if (areaM2 < OSM_MIN_AREA_M2) continue;
    seen.add(e.id);
    const { heightM, fromTag } = estimateHeightM(e.id, kind, areaM2, tags);
    out.push({
      id: e.id, ring, heightM, heightFromTag: fromTag, kind,
      name: (tags.name ?? "").slice(0, 48),
    });
  }
  return out;
}

/**
 * Saúde pela massa: HP ~ volume^0,62 calibrado p/ casar com os prédios
 * que já existiam (edifício procedural 170, arranha-céu 420, terminal
 * 900). Casa térrea cai com rajada/bomba perto; torre pede míssil/
 * bomba direta. Canhão (dano ~16/tiro) fura e avaria, não derruba
 * torre sozinho num passe.
 */
export function buildingHp(areaM2: number, heightM: number): number {
  const vol = Math.max(1, areaM2) * Math.max(1, heightM);
  return Math.round(clamp(6.4 * Math.pow(vol, 0.39), 45, 1200));
}

export type BuildingState = "intacto" | "avariado" | "colapsado";

/** Máquina de estados pela fração de HP (o visual segue daqui). */
export function buildingState(hpFrac: number): BuildingState {
  if (hpFrac <= 0) return "colapsado";
  if (hpFrac < 0.55) return "avariado"; // fumaça/fogo (mesmo limiar dos prédios do aeroporto)
  return "intacto";
}

/** Nome exibido (rádio/rótulo): nome do OSM ou genérico pela altura. */
export function buildingDisplayName(fp: OsmFootprint): string {
  if (fp.name) return fp.name.toUpperCase();
  const k = fp.kind.toLowerCase();
  if (/transportation|terminal/.test(k)) return "TERMINAL DO AEROPORTO";
  if (/hangar/.test(k)) return "HANGAR";
  if (/airport/.test(k)) return "PRÉDIO DO AEROPORTO";
  if (fp.heightM >= 60) return "ARRANHA-CÉU";
  if (fp.heightM >= 18) return "EDIFÍCIO";
  return "PRÉDIO";
}

// ------------------------------------------------------------- células
/** Célula geográfica (grade lat/lon ~OSM_CELL_M) de um ponto. */
export function cellOf(lat: number, lon: number, cellM = OSM_CELL_M): { cx: number; cy: number; key: string } {
  const dLat = cellM / 110540;
  const dLon = cellM / Math.max(20000, 111320 * Math.cos((lat * Math.PI) / 180));
  const cx = Math.floor(lon / dLon), cy = Math.floor(lat / dLat);
  return { cx, cy, key: `${cy}:${cx}` };
}

/** Bbox lat/lon da célula (p/ query do Overpass). */
export function cellBbox(lat: number, lon: number, cellM = OSM_CELL_M) {
  const dLat = cellM / 110540;
  const dLon = cellM / Math.max(20000, 111320 * Math.cos((lat * Math.PI) / 180));
  const { cx, cy, key } = cellOf(lat, lon, cellM);
  return {
    key,
    south: cy * dLat, north: (cy + 1) * dLat,
    west: cx * dLon, east: (cx + 1) * dLon,
  };
}

/** Query Overpass da célula: só ways `building`, com geometria.
 *  `out geom` traz o anel embutido (sem segundo passo de nós). */
export function overpassQuery(south: number, west: number, north: number, east: number): string {
  const bb = `${south.toFixed(6)},${west.toFixed(6)},${north.toFixed(6)},${east.toFixed(6)}`;
  return `[out:json][timeout:25];way["building"](${bb});out geom;`;
}

// ---------------------------------------------------------------- LOD
export interface LodCandidate { id: number; distM: number; heightM: number; areaM2: number }

/**
 * Seleção LOD: dentro do raio, ordena por "importância visual"
 * (perto e alto primeiro — torre longe ainda marca a cidade; casinha
 * longe some primeiro) e corta no teto de ativos. Determinístico:
 * empate desfeito pelo id.
 */
export function selectLod<T extends LodCandidate>(cands: T[], radiusM: number, maxActive: number): T[] {
  return cands
    .filter((c) => c.distM <= radiusM + c.heightM) // torre na borda ainda entra
    .sort((a, b) => {
      const sa = a.distM - Math.min(900, a.heightM * 6) - Math.min(200, Math.sqrt(a.areaM2) * 2);
      const sb = b.distM - Math.min(900, b.heightM * 6) - Math.min(200, Math.sqrt(b.areaM2) * 2);
      return sa - sb || a.id - b.id;
    })
    .slice(0, Math.max(0, maxActive));
}

/** Histerese de altitude: mostra descendo, esconde subindo. */
export function lodVisibleByAltitude(wasVisible: boolean, aglM: number): boolean {
  return wasVisible ? aglM < OSM_HIDE_AGL_M : aglM < OSM_SHOW_AGL_M;
}

// ------------------------------------------------- geometria da pegada
export interface LocalPoint { x: number; z: number }

/** Simplifica o anel (remove vértices quase colineares e limita o
 *  total) — pegada de shopping com 200 pontos não pode virar 200
 *  paredes × centenas de prédios. */
export function simplifyRing(pts: LocalPoint[], maxVerts = OSM_MAX_VERTS): LocalPoint[] {
  let ring = pts.filter((p, i) => {
    const q = pts[(i + 1) % pts.length];
    return Math.hypot(p.x - q.x, p.z - q.z) > 0.8;
  });
  if (ring.length < 3) ring = pts.slice(0, Math.max(3, pts.length));
  // remove o vértice de menor "desvio" até caber no teto
  while (ring.length > maxVerts) {
    let worst = 0, worstDev = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[(i + ring.length - 1) % ring.length], b = ring[i], c = ring[(i + 1) % ring.length];
      const dev = Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x))
        / Math.max(1e-6, Math.hypot(c.x - a.x, c.z - a.z));
      if (dev < worstDev) { worstDev = dev; worst = i; }
    }
    ring.splice(worst, 1);
  }
  return ring;
}

/** Área e centróide de um anel já em metros locais (x leste, z sul). */
export function localRingMetrics(pts: LocalPoint[]) {
  let a2 = 0, cx = 0, cz = 0;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const cross = p.x * q.z - q.x * p.z;
    a2 += cross;
    cx += (p.x + q.x) * cross;
    cz += (p.z + q.z) * cross;
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  }
  const area = Math.abs(a2) / 2;
  const centroid = Math.abs(a2) > 1e-6
    ? { x: cx / (3 * a2), z: cz / (3 * a2) }
    : { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };
  return {
    areaM2: area, centroid,
    halfX: (maxX - minX) / 2, halfZ: (maxZ - minZ) / 2,
    bboxCx: (minX + maxX) / 2, bboxCz: (minZ + maxZ) / 2,
    radius: Math.hypot(maxX - minX, maxZ - minZ) / 2,
  };
}

/**
 * Cápsulas de colisão do prédio (etapa 5): colunas verticais sobre uma
 * grade dentro da pegada — o tiro/colisão acerta a seção real, passar
 * ao lado da quina não acerta a caixa envolvente inteira. Referencial
 * local do Damageable: origem no centróide da pegada, y=0 na base
 * (o centro do Damageable fica a meia altura; quem monta desloca).
 * Teto de cápsulas: prédio grande usa grade mais espaçada.
 */
export function buildingCapsules(
  ringLocal: LocalPoint[], centroid: LocalPoint, heightM: number,
): CapsuleVolume[] {
  const inside = (x: number, z: number) => {
    let c = false;
    for (let i = 0, j = ringLocal.length - 1; i < ringLocal.length; j = i++) {
      const a = ringLocal[i], b = ringLocal[j];
      if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) c = !c;
    }
    return c;
  };
  const m = localRingMetrics(ringLocal);
  const spanX = Math.max(4, m.halfX * 2), spanZ = Math.max(4, m.halfZ * 2);
  // passo da grade: ~9 m, mas no máximo ~5×5 colunas
  const step = Math.max(8, spanX / 5, spanZ / 5);
  const r = clamp(step * 0.62, 3.2, 11);
  const vols: CapsuleVolume[] = [];
  const y0 = -heightM / 2, y1 = heightM / 2;
  const offX = m.bboxCx - centroid.x, offZ = m.bboxCz - centroid.z;
  for (let gx = offX - m.halfX + step / 2; gx <= offX + m.halfX; gx += step) {
    for (let gz = offZ - m.halfZ + step / 2; gz <= offZ + m.halfZ; gz += step) {
      const wx = centroid.x + gx, wz = centroid.z + gz;
      if (!inside(wx, wz)) continue;
      vols.push({
        part: "building",
        a: { x: gx, y: y0, z: gz }, b: { x: gx, y: y1, z: gz }, radius: r,
      });
    }
  }
  if (!vols.length) {
    // pegada fina/irregular: uma coluna no centróide com raio da área
    vols.push({
      part: "building",
      a: { x: 0, y: y0, z: 0 }, b: { x: 0, y: y1, z: 0 },
      radius: clamp(Math.sqrt(m.areaM2 / Math.PI), 2.5, 14),
    });
  }
  return vols;
}

/** Cor de parede determinística (paleta urbana dessaturada) 0..1 RGB. */
export function wallColor(id: number, kind: string): [number, number, number] {
  // paleta urbana variada de verdade (Chris: "tudo azul e cinza, tudo
  // igual" — branco, creme, areia, terracota, tijolo, sálvia, amarelo
  // pálido, rosé, marrom, concreto; azul/cinza só um entre muitos)
  const palette: [number, number, number][] = [
    [0.82, 0.80, 0.76], [0.78, 0.72, 0.60], [0.72, 0.63, 0.50],
    [0.66, 0.42, 0.32], [0.58, 0.34, 0.28], [0.55, 0.62, 0.52],
    [0.80, 0.70, 0.48], [0.76, 0.60, 0.54], [0.62, 0.68, 0.70],
    [0.50, 0.42, 0.34], [0.70, 0.66, 0.60], [0.60, 0.55, 0.48],
    [0.84, 0.76, 0.64], [0.48, 0.55, 0.48], [0.72, 0.50, 0.38],
    [0.66, 0.60, 0.68],
  ];
  if (/transportation|terminal|airport|hangar/.test(kind.toLowerCase())) {
    const tp: [number, number, number][] = [
      [0.80, 0.78, 0.72], [0.76, 0.72, 0.64], [0.72, 0.70, 0.66], [0.78, 0.74, 0.68],
    ];
    return tp[Math.floor(hash01(id, 7) * tp.length) % tp.length]; // painéis claros variados
  }
  const glassy = /office|commercial|hotel/.test(kind.toLowerCase()) && hash01(id, 11) < 0.45;
  if (glassy) return [0.32, 0.42, 0.50]; // torre de vidro
  const c = palette[Math.floor(hash01(id, 3) * palette.length) % palette.length];
  const v = 0.82 + hash01(id, 5) * 0.36;
  return [clamp(c[0] * v, 0, 1), clamp(c[1] * v, 0, 1), clamp(c[2] * v, 0, 1)];
}

/** Cobertura do aeroporto detalhado (Santos Dumont): a reserva
 *  procedural (saguão/hangares do world.ts) só pode sumir quando o
 *  OSM realmente trouxe terminal + hangares — não bastam 2 prédios
 *  quaisquer da área (regressão 31/12: corredor operacional excluiu
 *  terminal/hangares reais do OSM e 2 prédios vizinhos esconderam a
 *  reserva; aeroporto ficou sem saguão e sem hangares). */
export interface AirportDetailBuilding {
  detail: boolean; alive: boolean; areaM2: number; kind: string; name: string;
}
export function airportDetailCoverage(buildings: AirportDetailBuilding[]): {
  terminal: number; hangars: number; large: number; areaM2: number; ready: boolean;
} {
  let terminal = 0, hangars = 0, large = 0, areaM2 = 0;
  for (const b of buildings) {
    if (!b.detail || !b.alive) continue;
    areaM2 += b.areaM2;
    if (b.areaM2 >= 1200) large++;
    const tag = `${b.kind} ${b.name}`.toLowerCase();
    if (/transportation|terminal|aeroporto|airport/.test(tag) && b.areaM2 >= 800) terminal++;
    if (/hangar/.test(tag) && b.areaM2 >= 500) hangars++;
  }
  const ready = (terminal >= 1 && hangars >= 2)
    || (large >= 4 && areaM2 >= 9000 && terminal + hangars >= 2);
  return { terminal, hangars, large, areaM2, ready };
}
