// Advecção UNIFICADA de tudo que a aeronave deixa para trás:
// esteira de vórtices, contrail, condensação de ponta de asa,
// exaustão e fumaça de dano obedecem à MESMA física e ao MESMO
// vento (o do modelo de voo) — pedido do Chris, 31/12/2026: a
// esteira saía e já curvava p/ o lado, e a fumaça do motor ia numa
// direção e a condensação em outra.
//
// O modelo: o material nasce NO ponto da trajetória onde foi
// emitido (a aeronave é rápida; o ar que ela atravessou fica onde
// estava) e é ENTRAINADO gradualmente p/ a velocidade do vento,
// com constante de tempo tau. Perto da aeronave o deslocamento pelo
// vento é desprezível (cresce ~t²); lá para trás, o material já
// anda com o vento cheio. Fumaça/exaustão nascem com a velocidade
// do jato p/ trás e relaxam p/ o mesmo vento com tau menor
// (escala menor, mistura mais rápido).

export interface WindXZ { x: number; z: number }

/** Fração da velocidade do vento que o material já adquiriu. */
export function entrainK(ageS: number, tauS: number): number {
  return 1 - Math.exp(-Math.max(0, ageS) / Math.max(0.05, tauS));
}

/** Um passo de relaxamento da velocidade do material p/ o vento. */
export function relaxVel(
  vx: number, vz: number, wind: WindXZ, dt: number, tauS: number,
): WindXZ {
  const k = 1 - Math.exp(-Math.max(0, dt) / Math.max(0.05, tauS));
  return { x: vx + (wind.x - vx) * k, z: vz + (wind.z - vz) * k };
}

/**
 * Deslocamento total após `ageS` com vento constante, nascendo com
 * velocidade `init` (0 = material parado no ponto de emissão).
 * Integral fechada de v(t) = vento + (init − vento)·e^(−t/tau).
 */
export function windDisplacement(
  wind: WindXZ, ageS: number, tauS: number, init: WindXZ = { x: 0, z: 0 },
): WindXZ {
  const t = Math.max(0, ageS);
  const tau = Math.max(0.05, tauS);
  const lag = tau * (1 - Math.exp(-t / tau));
  return {
    x: wind.x * t + (init.x - wind.x) * lag,
    z: wind.z * t + (init.z - wind.z) * lag,
  };
}

/** Taus por tipo de material (s): escala maior = entrainment lento. */
export const ADVECT_TAU = {
  contrail: 12,
  wake: 9,
  condensation: 6,
  exhaust: 3,
  damageSmoke: 3,
  fuelLeak: 3.5,
} as const;
