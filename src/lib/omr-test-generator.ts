/**
 * OMR Test Generator — Synthetic cartão-resposta v1.0 images for validation
 *
 * Generates canvas images matching the exact pixel layout of ExamPdfDocument's
 * cartão-resposta, with realistic bubble fillings, QR code, corner markers,
 * and optional distortions (rotation, noise, lighting gradient, blur, scale).
 *
 * These images feed directly into processAnswerCard() — the real OMR pipeline —
 * producing end-to-end validation evidence without requiring physical printing.
 */

import QRCode from 'qrcode-generator';
import type { OmrAnswer } from '@/lib/omr-processor';

// ─── Layout constants (must match omr-processor.ts exactly) ──────────────────
// Measured from the official institutional model (p. 1): side margins 17,9mm,
// table top at 119,9mm (first data row top 127,8mm), header 7,9mm, rows 10mm,
// tables 76mm wide with a 10mm gap, Nº column 12mm, bubbles 7mm centered in
// their 12,8mm column (first bubble center 132,8mm from the page top).

const A4_W_MM = 210;
const A4_H_MM = 297;
const DPI = 150;
const MM_TO_PX = (mm: number) => Math.round((mm / 25.4) * DPI);

const PAGE_W = MM_TO_PX(A4_W_MM); // 1240
const PAGE_H = MM_TO_PX(A4_H_MM); // 1754

const PAD_LEFT = MM_TO_PX(17.9);
const PAD_TOP = MM_TO_PX(16);
const GRID_TOP_OFFSET = MM_TO_PX(111.8);
const BUBBLE_D = MM_TO_PX(7);
const BUBBLE_SPACING = MM_TO_PX(12.8);
const ROW_HEIGHT = MM_TO_PX(10);
const COL_GAP = MM_TO_PX(10);
const COL_WIDTH = MM_TO_PX(76);
const QNUM_WIDTH = MM_TO_PX(12);
const BUBBLE_GAP_PX = 0;

const CORNER_SIZE = MM_TO_PX(16);
const CORNER_OFFSET_X = MM_TO_PX(5);
const CORNER_OFFSET_Y = MM_TO_PX(6);
const CORNER_INNER_OFFSET = MM_TO_PX(3);
const CORNER_INNER_SIZE = MM_TO_PX(10);

const QR_SIZE_MM = 30;
const QR_PX = MM_TO_PX(QR_SIZE_MM);

const LABELS = ['A', 'B', 'C', 'D', 'E'];

// ─── Types ───────────────────────────────────────────────────────────────────

export type FillPattern = Record<number, string | null>;
// questionNumber → label ('A'..'E') or null (blank)

export type Distortion = {
  rotationDeg?: number;
  noiseLevel?: number; // 0-100
  lightingGradient?: number; // 0-1, darkening from one side
  blurRadius?: number; // pixels
  scaleFactor?: number; // <1 = smaller image (lower quality)
  shiftX?: number; // pixels to shift content
  shiftY?: number;
};

export type TestScenario = {
  id: string;
  name: string;
  description: string;
  examId: string;
  objectiveCount: number;
  fillPattern: FillPattern;
  distortion: Distortion;
  expectedQr: boolean;
};

export type TestResult = {
  scenario: TestScenario;
  generatedCanvas: HTMLCanvasElement;
  omrSuccess: boolean;
  qrDetected: boolean;
  cornerMarkersFound: boolean;
  answers: OmrAnswer[];
  expectedAnswers: FillPattern;
  mismatches: Array<{ qNum: number; expected: string | null; got: string | null; status: string }>;
  correctReads: number;
  totalQuestions: number;
  warnings: string[];
  error: string | null;
};

// ─── QR Code rendering ───────────────────────────────────────────────────────

