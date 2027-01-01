// Base mundial de aeroportos/pistas — OurAirports (domínio público,
// https://ourairports.com/data/): ~86,5 mil aeroportos e ~50 mil pistas
// nos CSVs noturnos. O cliente NUNCA baixa o mundo inteiro: o servidor
// mantém o índice em cache e responde só os aeroportos próximos
// (streaming por proximidade), com cabeceiras/orientação/comprimento/
// largura/superfície de cada pista.
//
// Puro (sem three/next): parse + índice + busca por raio, testável.

export interface StreamedRunway {
  le: string;
  he: string;
  lengthM: number;
  widthM: number;
  surface: string;
  lighted: boolean;
  leLat: number;
  leLon: number;
  heLat: number;
  heLon: number;
}

export interface StreamedAirport {
  ident: string;
  icao: string;
  iata: string;
  name: string;
  city: string;
  country: string;
  type: string; // small_airport | medium_airport | large_airport
  lat: number;
  lon: number;
  elevFt: number;
  runways: StreamedRunway[];
}

export interface AirportIndex {
  airports: StreamedAirport[];
  /** totais da fonte (antes dos filtros) p/ reportar cobertura real */
  sourceAirports: number;
  sourceRunways: number;
  /** quantos entraram no índice (com pelo menos uma pista utilizável) */
  indexedAirports: number;
  indexedRunways: number;
}

const FT = 0.3048;

/** CSV com aspas (campos podem conter vírgula/aspas escapadas). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); field = ""; rows.push(row); row = []; }
    else if (c !== "\r") field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0];
  const out: Record<string, string>[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.length < 2) continue;
    const o: Record<string, string> = {};
    for (let j = 0; j < head.length; j++) o[head[j]] = r[j] ?? "";
    out.push(o);
  }
  return out;
}

const num = (v: string | undefined): number => {
  if (v === undefined || v.trim() === "") return NaN; // Number("")===0!
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/** desloca lat/lon por metros na direção (graus verdadeiros) */
function offsetLatLon(lat: number, lon: number, distM: number, headingDeg: number): [number, number] {
  const h = (headingDeg * Math.PI) / 180;
  const dLat = (Math.cos(h) * distM) / 111320;
  const dLon = (Math.sin(h) * distM) /
    (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  return [lat + dLat, ((lon + dLon + 540) % 360) - 180];
}

const KEEP_TYPES = new Set(["small_airport", "medium_airport", "large_airport"]);

/**
 * Índice utilizável: aeroportos (pequeno/médio/grande — fora fechados,
 * heliportos, hidroportos e balões, que não têm pista de pouso) com
 * pelo menos uma pista aberta. Cabeceiras sem coordenadas na fonte são
 * sintetizadas do centro + rumo (heading publicado ou número da
 * cabeceira × 10) + comprimento — pista pousável mesmo assim.
 */
export function buildAirportIndex(airportsCsv: string, runwaysCsv: string): AirportIndex {
  const apRows = parseCsv(airportsCsv);
  const rwRows = parseCsv(runwaysCsv);
  const byRef = new Map<string, StreamedAirport>();
  for (const r of apRows) {
    if (!KEEP_TYPES.has(r.type)) continue;
    const lat = num(r.latitude_deg), lon = num(r.longitude_deg);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    byRef.set(r.id, {
      ident: r.ident || r.gps_code || r.local_code || r.id,
      icao: r.gps_code || (r.ident?.length === 4 ? r.ident : ""),
      iata: r.iata_code || "",
      name: r.name || r.ident || "",
      city: r.municipality || "",
      country: r.iso_country || "",
      type: r.type,
      lat, lon,
      elevFt: Number.isFinite(num(r.elevation_ft)) ? num(r.elevation_ft) : 0,
      runways: [],
    });
  }
  let indexedRunways = 0;
  for (const r of rwRows) {
    if (r.closed === "1") continue;
    const ap = byRef.get(r.airport_ref);
    if (!ap) continue;
    const lengthFt = num(r.length_ft);
    if (!Number.isFinite(lengthFt) || lengthFt < 300) continue; // <~90 m não é pista utilizável
    const lengthM = lengthFt * FT;
    const widthM = (Number.isFinite(num(r.width_ft)) && num(r.width_ft) > 0 ? num(r.width_ft) : 75) * FT;
    let leLat = num(r.le_latitude_deg), leLon = num(r.le_longitude_deg);
    let heLat = num(r.he_latitude_deg), heLon = num(r.he_longitude_deg);
    if (![leLat, leLon, heLat, heLon].every(Number.isFinite)) {
      // sem cabeceiras na fonte: sintetiza do centro + rumo + comprimento
      let heading = num(r.le_heading_degT);
      if (!Number.isFinite(heading)) {
        const n = parseInt(r.le_ident, 10);
        heading = Number.isFinite(n) ? n * 10 : NaN;
      }
      if (!Number.isFinite(heading)) continue;
      [leLat, leLon] = offsetLatLon(ap.lat, ap.lon, -lengthM / 2, heading);
      [heLat, heLon] = offsetLatLon(ap.lat, ap.lon, lengthM / 2, heading);
    }
    ap.runways.push({
      le: r.le_ident || "", he: r.he_ident || "",
      lengthM: Math.round(lengthM), widthM: Math.round(widthM * 10) / 10,
      surface: r.surface || "", lighted: r.lighted === "1",
      leLat, leLon, heLat, heLon,
    });
    indexedRunways++;
  }
  const airports = [...byRef.values()].filter((a) => a.runways.length > 0);
  return {
    airports,
    sourceAirports: apRows.length,
    sourceRunways: rwRows.length,
    indexedAirports: airports.length,
    indexedRunways,
  };
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = (((lon2 - lon1 + 540) % 360) - 180) * (Math.PI / 180);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** aeroportos dentro do raio, mais próximos primeiro, com teto */
export function nearbyAirports(
  index: AirportIndex, lat: number, lon: number, distKm: number, cap: number,
): (StreamedAirport & { distKm: number })[] {
  const out: (StreamedAirport & { distKm: number })[] = [];
  // pré-filtro por caixa (graus) p/ não calcular haversine no mundo todo
  const dLat = distKm / 111.32;
  const dLon = distKm / (111.32 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  for (const a of index.airports) {
    if (Math.abs(a.lat - lat) > dLat) continue;
    const dl = Math.abs(((a.lon - lon + 540) % 360) - 180);
    if (dl > dLon) continue;
    const d = haversineKm(lat, lon, a.lat, a.lon);
    if (d <= distKm) out.push({ ...a, distKm: Math.round(d * 10) / 10 });
  }
  out.sort((a, b) => a.distKm - b.distKm);
  return out.slice(0, Math.max(1, cap));
}
