import { jsPDF } from 'jspdf';
import type { PdfExamData } from '@/lib/pdf-data';
import { sortQuestionsByMethodology } from '@/lib/question-order';

const difficultyLabels: Record<string, string> = {
  facil: 'Fácil',
  intermediaria: 'Média',
  avancada: 'Difícil',
};

const PAGE_MARGIN = 14;
const PAGE_WIDTH = 210;
const PAGE_HEIGHT = 297;
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;
const FONT_SIZE_BODY = 10;

export function generateGabaritoPdf(data: PdfExamData): void {
  // METODOLOGIA: objetivas primeiro (1..N, como as bolhas), discursivas
  // depois. O resumo abaixo é o gabarito de alternativas: só objetivas.
  const questions = sortQuestionsByMethodology(
    data.questions,
    (q) => q.question_type,
    (q) => q.order_index,
  );
  const objectiveQuestions = questions.filter((q) => q.question_type === 'objetiva');
  const discursiveQuestions = questions.filter((q) => q.question_type === 'discursiva');
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  // Metadados neutros: nenhuma menção ao sistema no arquivo baixado.
  doc.setProperties({
    title: `${data.exam.name} — Gabarito do Professor`,
    author: data.professors.join(' / '),
    creator: '',
  });
  let y = PAGE_MARGIN;

  const ensureSpace = (needed: number) => {
    if (y + needed > PAGE_HEIGHT - PAGE_MARGIN) {
      doc.addPage();
      y = PAGE_MARGIN;
    }
  };

  const writeText = (
    text: string,
    options: {
      fontSize?: number;
      bold?: boolean;
      indent?: number;
      color?: [number, number, number];
      lineHeight?: number;
    } = {},
  ) => {
    const fontSize = options.fontSize ?? FONT_SIZE_BODY;
    const bold = options.bold ?? false;
    const indent = options.indent ?? 0;
    const color = options.color ?? [26, 26, 26];
    const lh = options.lineHeight ?? 5;

    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(fontSize);
    doc.setTextColor(color[0], color[1], color[2]);

    const wrapped = doc.splitTextToSize(text, CONTENT_WIDTH - indent);
    for (const line of wrapped) {
      ensureSpace(lh);
      doc.text(line, PAGE_MARGIN + indent, y);
      y += lh;
    }
  };

  // ── Header ──
  // Sem nome, sigla, texto institucional ou logotipo: nenhuma indicação
  // de onde a avaliação foi realizada.
  // A disciplina é o nome da avaliação: título único, sem linha separada.
  writeText(data.exam.name, { fontSize: 13, bold: true });
  if (data.professors.length > 0) {
    writeText(
      `${data.professors.length > 1 ? 'Professores' : 'Professor(a)'}: ${data.professors.join(' / ')}`,
      { fontSize: 10, color: [51, 51, 51] },
    );
  }
  if (data.exam.semester) {
    writeText(`Semestre: ${data.exam.semester}${data.exam.academic_year ? ` / ${data.exam.academic_year}` : ''}`, { fontSize: 10, color: [51, 51, 51] });
  }
  if (data.scoreWarning) {
    y += 2;
    writeText(data.scoreWarning, { fontSize: 10, bold: true, color: [153, 27, 27], lineHeight: 5.5 });
  }
  y += 3;
  doc.setDrawColor(26, 26, 26);
  doc.setLineWidth(0.6);
  doc.line(PAGE_MARGIN, y, PAGE_MARGIN + CONTENT_WIDTH, y);
  y += 6;

  // ── Confidential banner ──
  ensureSpace(14);
  doc.setFillColor(183, 28, 28);
  doc.rect(PAGE_MARGIN, y, CONTENT_WIDTH, 12, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('GABARITO DO PROFESSOR — DOCUMENTO CONFIDENCIAL', PAGE_MARGIN + CONTENT_WIDTH / 2, y + 5, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('Não distribuir aos alunos. Contém respostas corretas, justificativas e critérios de correção.', PAGE_MARGIN + CONTENT_WIDTH / 2, y + 9, { align: 'center' });
  y += 16;

  // ── Summary table ──
  writeText('Gabarito das objetivas', { fontSize: 11, bold: true });
  writeText(
    (objectiveQuestions.length > 0
      ? `Questões 1 a ${objectiveQuestions.length}, na mesma ordem das bolhas da folha de respostas.`
      : 'Esta avaliação não tem questões objetivas.') +
      (discursiveQuestions.length > 0
        ? ` As discursivas vêm depois (questões ${objectiveQuestions.length + 1} a ${questions.length}), com a resposta esperada no fim deste documento.`
        : ''),
    { fontSize: 9, color: [85, 85, 85] },
  );
  y += 1;

  const colWidths = [18, 28, 30, 25, 25];
  const colX = colWidths.map((_, i) => PAGE_MARGIN + colWidths.slice(0, i).reduce((a, b) => a + b, 0));
  const tableWidth = colWidths.reduce((a, b) => a + b, 0);
  const rowH = 6;

  const headers = ['Questão', 'Tipo', 'Dificuldade', 'Resposta', 'Pontuação'];
  ensureSpace(rowH * 2);
  doc.setFillColor(26, 26, 26);
  doc.rect(PAGE_MARGIN, y, tableWidth, rowH, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  for (let i = 0; i < headers.length; i++) {
    doc.text(headers[i], colX[i] + 2, y + 4);
  }
  y += rowH;

  let qNum = 0;
  for (const q of objectiveQuestions) {
    qNum++;
    ensureSpace(rowH);
    if (qNum % 2 === 0) {
      doc.setFillColor(249, 249, 247);
      doc.rect(PAGE_MARGIN, y, tableWidth, rowH, 'F');
    }
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(26, 26, 26);

    const answer =
      q.answer_key?.correct_label ??
      q.alternatives.find((a) => a.is_correct)?.label ??
      'SEM GABARITO';
    const diff = difficultyLabels[q.difficulty] ?? q.difficulty;

    doc.text(String(qNum), colX[0] + 2, y + 4);
    doc.text('Objetiva', colX[1] + 2, y + 4);
    doc.text(diff, colX[2] + 2, y + 4);
    doc.setFont('helvetica', 'bold');
    doc.text(answer, colX[3] + 8, y + 4, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.text(Math.round(q.exam_score).toLocaleString('pt-BR'), colX[4] + 2, y + 4);
    y += rowH;
  }

  ensureSpace(rowH);
  doc.setFillColor(26, 26, 26);
  doc.rect(PAGE_MARGIN, y, tableWidth, rowH, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('Nota máxima da avaliação (objetivas + discursivas)', colX[0] + 2, y + 4);
  doc.text(Math.round(data.maxScore).toLocaleString('pt-BR'), colX[4] + 2, y + 4);
  y += 10;

  // ── Questions detail ──
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const number = i + 1;

    // Question header line
    ensureSpace(7);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(26, 26, 26);
    doc.text(`Questão ${number}`, PAGE_MARGIN, y);
    const diffLabel = difficultyLabels[q.difficulty] ?? q.difficulty;
    const scoreText = `(${Math.round(q.exam_score).toLocaleString('pt-BR')} pontos)`;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(102, 102, 102);
    doc.text(scoreText, PAGE_MARGIN + CONTENT_WIDTH, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(85, 85, 85);
    doc.text(diffLabel.toUpperCase(), PAGE_MARGIN + CONTENT_WIDTH - doc.getTextWidth(scoreText) - 8, y, { align: 'right' });
    y += 6;

    // Content
    writeText(q.content, { fontSize: FONT_SIZE_BODY, lineHeight: 5 });
    y += 1;

    if (q.question_type === 'objetiva') {
      const alts = q.alternatives.sort((a, b) => a.label.localeCompare(b.label));
      const gabaritoLabel =
        q.answer_key?.correct_label ?? alts.find((a) => a.is_correct)?.label ?? null;
      for (const alt of alts) {
        const isGabarito = alt.is_correct || alt.label === gabaritoLabel;
        const altText = `${alt.label}) ${alt.text}${isGabarito ? '  ✓ Correta' : ''}`;
        if (isGabarito) {
          const wrappedAlt = doc.splitTextToSize(altText, CONTENT_WIDTH - 4);
          const altHeight = wrappedAlt.length * 4.5 + 1;
          ensureSpace(altHeight);
          doc.setFillColor(224, 242, 241);
          doc.rect(PAGE_MARGIN, y - 1, CONTENT_WIDTH, altHeight, 'F');
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(9);
          doc.setTextColor(0, 105, 92);
          doc.text(wrappedAlt, PAGE_MARGIN + 2, y + 2);
          y += altHeight;
        } else {
          writeText(altText, { fontSize: 9, indent: 4, lineHeight: 4.5 });
        }
      }

      if (!gabaritoLabel) {
        writeText('SEM GABARITO CADASTRADO PARA ESTA QUESTÃO.', { fontSize: 9, bold: true, color: [153, 27, 27] });
      }
      const correctAlt = alts.find((a) => a.is_correct) ?? alts.find((a) => a.label === gabaritoLabel);
      if (correctAlt?.justification) {
        y += 1;
        const wrappedJust = doc.splitTextToSize(`Justificativa: ${correctAlt.justification}`, CONTENT_WIDTH - 6);
        const justHeight = wrappedJust.length * 4.5 + 3;
        ensureSpace(justHeight);
        doc.setFillColor(232, 245, 233);
        doc.rect(PAGE_MARGIN, y - 1, CONTENT_WIDTH, justHeight, 'F');
        doc.setDrawColor(46, 125, 50);
        doc.setLineWidth(0.8);
        doc.line(PAGE_MARGIN, y - 1, PAGE_MARGIN, y - 1 + justHeight);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(26, 26, 26);
        doc.text(wrappedJust, PAGE_MARGIN + 3, y + 2);
        y += justHeight;
      }
    } else {
      // Resposta esperada + critérios juntos: sem isso, os critérios
      // caíam sozinhos na página seguinte e o gabarito terminava com
      // uma folha quase em branco (2026-12-13).
      const expLines = q.answer_key?.expected_answer
        ? doc.splitTextToSize(`Resposta esperada: ${q.answer_key.expected_answer}`, CONTENT_WIDTH - 6).length
        : 0;
      const critLines = q.answer_key?.correction_criteria
        ? doc.splitTextToSize(`Critérios de correção: ${q.answer_key.correction_criteria}`, CONTENT_WIDTH - 6).length
        : 0;
      if (expLines + critLines > 0) {
        ensureSpace(expLines * 4.5 + critLines * 4.5 + 8);
      }
      if (q.answer_key?.expected_answer) {
        y += 1;
        const wrappedExp = doc.splitTextToSize(`Resposta esperada: ${q.answer_key.expected_answer}`, CONTENT_WIDTH - 6);
        const expHeight = wrappedExp.length * 4.5 + 3;
        ensureSpace(expHeight);
        doc.setFillColor(227, 242, 253);
        doc.rect(PAGE_MARGIN, y - 1, CONTENT_WIDTH, expHeight, 'F');
        doc.setDrawColor(21, 101, 192);
        doc.setLineWidth(0.8);
        doc.line(PAGE_MARGIN, y - 1, PAGE_MARGIN, y - 1 + expHeight);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(26, 26, 26);
        doc.text(wrappedExp, PAGE_MARGIN + 3, y + 2);
        y += expHeight;
      }

      if (q.answer_key?.correction_criteria) {
        y += 1;
        const wrappedCrit = doc.splitTextToSize(`Critérios de correção: ${q.answer_key.correction_criteria}`, CONTENT_WIDTH - 6);
        const critHeight = wrappedCrit.length * 4.5 + 3;
        ensureSpace(critHeight);
        doc.setFillColor(255, 243, 224);
        doc.rect(PAGE_MARGIN, y - 1, CONTENT_WIDTH, critHeight, 'F');
        doc.setDrawColor(230, 81, 0);
        doc.setLineWidth(0.8);
        doc.line(PAGE_MARGIN, y - 1, PAGE_MARGIN, y - 1 + critHeight);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(26, 26, 26);
        doc.text(wrappedCrit, PAGE_MARGIN + 3, y + 2);
        y += critHeight;
      }
    }

    y += 6;
  }

  // ── Save ──
  const fileName = `${data.exam.name.replace(/[^a-zA-Z0-9]/g, '_')}_gabarito.pdf`;
  doc.save(fileName);
}
