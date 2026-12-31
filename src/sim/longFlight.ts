// Voo longo (Frente 10 — Rio→Tóquio e além): decisões puras, sem three.js,
// testadas isoladas em __tests__/longFlight.test.ts. O encaixe (render,
// terreno, motor) mora em engine.ts/terrain.ts; a matemática geográfica
// (wrap de longitude/tile, GeoFrame reancorável) mora em geo.ts.
//
// Três problemas, três mecanismos que NÃO movem a aeronave:
// 1. Antimeridiano: longitude/tile com wrap (geo.ts) — o Pacífico deixa de
//    ser uma parede de tiles inválidos e de lon > 180 rejeitada pelas APIs.
// 2. Escala: S nasce na latitude de partida; reancorar o GeoFrame quando o
//    erro de escala passa do limiar (ou a âncora fica longe demais) corrige
//    a escala ao redor sem tocar em nenhuma coordenada de mundo.
// 3. Precisão float32 da GPU: coordenadas de milhões de metros tremem
//    (ulp de ~0,5 m a 8.000 km). A origem flutuante de RENDER desloca cena
//    e câmera pelo mesmo vetor só durante o desenho — a imagem é a mesma,
//    os números que vão p/ GPU voltam a ser pequenos. A simulação (float64)
//    e o multiplayer (x/z crus) nem percebem.

import { normalizeLon } from "./geo";

/** erro de escala que dispara a reancoragem do GeoFrame (3%) */
export const REANCHOR_SCALE_ERR = 0.03;
/** distância da âncora que também dispara, mesmo com escala ok (900 km):
 *  mantém toWorld (cópia mais perto) e os tiles sempre perto da âncora */
export const REANCHOR_DIST_M = 900_000;
/** abaixo disto da origem o render é o clássico exato, sem deslocamento:
 *  voo local não muda em nada (float32 a 50 km tem ulp de ~4 mm) */
export const RENDER_SHIFT_MIN_M = 50_000;
/** grade do deslocamento de render: muda em degraus de 8.192 m, não a
 *  cada quadro (a imagem é invariante, mas degrau evita churn de matriz) */
export const RENDER_SHIFT_GRID_M = 8192;
/** raio em que aeroporto do catálogo ganha platô achatado + pista
 *  desenhada ao se aproximar (destino utilizável sem trocar de cenário) */
export const DYNAMIC_AIRPORT_RADIUS_M = 150_000;

export interface ReanchorInput {
  /** erro relativo de escala na latitude atual (GeoFrame.scaleErrorAt) */
  scaleErr: number;
  /** distância (m) da aeronave até a âncora atual do GeoFrame */
  distFromAnchorM: number;
}

/** Deve reancorar o GeoFrame agora? (escala torta OU âncora longe) */
export function shouldReanchor(o: ReanchorInput): boolean {
  if (!Number.isFinite(o.scaleErr) || !Number.isFinite(o.distFromAnchorM)) return false;
  return Math.abs(o.scaleErr) >= REANCHOR_SCALE_ERR || o.distFromAnchorM >= REANCHOR_DIST_M;
}

export interface RenderShift { x: number; z: number }

/**
 * Deslocamento da origem flutuante de render p/ a câmera em (camX, camZ):
 * zero perto da origem (clássico exato); longe, o múltiplo da grade mais
 * perto da câmera, p/ cena e câmera desenharem perto do zero da GPU.
 */
export function renderShiftFor(camX: number, camZ: number): RenderShift {
  if (!Number.isFinite(camX) || !Number.isFinite(camZ)) return { x: 0, z: 0 };
  if (Math.max(Math.abs(camX), Math.abs(camZ)) < RENDER_SHIFT_MIN_M) return { x: 0, z: 0 };
  return {
    x: Math.round(camX / RENDER_SHIFT_GRID_M) * RENDER_SHIFT_GRID_M,
    z: Math.round(camZ / RENDER_SHIFT_GRID_M) * RENDER_SHIFT_GRID_M,
  };
}

/** distância de grande círculo (m), segura no antimeridiano */
export function greatCircleM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const D2R = Math.PI / 180;
  const dLat = (bLat - aLat) * D2R;
  const dLon = normalizeLon(bLon - aLon) * D2R;
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * D2R) * Math.cos(bLat * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(s)));
}

export interface LongFlightState {
  lat: number;
  lon: number;
  /** latitude da âncora atual do GeoFrame */
  anchorLat: number;
  /** erro de escala atual (fração; 0,03 = 3%) */
  scaleErr: number;
  reanchors: number;
  /** módulo do deslocamento de render atual (m) */
  renderShiftM: number;
  /** aeroporto do catálogo mais perto, se houver */
  nearestIcao: string | null;
  nearestDistM: number | null;
}

/** resumo p/ o hint das Opções: onde você está na conta do voo longo */
export function longFlightSummary(o: LongFlightState): string {
  const lat = `${Math.abs(o.lat).toFixed(2)}°${o.lat >= 0 ? "N" : "S"}`;
  const lon = `${Math.abs(normalizeLon(o.lon)).toFixed(2)}°${normalizeLon(o.lon) >= 0 ? "E" : "W"}`;
  const errPct = (o.scaleErr * 100).toFixed(1).replace(".", ",");
  const shiftKm = Math.round(o.renderShiftM / 1000);
  const near = o.nearestIcao && o.nearestDistM !== null
    ? ` · catálogo mais perto: ${o.nearestIcao} a ${Math.round(o.nearestDistM / 1000)} km`
    : "";
  return `${lat} ${lon} · âncora geográfica a ${o.anchorLat.toFixed(1).replace(".", ",")}° ` +
    `(${o.reanchors} ${o.reanchors === 1 ? "reancoragem" : "reancoragens"} neste voo), ` +
    `erro de escala agora ${errPct}% · origem de render deslocada ${shiftKm} km${near}`;
}