function drawQrCode(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, payload: string) {
  const qr = QRCode(0, 'M');
  qr.addData(payload);
  qr.make();
  const moduleCount = qr.getModuleCount();
  const moduleSize = size / moduleCount;

  ctx.fillStyle = '#000';
  for (let r = 0; r < moduleCount; r++) {
    for (let c = 0; c < moduleCount; c++) {
      if (qr.isDark(r, c)) {
        ctx.fillRect(
          Math.round(x + c * moduleSize),
          Math.round(y + r * moduleSize),
          Math.ceil(moduleSize),
          Math.ceil(moduleSize),
        );
      }
    }
  }
}

// ─── Corner marker rendering ─────────────────────────────────────────────────

function drawCornerMarker(
  ctx: CanvasRenderingContext2D,
  position: 'tl' | 'tr' | 'bl' | 'br',
) {
  const w = PAGE_W;
  const h = PAGE_H;
  const cs = CORNER_SIZE;
  const inner = CORNER_INNER_SIZE;
  const off = CORNER_INNER_OFFSET;

  let x = CORNER_OFFSET_X;
  let y = CORNER_OFFSET_Y;
  if (position === 'tr') { x = w - CORNER_OFFSET_X - cs; }
  if (position === 'bl') { y = h - CORNER_OFFSET_Y - cs; }
  if (position === 'br') { x = w - CORNER_OFFSET_X - cs; y = h - CORNER_OFFSET_Y - cs; }

  // Draw L-shaped border (matching CSS omr-corner-inner, 3px thick so the
  // marker survives blurry photos instead of fragmenting)
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 3;
  ctx.beginPath();

  // Each corner has two sides of the square drawn
  const ix = x + off;
  const iy = y + off;
  const is = inner;

  if (position === 'tl') {
    // top + left sides
    ctx.moveTo(ix, iy + is);
    ctx.lineTo(ix, iy);
    ctx.lineTo(ix + is, iy);
  } else if (position === 'tr') {
    // top + right sides
    ctx.moveTo(ix, iy);
    ctx.lineTo(ix + is, iy);
    ctx.lineTo(ix + is, iy + is);
  } else if (position === 'bl') {
    // bottom + left sides
    ctx.moveTo(ix, iy + is);
    ctx.lineTo(ix, iy);
    // Actually bottom + left: left side + bottom side
    ctx.moveTo(ix, iy);
    ctx.lineTo(ix, iy + is);
    ctx.lineTo(ix + is, iy + is);
  } else {
    // bottom + right sides
    ctx.moveTo(ix + is, iy);
    ctx.lineTo(ix + is, iy + is);
    ctx.lineTo(ix, iy + is);
  }
  ctx.stroke();

  // Also draw as filled black rectangles for better OpenCV detection
  // Draw a solid L-shape
  ctx.fillStyle = '#000';
  const barW = 2;
  if (position === 'tl') {
    ctx.fillRect(ix, iy, is, barW); // top bar
    ctx.fillRect(ix, iy, barW, is); // left bar
  } else if (position === 'tr') {
    ctx.fillRect(ix, iy, is, barW); // top bar
    ctx.fillRect(ix + is - barW, iy, barW, is); // right bar
  } else if (position === 'bl') {
    ctx.fillRect(ix, iy + is - barW, is, barW); // bottom bar
    ctx.fillRect(ix, iy, barW, is); // left bar
  } else {
    ctx.fillRect(ix, iy + is - barW, is, barW); // bottom bar
    ctx.fillRect(ix + is - barW, iy, barW, is); // right bar
  }
}

// ─── Bubble rendering ────────────────────────────────────────────────────────

function drawBubble(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  fillType: 'empty' | 'filled' | 'partial' | 'crossed',
) {
  // Draw empty bubble circle — thick ring (~0,5mm at 150 DPI) to match
  // the printed sheet (.omr-sheet-bubble, border 2px) and survive photos.
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  if (fillType === 'filled') {
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 1, 0, Math.PI * 2);
    ctx.fill();
  } else if (fillType === 'partial') {
    // Fill ~50% of the bubble
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(cx, cy, (radius - 1) * 0.6, 0, Math.PI * 2);
    ctx.fill();
  } else if (fillType === 'crossed') {
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - radius * 0.6, cy - radius * 0.6);
    ctx.lineTo(cx + radius * 0.6, cy + radius * 0.6);
    ctx.moveTo(cx + radius * 0.6, cy - radius * 0.6);
    ctx.lineTo(cx - radius * 0.6, cy + radius * 0.6);
    ctx.stroke();
  }
}

