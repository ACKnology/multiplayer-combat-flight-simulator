// Head tracking da câmera do cockpit: lógica pura (sem DOM/câmera/THREE).
//
// Privacidade por desenho: o controlador no navegador extrai apenas uma
// pose geométrica anônima (guinada, arfagem, escala aparente e centro do
// rosto). Nenhuma imagem, landmark bruto ou identidade sai deste módulo,
// é gravada ou enviada. A calibração guarda só os números da pose neutra.

export interface HeadTrackingSettings {
  enabled: boolean;
  /** multiplicador do giro da cabeça (0,4–2,2) */
  sensitivity: number;
  /** 0 = resposta imediata/áspera; 1 = muito suave/lenta */
  smoothing: number;
  invertX: boolean;
  invertY: boolean;
  /** teto de guinada p/ cada lado, graus (20–80) */
  yawLimitDeg: number;
  /** teto de arfagem p/ cima/baixo, graus (15–55) */
  pitchLimitDeg: number;
  /** força da aproximação ao chegar a cabeça p/ frente (0–2) */
  zoom: number;
}

export const DEFAULT_HEAD_TRACKING_SETTINGS: HeadTrackingSettings = {
  enabled: false,
  sensitivity: 1.35,
  smoothing: 0.55,
  invertX: false,
  invertY: false,
  yawLimitDeg: 64,
  pitchLimitDeg: 43,
  zoom: 1,
};

/** Pose bruta estimada de um quadro. yaw/pitch em radianos aproximados;
 *  scale = largura aparente do rosto (fração da largura do vídeo);
 *  centerX/centerY normalizados 0..1 no quadro. */
export interface HeadPoseSample {
  yaw: number;
  pitch: number;
  scale: number;
  centerX: number;
  centerY: number;
  source: "mediapipe" | "native";
}

/** Alvo p/ a câmera do cockpit, já calibrado/limitado. */
export interface HeadTrackingTarget {
  active: boolean;
  /** rad, > 0 = olhar p/ esquerda */
  yaw: number;
  /** rad, > 0 = olhar p/ cima, < 0 = p/ baixo/painel */
  pitch: number;
  /** 0..1, aproximar do painel/vidro */
  lean: number;
  /** -1..1, deslocamento lateral pequeno do olho */
  x: number;
  /** -1..1, deslocamento vertical pequeno do olho */
  y: number;
}

export const HEAD_TRACKING_CENTER: HeadTrackingTarget = {
  active: false, yaw: 0, pitch: 0, lean: 0, x: 0, y: 0,
};

export type HeadTrackingStatusKind =
  | "off" | "needs-gesture" | "starting" | "tracking" | "searching"
  | "denied" | "unavailable" | "error" | "paused";

export interface HeadTrackingStatus {
  kind: HeadTrackingStatusKind;
  message: string;
  source?: HeadPoseSample["source"];
  yawDeg?: number;
  pitchDeg?: number;
  lean?: number;
  calibrated?: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finite = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

export function sanitizeHeadTrackingSettings(
  raw: Partial<HeadTrackingSettings> | null | undefined,
): HeadTrackingSettings {
  const d = DEFAULT_HEAD_TRACKING_SETTINGS;
  if (!raw) return { ...d };
  return {
    enabled: raw.enabled === true,
    sensitivity: clamp(finite(raw.sensitivity, d.sensitivity), 0.4, 2.2),
    smoothing: clamp(finite(raw.smoothing, d.smoothing), 0, 1),
    invertX: raw.invertX === true,
    invertY: raw.invertY === true,
    yawLimitDeg: clamp(finite(raw.yawLimitDeg, d.yawLimitDeg), 20, 80),
    pitchLimitDeg: clamp(finite(raw.pitchLimitDeg, d.pitchLimitDeg), 15, 55),
    zoom: clamp(finite(raw.zoom, d.zoom), 0, 2),
  };
}

export function sanitizeHeadPoseSample(raw: unknown): HeadPoseSample | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<HeadPoseSample>;
  const sample: HeadPoseSample = {
    yaw: finite(r.yaw, NaN),
    pitch: finite(r.pitch, NaN),
    scale: finite(r.scale, NaN),
    centerX: finite(r.centerX, NaN),
    centerY: finite(r.centerY, NaN),
    source: r.source === "native" ? "native" : "mediapipe",
  };
  if (![sample.yaw, sample.pitch, sample.scale, sample.centerX, sample.centerY].every(Number.isFinite)) return null;
  if (sample.scale <= 0.02 || sample.scale > 1.2) return null;
  return {
    ...sample,
    yaw: clamp(sample.yaw, -1.4, 1.4),
    pitch: clamp(sample.pitch, -1.2, 1.2),
    centerX: clamp(sample.centerX, -0.25, 1.25),
    centerY: clamp(sample.centerY, -0.25, 1.25),
  };
}

