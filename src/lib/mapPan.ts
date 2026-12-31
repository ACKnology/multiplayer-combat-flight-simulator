// Centro e arrasto do Mapa Real (pedido/bug do Chris, 31/12/2026):
// "abrir o mapa e arrastar com o mouse move para São Paulo em vez de
// arrastar onde está".
//
// A causa: o centro inicial era fixo em São Paulo (-23.43, -46.47) e o
// modo "seguir" só atualizava um ref de desenho, nunca o centro oficial;
// ao arrastar, o pan partia do centro velho e o mapa saltava.
//
// A regra agora:
//   - ao abrir, o centro é a posição atual da aeronave (ou do voo ADS-B
//     acompanhado), nunca uma cidade fixa;
//   - o arrasto é relativo ao centro capturado no pointerdown e ao
//     deslocamento total do mouse — sem salto, onde quer que esteja.
//
// Puro e testável em node; o componente é src/components/MapView.tsx.
import { merc, unmerc } from "@/sim/geo";

export interface LatLon {
  lat: number;
  lon: number;
}

/**
 * Centro inicial do mapa ao abrir: o voo acompanhado em 3D se houver,
 * senão a própria aeronave. Sem posição conhecida (motor ainda não
 * pronto) devolve null e quem chama mantém o centro anterior.
 */
export function initialMapCenter(
  self: LatLon | null | undefined,
  followed: LatLon | null | undefined,
): LatLon | null {
  const c = followed ?? self;
  if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) return null;
  return { lat: c.lat, lon: c.lon };
}

/**
 * Pan relativo: novo centro a partir do centro capturado no início do
 * arrasto e do deslocamento total do mouse (dx, dy em px de tela).
 * Arrastar para a direita move o mapa junto com o mouse (o centro vai
 * para oeste), como em qualquer mapa. Zoom é o nível de tile (z).
 */
export function panCenter(start: LatLon, dxPx: number, dyPx: number, zoom: number): LatLon {
  const scale = 256 * 2 ** zoom; // px do mundo inteiro neste zoom
  const [mx, my] = merc(start.lat, start.lon);
  const nmx = mx - dxPx / scale;
  const nmy = Math.min(0.99, Math.max(0.01, my - dyPx / scale));
  const [lat, lon] = unmerc(nmx, nmy);
  // longitude normalizada para [-180, 180)
  return { lat, lon: ((lon + 540) % 360) - 180 };
}
