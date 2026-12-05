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
 * Gabarito institucional — primeira folha de resposta da prova impressa,
 * conforme o modelo da instituição (CABECALHO_PROVA.docx): cabeçalho com
 * os dados do aluno, grade de respostas A–E (uma única alternativa por
 * questão, discursivas marcadas como DISCURSIVA) e as instruções de
 * preenchimento. O aluno preenche à mão, com caneta preta ou azul,
 * sem rasuras.
 */
function InstitutionalAnswerSheet({ data }: { data: PdfExamData }) {
  const { exam, discipline } = data;
  const header = data.header ?? null;
  const institution = data.institution ?? null;
  const institutionName =
    header?.header_text?.trim() ||
    institution?.name ||
    'FACULDADE ANHANGUERA DE SANTA BÁRBARA';
  const logoUrl = header?.logo_url || institution?.logo_url || null;
  const maxPoints = Number.isInteger(data.maxScore)
    ? String(data.maxScore)
    : data.maxScore.toFixed(2).replace('.', ',');
  const totalQuestions = data.questions.length;
  const half = Math.ceil(totalQuestions / 2);
  const columns: PdfQuestion[][] = [
    data.questions.slice(0, half),
    data.questions.slice(half),
  ];

  return (
    <div className="pdf-document pdf-page pdf-answer-sheet">
      <div className="pdf-sheet-top">
        <div className="pdf-sheet-logo">
          {logoUrl && (
            <img
              src={logoUrl}
              alt="Logotipo da instituição"
              style={{ maxHeight: 52, maxWidth: 150, objectFit: 'contain' }}
            />
          )}
        </div>
        <div className="pdf-sheet-institution">{institutionName}</div>
        <div className="pdf-sheet-nota">
          <span>Nota:</span>
          <span className="pdf-sheet-nota-line" />
        </div>
      </div>

      <h2 className="pdf-sheet-title">
        {exam.name} – {discipline?.name ?? 'Odontologia'} – {maxPoints} PONTOS
      </h2>

      <div className="pdf-sheet-headerbox">
        <div className="pdf-sheet-row">
          <div className="pdf-sheet-field pdf-sheet-flex3">
            <span className="pdf-sheet-label">Nome</span>
            <span className="pdf-sheet-fill" />
          </div>
          <div className="pdf-sheet-field pdf-sheet-flex2">
            <span className="pdf-sheet-label">Registro Acadêmico</span>
            <span className="pdf-sheet-fill" />
          </div>
        </div>
        <div className="pdf-sheet-row">
          <div className="pdf-sheet-field pdf-sheet-flex3">
            <span className="pdf-sheet-label">Professor(a): {data.professors.join(' / ') || '—'}</span>
          </div>
          <div className="pdf-sheet-field pdf-sheet-flex2">
            <span className="pdf-sheet-label">Turma: {data.classRoom?.name ?? '—'}</span>
          </div>
          <div className="pdf-sheet-field pdf-sheet-flex1">
            <span className="pdf-sheet-label">Curso: ODONTOLOGIA</span>
          </div>
        </div>
        <div className="pdf-sheet-row">
          <div className="pdf-sheet-field pdf-sheet-flex2">
            <span className="pdf-sheet-label">Disciplina: {discipline?.name ?? '—'}</span>
          </div>
          <div className="pdf-sheet-field pdf-sheet-flex1">
            <span className="pdf-sheet-label">Data: {formatDate(exam.exam_date)}</span>
          </div>
          <div className="pdf-sheet-field pdf-sheet-flex2">
            <span className="pdf-sheet-label">Assinatura</span>
            <span className="pdf-sheet-fill" />
          </div>
        </div>
      </div>

      <div className="pdf-sheet-grid">
        {columns.map((col, ci) => (
          <table key={ci} className="pdf-sheet-table">
            <tbody>
              {col.map((q, qi) => {
                const number = ci * half + qi + 1;
                if (q.question_type === 'discursiva') {
                  return (
                    <tr key={q.id}>
                      <td className="pdf-sheet-num">{number}</td>
                      <td colSpan={5} className="pdf-sheet-discursiva">DISCURSIVA</td>
                    </tr>
                  );
                }
                return (
                  <tr key={q.id}>
                    <td className="pdf-sheet-num">{number}</td>
                    {['A', 'B', 'C', 'D', 'E'].map((label) => (
                      <td key={label} className="pdf-sheet-cell">{label}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        ))}
      </div>

      <div className="pdf-sheet-instructions">
        <p className="pdf-sheet-instructions-title">Prezados Alunos ATENÇÃO:</p>
        <ol>
          <li>
            Preencham corretamente os dados do cabeçalho de forma legível:{' '}
            <strong>NOME, REGISTRO ACADÊMICO e ASSINATURA</strong>.
          </li>
          <li>
            Preencha o gabarito com <strong>caneta preta ou azul, sem rasuras</strong>.
          </li>
          <li>
            Após o início da prova, ela terá duração de 90 minutos (1 hora e 30 minutos).
          </li>
          <li>
            A prova contém {totalQuestions} questões ({data.objectiveCount} objetivas,{' '}
            {data.discursiveCount} discursivas). O valor de cada questão está descrito no
            enunciado.
          </li>
          <li>A prova deve ser entregue com o gabarito acima preenchido.</li>
          <li>Cada pergunta tem apenas uma resposta.</li>
          <li>
            Mais de uma resposta assinalada no gabarito, respostas rasuradas e a lápis não
            serão consideradas.
          </li>
        </ol>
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

const CARTAO_VERSION = '1.0';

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

function OmrStudentInfo() {
  return (
    <div className="omr-student-info">
      <div className="omr-field-line">
        <span className="omr-field-label">Nome completo:</span>
        <span className="omr-field-fill" />
      </div>
      <div className="omr-field-line">
        <span className="omr-field-label">Matrícula:</span>
        <span className="omr-field-fill omr-field-matricula" />
      </div>
      <div className="omr-field-row">
        <div className="omr-field-line omr-field-flex1">
          <span className="omr-field-label">Turma:</span>
          <span className="omr-field-fill" />
        </div>
        <div className="omr-field-line omr-field-flex1">
          <span className="omr-field-label">Data:</span>
          <span className="omr-field-fill" />
        </div>
      </div>
    </div>
  );
}

function AnswerCard({ data }: { data: PdfExamData }) {
  const objectiveQuestions = data.questions.filter((q) => q.question_type === 'objetiva');
  const cols = 2;
  const perCol = Math.ceil(objectiveQuestions.length / cols);
  const colData: PdfQuestion[][] = [];
  for (let c = 0; c < cols; c++) {
    colData.push(objectiveQuestions.slice(c * perCol, (c + 1) * perCol));
  }
  const shortId = data.exam.id.slice(0, 8).toUpperCase();

  return (
    <div className="pdf-document pdf-page omr-page">
      <CornerMarker position="tl" />
      <CornerMarker position="tr" />
      <CornerMarker position="bl" />
      <CornerMarker position="br" />

      <div className="omr-top-bar">
        <div className="omr-top-left">
          <div className="omr-doc-title">CARTÃO-RESPOSTA</div>
          <div className="omr-doc-subtitle">Leitura automática — ODONTOPROVAS IA</div>
        </div>
        <QrCodeBlock examId={data.exam.id} version={CARTAO_VERSION} />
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
        <span className="omr-id-value">{data.discipline?.name ?? '—'}</span>
      </div>

      <OmrStudentInfo />

      <div className="omr-instructions">
        <p className="omr-instructions-title">Instruções de preenchimento</p>
        <ul>
          <li>Use caneta esferográfica preta ou lápis 2B para marcar as respostas.</li>
          <li>Preencha <strong>completamente</strong> o círculo da alternativa escolhida.</li>
          <li>Marque <strong>apenas uma</strong> alternativa por questão.</li>
          <li>Não faça marcações fora dos círculos. Rasuras invalidam a leitura automática.</li>
        </ul>
        <div className="omr-example-row">
          <div className="omr-example-item">
            <div className="omr-bubble omr-bubble-filled" /><span className="omr-example-label">Correto</span>
          </div>
          <div className="omr-example-item">
            <div className="omr-bubble omr-bubble-partial" /><span className="omr-example-label">Incompleto</span>
          </div>
          <div className="omr-example-item">
            <div className="omr-bubble omr-bubble-crossed" /><span className="omr-example-label">Rasura</span>
          </div>
          <div className="omr-example-item">
            <div className="omr-bubble" /><span className="omr-example-label">Em branco</span>
          </div>
        </div>
      </div>

      <div className="omr-grid">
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

      <div className="omr-footer">
        <div className="omr-footer-left">
          <p>Assinatura do aluno: <span className="omr-signature-line" /></p>
        </div>
        <div className="omr-footer-right">
          <p>Modelo v{CARTAO_VERSION} · ID: {shortId}</p>
        </div>
      </div>
    </div>
  );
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
