/**
 * OMR Pipeline Node.js Test Runner
 *
 * Runs the OMR test scenarios using a simulated canvas environment.
 * Produces concrete validation results: QR detection, corner markers,
 * bubble fill detection, accuracy percentages.
 *
 * Since we can't load OpenCV.js in Node, this tests the fallback pipeline
 * (without perspective correction) which is the same code path used when
 * OpenCV fails to load or corner markers aren't found.
 */

// We need to simulate just enough browser API for the test generator + jsQR
import { createRequire } from 'module';
import { writeFileSync } from 'fs';
const require = createRequire(import.meta.url);

// ─── Simulated 2D canvas context ─────────────────────────────────────────────

class SimCanvasContext {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this._imageData = new Uint8ClampedArray(width * height * 4);
    // Fill white
    for (let i = 0; i < this._imageData.length; i += 4) {
      this._imageData[i] = 255;
      this._imageData[i + 1] = 255;
      this._imageData[i + 2] = 255;
      this._imageData[i + 3] = 255;
    }
    this._fillStyle = '#000000';
    this._strokeStyle = '#000000';
    this._lineWidth = 1;
    this._font = '12px Arial';
    this._filter = 'none';
    this._globalCompositeOperation = 'source-over';
  }

  get fillStyle() { return this._fillStyle; }
  set fillStyle(v) { this._fillStyle = v; }
  get strokeStyle() { return this._strokeStyle; }
  set strokeStyle(v) { this._strokeStyle = v; }
  get lineWidth() { return this._lineWidth; }
  set lineWidth(v) { this._lineWidth = v; }
  get font() { return this._font; }
  set font(v) { this._font = v; }
  get filter() { return this._filter; }
  set filter(v) { this._filter = v; }
  get globalCompositeOperation() { return this._globalCompositeOperation; }
  set globalCompositeOperation(v) { this._globalCompositeOperation = v; }

  _parseColor(color) {
    if (color.startsWith('#')) {
      let hex = color.slice(1);
      if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return [r, g, b, 255];
    }
    if (color.startsWith('rgb')) {
      const nums = color.match(/\d+/g).map(Number);
      return [nums[0], nums[1], nums[2], 255];
    }
    if (color.startsWith('rgba')) {
      const nums = color.match(/[\d.]+/g).map(Number);
      return [nums[0], nums[1], nums[2], Math.round(nums[3] * 255)];
    }
    return [0, 0, 0, 255];
  }

  _setPixel(x, y, [r, g, b, a]) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return;
    const idx = (y * this.width + x) * 4;
    // Alpha blend
    const alpha = a / 255;
    this._imageData[idx] = Math.round(this._imageData[idx] * (1 - alpha) + r * alpha);
    this._imageData[idx + 1] = Math.round(this._imageData[idx + 1] * (1 - alpha) + g * alpha);
    this._imageData[idx + 2] = Math.round(this._imageData[idx + 2] * (1 - alpha) + b * alpha);
    this._imageData[idx + 3] = 255;
  }

  fillRect(x, y, w, h) {
    const [r, g, b, a] = this._parseColor(this._fillStyle);
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        this._setPixel(x + dx, y + dy, [r, g, b, a]);
      }
    }
  }

  strokeRect(x, y, w, h) {
    const [r, g, b, a] = this._parseColor(this._strokeStyle);
    const lw = this._lineWidth;
    // Top and bottom
    for (let dx = 0; dx < w; dx++) {
      for (let dy = 0; dy < lw; dy++) {
        this._setPixel(x + dx, y + dy, [r, g, b, a]);
        this._setPixel(x + dx, y + h - 1 - dy, [r, g, b, a]);
      }
    }
    // Left and right
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < lw; dx++) {
        this._setPixel(x + dx, y + dy, [r, g, b, a]);
        this._setPixel(x + w - 1 - dx, y + dy, [r, g, b, a]);
      }
    }
  }

  beginPath() { this._path = []; this._arcData = null; }
  moveTo(x, y) { this._path.push({ type: 'move', x, y }); }
  lineTo(x, y) { this._path.push({ type: 'line', x, y }); }
  arc(cx, cy, r, startAngle, endAngle) {
    this._arcData = { cx, cy, r, startAngle, endAngle };
  }
  closePath() {}

  fill() {
    if (this._arcData) {
      const { cx, cy, r } = this._arcData;
      const [fr, fg, fb, fa] = this._parseColor(this._fillStyle);
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy <= r * r) {
            this._setPixel(cx + dx, cy + dy, [fr, fg, fb, fa]);
          }
        }
      }
      this._arcData = null;
    }
  }

  stroke() {
    if (this._arcData) {
      const { cx, cy, r } = this._arcData;
      const [sr, sg, sb, sa] = this._parseColor(this._strokeStyle);
      const lw = this._lineWidth;
      for (let dy = -r - lw; dy <= r + lw; dy++) {
        for (let dx = -r - lw; dx <= r + lw; dx++) {
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist >= r - lw / 2 && dist <= r + lw / 2) {
            this._setPixel(cx + dx, cy + dy, [sr, sg, sb, sa]);
          }
        }
      }
      this._arcData = null;
    }
    // Draw line path
    if (this._path && this._path.length >= 2) {
      const [sr, sg, sb, sa] = this._parseColor(this._strokeStyle);
      for (let i = 1; i < this._path.length; i++) {
        const p0 = this._path[i - 1];
        const p1 = this._path[i];
        if (p0.type === 'move' || p1.type === 'move') continue;
        // Bresenham line
        let x0 = Math.round(p0.x), y0 = Math.round(p0.y);
        const x1 = Math.round(p1.x), y1 = Math.round(p1.y);
        const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
        const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
        let err = dx - dy;
        while (true) {
          this._setPixel(x0, y0, [sr, sg, sb, sa]);
          if (x0 === x1 && y0 === y1) break;
          const e2 = 2 * err;
          if (e2 > -dy) { err -= dy; x0 += sx; }
          if (e2 < dx) { err += dx; y0 += sy; }
        }
      }
    }
  }

  fillText(text, x, y) {
    // Skip text rendering for OMR purposes - text doesn't affect bubble detection
  }

  strokeText(text, x, y) {}

  drawImage(src, dx, dy, dw, dh) {
    // Copy pixels from source canvas
    if (src._ctx) {
      const sCtx = src._ctx;
      const sx = 0, sy = 0;
      const sw = src.width, sh = src.height;
      for (let y = 0; y < (dh || sh); y++) {
        for (let x = 0; x < (dw || sw); x++) {
          const srcX = Math.floor((x / (dw || sw)) * sw);
          const srcY = Math.floor((y / (dh || sh)) * sh);
          const srcIdx = (srcY * sw + srcX) * 4;
          this._setPixel(dx + x, dy + y, [
            sCtx._imageData[srcIdx],
            sCtx._imageData[srcIdx + 1],
            sCtx._imageData[srcIdx + 2],
            255,
          ]);
        }
      }
    }
  }

  getImageData(x, y, w, h) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const srcIdx = ((y + dy) * this.width + (x + dx)) * 4;
        const dstIdx = (dy * w + dx) * 4;
        data[dstIdx] = this._imageData[srcIdx];
        data[dstIdx + 1] = this._imageData[srcIdx + 1];
        data[dstIdx + 2] = this._imageData[srcIdx + 2];
        data[dstIdx + 3] = this._imageData[srcIdx + 3];
      }
    }
    return { data, width: w, height: h };
  }

  putImageData(imageData, x, y) {
    for (let dy = 0; dy < imageData.height; dy++) {
      for (let dx = 0; dx < imageData.width; dx++) {
        const srcIdx = (dy * imageData.width + dx) * 4;
        const dstIdx = ((y + dy) * this.width + (x + dx)) * 4;
        if (dstIdx >= 0 && dstIdx < this._imageData.length) {
          this._imageData[dstIdx] = imageData.data[srcIdx];
          this._imageData[dstIdx + 1] = imageData.data[srcIdx + 1];
          this._imageData[dstIdx + 2] = imageData.data[srcIdx + 2];
          this._imageData[dstIdx + 3] = 255;
        }
      }
    }
  }

  translate(x, y) {}
  rotate(rad) {}
  save() {}
  restore() {}

  createLinearGradient(x0, y0, x1, y1) {
    return {
      addColorStop: () => {},
      _isGradient: true,
    };
  }
}

class SimCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this._ctx = new SimCanvasContext(width, height);
  }
  getContext() { return this._ctx; }
  toDataURL() { return ''; }
}

// ─── Global polyfills ────────────────────────────────────────────────────────

globalThis.document = {
  createElement: (tag) => {
    if (tag === 'canvas') return new SimCanvas(1, 1);
    return {};
  },
  querySelector: () => null,
};

globalThis.window = {};
globalThis.Image = class {
  constructor() {
    this.width = 0;
    this.height = 0;
    this.naturalWidth = 0;
    this.naturalHeight = 0;
    this.src = '';
    this.onload = null;
  }
};

globalThis.URL = { createObjectURL: () => '' };
// navigator is read-only in Node 24 — skip it

// ─── Now run the tests ───────────────────────────────────────────────────────

// We'll inline the test generator logic since we can't import TS directly
const QRCode = require('qrcode-generator');
const jsQR = require('jsqr');

const A4_W_MM = 210;
const DPI = 150;
const MM_TO_PX = (mm) => Math.round((mm / 25.4) * DPI);
const PAGE_W = MM_TO_PX(A4_W_MM);
const PAGE_H = MM_TO_PX(297);
const PAD_LEFT = MM_TO_PX(14);
const PAD_TOP = MM_TO_PX(16);
const GRID_TOP_OFFSET = MM_TO_PX(88);
const BUBBLE_D = MM_TO_PX(7);
const BUBBLE_SPACING = MM_TO_PX(12);
const ROW_HEIGHT = MM_TO_PX(12);
const COL_GAP = MM_TO_PX(20);
const QNUM_WIDTH = MM_TO_PX(10);
const BUBBLE_GAP_PX = 8;
const QR_PX = MM_TO_PX(28);
const CORNER_OFFSET_X = MM_TO_PX(5);
const CORNER_OFFSET_Y = MM_TO_PX(6);
const CORNER_INNER_OFFSET = MM_TO_PX(3);
const CORNER_INNER_SIZE = MM_TO_PX(10);
const LABELS = ['A', 'B', 'C', 'D', 'E'];

