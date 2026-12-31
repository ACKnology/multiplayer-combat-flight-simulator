// Testes da política do feed ADS-B — bug 31/12/2026 ("sem sinal e
// reconectando, tempo parado"): snapshot stale reingerido congelava o
// tráfego. Executar: node scripts/test-flight.mjs (agrupa __tests__/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  agedSeenSec, backoffDelayMs, correctionRate, extrapolateLimitMs,
  feedPhase, isNewerSnapshot, sourceCooldownMs,
} from "../../lib/adsbFeed";

test("snapshot repetido/stale NÃO é reingerido (era o congelamento)", () => {
  const t0 = 1_700_000_000_000;
  assert.equal(isNewerSnapshot(0, t0), true, "primeiro snapshot ingere");
  assert.equal(isNewerSnapshot(t0, t0), false, "mesmo t = cache re-servido, não ingere");
  assert.equal(isNewerSnapshot(t0, t0 - 3000), false, "t velho não ingere");
  assert.equal(isNewerSnapshot(t0, 0), false, "offline (t=0) não ingere");
  assert.equal(isNewerSnapshot(t0, undefined), false);
  assert.equal(isNewerSnapshot(t0, t0 + 4000), true, "dado novo ingere");
});

test("backoff de reconexão é exponencial, com jitter e teto", () => {
  const mid = () => 0.5; // jitter neutro (×1,0)
  assert.equal(backoffDelayMs(0, mid), 4000);
  assert.equal(backoffDelayMs(1, mid), 8000);
  assert.equal(backoffDelayMs(2, mid), 16000);
  assert.equal(backoffDelayMs(3, mid), 32000);
  assert.equal(backoffDelayMs(10, mid), 60000, "teto de 60 s");
  assert.equal(backoffDelayMs(0, () => 0), 3000, "jitter −25%");
  assert.equal(backoffDelayMs(0, () => 1), 5000, "jitter +25%");
});

test("estado do feed: idade real decide live/reconnecting/offline", () => {
  assert.equal(feedPhase(2000, true, false), "live");
  assert.equal(feedPhase(20000, true, true), "reconnecting");
  assert.equal(feedPhase(180000, true, true), "reconnecting", "idade conta, não zera");
  assert.equal(feedPhase(Infinity, false, true), "offline");
  assert.equal(feedPhase(Infinity, false, false), "loading");
});

test("correção ao voltar é lenta p/ erro grande, normal p/ erro pequeno", () => {
  assert.equal(correctionRate(50), 0.55);
  assert.equal(correctionRate(1500), 0.15);
  assert.equal(correctionRate(5000), 0.15);
  const midRate = correctionRate(800);
  assert.ok(midRate > 0.15 && midRate < 0.55, `intermediária: ${midRate}`);
  // convergência: erro de 2 km cai a <100 m em ~15 s sem salto inicial
  let err = 2000;
  const dt = 1 / 60;
  let firstStep = 0;
  for (let i = 0; i < 15 * 60; i++) {
    const step = err * (1 - Math.exp(-correctionRate(err) * dt));
    if (i === 0) firstStep = step;
    err -= step;
  }
  assert.ok(firstStep < 10, `primeiro quadro move ${firstStep.toFixed(1)} m (sem teleporte)`);
  assert.ok(err < 100, `após 15 s erro=${err.toFixed(0)} m`);
});

test("queda do feed extrapola no ar por 3 min; sumiço individual, 25 s", () => {
  assert.equal(extrapolateLimitMs(false, true), 180000);
  assert.equal(extrapolateLimitMs(false, false), 25000);
  assert.equal(extrapolateLimitMs(true, true), 20000, "solo não extrapola reto");
  // dead-reckoning: 250 kt por 60 s sem sinal anda ~7,7 km (tempo anda)
  const distM = (250 / 1.94384) * 60;
  assert.ok(distM > 7000 && distM < 8000, `${Math.round(distM)} m em 60 s`);
});

test("seenSec envelhece quando o snapshot é re-servido do cache", () => {
  assert.equal(agedSeenSec(2, 0), 2);
  assert.equal(agedSeenSec(2, 30000), 32);
  assert.equal(agedSeenSec(-5, -1000), 0);
});

test("cooldown de fonte: 429/403 esperam muito, Retry-After manda", () => {
  assert.equal(sourceCooldownMs(429, 0, 1), 60000);
  assert.equal(sourceCooldownMs(429, 0, 2), 120000);
  assert.equal(sourceCooldownMs(403, 0, 1), 120000);
  assert.equal(sourceCooldownMs(500, 0, 1), 15000);
  assert.equal(sourceCooldownMs(0, 0, 3), 60000, "rede/timeout também recua");
  assert.equal(sourceCooldownMs(429, 30, 1), 30000, "Retry-After respeitado");
  assert.equal(sourceCooldownMs(429, 999999, 1), 3600000, "Retry-After com teto");
});
