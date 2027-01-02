// Câmera livre dos destroços (Chris, 02/01/2027): com o respawn
// automático DESLIGADO, após o acidente a câmera fica livre em torno
// do local — orbit (arrastar), zoom (roda/pinch) e pan (botão
// direito/meio ou Shift+arrastar) — pelo tempo que ele quiser, sem
// véu nem tela travada, até respawnar manualmente (ENTER/botão).
// Lógica pura (testável), sem three: o engine só aplica os vetores.

export interface WreckCam {
  /** ângulo ao redor do alvo (rad) */
  yaw: number;
  /** elevação da câmera sobre o alvo (rad; + = câmera acima) */
  pitch: number;
  /** distância ao alvo (m) */
  dist: number;
  /** deslocamento do ponto mirado em relação aos destroços (m) */
  pan: { x: number; y: number; z: number };
}

export const WRECK_DIST_MIN = 8;
export const WRECK_DIST_MAX = 1500;
export const WRECK_PITCH_MIN = -0.12;
export const WRECK_PITCH_MAX = 1.45;
export const WRECK_PAN_MAX = 2000;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** distância inicial: enquadra os destroços sem colar nem sumir */
export function wreckCamStart(spanM: number, yaw: number): WreckCam {
  return {
    yaw,
    pitch: 0.38,
    dist: clamp(spanM * 6, 60, 220),
    pan: { x: 0, y: 0, z: 0 },
  };
}

/** arrastar = orbitar ao redor do alvo */
export function wreckOrbit(cam: WreckCam, dx: number, dy: number): WreckCam {
  return {
    ...cam,
    yaw: cam.yaw - dx * 0.0065,
    pitch: clamp(cam.pitch + dy * 0.006, WRECK_PITCH_MIN, WRECK_PITCH_MAX),
  };
}

/** roda do mouse: deltaY > 0 afasta, < 0 aproxima */
export function wreckWheelZoom(cam: WreckCam, deltaY: number): WreckCam {
  const factor = deltaY > 0 ? 1.12 : 0.89;
  return { ...cam, dist: clamp(cam.dist * factor, WRECK_DIST_MIN, WRECK_DIST_MAX) };
}

/** pinch: dedos afastando aproxima, juntando afasta */
export function wreckPinchZoom(cam: WreckCam, prevDist: number, curDist: number): WreckCam {
  if (!(prevDist > 0) || !(curDist > 0)) return cam;
  return { ...cam, dist: clamp(cam.dist * (prevDist / curDist), WRECK_DIST_MIN, WRECK_DIST_MAX) };
}

/**
 * Pan: arrastar desloca o ponto mirado no plano da tela (right/up da
 * câmera), proporcional à distância — de longe anda mais, de perto
 * anda fino. O alvo nunca foge mais que WRECK_PAN_MAX dos destroços.
 */
export function wreckPan(
  cam: WreckCam,
  dx: number,
  dy: number,
  right: { x: number; y: number; z: number },
  up: { x: number; y: number; z: number },
): WreckCam {
  const k = cam.dist * 0.0016;
  const pan = {
    x: cam.pan.x - (right.x * dx - up.x * dy) * k,
    y: cam.pan.y - (right.y * dx - up.y * dy) * k,
    z: cam.pan.z - (right.z * dx - up.z * dy) * k,
  };
  const len = Math.hypot(pan.x, pan.y, pan.z);
  if (len > WRECK_PAN_MAX) {
    const s = WRECK_PAN_MAX / len;
    pan.x *= s; pan.y *= s; pan.z *= s;
  }
  return { ...cam, pan };
}

/** deslocamento da câmera em relação ao ponto mirado */
export function wreckCamOffset(cam: WreckCam): { x: number; y: number; z: number } {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  return {
    x: Math.sin(cam.yaw) * cp * cam.dist,
    y: sp * cam.dist,
    z: Math.cos(cam.yaw) * cp * cam.dist,
  };
}
