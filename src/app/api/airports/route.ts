import { NextRequest, NextResponse } from "next/server";
import {
  buildAirportIndex, nearbyAirports, type AirportIndex,
} from "@/lib/airportData";

export const dynamic = "force-dynamic";

// Aeroportos/pistas do mundo inteiro (OurAirports, domínio público —
// https://ourairports.com/data/): o servidor baixa os CSVs noturnos
// (airports.csv ~12,8 MB + runways.csv ~4,1 MB) no máximo 1×/dia por
// instância, mantém o índice em memória e responde SÓ os próximos do
// ponto pedido. O cliente nunca carrega o mundo inteiro.
//
// GET /api/airports?lat=..&lon=..&distKm=350
// Resposta: { airports, meta: { sourceAirports, sourceRunways,
//   indexedAirports, indexedRunways, returned, distKm } }

const AIRPORTS_CSV = "https://davidmegginson.github.io/ourairports-data/airports.csv";
const RUNWAYS_CSV = "https://davidmegginson.github.io/ourairports-data/runways.csv";
const CACHE_MS = 24 * 60 * 60 * 1000;
const MAX_DIST_KM = 400;
const CAP = 160;

let cached: { at: number; index: AirportIndex } | null = null;
let inflight: Promise<AirportIndex> | null = null;

async function loadIndex(): Promise<AirportIndex> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.index;
  if (inflight) return inflight;
  inflight = (async () => {
    const [a, r] = await Promise.all([
      fetch(AIRPORTS_CSV, { signal: AbortSignal.timeout(30000) }),
      fetch(RUNWAYS_CSV, { signal: AbortSignal.timeout(30000) }),
    ]);
    if (!a.ok || !r.ok) throw new Error(`ourairports ${a.status}/${r.status}`);
    const index = buildAirportIndex(await a.text(), await r.text());
    cached = { at: Date.now(), index };
    return index;
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

export async function GET(req: NextRequest) {
  const lat = Number(req.nextUrl.searchParams.get("lat"));
  const lon = Number(req.nextUrl.searchParams.get("lon"));
  const distKm = Math.min(MAX_DIST_KM, Math.max(10,
    Number(req.nextUrl.searchParams.get("distKm")) || 350));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) {
    return NextResponse.json({ error: "lat/lon inválidos" }, { status: 400 });
  }
  try {
    const index = await loadIndex();
    const airports = nearbyAirports(index, lat, ((lon + 540) % 360) - 180, distKm, CAP);
    return NextResponse.json(
      {
        airports,
        meta: {
          source: "OurAirports (domínio público)",
          sourceAirports: index.sourceAirports,
          sourceRunways: index.sourceRunways,
          indexedAirports: index.indexedAirports,
          indexedRunways: index.indexedRunways,
          returned: airports.length,
          distKm,
        },
      },
      { headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" } },
    );
  } catch {
    // fonte fora do ar: se há índice velho, serve ele; senão lista vazia
    // (o simulador segue com o catálogo curado — nunca quebra o voo)
    if (cached) {
      const airports = nearbyAirports(cached.index, lat, lon, distKm, CAP);
      return NextResponse.json({ airports, meta: { stale: true, returned: airports.length, distKm } });
    }
    return NextResponse.json({ airports: [], meta: { error: "fonte indisponível", returned: 0, distKm } });
  }
}
