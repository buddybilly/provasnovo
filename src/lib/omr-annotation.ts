/**
 * Imagem anotada de conferência (decisão do Francisco em 2026-12-13):
 * círculos sobre as bolhas da foto/frame lido, junto do gabarito, para
 * conferência visual antes e depois do registro.
 *
 * Cores pela CORREÇÃO (não só pelo estado da marcação):
 * - verde = certa (aluno marcou a alternativa do gabarito);
 * - vermelho = errada, rasurada/duvidosa, dupla ou em branco
 *   (em branco: círculo vermelho na bolha do gabarito, mostrando a que
 *   faltou; errada: vermelho na marcada e verde na do gabarito).
 *
 * A imagem base é a já alinhada/anotada pelo leitor (perspectiva
 * corrigida para A4 canônico); os círculos novos são desenhados por
 * cima, mais grossos, na mesma geometria da folha.
 */

import { OMR_LAYOUTS, type OmrSheetVariant } from '@/lib/omr-layout';
import type { CorrectionResult, OmrAnswer } from '@/lib/omr-processor';

export type BubbleAnnotationColor = 'green' | 'red' | 'gray';

const LABELS = ['A', 'B', 'C', 'D', 'E'];

/**
 * Cor do círculo de uma bolha. `marked` = aluno marcou esta bolha
 * (selecionada ou com preenchimento relevante em dupla/rasura).
 */
export function bubbleAnnotationColor(
  ans: OmrAnswer,
  label: string,
  correctLabel: string | null | undefined,
): BubbleAnnotationColor {
  const marked =
    ans.selectedLabel === label || (ans.fillRatios?.[label] ?? 0) >= 0.3;
  const isCorrectLabel = !!correctLabel && label === correctLabel;

  if (marked) {
    // Certa só quando marcação limpa na alternativa do gabarito.
    // Rasurada/dupla conta errada mesmo na letra certa.
    return ans.status === 'filled' && isCorrectLabel ? 'green' : 'red';
  }
  // Em branco ou errada: círculo vermelho na bolha do gabarito quando
  // nada foi marcado (mostra a que faltou); verde quando marcou outra
  // (mostra qual era a certa).
  if (isCorrectLabel) return ans.status === 'blank' ? 'red' : 'green';
  return 'gray';
}

const COLORS: Record<BubbleAnnotationColor, string> = {
  green: 'rgba(0,170,0,0.95)',
  red: 'rgba(230,0,0,0.95)',
  gray: 'rgba(190,190,190,0.45)',
};

/**
 * Clona a imagem anotada do leitor e desenha os círculos de conferência
 * por cima. Devolve null se não houver imagem/contexto.
 */
export function drawConferenceAnnotations(
  source: HTMLCanvasElement | null,
  answers: OmrAnswer[],
  correction: CorrectionResult | null,
  variant: OmrSheetVariant,
  objectiveCount: number,
): HTMLCanvasElement | null {
  if (!source || objectiveCount <= 0) return source;
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return source;
  ctx.drawImage(source, 0, 0);

  const layout = OMR_LAYOUTS[variant];
  const mmToPx = (mm: number) => (mm / 210) * canvas.width;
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
  const correctByQuestion = new Map(
    (correction?.answers ?? []).map((c) => [c.questionNumber, c.correctLabel]),
  );

  for (const ans of answers) {
    const col = Math.floor((ans.questionNumber - 1) / perCol);
    const row = (ans.questionNumber - 1) % perCol;
    const bubblesStartX = padLeft + col * (colWidth + colGap) + qNumWidth;
    const rowTopY = tableTopY + headerHeight + row * rowHeight;
    const correctLabel = correctByQuestion.get(ans.questionNumber);

    for (let bIdx = 0; bIdx < LABELS.length; bIdx++) {
      const label = LABELS[bIdx];
      const color = bubbleAnnotationColor(ans, label, correctLabel);
      const refined = ans.bubblePositions?.[label];
      const bx = refined ? refined.x * canvas.width : bubblesStartX + bIdx * bubbleSpacing + bubbleSpacing / 2;
      const by = refined ? refined.y * canvas.height : rowTopY + rowHeight / 2;
      ctx.strokeStyle = COLORS[color];
      ctx.lineWidth = color === 'gray' ? 1 : Math.max(3, bubbleDiameter * 0.14);
      ctx.beginPath();
      ctx.arc(bx, by, bubbleDiameter / 2 + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  return canvas;
}
