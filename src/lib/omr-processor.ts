/**
 * OMR Processor — Optical Mark Recognition pipeline for folha de respostas v2.0
 *
 * Pipeline:
 * 1. Load image onto a canvas
 * 2. Detect QR code (jsQR) → extract exam ID + card version
 * 3. Load OpenCV.js → convert to grayscale + threshold
 * 4. Find 4 L-shaped corner markers via contour detection
 * 5. Perspective-correct to a canonical A4 layout
 * 6. For each bubble region: measure fill ratio (batched single getImageData)
 * 7. Classify each question: filled, blank, double, doubtful
 *
 * Performance:
 * - Per-stage timing via onProgress callback
 * - yieldToUI() between stages so browser can paint
 * - detectBubbles does ONE getImageData for the whole grid region instead
 *   of one call per bubble (50+ calls → 1 call)
 *
 * Limitations:
 * - OMR is NOT yet validated with real filled cards. This is an MVP pipeline.
 * - OpenCV.js is loaded dynamically (~8MB WASM) on first use.
 * - Requires reasonable photo quality (even lighting, mostly upright).
 */

import jsQR from 'jsqr';
import { parseExamQrPayloadDetailed } from '@/lib/exam-qr';
import {
  OMR_LAYOUTS,
  OMR_ACCEPTED_VERSIONS,
  omrVariantFromVersion,
  type OmrSheetVariant,
  type OmrVariantMode,
} from '@/lib/omr-layout';

// ─── Types ───────────────────────────────────────────────────────────────────

export type BubbleStatus = 'filled' | 'blank' | 'double' | 'doubtful';

export type OmrAnswer = {
  questionNumber: number;
  selectedLabel: string | null;
  status: BubbleStatus;
  confidence: number;
  fillRatios: Record<string, number>;
  /** Centros refinados das bolhas (frações da imagem corrigida), para a
   * imagem anotada cair sobre as bolhas reais, não na geometria nominal. */
  bubblePositions?: Record<string, { x: number; y: number }>;
};

export type CornerMarkers = {
  tl: { x: number; y: number };
  tr: { x: number; y: number };
  bl: { x: number; y: number };
  br: { x: number; y: number };
} | null;

export type ProcessingStep =
  | 'loading'
  | 'qr'
  | 'opencv_load'
  | 'corners'
  | 'perspective'
  | 'bubbles'
  | 'annotation'
  | 'done';

export type ShouldCancel = () => boolean;

export type ProgressUpdate = {
  step: ProcessingStep;
  label: string;
  elapsedMs: number;
};

export type ProgressCallback = (update: ProgressUpdate) => void;

export type OmrResult = {
  success: boolean;
  qrPayload: string | null;
  examId: string | null;
  cardVersion: string | null;
  /** Variante da folha usada na leitura ('oficial' v2.0 ou 'celular' v3.0). */
  sheetVariant: OmrSheetVariant | null;
  cornerMarkers: CornerMarkers;
  /** Método/qualidade do alinhamento (moldura do quadro v3.1, marcadores, nenhum). */
  alignment?: { method: string; quality: number | null } | null;
  answers: OmrAnswer[];
  annotatedCanvas: HTMLCanvasElement | null;
  error: string | null;
  warnings: string[];
  timings?: Record<string, number>;
};

export type GabaritoAnswer = {
  questionNumber: number;
  correctLabel: string;
  score: number;
};

export type CorrectionResult = {
  answers: Array<{
    questionNumber: number;
    selectedLabel: string | null;
    correctLabel: string;
    status: BubbleStatus;
    isCorrect: boolean;
    score: number;
    earnedScore: number;
    confidence: number;
  }>;
  correctCount: number;
  wrongCount: number;
  blankCount: number;
  doubleCount: number;
  doubtfulCount: number;
  totalScore: number;
  maxScore: number;
};

// ─── UI yield helper ──────────────────────────────────────────────────────────

function yieldToUI(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// ─── OpenCV.js dynamic loader ────────────────────────────────────────────────

declare global {
  interface Window {
    cv?: unknown;
  }
}

const OPENCV_URL = 'https://docs.opencv.org/4.x/opencv.js';
const OPENCV_TIMEOUT_MS = 15000;

let cvLoadingPromise: Promise<{ module: CvModule }> | null = null;

// Check if OpenCV.js runtime is fully initialized by creating + deleting a test Mat.
// `cv.Mat` can exist as a function before WASM is ready, but `new cv.Mat()` throws
// until the runtime is ready. This is the only reliable readiness check.
function isCvReady(cv: Record<string, unknown>): boolean {
  if (typeof cv.Mat !== 'function') return false;
  try {
    const testMat = new (cv as unknown as { Mat: new () => unknown }).Mat();
    (testMat as unknown as { delete: () => void }).delete();
    return true;
  } catch {
    return false;
  }
}

// NEVER resolve a Promise with the raw cv Module object: Emscripten's Module
// is a thenable (it defines `.then` for onRuntimeInitialized). Resolving a
// promise with it makes the promise machinery call cv.then(resolve), which
// calls resolve(cv) again — an infinite microtask loop: the pipeline stalls
// forever (and the page eventually OOM-crashes). Verified 2026-12-07:
// `Promise.resolve(cv)` and `await cv` never settle, while a plain wrapper
// object settles immediately. So loadOpenCV resolves with { module } and
// callers unwrap it AFTER the await — never return the raw Module from an
// async function either (same assimilation trap).
function loadOpenCV(): Promise<{ module: CvModule }> {
  const cv = window.cv as Record<string, unknown> | undefined;
  if (cv && typeof cv === 'object' && isCvReady(cv)) {
    return Promise.resolve({ module: cv as CvModule });
  }

  if (cvLoadingPromise) return cvLoadingPromise;

  cvLoadingPromise = new Promise((resolve, reject) => {
    let settled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (pollTimer) clearTimeout(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
    };

    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      cvLoadingPromise = null;
      reject(new Error(msg));
    };

    const succeed = (cvObj: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ module: cvObj as CvModule });
    };

    // 15-second timeout — prevents indefinite hang if WASM never initializes
    timeoutTimer = setTimeout(() => {
      fail(`OpenCV.js não inicializou em ${OPENCV_TIMEOUT_MS / 1000}s. Verifique a conexão de internet ou tente novamente.`);
    }, OPENCV_TIMEOUT_MS);

    // Poll for WASM readiness after script loads. cv.Mat may exist as a function
    // before the WASM runtime is fully ready; we verify by creating a test Mat.
    const checkReady = () => {
      const cvObj = window.cv as Record<string, unknown> | undefined;
      if (cvObj && typeof cvObj.Mat === 'function') {
        if (isCvReady(cvObj)) {
          succeed(cvObj);
          return;
        }
        // Script loaded but WASM still initializing — keep polling
        pollTimer = setTimeout(checkReady, 100);
      } else {
        pollTimer = setTimeout(checkReady, 100);
      }
    };

    const existing = document.querySelector('script[data-opencv]') as HTMLScriptElement | null;
    if (existing) {
      // Script tag already exists from a prior attempt. If it already loaded,
      // the 'load' event won't fire again — so start polling immediately.
      // If it hasn't loaded yet, add listeners as fallback.
      const cvObj = window.cv as Record<string, unknown> | undefined;
      if (cvObj && typeof cvObj.Mat === 'function') {
        // Script already loaded, just need to wait for WASM
        checkReady();
      } else {
        existing.addEventListener('load', () => checkReady());
        existing.addEventListener('error', () => fail('Falha ao baixar OpenCV.js. Verifique a conexão de internet.'));
      }
      return;
    }

    const script = document.createElement('script');
    script.src = OPENCV_URL;
    script.async = true;
    script.setAttribute('data-opencv', 'true');
    script.onload = () => checkReady();
    script.onerror = () => fail('Falha ao baixar OpenCV.js. Verifique a conexão de internet.');
    document.head.appendChild(script);
  });

  // On failure, clear the cache so retry is possible
  cvLoadingPromise.catch(() => {
    cvLoadingPromise = null;
  });

  return cvLoadingPromise;
}

// ─── QR Code detection ───────────────────────────────────────────────────────