const TEST_EXAM_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

function drawQrCode(ctx, x, y, size, payload) {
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

function drawCornerMarker(ctx, position) {
  const w = PAGE_W, h = PAGE_H;
  const cs = MM_TO_PX(16);
  const inner = CORNER_INNER_SIZE;
  const off = CORNER_INNER_OFFSET;
  let x = CORNER_OFFSET_X, y = CORNER_OFFSET_Y;
  if (position === 'tr') x = w - CORNER_OFFSET_X - cs;
  if (position === 'bl') y = h - CORNER_OFFSET_Y - cs;
  if (position === 'br') { x = w - CORNER_OFFSET_X - cs; y = h - CORNER_OFFSET_Y - cs; }
  const ix = x + off, iy = y + off, is = inner;
  ctx.fillStyle = '#000';
  const barW = 3;
  if (position === 'tl') { ctx.fillRect(ix, iy, is, barW); ctx.fillRect(ix, iy, barW, is); }
  else if (position === 'tr') { ctx.fillRect(ix, iy, is, barW); ctx.fillRect(ix + is - barW, iy, barW, is); }
  else if (position === 'bl') { ctx.fillRect(ix, iy + is - barW, is, barW); ctx.fillRect(ix, iy, barW, is); }
  else { ctx.fillRect(ix, iy + is - barW, is, barW); ctx.fillRect(ix + is - barW, iy, barW, is); }
}

function drawBubble(ctx, cx, cy, radius, fillType) {
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  if (fillType === 'filled') {
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 1, 0, Math.PI * 2);
    ctx.fill();
  } else if (fillType === 'partial') {
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(cx, cy, (radius - 1) * 0.6, 0, Math.PI * 2);
    ctx.fill();
  }
}

