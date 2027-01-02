// Pouso ADS-B corrigido (Chris, 31/12/2026): mesmo com coordenada
// poluída, a aeronave pousa na pista certa, no eixo, no ponto de
// toque — nunca em estacionamento, cima de prédio ou mar, nem
// sobrevoando a pista p/ tocar no final. Módulo puro/testável: a
// escolha da pista nasce da TRAJETÓRIA (rumo, deslocamento lateral
// do eixo estendido, posição antes da cabeceira, erro de rampa),
// não só da pista mais perto do ponto reportado.

export interface LandingRunway {
  cx: number; cz: number; ux: number; uz: number;
  len: number; wid: number; leId: string; heId: string;
}
export interface LandingChoice<R extends LandingRunway = LandingRunway> {
  rwy: R;
  sign: 1 | -1;          // sentido de pouso ao longo do eixo
  dirX: number; dirZ: number;
  along: number;         // m ao longo do sentido de pouso (0 = centro)
  across: number;        // m lateral do eixo (+ = direita do pouso)
  distToTouch: number;   // m até o ponto de toque (negativo = passou)
  touchAlong: number;    // ponto de toque no eixo (along)
  glideY: number;        // altura da rampa de 3° sobre o nível da pista
  score: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Ponto de toque: ~260 m além da cabeceira (limitado pela pista). */
export function touchdownAlong(len: number): number {
  return -len / 2 + clamp(len * 0.17, 170, 320);
}

/**
 * Melhor pista/sentido p/ a trajetória atual. null se nada plausível
 * (longe, desalinhado, subindo em decolagem, alto demais).
 */
export function chooseLandingRunway<R extends LandingRunway>(
  runways: readonly R[],
  pos: { x: number; z: number },
  vel: { x: number; z: number },
  aglM: number,
  vsMs: number,
): LandingChoice<R> | null {
  const gs = Math.hypot(vel.x, vel.z);
  if (gs < 32 || aglM > 1400 || vsMs > 3.5) return null;
  let best: LandingChoice<R> | null = null;
  for (const rwy of runways) {
    for (const sign of [1, -1] as const) {
      const dirX = rwy.ux * sign, dirZ = rwy.uz * sign;
      const align = (vel.x * dirX + vel.z * dirZ) / gs;
      if (align < 0.55) continue;
      const relX = pos.x - rwy.cx, relZ = pos.z - rwy.cz;
      const along = relX * dirX + relZ * dirZ;
      const across = relX * -dirZ + relZ * dirX;
      if (Math.abs(across) > 3200) continue;
      if (along > rwy.len / 2 + 400) continue; // já passou da pista
      const touchAlong = touchdownAlong(rwy.len);
      const distToTouch = touchAlong - along;
      if (distToTouch < -rwy.len * 0.55) continue;
      const glideY = Math.max(0, distToTouch) * Math.tan((3 * Math.PI) / 180);
      const altErr = aglM - glideY;
      // trajetória manda: alinhamento e eixo pesam mais que proximidade
      const score = align * 4
        - Math.abs(across) / 650
        - Math.abs(altErr) / 420
        - Math.max(0, along - touchAlong) / 900
        - Math.max(0, Math.abs(across) - rwy.wid) / 500;
      if (!best || score > best.score) {
        best = { rwy, sign, dirX, dirZ, along, across, distToTouch, touchAlong, glideY, score };
      }
    }
  }
  return best && best.score > 0.4 ? best : null;
}

/** Força da correção lateral/vertical: cresce conforme desce. */
export function approachCorrection01(aglM: number, distToTouch: number): number {
  const byAlt = clamp((650 - aglM) / 560, 0, 1);
  const byDist = clamp((5200 - Math.max(0, distToTouch)) / 4200, 0, 1);
  return clamp(0.12 + 0.88 * Math.max(byAlt, byDist * 0.8), 0, 1);
}

// ------------------------------------------ comportamento assumido (Chris)
// Desenho 02/01/2027: na aproximação final o SIMULADOR assume o pouso
// e o táxi (alinhado, toque, desaceleração, saída, táxi plausíveis) e
// para de seguir o ADS-B cru — mas continua OUVINDO o feed para
// detectar arremetida/decolagem/abandono e devolver o controle ao
// dado real, com transição suave nos dois sentidos, sem salto.

/**
 * Hora de assumir a aproximação: pista escolhida pela trajetória,
 * baixo e perto do toque o bastante p/ a lógica própria pousar
 * melhor que o feed cru, ainda longe o bastante p/ convergir suave.
 */
export function assumeLandingApproach(o: {
  distToTouchM: number; acrossM: number; aglM: number;
  gsMs: number; vsMs: number;
}): boolean {
  return o.distToTouchM > -250 && o.distToTouchM < 6200
    && Math.abs(o.acrossM) < 850
    && o.aglM < 520
    && o.gsMs > 34 && o.gsMs < 105
    && o.vsMs < 2.5;
}

export type FeedReturn = "goaround" | "abandon" | null;

/**
 * O feed real manda de volta? Arremetida/decolagem: fix fresco, fora
 * do solo, rápido e subindo (ou já alto). Abandono: fresco, no ar e
 * longe demais do comportamento assumido (desviou p/ outro lugar).
 * Fix velho ou no solo nunca devolve — o assumido completa.
 */
export function feedReturnDecision(o: {
  seenAgeSec: number; onGround: boolean; gsMs: number; vsMs: number;
  altAboveLevelM: number; distFromAssumedM: number;
}): FeedReturn {
  if (o.seenAgeSec >= 6 || o.onGround) return null;
  if (o.gsMs > 42 && ((o.vsMs > 2.2 && o.altAboveLevelM > 55)
    || (o.altAboveLevelM > 170 && o.vsMs > -1))) return "goaround";
  if (o.distFromAssumedM > 9000 && o.altAboveLevelM > 300) return "abandon";
  return null;
}

/**
 * Rejeita salto implausível de posição: o alvo do fix não pode estar
 * mais longe da posição renderizada do que a aeronave andaria no
 * intervalo entre fixes (com folga). Salto maior é truncado na
 * direção do fix — converge nos próximos polls, sem teleporte nem
 * vai-e-volta. Vale no solo (táxi) e na aproximação.
 */
export function gateFixJump(o: {
  dx: number; dz: number; dtSec: number; gsMs: number; onGround: boolean;
}): { dx: number; dz: number; gated: boolean } {
  const dt = clamp(o.dtSec, 1, 30);
  const capSpeed = o.onGround
    ? Math.max(17, o.gsMs * 1.4 + 6)
    : Math.max(95, o.gsMs * 1.45 + 15);
  const allowed = capSpeed * dt + 35;
  const d = Math.hypot(o.dx, o.dz);
  if (d <= allowed || d < 1e-6) return { dx: o.dx, dz: o.dz, gated: false };
  const k = allowed / d;
  return { dx: o.dx * k, dz: o.dz * k, gated: true };
}

/**
 * Teto de razão de giro no solo (rad/s): táxi vira devagar, corrida
 * de decolagem/rollout quase não vira. Rumo ruidoso do feed em baixa
 * velocidade não gira a aeronave feito maluca.
 */
export function groundTurnRateCap(gsMs: number): number {
  return clamp(4.5 / Math.max(gsMs, 9), 0.08, 0.5);
}
