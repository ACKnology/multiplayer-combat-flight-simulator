// Navios: AIS real (Open Waters AIS, uso pessoal gratuito, leitura
// anônima) + tráfego sintético de porto como fallback onde não há
// receptor AIS. Módulo PURO (sem THREE/rede): parse, classificação,
// extrapolação, seleção real×sintético e geração sintética
// determinística — testável isolado e compartilhado servidor/cliente.
//
// Regra do Chris (02/01/2027): onde houver navio real AIS, ele aparece
// identificado como REAL (nome/MMSI/tipo); onde não houver cobertura,
// entram navios sintéticos nos portos, identificados como SIMULAÇÃO
// p/ nunca confundir com o real.

export type ShipKind =
  | "cargo" | "tanker" | "passenger" | "fishing" | "tug"
  | "sailing" | "pleasure" | "other";

export interface ShipContact {
  /** "ais-<mmsi>" (real) ou "syn-<porto>-<n>" (sintético) */
  id: string;
  mmsi: number | null;
  name: string;
  /** código ITU de tipo AIS (70-79 carga, 80-89 tanque…); 0 = desconhecido */
  typeCode: number;
  kind: ShipKind;
  lat: number;
  lon: number;
  /** proa (heading AIS); sem heading válido, cai p/ o rumo (COG) */
  headingDeg: number;
  cogDeg: number;
  sogKt: number;
  /** status de navegação AIS: 0 navegando, 1 ancorado, 5 atracado, 6 encalhado */
  navStatus: number;
  lengthM: number;
  beamM: number;
  real: boolean;
  /** epoch ms da posição reportada (real) / da geração (sintético) */
  positionAtMs: number;
}

export const SHIP_KIND_LABEL: Record<ShipKind, string> = {
  cargo: "carga",
  tanker: "tanque",
  passenger: "passageiros",
  fishing: "pesca",
  tug: "rebocador",
  sailing: "veleiro",
  pleasure: "lazer",
  other: "navio",
};

/** dimensões típicas por tipo quando o AIS não manda length/beam */
export const SHIP_KIND_SIZE: Record<ShipKind, { lengthM: number; beamM: number }> = {
  cargo: { lengthM: 180, beamM: 28 },
  tanker: { lengthM: 200, beamM: 32 },
  passenger: { lengthM: 220, beamM: 32 },
  fishing: { lengthM: 28, beamM: 8 },
  tug: { lengthM: 32, beamM: 11 },
  sailing: { lengthM: 16, beamM: 5 },
  pleasure: { lengthM: 24, beamM: 7 },
  other: { lengthM: 90, beamM: 16 },
};

/** código ITU AIS → família visual (modelo procedural por tipo) */
export function classifyShipType(typeCode: number): ShipKind {
  if (typeCode >= 70 && typeCode <= 79) return "cargo";
  if (typeCode >= 80 && typeCode <= 89) return "tanker";
  if (typeCode >= 60 && typeCode <= 69) return "passenger";
  if (typeCode === 30) return "fishing";
  if (typeCode === 31 || typeCode === 32 || typeCode === 52 || typeCode === 53) return "tug";
  if (typeCode === 36) return "sailing";
  if (typeCode === 37) return "pleasure";
  return "other";
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/**
 * Parse do GeoJSON de GET https://ais.openwaters.io/v1/vessels?bbox=…
 * (anônimo, sem token). Só `kind=vessel`, coordenadas válidas, uma
 * entrada por MMSI (a posição mais nova vence — sem duplicar navio).
 */
export function parseOpenWatersShips(payload: unknown): ShipContact[] {
  const features = (payload as { features?: unknown })?.features;
  if (!Array.isArray(features)) return [];
  const byMmsi = new Map<number, ShipContact>();
  for (const f of features as Record<string, unknown>[]) {
    const p = (f?.properties ?? {}) as Record<string, unknown>;
    if (p.kind !== undefined && p.kind !== "vessel") continue;
    const coords = (f?.geometry as { coordinates?: unknown })?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lon = num(coords[0]), lat = num(coords[1]);
    const mmsi = num(p.mmsi);
    if (lat === null || lon === null || mmsi === null) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const typeCode = num(p.type) ?? 0;
    const kind = classifyShipType(typeCode);
    const size = SHIP_KIND_SIZE[kind];
    const cog = num(p.cog);
    const heading = num(p.heading);
    const sog = num(p.sog) ?? 0;
    const posAt = Date.parse(str(p.position_at));
    const ship: ShipContact = {
      id: `ais-${mmsi}`,
      mmsi,
      name: str(p.name) || `MMSI ${mmsi}`,
      typeCode,
      kind,
      lat, lon,
      headingDeg: heading !== null && heading < 360 ? heading : (cog ?? 0),
      cogDeg: cog ?? heading ?? 0,
      // SOG AIS absurdo (erro de transponder) não vira navio supersônico
      sogKt: Math.max(0, Math.min(45, sog)),
      navStatus: num(p.nav_status) ?? 0,
      lengthM: Math.max(6, Math.min(450, num(p.length) ?? size.lengthM)),
      beamM: Math.max(3, Math.min(70, num(p.beam) ?? size.beamM)),
      real: true,
      positionAtMs: Number.isFinite(posAt) ? posAt : 0,
    };
    const prev = byMmsi.get(mmsi);
    if (!prev || ship.positionAtMs >= prev.positionAtMs) byMmsi.set(mmsi, ship);
  }
  return [...byMmsi.values()];
}

export function distKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLa = (lat2 - lat1) * 111.32;
  let dLoDeg = lon2 - lon1;
  dLoDeg = ((dLoDeg + 540) % 360) - 180;
  const dLo = dLoDeg * 111.32 * Math.cos((lat1 * Math.PI) / 180);
  return Math.hypot(dLa, dLo);
}

