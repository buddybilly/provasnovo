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
const WORKER_URL = '/omr-worker.js?v=3.2.0';
const PROCESS_TIMEOUT_MS = 45000;
// Sem nenhum sinal do worker por este tempo = worker travado/morto
// (ex.: OOM do WASM no iPhone, que nem sempre dispara 'error').
// Rejeita com mensagem visível e recria o worker na próxima leitura,
// em vez de deixar a tela parada sem resultado e sem erro (2026-12-13).
const WORKER_INACTIVITY_MS = 25000;

let workerInstance: Worker | null = null;
let isProcessing = false;
// TODAS as leituras pendentes (ao vivo e foto). Antes, terminateWorker
// só rejeitava a da foto: a leitura ao vivo pendurada esperava o timeout
// inteiro com processingRef travado — tocar em capturar não fazia nada
// e nenhuma mensagem aparecia (falha silenciosa, 2026-12-13).
const pendingRejects = new Set<(error: Error) => void>();

function rejectAllPending(error: Error): void {
  const rejects = [...pendingRejects];
  pendingRejects.clear();
  for (const reject of rejects) reject(error);
}

function getWorker(): Worker | null {
  if (workerInstance) return workerInstance;
  if (typeof Worker === 'undefined') return null;
  try {
    const worker = new Worker(WORKER_URL);
    workerInstance = worker;
    // Worker que morre fora de uma leitura (ex.: no pré-aquecimento)
    // não pode ficar guardado como se estivesse vivo: a próxima leitura
    // postaria para um worker morto e nunca receberia resposta.
    worker.addEventListener('error', (err) => {
      if (workerInstance === worker) workerInstance = null;
      isProcessing = false;
      rejectAllPending(new Error(
        'O leitor de folhas parou (' + (err.message || 'erro no worker') +
        '). Toque em capturar/enviar de novo — ele será reiniciado.',
      ));
    });
    return worker;
  } catch {
    workerInstance = null;
    return null;
  }
}

function hardTerminateWorker(): void {
  if (workerInstance) {
    try { workerInstance.terminate(); } catch { /* já morto */ }
    workerInstance = null;
  }
  isProcessing = false;
}

/**
 * Pré-aquece o worker (jsQR + OpenCV) em segundo plano. Fire-and-forget:
 * se falhar, o process tenta de novo e relata o erro na tela.
 */
export function warmUpWorker(): void {
  const worker = getWorker();
  if (!worker) return;
  try {
    worker.postMessage({ type: 'warmup' });
  } catch {
    if (workerInstance === worker) workerInstance = null;
  }
}

