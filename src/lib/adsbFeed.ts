// Política pura do feed ADS-B (cliente + rota do servidor): quando um
// snapshot é novo, quanto esperar p/ reconectar, por quanto tempo
// extrapolar sem sinal e com que rapidez corrigir ao voltar.
//
// Bug que isto corrige (31/12/2026, "sem sinal e reconectando, tempo
// parado"): quando as fontes caíam/limitavam, a rota devolvia o cache
// velho (stale) e o cliente reingeria o MESMO snapshot a cada poll como
// se fosse dado novo — lastFix/lastOk avançavam, o alvo de cada aeronave
// voltava p/ a posição reportada antiga e o tráfego congelava/oscilava
// no lugar, com o relógio de idade zerado. Snapshot repetido agora é
// reconhecido pelo carimbo `t` e NÃO é reingerido: as aeronaves seguem
// por dead-reckoning e a idade conta de verdade.

/** intervalo normal entre polls com o feed saudável */
export const POLL_OK_MS = 4000;
/** idade máxima p/ ainda chamar o feed de "ao vivo" */
export const LIVE_MAX_AGE_MS = 15000;
/** teto do backoff de reconexão do cliente */
export const BACKOFF_MAX_MS = 60000;

/**
 * Backoff exponencial com jitter p/ reconectar: 4 s, 8 s, 16 s, 32 s,
 * teto 60 s, cada um ±25% (jitter evita que vários clientes/
 * instâncias voltem todos no mesmo instante e derrubem a fonte de novo).
 * `attempt` é a sequência de falhas (0 = primeira). `rand` injetável p/ teste.
 */
export function backoffDelayMs(attempt: number, rand: () => number = Math.random): number {
  const base = Math.min(BACKOFF_MAX_MS, POLL_OK_MS * 2 ** Math.max(0, Math.floor(attempt)));
  return Math.round(base * (0.75 + 0.5 * Math.min(1, Math.max(0, rand()))));
}

/**
 * Um snapshot só é ingerível se for ESTRITAMENTE mais novo que o último
 * ingerido. Cache velho re-servido (mesmo `t`), resposta offline (t=0) ou
 * relógio andando p/ trás não reingerem — é isso que impedia o tempo de
 * andar. Sem carimbo válido, também não ingere.
 */
export function isNewerSnapshot(lastIngestedT: number, t: unknown): t is number {
  return typeof t === "number" && Number.isFinite(t) && t > 0 && t > lastIngestedT;
}

export type FeedPhase = "loading" | "live" | "reconnecting" | "offline";

/**
 * Estado exibido a partir da idade REAL do último dado fresco:
 * nunca conectou e já falhou = offline; já teve dado e ele envelheceu =
 * reconnecting (extrapolando); dado fresco = live.
 */
export function feedPhase(ageMs: number, everOk: boolean, failed: boolean): FeedPhase {
  if (everOk && ageMs <= LIVE_MAX_AGE_MS) return "live";
  if (everOk) return "reconnecting";
  return failed ? "offline" : "loading";
}

/**
 * Taxa de correção pos→alvo (1/s, exponencial) ao voltar o sinal: erro
 * pequeno corrige como antes (0,55); erro grande (extrapolou longe ou a
 * aeronave manobrou sem sinal) corrige LENTO (0,15), convergindo em
 * ~10–15 s enquanto o dead-reckoning continua — sem salto/teleporte.
 */
export function correctionRate(errorM: number): number {
  if (!Number.isFinite(errorM) || errorM <= 150) return 0.55;
  if (errorM >= 1500) return 0.15;
  const f = (errorM - 150) / (1500 - 150);
  return 0.55 + (0.15 - 0.55) * f;
}

/**
 * Por quanto tempo uma aeronave sem fix fresco continua extrapolada antes
 * de ser removida. Queda do FEED inteiro ≠ aeronave que sumiu: no ar, com
 * velocidade conhecida, extrapola até 3 min (o tempo NÃO congela nem a
 * aeronave some aos 25 s como antes); sumiço individual com feed vivo
 * mantém os 25 s. No solo o limite curto fica (taxi extrapolado reto sai
 * do aeroporto — a sequência sintética de pouso assume quem pousou).
 */
export function extrapolateLimitMs(onGround: boolean, feedDown: boolean): number {
  if (onGround) return 20000;
  return feedDown ? 180000 : 25000;
}

/** idade do fix corrigida quando um snapshot é re-servido do cache */
export function agedSeenSec(seenSec: number, snapshotAgeMs: number): number {
  const base = Number.isFinite(seenSec) ? Math.max(0, seenSec) : 0;
  const age = Number.isFinite(snapshotAgeMs) ? Math.max(0, snapshotAgeMs) / 1000 : 0;
  return base + age;
}

/**
 * Cooldown de uma fonte no servidor após falha. 429/403 em IP
 * compartilhado (Vercel) contam p/ restrição temporária do IP na
 * adsb.fi e queimam os créditos diários da OpenSky anônima, então
 * insistir a cada poll só piora: respeita Retry-After quando houver,
 * senão espera crescente por falha consecutiva.
 */
export function sourceCooldownMs(
  status: number,
  retryAfterSec: number,
  consecutiveFailures: number,
): number {
  if (retryAfterSec > 0 && Number.isFinite(retryAfterSec)) {
    return Math.min(3600000, Math.max(5000, retryAfterSec * 1000));
  }
  const n = Math.max(1, Math.floor(consecutiveFailures));
  if (status === 429) return Math.min(900000, 60000 * 2 ** (n - 1));
  if (status === 403) return Math.min(900000, 120000 * 2 ** (n - 1));
  return Math.min(180000, 15000 * 2 ** (n - 1));
}