/** caixas [minLat,minLon,maxLat,maxLon] p/ a consulta AIS ao redor do
 *  ponto; cruzar o antimeridiano vira duas caixas (a fonte aceita
 *  bbox repetido com OR). Raio limitado p/ caber no teto anônimo de
 *  100 graus² por consulta. */
export function bboxAround(lat: number, lon: number, radiusKm: number): [number, number, number, number][] {
  const dLat = radiusKm / 111.32;
  const dLon = radiusKm / (111.32 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const minLat = Math.max(-89, lat - dLat), maxLat = Math.min(89, lat + dLat);
  const cLon = ((lon + 540) % 360) - 180;
  const minLon = cLon - dLon, maxLon = cLon + dLon;
  if (minLon >= -180 && maxLon <= 180) return [[minLat, minLon, maxLat, maxLon]];
  if (maxLon > 180) return [[minLat, minLon, maxLat, 180], [minLat, -180, maxLat, maxLon - 360]];
  return [[minLat, minLon + 360, maxLat, 180], [minLat, -180, maxLat, maxLon]];
}

const KT_TO_MS = 0.514444;
/** teto da extrapolação: posição velha demais não anda p/ sempre */
export const SHIP_EXTRAPOLATE_MAX_MS = 30 * 60 * 1000;

/**
 * Posição estimada agora: navio andando segue o COG na velocidade SOG
 * desde o reporte (AIS andando reporta a cada 2–10 s, ancorado a cada
 * ~3 min — extrapolar deixa o movimento liso entre snapshots).
 * Ancorado/atracado/encalhado ou quase parado: fica onde está.
 */
export function extrapolateShip(ship: ShipContact, nowMs: number): { lat: number; lon: number } {
  const anchored = ship.navStatus === 1 || ship.navStatus === 5 || ship.navStatus === 6;
  if (anchored || ship.sogKt < 0.5 || ship.positionAtMs <= 0) return { lat: ship.lat, lon: ship.lon };
  const ageMs = Math.max(0, Math.min(SHIP_EXTRAPOLATE_MAX_MS, nowMs - ship.positionAtMs));
  const distM = ship.sogKt * KT_TO_MS * (ageMs / 1000);
  const rad = (ship.cogDeg * Math.PI) / 180;
  const dLat = (Math.cos(rad) * distM) / 111320;
  const dLon = (Math.sin(rad) * distM) /
    (111320 * Math.max(0.2, Math.cos((ship.lat * Math.PI) / 180)));
  return { lat: ship.lat + dLat, lon: ((ship.lon + dLon + 540) % 360) - 180 };
}

/** mais próximos primeiro, com teto — LOD começa na seleção */
export function nearestShips(
  ships: ShipContact[], lat: number, lon: number, radiusKm: number, cap: number,
): (ShipContact & { distKm: number })[] {
  return ships
    .map((s) => ({ ...s, distKm: distKm(lat, lon, s.lat, s.lon) }))
    .filter((s) => s.distKm <= radiusKm)
    .sort((a, b) => a.distKm - b.distKm)
    .slice(0, cap);
}

// ------------------------------------------------------------- sintéticos

export interface PortDef {
  name: string;
  lat: number;
  lon: number;
  /** rumo do porto p/ o mar aberto (canal de acesso), graus */
  seaBearingDeg: number;
  /** intensidade do tráfego sintético (navios gerados) */
  traffic: number;
}

/** Portos p/ o fallback sintético (Rio/portos primeiro, depois os
 *  grandes do mundo). Coordenada aproximada da área portuária. */
export const PORTS: PortDef[] = [
  { name: "Rio de Janeiro", lat: -22.88, lon: -43.17, seaBearingDeg: 175, traffic: 14 },
  { name: "Sepetiba", lat: -23.02, lon: -44.02, seaBearingDeg: 200, traffic: 8 },
  { name: "Santos", lat: -23.98, lon: -46.31, seaBearingDeg: 185, traffic: 12 },
  { name: "Vitória", lat: -20.32, lon: -40.28, seaBearingDeg: 95, traffic: 7 },
  { name: "Salvador", lat: -12.96, lon: -38.52, seaBearingDeg: 250, traffic: 7 },
  { name: "Recife", lat: -8.05, lon: -34.86, seaBearingDeg: 95, traffic: 6 },
  { name: "Fortaleza", lat: -3.72, lon: -38.48, seaBearingDeg: 20, traffic: 6 },
  { name: "Belém", lat: -1.42, lon: -48.48, seaBearingDeg: 340, traffic: 6 },
  { name: "Manaus", lat: -3.14, lon: -60.0, seaBearingDeg: 100, traffic: 5 },
  { name: "Paranaguá", lat: -25.5, lon: -48.5, seaBearingDeg: 95, traffic: 7 },
  { name: "Itajaí", lat: -26.9, lon: -48.65, seaBearingDeg: 95, traffic: 6 },
  { name: "Rio Grande", lat: -32.05, lon: -52.1, seaBearingDeg: 110, traffic: 6 },
  { name: "São Luís", lat: -2.55, lon: -44.38, seaBearingDeg: 350, traffic: 7 },
  { name: "Montevidéu", lat: -34.9, lon: -56.21, seaBearingDeg: 190, traffic: 7 },
  { name: "Buenos Aires", lat: -34.6, lon: -58.36, seaBearingDeg: 120, traffic: 8 },
  { name: "Valparaíso", lat: -33.03, lon: -71.63, seaBearingDeg: 270, traffic: 6 },
  { name: "Callao", lat: -12.05, lon: -77.15, seaBearingDeg: 265, traffic: 6 },
  { name: "Colón (Panamá)", lat: 9.36, lon: -79.88, seaBearingDeg: 350, traffic: 9 },
  { name: "Balboa (Panamá)", lat: 8.95, lon: -79.56, seaBearingDeg: 190, traffic: 9 },
  { name: "Nova York", lat: 40.66, lon: -74.02, seaBearingDeg: 160, traffic: 10 },
  { name: "Houston", lat: 29.72, lon: -95.1, seaBearingDeg: 140, traffic: 9 },
  { name: "Nova Orleans", lat: 29.95, lon: -90.06, seaBearingDeg: 170, traffic: 8 },
  { name: "Miami", lat: 25.77, lon: -80.16, seaBearingDeg: 110, traffic: 7 },
  { name: "Los Angeles", lat: 33.73, lon: -118.26, seaBearingDeg: 210, traffic: 10 },
  { name: "São Francisco", lat: 37.8, lon: -122.45, seaBearingDeg: 260, traffic: 7 },
  { name: "Seattle", lat: 47.6, lon: -122.36, seaBearingDeg: 300, traffic: 7 },
  { name: "Vancouver", lat: 49.29, lon: -123.12, seaBearingDeg: 270, traffic: 7 },
  { name: "Roterdã", lat: 51.95, lon: 4.05, seaBearingDeg: 270, traffic: 12 },
  { name: "Hamburgo", lat: 53.54, lon: 9.98, seaBearingDeg: 300, traffic: 9 },
  { name: "Antuérpia", lat: 51.27, lon: 4.4, seaBearingDeg: 300, traffic: 9 },
  { name: "Londres", lat: 51.5, lon: 0.05, seaBearingDeg: 90, traffic: 8 },
  { name: "Lisboa", lat: 38.7, lon: -9.16, seaBearingDeg: 240, traffic: 7 },
  { name: "Barcelona", lat: 41.35, lon: 2.16, seaBearingDeg: 150, traffic: 7 },
  { name: "Marselha", lat: 43.3, lon: 5.36, seaBearingDeg: 220, traffic: 7 },
  { name: "Gênova", lat: 44.4, lon: 8.92, seaBearingDeg: 190, traffic: 7 },
  { name: "Pireu (Atenas)", lat: 37.94, lon: 23.63, seaBearingDeg: 220, traffic: 8 },
  { name: "Istambul", lat: 41.02, lon: 28.98, seaBearingDeg: 200, traffic: 9 },
  { name: "Gibraltar", lat: 36.14, lon: -5.36, seaBearingDeg: 250, traffic: 8 },
  { name: "Oslo", lat: 59.9, lon: 10.72, seaBearingDeg: 190, traffic: 6 },
  { name: "Copenhague", lat: 55.7, lon: 12.6, seaBearingDeg: 60, traffic: 7 },
  { name: "Helsinque", lat: 60.16, lon: 24.96, seaBearingDeg: 190, traffic: 6 },
  { name: "Cidade do Cabo", lat: -33.91, lon: 18.43, seaBearingDeg: 290, traffic: 7 },
  { name: "Durban", lat: -29.87, lon: 31.05, seaBearingDeg: 110, traffic: 7 },
  { name: "Lagos", lat: 6.43, lon: 3.4, seaBearingDeg: 210, traffic: 7 },
  { name: "Mombasa", lat: -4.06, lon: 39.67, seaBearingDeg: 110, traffic: 6 },
  { name: "Jebel Ali (Dubai)", lat: 25.01, lon: 55.06, seaBearingDeg: 320, traffic: 10 },
  { name: "Jeddah", lat: 21.48, lon: 39.17, seaBearingDeg: 270, traffic: 7 },
  { name: "Port Said (Suez)", lat: 31.26, lon: 32.3, seaBearingDeg: 350, traffic: 9 },
  { name: "Mumbai", lat: 18.94, lon: 72.94, seaBearingDeg: 250, traffic: 8 },
  { name: "Chennai", lat: 13.1, lon: 80.3, seaBearingDeg: 100, traffic: 7 },
  { name: "Colombo", lat: 6.95, lon: 79.83, seaBearingDeg: 260, traffic: 8 },
  { name: "Singapura", lat: 1.26, lon: 103.82, seaBearingDeg: 200, traffic: 14 },
  { name: "Hong Kong", lat: 22.3, lon: 114.16, seaBearingDeg: 190, traffic: 10 },
  { name: "Xangai", lat: 31.23, lon: 121.5, seaBearingDeg: 110, traffic: 12 },
  { name: "Busan", lat: 35.1, lon: 129.04, seaBearingDeg: 170, traffic: 9 },
  { name: "Yokohama/Tóquio", lat: 35.45, lon: 139.66, seaBearingDeg: 190, traffic: 10 },
  { name: "Osaka", lat: 34.65, lon: 135.42, seaBearingDeg: 230, traffic: 8 },
  { name: "Sydney", lat: -33.86, lon: 151.22, seaBearingDeg: 80, traffic: 7 },
  { name: "Melbourne", lat: -37.84, lon: 144.92, seaBearingDeg: 240, traffic: 7 },
  { name: "Auckland", lat: -36.84, lon: 174.78, seaBearingDeg: 30, traffic: 6 },
];

/** hash determinístico 0..1 (mesmo navio p/ todo cliente, sem rede) */
function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

const SYN_KINDS: ShipKind[] = ["cargo", "tanker", "cargo", "passenger", "tug", "fishing", "cargo", "tanker"];
const SYN_TYPE: Record<ShipKind, number> = {
  cargo: 70, tanker: 80, passenger: 60, fishing: 30, tug: 52, sailing: 36, pleasure: 37, other: 90,
};

function offsetLatLon(lat: number, lon: number, bearingDeg: number, distM: number): { lat: number; lon: number } {
  const rad = (bearingDeg * Math.PI) / 180;
  return {
    lat: lat + (Math.cos(rad) * distM) / 111320,
    lon: ((lon + (Math.sin(rad) * distM) /
      (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180))) + 540) % 360) - 180,
  };
}