// ─── Text rendering helpers ──────────────────────────────────────────────────

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  font: string,
  color = '#000',
) {
  ctx.fillStyle = color;
  ctx.font = font;
  ctx.fillText(text, x, y);
}

// ─── Main card generator ─────────────────────────────────────────────────────

export function generateTestCard(
  examId: string,
  objectiveCount: number,
  fillPattern: FillPattern,
  distortion: Distortion = {},
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W;
  canvas.height = PAGE_H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);

  // Corner markers
  drawCornerMarker(ctx, 'tl');
  drawCornerMarker(ctx, 'tr');
  drawCornerMarker(ctx, 'bl');
  drawCornerMarker(ctx, 'br');

  // QR Code
  const qrPayload = `ODONTOPROVAS|exam=${examId}|v=2.0`;
  const qrX = PAGE_W - PAD_LEFT - QR_PX - MM_TO_PX(2);
  const qrY = PAD_TOP;
  // White background for QR
  ctx.fillStyle = '#fff';
  ctx.fillRect(qrX - 2, qrY - 2, QR_PX + 4, QR_PX + 4);
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 2;
  ctx.strokeRect(qrX - 2, qrY - 2, QR_PX + 4, QR_PX + 4);
  drawQrCode(ctx, qrX, qrY, QR_PX, qrPayload);

  // Title
  drawText(ctx, 'CARTÃO-RESPOSTA', PAD_LEFT, PAD_TOP + MM_TO_PX(8), `bold ${MM_TO_PX(5)}px Arial`);
  drawText(ctx, 'Leitura automática — ODONTOPROVAS IA', PAD_LEFT, PAD_TOP + MM_TO_PX(12), `${MM_TO_PX(3)}px Arial`, '#555');

  // Exam ID bar
  const idBarY = PAD_TOP + MM_TO_PX(35);
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(PAD_LEFT, idBarY, PAGE_W - 2 * PAD_LEFT, MM_TO_PX(8));
  const shortId = examId.slice(0, 8).toUpperCase();
  drawText(ctx, `Avaliação: ${shortId}  |  Modelo: v2.0  |  Objetivas: ${objectiveCount}`,
    PAD_LEFT + MM_TO_PX(2), idBarY + MM_TO_PX(5), `${MM_TO_PX(3)}px Courier New`, '#000');

  // Student info
  const siY = idBarY + MM_TO_PX(14);
  drawText(ctx, 'Nome completo:', PAD_LEFT, siY + MM_TO_PX(3), `${MM_TO_PX(4)}px Arial`, '#333');
  ctx.strokeStyle = '#000';
  ctx.beginPath();
  ctx.moveTo(PAD_LEFT + MM_TO_PX(30), siY + MM_TO_PX(3));
  ctx.lineTo(PAGE_W - PAD_LEFT, siY + MM_TO_PX(3));
  ctx.stroke();

  drawText(ctx, 'Matrícula:', PAD_LEFT, siY + MM_TO_PX(8), `${MM_TO_PX(4)}px Arial`, '#333');
  ctx.beginPath();
  ctx.moveTo(PAD_LEFT + MM_TO_PX(22), siY + MM_TO_PX(8));
  ctx.lineTo(PAD_LEFT + MM_TO_PX(60), siY + MM_TO_PX(8));
  ctx.stroke();

  // Instructions box
  const instY = siY + MM_TO_PX(14);
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(PAD_LEFT, instY, PAGE_W - 2 * PAD_LEFT, MM_TO_PX(22));
  drawText(ctx, 'INSTRUÇÕES DE PREENCHIMENTO', PAD_LEFT + MM_TO_PX(2), instY + MM_TO_PX(4), `bold ${MM_TO_PX(3)}px Arial`);
  drawText(ctx, '• Use caneta preta ou lápis 2B', PAD_LEFT + MM_TO_PX(2), instY + MM_TO_PX(8), `${MM_TO_PX(3)}px Arial`);
  drawText(ctx, '• Preencha completamente o círculo', PAD_LEFT + MM_TO_PX(2), instY + MM_TO_PX(12), `${MM_TO_PX(3)}px Arial`);
  drawText(ctx, '• Marque apenas uma alternativa', PAD_LEFT + MM_TO_PX(2), instY + MM_TO_PX(16), `${MM_TO_PX(3)}px Arial`);

  // Example bubbles in instructions
  const exY = instY + MM_TO_PX(19);
  const exR = MM_TO_PX(3.5);
  drawBubble(ctx, PAD_LEFT + MM_TO_PX(5), exY, exR, 'filled');
  drawText(ctx, 'Correto', PAD_LEFT + MM_TO_PX(7), exY + MM_TO_PX(1.5), `${MM_TO_PX(2.5)}px Arial`, '#555');
  drawBubble(ctx, PAD_LEFT + MM_TO_PX(25), exY, exR, 'partial');
  drawText(ctx, 'Incompleto', PAD_LEFT + MM_TO_PX(27), exY + MM_TO_PX(1.5), `${MM_TO_PX(2.5)}px Arial`, '#555');

  // Answer grid
  const perCol = Math.ceil(objectiveCount / 2);

  for (let qIdx = 0; qIdx < objectiveCount; qIdx++) {
    const col = Math.floor(qIdx / perCol);
    const rowInCol = qIdx % perCol;

    const colX = PAD_LEFT + col * (COL_WIDTH + COL_GAP);
    const qNum = (qIdx + 1).toString().padStart(2, '0');
    const bubblesStartX = colX + QNUM_WIDTH + BUBBLE_GAP_PX;
    const rowY = PAD_TOP + GRID_TOP_OFFSET + rowInCol * ROW_HEIGHT;

    // Question number — bold and slightly larger (4,5mm) to match the
    // printed sheet (td.omr-sheet-numcol, 13px bold).
    drawText(ctx, qNum, colX, rowY + ROW_HEIGHT * 0.5, `bold ${MM_TO_PX(4.5)}px Courier New`);

    // Bubbles
    const fillForQ = fillPattern[qIdx + 1];

    for (let bIdx = 0; bIdx < LABELS.length; bIdx++) {
      const bx = bubblesStartX + bIdx * BUBBLE_SPACING + BUBBLE_SPACING / 2;
      const by = rowY + ROW_HEIGHT / 2;
      const label = LABELS[bIdx];

      let fillType: 'empty' | 'filled' | 'partial' | 'crossed' = 'empty';
      if (fillForQ === label) {
        fillType = 'filled';
      } else if (typeof fillForQ === 'string' && fillForQ.includes('+') && fillForQ.includes(label)) {
        // Double marking: "A+B" means both A and B filled
        fillType = 'filled';
      } else if (fillForQ === `partial-${label}`) {
        fillType = 'partial';
      } else if (fillForQ === `crossed-${label}`) {
        fillType = 'crossed';
      }

      drawBubble(ctx, bx, by, BUBBLE_D / 2, fillType);

      // Label below bubble
      drawText(ctx, label, bx - MM_TO_PX(1.5), by + BUBBLE_D / 2 + MM_TO_PX(3), `bold ${MM_TO_PX(2.5)}px Courier New`);
    }
  }

  // Footer
  const footerY = PAGE_H - MM_TO_PX(20);
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(PAD_LEFT, footerY);
  ctx.lineTo(PAGE_W - PAD_LEFT, footerY);
  ctx.stroke();
  drawText(ctx, 'Assinatura do aluno:', PAD_LEFT, footerY + MM_TO_PX(5), `${MM_TO_PX(3)}px Arial`);
  ctx.beginPath();
  ctx.moveTo(PAD_LEFT + MM_TO_PX(28), footerY + MM_TO_PX(5));
  ctx.lineTo(PAD_LEFT + MM_TO_PX(80), footerY + MM_TO_PX(5));
  ctx.stroke();
  drawText(ctx, `Modelo v2.0 · ID: ${shortId}`, PAGE_W - PAD_LEFT - MM_TO_PX(40), footerY + MM_TO_PX(5), `${MM_TO_PX(3)}px Arial`, '#333');

  // Apply distortions
  return applyDistortions(canvas, distortion);
}

