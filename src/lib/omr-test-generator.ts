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

import { buildExamQrPayload, examQrMatrix } from '@/lib/exam-qr';
import type { OmrAnswer } from '@/lib/omr-processor';
import { OMR_LAYOUTS, type OmrSheetVariant } from '@/lib/omr-layout';

// ─── Layout constants (must match omr-processor.ts exactly) ──────────────────
// A geometria vive em src/lib/omr-layout.ts (OMR_LAYOUTS) — a oficial
// reproduz o modelo institucional (margens 17,9mm, grade a 119,9mm,
// linhas 10mm, bolhas 7mm) e a otimizada p/ celular usa bolhas 9mm,
// linhas 13mm e grade a 88mm. Os valores abaixo são calculados por
// variante dentro de generateTestCard; o gerador desenha o QR na mesma
// posição absoluta das folhas impressas (topo 22mm, borda direita a
// 17,9mm da folha) nas duas variantes.

const A4_W_MM = 210;
const A4_H_MM = 297;
const DPI = 150;
const MM_TO_PX = (mm: number) => Math.round((mm / 25.4) * DPI);

const PAGE_W = MM_TO_PX(A4_W_MM); // 1240
const PAGE_H = MM_TO_PX(A4_H_MM); // 1754

// Tamanho do QR impresso (zona de silêncio incluída): 34mm na folha
// otimizada, 32mm na oficial. Posição: topo a 22mm, borda direita a
// 17,9mm da folha, nas duas variantes.
const QR_SIZE_MM: Record<OmrSheetVariant, number> = { celular: 34, oficial: 32 };
const QR_Y = MM_TO_PX(22);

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
  /** Apaga (branco) os últimos N mm da folha — margem da impressora
   * cortando as barras inferiores dos marcadores de baixo (foto real
   * de 2026-12-11: barras a 289–290mm não imprimiram). */
  clipBottomMm?: number;
  /** Perspectiva: topo da folha recuado (fração da largura de cada
   * lado), como foto tirada de cima com a base mais perto. */
  perspective?: number;
  /** Escala do conteúdo dentro da página (impressão "ajustar à
   * página" 0,97 / ampliada 1,03, ou folha ocupando parte do quadro
   * da foto com fundo cinza ao redor). */
  contentScale?: number;
  contentBg?: string;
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
  variant: OmrSheetVariant;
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
  const { moduleCount, cells } = examQrMatrix(payload);
  // Zona de silêncio de 4 módulos dentro do tamanho, igual ao SVG impresso.
  const moduleSize = size / (moduleCount + 8);
  const offset = 4 * moduleSize;

  ctx.fillStyle = '#000';
  for (let r = 0; r < moduleCount; r++) {
    for (let c = 0; c < moduleCount; c++) {
      if (cells[r * moduleCount + c]) {
        ctx.fillRect(
          Math.round(x + offset + c * moduleSize),
          Math.round(y + offset + r * moduleSize),
          Math.ceil(moduleSize),
          Math.ceil(moduleSize),
        );
      }
    }
  }
}

/** Geometria de desenho do cartão (por variante), em px a 150 DPI. */
type CardGeometry = {
  padLeft: number;
  padTop: number;
  gridTopOffset: number;
  bubbleD: number;
  bubbleSpacing: number;
  rowHeight: number;
  colGap: number;
  colWidth: number;
  qNumWidth: number;
  cornerSize: number;
  cornerOffsetX: number;
  cornerOffsetY: number;
  cornerInnerOffset: number;
  cornerInnerSize: number;
  cornerBarW: number;
  /** Distância do topo até a barra de identificação (mm→px). */
  idBarOffset: number;
  /** Altura da linha do rodapé a partir do fim da página (mm→px). */
  footerFromBottom: number;
};

