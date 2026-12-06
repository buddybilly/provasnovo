/**
 * QR de identificação da avaliação.
 *
 * O QR está presente SOMENTE na folha oficial de respostas (canto superior
 * direito do cabeçalho). Não há QR nas páginas de questões nem em nenhum
 * outro documento. O celular lê esse QR uma única vez para identificar a
 * avaliação e iniciar a correção em lote. Depois disso, as folhas do lote
 * são corrigidas como essa avaliação, sem identificar de novo, até o
 * professor encerrar o lote.
 *
 * Formato do conteúdo (o mesmo do QrCodeBlock e do parseQRPayload do OMR):
 *   ODONTOPROVAS|exam=<uuid-da-avaliacao>|v=2.0
 */

import jsQR from 'jsqr';

export function buildExamQrPayload(examId: string, version: string): string {
  return `ODONTOPROVAS|exam=${examId}|v=${version}`;
}

/** Extrai o id da avaliação de um texto lido de QR; null se não for um QR de avaliação. */
export function parseExamQrPayload(text: string): string | null {
  const parts = text.split('|');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    if (part.slice(0, eqIdx).trim() === 'exam') {
      const value = part.slice(eqIdx + 1).trim();
      return value || null;
    }
  }
  return null;
}

function loadImageFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Não foi possível ler a foto.'));
    };
    img.src = url;
  });
}

function imageToCanvas(img: HTMLImageElement, maxSide = 1600): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function tryDecode(canvas: HTMLCanvasElement): string | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const code = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'attemptBoth',
  });
  return code?.data ?? null;
}

function grayscale(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;
  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    // Alongamento de contraste para destacar o QR no papel.
    const v = Math.max(0, Math.min(255, ((gray - 45) * 255) / 160));
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

/**
 * Lê o QR de identificação de uma foto (File da câmera). Devolve o id da
 * avaliação, ou null quando nenhum QR de avaliação foi encontrado na foto.
 */
export async function decodeExamQrFromFile(file: File): Promise<string | null> {
  const img = await loadImageFile(file);
  const canvas = imageToCanvas(img);
  let raw = tryDecode(canvas);
  if (!raw) raw = tryDecode(grayscale(canvas));
  if (!raw && canvas.width < 1000) {
    // Amplia fotos pequenas e tenta de novo.
    const big = document.createElement('canvas');
    big.width = canvas.width * 2;
    big.height = canvas.height * 2;
    const bctx = big.getContext('2d', { willReadFrequently: true });
    if (bctx) {
      bctx.imageSmoothingEnabled = false;
      bctx.drawImage(canvas, 0, 0, big.width, big.height);
      raw = tryDecode(big);
    }
  }
  if (!raw) return null;
  return parseExamQrPayload(raw);
}