// ─── Distortion functions ────────────────────────────────────────────────────

function applyDistortions(canvas: HTMLCanvasElement, d: Distortion): HTMLCanvasElement {
  let result = canvas;

  if (d.rotationDeg && d.rotationDeg !== 0) {
    result = applyRotation(result, d.rotationDeg);
  }

  if (d.scaleFactor && d.scaleFactor < 1) {
    result = applyScale(result, d.scaleFactor);
  }

  if (d.shiftX || d.shiftY) {
    result = applyShift(result, d.shiftX ?? 0, d.shiftY ?? 0);
  }

  if (d.blurRadius && d.blurRadius > 0) {
    result = applyBlur(result, d.blurRadius);
  }

  if (d.lightingGradient && d.lightingGradient > 0) {
    result = applyLightingGradient(result, d.lightingGradient);
  }

  if (d.noiseLevel && d.noiseLevel > 0) {
    result = applyNoise(result, d.noiseLevel);
  }

  return result;
}

function applyRotation(canvas: HTMLCanvasElement, deg: number): HTMLCanvasElement {
  const rad = (deg * Math.PI) / 180;
  const w = canvas.width;
  const h = canvas.height;
  const newW = Math.ceil(Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad)));
  const newH = Math.ceil(Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad)));

  const out = document.createElement('canvas');
  out.width = newW;
  out.height = newH;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, newW, newH);
  ctx.translate(newW / 2, newH / 2);
  ctx.rotate(rad);
  ctx.drawImage(canvas, -w / 2, -h / 2);
  return out;
}