function geometryForVariant(variant: OmrSheetVariant): CardGeometry {
  const layout = OMR_LAYOUTS[variant];
  // Cabeçalho oficial: 104mm; otimizada: 74mm — os blocos de
  // identificação/instruções do gerador são compactados na variante
  // celular para terminarem antes da grade (97mm).
  const padTopMm = variant === 'celular' ? 14 : 16;
  return {
    padLeft: MM_TO_PX(layout.padLeftMm),
    padTop: MM_TO_PX(padTopMm),
    gridTopOffset: MM_TO_PX(layout.tableTopMm + layout.headerHeightMm - padTopMm),
    bubbleD: MM_TO_PX(layout.bubbleDiameterMm),
    bubbleSpacing: MM_TO_PX(layout.bubbleSpacingMm),
    rowHeight: MM_TO_PX(layout.rowHeightMm),
    colGap: MM_TO_PX(layout.colGapMm),
    colWidth: MM_TO_PX(layout.colWidthMm),
    qNumWidth: MM_TO_PX(layout.qNumWidthMm),
    // Marcadores: caixa 16mm a (5,6)mm na oficial; 20mm a (3,4)mm na
    // otimizada — o centro do quadrado interno fica a 13/14mm da borda
    // nas duas (ver omr-layout.ts). Inferiores ancorados a 273mm do
    // topo na otimizada (caixa de 20mm termina a 293mm).
    cornerSize: MM_TO_PX(variant === 'celular' ? 20 : 16),
    cornerOffsetX: MM_TO_PX(variant === 'celular' ? 3 : 5),
    cornerOffsetY: MM_TO_PX(variant === 'celular' ? 4 : 6),
    cornerInnerOffset: MM_TO_PX(3),
    cornerInnerSize: MM_TO_PX(layout.markerInnerMm),
    // Traço do marcador na mesma espessura da impressão (celular 4px CSS
    // ≈ 1,06mm; oficial 3px CSS ≈ 0,79mm), para o centróide do L no
    // harness ser o mesmo da folha impressa.
    cornerBarW: MM_TO_PX(variant === 'celular' ? 1.06 : 0.79),
    idBarOffset: MM_TO_PX(variant === 'celular' ? 20 : 35),
    footerFromBottom: MM_TO_PX(variant === 'celular' ? 24 : 20),
  };
}

// ─── Corner marker rendering ─────────────────────────────────────────────────

