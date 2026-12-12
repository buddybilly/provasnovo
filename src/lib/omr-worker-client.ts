/**
 * OMR Worker Client — wraps the Web Worker in a Promise-based API.
 *
 * Sends ImageData to the worker (transferable for zero-copy), receives plain
 * data back. NEVER falls back to main-thread OpenCV — if the worker is
 * unavailable, processing is rejected with a clear error so the UI can show
 * an appropriate message and preserve the uploaded image.
 */

import {
  type OmrAnswer,
  type OmrResult,
  type CornerMarkers,
  type ProgressCallback,
} from '@/lib/omr-processor';
import type { OmrSheetVariant, OmrVariantMode } from '@/lib/omr-layout';

export type WorkerOmrResult = {
  success: boolean;
  answers: OmrAnswer[];
  warnings: string[];
  qrPayload: string | null;
  examId: string | null;
  cardVersion: string | null;
  /** Variante da folha usada na leitura ('oficial' v2.0 ou 'celular' v3.0). */
  sheetVariant: OmrSheetVariant | null;
  cornerMarkers: CornerMarkers;
  alignment?: { method: string; quality: number | null } | null;
  annotatedImageData: ImageData | null;
};

// Versão na URL: arquivo público sem hash ficava preso no cache HTTP
// do celular — o professor testou com worker antigo sem perceber
// (2026-12-12). Subir esta versão a cada mudança nos workers.
const WORKER_URL = '/omr-worker.js?v=3.1.0';
const PROCESS_TIMEOUT_MS = 30000;

let workerInstance: Worker | null = null;
let isProcessing = false;
let pendingReject: ((error: Error) => void) | null = null;
let activeTimeoutId: ReturnType<typeof setTimeout> | null = null;

function getWorker(): Worker | null {
  if (workerInstance) return workerInstance;
  if (typeof Worker === 'undefined') return null;
  try {
    workerInstance = new Worker(WORKER_URL);
    return workerInstance;
  } catch (e) {
    // CSP or security policy may block worker creation
    workerInstance = null;
    return null;
  }
}

/**
 * Hard-cancel: immediately terminate the worker and release all resources.
 * Use when the worker may be stuck in WASM and won't check a cancel message.
 */
function hardTerminateWorker(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  isProcessing = false;
}

/**
 * Pré-aquece o worker: cria o Web Worker e pede o carregamento do jsQR e
 * do OpenCV em segundo plano. Chamar quando o usuário entra na correção
 * (abre a câmera ao vivo ou a página de correção), para a primeira leitura
 * não pagar o download/compilação do OpenCV (~11 MB de WASM) no meio da
 * captura. O 'process' posterior reutiliza as mesmas promises em cache no
 * worker. Fire-and-forget: se o aquecimento falhar, o process normal tenta
 * carregar de novo e relata o erro como antes.
 */
export function warmUpWorker(): void {
  const worker = getWorker();
  if (!worker) return;
  try {
    worker.postMessage({ type: 'warmup' });
  } catch {
    // Worker indisponível — o process normal vai relatar o erro.
  }
}

/**
 * Check if Web Worker support is available. Call this before attempting
 * processing to decide whether to show the upload UI or an unsupported-browser
 * message.
 */
export function isWorkerAvailable(): boolean {
  return typeof Worker !== 'undefined';
}

/**
 * Convert an HTMLImageElement or HTMLCanvasElement to ImageData at a capped
 * resolution. Handles EXIF orientation if the browser already applied it
 * (createImageBitmap with imageOrientation: 'from-image' should have been
 * used upstream when loading the file).
 */
function imageElementToImageData(
  source: HTMLImageElement | HTMLCanvasElement,
  maxDim = 1600,
): ImageData | null {
  let iw: number, ih: number;
  if (source instanceof HTMLImageElement) {
    iw = source.naturalWidth || source.width;
    ih = source.naturalHeight || source.height;
  } else {
    iw = source.width;
    ih = source.height;
  }
  if (iw === 0 || ih === 0) return null;

  const scale = Math.min(1, maxDim / Math.max(iw, ih));
  const w = Math.round(iw * scale);
  const h = Math.round(ih * scale);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, w, h);

  try {
    return ctx.getImageData(0, 0, w, h);
  } catch {
    return null;
  }
}

/**
 * Process an uploaded image (HTMLImageElement) via the Web Worker.
 *
 * All OpenCV and jsQR work runs in the worker thread, keeping the UI
 * responsive. If the worker is unavailable, rejects with a clear error —
 * never falls back to main-thread OpenCV.
 */