function parseQRPayload(payload: string): { payload: string; examId: string | null; version: string | null } {
  // Formato curto OP3:/OP2:<base32> e formato antigo ODONTOPROVAS|exam=...|v=...
  const { examId, version } = parseExamQrPayloadDetailed(payload);
  return { payload, examId, version };
}

function enhanceImageForQR(imageData: ImageData): ImageData | null {
  try {
    const w = imageData.width, h = imageData.height;
    const enhanced = new ImageData(w, h);
    const data = imageData.data;
    const out = enhanced.data;
    let min = 255, max = 0;
    for (let i = 0; i < data.length; i += 4) {
      const gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      if (gray < min) min = gray;
      if (gray > max) max = gray;
    }
    if (max <= min) return null;
    const range = max - min;
    for (let i = 0; i < data.length; i += 4) {
      const gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      const stretched = Math.round(((gray - min) / range) * 255);
      out[i] = stretched; out[i + 1] = stretched; out[i + 2] = stretched; out[i + 3] = 255;
    }
    return enhanced;
  } catch { return null; }
}

function binarizeForQR(imageData: ImageData, threshold: number): ImageData | null {
  try {
    const w = imageData.width, h = imageData.height;
    const binarized = new ImageData(w, h);
    const data = imageData.data;
    const out = binarized.data;
    for (let i = 0; i < data.length; i += 4) {
      const gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      const val = gray < threshold ? 0 : 255;
      out[i] = val; out[i + 1] = val; out[i + 2] = val; out[i + 3] = 255;
    }
    return binarized;
  } catch { return null; }
}

function blurImage(imageData: ImageData): ImageData | null {
  // 3x3 box blur (grayscale) — kills screen moiré / sensor noise before QR
  // decoding. A photo of a notebook screen carries a high-frequency
  // interference pattern that destroys QR modules.
  try {
    const w = imageData.width, h = imageData.height;
    const blurred = new ImageData(w, h);
    const data = imageData.data, out = blurred.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const i = (yy * w + xx) * 4;
            sum += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
            n++;
          }
        }
        const g = Math.round(sum / n);
        const o = (y * w + x) * 4;
        out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = 255;
      }
    }
    return blurred;
  } catch { return null; }
}

function upscaleImage(imageData: ImageData, factor: number): ImageData | null {
  try {
    const w = imageData.width, h = imageData.height;
    const newW = Math.round(w * factor), newH = Math.round(h * factor);
    const upscaled = new ImageData(newW, newH);
    const data = imageData.data, out = upscaled.data;
    for (let y = 0; y < newH; y++) {
      const sy = Math.min(h - 1, Math.floor(y / factor));
      for (let x = 0; x < newW; x++) {
        const sx = Math.min(w - 1, Math.floor(x / factor));
        const srcIdx = (sy * w + sx) * 4;
        const dstIdx = (y * newW + x) * 4;
        out[dstIdx] = data[srcIdx];
        out[dstIdx + 1] = data[srcIdx + 1];
        out[dstIdx + 2] = data[srcIdx + 2];
        out[dstIdx + 3] = 255;
      }
    }
    return upscaled;
  } catch { return null; }
}