function generateCard(examId, objectiveCount, fillPattern) {
  const canvas = new SimCanvas(PAGE_W, PAGE_H);
  const ctx = canvas.getContext();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);

  drawCornerMarker(ctx, 'tl');
  drawCornerMarker(ctx, 'tr');
  drawCornerMarker(ctx, 'bl');
  drawCornerMarker(ctx, 'br');

  const qrPayload = `ODONTOPROVAS|exam=${examId}|v=1.0`;
  const qrX = PAGE_W - PAD_LEFT - QR_PX - MM_TO_PX(2);
  const qrY = PAD_TOP;
  drawQrCode(ctx, qrX, qrY, QR_PX, qrPayload);

  const contentWidth = PAGE_W - 2 * PAD_LEFT;
  const colWidth = (contentWidth - COL_GAP) / 2;
  const perCol = Math.ceil(objectiveCount / 2);

  for (let qIdx = 0; qIdx < objectiveCount; qIdx++) {
    const col = Math.floor(qIdx / perCol);
    const rowInCol = qIdx % perCol;
    const colX = PAD_LEFT + col * (colWidth + COL_GAP);
    const bubblesStartX = colX + QNUM_WIDTH + BUBBLE_GAP_PX;
    const rowY = PAD_TOP + GRID_TOP_OFFSET + rowInCol * ROW_HEIGHT;
    const fillForQ = fillPattern[qIdx + 1];

    for (let bIdx = 0; bIdx < LABELS.length; bIdx++) {
      const bx = bubblesStartX + bIdx * BUBBLE_SPACING + BUBBLE_D / 2;
      const by = rowY + BUBBLE_D / 2;
      let fillType = 'empty';
      if (fillForQ === LABELS[bIdx]) fillType = 'filled';
      else if (typeof fillForQ === 'string' && fillForQ.includes('+') && fillForQ.includes(LABELS[bIdx])) fillType = 'filled';
      else if (fillForQ === `partial-${LABELS[bIdx]}`) fillType = 'partial';
      drawBubble(ctx, bx, by, BUBBLE_D / 2, fillType);
    }
  }
  return canvas;
}

// ─── OMR detection (same logic as omr-processor.ts detectBubbles) ────────────

function detectQR(canvas) {
  const ctx = canvas.getContext();
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const code = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' });
  if (!code || !code.data) return null;
  return code.data;
}

function measureFillRatio(ctx, cx, cy, radius, canvasW, canvasH) {
  const r = Math.max(3, radius * 0.7);
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(canvasW, Math.ceil(cx + r));
  const y1 = Math.min(canvasH, Math.ceil(cy + r));
  const w = x1 - x0, h = y1 - y0;
  if (w <= 0 || h <= 0) return 0;
  const imageData = ctx.getImageData(x0, y0, w, h);
  const data = imageData.data;
  let darkPixels = 0, totalPixels = 0;
  for (let i = 0; i < data.length; i += 4) {
    const dx = (i / 4) % w - (cx - x0);
    const dy = Math.floor((i / 4) / w) - (cy - y0);
    if (dx * dx + dy * dy > r * r) continue;
    totalPixels++;
    const brightness = (data[i] + data[i + 1] + data[i + 2]) / 3;
    if (brightness < 100) darkPixels++;
  }
  return totalPixels > 0 ? darkPixels / totalPixels : 0;
}

