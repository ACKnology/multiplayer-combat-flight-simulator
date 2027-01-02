import { NextRequest, NextResponse } from "next/server";
import {
  buildNavaidIndex, nearbyNavaids, type NavaidIndex,
} from "@/lib/navaidData";

export const dynamic = "force-dynamic";

// Radiofaróis / auxílios à navegação do mundo inteiro (OurAirports,
// domínio público — https://ourairports.com/data/): o servidor baixa o
// navaids.csv noturno (~11 mil auxílios: VOR, VOR-DME, VORTAC, TACAN,
// DME, NDB, NDB-DME) no máximo 1×/dia por instância, mantém o índice em
// memória e responde SÓ os próximos do ponto pedido. O cliente nunca
// carrega o mundo inteiro. A fonte não tem ILS, waypoints/fixes nem
// aerovias — meta.byType diz exatamente o que há.
//
// GET /api/navaids?lat=..&lon=..&distKm=200
// Resposta: { navaids, meta: { source, sourceNavaids, indexedNavaids,
//   byType, returned, distKm } }

const NAVAIDS_CSV = "https://davidmegginson.github.io/ourairports-data/navaids.csv";
const CACHE_MS = 24 * 60 * 60 * 1000;
const MAX_DIST_KM = 400;
const CAP = 300;

let cached: { at: number; index: NavaidIndex } | null = null;
let inflight: Promise<NavaidIndex> | null = null;

async function loadIndex(): Promise<NavaidIndex> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.index;
  if (inflight) return inflight;
  inflight = (async () => {
    const r = await fetch(NAVAIDS_CSV, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`ourairports navaids ${r.status}`);
    const index = buildNavaidIndex(await r.text());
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
    Number(req.nextUrl.searchParams.get("distKm")) || 200));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) {
    return NextResponse.json({ error: "lat/lon inválidos" }, { status: 400 });
  }
  const normLon = ((lon + 540) % 360) - 180;
  try {
    const index = await loadIndex();
    const navaids = nearbyNavaids(index, lat, normLon, distKm, CAP);
    return NextResponse.json(
      {
        navaids,
        meta: {
          source: "OurAirports (domínio público)",
          sourceNavaids: index.sourceNavaids,
          indexedNavaids: index.indexedNavaids,
          byType: index.byType,
          returned: navaids.length,
          distKm,
        },
      },
      { headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" } },
    );
  } catch {
    // fonte fora do ar: se há índice velho, serve ele; senão lista vazia
    // (a camada some do mapa — nunca quebra o voo)
    if (cached) {
      const navaids = nearbyNavaids(cached.index, lat, normLon, distKm, CAP);
      return NextResponse.json({ navaids, meta: { stale: true, returned: navaids.length, distKm } });
    }
    return NextResponse.json({ navaids: [], meta: { error: "fonte indisponível", returned: 0, distKm } });
  }
}