function detectQR(canvas: HTMLCanvasElement): { payload: string | null; examId: string | null; version: string | null } {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { payload: null, examId: null, version: null };

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

  // Attempt 0: recorte da região do QR (canto superior direito do
  // cabeçalho: borda direita a 17,9mm, topo a 22mm, até 34mm de lado),
  // ampliado 2x/3x — o jsQR resolve muito melhor o QR isolado e maior
  // do que na folha inteira, principalmente em quadro de vídeo.
  {
    const mm = canvas.width / 210;
    const cx = Math.max(0, Math.round(canvas.width - (17.9 + 34 + 14) * mm));
    const cw = canvas.width - cx;
    const ch = Math.min(canvas.height, Math.round((22 + 34 + 14) * mm));
    if (cw > 40 && ch > 40) {
      const crop = ctx.getImageData(cx, 0, cw, ch);
      for (const factor of [1, 2, 3]) {
        const img = factor === 1 ? crop : upscaleImage(crop, factor);
        if (!img) continue;
        const c = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
        if (c && c.data) return parseQRPayload(c.data);
      }
      const cropBlur = blurImage(crop);
      if (cropBlur) {
        const up = upscaleImage(cropBlur, 2);
        if (up) {
          const c = jsQR(up.data, up.width, up.height, { inversionAttempts: 'attemptBoth' });
          if (c && c.data) return parseQRPayload(c.data);
        }
      }
    }
  }

  // Attempt 1: original image
  let code = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' });
  if (code && code.data) return parseQRPayload(code.data);

  // Attempt 2: contrast-enhanced grayscale
  const enhanced = enhanceImageForQR(imageData);
  if (enhanced) {
    code = jsQR(enhanced.data, enhanced.width, enhanced.height, { inversionAttempts: 'attemptBoth' });
    if (code && code.data) return parseQRPayload(code.data);
  }

  // Attempt 3: binarized at multiple thresholds
  for (const thresh of [80, 100, 120, 140]) {
    const binarized = binarizeForQR(imageData, thresh);
    if (binarized) {
      code = jsQR(binarized.data, binarized.width, binarized.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
    }
  }

  // Attempt 4: upscale small images
  if (imageData.width < 1000) {
    const upscaled = upscaleImage(imageData, 2);
    if (upscaled) {
      code = jsQR(upscaled.data, upscaled.width, upscaled.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
      const enhancedUp = enhanceImageForQR(upscaled);
      if (enhancedUp) {
        code = jsQR(enhancedUp.data, enhancedUp.width, enhancedUp.height, { inversionAttempts: 'attemptBoth' });
        if (code && code.data) return parseQRPayload(code.data);
      }
    }
  }

  // Attempt 5: 3x upscale (small QR in a distant photo)
  if (imageData.width < 1400) {
    const upscaled3 = upscaleImage(imageData, 3);
    if (upscaled3) {
      code = jsQR(upscaled3.data, upscaled3.width, upscaled3.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
    }
  }

  // Attempt 6: blurred image — kills screen moiré (photo of a notebook
  // screen) and sensor noise that destroy the QR modules.
  const blurred = blurImage(imageData);
  if (blurred) {
    code = jsQR(blurred.data, blurred.width, blurred.height, { inversionAttempts: 'attemptBoth' });
    if (code && code.data) return parseQRPayload(code.data);
    const blurredBin = binarizeForQR(blurred, 128);
    if (blurredBin) {
      code = jsQR(blurredBin.data, blurredBin.width, blurredBin.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
    }
    const blurredUp = upscaleImage(blurred, 2);
    if (blurredUp) {
      code = jsQR(blurredUp.data, blurredUp.width, blurredUp.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
    }
  }

  return { payload: null, examId: null, version: null };
}

// ─── Corner marker detection via OpenCV ──────────────────────────────────────

type CvModule = Record<string, unknown>;

// Geometria real do marcador em L: o leitor detecta o CENTRÓIDE do
// contorno do L (duas barras), ~3mm mais perto do canto da folha que o
// centro do quadrado (13/14mm). Mapear o centróide para (13,14)
// deslocava as amostras em até ~2,7mm nas bordas (foto real de
// 2026-12-11). Mesmos valores de public/opencv-loader-worker.js.
function markerGeometry(markerMm: number): { centroidX: number; centroidY: number; rectW: number; rectH: number } {
  if (markerMm >= 14) return { centroidX: 9.89, centroidY: 10.89, rectW: 190.2, rectH: 275.2 };
  return { centroidX: 10.79, centroidY: 11.79, rectW: 188.4, rectH: 273.4 };
}

// Candidato a marcador precisa parecer um L: tamanho do marcador e
// área bem menor que a caixa (L ≈ 15% da caixa; letras 45–75%, QR
// ~85%, bolha ~79%). Sem isso, fragmento de moldura/texto vira
// "marcador" quando a barra inferior é cortada na impressão.
function isMarkerCandidate(c: { area: number; w: number; h: number }, expectedMarker: number): boolean {
  if (c.w < expectedMarker * 0.6 || c.w > expectedMarker * 1.6) return false;
  if (c.h < expectedMarker * 0.6 || c.h > expectedMarker * 1.6) return false;
  return c.area / Math.max(1, c.w * c.h) <= 0.4;
}

// Estima marcadores faltantes (ex.: barras inferiores cortadas pela
// margem da impressora) a partir dos encontrados e do retângulo
// conhecido dos centróides. Ordem: [tl, tr, br, bl].
function estimateMissingMarkers(
  markers: Array<{ x: number; y: number } | null>,
  geom: { rectW: number; rectH: number },
): Array<{ x: number; y: number }> | null {
  const [tl, tr, br, bl] = markers;
  const found = markers.filter(Boolean).length;
  if (found === 4) return markers as Array<{ x: number; y: number }>;
  if (found === 3) {
    const out = markers.slice() as Array<{ x: number; y: number }>;
    if (!tl && tr && br && bl) out[0] = { x: tr.x + bl.x - br.x, y: tr.y + bl.y - br.y };
    if (!tr && tl && br && bl) out[1] = { x: tl.x + br.x - bl.x, y: tl.y + br.y - bl.y };
    if (!br && tl && tr && bl) out[2] = { x: tr.x + bl.x - tl.x, y: tr.y + bl.y - tl.y };
    if (!bl && tl && tr && br) out[3] = { x: tl.x + br.x - tr.x, y: tl.y + br.y - tr.y };
    return out;
  }
  if (found !== 2) return null;
  const ratioH = geom.rectH / geom.rectW;
  const ratioW = geom.rectW / geom.rectH;
  const sub = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: a.x - b.x, y: a.y - b.y });
  const add = (a: { x: number; y: number }, v: { x: number; y: number }, s: number) => ({ x: a.x + v.x * s, y: a.y + v.y * s });
  const rotCw = (v: { x: number; y: number }) => ({ x: -v.y, y: v.x });
  const rotCcw = (v: { x: number; y: number }) => ({ x: v.y, y: -v.x });
  if (tl && tr) { const v = rotCw(sub(tr, tl)); return [tl, tr, add(tr, v, ratioH), add(tl, v, ratioH)]; }
  if (bl && br) { const v = rotCw(sub(br, bl)); return [add(bl, v, -ratioH), add(br, v, -ratioH), br, bl]; }
  if (tl && bl) { const u = rotCcw(sub(bl, tl)); return [tl, add(tl, u, ratioW), add(bl, u, ratioW), bl]; }
  if (tr && br) { const u = rotCcw(sub(br, tr)); return [add(tr, u, -ratioW), tr, br, add(br, u, -ratioW)]; }
  return null;
}

function findCornerMarkers(cv: CvModule, src: Record<string, unknown>, expectedMarkerMm = 10): CornerMarkers {
  const gray = new (cv as unknown as { Mat: new () => unknown }).Mat();
  const binary = new (cv as unknown as { Mat: new () => unknown }).Mat();
  const contours = new (cv as unknown as { MatVector: new () => unknown }).MatVector();
  const hierarchy = new (cv as unknown as { Mat: new () => unknown }).Mat();

  (cv.cvtColor as (src: unknown, dst: unknown, code: number) => void)(src, gray, (cv as unknown as { COLOR_RGBA2GRAY: number }).COLOR_RGBA2GRAY);
  (cv.threshold as (src: unknown, dst: unknown, thresh: number, maxval: number, type: number) => void)(gray, binary, 128, 255, (cv as unknown as { THRESH_BINARY: number }).THRESH_BINARY);
  (cv.findContours as (image: unknown, contours: unknown, hierarchy: unknown, mode: number, method: number) => void)(binary, contours, hierarchy, (cv as unknown as { RETR_LIST: number }).RETR_LIST, (cv as unknown as { CHAIN_APPROX_SIMPLE: number }).CHAIN_APPROX_SIMPLE);

  const imgW = (src as unknown as { cols: number }).cols;
  const imgH = (src as unknown as { rows: number }).rows;
  const scale = imgW / 1240;

  // Proportional thresholds — scale with image resolution
  const minArea = Math.max(30, Math.round(200 * scale * scale * 0.3));
  const maxArea = Math.round(5000 * scale * scale);
  const minWidth = Math.max(8, Math.round(20 * scale * 0.5));
  const maxWidth = Math.round(200 * scale * 1.5);

  const contourCount = (contours as unknown as { size: () => number }).size();
  const candidates: Array<{ cx: number; cy: number; area: number; w: number; h: number }> = [];

  for (let i = 0; i < contourCount; i++) {
    const contour = (contours as unknown as { get: (i: number) => unknown }).get(i);
    const area = (cv as unknown as { contourArea: (contour: unknown) => number }).contourArea(contour);
    if (area < minArea || area > maxArea) continue;

    const rect = (cv as unknown as { boundingRect: (contour: unknown) => { x: number; y: number; width: number; height: number } }).boundingRect(contour);
    const aspectRatio = rect.width / rect.height;

    if (aspectRatio < 0.3 || aspectRatio > 3.0) continue;
    if (rect.width < minWidth || rect.width > maxWidth) continue;
    if (rect.height < minWidth || rect.height > maxWidth) continue;

    const moments = (cv as unknown as { moments: (contour: unknown) => { m10: number; m01: number; m00: number } }).moments(contour);
    const cx = moments.m10 / moments.m00;
    const cy = moments.m01 / moments.m00;

    candidates.push({ cx, cy, area, w: rect.width, h: rect.height });
  }

  (gray as unknown as { delete: () => void }).delete();
  (binary as unknown as { delete: () => void }).delete();
  (contours as unknown as { delete: () => void }).delete();
  (hierarchy as unknown as { delete: () => void }).delete();

  if (candidates.length < 4) return null;

  // Region-based corner search: only look in the outer 25%×20% of the image
  const marginX = imgW * 0.25;
  const marginY = imgH * 0.20;
  const cornerRegions: Record<string, { x0: number; y0: number; x1: number; y1: number }> = {
    tl: { x0: 0, y0: 0, x1: marginX, y1: marginY },
    tr: { x0: imgW - marginX, y0: 0, x1: imgW, y1: marginY },
    bl: { x0: 0, y0: imgH - marginY, x1: marginX, y1: imgH },
    br: { x0: imgW - marginX, y0: imgH - marginY, x1: imgW, y1: imgH },
  };
  const cornerTargets: Record<string, { x: number; y: number }> = {
    tl: { x: 0, y: 0 },
    tr: { x: imgW, y: 0 },
    bl: { x: 0, y: imgH },
    br: { x: imgW, y: imgH },
  };

  const corners: Record<string, { x: number; y: number }> = {};
  // The real corner marker is a 10mm L-square on the official sheet and a
  // 14mm L-square on the mobile-optimized sheet. The QR code sits next to
  // the top-right marker and its finder pattern (5mm) is almost as close
  // to the corner — in a blurry photo the thin L-marker can fragment and
  // the QR finder wins the "nearest candidate" race, distorting the warp
  // in the top-right (top rows of the right table read blank/doubtful).
  // Só aceita candidato com tamanho E forma de L (isMarkerCandidate);
  // marcador sem candidato válido é estimado depois pela geometria A4
  // (estimateMissingMarkers), nunca substituído pelo fragmento próximo.
  const expectedMarker = (expectedMarkerMm / 210) * imgW;
  const found: Array<{ x: number; y: number } | null> = [null, null, null, null];
  const order = ['tl', 'tr', 'br', 'bl'] as const;
  for (let i = 0; i < order.length; i++) {
    const pos = order[i];
    const region = cornerRegions[pos];
    const target = cornerTargets[pos];
    const inRegion = candidates.filter(c =>
      c.cx >= region.x0 && c.cx <= region.x1 &&
      c.cy >= region.y0 && c.cy <= region.y1 &&
      isMarkerCandidate(c, expectedMarker)
    );
    if (inRegion.length === 0) continue;
    inRegion.sort((a, b) => Math.hypot(a.cx - target.x, a.cy - target.y) - Math.hypot(b.cx - target.x, b.cy - target.y));
    found[i] = { x: inRegion[0].cx, y: inRegion[0].cy };
  }

  const estimated = estimateMissingMarkers(found, markerGeometry(expectedMarkerMm));
  if (!estimated) return null;
  corners.tl = estimated[0];
  corners.tr = estimated[1];
  corners.br = estimated[2];
  corners.bl = estimated[3];

  // Geometric validation: check quadrilateral shape is roughly A4
  const wTop = Math.hypot(corners.tr.x - corners.tl.x, corners.tr.y - corners.tl.y);
  const wBot = Math.hypot(corners.br.x - corners.bl.x, corners.br.y - corners.bl.y);
  const hLeft = Math.hypot(corners.bl.x - corners.tl.x, corners.bl.y - corners.tl.y);
  const hRight = Math.hypot(corners.br.x - corners.tr.x, corners.br.y - corners.tr.y);

  const widthRatio = Math.min(wTop, wBot) / Math.max(wTop, wBot);
  if (widthRatio < 0.6) return null;
  const heightRatio = Math.min(hLeft, hRight) / Math.max(hLeft, hRight);
  if (heightRatio < 0.6) return null;

  const avgW = (wTop + wBot) / 2;
  const avgH = (hLeft + hRight) / 2;
  const aspect = avgW / avgH;
  if (aspect < 0.4 || aspect > 1.2) return null;

  return { tl: corners.tl, tr: corners.tr, bl: corners.bl, br: corners.br };
}

// ─── Perspective correction ──────────────────────────────────────────────────

function correctPerspective(
  cv: CvModule,
  src: Record<string, unknown>,
  corners: NonNullable<CornerMarkers>,
  markerMm = 10,
): Record<string, unknown> | null {
  const A4_W = 1240; // ~210mm at 150 DPI
  const A4_H = 1754; // ~297mm at 150 DPI

  const MatCtor = (cv as unknown as { Mat: new (rows: number, cols: number, type: number) => Record<string, unknown> }).Mat;
  const srcPts = new MatCtor(4, 1, (cv as unknown as { CV_32FC2: number }).CV_32FC2);
  const dstPts = new MatCtor(4, 1, (cv as unknown as { CV_32FC2: number }).CV_32FC2);

  // Destino = posição do CENTRÓIDE do L na folha (ver markerGeometry),
  // não o centro do quadrado do marcador (13/14mm).
  const geom = markerGeometry(markerMm);
  const markerOffsetX = Math.round((geom.centroidX / 210) * A4_W);
  const markerOffsetY = Math.round((geom.centroidY / 210) * A4_W);
  const srcArr = [corners.tl.x, corners.tl.y, corners.tr.x, corners.tr.y, corners.br.x, corners.br.y, corners.bl.x, corners.bl.y];
  const dstArr = [markerOffsetX, markerOffsetY, A4_W - markerOffsetX, markerOffsetY, A4_W - markerOffsetX, A4_H - markerOffsetY, markerOffsetX, A4_H - markerOffsetY];

  const srcData = srcPts.data32F as Float32Array;
  const dstData = dstPts.data32F as Float32Array;
  for (let i = 0; i < 8; i++) {
    srcData[i] = srcArr[i];
    dstData[i] = dstArr[i];
  }

  const M = (cv as unknown as { getPerspectiveTransform: (src: unknown, dst: unknown) => Record<string, unknown> }).getPerspectiveTransform(srcPts, dstPts);
  const dst = new (cv as unknown as { Mat: new () => Record<string, unknown> }).Mat();
  (cv as unknown as { warpPerspective: (src: unknown, dst: unknown, M: unknown, dsize: { width: number; height: number }) => void }).warpPerspective(src, dst, M, { width: A4_W, height: A4_H });

  (srcPts as unknown as { delete: () => void }).delete();
  (dstPts as unknown as { delete: () => void }).delete();
  (M as unknown as { delete: () => void }).delete();

  return dst;
}

// ─── Bubble detection (batched getImageData) ─────────────────────────────────

const BUBBLE_LABELS = ['A', 'B', 'C', 'D', 'E'];

/** Pontuação para escolher entre duas geometrias no modo automático. */
function scoreBubbleAnswers(answers: OmrAnswer[]): number {
  let score = 0;
  for (const a of answers) {
    if (a.status === 'filled' || a.status === 'double') score += 2;
    else if (a.status === 'doubtful') score += 1;
  }
  return score;
}

function detectBubbles(canvas: HTMLCanvasElement, objectiveCount: number, variant: OmrSheetVariant = 'oficial'): OmrAnswer[] {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  const A4_W = canvas.width;
  const A4_H = canvas.height;

  // Geometria da variante — ver src/lib/omr-layout.ts. A oficial reproduz
  // o modelo institucional medido (margens 17,9mm, grade a 119,9mm,
  // linhas 10mm, bolhas 7mm); a otimizada para celular usa bolhas 9mm,
  // linhas 13mm e grade a 88mm. O centro da bolha é o centro da coluna
  // (spacing/2) e o centro da linha (rowHeight/2) — não o raio da bolha.
  const layout = OMR_LAYOUTS[variant];
  const mmToPx = (mm: number) => (mm / 210) * A4_W;

  const padLeft = mmToPx(layout.padLeftMm);
  const tableTopY = mmToPx(layout.tableTopMm);
  const headerHeight = mmToPx(layout.headerHeightMm);
  const bubbleDiameter = mmToPx(layout.bubbleDiameterMm);
  const bubbleSpacing = mmToPx(layout.bubbleSpacingMm);
  const rowHeight = mmToPx(layout.rowHeightMm);
  const colGap = mmToPx(layout.colGapMm);
  const colWidth = mmToPx(layout.colWidthMm);
  const qNumWidth = mmToPx(layout.qNumWidthMm);
  const perCol = Math.ceil(objectiveCount / layout.cols);

  const effectiveRadius = Math.max(3, (bubbleDiameter / 2) * 0.7);

  // Region bounds must cover not only the 0.7R sample discs but also the
  // 0.7R–0.90R ring measure and the 1.3R–2.0R background ring, so edge
  // bubbles are measured on complete rings instead of clipped ones.
  const measureOuter = (bubbleDiameter / 2) * 2.0 + 28;

  // First pass: compute all bubble center positions + grid bounding box
  type BubblePos = { qIdx: number; bIdx: number; col: number; row: number; bx: number; by: number };
  const positions: BubblePos[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  for (let qIdx = 0; qIdx < objectiveCount; qIdx++) {
    const col = Math.floor(qIdx / perCol);
    const rowInCol = qIdx % perCol;
    const colX = padLeft + col * (colWidth + colGap);
    const bubblesStartX = colX + qNumWidth;
    const rowTopY = tableTopY + headerHeight + rowInCol * rowHeight;

    for (let bIdx = 0; bIdx < BUBBLE_LABELS.length; bIdx++) {
      const refined = ans.bubblePositions?.[BUBBLE_LABELS[bIdx]];
      const bx = refined ? refined.x * A4_W : bubblesStartX + bIdx * bubbleSpacing + bubbleSpacing / 2;
      const by = refined ? refined.y * annotated.height : rowTopY + rowHeight / 2;
      positions.push({ qIdx, bIdx, col, row: rowInCol, bx, by });
      minX = Math.min(minX, bx - measureOuter);
      minY = Math.min(minY, by - measureOuter);
      maxX = Math.max(maxX, bx + measureOuter);
      maxY = Math.max(maxY, by + measureOuter);
    }
  }

  // Single getImageData for the entire bubble grid region
  const regionX = Math.max(0, Math.floor(minX));
  const regionY = Math.max(0, Math.floor(minY));
  const regionW = Math.min(A4_W, Math.ceil(maxX)) - regionX;
  const regionH = Math.min(A4_H, Math.ceil(maxY)) - regionY;

  let gridData: Uint8ClampedArray | null = null;
  if (regionW > 0 && regionH > 0) {
    const imageData = ctx.getImageData(regionX, regionY, regionW, regionH);
    gridData = imageData.data;
  }

  // Refinamento de alinhamento por tabela: a correção de perspectiva
  // deixa erro residual de até ~3mm (marcador estimado, perspectiva
  // forte, escala de impressão), o bastante para a amostra 0,7R cair
  // metade fora da marca — razões caem, dúvidas sobem e a alternativa
  // vizinha pode vencer (foto real de 2026-12-11). O anel impresso da
  // bolha existe em toda bolha, marcada ou não: procurar o
  // deslocamento (dx, dy) por tabela que maximiza a escuridão sobre o
  // anel (raio R) alinha a grade com as bolhas de verdade. Busca
  // ±24px (~4mm) em passos de 3, refino de 1px — menos que metade do
  // passo entre alternativas/linhas, sem risco de travar na vizinha.
  if (gridData) {
    const brightnessAt = (x: number, y: number): number => {
      const px = Math.round(x) - regionX;
      const py = Math.round(y) - regionY;
      if (px < 0 || py < 0 || px >= regionW || py >= regionH) return 255;
      const i = (py * regionW + px) * 4;
      return (gridData![i] + gridData![i + 1] + gridData![i + 2]) / 3;
    };
    const ringR = bubbleDiameter / 2;
    const ringPts: Array<[number, number]> = [];
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      ringPts.push([Math.cos(a) * ringR, Math.sin(a) * ringR]);
    }
    // Deslocamento por metade da tabela (linhas de cima / de baixo),
    // interpolado por linha: o erro residual da perspectiva varia ao
    // longo da tabela (base mais larga que o topo), um deslocamento
    // único não basta nas linhas de baixo.
    const findShift = (subset: BubblePos[]): { dx: number; dy: number } => {
      const score = (dx: number, dy: number): number => {
        let sum = 0;
        for (const p of subset) {
          for (const [ox, oy] of ringPts) sum += brightnessAt(p.bx + dx + ox, p.by + dy + oy);
        }
        return sum;
      };
      let bestDx = 0, bestDy = 0, bestScore = score(0, 0);
      const searchBox = (x0: number, x1: number, y0: number, y1: number) => {
        for (let dy = y0; dy <= y1; dy += 3) {
          for (let dx = x0; dx <= x1; dx += 3) {
            const s = score(dx, dy);
            if (s < bestScore) { bestScore = s; bestDx = dx; bestDy = dy; }
          }
        }
      };
      searchBox(-36, 36, -36, 36);
      // Se o melhor deslocamento encosta na borda da busca, o erro da
      // perspectiva é maior que a janela: estender só naquela direção
      // (até ±63px) seguindo o vale do anel, sem abrir a janela inteira
      // (que poderia travar nos anéis da alternativa vizinha).
      for (let guard = 0; guard < 3; guard++) {
        if (bestDx >= 36 && bestDx < 63) searchBox(bestDx + 3, Math.min(63, bestDx + 27), bestDy - 12, bestDy + 12);
        else if (bestDx <= -36 && bestDx > -63) searchBox(Math.max(-63, bestDx - 27), bestDx - 3, bestDy - 12, bestDy + 12);
        else if (bestDy >= 36 && bestDy < 63) searchBox(bestDx - 12, bestDx + 12, bestDy + 3, Math.min(63, bestDy + 27));
        else if (bestDy <= -36 && bestDy > -63) searchBox(bestDx - 12, bestDx + 12, Math.max(-63, bestDy - 27), bestDy - 3);
        else break;
      }
      for (let dy = bestDy - 2; dy <= bestDy + 2; dy++) {
        for (let dx = bestDx - 2; dx <= bestDx + 2; dx++) {
          const s = score(dx, dy);
          if (s < bestScore) { bestScore = s; bestDx = dx; bestDy = dy; }
        }
      }
      return { dx: bestDx, dy: bestDy };
    };
    for (let col = 0; col < layout.cols; col++) {
      const colPositions = positions.filter((p) => p.col === col);
      if (colPositions.length === 0) continue;
      const half = Math.ceil(perCol / 2);
      const top = colPositions.filter((p) => p.row < half);
      const bottom = colPositions.filter((p) => p.row >= half);
      const shiftTop = findShift(top.length ? top : colPositions);
      const shiftBottom = findShift(bottom.length ? bottom : colPositions);
      const rowTop = (half - 1) / 2;
      const rowBottom = half + (perCol - half - 1) / 2;
      for (const p of colPositions) {
        const t = rowBottom > rowTop
          ? Math.min(1, Math.max(0, (p.row - rowTop) / (rowBottom - rowTop)))
          : 0;
        p.bx += shiftTop.dx + (shiftBottom.dx - shiftTop.dx) * t;
        p.by += shiftTop.dy + (shiftBottom.dy - shiftTop.dy) * t;
      }
    }
  }

  // Adaptive fill ratio: measures darkness relative to local background
  // instead of using a fixed brightness < 100 threshold.
  // This recognizes pencil 2B marks (brightness ~100-160) on white paper.
  const measureFromBuffer = (bx: number, by: number): { ratio: number; annulus: number; minSector: number; threshold: number } => {
    if (!gridData) return { ratio: 0, annulus: 0, minSector: 0, threshold: 128 };
    const r = effectiveRadius;
    const x0 = Math.max(0, Math.floor(bx - r));
    const y0 = Math.max(0, Math.floor(by - r));
    const x1 = Math.min(A4_W, Math.ceil(bx + r));
    const y1 = Math.min(A4_H, Math.ceil(by + r));
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0 || h <= 0) return { ratio: 0, annulus: 0, minSector: 0 };

    // Collect brightness values inside the bubble, com o setor (8 fatias)
    // de cada pixel — sólido cobre todos; X/rasura deixa setores claros.
    const brightnessValues: number[] = [];
    const sectorOf: number[] = [];
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const dx = px - (bx - x0);
        const dy = py - (by - y0);
        if (dx * dx + dy * dy > r * r) continue;
        const dataIdx = ((y0 - regionY + py) * regionW + (x0 - regionX + px)) * 4;
        const brightness = (gridData[dataIdx] + gridData[dataIdx + 1] + gridData[dataIdx + 2]) / 3;
        brightnessValues.push(brightness);
        sectorOf.push(Math.floor(((Math.atan2(-dy, dx) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 4)) % 8);
      }
    }
    if (brightnessValues.length === 0) return { ratio: 0, annulus: 0, minSector: 0, threshold: 128 };

    // Sample local background from a ring OUTSIDE the bubble (1.3x-2.0x the
    // bubble radius). The old ring (0.7x-1.26x) overlapped the bubble itself,
    // so a filled bubble dragged its own background average down and the
    // threshold collapsed to 80 — pencil marks (~100-140) were missed and
    // every answer read as blank.
    const bgInner = (bubbleDiameter / 2) * 1.3;
    const bgOuter = (bubbleDiameter / 2) * 2.0;
    const bgX0 = Math.max(0, Math.floor(bx - bgOuter));
    const bgY0 = Math.max(0, Math.floor(by - bgOuter));
    const bgX1 = Math.min(A4_W, Math.ceil(bx + bgOuter));
    const bgY1 = Math.min(A4_H, Math.ceil(by + bgOuter));
    // Collect the ring values so the background can be estimated with a
    // MEDIAN instead of a mean: the ring crosses the table grid lines and
    // can catch question-number digits, and those dark pixels drag a mean
    // down enough to hide a light mark on a dark photo (paper ~140, mark
    // ~82: a mean of ~125 sets the threshold below the mark). The median
    // ignores the few dark line pixels and tracks the paper itself.
    const bgValues: number[] = [];
    for (let py = bgY0; py < bgY1; py++) {
      for (let px = bgX0; px < bgX1; px++) {
        const dx = px - bx, dy = py - by;
        const distSq = dx * dx + dy * dy;
        if (distSq < bgInner * bgInner || distSq > bgOuter * bgOuter) continue;
        const dataIdx = ((py - regionY) * regionW + (px - regionX)) * 4;
        if (dataIdx < 0 || dataIdx + 2 >= gridData.length) continue;
        const brightness = (gridData[dataIdx] + gridData[dataIdx + 1] + gridData[dataIdx + 2]) / 3;
        bgValues.push(brightness);
      }
    }

    let bgMedian = 240;
    if (bgValues.length > 0) {
      bgValues.sort((a, b) => a - b);
      const mid = Math.floor(bgValues.length / 2);
      bgMedian = bgValues.length % 2 === 0 ? (bgValues[mid - 1] + bgValues[mid]) / 2 : bgValues[mid];
    }

    // Relative threshold: a pixel counts as dark when it is at least 50
    // gray levels darker than the surrounding paper (floor 40 so the
    // threshold never collapses on near-black photos). The old rule
    // max(80, bgAvg−80) required an 80-level gap and floored at 80: on a
    // dark photo (paper ~140, pencil mark ~82) the mark never counted, and
    // a light pencil mark (~168 on paper ~240) sat just above the ~160
    // effective threshold and read as blank. A real mark is 80–200 levels
    // darker than paper; paper noise is only a few levels, so a 50-level
    // gap is a safe margin.
    const adaptiveThreshold = Math.max(40, bgMedian - 50);

    let darkPixels = 0;
    const sectorDark = new Array(8).fill(0);
    const sectorTotal = new Array(8).fill(0);
    for (let i = 0; i < brightnessValues.length; i++) {
      sectorTotal[sectorOf[i]]++;
      if (brightnessValues[i] < adaptiveThreshold) { darkPixels++; sectorDark[sectorOf[i]]++; }
    }
    const minSector = Math.min(...sectorTotal.map((t, i) => (t ? sectorDark[i] / t : 0)));

    // Tinta fora da bolha (anel 1,08–1,5× o raio): X/rasura vaza para
    // fora; sólido fica dentro (~0,03 medido, anel impresso + grade).
    const radius = bubbleDiameter / 2;
    let annTotal = 0, annDark = 0;
    const annInner = radius * 1.08, annOuter = radius * 1.5;
    for (let py = Math.max(0, Math.floor(by - annOuter)); py <= Math.min(A4_H - 1, Math.ceil(by + annOuter)); py++) {
      for (let px = Math.max(0, Math.floor(bx - annOuter)); px <= Math.min(A4_W - 1, Math.ceil(bx + annOuter)); px++) {
        const dx = px - bx, dy = py - by;
        const distSq = dx * dx + dy * dy;
        if (distSq < annInner * annInner || distSq > annOuter * annOuter) continue;
        const dataIdx = ((py - regionY) * regionW + (px - regionX)) * 4;
        if (dataIdx < 0 || dataIdx + 2 >= gridData.length) continue;
        const brightness = (gridData[dataIdx] + gridData[dataIdx + 1] + gridData[dataIdx + 2]) / 3;
        annTotal++;
        if (brightness < adaptiveThreshold) annDark++;
      }
    }

    return {
      ratio: darkPixels / brightnessValues.length,
      annulus: annTotal ? annDark / annTotal : 0,
      minSector,
      threshold: adaptiveThreshold,
    };
  };

  // Fração escura rápida p/ recentrar marca parcial (espelho do worker):
  // sólida amostrada fora do centro caía como rasura/duvidosa.
  const fastDarkRatio = (bx: number, by: number, threshold: number): number => {
    if (!gridData) return 0;
    const r = effectiveRadius;
    let dark = 0, total = 0;
    for (let py = Math.max(0, Math.floor(by - r)); py <= Math.min(A4_H - 1, Math.ceil(by + r)); py++) {
      for (let px = Math.max(0, Math.floor(bx - r)); px <= Math.min(A4_W - 1, Math.ceil(bx + r)); px++) {
        const dx = px - bx, dy = py - by;
        if (dx * dx + dy * dy > r * r) continue;
        const dataIdx = ((py - regionY) * regionW + (px - regionX)) * 4;
        if (dataIdx < 0 || dataIdx + 2 >= gridData.length) continue;
        total++;
        if ((gridData[dataIdx] + gridData[dataIdx + 1] + gridData[dataIdx + 2]) / 3 < threshold) dark++;
      }
    }
    return total ? dark / total : 0;
  };

  // Second pass: measure fill ratios from shared buffer
  const fillByQuestion: Record<number, Record<string, number>> = {};
  const metricsByQuestion: Record<number, Record<string, { annulus: number; minSector: number; threshold: number }>> = {};
  for (const pos of positions) {
    const mark = measureFromBuffer(pos.bx, pos.by);
    if (!fillByQuestion[pos.qIdx]) fillByQuestion[pos.qIdx] = {};
    if (!metricsByQuestion[pos.qIdx]) metricsByQuestion[pos.qIdx] = {};
    fillByQuestion[pos.qIdx][BUBBLE_LABELS[pos.bIdx]] = mark.ratio;
    metricsByQuestion[pos.qIdx][BUBBLE_LABELS[pos.bIdx]] = mark;
  }

  // Classify — thresholds tuned against the 11-variant harness (2026-12-07):
  // base stays 20/20, blanks stay 20/20, and the hard variants improve.
  const FILL_THRESHOLD = 0.45;
  const DOUBLE_THRESHOLD = 0.35;
  const DOUBTFUL_MARGIN = 0.12;
  // Light-but-unambiguous single mark: a partial pencil fill measured
  // 0.30–0.45 with the runner-up at noise level (the blank noise floor at
  // the new threshold is ~0.18, so the cap is 0.20; the margin requirement
  // does the real disambiguation). Blanks never reach the 0.30 floor, so
  // the cap cannot false-positive on a blank sheet.
  const LIGHT_FILL_MIN = 0.3;
  const LIGHT_FILL_MAX_SECOND = 0.2;
  const LIGHT_FILL_MARGIN = 0.15;

  const answers: OmrAnswer[] = [];
  for (let qIdx = 0; qIdx < objectiveCount; qIdx++) {
    const fillRatios = fillByQuestion[qIdx] ?? {};
    let sorted = BUBBLE_LABELS.map((l) => ({ label: l, ratio: fillRatios[l] ?? 0 })).sort((a, b) => b.ratio - a.ratio);
    if (sorted[0].ratio >= 0.15 && sorted[0].ratio < 0.68) {
      const pTop = positions.find((pp) => pp.qIdx === qIdx && BUBBLE_LABELS[pp.bIdx] === sorted[0].label);
      const thr = metricsByQuestion[qIdx]?.[sorted[0].label]?.threshold ?? 128;
      if (pTop) {
        let best = { ratio: sorted[0].ratio, bx: pTop.bx, by: pTop.by };
        for (let oy = -0.3; oy <= 0.301; oy += 0.1) {
          for (let ox = -0.3; ox <= 0.301; ox += 0.1) {
            if (ox === 0 && oy === 0) continue;
            const bx = pTop.bx + ox * bubbleDiameter, by = pTop.by + oy * bubbleDiameter;
            const ratio = fastDarkRatio(bx, by, thr);
            if (ratio > best.ratio) best = { ratio, bx, by };
          }
        }
        if (best.ratio >= 0.62 && best.ratio > sorted[0].ratio + 0.15) {
          const mark = measureFromBuffer(best.bx, best.by);
          fillRatios[sorted[0].label] = mark.ratio;
          if (!metricsByQuestion[qIdx]) metricsByQuestion[qIdx] = {};
          metricsByQuestion[qIdx][sorted[0].label] = mark;
          pTop.bx = best.bx; pTop.by = best.by;
          sorted = BUBBLE_LABELS.map((l) => ({ label: l, ratio: fillRatios[l] ?? 0 })).sort((a, b) => b.ratio - a.ratio);
        }
      }
    }
    const top1 = sorted[0];
    const top2 = sorted[1];

    let status: BubbleStatus = 'blank';
    let selectedLabel: string | null = null;
    let confidence = 0;

    // Rasura/X (2026-12-13, precisão — espelho de omr-worker.js):
    // cobertura parcial com tinta fora do anel ou setores desiguais é
    // duvidosa (errada se ficar assim), nunca preenchimento simples.
    // Medido na folha teste exame1: X 0,39–0,42 / anel externo 0,15;
    // sólida 1,00 / 0,03.
    const topMark = metricsByQuestion[qIdx]?.[top1.label] ?? { annulus: 0, minSector: 1 };
    const isScratch =
      top1.ratio >= 0.18 && top1.ratio < 0.68 &&
      (topMark.annulus >= 0.09 || (top1.ratio >= 0.25 && topMark.minSector <= top1.ratio * 0.72));
    const isDouble =
      top1.ratio >= FILL_THRESHOLD &&
      (top2.ratio >= 0.5 || (top2.ratio >= DOUBLE_THRESHOLD && top1.ratio - top2.ratio < 0.25));

    if (isDouble) {
      // "Double" only when the runner-up is itself a solid mark (≥0.50)
      // or a strong mark close behind (≥0.35 with margin < 0.25). A smudge
      // next to a solid mark (measured 0.36–0.38 vs 0.85–1.00, margin
      // ≥0.49) is not a second answer — accept the strong one. Two real
      // marks (measured 0.85–1.00 vs 0.95–1.00) still read as double.
      status = 'double';
      selectedLabel = null;
      confidence = 0.3;
    } else if (isScratch) {
      status = 'doubtful';
      selectedLabel = top1.label;
      confidence = 0.35;
    } else if (top1.ratio >= FILL_THRESHOLD) {
      if (top1.ratio - top2.ratio < DOUBTFUL_MARGIN) {
        status = 'doubtful';
        selectedLabel = top1.label;
        confidence = 0.5;
      } else {
        status = 'filled';
        selectedLabel = top1.label;
        confidence = Math.min(top1.ratio, 0.99);
      }
    } else if (
      top1.ratio >= LIGHT_FILL_MIN &&
      top2.ratio < LIGHT_FILL_MAX_SECOND &&
      top1.ratio - top2.ratio >= LIGHT_FILL_MARGIN
    ) {
      // Light but unambiguous: one clear mark, everything else at noise level.
      status = 'filled';
      selectedLabel = top1.label;
      confidence = 0.7;
    } else if (top1.ratio >= 0.25) {
      status = 'doubtful';
      selectedLabel = top1.label;
      confidence = 0.4;
    } else {
      status = 'blank';
      selectedLabel = null;
      confidence = 0.9;
    }

    const bubblePositions: Record<string, { x: number; y: number }> = {};
    for (const pp of positions.filter((x) => x.qIdx === qIdx)) {
      bubblePositions[BUBBLE_LABELS[pp.bIdx]] = { x: pp.bx / A4_W, y: pp.by / A4_H };
    }
    answers.push({
      questionNumber: qIdx + 1,
      selectedLabel,
      status,
      confidence,
      fillRatios,
      bubblePositions,
    });
  }

  return answers;
}

// ─── Annotation overlay ──────────────────────────────────────────────────────

function drawAnnotations(
  sourceCanvas: HTMLCanvasElement,
  answers: OmrAnswer[],
  objectiveCount: number,
  variant: OmrSheetVariant = 'oficial',
): HTMLCanvasElement {
  const annotated = document.createElement('canvas');
  annotated.width = sourceCanvas.width;
  annotated.height = sourceCanvas.height;
  const ctx = annotated.getContext('2d');
  if (!ctx) return annotated;

  ctx.drawImage(sourceCanvas, 0, 0);

  const A4_W = annotated.width;
  const mmToPx = (mm: number) => (mm / 210) * A4_W;

  // Mesma geometria da variante usada em detectBubbles (ver lá).
  const layout = OMR_LAYOUTS[variant];
  const padLeft = mmToPx(layout.padLeftMm);
  const tableTopY = mmToPx(layout.tableTopMm);
  const headerHeight = mmToPx(layout.headerHeightMm);
  const bubbleDiameter = mmToPx(layout.bubbleDiameterMm);
  const bubbleSpacing = mmToPx(layout.bubbleSpacingMm);
  const rowHeight = mmToPx(layout.rowHeightMm);
  const colGap = mmToPx(layout.colGapMm);
  const colWidth = mmToPx(layout.colWidthMm);
  const qNumWidth = mmToPx(layout.qNumWidthMm);
  const perCol = Math.ceil(objectiveCount / layout.cols);

  for (const ans of answers) {
    const col = Math.floor((ans.questionNumber - 1) / perCol);
    const row = (ans.questionNumber - 1) % perCol;
    const colX = padLeft + col * (colWidth + colGap);
    const bubblesStartX = colX + qNumWidth;
    const rowTopY = tableTopY + headerHeight + row * rowHeight;

    for (let bIdx = 0; bIdx < BUBBLE_LABELS.length; bIdx++) {
      const refined = ans.bubblePositions?.[BUBBLE_LABELS[bIdx]];
      const bx = refined ? refined.x * A4_W : bubblesStartX + bIdx * bubbleSpacing + bubbleSpacing / 2;
      const by = refined ? refined.y * annotated.height : rowTopY + rowHeight / 2;

      let color = 'rgba(200,200,200,0.6)';
      let strokeWidth = 1;

      if (ans.selectedLabel === BUBBLE_LABELS[bIdx]) {
        if (ans.status === 'filled') color = 'rgba(0,180,0,0.8)';
        else if (ans.status === 'doubtful') color = 'rgba(255,0,0,0.9)'; // vermelho = conferir
        else if (ans.status === 'double') color = 'rgba(255,0,0,0.8)';
        strokeWidth = 3;
      } else if (ans.status === 'double') {
        // Highlight all filled bubbles in double-marked questions
        const ratio = ans.fillRatios[BUBBLE_LABELS[bIdx]] ?? 0;
        if (ratio > 0.35) {
          color = 'rgba(255,0,0,0.6)';
          strokeWidth = 2;
        }
      }

      ctx.strokeStyle = color;
      ctx.lineWidth = strokeWidth;
      ctx.beginPath();
      ctx.arc(bx, by, bubbleDiameter / 2 + 2, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  return annotated;
}

// ─── Main processing function ────────────────────────────────────────────────

export async function processAnswerCard(
  imageSource: HTMLImageElement | HTMLCanvasElement,
  objectiveCount: number,
  onProgress?: ProgressCallback,
  shouldCancel?: ShouldCancel,
  options?: { variant?: OmrVariantMode },
): Promise<OmrResult> {
  const warnings: string[] = [];
  const timings: Record<string, number> = {};
  const totalStart = performance.now();

  const timed = async <T>(step: ProcessingStep, label: string, fn: () => T | Promise<T>): Promise<T> => {
    if (shouldCancel?.()) throw new Error('Processamento cancelado pelo usuário.');
    onProgress?.({ step, label, elapsedMs: 0 });
    const start = performance.now();
    const result = await fn();
    const elapsed = performance.now() - start;
    timings[step] = elapsed;
    onProgress?.({ step, label, elapsedMs: elapsed });
    await yieldToUI();
    if (shouldCancel?.()) throw new Error('Processamento cancelado pelo usuário.');
    return result;
  };

  // 1. Draw image to canvas at processing resolution
  let procCanvas: HTMLCanvasElement;
  try {
    procCanvas = await timed('loading', 'Carregando imagem', () => {
      const canvas = document.createElement('canvas');
      const maxDim = 1600;
      let iw: number, ih: number;

      if (imageSource instanceof HTMLImageElement) {
        iw = imageSource.naturalWidth || imageSource.width;
        ih = imageSource.naturalHeight || imageSource.height;
      } else {
        iw = imageSource.width;
        ih = imageSource.height;
      }

      const scale = Math.min(1, maxDim / Math.max(iw, ih));
      canvas.width = Math.round(iw * scale);
      canvas.height = Math.round(ih * scale);

      const pCtx = canvas.getContext('2d', { willReadFrequently: true });
      if (!pCtx) throw new Error('Não foi possível obter contexto do canvas.');
      pCtx.drawImage(imageSource, 0, 0, canvas.width, canvas.height);
      return canvas;
    });
  } catch (err) {
    return { success: false, qrPayload: null, examId: null, cardVersion: null, sheetVariant: null, cornerMarkers: null, answers: [], annotatedCanvas: null, error: err instanceof Error ? err.message : 'Erro ao carregar imagem.', warnings };
  }

  // 2. Detect QR code
  const qrResult = await timed('qr', 'Identificando avaliação', () => detectQR(procCanvas));
  if (!qrResult.payload) {
    warnings.push('QR Code não detectado. O processamento continuará, mas a identificação automática do cartão não foi possível.');
  }
  if (qrResult.version && !(OMR_ACCEPTED_VERSIONS as readonly string[]).includes(qrResult.version)) {
    warnings.push(`Versão do cartão detectada: ${qrResult.version}. Este leitor espera versão ${OMR_ACCEPTED_VERSIONS.join(' ou ')}. Pode haver incompatibilidade de layout.`);
  }

  // Variante da folha: explícita (página de correção) > versão do QR
  // (2.0 oficial, 3.0 otimizada p/ celular) > tentativa dupla abaixo.
  const explicitVariant = options?.variant && options.variant !== 'auto' ? options.variant : null;
  const qrVariant = omrVariantFromVersion(qrResult.version);
  const knownVariant = explicitVariant ?? qrVariant;
  // Tamanho do marcador esperado na detecção de cantos (10mm oficial,
  // 14mm otimizada); sem variante conhecida, 10mm — o filtro aceita
  // 6–16mm, então o marcador de 14mm passa mesmo assim.
  const expectedMarkerMm = knownVariant ? OMR_LAYOUTS[knownVariant].markerInnerMm : 10;

  // Lê as bolhas com a geometria da variante certa. Sem QR (ou versão
  // desconhecida), tenta as duas geometrias e fica com a que encontrou
  // mais marcas — a geometria errada lê bolha preenchida como branco ou
  // duvidosa. Empate fica com a oficial.
  const resolveAndDetect = (canvas: HTMLCanvasElement): { variant: OmrSheetVariant; answers: OmrAnswer[] } => {
    if (knownVariant) {
      return { variant: knownVariant, answers: detectBubbles(canvas, objectiveCount, knownVariant) };
    }
    const officialAnswers = detectBubbles(canvas, objectiveCount, 'oficial');
    const mobileAnswers = detectBubbles(canvas, objectiveCount, 'celular');
    if (scoreBubbleAnswers(mobileAnswers) > scoreBubbleAnswers(officialAnswers)) {
      warnings.push('QR não detectado: folha identificada como otimizada p/ celular pela posição das marcas.');
      return { variant: 'celular', answers: mobileAnswers };
    }
    return { variant: 'oficial', answers: officialAnswers };
  };

  // 3. Load OpenCV.js — with sub-stage progress and 15s timeout
  let cv: CvModule;
  try {
    const loadedCv = await timed('opencv_load', 'Carregando biblioteca OpenCV.js', async () => {
      onProgress?.({ step: 'opencv_load', label: 'Carregando biblioteca OpenCV.js', elapsedMs: 0 });
      const loaded = await loadOpenCV();
      onProgress?.({ step: 'opencv_load', label: 'Inicializando WASM', elapsedMs: 0 });
      // loadOpenCV already validated runtime via test Mat creation
      onProgress?.({ step: 'opencv_load', label: 'Validando runtime', elapsedMs: 0 });
      return loaded; // wrapper object — never return the raw cv Module (thenable trap, see loadOpenCV)
    });
    cv = loadedCv.module;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'OpenCV.js não pôde ser carregado.';
    warnings.push(`OpenCV.js: ${errMsg} Prosseguindo com detecção simplificada (sem correção de perspectiva).`);
    const { variant, answers } = resolveAndDetect(procCanvas);
    const annotated = drawAnnotations(procCanvas, answers, objectiveCount, variant);
    timings.total = performance.now() - totalStart;
    onProgress?.({ step: 'done', label: 'Concluído', elapsedMs: timings.total });
    return {
      success: true,
      qrPayload: qrResult.payload,
      examId: qrResult.examId,
      cardVersion: qrResult.version,
      sheetVariant: variant,
      cornerMarkers: null,
      answers,
      annotatedCanvas: annotated,
      error: null,
      warnings,
      timings,
    };
  }

  // 4. OpenCV: find corner markers
  const src = (cv as unknown as { imread: (canvas: HTMLCanvasElement) => Record<string, unknown> }).imread(procCanvas);
  const corners = await timed('corners', 'Detectando cartão', () => findCornerMarkers(cv, src, expectedMarkerMm));

  if (!corners) {
    warnings.push('Marcadores de canto não encontrados. Processando sem correção de perspectiva — a precisão pode ser reduzida.');
    (src as unknown as { delete: () => void }).delete();
    const { variant, answers } = resolveAndDetect(procCanvas);
    const annotated = drawAnnotations(procCanvas, answers, objectiveCount, variant);
    timings.total = performance.now() - totalStart;
    onProgress?.({ step: 'done', label: 'Concluído', elapsedMs: timings.total });
    return {
      success: true,
      qrPayload: qrResult.payload,
      examId: qrResult.examId,
      cardVersion: qrResult.version,
      sheetVariant: variant,
      cornerMarkers: null,
      answers,
      annotatedCanvas: annotated,
      error: null,
      warnings,
      timings,
    };
  }

  // 5. Perspective correction
  let workingCanvas: HTMLCanvasElement;
  const corrected = await timed('perspective', 'Corrigindo perspectiva', () => correctPerspective(cv, src, corners, expectedMarkerMm));
  (src as unknown as { delete: () => void }).delete();

  if (corrected) {
    const correctedCanvas = document.createElement('canvas');
    (cv as unknown as { imshow: (canvas: HTMLCanvasElement, mat: unknown) => void }).imshow(correctedCanvas, corrected);
    (corrected as unknown as { delete: () => void }).delete();
    workingCanvas = correctedCanvas;
  } else {
    warnings.push('Correção de perspectiva falhou. Usando imagem original.');
    workingCanvas = procCanvas;
  }

  // 6. Detect bubbles (batched getImageData)
  const { variant, answers } = await timed('bubbles', 'Lendo respostas', () => resolveAndDetect(workingCanvas));

  // 7. Draw annotations
  const annotated = await timed('annotation', 'Gerando visualização', () => drawAnnotations(workingCanvas, answers, objectiveCount, variant));

  timings.total = performance.now() - totalStart;
  onProgress?.({ step: 'done', label: 'Concluído', elapsedMs: timings.total });

  return {
    success: true,
    qrPayload: qrResult.payload,
    examId: qrResult.examId,
    cardVersion: qrResult.version,
    sheetVariant: variant,
    cornerMarkers: corners,
    answers,
    annotatedCanvas: annotated,
    error: null,
    warnings,
    timings,
  };
}

// ─── Correction against gabarito ─────────────────────────────────────────────

export function correctAnswers(
  omrAnswers: OmrAnswer[],
  gabarito: GabaritoAnswer[],
): CorrectionResult {
  const gabaritoMap = new Map<number, GabaritoAnswer>();
  for (const g of gabarito) {
    gabaritoMap.set(g.questionNumber, g);
  }

  let correctCount = 0;
  let wrongCount = 0;
  let blankCount = 0;
  let doubleCount = 0;
  let doubtfulCount = 0;
  let totalScore = 0;
  let maxScore = 0;

  const answers = omrAnswers.map((ans) => {
    const g = gabaritoMap.get(ans.questionNumber);
    const correctLabel = g?.correctLabel ?? '?';
    const score = g?.score ?? 0;
    maxScore += score;

    let isCorrect = false;
    let earnedScore = 0;

    // Regra de pontuação (professor, 2026-12-11): questão em branco,
    // rasurada/duvidosa ou com duas alternativas preenchidas conta
    // como ERRADA — zero na questão, sem parcial e sem ficar fora da
    // conta. Uma duvidosa só pontua se o professor conferir na revisão
    // e confirmar a alternativa (aí ela vira 'filled' pela edição
    // manual); registrada como está, vale zero mesmo se a alternativa
    // provável coincidir com o gabarito.
    switch (ans.status) {
      case 'filled':
        if (ans.selectedLabel === correctLabel) {
          isCorrect = true;
          correctCount++;
          earnedScore = score;
          totalScore += score;
        } else {
          wrongCount++;
        }
        break;
      case 'blank':
        blankCount++;
        wrongCount++;
        break;
      case 'double':
        doubleCount++;
        wrongCount++;
        break;
      case 'doubtful':
        doubtfulCount++;
        wrongCount++;
        break;
    }

    return {
      questionNumber: ans.questionNumber,
      selectedLabel: ans.selectedLabel,
      correctLabel,
      status: ans.status,
      isCorrect,
      score,
      earnedScore,
      confidence: ans.confidence,
    };
  });

  return {
    answers,
    correctCount,
    wrongCount,
    blankCount,
    doubleCount,
    doubtfulCount,
    totalScore,
    maxScore,
  };
}