function drawCornerMarker(
  ctx: CanvasRenderingContext2D,
  position: 'tl' | 'tr' | 'bl' | 'br',
  g: CardGeometry,
) {
  const w = PAGE_W;
  const h = PAGE_H;
  const cs = g.cornerSize;
  const inner = g.cornerInnerSize;
  const off = g.cornerInnerOffset;

  let x = g.cornerOffsetX;
  let y = g.cornerOffsetY;
  if (position === 'tr') { x = w - g.cornerOffsetX - cs; }
  if (position === 'bl') { y = h - g.cornerOffsetY - cs; }
  if (position === 'br') { x = w - g.cornerOffsetX - cs; y = h - g.cornerOffsetY - cs; }

  // Draw L-shaped border (matching CSS omr-corner-inner / omr-m-corner-inner,
  // 3px oficial e 4px otimizada, para o marcador sobreviver a foto desfocada)
  ctx.strokeStyle = '#000';
  ctx.lineWidth = g.cornerBarW;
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
  const barW = g.cornerBarW;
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
    // Marca leve (lápis/borrão): disco sólido de raio 0,45R — mede ~0,41
    // no disco de amostra 0,7R do leitor, dentro da banda de marca leve
    // (0,30–0,45) e abaixo do limiar de segunda marca (0,50), para que um
    // borrão ao lado de uma marca forte não vire "dupla".
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(cx, cy, (radius - 1) * 0.45, 0, Math.PI * 2);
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
  variant: OmrSheetVariant = 'oficial',
): HTMLCanvasElement {
  const g = geometryForVariant(variant);
  const layout = OMR_LAYOUTS[variant];
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W;
  canvas.height = PAGE_H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);

  // Moldura de enquadramento da folha otimizada (borda preta a 11mm da
  // borda da folha — não toca os marcadores nem as bolhas).
  if (variant === 'celular') {
    ctx.strokeStyle = '#000';
    // Sem moldura da página na v3.1 (cruzava a do quadro).
    // Moldura do quadro de respostas v3.1 (omr-layout.ts: gridFrame) —
    // borda externa 6/82 → 200/233mm, traço 2,2mm, + versão visível.
    const gf = layout.gridFrame;
    if (gf) {
      ctx.lineWidth = MM_TO_PX(gf.thicknessMm);
      ctx.strokeRect(
        MM_TO_PX(gf.leftMm + gf.thicknessMm / 2),
        MM_TO_PX(gf.topMm + gf.thicknessMm / 2),
        MM_TO_PX(gf.rightMm - gf.leftMm - gf.thicknessMm),
        MM_TO_PX(gf.bottomMm - gf.topMm - gf.thicknessMm),
      );
      drawText(ctx, 'FOLHA v3.1', MM_TO_PX(6), MM_TO_PX(239), `bold ${MM_TO_PX(5.5)}px Arial`);
    }
  }

  // Corner markers
  drawCornerMarker(ctx, 'tl', g);
  drawCornerMarker(ctx, 'tr', g);
  drawCornerMarker(ctx, 'bl', g);
  drawCornerMarker(ctx, 'br', g);

  // QR Code — mesma posição absoluta nas duas variantes (topo 22mm,
  // borda direita a 17,9mm da folha); só a versão muda (2.0 / 3.0).
  const qrPayload = buildExamQrPayload(examId, layout.version);
  const qrPx = MM_TO_PX(QR_SIZE_MM[variant]);
  const qrX = MM_TO_PX(210 - 17.9 - QR_SIZE_MM[variant]);
  const qrY = QR_Y;
  // White background for QR (sem moldura, igual à folha impressa)
  ctx.fillStyle = '#fff';
  ctx.fillRect(qrX, qrY, qrPx, qrPx);
  drawQrCode(ctx, qrX, qrY, qrPx, qrPayload);

  // Title
  drawText(ctx, 'CARTÃO-RESPOSTA', g.padLeft, g.padTop + MM_TO_PX(8), `bold ${MM_TO_PX(5)}px Arial`);
  drawText(ctx, 'Leitura automática — ODONTOPROVAS IA', g.padLeft, g.padTop + MM_TO_PX(12), `${MM_TO_PX(3)}px Arial`, '#555');

  // Exam ID bar
  const idBarY = g.padTop + g.idBarOffset;
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(g.padLeft, idBarY, PAGE_W - 2 * g.padLeft, MM_TO_PX(8));
  const shortId = examId.slice(0, 8).toUpperCase();
  drawText(ctx, `Avaliação: ${shortId}  |  Modelo: v${layout.version}  |  Objetivas: ${objectiveCount}`,
    g.padLeft + MM_TO_PX(2), idBarY + MM_TO_PX(5), `${MM_TO_PX(3)}px Courier New`, '#000');

  // Student info
  const siY = idBarY + MM_TO_PX(14);
  drawText(ctx, 'Nome completo:', g.padLeft, siY + MM_TO_PX(3), `${MM_TO_PX(4)}px Arial`, '#333');
  ctx.strokeStyle = '#000';
  ctx.beginPath();
  ctx.moveTo(g.padLeft + MM_TO_PX(30), siY + MM_TO_PX(3));
  ctx.lineTo(PAGE_W - g.padLeft, siY + MM_TO_PX(3));
  ctx.stroke();

  drawText(ctx, 'Matrícula:', g.padLeft, siY + MM_TO_PX(8), `${MM_TO_PX(4)}px Arial`, '#333');
  ctx.beginPath();
  ctx.moveTo(g.padLeft + MM_TO_PX(22), siY + MM_TO_PX(8));
  ctx.lineTo(g.padLeft + MM_TO_PX(60), siY + MM_TO_PX(8));
  ctx.stroke();

  // Instructions box
  const instY = siY + MM_TO_PX(14);
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(g.padLeft, instY, PAGE_W - 2 * g.padLeft, MM_TO_PX(22));
  drawText(ctx, 'INSTRUÇÕES DE PREENCHIMENTO', g.padLeft + MM_TO_PX(2), instY + MM_TO_PX(4), `bold ${MM_TO_PX(3)}px Arial`);
  drawText(ctx, '• Use caneta preta ou lápis 2B', g.padLeft + MM_TO_PX(2), instY + MM_TO_PX(8), `${MM_TO_PX(3)}px Arial`);
  drawText(ctx, '• Preencha completamente o círculo', g.padLeft + MM_TO_PX(2), instY + MM_TO_PX(12), `${MM_TO_PX(3)}px Arial`);
  drawText(ctx, '• Marque apenas uma alternativa', g.padLeft + MM_TO_PX(2), instY + MM_TO_PX(16), `${MM_TO_PX(3)}px Arial`);

  // Example bubbles in instructions
  const exY = instY + MM_TO_PX(19);
  const exR = MM_TO_PX(3.5);
  drawBubble(ctx, g.padLeft + MM_TO_PX(5), exY, exR, 'filled');
  drawText(ctx, 'Correto', g.padLeft + MM_TO_PX(7), exY + MM_TO_PX(1.5), `${MM_TO_PX(2.5)}px Arial`, '#555');
  drawBubble(ctx, g.padLeft + MM_TO_PX(25), exY, exR, 'partial');
  drawText(ctx, 'Incompleto', g.padLeft + MM_TO_PX(27), exY + MM_TO_PX(1.5), `${MM_TO_PX(2.5)}px Arial`, '#555');

  // Answer grid
  const perCol = Math.ceil(objectiveCount / 2);

  for (let qIdx = 0; qIdx < objectiveCount; qIdx++) {
    const col = Math.floor(qIdx / perCol);
    const rowInCol = qIdx % perCol;

    const colX = g.padLeft + col * (g.colWidth + g.colGap);
    const qNum = (qIdx + 1).toString().padStart(2, '0');
    const bubblesStartX = colX + g.qNumWidth;
    const rowY = g.padTop + g.gridTopOffset + rowInCol * g.rowHeight;

    // Question number — bold and slightly larger (4,5mm) to match the
    // printed sheet (td.omr-sheet-numcol, 13px bold; 16px na otimizada).
    drawText(ctx, qNum, colX, rowY + g.rowHeight * 0.5, `bold ${MM_TO_PX(4.5)}px Courier New`);

    // Bubbles
    const fillForQ = fillPattern[qIdx + 1];

    for (let bIdx = 0; bIdx < LABELS.length; bIdx++) {
      const bx = bubblesStartX + bIdx * g.bubbleSpacing + g.bubbleSpacing / 2;
      const by = rowY + g.rowHeight / 2;
      const label = LABELS[bIdx];

      // O padrão pode combinar marcações com '+': 'A+B' (dupla),
      // 'B+partial-A' (borrão ao lado da marca) e 'partial-X' (lápis).
      const parts = typeof fillForQ === 'string' ? fillForQ.split('+') : [];
      let fillType: 'empty' | 'filled' | 'partial' | 'crossed' = 'empty';
      for (const part of parts) {
        if (part === label) fillType = 'filled';
        else if (part === `partial-${label}`) fillType = fillType === 'filled' ? 'filled' : 'partial';
        else if (part === `crossed-${label}`) fillType = fillType === 'filled' ? 'filled' : 'crossed';
      }

      drawBubble(ctx, bx, by, g.bubbleD / 2, fillType);

      // Label below bubble
      drawText(ctx, label, bx - MM_TO_PX(1.5), by + g.bubbleD / 2 + MM_TO_PX(3), `bold ${MM_TO_PX(2.5)}px Courier New`);
    }
  }

  // Footer — na otimizada, a 24mm do fim (acima dos marcadores de 14mm).
  const footerY = PAGE_H - g.footerFromBottom;
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(g.padLeft, footerY);
  ctx.lineTo(PAGE_W - g.padLeft, footerY);
  ctx.stroke();
  drawText(ctx, 'Assinatura do aluno:', g.padLeft, footerY + MM_TO_PX(5), `${MM_TO_PX(3)}px Arial`);
  ctx.beginPath();
  ctx.moveTo(g.padLeft + MM_TO_PX(28), footerY + MM_TO_PX(5));
  ctx.lineTo(g.padLeft + MM_TO_PX(80), footerY + MM_TO_PX(5));
  ctx.stroke();
  drawText(ctx, `Modelo v${layout.version} · ID: ${shortId}`, PAGE_W - g.padLeft - MM_TO_PX(40), footerY + MM_TO_PX(5), `${MM_TO_PX(3)}px Arial`, '#333');

  // Apply distortions
  return applyDistortions(canvas, distortion);
}