function deadzone(v: number, zone: number): number {
  if (Math.abs(v) <= zone) return 0;
  return v - Math.sign(v) * zone;
}

/**
 * Converte a pose bruta em alvo da câmera usando a pose neutra calibrada.
 * Chegar p/ frente aumenta a escala aparente do rosto; a partir de +3%
 * sobre o neutro o lean/zoom entra progressivamente, sem salto.
 */
export function headTrackingTarget(
  sample: HeadPoseSample,
  neutral: HeadPoseSample,
  rawSettings: Partial<HeadTrackingSettings> | null | undefined,
): HeadTrackingTarget {
  const s = sanitizeHeadTrackingSettings(rawSettings);
  const yawLimit = (s.yawLimitDeg * Math.PI) / 180;
  const pitchLimit = (s.pitchLimitDeg * Math.PI) / 180;
  const yawDelta = deadzone(sample.yaw - neutral.yaw, 0.018) * s.sensitivity * (s.invertX ? -1 : 1);
  const pitchDelta = deadzone(sample.pitch - neutral.pitch, 0.015) * s.sensitivity * (s.invertY ? -1 : 1);
  const scaleRatio = neutral.scale > 0 ? sample.scale / neutral.scale : 1;
  const lean = clamp(((scaleRatio - 1.03) / 0.42) * s.zoom, 0, 1);
  return {
    active: true,
    yaw: clamp(yawDelta, -yawLimit, yawLimit),
    pitch: clamp(pitchDelta, -pitchLimit, pitchLimit),
    lean,
    x: clamp(deadzone(sample.centerX - neutral.centerX, 0.012) * 2.4 * (s.invertX ? -1 : 1), -1, 1),
    y: clamp(deadzone(neutral.centerY - sample.centerY, 0.012) * 2.4 * (s.invertY ? -1 : 1), -1, 1),
  };
}

/** Suavização exponencial da pose bruta; smoothing alto = alpha baixo. */
export function smoothHeadPose(
  previous: HeadPoseSample | null,
  next: HeadPoseSample,
  smoothing: number,
): HeadPoseSample {
  if (!previous || previous.source !== next.source) return next;
  const alpha = clamp(0.78 - clamp(smoothing, 0, 1) * 0.58, 0.16, 0.82);
  const mix = (a: number, b: number) => a + (b - a) * alpha;
  return {
    yaw: mix(previous.yaw, next.yaw),
    pitch: mix(previous.pitch, next.pitch),
    scale: mix(previous.scale, next.scale),
    centerX: mix(previous.centerX, next.centerX),
    centerY: mix(previous.centerY, next.centerY),
    source: next.source,
  };
}

export interface FacePoint { x: number; y: number; z?: number }

/**
 * Estima pose a partir de poucos pontos geométricos do rosto.
 * Convenção da câmera frontal SEM espelho: virar a cabeça p/ a própria
 * esquerda leva o nariz p/ a direita da imagem e deve olhar p/ esquerda
 * no cockpit (yaw > 0). Olhar p/ cima sobe o nariz em relação aos olhos
 * (y da imagem diminui) e gera pitch > 0.
 */
export function estimateHeadPoseFromPoints(input: {
  nose: FacePoint;
  leftCheek: FacePoint;
  rightCheek: FacePoint;
  leftEye: FacePoint;
  rightEye: FacePoint;
  chin?: FacePoint;
  forehead?: FacePoint;
  source: HeadPoseSample["source"];
}): HeadPoseSample | null {
  const faceWidth = Math.abs(input.rightCheek.x - input.leftCheek.x);
  const eyeDistance = Math.abs(input.rightEye.x - input.leftEye.x);
  const width = Math.max(faceWidth, eyeDistance * 1.9);
  if (!(width > 0.03)) return null;
  const centerX = (input.leftCheek.x + input.rightCheek.x) / 2;
  const eyeY = (input.leftEye.y + input.rightEye.y) / 2;
  const faceHeight = input.chin && input.forehead
    ? Math.abs(input.chin.y - input.forehead.y)
    : width * 1.25;
  const centerY = input.chin && input.forehead
    ? (input.chin.y + input.forehead.y) / 2
    : eyeY + width * 0.22;
  // O nariz desloca menos que o ângulo real; o fator devolve uma
  // aproximação angular útil, depois calibrada/limitada no alvo.
  const yaw = Math.atan2((input.nose.x - centerX) * 1.65, width * 0.5);
  const pitch = Math.atan2((eyeY - input.nose.y) * 1.35, Math.max(faceHeight, width) * 0.42);
  return sanitizeHeadPoseSample({
    yaw, pitch, scale: width, centerX, centerY, source: input.source,
  });
}