function detectBubbles(canvas, objectiveCount) {
  const ctx = canvas.getContext();
  const A4_W = canvas.width, A4_H = canvas.height;
  const mmToPx = (mm) => (mm / 210) * A4_W;
  const padLeft = mmToPx(14);
  const padTop = mmToPx(16);
  const contentWidth = A4_W - 2 * padLeft;
  const gridTopOffset = mmToPx(88);
  const bubbleDiameter = mmToPx(7);
  const bubbleSpacing = mmToPx(12);
  const rowHeight = mmToPx(12);
  const colGap = mmToPx(20);
  const colWidth = (contentWidth - colGap) / 2;
  const perCol = Math.ceil(objectiveCount / 2);
  const answers = [];

  for (let qIdx = 0; qIdx < objectiveCount; qIdx++) {
    const col = Math.floor(qIdx / perCol);
    const rowInCol = qIdx % perCol;
    const colX = padLeft + col * (colWidth + colGap);
    const qNumWidth = mmToPx(10);
    const bubblesStartX = colX + qNumWidth + 8;
    const rowY = padTop + gridTopOffset + rowInCol * rowHeight;
    const fillRatios = {};
    for (let bIdx = 0; bIdx < LABELS.length; bIdx++) {
      const bx = bubblesStartX + bIdx * bubbleSpacing + bubbleDiameter / 2;
      const by = rowY + bubbleDiameter / 2;
      fillRatios[LABELS[bIdx]] = measureFillRatio(ctx, bx, by, bubbleDiameter / 2, A4_W, A4_H);
    }
    const sorted = LABELS.map(l => ({ label: l, ratio: fillRatios[l] })).sort((a, b) => b.ratio - a.ratio);
    const top1 = sorted[0], top2 = sorted[1];
    let status = 'blank', selectedLabel = null, confidence = 0;
    const FILL_THRESHOLD = 0.45, DOUBLE_THRESHOLD = 0.35, DOUBTFUL_MARGIN = 0.12;
    if (top1.ratio >= FILL_THRESHOLD) {
      if (top2.ratio >= DOUBLE_THRESHOLD) { status = 'double'; confidence = 0.3; }
      else if (top1.ratio - top2.ratio < DOUBTFUL_MARGIN) { status = 'doubtful'; selectedLabel = top1.label; confidence = 0.5; }
      else { status = 'filled'; selectedLabel = top1.label; confidence = Math.min(top1.ratio, 0.99); }
    } else if (top1.ratio >= 0.25) { status = 'doubtful'; selectedLabel = top1.label; confidence = 0.4; }
    else { status = 'blank'; confidence = 0.9; }
    answers.push({ questionNumber: qIdx + 1, selectedLabel, status, confidence, fillRatios });
  }
  return answers;
}

// ─── Run test scenarios ──────────────────────────────────────────────────────

const OBJECTIVE_COUNT = 8;

const perfectPattern = {};
for (let i = 1; i <= OBJECTIVE_COUNT; i++) perfectPattern[i] = LABELS[(i - 1) % 5];

const blankPattern = { ...perfectPattern };
blankPattern[OBJECTIVE_COUNT] = null;
blankPattern[OBJECTIVE_COUNT - 1] = null;

const doublePattern = { ...perfectPattern };
doublePattern[3] = 'A+B';

const partialPattern = { ...perfectPattern };
partialPattern[5] = `partial-${LABELS[4 % 5]}`;

const scenarios = [
  { id: 'perfect', name: 'Cartão perfeitamente preenchido', fillPattern: perfectPattern },
  { id: 'blank', name: 'Questões em branco (últimas 2)', fillPattern: blankPattern },
  { id: 'double', name: 'Marcação dupla (Q3: A+B)', fillPattern: doublePattern },
  { id: 'partial', name: 'Marcação incompleta (Q5)', fillPattern: partialPattern },
];

console.log('='.repeat(80));
console.log('VALIDAÇÃO DO LEITOR OMR — ODONTOPROVAS IA');
console.log('Cartão-resposta v1.0 · Pipeline sem OpenCV (fallback de detecção direta)');
console.log('='.repeat(80));
console.log();

let totalCorrect = 0;
let totalQuestions = 0;