function applyScale(canvas: HTMLCanvasElement, factor: number): HTMLCanvasElement {
  const newW = Math.round(canvas.width * factor);
  const newH = Math.round(canvas.height * factor);
  const out = document.createElement('canvas');
  out.width = newW;
  out.height = newH;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, newW, newH);
  ctx.drawImage(canvas, 0, 0, newW, newH);
  return out;
}

function applyShift(canvas: HTMLCanvasElement, sx: number, sy: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(canvas, sx, sy);
  return out;
}

function applyBlur(canvas: HTMLCanvasElement, radius: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d')!;
  ctx.filter = `blur(${radius}px)`;
  ctx.drawImage(canvas, 0, 0);
  ctx.filter = 'none';
  return out;
}

function applyLightingGradient(canvas: HTMLCanvasElement, intensity: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(canvas, 0, 0);

  const gradient = ctx.createLinearGradient(0, 0, canvas.width, 0);
  gradient.addColorStop(0, `rgba(0,0,0,${intensity * 0.4})`);
  gradient.addColorStop(0.5, 'rgba(0,0,0,0)');
  gradient.addColorStop(1, `rgba(255,255,255,${intensity * 0.2})`);
  ctx.fillStyle = gradient;
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = 'source-over';
  return out;
}

function applyNoise(canvas: HTMLCanvasElement, level: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(canvas, 0, 0);

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;
  const intensity = (level / 100) * 60;

  for (let i = 0; i < data.length; i += 4) {
    const noise = (Math.random() - 0.5) * intensity;
    data[i] = Math.max(0, Math.min(255, data[i] + noise));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + noise));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + noise));
  }
  ctx.putImageData(imageData, 0, 0);
  return out;
}

// ─── Test scenarios ──────────────────────────────────────────────────────────