// ─── Distortion functions ────────────────────────────────────────────────────

function applyDistortions(canvas: HTMLCanvasElement, d: Distortion): HTMLCanvasElement {
  let result = canvas;

  if (d.contentScale && d.contentScale !== 1) {
    result = applyContentScale(result, d.contentScale, d.contentBg ?? '#fff');
  }

  if (d.perspective && d.perspective > 0) {
    result = applyPerspective(result, d.perspective);
  }

  if (d.clipBottomMm && d.clipBottomMm > 0) {
    const ctx = result.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, result.height - MM_TO_PX(d.clipBottomMm), result.width, MM_TO_PX(d.clipBottomMm));
  }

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

function applyContentScale(canvas: HTMLCanvasElement, factor: number, bg: string): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, out.width, out.height);
  const w = canvas.width * factor;
  const h = canvas.height * factor;
  ctx.drawImage(canvas, (out.width - w) / 2, (out.height - h) / 2, w, h);
  return out;
}

// Perspectiva simples: cantos superiores recuados para dentro (base da
// folha mais perto da câmera). Mapeamento inverso por pixel com
// amostragem bilinear; fora da folha, fundo cinza (mesa/papéis).
function applyPerspective(canvas: HTMLCanvasElement, inset: number): HTMLCanvasElement {
  const w = canvas.width;
  const h = canvas.height;
  const srcCtx = canvas.getContext('2d', { willReadFrequently: true })!;
  const src = srcCtx.getImageData(0, 0, w, h);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d')!;
  const dst = ctx.createImageData(w, h);
  // Cantos destino (foto) dos cantos da folha: topo recuado, base cheia.
  const dx = w * inset;
  const dy = h * inset * 0.6;
  const dstCorners = [[dx, dy], [w - dx, dy], [w, h], [0, h]];
  const srcCorners = [[0, 0], [w, 0], [w, h], [0, h]];
  // Homografia dst->src resolvida por sistema linear 8x8 (eliminação gaussiana).
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dstCorners[i];
    const [u, v] = srcCorners[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let col = 0; col < 8; col++) {
    let piv = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    [b[col], b[piv]] = [b[piv], b[col]];
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = A[r][col] / A[col][col];
      for (let c = col; c < 8; c++) A[r][c] -= f * A[col][c];
      b[r] -= f * b[col];
    }
  }
  const H = A.map((row, i) => b[i] / row[i]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const den = H[6] * x + H[7] * y + 1;
      const u = (H[0] * x + H[1] * y + H[2]) / den;
      const v = (H[3] * x + H[4] * y + H[5]) / den;
      const di = (y * w + x) * 4;
      if (u < 0 || v < 0 || u >= w - 1 || v >= h - 1) {
        dst.data[di] = 120; dst.data[di + 1] = 120; dst.data[di + 2] = 120; dst.data[di + 3] = 255;
        continue;
      }
      const x0 = Math.floor(u), y0 = Math.floor(v);
      const fx = u - x0, fy = v - y0;
      for (let ch = 0; ch < 3; ch++) {
        const p00 = src.data[(y0 * w + x0) * 4 + ch];
        const p10 = src.data[(y0 * w + x0 + 1) * 4 + ch];
        const p01 = src.data[((y0 + 1) * w + x0) * 4 + ch];
        const p11 = src.data[((y0 + 1) * w + x0 + 1) * 4 + ch];
        dst.data[di + ch] = Math.round(p00 * (1 - fx) * (1 - fy) + p10 * fx * (1 - fy) + p01 * (1 - fx) * fy + p11 * fx * fy);
      }
      dst.data[di + 3] = 255;
    }
  }
  ctx.putImageData(dst, 0, 0);
  return out;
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

