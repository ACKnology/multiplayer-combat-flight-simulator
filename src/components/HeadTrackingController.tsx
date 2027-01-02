"use client";

import { useEffect, useRef } from "react";
import {
  HEAD_TRACKING_CENTER,
  estimateHeadPoseFromPoints,
  headTrackingTarget,
  sanitizeHeadPoseSample,
  smoothHeadPose,
  type HeadPoseSample,
  type HeadTrackingSettings,
  type HeadTrackingStatus,
  type HeadTrackingTarget,
} from "@/sim/headTracking";

// MediaPipe Tasks Vision + Face Landmarker (Google, Apache-2.0), carregados
// só quando o Chris habilita o recurso. Bundle JS ~152 KB, runtime WASM
// ~9,5 MB e modelo float16 ~3,76 MB (cache do navegador depois da 1ª vez).
// Tudo roda localmente: nenhum quadro sai do aparelho.
const MEDIAPIPE_VERSION = "0.10.14";
const MEDIAPIPE_BUNDLE_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/vision_bundle.mjs`;
const MEDIAPIPE_WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const MEDIAPIPE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const CALIBRATION_KEY = "sbvs-head-tracking-calibration-v1";

interface FaceLandmarkerLike {
  detectForVideo: (video: HTMLVideoElement, timestampMs: number) => {
    faceLandmarks?: Array<Array<{ x: number; y: number; z?: number }>>;
  };
  close?: () => void;
}

interface MediaPipeModule {
  FilesetResolver: {
    forVisionTasks: (wasmUrl: string) => Promise<unknown>;
  };
  FaceLandmarker: {
    createFromOptions: (vision: unknown, options: unknown) => Promise<FaceLandmarkerLike>;
  };
}

interface NativeDetectedFace {
  boundingBox: { x: number; y: number; width: number; height: number };
  landmarks?: Array<{
    type?: string;
    locations?: Array<{ x: number; y: number }>;
  }>;
}

interface NativeFaceDetectorLike {
  detect: (source: HTMLVideoElement) => Promise<NativeDetectedFace[]>;
}

type NativeFaceDetectorCtor = new (options?: {
  fastMode?: boolean;
  maxDetectedFaces?: number;
}) => NativeFaceDetectorLike;

interface Props {
  settings: HeadTrackingSettings;
  /** gesto explícito do usuário nesta sessão (ligar/ativar/calibrar) */
  armed: boolean;
  /** incrementa a cada clique em calibrar/centrar */
  calibrateNonce: number;
  onPose: (target: HeadTrackingTarget) => void;
  onStatus: (status: HeadTrackingStatus) => void;
}

function loadCalibration(): HeadPoseSample | null {
  try {
    return sanitizeHeadPoseSample(JSON.parse(localStorage.getItem(CALIBRATION_KEY) ?? "null"));
  } catch {
    return null;
  }
}

function saveCalibration(sample: HeadPoseSample) {
  try {
    localStorage.setItem(CALIBRATION_KEY, JSON.stringify(sample));
  } catch {
    /* storage bloqueado: calibração vale só nesta sessão */
  }
}

function mediaPipeSample(result: ReturnType<FaceLandmarkerLike["detectForVideo"]>): HeadPoseSample | null {
  const p = result.faceLandmarks?.[0];
  if (!p || p.length < 455) return null;
  return estimateHeadPoseFromPoints({
    nose: p[1],
    leftCheek: p[234],
    rightCheek: p[454],
    leftEye: p[33],
    rightEye: p[263],
    forehead: p[10],
    chin: p[152],
    source: "mediapipe",
  });
}

function nativeSample(face: NativeDetectedFace, video: HTMLVideoElement): HeadPoseSample | null {
  const w = Math.max(1, video.videoWidth);
  const h = Math.max(1, video.videoHeight);
  const box = face.boundingBox;
  const centerX = (box.x + box.width / 2) / w;
  const centerY = (box.y + box.height / 2) / h;
  const scale = box.width / w;
  const points = new Map<string, { x: number; y: number }>();
  for (const landmark of face.landmarks ?? []) {
    const loc = landmark.locations?.[0];
    if (landmark.type && loc) points.set(landmark.type, { x: loc.x / w, y: loc.y / h });
  }
  const nose = points.get("nose");
  const eyes = [...points.entries()]
    .filter(([type]) => type === "eye")
    .map(([, point]) => point)
    .sort((a, b) => a.x - b.x);
  if (nose && eyes.length >= 2) {
    return estimateHeadPoseFromPoints({
      nose,
      leftCheek: { x: box.x / w, y: nose.y },
      rightCheek: { x: (box.x + box.width) / w, y: nose.y },
      leftEye: eyes[0],
      rightEye: eyes[eyes.length - 1],
      forehead: { x: centerX, y: box.y / h },
      chin: { x: centerX, y: (box.y + box.height) / h },
      source: "native",
    });
  }
  // Sem landmarks: deslocamento do centro vira direção do olhar. É uma
  // reserva grosseira, mas mantém o recurso utilizável onde a API nativa
  // só devolve a caixa do rosto.
  return sanitizeHeadPoseSample({
    yaw: (0.5 - centerX) * 1.35,
    pitch: (0.5 - centerY) * 1.35,
    scale,
    centerX,
    centerY,
    source: "native",
  });
}

export default function HeadTrackingController({
  settings, armed, calibrateNonce, onPose, onStatus,
}: Props) {
  const settingsRef = useRef(settings);
  const onPoseRef = useRef(onPose);
  const onStatusRef = useRef(onStatus);
  useEffect(() => {
    settingsRef.current = settings;
    onPoseRef.current = onPose;
    onStatusRef.current = onStatus;
  }, [settings, onPose, onStatus]);
  const calibrateRef = useRef<(() => void) | null>(null);
  const consumedCalibrateNonce = useRef(calibrateNonce);

  useEffect(() => {
    if (calibrateNonce !== consumedCalibrateNonce.current && calibrateRef.current) {
      consumedCalibrateNonce.current = calibrateNonce;
      calibrateRef.current();
    }
  }, [calibrateNonce]);

  useEffect(() => {
    if (!settings.enabled) {
      onPoseRef.current(HEAD_TRACKING_CENTER);
      onStatusRef.current({ kind: "off", message: "Head tracking desligado." });
      return;
    }

    let cancelled = false;
    let raf = 0;
    let stream: MediaStream | null = null;
    let video: HTMLVideoElement | null = null;
    let landmarker: FaceLandmarkerLike | null = null;
    let nativeDetector: NativeFaceDetectorLike | null = null;
    let source: HeadPoseSample["source"] | null = null;
    let neutral = loadCalibration();
    let smoothed: HeadPoseSample | null = null;
    let lastSampleAt = 0;
    let lastDetectAt = 0;
    let lastStatusAt = 0;
    let statusKind: HeadTrackingStatus["kind"] | "" = "";
    let pendingCalibration = calibrateNonce !== consumedCalibrateNonce.current;
    let pausedByVisibility = false;
    let starting = false;

    const emitStatus = (status: HeadTrackingStatus, force = false) => {
      const now = performance.now();
      if (!force && status.kind === statusKind && now - lastStatusAt < 500) return;
      statusKind = status.kind;
      lastStatusAt = now;
      onStatusRef.current(status);
    };

    const stopStream = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      landmarker?.close?.();
      landmarker = null;
      nativeDetector = null;
      source = null;
      smoothed = null;
      if (video) {
        video.pause();
        video.srcObject = null;
        video.remove();
        video = null;
      }
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      onPoseRef.current(HEAD_TRACKING_CENTER);
    };

    calibrateRef.current = () => {
      if (smoothed) {
        neutral = smoothed;
        saveCalibration(neutral);
        emitStatus({
          kind: "tracking",
          message: "Calibrado: esta posição é o centro.",
          source: neutral.source,
          calibrated: true,
        }, true);
      } else {
        pendingCalibration = true;
        emitStatus({
          kind: "searching",
          message: "Olhe para o centro da tela; calibro assim que encontrar o rosto.",
          calibrated: Boolean(neutral),
        }, true);
      }
    };

    const acceptSample = (raw: HeadPoseSample | null) => {
      const now = performance.now();
      if (!raw) {
        if (lastSampleAt && now - lastSampleAt > 400) {
          onPoseRef.current(HEAD_TRACKING_CENTER);
          emitStatus({
            kind: "searching",
            message: "Procurando o rosto… a câmera do cockpit volta ao centro.",
            source: source ?? undefined,
            calibrated: Boolean(neutral),
          });
        }
        return;
      }
      lastSampleAt = now;
      smoothed = smoothHeadPose(smoothed, raw, settingsRef.current.smoothing);
      if (!neutral || neutral.source !== smoothed.source || pendingCalibration) {
        neutral = smoothed;
        pendingCalibration = false;
        consumedCalibrateNonce.current = calibrateNonce;
        saveCalibration(neutral);
      }
      const target = headTrackingTarget(smoothed, neutral, settingsRef.current);
      onPoseRef.current(target);
      emitStatus({
        kind: "tracking",
        message: source === "native"
          ? "Rastreando localmente (detector nativo do navegador)."
          : "Rastreando localmente (MediaPipe, sem enviar imagem).",
        source: source ?? undefined,
        yawDeg: Math.round((target.yaw * 180) / Math.PI),
        pitchDeg: Math.round((target.pitch * 180) / Math.PI),
        lean: target.lean,
        calibrated: true,
      });
    };

    const loop = async () => {
      if (cancelled || !video || document.hidden) return;
      raf = requestAnimationFrame(() => void loop());
      const now = performance.now();
      const coarse = window.matchMedia?.("(pointer: coarse)").matches || window.innerWidth < 760;
      const interval = coarse ? 90 : 66; // ~11–15 detecções/s
      if (now - lastDetectAt < interval || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      lastDetectAt = now;
      try {
        if (landmarker) {
          acceptSample(mediaPipeSample(landmarker.detectForVideo(video, now)));
        } else if (nativeDetector) {
          const faces = await nativeDetector.detect(video);
          if (!cancelled && video) acceptSample(faces[0] ? nativeSample(faces[0], video) : null);
        }
      } catch {
        // Um quadro ruim não derruba o voo; o próximo tenta de novo.
        acceptSample(null);
      }
    };

    const loadMediaPipe = async (): Promise<FaceLandmarkerLike> => {
      const mod = await import(/* webpackIgnore: true */ MEDIAPIPE_BUNDLE_URL) as MediaPipeModule;
      const vision = await mod.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
      const options = (delegate: "GPU" | "CPU") => ({
        baseOptions: { modelAssetPath: MEDIAPIPE_MODEL_URL, delegate },
        runningMode: "VIDEO",
        numFaces: 1,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false,
      });
      try {
        return await mod.FaceLandmarker.createFromOptions(vision, options("GPU"));
      } catch {
        return mod.FaceLandmarker.createFromOptions(vision, options("CPU"));
      }
    };

    const start = async () => {
      if (starting || stream || cancelled) return;
      starting = true;
      emitStatus({ kind: "starting", message: "Abrindo a câmera frontal…" }, true);
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          emitStatus({
            kind: "unavailable",
            message: "Este navegador não oferece câmera para a página. O voo continua normal.",
          }, true);
          return;
        }
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: "user",
            width: { ideal: 320, max: 640 },
            height: { ideal: 240, max: 480 },
            frameRate: { ideal: 15, max: 24 },
          },
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          stream = null;
          return;
        }
        video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.autoplay = true;
        video.setAttribute("aria-hidden", "true");
        video.style.display = "none";
        video.srcObject = stream;
        document.body.appendChild(video);
        await video.play();

        emitStatus({ kind: "starting", message: "Carregando o rastreador local…" }, true);
        try {
          landmarker = await loadMediaPipe();
          source = "mediapipe";
        } catch {
          const Ctor = (window as unknown as { FaceDetector?: NativeFaceDetectorCtor }).FaceDetector;
          if (!Ctor) throw new Error("mediapipe-unavailable");
          nativeDetector = new Ctor({ fastMode: true, maxDetectedFaces: 1 });
          // A API nativa pode existir sem suporte real da plataforma.
          await nativeDetector.detect(video);
          source = "native";
        }
        if (cancelled) {
          stopStream();
          return;
        }
        lastSampleAt = performance.now();
        emitStatus({
          kind: "searching",
          message: "Olhe para o centro da tela para calibrar.",
          source,
          calibrated: Boolean(neutral),
        }, true);
        raf = requestAnimationFrame(() => void loop());
      } catch (error) {
        stopStream();
        const name = error instanceof DOMException ? error.name : "";
        if (name === "NotAllowedError" || name === "SecurityError") {
          emitStatus({
            kind: "denied",
            message: "Permissão de câmera negada. Libere a câmera do site ou desligue o head tracking; o voo continua normal.",
          }, true);
        } else if (name === "NotFoundError" || name === "OverconstrainedError") {
          emitStatus({
            kind: "unavailable",
            message: "Nenhuma câmera frontal utilizável foi encontrada. O voo continua normal.",
          }, true);
        } else {
          emitStatus({
            kind: "error",
            message: "Não consegui iniciar o rastreador local (modelo/rede/navegador). O voo continua normal; tente ligar de novo.",
          }, true);
        }
      } finally {
        starting = false;
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (stream) {
          pausedByVisibility = true;
          stopStream();
          emitStatus({ kind: "paused", message: "Head tracking pausado e câmera desligada com a aba oculta." }, true);
        }
      } else if (pausedByVisibility) {
        pausedByVisibility = false;
        void start();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    if (armed) {
      void start();
    } else {
      // Opção persistida ligada de outra sessão: só retoma sozinho se a
      // permissão já estiver concedida; se o navegador ainda fosse
      // perguntar, espera um gesto explícito nas Opções.
      void (async () => {
        let granted = false;
        try {
          const permission = await navigator.permissions?.query({ name: "camera" as PermissionName });
          granted = permission?.state === "granted";
        } catch {
          granted = false;
        }
        if (cancelled) return;
        if (granted) void start();
        else {
          emitStatus({
            kind: "needs-gesture",
            message: "Head tracking ligado nas opções. Toque em ATIVAR CÂMERA para autorizar nesta sessão.",
          }, true);
        }
      })();
    }

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      if (calibrateRef.current) calibrateRef.current = null;
      stopStream();
    };
    // calibrateNonce fica fora: calibrar não pode reiniciar a câmera;
    // o efeito acima consome o clique enquanto o rastreador está vivo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.enabled, armed]);

  return null;
}