export const TEST_EXAM_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

export function buildTestScenarios(objectiveCount: number): TestScenario[] {
  const halfQ = Math.ceil(objectiveCount / 2);

  // Build a "perfect" fill pattern: alternating answers
  const perfectPattern: FillPattern = {};
  for (let i = 1; i <= objectiveCount; i++) {
    perfectPattern[i] = LABELS[(i - 1) % 5];
  }

  // Build a pattern with blanks (last 2 questions blank)
  const blankPattern: FillPattern = { ...perfectPattern };
  blankPattern[objectiveCount] = null;
  if (objectiveCount > 1) blankPattern[objectiveCount - 1] = null;

  // Build a pattern with double marking on question 3
  const doublePattern: FillPattern = { ...perfectPattern };
  if (objectiveCount >= 3) doublePattern[3] = 'A+B';

  // Build a pattern with partial fill on question 5
  const partialPattern: FillPattern = { ...perfectPattern };
  if (objectiveCount >= 5) partialPattern[5] = `partial-${LABELS[(4) % 5]}`;

  return [
    {
      id: 'perfect',
      name: 'Cartão perfeitamente preenchido',
      description: 'Todas as questões marcadas corretamente, sem distorção.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: {},
      expectedQr: true,
    },
    {
      id: 'blank',
      name: 'Questões em branco',
      description: 'Últimas 2 questões deixadas em branco.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: blankPattern,
      distortion: {},
      expectedQr: true,
    },
    {
      id: 'double',
      name: 'Marcação dupla',
      description: 'Questão 3 com duas alternativas marcadas (A e B).',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: doublePattern,
      distortion: {},
      expectedQr: true,
    },
    {
      id: 'partial',
      name: 'Marcação incompleta',
      description: 'Questão 5 com preenchimento parcial (duvidosa).',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: partialPattern,
      distortion: {},
      expectedQr: true,
    },
    {
      id: 'rotated',
      name: 'Fotografia inclinada (5 graus)',
      description: 'Cartão perfeito rotacionado 5 graus, simulating foto não nivelada.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { rotationDeg: 5 },
      expectedQr: true,
    },
    {
      id: 'rotated-15',
      name: 'Fotografia inclinada (15 graus)',
      description: 'Cartão perfeito rotacionado 15 graus.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { rotationDeg: 15 },
      expectedQr: true,
    },
    {
      id: 'noise',
      name: 'Iluminação irregular + ruído',
      description: 'Cartão perfeito com gradiente de iluminação e ruído de sensor.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { lightingGradient: 0.5, noiseLevel: 25 },
      expectedQr: true,
    },
    {
      id: 'low-quality',
      name: 'Imagem com baixa qualidade',
      description: 'Cartão perfeito reduzido a 50% (simulando foto de baixa resolução) + desfoque.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { scaleFactor: 0.5, blurRadius: 1 },
      expectedQr: true,
    },
    {
      id: 'shadow',
      name: 'Sombra parcial sobre o cartão',
      description: 'Cartão perfeito com sombra projetada sobre um terço da imagem.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { lightingGradient: 0.7, noiseLevel: 10, shiftX: 30 },
      expectedQr: true,
    },
  ];
}

// ─── Result comparison ───────────────────────────────────────────────────────

export function compareResults(
  answers: OmrAnswer[],
  expected: FillPattern,
): TestResult['mismatches'] {
  const mismatches: TestResult['mismatches'] = [];

  for (const ans of answers) {
    const expectedRaw = expected[ans.questionNumber] ?? null;
    // Normalize: "A+B" double marking → expect null (can't read double as single)
    const expectedLabel = expectedRaw && expectedRaw.includes('+') ? null : expectedRaw;

    if (ans.selectedLabel !== expectedLabel) {
      mismatches.push({
        qNum: ans.questionNumber,
        expected: expectedLabel,
        got: ans.selectedLabel,
        status: ans.status,
      });
    }
  }

  return mismatches;
}
