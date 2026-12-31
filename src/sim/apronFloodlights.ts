/**
 * Refletores altos do pátio (apron floodlights) — Chris, 31/12/2026:
 * uns quatro, em cima do saguão/terminal, APONTADOS PARA O PÁTIO
 * (nunca para a pista, p/ não ofuscar quem pousa), acesos à noite com
 * cones realistas iluminando o pátio. Ele verificará o Santos Dumont
 * real depois — posições são paramétricas p/ ajustar sem retrabalho.
 *
 * Coordenadas locais do aeroporto (ver world.ts): `a` ao longo da
 * pista (dir), `o` da pista para o pátio/terminal (out). Terminal
 * procedural: centro a=-90, o=160, 230×17×52 m. Pátio/estacionadas:
 * o≈0–70. Pista fica em o bem negativo.
 */

export interface FloodlightSpec {
  /** posição da cabeça do refletor (topo do mastro sobre o saguão) */
  head: { a: number; o: number; h: number };
  /** centro da poça de luz no pátio */
  target: { a: number; o: number };
  /** semi-ângulo do cone (rad) */
  angleRad: number;
  /** altura do mastro acima do teto do terminal (m) */
  mastM: number;
}

export const TERMINAL = { a: -90, o: 160, w: 230, h: 17, d: 52 } as const;

export function apronFloodlights(): FloodlightSpec[] {
  // quatro mastros espaçados sobre o teto do saguão, cada um mirando
  // um trecho do pátio à frente do terminal (o menor = mais perto da
  // pista, mas ainda no pátio, bem antes da taxiway/pista)
  const heads = [-82, -28, 28, 82];
  const targets = [-95, -32, 32, 95];
  return heads.map((da, i) => ({
    head: { a: TERMINAL.a + da, o: TERMINAL.o - 14, h: TERMINAL.h + 16 },
    target: { a: TERMINAL.a + targets[i], o: 38 },
    angleRad: 0.52,
    mastM: 16,
  }));
}

/** Direção do feixe em (a, o, h): sempre p/ o pátio e p/ baixo. */
export function floodlightAim(f: FloodlightSpec): { da: number; do: number; dh: number; distM: number } {
  const da = f.target.a - f.head.a;
  const dO = f.target.o - f.head.o;
  const dh = -f.head.h;
  return { da, do: dO, dh, distM: Math.hypot(da, dO, dh) };
}

/** Raio da poça de luz no solo p/ o cone dado. */
export function floodlightPoolRadiusM(f: FloodlightSpec): number {
  return Math.tan(f.angleRad) * floodlightAim(f).distM;
}
