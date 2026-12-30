// Cor do trajeto por altitude, estilo Flightradar24 (pedido do Chris):
// baixo quente (vermelho/laranja) -> amarelo/verde -> azul -> roxo -> branco no topo.
export const ALT_COLOR_STOPS: { ft: number; rgb: [number, number, number] }[] = [
  { ft: 0, rgb: [239, 68, 68] }, // vermelho
  { ft: 2000, rgb: [249, 115, 22] }, // laranja
  { ft: 5000, rgb: [234, 179, 8] }, // amarelo
  { ft: 10000, rgb: [34, 197, 94] }, // verde
  { ft: 18000, rgb: [14, 165, 233] }, // azul-céu
  { ft: 26000, rgb: [59, 90, 246] }, // azul
  { ft: 34000, rgb: [168, 85, 247] }, // roxo
  { ft: 43000, rgb: [240, 171, 252] }, // lilás claro
  { ft: 52000, rgb: [255, 255, 255] }, // branco
];

export function altColor(altFt: number, alpha = 1): string {
  const a = Number.isFinite(altFt) ? Math.max(0, altFt) : 0;
  const stops = ALT_COLOR_STOPS;
  let i = 0;
  while (i < stops.length - 2 && a > stops[i + 1].ft) i++;
  const lo = stops[i], hi = stops[i + 1];
  const f = hi.ft > lo.ft ? Math.min(1, Math.max(0, (a - lo.ft) / (hi.ft - lo.ft))) : 0;
  const r = Math.round(lo.rgb[0] + (hi.rgb[0] - lo.rgb[0]) * f);
  const g = Math.round(lo.rgb[1] + (hi.rgb[1] - lo.rgb[1]) * f);
  const b = Math.round(lo.rgb[2] + (hi.rgb[2] - lo.rgb[2]) * f);
  return alpha >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`;
}

export const ALT_LEGEND = "0 · 5k · 10k · 18k · 26k · 34k · 43k+ ft";
export const ALT_GRADIENT_CSS =
  "linear-gradient(90deg," +
  ALT_COLOR_STOPS.map((s) => `rgb(${s.rgb.join(",")}) ${Math.round((s.ft / 52000) * 100)}%`).join(",") +
  ")";