export function isWorkerAvailable(): boolean {
  return typeof Worker !== 'undefined';
}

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
 * Núcleo único de leitura (ao vivo e foto). Garantias contra falha
 * silenciosa (2026-12-13: "não aparece escrito nada, só não sai o
 * resultado"):
 * - toda leitura termina em resultado OU erro com mensagem;
 * - watchdog de inatividade: worker sem dar sinal é dado como morto,
 *   encerrado e recriado na próxima tentativa;
 * - terminate/cancel rejeitam a leitura na hora (não no timeout);
 * - postMessage que lança (buffer destacado/clone) não trava o estado.
 */
function runWorkerProcess(
  imageData: ImageData,
  objectiveCount: number,
  onProgress: ((step: string, label: string) => void) | undefined,
  variant: OmrVariantMode,
): Promise<WorkerOmrResult> {
  const worker = getWorker();
  if (!worker) {
    return Promise.reject(new Error(
      'Não foi possível iniciar o leitor de folhas (Web Worker). ' +
      'Feche e reabra o app; se continuar, abra o endereço no navegador.',
    ));
  }
  if (isProcessing) {
    return Promise.reject(new Error('Já existe uma leitura em andamento. Aguarde o resultado ou toque em parar e tente de novo.'));
  }
  isProcessing = true;

  return new Promise<WorkerOmrResult>((resolve, reject) => {
    let settled = false;
    let inactivityId: ReturnType<typeof setTimeout> | null = null;
    let totalId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (inactivityId) clearTimeout(inactivityId);
      if (totalId) clearTimeout(totalId);
      worker.removeEventListener('message', onMessage);
      pendingRejects.delete(rejectPending);
    };
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      isProcessing = false;
      fn();
    };
    const rejectPending = (error: Error) => settle(() => reject(error));
    pendingRejects.add(rejectPending);

    const armWatchdog = () => {
      if (inactivityId) clearTimeout(inactivityId);
      inactivityId = setTimeout(() => {
        settle(() => {
          if (workerInstance === worker) hardTerminateWorker();
          reject(new Error(
            'O leitor de folhas não respondeu. Ele foi reiniciado — ' +
            'toque em capturar/enviar de novo.',
          ));
        });
      }, WORKER_INACTIVITY_MS);
    };
    armWatchdog();
    totalId = setTimeout(() => {
      settle(() => {
        if (workerInstance === worker) hardTerminateWorker();
        reject(new Error('A leitura demorou demais e foi interrompida. Tente de novo com a folha bem enquadrada.'));
      });
    }, PROCESS_TIMEOUT_MS);

    const onMessage = (e: MessageEvent) => {
      if (settled) return;
      const msg = e.data;
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'progress') {
        armWatchdog();
        onProgress?.(msg.step, msg.label);
        return;
      }
      if (msg.type === 'result') {
        settle(() => resolve(msg as WorkerOmrResult));
      } else if (msg.type === 'error') {
        settle(() => reject(new Error(msg.message || 'Erro no leitor de folhas.')));
      }
      // warmup-ready/warmup-error: ignorar (não são desta leitura).
    };
    worker.addEventListener('message', onMessage);

    try {
      worker.postMessage(
        { type: 'process', imageData, width: imageData.width, height: imageData.height, objectiveCount, variant },
        [imageData.data.buffer],
      );
    } catch (err) {
      settle(() => reject(new Error(
        'Não foi possível enviar a imagem ao leitor: ' +
        (err instanceof Error ? err.message : String(err)) + '. Tente de novo.',
      )));
    }
  });
}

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
      'Este navegador não suporta Web Workers, necessários para ler a folha. ' +
      'Abra o endereço no Chrome ou Safari atualizado.',
    );
  }
  onProgress?.({ step: 'loading', label: 'Carregando imagem', elapsedMs: 0 });
  const imageData = imageElementToImageData(imageSource);
  if (!imageData) {
    return {
      success: false, qrPayload: null, examId: null, cardVersion: null,
      sheetVariant: null, cornerMarkers: null, answers: [],
      annotatedCanvas: null,
      error: 'Não foi possível extrair dados da imagem. Envie a foto de novo (JPG ou PNG).',
      warnings: [],
    };
  }
  if (shouldCancel?.()) throw new Error('Processamento cancelado pelo usuário.');
  const wr = await runWorkerProcess(
    imageData, objectiveCount,
    (step, label) => onProgress?.({ step: step as never, label, elapsedMs: 0 }),
    variant,
  );
  const omrResult = workerResultToOmrResult(wr);
  omrResult.timings = { total: performance.now() - totalStart };
  onProgress?.({ step: 'done', label: 'Concluído', elapsedMs: performance.now() - totalStart });
  return omrResult;
}

export function processViaWorker(
  imageData: ImageData,
  objectiveCount: number,
  onProgress?: (step: string, label: string) => void,
  variant: OmrVariantMode = 'auto',
): Promise<WorkerOmrResult> {
  return runWorkerProcess(imageData, objectiveCount, onProgress, variant);
}

/** Cancela a leitura em andamento e encerra o worker (recriado depois). */
export function cancelWorkerProcessing(): void {
  if (workerInstance) {
    try { workerInstance.postMessage({ type: 'cancel' }); } catch { /* morto */ }
  }
  rejectAllPending(new Error('Processamento cancelado pelo usuário.'));
  hardTerminateWorker();
}

/**
 * Encerra o worker. Rejeita TODAS as leituras pendentes na hora, para
 * nenhuma tela ficar esperando sem resultado e sem mensagem.
 */
export function terminateWorker(): void {
  rejectAllPending(new Error('Leitura interrompida. Toque em capturar/enviar de novo.'));
  hardTerminateWorker();
}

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
