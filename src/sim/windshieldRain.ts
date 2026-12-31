// Chuva no para-brisa (pedido do Chris, 31/12/2026): gotas batem,
// molham o vidro e escorrem. Parado/devagar, a gravidade puxa p/
// baixo; com velocidade, o fluxo de ar arrasta as gotas p/ trás
// (subindo pelo para-brisa e abrindo p/ os lados) até sumirem na
// borda. A parte visual (shader) mora em windshieldFx.ts; aqui a
// física pura do molhado e da direção/velocidade do escorrimento.

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * Molhado do vidro 0..1: acumula com a chuva (mais rápido com
 * velocidade — mais gotas atingem o para-brisa por segundo) e seca
 * pelo fluxo de ar quando a chuva para (devagar parado, rápido em
 * voo). Chuva fraca em alta velocidade ainda molha; chuva forte
 * parado encharca.
 */
export function stepWetness(
  wet01: number, rain01: number, speedMs: number, dt: number,
): number {
  const rain = clamp01(rain01);
  const hitRate = rain * (0.25 + Math.min(1, speedMs / 60) * 1.1); // /s
  const dryRate = (1 - rain) * (0.012 + Math.min(1, speedMs / 90) * 0.16); // /s
  return clamp01(wet01 + (hitRate * (1 - wet01) - dryRate * wet01) * dt);
}

/**
 * Direção do escorrimento no vidro: -1 = p/ baixo (gravidade,
 * parado), +1 = p/ trás/cima (fluxo de ar). A transição acontece
 * entre ~8 e ~45 m/s, como no para-brisa real.
 */
export function dropFlowDir(speedMs: number): number {
  const k = clamp01((speedMs - 8) / 37);
  const s = k * k * (3 - 2 * k);
  return -1 + 2 * s;
}

/** Velocidade do escorrimento 0..1 (p/ o shader): gota pendurada
 *  quase parada no meio da transição, rápida em voo. */
export function dropFlowSpeed01(speedMs: number): number {
  const dir = Math.abs(dropFlowDir(speedMs));
  const aero = clamp01(speedMs / 110);
  return clamp01(0.12 + dir * (0.25 + aero * 0.75));
}
