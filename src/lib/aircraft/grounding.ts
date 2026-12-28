/**
 * Plano/grid do Inspector e medida real.
 * A aeronave é exibida POUSADA sobre o plano (y=0): o contato (roda do trem,
 * quando identificável, senão o ponto mais baixo do modelo) encosta no plano.
 * As coordenadas de configuração (luzes/articulações) são sempre relativas ao
 * modelo (referencial do arquivo GLB), nunca ao plano — pousar/escalar a
 * exibição não desloca os pontos configurados.
 */

/** Y de contato a apoiar no plano: trem identificável perto da base, senão a base. */
export function contactY(boxMinY: number, boxSizeY: number, gearMinY: number | null): number {
  if (gearMinY !== null && Number.isFinite(gearMinY)) {
    // trem plausível: está na metade inferior do modelo (não é um nó alto
    // com nome parecido, ex.: compartimento do trem no dorso)
    if (gearMinY <= boxMinY + Math.max(0.01, boxSizeY * 0.5)) return gearMinY;
  }
  return boxMinY;
}

/** Deslocamento vertical para o contato ficar em y=0 (plano da grid). */
export function groundOffsetY(boxMinY: number, boxSizeY: number, gearMinY: number | null): number {
  return -contactY(boxMinY, boxSizeY, gearMinY) + 0; // +0 evita -0
}

/**
 * Fator de escala para a medida informada (metros reais) virar a medida do
 * modelo no mundo: ex. modelo com 1,5 m de altura e medida real de 6 m → ×4.
 * Retorna null para valores inválidos.
 */
export function scaleFactorForMeasure(currentMeters: number, targetMeters: number): number | null {
  if (!Number.isFinite(currentMeters) || !Number.isFinite(targetMeters)) return null;
  if (currentMeters <= 0 || targetMeters <= 0) return null;
  const f = targetMeters / currentMeters;
  return Number.isFinite(f) && f > 0 ? f : null;
}

export type MeasureAxis = "height" | "length" | "span";
/** Eixo da caixa do modelo: X envergadura · Y altura · Z comprimento. */
export const MEASURE_AXIS_INDEX: Record<MeasureAxis, 0 | 1 | 2> = { span: 0, height: 1, length: 2 };
