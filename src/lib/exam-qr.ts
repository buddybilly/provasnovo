/**
 * QR de identificação da avaliação.
 *
 * O QR está presente SOMENTE na folha de respostas (canto superior
 * direito do cabeçalho). Não há QR nas páginas de questões nem em nenhum
 * outro documento. O celular lê esse QR uma única vez para identificar a
 * avaliação e iniciar a correção em lote. Depois disso, as folhas do lote
 * são corrigidas como essa avaliação, sem identificar de novo, até o
 * professor encerrar o lote.
 *
 * Formato CURTO (desde 2026-12-12, relato do professor: "o QR Code não
 * é lido" na leitura ao vivo): `OP3:<base32 do UUID>` na folha otimizada
 * (v3.0) e `OP2:<base32 do UUID>` na oficial (v2.0). São 30 caracteres
 * no modo alfanumérico do QR → 25 módulos (nível M), contra 60 bytes /
 * 33 módulos do formato antigo. Com o QR maior (34mm na otimizada,
 * 32mm na oficial, zona de silêncio incluída), o módulo impresso passa
 * de 0,73mm para ~1,03mm (otimizada) — é o que o vídeo do celular
 * consegue resolver.
 *
 * Formato ANTIGO (folhas já impressas continuam legíveis — o parse
 * aceita os dois): `ODONTOPROVAS|exam=<uuid-da-avaliacao>|v=2.0`
 */

import jsQR from 'jsqr';
import QRCode from 'qrcode-generator';

// Base32 RFC 4648 sem padding: 16 bytes do UUID → 26 caracteres,
// todos dentro do alfabeto alfanumérico do QR (A–Z, 2–7).
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function uuidToBase32(uuid: string): string {
  const hex = uuid.replace(/-/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out; // 26 caracteres
}

function base32ToUuid(text: string): string | null {
  if (!/^[A-Z2-7]{26}$/.test(text)) return null;
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of text) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bytes.length !== 16) return null;
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function buildExamQrPayload(examId: string, version: string): string {
  if (UUID_RE.test(examId)) {
    const major = version.split('.')[0] || '3';
    return `OP${major}:${uuidToBase32(examId)}`;
  }
  // Id fora do formato UUID (testes): mantém o formato antigo legível.
  return `ODONTOPROVAS|exam=${examId}|v=${version}`;
}

export type ExamQrInfo = { examId: string | null; version: string | null };

/** Parse completo do QR (formato curto e antigo): id + versão da folha. */
export function parseExamQrPayloadDetailed(text: string): ExamQrInfo {
  const trimmed = text.trim();
  const short = /^OP([0-9]):([A-Z2-7]{26})$/.exec(trimmed);
  if (short) {
    return { examId: base32ToUuid(short[2]), version: `${short[1]}.0` };
  }
  let examId: string | null = null;
  let version: string | null = null;
  for (const part of trimmed.split('|')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (key === 'exam') examId = value || null;
    if (key === 'v') version = value || null;
  }
  return { examId, version };
}

/** Extrai o id da avaliação de um texto lido de QR; null se não for um QR de avaliação. */
export function parseExamQrPayload(text: string): string | null {
  return parseExamQrPayloadDetailed(text).examId;
}

/**
 * Matriz de módulos do QR da avaliação (nível M). Payload curto vai no
 * modo alfanumérico (25 módulos); o formato antigo, em bytes.
 */
export function examQrMatrix(payload: string): { moduleCount: number; cells: boolean[] } {
  const qr = QRCode(0, 'M');
  const addData = qr.addData as (data: string, mode?: string) => void;
  if (/^OP[0-9]:[A-Z2-7]{26}$/.test(payload)) addData.call(qr, payload, 'Alphanumeric');
  else addData.call(qr, payload);
  qr.make();
  const moduleCount = (qr as unknown as { getModuleCount: () => number }).getModuleCount();
  const isDark = (qr as unknown as { isDark: (r: number, c: number) => boolean }).isDark;
  const cells: boolean[] = [];
  for (let r = 0; r < moduleCount; r++) {
    for (let c = 0; c < moduleCount; c++) cells.push(isDark.call(qr, r, c));
  }
  return { moduleCount, cells };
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

function scaledCopy(canvas: HTMLCanvasElement, factor: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(canvas.width * factor));
  out.height = Math.max(1, Math.round(canvas.height * factor));
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.imageSmoothingEnabled = factor < 1;
    ctx.drawImage(canvas, 0, 0, out.width, out.height);
  }
  return out;
}

/**
 * Recorte da região onde o QR mora na folha (canto superior direito do
 * cabeçalho: borda direita a 17,9mm, topo a 22mm, até 34mm de lado),
 * com margem generosa para foto torta. Decodificar o recorte ampliado
 * é muito mais fácil para o jsQR do que a folha inteira.
 */
function qrRegionCrop(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const mm = canvas.width / 210;
  const x = Math.max(0, Math.round(canvas.width - (17.9 + 34 + 14) * mm));
  const y = 0;
  const w = canvas.width - x;
  const h = Math.min(canvas.height, Math.round((22 + 34 + 14) * mm));
  const out = document.createElement('canvas');
  out.width = Math.max(1, w);
  out.height = Math.max(1, h);
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (ctx) ctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
  return out;
}

/**
 * Lê o QR de identificação de uma foto (File da câmera). Devolve o id da
 * avaliação, ou null quando nenhum QR de avaliação foi encontrado na foto.
 */
export async function decodeExamQrFromFile(file: File): Promise<string | null> {
  const img = await loadImageFile(file);
  const canvas = imageToCanvas(img);
  // 1) Recorte da região do QR, em várias escalas.
  const crop = qrRegionCrop(canvas);
  let raw =
    tryDecode(crop) ??
    tryDecode(scaledCopy(crop, 2)) ??
    tryDecode(scaledCopy(crop, 3)) ??
    tryDecode(grayscale(scaledCopy(crop, 2)));
  // 2) Folha inteira (QR fora da posição esperada / foto muito torta).
  if (!raw) raw = tryDecode(canvas);
  if (!raw) raw = tryDecode(grayscale(scaledCopy(canvas, 1)));
  if (!raw && canvas.width < 1000) raw = tryDecode(scaledCopy(canvas, 2));
  if (!raw) raw = tryDecode(scaledCopy(canvas, 0.5));
  if (!raw) return null;
  return parseExamQrPayload(raw);
}