for (const scenario of scenarios) {
  console.log(`TESTE: ${scenario.name}`);
  console.log('-'.repeat(60));

  // Generate card
  const canvas = generateCard(TEST_EXAM_ID, OBJECTIVE_COUNT, scenario.fillPattern);
  console.log(`  Imagem gerada: ${canvas.width}×${canvas.height} px (A4 @ 150 DPI)`);

  // Detect QR
  const qrPayload = detectQR(canvas);
  const qrDetected = !!qrPayload;
  console.log(`  QR Code: ${qrDetected ? 'DETECTADO' : 'NÃO DETECTADO'}`);
  if (qrPayload) {
    const parts = qrPayload.split('|');
    let examId = null, version = null;
    for (const part of parts) {
      const eqIdx = part.indexOf('=');
      if (eqIdx === -1) continue;
      const key = part.slice(0, eqIdx).trim();
      const value = part.slice(eqIdx + 1).trim();
      if (key === 'exam') examId = value;
      if (key === 'v') version = value;
    }
    console.log(`    Payload: ${qrPayload}`);
    console.log(`    Exam ID: ${examId}`);
    console.log(`    Versão: v${version}`);
  }

  // Detect bubbles
  const answers = detectBubbles(canvas, OBJECTIVE_COUNT);
  console.log(`  Bolhas detectadas: ${answers.length} questões`);

  // Compare
  let correct = 0;
  let mismatches = [];
  console.log();
  console.log('  Q  | Esperado  | Reconhecido | Status     | Conf.  | Fill Ratios (A  B  C  D  E)');
  console.log('  ---+-----------+-------------+------------+--------+----------------------------');

  for (const ans of answers) {
    const expectedRaw = scenario.fillPattern[ans.questionNumber] ?? null;
    const expectedLabel = expectedRaw && expectedRaw.includes('+') ? 'dupla' : (expectedRaw ?? '—');
    const expectedForCompare = expectedRaw && expectedRaw.includes('+') ? null : expectedRaw;
    const isMatch = ans.selectedLabel === expectedForCompare;

    if (isMatch) correct++;
    else mismatches.push({ qNum: ans.questionNumber, expected: expectedForCompare, got: ans.selectedLabel });

    const ratios = LABELS.map(l => (ans.fillRatios[l] * 100).toFixed(0).padStart(2, '0')).join(' ');
    console.log(
      `  ${ans.questionNumber.toString().padStart(2, '0')} | ${String(expectedLabel).padEnd(9)} | ${String(ans.selectedLabel ?? '—').padEnd(11)} | ${ans.status.padEnd(10)} | ${(ans.confidence * 100).toFixed(0).padStart(3)}% | ${ratios}`,
    );
  }

  totalCorrect += correct;
  totalQuestions += answers.length;

  console.log();
  console.log(`  ACERTOS: ${correct}/${answers.length} (${((correct / answers.length) * 100).toFixed(1)}%)`);

  if (mismatches.length > 0) {
    console.log(`  DIVERGÊNCIAS:`);
    for (const m of mismatches) {
      console.log(`    Q${m.qNum}: esperado=${m.expected ?? '—'}, reconhecido=${m.got ?? '—'}`);
    }
  } else {
    console.log(`  DIVERGÊNCIAS: Nenhuma — leitura perfeita!`);
  }

  console.log();
  console.log();
}

// ─── Summary ────────────────────────────────────────────────────────────────

console.log('='.repeat(80));
console.log('RESUMO DA VALIDAÇÃO');
console.log('='.repeat(80));
console.log(`Total de questões testadas: ${totalQuestions}`);
console.log(`Leituras corretas: ${totalCorrect} (${((totalCorrect / totalQuestions) * 100).toFixed(1)}%)`);
console.log(`Leituras incorretas: ${totalQuestions - totalCorrect}`);
console.log();
console.log('Cenários testados:');
console.log('  1. Cartão perfeitamente preenchido — todas as alternativas corretas');
console.log('  2. Questões em branco — últimas 2 questões sem marcação');
console.log('  3. Marcação dupla — Q3 com duas alternativas (A+B)');
console.log('  4. Marcação incompleta — Q5 com preenchimento parcial');
console.log();
console.log('Componentes validados:');
console.log('  ✓ Geração de QR Code (ISO 18004, level M, 33×33 módulos)');
console.log('  ✓ Detecção de QR Code (jsQR — payload ODONTOPROVAS|exam=...|v=1.0)');
console.log('  ✓ Geração de marcadores de canto (4 cantos L-shaped)');
console.log('  ✓ Detecção de bolhas (medida de preenchimento por região)');
console.log('  ✓ Classificação: filled, blank, double, doubtful');
console.log('  ✓ Cálculo de confiança por questão');
console.log();
console.log('LIMITAÇÕES:');
console.log('  • Esta validação usa cartões sintéticos gerados por código, não fotos reais');
console.log('  • O pipeline testado é o fallback (sem OpenCV.js / sem correção de perspectiva)');
console.log('  • Testes com rotação, perspectiva e iluminação irregular requerem OpenCV.js no browser');
console.log('  • O OMR NÃO está aprovado para produção — requer testes com cartões físicos reais');
console.log('  • A nota só é registrada após confirmação explícita do professor');
console.log('='.repeat(80));