export async function processUploadViaWorker(
  imageSource: HTMLImageElement | HTMLCanvasElement,
  objectiveCount: number,
  onProgress?: ProgressCallback,
  shouldCancel?: () => boolean,
  variant: OmrVariantMode = 'auto',
): Promise<OmrResult> {
  const totalStart = performance.now();

  if (!isWorkerAvailable()) {
    throw new Error(
      'Este navegador não suporta Web Workers, que são necessários para o processamento de cartões-resposta. ' +
      'Tente um navegador moderno como Chrome, Firefox, Safari ou Edge.',
    );
  }

  // Prevent two simultaneous operations on the same worker
  if (isProcessing) {
    throw new Error('Já existe um processamento em andamento. Aguarde ou canule antes de iniciar outro.');
  }
  isProcessing = true;

  // Convert image to ImageData on the main thread (fast, no OpenCV)
  onProgress?.({ step: 'loading', label: 'Carregando imagem', elapsedMs: 0 });
  const loadStart = performance.now();
  const imageData = imageElementToImageData(imageSource);
  if (!imageData) {
    isProcessing = false;
    return {
      success: false,
      qrPayload: null,
      examId: null,
      cardVersion: null,
      sheetVariant: null,
      cornerMarkers: null,
      answers: [],
      annotatedCanvas: null,
      error: 'Não foi possível extrair dados da imagem.',
      warnings: [],
    };
  }
  onProgress?.({ step: 'loading', label: 'Carregando imagem', elapsedMs: performance.now() - loadStart });

  if (shouldCancel?.()) {
    isProcessing = false;
    throw new Error('Processamento cancelado pelo usuário.');
  }

  const worker = getWorker();

  if (!worker) {
    isProcessing = false;
    throw new Error(
      'Não foi possível iniciar o processamento em segundo plano (Web Worker). ' +
      'Isto pode ocorrer por restrições de segurança (CSP) do navegador ou servidor. ' +
      'Verifique se o arquivo /omr-worker.js está acessível e tente novamente.',
    );
  }

  return new Promise<OmrResult>((resolve, reject) => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (workerInstance) {
        workerInstance.removeEventListener('message', onMessage);
        workerInstance.removeEventListener('error', onError);
      }
    };

    const finalize = () => {
      cleanup();
      isProcessing = false;
      pendingReject = null;
      activeTimeoutId = null;
    };

    pendingReject = reject;

    activeTimeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      finalize();
      // Hard-terminate the stuck worker — releases all WASM memory
      hardTerminateWorker();
      reject(new Error(
        'Timeout: o processamento demorou mais de ' + (PROCESS_TIMEOUT_MS / 1000) +
        's e foi interrompido. Tente novamente.',
      ));
    }, PROCESS_TIMEOUT_MS);
    timeoutId = activeTimeoutId;

    const onMessage = (e: MessageEvent) => {
      if (settled) return;
      const msg = e.data;

      if (msg.type === 'progress') {
        onProgress?.({ step: msg.step, label: msg.label, elapsedMs: 0 });
        return;
      }

      if (msg.type === 'result') {
        settled = true;
        finalize();

        const wr = msg as WorkerOmrResult;
        const omrResult = workerResultToOmrResult(wr);
        omrResult.timings = { total: performance.now() - totalStart };
        onProgress?.({ step: 'done', label: 'Concluído', elapsedMs: performance.now() - totalStart });
        resolve(omrResult);
      } else if (msg.type === 'error') {
        settled = true;
        finalize();
        reject(new Error(msg.message));
      }
    };

    const onError = (err: ErrorEvent) => {
      if (settled) return;
      settled = true;
      finalize();
      // Worker crashed or CSP blocked script load — hard-terminate and recreate
      hardTerminateWorker();
      const detail = err.message || (err.filename ? `${err.filename}:${err.lineno}` : '') || 'erro desconhecido';
      reject(new Error(
        'Erro ao processar no worker: ' + detail +
        '. Se o problema persistir, pode ser uma restrição de segurança (CSP) do navegador.',
      ));
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);

    // Transfer the underlying ArrayBuffer for zero-copy performance
    const transferables = [imageData.data.buffer];
    worker.postMessage(
      {
        type: 'process',
        imageData,
        width: imageData.width,
        height: imageData.height,
        objectiveCount,
        variant,
      },
      transferables,
    );
  });
}

/**
 * Cancel any in-progress worker processing.
 *
 * Sends a cancel message first (cooperative cancel — worker checks at each
 * stage). Then immediately hard-terminates the worker to guarantee no
 * pending operations remain, even if the worker is stuck in WASM and can't
 * check the message. The next processUploadViaWorker call will create a
 * fresh worker.
 */
