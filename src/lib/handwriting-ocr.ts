/**
 * Reconhecimento de escrita à mão no navegador (Tesseract.js, português).
 *
 * Usado na correção pelo celular para ler as respostas discursivas escritas
 * à mão nas linhas da prova. Roda 100% no aparelho do professor (sem
 * servidor e sem custo): o motor OCR e os dados de português são baixados
 * uma vez e guardados no cache do navegador.
 *
 * Limite honesto: OCR de escrita à mão não é perfeito — a precisão depende
 * da legibilidade da letra. Por isso o texto reconhecido é SEMPRE mostrado
 * para revisão e correção do professor antes de ser salvo; a correção por IA
 * usa o texto confirmado, não o texto cru do OCR.
 */

import { createWorker, PSM, type Worker } from 'tesseract.js';

export type OcrProgressHandler = (progress: number) => void;

let workerPromise: Promise<Worker> | null = null;
let currentProgress: OcrProgressHandler | null = null;

async function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const worker = await createWorker('por', undefined, {
        logger: (m) => {
          if (m.status === 'recognizing text' && currentProgress) {
            currentProgress(m.progress);
          }
        },
      });
      // Bloco uniforme de texto (a foto é a resposta escrita, não uma página).
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
      return worker;
    })();
    workerPromise.catch(() => {
      workerPromise = null;
    });
  }
  return workerPromise;
}

export async function terminateOcrWorker(): Promise<void> {
  if (!workerPromise) return;
  const worker = await workerPromise.catch(() => null);
  workerPromise = null;
  if (worker) await worker.terminate();
}

/**
 * Pré-carrega o motor OCR (Tesseract + português) em segundo plano.
 * Chamar quando o usuário abre a aba de discursivas, para a primeira
 * leitura não pagar o download do motor. Fire-and-forget: se falhar, o
 * recognizeHandwriting normal tenta de novo.
 */
export function warmUpOcr(): void {
  getWorker().catch(() => {});
}

/** Carrega a imagem de uma URL (blob/object URL ou data URL). */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Não foi possível ler a imagem.'));
    img.src = src;
  });
}

/**
 * Pré-processamento leve em canvas: redimensiona (lado maior ~2000px),
 * tons de cinza e alongamento de contraste para destacar a tinta no papel.
 * Melhora bastante a leitura de escrita à mão pelo Tesseract.
 */
function preprocess(img: HTMLImageElement): HTMLCanvasElement {
  const MAX_SIDE = 2000;
  const longSide = Math.max(img.naturalWidth, img.naturalHeight);
  const scale = Math.min(2.5, Math.max(1, MAX_SIDE / longSide));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;
  // Níveis: mapeia [45, 205] para [0, 255] — clareia o papel, escurece a tinta.
  const lo = 45;
  const hi = 205;
  const range = hi - lo;
  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const v = Math.max(0, Math.min(255, ((gray - lo) * 255) / range));
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

function cleanText(text: string): string {
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Reconhece o texto manuscrito de uma foto (URL, data URL ou blob URL).
 * Devolve o texto lido — cabe ao professor revisar antes de salvar.
 */
export async function recognizeHandwriting(
  imageSrc: string,
  onProgress?: OcrProgressHandler,
): Promise<string> {
  const img = await loadImage(imageSrc);
  const canvas = preprocess(img);
  currentProgress = onProgress ?? null;
  try {
    const worker = await getWorker();
    const { data } = await worker.recognize(canvas);
    return cleanText(data.text ?? '');
  } finally {
    currentProgress = null;
  }
}