/**
 * Tráfego sintético de um porto no instante dado: parte ancorada na
 * área de fundeio, parte entrando/saindo pelo canal de acesso em
 * vaivém lento. Determinístico por (porto, índice, tempo) — todos os
 * clientes veem o mesmo navio no mesmo lugar sem trocar dados.
 */
export function syntheticPortShips(port: PortDef, nowMs: number): ShipContact[] {
  const ships: ShipContact[] = [];
  for (let i = 0; i < port.traffic; i++) {
    const seed = `${port.name}#${i}`;
    const r1 = hash01(seed), r2 = hash01(seed + "b"), r3 = hash01(seed + "c");
    const kind = SYN_KINDS[Math.floor(r3 * SYN_KINDS.length)];
    const size = SHIP_KIND_SIZE[kind];
    const lengthM = Math.round(size.lengthM * (0.7 + r2 * 0.7));
    const beamM = Math.round(size.beamM * (0.8 + r1 * 0.4));
    let lat: number, lon: number, headingDeg: number, sogKt: number, navStatus: number;
    if (i % 5 < 2) {
      // ancorado no fundeio: arco a 4–11 km do porto, rumo ao vento (fixo por navio)
      const bearing = port.seaBearingDeg + (r1 - 0.5) * 70;
      const pos = offsetLatLon(port.lat, port.lon, bearing, 4000 + r2 * 7000);
      lat = pos.lat; lon = pos.lon;
      headingDeg = Math.floor(r3 * 360);
      sogKt = 0; navStatus = 1;
    } else {
      // canal de acesso: vaivém entre 3 km e 38 km do porto. Período
      // longo (horas) p/ velocidade de navio de verdade (~8–12 kt).
      const periodMs = (2.5 + r2 * 2) * 3600 * 1000;
      const phase = ((nowMs / periodMs) + r1) % 1;
      const tri = phase < 0.5 ? phase * 2 : 2 - phase * 2; // 0..1..0
      const distM = 3000 + tri * 35000;
      const laneOffsetDeg = (i % 2 === 0 ? 1 : -1) * (1.5 + r3 * 2); // faixas de entrada/saída
      const pos = offsetLatLon(port.lat, port.lon, port.seaBearingDeg + laneOffsetDeg, distM);
      lat = pos.lat; lon = pos.lon;
      const outbound = phase < 0.5;
      headingDeg = (port.seaBearingDeg + (outbound ? 0 : 180) + 360) % 360;
      sogKt = 8 + r3 * 4;
      navStatus = 0;
    }
    ships.push({
      id: `syn-${port.name}-${i}`,
      mmsi: null,
      name: `SIM ${SHIP_KIND_LABEL[kind].toUpperCase()} ${port.name} ${i + 1}`,
      typeCode: SYN_TYPE[kind],
      kind, lat, lon, headingDeg,
      cogDeg: headingDeg, sogKt, navStatus,
      lengthM, beamM,
      real: false,
      positionAtMs: nowMs,
    });
  }
  return ships;
}

