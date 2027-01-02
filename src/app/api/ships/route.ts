import { NextRequest, NextResponse } from "next/server";
import {
  bboxAround, nearestShips, parseOpenWatersShips, type ShipContact,
} from "@/lib/shipData";

export const dynamic = "force-dynamic";

// Navios reais AIS (Open Waters AIS — sucessor do aisstream.io,
// encerrado em 31/12/2026; uso pessoal gratuito, leitura anônima sem
// conta/token). O servidor busca SÓ a caixa ao redor do jogador
// (~150 km), com cache/coalescência/backoff no padrão do ADS-B, e o
// cliente recebe o snapshot já deduplicado por MMSI e limitado aos
// mais próximos. Sem cobertura AIS na área, a resposta vem vazia e o
// cliente põe o tráfego sintético de porto (identificado como
// simulação) — decisão do Chris em 02/01/2027.
//
// GET /api/ships?lat=..&lon=..&distKm=150
// Resposta: { t, ships, total, attribution, stale?, retryAfterMs? }
//
// Limites anônimos da fonte: 20 consultas de área/min por endereço e
// caixa de até 100 graus² — o cache de 25 s por célula + coalescência
// mantém a ida à fonte muito abaixo disso mesmo com vários clientes.
// Se apertar, o caminho é o token pessoal gratuito (50 navios/2
// streams/50 msg/s), que exige conta do Chris — não criado aqui.

const UPSTREAM = "https://ais.openwaters.io/v1/vessels";
const UA = "SBVS-FlightSim/2.58 (educational flight simulator; christiano.medeiros@gmail.com)";
const MAX_DIST_KM = 200;
const CAP = 60;
/** snapshot fresco compartilhado entre clientes da mesma célula */
const FRESH_MS = 25_000;
/** snapshot velho ainda serve (stale) até aqui se a fonte cair */
const STALE_MAX_MS = 15 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 8000;

interface CacheEntry { t: number; ships: ShipContact[]; total: number; attribution: string }
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CacheEntry | null>>();
let cooldownUntil = 0;
let failures = 0;

async function fetchUpstream(lat: number, lon: number, distKm: number): Promise<CacheEntry> {
  const boxes = bboxAround(lat, lon, distKm);
  const params = new URLSearchParams({ kind: "vessel" });
  for (const b of boxes) params.append("bbox", b.map((v) => v.toFixed(4)).join(","));
  const r = await fetch(`${UPSTREAM}?${params}`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    cache: "no-store",
  });
  if (!r.ok) {
    const retry = Number(r.headers.get("retry-after"));
    const err = new Error(`upstream ${r.status}`) as Error & { status?: number; retryAfterSec?: number };
    err.status = r.status;
    err.retryAfterSec = Number.isFinite(retry) && retry > 0 ? retry : 0;
    throw err;
  }
  const j = (await r.json()) as { attribution?: Record<string, string> };
  const all = parseOpenWatersShips(j);
  const ships = nearestShips(all, lat, lon, distKm, CAP).map(({ distKm: _d, ...s }) => s);
  const attribution = j.attribution
    ? Object.values(j.attribution).join(" · ")
    : "Open Waters AIS (https://openwaters.io/ais/)";
  return { t: Date.now(), ships, total: all.length, attribution };
}

export async function GET(req: NextRequest) {
  const lat = Number(req.nextUrl.searchParams.get("lat"));
  const lonRaw = Number(req.nextUrl.searchParams.get("lon"));
  const distKm = Math.min(MAX_DIST_KM, Math.max(20,
    Number(req.nextUrl.searchParams.get("distKm")) || 150));
  if (!Number.isFinite(lat) || !Number.isFinite(lonRaw) || Math.abs(lat) > 90) {
    return NextResponse.json({ error: "lat/lon inválidos" }, { status: 400 });
  }
  const lon = ((lonRaw + 540) % 360) - 180;
  // célula de ~0,5°: clientes próximos dividem o mesmo snapshot
  const key = `${Math.round(lat * 2)}:${Math.round(lon * 2)}:${distKm}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.t < FRESH_MS) {
    return NextResponse.json({ ...hit, ageMs: now - hit.t });
  }
  if (now < cooldownUntil) {
    if (hit && now - hit.t < STALE_MAX_MS) {
      return NextResponse.json({ ...hit, ageMs: now - hit.t, stale: true, retryAfterMs: cooldownUntil - now });
    }
    return NextResponse.json(
      { t: now, ships: [], total: 0, attribution: "", retryAfterMs: cooldownUntil - now },
    );
  }
  let pending = inflight.get(key);
  if (!pending) {
    pending = (async (): Promise<CacheEntry | null> => {
      try {
        const entry = await fetchUpstream(lat, lon, distKm);
        cache.set(key, entry);
        if (cache.size > 64) {
          const oldest = [...cache.entries()].sort((a, b) => a[1].t - b[1].t)[0];
          if (oldest) cache.delete(oldest[0]);
        }
        failures = 0;
        return entry;
      } catch (e) {
        failures++;
        const status = (e as { status?: number }).status ?? 0;
        const retryAfterSec = (e as { retryAfterSec?: number }).retryAfterSec ?? 0;
        // 429: respeita o Retry-After da fonte; outras falhas: backoff
        // exponencial curto. Nunca insistir em loop contra a fonte.
        const backoff = status === 429
          ? Math.max(60_000, retryAfterSec * 1000)
          : Math.min(5 * 60_000, 15_000 * 2 ** Math.min(4, failures - 1));
        cooldownUntil = Date.now() + backoff;
        return null;
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, pending);
  }
  const entry = await pending;
  if (entry) return NextResponse.json({ ...entry, ageMs: Date.now() - entry.t });
  if (hit && Date.now() - hit.t < STALE_MAX_MS) {
    return NextResponse.json({ ...hit, ageMs: Date.now() - hit.t, stale: true });
  }
  // fonte fora do ar/sem cobertura: lista vazia — o cliente cai p/ o
  // sintético de porto; o voo nunca quebra por causa de navio
  return NextResponse.json({ t: Date.now(), ships: [], total: 0, attribution: "", stale: true });
}