export function cancelWorkerProcessing(): void {
  if (workerInstance) {
    try {
      workerInstance.postMessage({ type: 'cancel' });
    } catch {
      // Worker may already be dead — ignore
    }
  }
  // Clear the pending timeout so it doesn't fire after we've already rejected
  if (activeTimeoutId) {
    clearTimeout(activeTimeoutId);
    activeTimeoutId = null;
  }
  // Reject the pending promise so the UI can exit the processing state
  // immediately, rather than waiting for the 30s timeout.
  if (pendingReject) {
    pendingReject(new Error('Processamento cancelado pelo usuário.'));
    pendingReject = null;
  }
  // Hard-terminate to release all resources immediately
  hardTerminateWorker();
}

/**
 * Process an ImageData via the Web Worker. The ImageData buffer is transferred
 * (not copied), so the caller must not use it after calling this function.
 *
 * Rejects if the worker is unavailable — does NOT fall back to main thread.
 * onProgress (opcional) recebe as etapas reais do worker ("Detectando QR…",
 * "Corrigindo perspectiva…", "Lendo bolhas…") para a interface mostrar o
 * que está acontecendo em vez de um "Processando..." parado.
 */
export function processViaWorker(
  imageData: ImageData,
  objectiveCount: number,
  onProgress?: (step: string, label: string) => void,
  variant: OmrVariantMode = 'auto',
): Promise<WorkerOmrResult> {
  const worker = getWorker();

  if (!worker) {
    return Promise.reject(new Error(
      'Web Worker não disponível. O processamento de cartões-resposta requer um navegador com suporte a Web Workers.',
    ));
  }

  return new Promise((resolve, reject) => {
    let settled = false;

    const timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.terminate();
      workerInstance = null;
      reject(new Error('Timeout: o processamento demorou mais de ' + (PROCESS_TIMEOUT_MS / 1000) + 's.'));
    }, PROCESS_TIMEOUT_MS);

    const onMessage = (e: MessageEvent) => {
      if (settled) return;
      const msg = e.data;
      if (msg.type === 'progress') {
        onProgress?.(msg.step, msg.label);
        return;
      }
      if (msg.type === 'result') {
        settled = true;
        clearTimeout(timeoutId);
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        resolve(msg as WorkerOmrResult);
      } else if (msg.type === 'error') {
        settled = true;
        clearTimeout(timeoutId);
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        reject(new Error(msg.message));
      }
    };

    const onError = (err: ErrorEvent) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      reject(new Error('Erro no worker: ' + (err.message || err.filename || 'erro desconhecido')));
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);

    const transferables = [imageData.data.buffer];
    worker.postMessage(
      {
        type: 'process',
        imageData,
        width: imageData.width,
        height: imageData.height,
        objectiveCount,
        variant,
      },
      transferables,
    );
  });
}

/**
 * Convert a WorkerOmrResult (with ImageData) to an OmrResult (with HTMLCanvasElement)
 * so it can be consumed by the existing OmrReviewPanel.
 */
export function workerResultToOmrResult(wr: WorkerOmrResult): OmrResult {
  let annotatedCanvas: HTMLCanvasElement | null = null;
  if (wr.annotatedImageData) {
    annotatedCanvas = document.createElement('canvas');
    annotatedCanvas.width = wr.annotatedImageData.width;
    annotatedCanvas.height = wr.annotatedImageData.height;
    const ctx = annotatedCanvas.getContext('2d');
    if (ctx) ctx.putImageData(wr.annotatedImageData, 0, 0);
  }

  return {
    success: wr.success,
    qrPayload: wr.qrPayload,
    examId: wr.examId,
    cardVersion: wr.cardVersion,
    sheetVariant: wr.sheetVariant ?? null,
    cornerMarkers: wr.cornerMarkers,
    alignment: wr.alignment ?? null,
    answers: wr.answers,
    annotatedCanvas,
    error: null,
    warnings: wr.warnings,
  };
}

/**
 * Terminate the worker and release resources. Call on unmount or emergency exit.
 * The next processViaWorker/processUploadViaWorker call will create a fresh worker.
 */
export function terminateWorker(): void {
  if (activeTimeoutId) {
    clearTimeout(activeTimeoutId);
    activeTimeoutId = null;
  }
  if (pendingReject) {
    pendingReject(new Error('Processamento interrompido.'));
    pendingReject = null;
  }
  hardTerminateWorker();
}

/**
 * Capture a video frame as ImageData (suitable for transfer to the worker).
 * Returns null if the video isn't ready.
 */
export function captureVideoFrameImageData(
  video: HTMLVideoElement,
  maxDim = 1600,
): ImageData | null {
  if (video.readyState < 2) return null;
  if (video.videoWidth === 0 || video.videoHeight === 0) return null;

  let w = video.videoWidth;
  let h = video.videoHeight;
  if (w > maxDim || h > maxDim) {
    const scale = maxDim / Math.max(w, h);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  try {
    ctx.drawImage(video, 0, 0, w, h);
  } catch {
    return null;
  }

  try {
    return ctx.getImageData(0, 0, w, h);
  } catch {
    return null;
  }
}
