// Gestos touch da câmera externa (pedido do Chris, 31/12/2026): no
// celular não dava p/ rotacionar ao redor da aeronave nem dar zoom —
// o arrasto só ouvia mousemove. Lógica pura do gesto (testável):
// 1 dedo arrastando = orbita (yaw/pitch); 2 dedos = pinch aproxima/
// afasta (distMul) e o ponto médio também orbita.

export interface CamOrbit { yaw: number; pitch: number; distMul: number }

export const CAM_PITCH_MIN = -0.7;
export const CAM_PITCH_MAX = 1.42;
export const CAM_DIST_MIN = 0.3;
export const CAM_DIST_MAX = 5.5;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** arrasto de um dedo (ou mouse): dx/dy em px viram yaw/pitch */
export function orbitDrag(cam: CamOrbit, dx: number, dy: number): CamOrbit {
  return {
    yaw: cam.yaw - dx * 0.0065,
    pitch: clamp(cam.pitch + dy * 0.006, CAM_PITCH_MIN, CAM_PITCH_MAX),
    distMul: cam.distMul,
  };
}

/**
 * Pinch: dedos afastando (dist atual > anterior) aproxima a câmera
 * (distMul menor); juntando afasta. Proporcional à razão das distâncias.
 */
export function pinchZoom(cam: CamOrbit, prevDist: number, curDist: number): CamOrbit {
  if (!(prevDist > 0) || !(curDist > 0)) return cam;
  return { ...cam, distMul: clamp(cam.distMul * (prevDist / curDist), CAM_DIST_MIN, CAM_DIST_MAX) };
}

/** distância entre dois toques */
export function touchDist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
