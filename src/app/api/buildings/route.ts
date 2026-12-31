import { NextRequest, NextResponse } from "next/server";
import { cellBbox, overpassQuery, parseOverpassBuildings } from "@/sim/osmBuildings";

export const dynamic = "force-dynamic";

/**
 * Pegadas de prédios do OpenStreetMap (etapa 6) via Overpass API —
 * gratuita, sem chave. Rota própria no padrão de /api/weather:
 * proxy + cache no servidor por célula geográfica (~1,2 km), p/
 * proteger o cliente de CORS/rate-limit do Overpass e reutilizar a
 * mesma célula entre jogadores e visitas. O cliente pede a célula do
 * ponto (lat/lon); a resposta já vem parseada e enxuta (id, anel,
 * altura, tipo, nome) — o JSON cru do Overpass é bem maior.
 *
 * Fallback gracioso: Overpass fora do ar/lento ⇒ célula vazia com
 * `stale` quando houver cache velho; o simulador continua igual
 * (satélite/OSM do solo), sem prédio 3D naquela célula.
 */
const TTL_MS = 6 * 60 * 60 * 1000; // prédio não muda de hora em hora
const MAX_CELLS = 240; // teto de memória do cache (células ~1,2 km)
const cache = new Map<string, { t: number; body: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

async function fetchCell(lat: number, lon: number): Promise<unknown> {
  const bb = cellBbox(lat, lon);
  const hit = cache.get(bb.key);
  if (hit && Date.now() - hit.t < TTL_MS) return hit.body;
  const pending = inflight.get(bb.key);
  if (pending) return pending;
  const p = (async () => {
    try {
      const r = await fetch("https://overpass-api.de/api/interpreter", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          // política de uso do Overpass: identificar a aplicação
          "User-Agent": "sbvs-flight-sim/2.10 (simulador de voo; contato via github ACKnology)",
        },
        body: new URLSearchParams({
          data: overpassQuery(bb.south, bb.west, bb.north, bb.east),
        }),
        signal: AbortSignal.timeout(30000),
        cache: "no-store",
      });
      if (!r.ok) throw new Error(`overpass ${r.status}`);
      const json = await r.json();
      const buildings = parseOverpassBuildings(json);
      const body = { cell: bb.key, buildings, source: "osm" };
      if (cache.size >= MAX_CELLS) {
        // despeja a célula mais antiga (Map preserva ordem de inserção)
        const oldest = cache.keys().next().value;
        if (oldest) cache.delete(oldest);
      }
      cache.set(bb.key, { t: Date.now(), body });
      return body;
    } catch {
      const stale = cache.get(bb.key);
      if (stale) return stale.body;
      // sem rede/sem dados: célula vazia, sim continua igual; não
      // cacheia a falha (próxima visita tenta de novo)
      return { cell: bb.key, buildings: [], source: "unavailable" };
    } finally {
      inflight.delete(bb.key);
    }
  })();
  inflight.set(bb.key, p);
  return p;
}

export async function GET(req: NextRequest) {
  const lat = Number(req.nextUrl.searchParams.get("lat"));
  const lon = Number(req.nextUrl.searchParams.get("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) {
    return NextResponse.json({ error: "coords" }, { status: 400 });
  }
  const body = await fetchCell(lat, lon);
  return NextResponse.json(body);
}
