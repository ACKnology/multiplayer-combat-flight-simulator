// Modo SLEW (pedido do Chris, 02/01/2027): posicionar a aeronave onde
// quiser no mapa/altitude e sair voando no estado escolhido. Este módulo
// é PURO (sem three/DOM): só o cálculo do estado de saída consistente —
// velocidade viável p/ a aeronave, altitude dentro do teto e acima do
// solo, trem/flaps/manete coerentes — p/ testar isolado.

export interface SlewRequest {
  /** velocidade pedida (kt, solo) */
  speedKt: number;
  /** altitude pedida (ft, verdadeira/MSL) */
  altFt: number;
  /** rumo pedido (graus, 0 = norte) */
  headingDeg: number;
}

export interface SlewLimits {
  /** velocidade de estol da aeronave (m/s) */
  stallSpeedMs: number;
  /** velocidade máxima da aeronave (m/s) */
  maxSpeedMs: number;
  /** teto de serviço (ft) */
  ceilingFt: number;
  /** altitude do solo no destino (ft MSL, já com a altura do trem) */
  groundAltFt: number;
  fixedGear: boolean;
}

export interface SlewExitState {
  speedKt: number;
  speedMs: number;
  altFt: number;
  headingDeg: number;
  /** vetor velocidade no mundo local (x leste, z sul) */
  vx: number;
  vz: number;
  /** yaw three (rotação Y) p/ o nariz apontar no rumo */
  yawRad: number;
  gearDown: boolean;
  flaps: number;
  /** manete 0..1 coerente com a velocidade (cruzeiro, sem pós-combustão) */
  throttle: number;
  /** true se a velocidade pedida era baixa demais e foi ajustada p/ cima */
  speedAdjusted: boolean;
  /** true se a altitude pedida foi limitada (solo ou teto) */
  altAdjusted: boolean;
  onGround: boolean;
}

const KT_MS = 0.514444;
const MS_KT = 1.94384;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function slewExitState(req: SlewRequest, lim: SlewLimits): SlewExitState {
  const headingDeg = ((req.headingDeg % 360) + 360) % 360;
  const altFt = clamp(req.altFt, lim.groundAltFt, Math.max(lim.groundAltFt, lim.ceilingFt));
  const onGround = altFt <= lim.groundAltFt + 30;
  // no solo pode sair parado/devagar (corrida de decolagem); no ar, nunca
  // abaixo de 1,3× o estol — senão sairia do slew já estolando
  const minKt = onGround ? 0 : lim.stallSpeedMs * 1.3 * MS_KT;
  const maxKt = lim.maxSpeedMs * 0.95 * MS_KT;
  const speedKt = clamp(req.speedKt, minKt, Math.max(minKt, maxKt));
  const speedMs = speedKt * KT_MS;
  const h = (headingDeg * Math.PI) / 180;
  const stallKt = lim.stallSpeedMs * MS_KT;
  return {
    speedKt,
    speedMs,
    altFt,
    headingDeg,
    vx: Math.sin(h) * speedMs,
    vz: -Math.cos(h) * speedMs,
    yawRad: -h,
    // trem baixado só devagar/perto do solo; rápido sai limpo
    gearDown: lim.fixedGear || onGround || speedKt < Math.max(160, stallKt * 1.6),
    flaps: onGround || speedKt < stallKt * 1.6 ? 0.5 : 0,
    throttle: onGround && speedKt < 5
      ? 0
      : clamp(0.35 + 0.5 * (speedMs / Math.max(1, lim.maxSpeedMs)), 0.35, 0.85),
    speedAdjusted: Math.abs(speedKt - req.speedKt) > 0.5,
    altAdjusted: Math.abs(altFt - req.altFt) > 0.5,
    onGround,
  };
}