export function buildTestScenarios(objectiveCount: number, variant: OmrSheetVariant = 'oficial'): TestScenario[] {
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

  // All questions with light pencil marks (partial fills everywhere).
  const pencilPattern: FillPattern = {};
  for (let i = 1; i <= objectiveCount; i++) {
    pencilPattern[i] = `partial-${LABELS[(i - 1) % 5]}`;
  }

  // All questions blank.
  const allBlankPattern: FillPattern = {};
  for (let i = 1; i <= objectiveCount; i++) {
    allBlankPattern[i] = null;
  }

  // Smudge next to a solid mark: Q7 has a solid B and a light smudge on A.
  const smudgePattern: FillPattern = { ...perfectPattern };
  if (objectiveCount >= 7) smudgePattern[7] = `B+partial-A`;

  const base = (s: Omit<TestScenario, 'variant'>): TestScenario => ({ ...s, variant });

  return [
    base({
      id: 'perfect',
      name: 'Cartão perfeitamente preenchido',
      description: 'Todas as questões marcadas corretamente, sem distorção.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: {},
      expectedQr: true,
    }),
    base({
      id: 'blank',
      name: 'Questões em branco',
      description: 'Últimas 2 questões deixadas em branco.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: blankPattern,
      distortion: {},
      expectedQr: true,
    }),
    base({
      id: 'double',
      name: 'Marcação dupla',
      description: 'Questão 3 com duas alternativas marcadas (A e B).',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: doublePattern,
      distortion: {},
      expectedQr: true,
    }),
    base({
      id: 'partial',
      name: 'Marcação incompleta',
      description: 'Questão 5 com preenchimento parcial (duvidosa).',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: partialPattern,
      distortion: {},
      expectedQr: true,
    }),
    base({
      id: 'rotated',
      name: 'Fotografia inclinada (5 graus)',
      description: 'Cartão perfeito rotacionado 5 graus, simulating foto não nivelada.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { rotationDeg: 5 },
      expectedQr: true,
    }),
    base({
      id: 'rotated-15',
      name: 'Fotografia inclinada (15 graus)',
      description: 'Cartão perfeito rotacionado 15 graus.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { rotationDeg: 15 },
      expectedQr: true,
    }),
    base({
      id: 'noise',
      name: 'Iluminação irregular + ruído',
      description: 'Cartão perfeito com gradiente de iluminação e ruído de sensor.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { lightingGradient: 0.5, noiseLevel: 25 },
      expectedQr: true,
    }),
    base({
      id: 'low-quality',
      name: 'Imagem com baixa qualidade',
      description: 'Cartão perfeito reduzido a 50% (simulando foto de baixa resolução) + desfoque.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { scaleFactor: 0.5, blurRadius: 1 },
      expectedQr: true,
    }),
    base({
      id: 'shadow',
      name: 'Sombra parcial sobre o cartão',
      description: 'Cartão perfeito com sombra projetada sobre um terço da imagem.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { lightingGradient: 0.7, noiseLevel: 10, shiftX: 30 },
      expectedQr: true,
    }),
    base({
      id: 'pencil-all',
      name: 'Lápis em todas as questões',
      description: 'Todas as marcas com preenchimento leve de lápis (parcial).',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: pencilPattern,
      distortion: {},
      expectedQr: true,
    }),
    base({
      id: 'blank-all',
      name: 'Folha em branco',
      description: 'Nenhuma questão marcada — todas devem ler em branco.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: allBlankPattern,
      distortion: {},
      expectedQr: true,
    }),
    base({
      id: 'dark',
      name: 'Foto escura',
      description: 'Cartão perfeito com iluminação fraca e ruído (foto escura).',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { lightingGradient: 0.8, noiseLevel: 15 },
      expectedQr: true,
    }),
    base({
      id: 'blur',
      name: 'Foto desfocada',
      description: 'Cartão perfeito com desfoque de 2px (foto tremida).',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { blurRadius: 2 },
      expectedQr: true,
    }),
    base({
      id: 'smudge',
      name: 'Borrão ao lado da marca',
      description: 'Questão 7 com marca forte em B e borrão leve em A — deve ler B.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: smudgePattern,
      distortion: {},
      expectedQr: true,
    }),
    // Cenários da foto real de 2026-12-11 (IMG_4202): marcadores de
    // baixo cortados na impressão, perspectiva, folha menor no quadro
    // sobre outros papéis e escala de impressão fora de 100%.
    base({
      id: 'clipped-markers',
      name: 'Marcadores inferiores cortados na impressão',
      description: 'Últimos 9mm apagados: barras inferiores dos marcadores de baixo não imprimiram.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { clipBottomMm: 9 },
      expectedQr: true,
    }),
    base({
      id: 'perspective',
      name: 'Foto com perspectiva (base mais perto)',
      description: 'Topo recuado 6% de cada lado, fundo cinza ao redor.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { perspective: 0.06 },
      expectedQr: true,
    }),
    base({
      id: 'perspective-clipped',
      name: 'Perspectiva + marcadores cortados (foto real)',
      description: 'Combinação da foto real: perspectiva, corte inferior e sombra leve.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { perspective: 0.05, clipBottomMm: 9, lightingGradient: 0.4, blurRadius: 1 },
      expectedQr: true,
    }),
    base({
      id: 'print-scale-97',
      name: 'Impressão a 97% (ajustar à página)',
      description: 'Conteúdo reduzido a 97% dentro da página.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { contentScale: 0.97 },
      expectedQr: true,
    }),
    base({
      id: 'print-scale-103',
      name: 'Impressão a 103%',
      description: 'Conteúdo ampliado a 103% (bordas/marcadores perto do corte).',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { contentScale: 1.03 },
      expectedQr: true,
    }),
    base({
      id: 'photo-frame',
      name: 'Folha ocupando 80% do quadro sobre papéis',
      description: 'Folha menor no quadro, fundo cinza, leve desfoque e sombra.',
      examId: TEST_EXAM_ID,
      objectiveCount,
      fillPattern: perfectPattern,
      distortion: { contentScale: 0.8, contentBg: '#8a8a8a', blurRadius: 1, lightingGradient: 0.4 },
      expectedQr: true,
    }),
  ];
}

