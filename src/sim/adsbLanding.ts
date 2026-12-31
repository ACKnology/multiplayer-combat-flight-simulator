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
