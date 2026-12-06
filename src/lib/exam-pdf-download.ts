import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

/**
 * Baixa o documento da avaliação (prova + folha oficial de respostas) como
 * PDF, com o layout exato da pré-visualização.
 *
 * Captura cada página `.pdf-page` do documento já renderizado com
 * html2canvas e monta um PDF A4 com o jsPDF — uma página do PDF por página
 * do documento, sem cortar conteúdo no meio. É o mesmo documento que o
 * "Imprimir PDF" manda para a impressora, mas como download direto, sem
 * passar pelo diálogo de impressão.
 */
export async function downloadExamPdf(rootEl: HTMLElement, fileName: string): Promise<void> {
  const pages = Array.from(rootEl.querySelectorAll<HTMLElement>('.pdf-page'));
  const elements = pages.length > 0 ? pages : [rootEl];
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

  for (let i = 0; i < elements.length; i++) {
    const canvas = await html2canvas(elements[i], {
      scale: 2,
      useCORS: true,
      backgroundColor: '#ffffff',
      // A pré-visualização tem sombra e margem entre as páginas; no PDF a
      // folha deve ocupar a página inteira, sem sombra.
      onclone: (clonedDoc) => {
        clonedDoc.querySelectorAll<HTMLElement>('.pdf-document').forEach((el) => {
          el.style.boxShadow = 'none';
          el.style.margin = '0';
        });
      },
    });
    const imgData = canvas.toDataURL('image/jpeg', 0.95);
    if (i > 0) doc.addPage();
    doc.addImage(imgData, 'JPEG', 0, 0, 210, 297);
  }

  doc.save(fileName);
}