/** portos dentro do raio (p/ decidir/gerar o fallback) */
export function portsNear(lat: number, lon: number, radiusKm: number): PortDef[] {
  return PORTS.filter((p) => distKm(lat, lon, p.lat, p.lon) <= radiusKm);
}

/** abaixo disto de navios reais na área, o sintético complementa */
export const SYNTHETIC_REAL_THRESHOLD = 3;

/**
 * Seleção final real×sintético: cobertura real decente (>= limiar) =
 * só real (nada de navio inventado misturado onde o AIS enxerga);
 * sem cobertura e com porto perto = real que houver + sintético do(s)
 * porto(s). Sem porto e sem AIS (oceano aberto) = vazio, honesto.
 */
export function mergeRealSynthetic(
  real: ShipContact[], lat: number, lon: number, radiusKm: number, cap: number, nowMs: number,
): (ShipContact & { distKm: number })[] {
  const realNear = nearestShips(real, lat, lon, radiusKm, cap);
  if (realNear.length >= SYNTHETIC_REAL_THRESHOLD) return realNear;
  const syn: ShipContact[] = [];
  for (const port of portsNear(lat, lon, radiusKm)) syn.push(...syntheticPortShips(port, nowMs));
  const seen = new Set<string>();
  const merged = [...realNear, ...nearestShips(syn, lat, lon, radiusKm, cap)]
    .filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)))
    .sort((a, b) => a.distKm - b.distKm)
    .slice(0, cap);
  return merged;
}
