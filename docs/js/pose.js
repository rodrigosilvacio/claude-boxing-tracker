// Detecção de pose no navegador, em dois estágios (top-down):
//   1) EfficientDet-Lite0 encontra as pessoas do quadro;
//   2) MediaPipe Pose Landmarker estima a pose em cada recorte (uma pessoa por vez).
// O detector multi-pessoa nativo do MediaPipe perde muitos corpos; recortar resolve isso.
// Biblioteca e modelos são servidos pelo próprio site (nada é enviado para fora).
import { FilesetResolver, ObjectDetector, PoseLandmarker } from "../vendor/mediapipe/vision_bundle.mjs?v=202612120230";

// MediaPipe (33 pontos BlazePose) -> COCO (17 pontos, usado pelo detector de golpes).
const COCO_FROM_BLAZE = [0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const MAX_PEOPLE = 3;    // candidatos por quadro (os dois lutadores + folga para árbitro/plateia)
const CROP_MARGIN = 0.18; // margem ao redor da caixa da pessoa

const base = new URL("../", import.meta.url);
const asset = (p) => new URL(p, base).href;

async function withFallback(create) {
  try {
    return await create("GPU");
  } catch (err) {
    console.warn("GPU indisponível, usando CPU:", err);
    return create("CPU");
  }
}

export async function createPoseDetector(model = "lite") {
  const fileset = await FilesetResolver.forVisionTasks(asset("vendor/mediapipe/wasm"));
  const people = await withFallback((delegate) => ObjectDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: asset("models/efficientdet_lite0.tflite"), delegate },
    runningMode: "VIDEO", categoryAllowlist: ["person"], scoreThreshold: 0.25, maxResults: 6,
  }));
  const pose = await withFallback((delegate) => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: asset(`models/pose_landmarker_${model}.task`), delegate },
    runningMode: "IMAGE", numPoses: 1, minPoseDetectionConfidence: 0.3, minPosePresenceConfidence: 0.3,
  }));
  const canvas = document.createElement("canvas");
  return {
    people, pose, canvas,
    close() { people.close(); pose.close(); },
  };
}

/** Modo câmera: uma pessoa, tempo real, com pontos 3D (worldLandmarks). */
export async function createCameraLandmarker(model = "lite") {
  const fileset = await FilesetResolver.forVisionTasks(asset("vendor/mediapipe/wasm"));
  return withFallback((delegate) => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: asset(`models/pose_landmarker_${model}.task`), delegate },
    runningMode: "VIDEO", numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  }));
}

export { COCO_FROM_BLAZE };

function poseFromLandmarks(landmarks, ox, oy, w, h, frameW, frameH) {
  const xy = COCO_FROM_BLAZE.map((i) => [ox + landmarks[i].x * w, oy + landmarks[i].y * h]);
  const conf = COCO_FROM_BLAZE.map((i) => landmarks[i].visibility ?? 1);
  const visible = xy.filter((_, k) => conf[k] >= 0.3);
  if (visible.length < 5) return null;
  const xs = visible.map((p) => p[0]), ys = visible.map((p) => p[1]);
  const m = 0.04 * frameH;
  const bbox = [
    Math.max(0, Math.min(...xs) - m), Math.max(0, Math.min(...ys) - m),
    Math.min(frameW, Math.max(...xs) + m), Math.min(frameH, Math.max(...ys) + m),
  ];
  return { xy, conf, bbox };
}

/** Detecta pessoas e estima a pose de cada uma. Retorna [{xy, conf, bbox}] em pixels, maiores primeiro. */
export function detectPoses(detector, video, timestampMs) {
  const W = video.videoWidth, H = video.videoHeight;
  const found = detector.people.detectForVideo(video, timestampMs).detections
    .map((d) => d.boundingBox)
    .sort((a, b) => b.width * b.height - a.width * a.height)
    .slice(0, MAX_PEOPLE);
  const poses = [];
  const ctx = detector.canvas.getContext("2d", { willReadFrequently: true });
  for (const box of found) {
    // Recorte QUADRADO centrado na pessoa: o modelo de pose foi treinado com entradas quadradas.
    // Partes fora do quadro ficam pretas; as coordenadas voltam para o quadro original.
    const side = Math.round(Math.max(box.width, box.height) * (1 + 2 * CROP_MARGIN));
    if (side < 32) continue;
    const cx = box.originX + box.width / 2, cy = box.originY + box.height / 2;
    const sx = Math.round(cx - side / 2), sy = Math.round(cy - side / 2);
    const vx0 = Math.max(0, sx), vy0 = Math.max(0, sy);
    const vx1 = Math.min(W, sx + side), vy1 = Math.min(H, sy + side);
    detector.canvas.width = detector.canvas.height = side;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, side, side);
    ctx.drawImage(video, vx0, vy0, vx1 - vx0, vy1 - vy0, vx0 - sx, vy0 - sy, vx1 - vx0, vy1 - vy0);
    const result = detector.pose.detect(detector.canvas);
    if (!result.landmarks?.length) continue;
    const p = poseFromLandmarks(result.landmarks[0], sx, sy, side, side, W, H);
    if (p) poses.push(p);
  }
  const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);
  poses.sort((a, b) => area(b.bbox) - area(a.bbox));
  // O detector pode devolver duas caixas para a mesma pessoa: descarta poses quase sobrepostas.
  return poses.filter((p, i) => poses.slice(0, i).every((q) => iou(p.bbox, q.bbox) < 0.6));
}

function iou(a, b) {
  const ix = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const inter = ix * iy;
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return union > 0 ? inter / union : 0;
}

function seek(video, t) {
  return new Promise((resolve, reject) => {
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error("Falha ao posicionar o vídeo")); };
    const cleanup = () => { video.removeEventListener("seeked", done); video.removeEventListener("error", fail); };
    video.addEventListener("seeked", done, { once: true });
    video.addEventListener("error", fail, { once: true });
    video.currentTime = t;
  });
}

/**
 * Percorre o vídeo em `fps` fixo (determinístico, independe da velocidade da máquina).
 * onFrame(i, t, poses) para cada quadro; onProgress(fração) para a barra de progresso.
 */
export async function analyzeVideo(video, detector, { fps, onFrame, onProgress, signal }) {
  const total = Math.max(1, Math.floor(video.duration * fps));
  for (let i = 0; i < total; i++) {
    if (signal?.aborted) throw new DOMException("Análise cancelada", "AbortError");
    const t = i / fps;
    await seek(video, t);
    onFrame(i, t, detectPoses(detector, video, Math.round(t * 1000) + 1));
    if (i % 3 === 0) {
      onProgress?.((i + 1) / total);
      await new Promise((r) => setTimeout(r, 0)); // deixa a interface respirar
    }
  }
  onProgress?.(1);
}
