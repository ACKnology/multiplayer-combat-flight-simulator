// Radiofaróis / auxílios à navegação do mundo inteiro — OurAirports
// (domínio público, Unlicense; https://ourairports.com/data/), arquivo
// navaids.csv dos CSVs noturnos: ~11 mil auxílios em ~231 países.
// Tipos da fonte: VOR, VOR-DME, VORTAC, TACAN, DME, NDB e NDB-DME.
// A fonte NÃO tem ILS, waypoints/fixes nem aerovias — a camada do mapa
// mostra só o que existe aqui, sem inventar o resto. (OpenAIP teria
// mais, mas é CC BY-NC — uso não comercial, incompatível com um futuro
// paywall — e a API exige conta/chave; por isso ficou de fora.)
//
// O cliente NUNCA baixa o mundo inteiro: o servidor mantém o índice em
// cache e responde só os auxílios próximos (mesmo padrão de
// /api/airports). Puro (sem three/next): parse + índice + busca por
// raio + densidade por zoom, testável.

import { haversineKm, parseCsv } from "./airportData";

export type NavaidType =
  | "VOR" | "VOR-DME" | "VORTAC" | "TACAN" | "DME" | "NDB" | "NDB-DME";

export interface Navaid {
  /** id interno estável da fonte */
  id: string;
  /** identificador transmitido (1–3 letras, ex.: "CH") */
  ident: string;
  name: string;
  type: NavaidType;
  /** frequência crua da fonte, em kHz */
  frequencyKhz: number;
  lat: number;
  lon: number;
  elevFt: number;
  country: string;
  /** aeroporto associado (ident OurAirports/ICAO), "" se nenhum */
  associatedAirport: string;
  /** uso publicado (HI/LO/BOTH/TERM/RNAV), "" se a fonte não diz */
  usage: string;
  /** potência publicada (HIGH/MEDIUM/LOW), "" se a fonte não diz */
  power: string;
  /** canal DME/TACAN quando a fonte publica (ex.: "102X") */
  dmeChannel: string;
}

export interface NavaidIndex {
  navaids: Navaid[];
  /** total de linhas da fonte (antes dos filtros) p/ cobertura real */
  sourceNavaids: number;
  /** quantos entraram no índice (tipo conhecido + coordenadas válidas) */
  indexedNavaids: number;
  /** contagem indexada por tipo, p/ reportar cobertura real */
  byType: Record<string, number>;
}

const KEEP_TYPES = new Set<string>([
  "VOR", "VOR-DME", "VORTAC", "TACAN", "DME", "NDB", "NDB-DME",
]);

const num = (v: string | undefined): number => {
  if (v === undefined || v.trim() === "") return NaN; // Number("")===0!
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/** Índice utilizável: tipo conhecido e coordenadas válidas. */
export function buildNavaidIndex(navaidsCsv: string): NavaidIndex {
  const rows = parseCsv(navaidsCsv);
  const navaids: Navaid[] = [];
  const byType: Record<string, number> = {};
  for (const r of rows) {
    if (!KEEP_TYPES.has(r.type)) continue;
    const lat = num(r.latitude_deg), lon = num(r.longitude_deg);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const type = r.type as NavaidType;
    navaids.push({
      id: r.id || `${r.ident}-${lat}-${lon}`,
      ident: r.ident || "",
      name: r.name || r.ident || "",
      type,
      frequencyKhz: Number.isFinite(num(r.frequency_khz)) ? num(r.frequency_khz) : 0,
      lat, lon,
      elevFt: Number.isFinite(num(r.elevation_ft)) ? num(r.elevation_ft) : 0,
      country: r.iso_country || "",
      associatedAirport: r.associated_airport || "",
      usage: r.usage_type || "",
      power: r.power || "",
      dmeChannel: r.dme_channel || "",
    });
    byType[type] = (byType[type] ?? 0) + 1;
  }
  return {
    navaids,
    sourceNavaids: rows.length,
    indexedNavaids: navaids.length,
    byType,
  };
}

/** auxílios dentro do raio, mais próximos primeiro, com teto */
export function nearbyNavaids(
  index: NavaidIndex, lat: number, lon: number, distKm: number, cap: number,
): (Navaid & { distKm: number })[] {
  const out: (Navaid & { distKm: number })[] = [];
  // pré-filtro por caixa (graus) p/ não calcular haversine no mundo todo
  const dLat = distKm / 111.32;
  const dLon = distKm / (111.32 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  for (const n of index.navaids) {
    if (Math.abs(n.lat - lat) > dLat) continue;
    const dl = Math.abs(((n.lon - lon + 540) % 360) - 180);
    if (dl > dLon) continue;
    const d = haversineKm(lat, lon, n.lat, n.lon);
    if (d <= distKm) out.push({ ...n, distKm: Math.round(d * 10) / 10 });
  }
  out.sort((a, b) => a.distKm - b.distKm);
  return out.slice(0, Math.max(1, cap));
}

/**
 * Frequência legível: VHF/UHF pareado (VOR/DME/TACAN) vem em kHz na
 * fonte e se lê em MHz (115300 → "115.30 MHz"); NDB se lê direto em
 * kHz (373 → "373 kHz"). Sem frequência publicada: "—".
 */
export function formatNavaidFreq(n: Pick<Navaid, "type" | "frequencyKhz">): string {
  if (!Number.isFinite(n.frequencyKhz) || n.frequencyKhz <= 0) return "—";
  if (n.type === "NDB" || n.type === "NDB-DME") {
    return `${Math.round(n.frequencyKhz)} kHz`;
  }
  return `${(n.frequencyKhz / 1000).toFixed(2)} MHz`;
}

/**
 * Densidade por zoom do mapa (não poluir): longe só os VOR de rota;
 * aproximando entram NDB/DME/TACAN. A lista já vem ordenada por
 * distância do centro, então o teto corta os mais longe da vista.
 */
export function navaidsForZoom<T extends Pick<Navaid, "type" | "power">>(
  list: T[], zoom: number, cap = 220,
): T[] {
  const keep = (n: T): boolean => {
    if (zoom >= 11) return true;
    if (zoom >= 10) return n.type !== "DME" && n.type !== "TACAN";
    if (zoom >= 9) {
      return n.type === "VOR" || n.type === "VOR-DME" || n.type === "VORTAC" ||
        ((n.type === "NDB" || n.type === "NDB-DME") && n.power === "HIGH");
    }
    return n.type === "VOR" || n.type === "VOR-DME" || n.type === "VORTAC";
  };
  return list.filter(keep).slice(0, Math.max(1, cap));
}
