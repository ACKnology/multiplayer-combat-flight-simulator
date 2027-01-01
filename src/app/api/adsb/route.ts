import { NextRequest, NextResponse } from "next/server";
import { agedSeenSec, sourceCooldownMs } from "@/lib/adsbFeed";

export const dynamic = "force-dynamic";

// Aeronave ADS-B normalizada (posições reais, estilo FlightRadar24)
export interface AdsbAircraft {
  hex: string;
  flight: string; // callsign
  reg: string; // matrícula
  type: string; // código ICAO do modelo (A320, B738…)
  desc: string;
  lat: number;
  lon: number;
  altFt: number; // altitude MSL (geométrica quando disponível)
  gsKt: number;
  trackDeg: number;
  vsFpm: number;
  onGround: boolean;
  category: string;
  squawk: string;
  seenSec: number; // idade da posição reportada (s)
}

// Resposta: { t, aircraft, source, total, ageMs, stale, retryAfterMs? }
// `t` é o carimbo (epoch ms) de quando o dado foi obtido da fonte. O
// cliente só ingere snapshot com `t` estritamente maior que o anterior:
// cache velho re-servido (stale) NÃO vira "dado novo" — era isso que
// congelava o tráfego ("sem sinal e reconectando, tempo parado").
//
// Fontes públicas, nesta ordem, todas com cooldown próprio após falha:
// 1. adsb.fi (opendata, endpoint v3; o v2 lat/lon está depreciado).
//    Limite público: 1 req/s por IP; 429/4xx contam p/ restrição
//    temporária do IP — e o egress da Vercel é IP compartilhado, então
//    insistir a cada poll derruba a fonte p/ todo mundo.
// 2. adsb.lol (mesmo formato ADSBexchange v2, sem chave).
// 3. OpenSky anônima por último: só 400 créditos/dia por IP e resolução
//    de 10 s; chamá-la a cada 3 s queimava a cota em minutos e ela
//    passava a responder 429 também. Intervalo mínimo + cooldown longo.

interface CacheEntry { t: number; aircraft: AdsbAircraft[]; source: string; total: number }
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CacheEntry | null>>();
const UA = "SBVS-FlightSim/1.0 (educational flight simulator; contact: local)";

/** cache fresco: polls de vários clientes dividem uma ida à fonte */
const FRESH_MS = 3500;
/** cache velho ainda serve (marcado stale, idade corrigida) até aqui */
const STALE_MAX_MS = 10 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 6000;

const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

class UpstreamError extends Error {
  constructor(public status: number, public retryAfterSec = 0) {
    super(`upstream ${status}`);
  }
}

function retryAfterOf(r: Response): number {
  const raw = r.headers.get("retry-after") ?? r.headers.get("x-rate-limit-retry-after-seconds") ?? "";
  const sec = Number(raw);
  return Number.isFinite(sec) && sec > 0 ? sec : 0;
}

async function fetchJson(url: string): Promise<Record<string, unknown>> {
  let r: Response;
  try {
    r = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    throw new UpstreamError(0); // rede/timeout
  }
  if (!r.ok) throw new UpstreamError(r.status, retryAfterOf(r));
  return (await r.json()) as Record<string, unknown>;
}

/** formato ADSBexchange v2/v3 (adsb.fi, adsb.lol): lista em `ac` (v2 lat/lon antigo usava `aircraft`) */
function parseAdsbx(j: Record<string, unknown>): AdsbAircraft[] {
  const raw = (Array.isArray(j.ac) ? j.ac : Array.isArray(j.aircraft) ? j.aircraft : []) as Record<string, unknown>[];
  const list: AdsbAircraft[] = [];
  for (const a of raw) {
    if (typeof a.lat !== "number" || typeof a.lon !== "number") continue;
    const ground = a.alt_baro === "ground";
    const altFt = num(a.alt_geom, ground ? 0 : num(a.alt_baro, 0));
    list.push({
      hex: str(a.hex), flight: str(a.flight), reg: str(a.r), type: str(a.t), desc: str(a.desc),
      lat: a.lat, lon: a.lon, altFt, gsKt: num(a.gs), trackDeg: num(a.track),
      vsFpm: num(a.baro_rate, num(a.geom_rate)), onGround: ground, category: str(a.category), squawk: str(a.squawk), seenSec: num(a.seen_pos, num(a.seen)),
    });
  }
  return list;
}

interface Source {
  name: string;
  /** intervalo mínimo entre chamadas (protege cota/rate limit) */
  minIntervalMs: number;
  /** cooldown mínimo após 429 (OpenSky: créditos diários) */
  rateLimitFloorMs: number;
  failures: number;
  cooldownUntil: number;
  lastTry: number;
  lastStatus: number;
  fetch: (lat: number, lon: number, distNm: number) => Promise<AdsbAircraft[]>;
}