// ─── Result comparison ───────────────────────────────────────────────────────

/** Resolve o rótulo esperado de um padrão: 'A' → 'A'; 'A+B' → dupla
 * (espera status 'double'); 'B+partial-A' → 'B' (borrão não conta);
 * 'partial-X' → 'X' (marca leve de lápis deve ler); null → branco. */
export function expectedLabelForPattern(raw: string | null | undefined): { label: string | null; double: boolean } {
  if (!raw) return { label: null, double: false };
  const parts = raw.split('+');
  const solid = parts.filter((p) => /^[A-E]$/.test(p));
  if (solid.length >= 2) return { label: null, double: true };
  if (solid.length === 1) return { label: solid[0], double: false };
  const partial = parts.find((p) => p.startsWith('partial-'));
  if (partial) return { label: partial.slice('partial-'.length), double: false };
  return { label: null, double: false };
}

export function compareResults(
  answers: OmrAnswer[],
  expected: FillPattern,
): TestResult['mismatches'] {
  const mismatches: TestResult['mismatches'] = [];

  for (const ans of answers) {
    const expectedRaw = expected[ans.questionNumber] ?? null;
    const { label: expectedLabel, double } = expectedLabelForPattern(expectedRaw);

    if (double) {
      // Marcação dupla: só vale se o leitor sinalizou 'double'.
      if (ans.status !== 'double') {
        mismatches.push({
          qNum: ans.questionNumber,
          expected: 'dupla',
          got: ans.selectedLabel,
          status: ans.status,
        });
      }
      continue;
    }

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
