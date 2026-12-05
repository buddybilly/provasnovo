import { forwardRef, useMemo } from 'react';
import QRCode from 'qrcode-generator';
import type { PdfExamData, PdfQuestion } from '@/lib/pdf-data';

type DocType = 'prova' | 'gabarito' | 'cartao';

type Props = {
  data: PdfExamData;
  docType: DocType;
};

const difficultyLabels: Record<string, string> = {
  facil: 'Fácil',
  intermediaria: 'Média',
  avancada: 'Difícil',
};

function formatDate(dateStr: string | null): string {
  if (!dateStr) return '___/___/______';
  try {
    const d = new Date(dateStr);
    return d.toLocaleDateString('pt-BR');
  } catch {
    return '___/___/______';
  }
}

function PageHeader({ data }: { data: PdfExamData }) {
  const { exam, discipline } = data;
  const header = data.header ?? null;
  const institution = data.institution ?? null;
  // Texto do cabeçalho padrão, senão o nome da instituição, senão o
  // cabeçalho simples anterior.
  const institutionName =
    header?.header_text?.trim() ||
    institution?.name ||
    (exam.professor_name ? 'Universidade' : 'Instituição de Ensino');
  const institutionSub =
    institution?.acronym && discipline?.name
      ? `${institution.acronym} · ${discipline.name}`
      : (discipline?.name ?? 'Odontologia');
  const logoUrl = header?.logo_url || institution?.logo_url || null;

  return (
    <div className="pdf-header">
      <div className="pdf-institution-box">
        {logoUrl && (
          <img
            src={logoUrl}
            alt="Logotipo da instituição"
            style={{ maxHeight: 48, maxWidth: 140, objectFit: 'contain', marginBottom: 6 }}
          />
        )}
        <div className="pdf-institution-name">{institutionName}</div>
        <div className="pdf-institution-sub">{institutionSub}</div>
      </div>
      <div className="pdf-exam-title">
        <h1>{exam.name}</h1>
        <p>Disciplina: {discipline?.name ?? '—'}</p>
        {exam.professor_name && <p>Professor(a): {exam.professor_name}</p>}
        {exam.semester && <p>Semestre: {exam.semester}{exam.academic_year ? ` / ${exam.academic_year}` : ''}</p>}
      </div>
    </div>
  );
}

const FIELD_LABELS: Record<string, string> = {
  Nome: 'Nome do aluno(a):',
  'Professor(a)': 'Professor(a):',
};

function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? `${field}:`;
}