const sources: Source[] = [
  {
    name: "adsb.fi", minIntervalMs: 1100, rateLimitFloorMs: 0,
    failures: 0, cooldownUntil: 0, lastTry: 0, lastStatus: 0,
    fetch: async (lat, lon, distNm) =>
      parseAdsbx(await fetchJson(`https://opendata.adsb.fi/api/v3/lat/${lat}/lon/${lon}/dist/${distNm}`)),
  },
  {
    name: "adsb.lol", minIntervalMs: 1100, rateLimitFloorMs: 0,
    failures: 0, cooldownUntil: 0, lastTry: 0, lastStatus: 0,
    fetch: async (lat, lon, distNm) =>
      parseAdsbx(await fetchJson(`https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/${distNm}`)),
  },
  {
    name: "OpenSky", minIntervalMs: 15000, rateLimitFloorMs: 10 * 60 * 1000,
    failures: 0, cooldownUntil: 0, lastTry: 0, lastStatus: 0,
    fetch: async (lat, lon, distNm) => {
      const dLat = distNm / 60;
      const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
      const j = await fetchJson(
        `https://opensky-network.org/api/states/all?lamin=${lat - dLat}&lomin=${lon - dLon}&lamax=${lat + dLat}&lomax=${lon + dLon}`,
      );
      const list: AdsbAircraft[] = [];
      for (const s of (Array.isArray(j.states) ? j.states : []) as unknown[][]) {
        if (typeof s[6] !== "number" || typeof s[5] !== "number") continue;
        const altM = num(s[13], num(s[7]));
        list.push({
          hex: str(s[0]), flight: str(s[1]), reg: "", type: "", desc: str(s[2]),
          lat: s[6], lon: s[5], altFt: altM * 3.28084, gsKt: num(s[9]) * 1.94384,
          trackDeg: num(s[10]), vsFpm: num(s[11]) * 196.85, onGround: Boolean(s[8]),
          category: "", squawk: str(s[14]), seenSec: Math.max(0, Date.now() / 1000 - num(s[3], Date.now() / 1000)),
        });
      }
      return list;
    },
  },
];

/** tenta as fontes em ordem, pulando quem está em cooldown/intervalo mínimo */
async function fetchFresh(lat: number, lon: number, distNm: number): Promise<CacheEntry | null> {
  for (const src of sources) {
    const now = Date.now();
    if (now < src.cooldownUntil || now - src.lastTry < src.minIntervalMs) continue;
    src.lastTry = now;
    try {
      const all = await src.fetch(lat, lon, distNm);
      // caixa de 250 NM em região densa traz milhares: devolve os 900
      // mais próximos do centro (payload limitado; o total real vai em
      // `total`). LOD no cliente decide modelo/etiqueta/dado distante.
      const kx = Math.cos((lat * Math.PI) / 180);
      const aircraft = all.length > 900
        ? [...all].sort((a, b) =>
            ((a.lat - lat) ** 2 + ((a.lon - lon) * kx) ** 2) -
            ((b.lat - lat) ** 2 + ((b.lon - lon) * kx) ** 2)).slice(0, 900)
        : all;
      src.failures = 0;
      src.lastStatus = 200;
      return { t: Date.now(), aircraft, source: src.name, total: all.length };
    } catch (err) {
      const e = err instanceof UpstreamError ? err : new UpstreamError(0);
      src.failures++;
      src.lastStatus = e.status;
      let cooldown = sourceCooldownMs(e.status, e.retryAfterSec, src.failures);
      if (e.status === 429) cooldown = Math.max(cooldown, src.rateLimitFloorMs);
      src.cooldownUntil = Date.now() + cooldown;
    }
  }
  return null;
}

/** quando a próxima fonte volta a poder ser tentada (ms, p/ backoff do cliente) */
function retryAfterMs(): number {
  const now = Date.now();
  let best = Infinity;
  for (const src of sources) {
    best = Math.min(best, Math.max(src.cooldownUntil, src.lastTry + src.minIntervalMs) - now);
  }
  return Math.max(1000, Math.min(60000, best === Infinity ? 15000 : best));
}

function respond(entry: CacheEntry, stale: boolean) {
  const ageMs = Math.max(0, Date.now() - entry.t);
  // posição re-servida envelhece de verdade: seenSec cresce com a idade
  // do snapshot, senão o cliente extrapola a partir de um "agora" falso.
  const aircraft = ageMs < 1000
    ? entry.aircraft
    : entry.aircraft.map((a) => ({ ...a, seenSec: agedSeenSec(a.seenSec, ageMs) }));
  return NextResponse.json({
    t: entry.t, aircraft, source: entry.source, total: entry.total,
    ageMs, stale, ...(stale ? { retryAfterMs: retryAfterMs() } : {}),
  });
}

export async function GET(req: NextRequest) {
  const lat = Number(req.nextUrl.searchParams.get("lat"));
  const lon = Number(req.nextUrl.searchParams.get("lon"));
  // teto da fonte: adsb.fi/adsb.lol aceitam dist até 250 NM (~463 km);
  // o cliente compõe >=500 km ao redor da aeronave E da base rotacionando
  // centros na MESMA cadência de poll (caixa maior, não mais chamadas)
  const distNm = Math.min(250, Math.max(5, Number(req.nextUrl.searchParams.get("dist")) || 30));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return NextResponse.json({ error: "coords" }, { status: 400 });
  }
  const key = `${lat.toFixed(1)},${lon.toFixed(1)},${distNm}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < FRESH_MS) return respond(hit, false);

  // coalesce: pedidos simultâneos p/ a mesma área dividem UMA ida às
  // fontes (antes cada instância/cliente batia na adsb.fi por conta).
  let pending = inflight.get(key);
  if (!pending) {
    pending = fetchFresh(lat, lon, distNm)
      .then((entry) => {
        if (entry) cache.set(key, entry);
        return entry;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  const fresh = await pending;
  if (fresh) return respond(fresh, false);
  if (hit && Date.now() - hit.t < STALE_MAX_MS) return respond(hit, true);
  return NextResponse.json({
    t: 0, aircraft: [], source: "offline", total: 0, ageMs: 0, stale: false,
    retryAfterMs: retryAfterMs(),
    upstream: sources.map((s) => ({ name: s.name, status: s.lastStatus })),
  });
}
