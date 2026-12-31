import { NextResponse } from "next/server";
import { curateSatellites, parseTle } from "@/sim/satellites";

export const dynamic = "force-dynamic";

/**
 * Elementos orbitais de satélites brilhantes (etapa 7) do CelesTrak —
 * gratuito, sem chave: grupos "visual" (objetos mais brilhantes) e
 * "stations" (ISS, estação chinesa e módulos). Rota própria no padrão
 * de /api/weather e /api/buildings: proxy + cache no servidor (3 h —
 * TLE novo sai poucas vezes ao dia; propagação degrada devagar),
 * reutilizado entre jogadores/visitas e respeitando o uso justo do
 * CelesTrak (nada de cada cliente martelar a fonte).
 *
 * A resposta já vem curada e enxuta (nome + 2 linhas do TLE de ~140
 * objetos de órbita baixa/média; módulos acoplados deduplicados em
 * satellites.ts). O cliente propaga localmente (Kepler+J2 próprio).
 *
 * Fallback gracioso: CelesTrak fora do ar/lento ⇒ cache velho com
 * `stale`, ou lista vazia; o simulador continua igual, sem satélites.
 */
const TTL_MS = 3 * 60 * 60 * 1000;
const GROUPS = ["stations", "visual"] as const;
let cache: { t: number; body: unknown } | null = null;
let inflight: Promise<unknown> | null = null;

async function fetchGroup(group: string): Promise<string> {
  const r = await fetch(
    `https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=tle`,
    {
      headers: {
        // identificar a aplicação (uso justo da fonte pública)
        "User-Agent": "sbvs-flight-sim/2.11 (simulador de voo; contato via github ACKnology)",
      },
      signal: AbortSignal.timeout(20000),
      cache: "no-store",
    },
  );
  if (!r.ok) throw new Error(`celestrak ${group} ${r.status}`);
  return r.text();
}

async function fetchSatellites(): Promise<unknown> {
  if (cache && Date.now() - cache.t < TTL_MS) return cache.body;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const texts = await Promise.all(GROUPS.map(fetchGroup));
      const objects = curateSatellites(parseTle(texts.join("\n"))).map((el) => ({
        name: el.name,
        norad: el.norad,
        line1: el.line1,
        line2: el.line2,
      }));
      if (objects.length === 0) throw new Error("celestrak vazio");
      const body = { objects, source: "celestrak", fetchedAt: new Date().toISOString() };
      cache = { t: Date.now(), body };
      return body;
    } catch {
      if (cache) return cache.body; // velho é melhor que nada (degrada devagar)
      // sem rede/sem dados: lista vazia, sim continua igual; não
      // cacheia a falha (próxima visita tenta de novo)
      return { objects: [], source: "unavailable" };
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export async function GET() {
  const body = await fetchSatellites();
  return NextResponse.json(body);
}