function StudentInfoFields({ fields }: { fields?: string[] | null }) {
  // Sem cabeçalho padrão (ou sem campos configurados): layout atual.
  if (!fields || fields.length === 0) {
    return (
      <div className="pdf-student-info">
        <div className="pdf-field-line">
          <span className="pdf-field-label">Nome do aluno(a):</span>
          <span className="pdf-field-fill" />
        </div>
        <div className="pdf-field-row">
          <div className="pdf-field-line pdf-field-flex1">
            <span className="pdf-field-label">Matrícula:</span>
            <span className="pdf-field-fill" />
          </div>
          <div className="pdf-field-line pdf-field-flex2">
            <span className="pdf-field-label">Turma:</span>
            <span className="pdf-field-fill" />
          </div>
        </div>
        <div className="pdf-field-row">
          <div className="pdf-field-line pdf-field-flex1">
            <span className="pdf-field-label">Data:</span>
            <span className="pdf-field-fill" />
          </div>
          <div className="pdf-field-line pdf-field-flex1">
            <span className="pdf-field-label">Nota:</span>
            <span className="pdf-field-fill" />
          </div>
        </div>
      </div>
    );
  }

  // Campos do cabeçalho padrão: "Nome" ocupa a linha inteira, os demais
  // em pares, como no layout atual.
  const [first, ...rest] = fields;
  const rows: string[][] = [];
  if (first === 'Nome') {
    for (let i = 0; i < rest.length; i += 2) rows.push(rest.slice(i, i + 2));
  } else {
    rows.push([first]);
    for (let i = 0; i < rest.length; i += 2) rows.push(rest.slice(i, i + 2));
  }

  return (
    <div className="pdf-student-info">
      {first === 'Nome' && (
        <div className="pdf-field-line">
          <span className="pdf-field-label">{fieldLabel(first)}</span>
          <span className="pdf-field-fill" />
        </div>
      )}
      {rows.map((row, i) => (
        <div key={i} className="pdf-field-row">
          {row.map((field) => (
            <div key={field} className="pdf-field-line pdf-field-flex1">
              <span className="pdf-field-label">{fieldLabel(field)}</span>
              <span className="pdf-field-fill" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function ObjectiveQuestion({ q, number, showAnswer, showDifficulty }: { q: PdfQuestion; number: number; showAnswer: boolean; showDifficulty?: boolean }) {
  const alts = q.alternatives.sort((a, b) => a.label.localeCompare(b.label));
  const correctAlt = alts.find((a) => a.is_correct);

  return (
    <div className="pdf-question">
      <div className="pdf-question-header">
        <span className="pdf-q-number">Questão {number}</span>
        <div className="pdf-q-meta">
          {showDifficulty && <span className="pdf-q-difficulty">{difficultyLabels[q.difficulty] ?? q.difficulty}</span>}
          <span className="pdf-q-score">({q.exam_score.toFixed(2).replace('.', ',')} pontos)</span>
        </div>
      </div>
      <p className="pdf-q-content">{q.content}</p>
      <div className="pdf-alternatives">
        {alts.map((alt) => (
          <div
            key={alt.id}
            className={`pdf-alt ${showAnswer && alt.is_correct ? 'pdf-alt-correct' : ''}`}
          >
            <span className="pdf-alt-label">{alt.label})</span>
            <span className="pdf-alt-text">{alt.text}</span>
            {showAnswer && alt.is_correct && <span className="pdf-alt-marker">✓ Correta</span>}
          </div>
        ))}
      </div>
      {showAnswer && correctAlt?.justification && (
        <div className="pdf-justification">
          <strong>Justificativa:</strong> {correctAlt.justification}
        </div>
      )}
    </div>
  );
}

function DiscursiveQuestion({ q, number, showAnswer, showDifficulty }: { q: PdfQuestion; number: number; showAnswer: boolean; showDifficulty?: boolean }) {
  return (
    <div className="pdf-question">
      <div className="pdf-question-header">
        <span className="pdf-q-number">Questão {number}</span>
        <div className="pdf-q-meta">
          {showDifficulty && <span className="pdf-q-difficulty">{difficultyLabels[q.difficulty] ?? q.difficulty}</span>}
          <span className="pdf-q-score">({q.exam_score.toFixed(2).replace('.', ',')} pontos)</span>
        </div>
      </div>
      <p className="pdf-q-content">{q.content}</p>
      {!showAnswer && (
        <div className="pdf-answer-lines">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="pdf-answer-line" />
          ))}
        </div>
      )}
      {showAnswer && q.answer_key?.expected_answer && (
        <div className="pdf-expected-answer">
          <strong>Resposta esperada:</strong>
          <p>{q.answer_key.expected_answer}</p>
        </div>
      )}
      {showAnswer && q.answer_key?.correction_criteria && (
        <div className="pdf-correction-criteria">
          <strong>Critérios de correção:</strong>
          <p>{q.answer_key.correction_criteria}</p>
        </div>
      )}
    </div>
  );
}

/**
 * Folha de respostas institucional v2.0 — primeira folha da prova impressa
 * e cartão-resposta (docType 'cartao'), no padrão do modelo da instituição:
 * cabeçalho com os dados do aluno, valor das questões, grade de bolhas
 * A–E para correção pela câmera do celular (OMR) e notas das discursivas.
 *
 * Geometria OMR: o bloco acima da grade tem altura fixa de 80mm dentro do
 * .omr-page (padding superior 16mm), então a primeira bolha fica a 96mm do
 * topo da folha — exatamente o gridTopOffset do omr-processor (v2.0).
 * Não altere essas alturas sem atualizar o processador.
 */
function InstitutionalAnswerSheet({ data }: { data: PdfExamData }) {
  const { exam, discipline } = data;
  const header = data.header ?? null;
  const institution = data.institution ?? null;
  const logoUrl = header?.logo_url || institution?.logo_url || null;
  const shortId = exam.id.slice(0, 8).toUpperCase();

  const objectiveQuestions = data.questions.filter((q) => q.question_type === 'objetiva');
  const discursiveQuestions = data.questions.filter((q) => q.question_type === 'discursiva');
  const cols = 2;
  const perCol = Math.ceil(objectiveQuestions.length / cols);
  const colData: PdfQuestion[][] = [];
  for (let c = 0; c < cols; c++) {
    colData.push(objectiveQuestions.slice(c * perCol, (c + 1) * perCol));
  }

  const fmt = (n: number) =>
    n.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
  const objScores = objectiveQuestions.map((q) => q.exam_score);
  const objTotal = objScores.reduce((a, b) => a + b, 0);
  const objEach =
    objScores.length > 0 && objScores.every((s) => s === objScores[0])
      ? fmt(objScores[0])
      : null;
  const discScores = discursiveQuestions.map((q) => q.exam_score);
  const discTotal = discScores.reduce((a, b) => a + b, 0);
  const discEach =
    discScores.length > 0 && discScores.every((s) => s === discScores[0])
      ? fmt(discScores[0])
      : null;
  const discursiveStart = objectiveQuestions.length;

  return (
    <div className="pdf-document pdf-page omr-page">
      <CornerMarker position="tl" />
      <CornerMarker position="tr" />
      <CornerMarker position="bl" />
      <CornerMarker position="br" />

      <div className="omr-sheet-head">
        <div className="omr-top-bar">
          <div className="omr-sheet-brand">
            {logoUrl && (
              <img
                src={logoUrl}
                alt="Logotipo da instituição"
                style={{ maxHeight: 26, maxWidth: 110, objectFit: 'contain' }}
              />
            )}
            <div className="omr-doc-title">Folha de Respostas – Avaliação</div>
            <div className="omr-doc-subtitle">
              {exam.name} · {discipline?.name ?? 'Odontologia'}
            </div>
          </div>
          <QrCodeBlock examId={exam.id} version={CARTAO_VERSION} />
        </div>

        <div className="omr-exam-id-bar">
          <span className="omr-id-label">Avaliação:</span>
          <span className="omr-id-value">{shortId}</span>
          <span className="omr-id-sep">|</span>
          <span className="omr-id-label">Modelo:</span>
          <span className="omr-id-value">v{CARTAO_VERSION}</span>
          <span className="omr-id-sep">|</span>
          <span className="omr-id-label">Objetivas:</span>
          <span className="omr-id-value">{objectiveQuestions.length}</span>
          <span className="omr-id-sep">|</span>
          <span className="omr-id-label">Disciplina:</span>
          <span className="omr-id-value">{discipline?.name ?? '—'}</span>
        </div>

        <div className="omr-student-info omr-sheet-info">
          <div className="omr-field-line">
            <span className="omr-field-label">Nome:</span>
            <span className="omr-field-fill" />
          </div>
          <div className="omr-field-row">
            <div className="omr-field-line omr-field-flex2">
              <span className="omr-field-label">
                Professor(a)/Preceptor(a): {data.professors.join(' / ') || '—'}
              </span>
            </div>
            <div className="omr-field-line omr-field-flex1">
              <span className="omr-field-label">Data: {formatDate(exam.exam_date)}</span>
            </div>
          </div>
          <div className="omr-field-line">
            <span className="omr-field-label">Disciplina: {discipline?.name ?? '—'}</span>
          </div>
          <div className="omr-field-row">
            <div className="omr-field-line omr-field-flex2">
              <span className="omr-field-label">
                Turma/Período: {data.classRoom?.name ?? '—'}
                {exam.semester ? ` · ${exam.semester}` : ''}
              </span>
            </div>
            <div className="omr-field-line omr-field-flex1">
              <span className="omr-field-label">Nota:</span>
              <span className="omr-field-fill" />
            </div>
          </div>
        </div>

        <div className="omr-sheet-values">
          <p className="omr-sheet-values-title">Valor das questões</p>
          {objectiveQuestions.length > 0 && (
            <p>
              Múltipla escolha: {objEach ? `${objEach} pontos cada ` : ''}
              ({objectiveQuestions.length} questões = {fmt(objTotal)} pontos)
            </p>
          )}
          {discursiveQuestions.length > 0 && (
            <p>
              Discursivas: {discEach ? `${discEach} pontos cada ` : ''}
              ({discursiveQuestions.length} questões = {fmt(discTotal)} pontos)
            </p>
          )}
          <p>
            <strong>Total da avaliação: {fmt(data.maxScore)} pontos</strong>
          </p>
        </div>
      </div>

      <div className="omr-grid omr-sheet-grid">
        {colData.map((col, ci) => (
          <div key={ci} className="omr-column">
            {col.map((q, qi) => {
              const qIndex = ci * perCol + qi + 1;
              const alts = ['A', 'B', 'C', 'D', 'E'];
              return (
                <div key={q.id} className="omr-row">
                  <span className="omr-qnum">{qIndex.toString().padStart(2, '0')}</span>
                  <div className="omr-bubbles">
                    {alts.map((label) => (
                      <div key={label} className="omr-bubble-group">
                        <div className="omr-bubble" />
                        <span className="omr-bubble-label">{label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="omr-sheet-attention">
        <p className="omr-sheet-attention-title">Atenção:</p>
        <p>
          Marque apenas uma alternativa por questão, preenchendo completamente o círculo.
          Preencha com caneta preta ou azul, sem rasuras.
        </p>
        <p>As respostas discursivas devem ser registradas nos espaços próprios da avaliação.</p>
      </div>

      {discursiveQuestions.length > 0 && (
        <div className="omr-sheet-discursive">
          <p className="omr-sheet-discursive-title">Questões discursivas</p>
          {discursiveQuestions.map((q, i) => (
            <p key={q.id} className="omr-sheet-discursive-row">
              Questão {discursiveStart + i + 1} – {fmt(q.exam_score)} pontos
              <span className="omr-sheet-discursive-nota">
                Nota: <span className="omr-sheet-discursive-line" />
              </span>
            </p>
          ))}
        </div>
      )}

      <div className="omr-footer">
        <div className="omr-footer-left">
          <p>{discipline?.name ?? 'Odontologia'}</p>
        </div>
        <div className="omr-footer-right">
          <p>Folha de respostas – Página 1</p>
        </div>
      </div>
    </div>
  );
}

function ExamPaper({ data }: { data: PdfExamData }) {
  let qNum = 0;
  return (
    <>
      <InstitutionalAnswerSheet data={data} />
      <div className="pdf-document pdf-page">
      <PageHeader data={data} />
      <StudentInfoFields fields={data.header?.identification_fields} />
      <div className="pdf-instructions">
        <p>
          <strong>Instruções:</strong> Leia atentamente cada questão. Para questões objetivas, marque
          apenas uma alternativa. Para questões discursivas, escreva sua resposta nos campos indicados.
          Não é permitido o uso de calculadora. Total de questões: {data.questions.length}
          ({data.objectiveCount} objetivas, {data.discursiveCount} discursivas). Nota máxima: {data.maxScore.toFixed(2).replace('.', ',')}.
        </p>
      </div>
      <div className="pdf-questions-list">
        {data.questions.map((q) => {
          qNum++;
          return q.question_type === 'objetiva' ? (
            <ObjectiveQuestion key={q.id} q={q} number={qNum} showAnswer={false} />
          ) : (
            <DiscursiveQuestion key={q.id} q={q} number={qNum} showAnswer={false} />
          );
        })}
      </div>
      </div>
    </>
  );
}

function AnswerKeyPaper({ data }: { data: PdfExamData }) {
  let qNum = 0;

  return (
    <div className="pdf-document pdf-gabarito">
      <PageHeader data={data} />
      <div className="pdf-gabarito-banner">
        <h2>GABARITO DO PROFESSOR — DOCUMENTO CONFIDENCIAL</h2>
        <p>Não distribuir aos alunos. Contém respostas corretas, justificativas e critérios de correção.</p>
      </div>

      <div className="pdf-gabarito-summary">
        <table className="pdf-summary-table">
          <thead>
            <tr>
              <th>Questão</th>
              <th>Tipo</th>
              <th>Dificuldade</th>
              <th>Resposta</th>
              <th>Pontuação</th>
            </tr>
          </thead>
          <tbody>
            {data.questions.map((q) => {
              qNum++;
              const answer = q.question_type === 'objetiva'
                ? q.answer_key?.correct_label ?? '—'
                : 'Discursiva';
              return (
                <tr key={q.id}>
                  <td>{qNum}</td>
                  <td>{q.question_type === 'objetiva' ? 'Objetiva' : 'Discursiva'}</td>
                  <td>{difficultyLabels[q.difficulty] ?? q.difficulty}</td>
                  <td className="pdf-summary-answer">{answer}</td>
                  <td>{q.exam_score.toFixed(2).replace('.', ',')}</td>
                </tr>
              );
            })}
            <tr className="pdf-summary-total">
              <td colSpan={4}>Nota máxima da avaliação</td>
              <td>{data.maxScore.toFixed(2).replace('.', ',')}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="pdf-questions-list">
        {data.questions.map((q, i) => (
          q.question_type === 'objetiva' ? (
            <ObjectiveQuestion key={q.id} q={q} number={i + 1} showAnswer={true} showDifficulty={true} />
          ) : (
            <DiscursiveQuestion key={q.id} q={q} number={i + 1} showAnswer={true} showDifficulty={true} />
          )
        ))}
      </div>
    </div>
  );
}

const CARTAO_VERSION = '2.0';

function CornerMarker({ position }: { position: 'tl' | 'tr' | 'bl' | 'br' }) {
  return (
    <div className={`omr-corner omr-corner-${position}`}>
      <div className="omr-corner-inner" />
    </div>
  );
}

function QrCodeBlock({ examId, version }: { examId: string; version: string }) {
  const payload = `ODONTOPROVAS|exam=${examId}|v=${version}`;
  const { moduleCount, cells } = useMemo(() => {
    const qr = QRCode(0, 'M');
    qr.addData(payload);
    qr.make();
    const count = qr.getModuleCount();
    const matrix: boolean[] = [];
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        matrix.push(qr.isDark(r, c));
      }
    }
    return { moduleCount: count, cells: matrix };
  }, [payload]);

  const cellSize = 28 / moduleCount;

  return (
    <div className="omr-qr-block">
      <div className="omr-qr-frame">
        <svg
          width="28mm"
          height="28mm"
          viewBox={`0 0 ${moduleCount} ${moduleCount}`}
          xmlns="http://www.w3.org/2000/svg"
          shapeRendering="crispEdges"
        >
          <rect x="0" y="0" width={moduleCount} height={moduleCount} fill="white" />
          {cells.map((on, i) => {
            if (!on) return null;
            const r = Math.floor(i / moduleCount);
            const c = i % moduleCount;
            return <rect key={i} x={c} y={r} width="1" height="1" fill="black" />;
          })}
        </svg>
      </div>
      <div className="omr-qr-label">v{version} · {examId.slice(0, 8)}…</div>
    </div>
  );
}

/**
 * Cartão-resposta standalone: a mesma folha institucional v2.0 usada como
 * primeira folha da prova — uma única folha para preencher e corrigir.
 */
function AnswerCard({ data }: { data: PdfExamData }) {
  return <InstitutionalAnswerSheet data={data} />;
}


export const ExamPdfDocument = forwardRef<HTMLDivElement, Props>(({ data, docType }, ref) => {
  return (
    <div ref={ref} className="pdf-print-root">
      {docType === 'prova' && <ExamPaper data={data} />}
      {docType === 'gabarito' && <AnswerKeyPaper data={data} />}
      {docType === 'cartao' && <AnswerCard data={data} />}
    </div>
  );
});

ExamPdfDocument.displayName = 'ExamPdfDocument';
