import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

/**
 * Baixa o documento da avaliação (prova + folha oficial de respostas) como
 * PDF, com o layout exato da pré-visualização.
 *
 * CAUSA DO BUG (2026-12-07): a página de questões é UM único elemento
 * `.pdf-page` com todas as questões (~1500mm de altura). A versão anterior
 * capturava esse elemento inteiro com html2canvas e o espremia em UMA
 * página A4 (210×297mm) — o texto saía microscópico e ilegível. A folha
 * oficial de respostas não era afetada porque ela já tem exatamente uma
 * página A4 de altura. (A impressão direta nunca teve o problema: o
 * navegador pagina o conteúdo sozinho, com `page-break-inside: avoid`.)
 *
 * Correção: cada `.pdf-page` capturado é fatiado em pedaços de altura A4,
 * com os cortes alinhados ao topo das questões (`.pdf-question`), para
 * nenhuma questão ser cortada no meio. Cada fatia vira uma página do PDF
 * em tamanho real. A folha oficial de respostas (sem `.pdf-question`)
 * continua saindo em uma única página, como antes. O gabarito, que não
 * tem `.pdf-page` e era capturado inteiro, também passa a ser fatiado.
 */

const PAGE_W_MM = 210;
const PAGE_H_MM = 297;

async function capturePage(el: HTMLElement): Promise<HTMLCanvasElement> {
  return html2canvas(el, {
    scale: 2,
    useCORS: true,
    backgroundColor: '#ffffff',
    // A pré-visualização tem sombra e margem entre as páginas; no PDF a
    // folha deve ocupar a página inteira, sem sombra.
    onclone: (clonedDoc) => {
      clonedDoc.querySelectorAll<HTMLElement>('.pdf-document').forEach((node) => {
        node.style.boxShadow = 'none';
        node.style.margin = '0';
      });
    },
  });
}

/** Topos das questões dentro do elemento capturado, em px do canvas. */
function questionTopsPx(el: HTMLElement, canvas: HTMLCanvasElement): number[] {
  const elRect = el.getBoundingClientRect();
  const factor = canvas.width / el.offsetWidth;
  const tops: number[] = [];
  el.querySelectorAll<HTMLElement>('.pdf-question').forEach((q) => {
    const top = (q.getBoundingClientRect().top - elRect.top) * factor;
    if (Number.isFinite(top) && top > 0 && top < canvas.height) tops.push(top);
  });
  return tops.sort((a, b) => a - b);
}

type Slice = { start: number; height: number };

/**
 * Divide o canvas em fatias de altura A4. Cada corte cai no topo de uma
 * questão (com uma folguinha acima, para não decepar o cabeçalho dela);
 * se nenhuma questão couber até o limite da fatia, o corte é reto.
 * A última fatia fica com o resto, mesmo que mais curta que uma página.
 */
function buildSlices(canvas: HTMLCanvasElement, questionTops: number[]): Slice[] {
  const sliceH = canvas.width * (PAGE_H_MM / PAGE_W_MM);
  const slices: Slice[] = [];
  let pos = 0;
  // Só corta quando sobra mais que ~1 página; o resto vira a última fatia.
  while (canvas.height - pos > sliceH * 1.08) {
    const target = pos + sliceH;
    let cut = target;
    for (const t of questionTops) {
      const c = t - 6; // folga acima do topo da questão
      if (c <= pos + 40) continue;
      if (c > target) break;
      cut = c;
    }
    // Evita uma última fatia minúscula: se restar menos de 15% de uma
    // página depois do corte, estende esta fatia até o fim (ela sai um
    // pouco mais estreita no PDF, mas sem cortar nada).
    if (canvas.height - cut < sliceH * 0.15) cut = canvas.height;
    slices.push({ start: pos, height: cut - pos });
    pos = cut;
    if (pos >= canvas.height) break;
  }
  if (pos < canvas.height) slices.push({ start: pos, height: canvas.height - pos });
  return slices;
}

function cropCanvas(source: HTMLCanvasElement, startY: number, height: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = source.width;
  out.height = Math.max(1, Math.floor(height));
  const ctx = out.getContext('2d');
  if (!ctx) return out;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(source, 0, startY, source.width, height, 0, 0, source.width, height);
  return out;
}

/** Encaixa a fatia dentro de uma página A4 preservando a proporção (sem distorcer). */
function fitInA4(wPx: number, hPx: number): { w: number; h: number } {
  const scale = Math.min(PAGE_W_MM / wPx, PAGE_H_MM / hPx);
  return { w: wPx * scale, h: hPx * scale };
}

export async function downloadExamPdf(rootEl: HTMLElement, fileName: string): Promise<void> {
  const pages = Array.from(rootEl.querySelectorAll<HTMLElement>('.pdf-page'));
  const elements = pages.length > 0 ? pages : [rootEl];
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  let firstPage = true;

  for (const el of elements) {
    const canvas = await capturePage(el);
    const tops = questionTopsPx(el, canvas);
    const slices = buildSlices(canvas, tops);
    for (const s of slices) {
      const sliceCanvas = s.height >= canvas.height ? canvas : cropCanvas(canvas, s.start, s.height);
      const imgData = sliceCanvas.toDataURL('image/jpeg', 0.95);
      const { w, h } = fitInA4(sliceCanvas.width, sliceCanvas.height);
      if (!firstPage) doc.addPage();
      firstPage = false;
      doc.addImage(imgData, 'JPEG', (PAGE_W_MM - w) / 2, 0, w, h);
    }
  }

  doc.save(fileName);
}
