import { forwardRef, Fragment, useMemo } from 'react';
import { buildExamQrPayload, examQrMatrix } from '@/lib/exam-qr';
import type { PdfExamData, PdfQuestion } from '@/lib/pdf-data';
import type { OmrSheetVariant } from '@/lib/omr-layout';
import { sortQuestionsByMethodology } from '@/lib/question-order';
import logoAnhangueraSbo from '@/assets/logo-anhanguera-sbo';

/**
 * Logo da instituição na folha de respostas (pedido do professor,
 * 2026-12-13). Usa a logo cadastrada da instituição/cabeçalho quando
 * existe; sem cadastro, a logo oficial da Faculdade Anhanguera Santa
 * Bárbara d'Oeste embutida no app. Ocupa o espaço já reservado no
 * cabeçalho — não desloca título, caixa, QR nem a grade de bolhas.
 */
function InstitutionLogo({ data, className }: { data: PdfExamData; className: string }) {
  const src = data.institution?.logo_url || data.header?.logo_url || logoAnhangueraSbo;
  const alt = data.institution?.name || 'Faculdade Anhanguera Santa Bárbara d’Oeste';
  return <img className={className} src={src} alt={alt} />;
}

type DocType = 'prova' | 'gabarito' | 'cartao' | 'gabarito-folha';

type Props = {
  data: PdfExamData;
  docType: DocType;
  /** Variante da folha de respostas ('celular' é o padrão de impressão). */
  sheetVariant?: OmrSheetVariant;
};

const difficultyLabels: Record<string, string> = {
  facil: 'Fácil',
  intermediaria: 'Média',
  avancada: 'Difícil',
};

/**
 * METODOLOGIA: objetivas primeiro (1..N), discursivas depois. Os dados já
 * vêm ordenados de loadExamForPdf; ordenar aqui de novo é uma trava para
 * nenhum documento imprimir discursiva no meio das objetivas.
 */
function orderedQuestions(data: PdfExamData): PdfQuestion[] {
  return sortQuestionsByMethodology(data.questions, (q) => q.question_type, (q) => q.order_index);
}

/** Alternativa correta da questão (gabarito), ou null se não houver. */
function correctLabel(q: PdfQuestion): string | null {
  return q.answer_key?.correct_label ?? q.alternatives.find((a) => a.is_correct)?.label ?? null;
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return '___/___/______';
  // exam_date é data somente-dia ('YYYY-MM-DD'): montar DD/MM/AAAA direto,
  // sem passar por Date — new Date('2026-12-14') é meia-noite UTC e, no
  // fuso America/Sao_Paulo, imprimia 13/12/2026 (um dia antes).
  const [y, m, d] = dateStr.slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : '___/___/______';
}

function PageHeader({ data }: { data: PdfExamData }) {
  const { exam } = data;
  // Nenhuma indicação de onde a avaliação foi realizada: sem nome, sigla,
  // texto de cabeçalho institucional ou logotipo em qualquer documento.
  // A disciplina é o nome da avaliação (regra do professor, 2026-12-11):
  // o título já é o nome da avaliação, sem linha de disciplina separada.
  return (
    <div className="pdf-header">
      <div className="pdf-exam-title">
        <h1>{exam.name}</h1>
        {data.professors.length > 0 && (
          <p>
            {data.professors.length > 1 ? 'Professores' : 'Professor(a)'}:{' '}
            {data.professors.join(' / ')}
          </p>
        )}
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
  const gabarito = correctLabel(q);
  const correctAlt = alts.find((a) => a.is_correct) ?? alts.find((a) => a.label === gabarito);

  return (
    <div className="pdf-question">
      <div className="pdf-question-header">
        <span className="pdf-q-number">Questão {number}</span>
        <div className="pdf-q-meta">
          {showDifficulty && <span className="pdf-q-difficulty">{difficultyLabels[q.difficulty] ?? q.difficulty}</span>}
          <span className="pdf-q-score">({Math.round(q.exam_score).toLocaleString('pt-BR')} pontos)</span>
        </div>
      </div>
      <p className="pdf-q-content">{q.content}</p>
      <div className="pdf-alternatives">
        {alts.map((alt) => {
          const isGabarito = alt.is_correct || alt.label === gabarito;
          return (
          <div
            key={alt.id}
            className={`pdf-alt ${showAnswer && isGabarito ? 'pdf-alt-correct' : ''}`}
          >
            <span className="pdf-alt-label">{alt.label})</span>
            <span className="pdf-alt-text">{alt.text}</span>
            {showAnswer && isGabarito && <span className="pdf-alt-marker">✓ Correta</span>}
          </div>
          );
        })}
      </div>
      {showAnswer && !gabarito && (
        <div className="pdf-justification">
          <strong>⚠ Sem gabarito cadastrado para esta questão.</strong>
        </div>
      )}
      {showAnswer && correctAlt?.justification && (
        <div className="pdf-justification">
          <strong>Justificativa:</strong> {correctAlt.justification}
        </div>
      )}
    </div>
  );
}

function DiscursiveQuestion({ q, number, showAnswer, showDifficulty }: { q: PdfQuestion; number: number; showAnswer: boolean; showDifficulty?: boolean }) {
  // Na prova do aluno (showAnswer=false), cada discursiva ocupa exatamente
  // METADE de uma página A4 impressa, com pautas preenchendo o restante da
  // metade (regra do professor, 2026-12-11). No gabarito (showAnswer=true)
  // o bloco flui normalmente, com a resposta esperada — sem meia página.
  const halfPage = !showAnswer;
  return (
    <div className={`pdf-question${halfPage ? ' pdf-discursive-half' : ''}`}>
      <div className="pdf-question-header">
        <span className="pdf-q-number">Questão {number}</span>
        <div className="pdf-q-meta">
          {showDifficulty && <span className="pdf-q-difficulty">{difficultyLabels[q.difficulty] ?? q.difficulty}</span>}
          <span className="pdf-q-score">({Math.round(q.exam_score).toLocaleString('pt-BR')} pontos)</span>
        </div>
      </div>
      <p className="pdf-q-content">{q.content}</p>
      {!showAnswer && (
        <div className="pdf-answer-lines" aria-hidden="true">
          {/* Pautas de sobra: o contêiner flexível corta o excesso, então
              enunciado longo só reduz o número de linhas visíveis — nunca
              vaza para a metade seguinte. */}
          {Array.from({ length: 16 }).map((_, i) => (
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
      {showAnswer && !q.answer_key?.expected_answer && !q.answer_key?.correction_criteria && (
        <div className="pdf-expected-answer">
          <strong>⚠ Sem resposta esperada cadastrada para esta discursiva.</strong>
        </div>
      )}
    </div>
  );
}

/**
 * Folha de respostas institucional v2.0 — primeira folha da prova impressa
 * e cartão-resposta (docType 'cartao'). Reproduz EXATAMENTE o layout da
 * primeira página do modelo oficial ("FOLHA DE RESPOSTAS –
 * AVALIAÇÃO"): logotipo, título, caixa de identificação, valor das
 * questões, grade de bolhas A–E, atenção e questões discursivas com nota.
 *
 * Correção pelo celular (OMR): a avaliação já é selecionada na tela de
 * correção antes da foto; a folha traz o QR de identificação no canto
 * superior direito do cabeçalho (só aqui — não nas páginas de questões)
 * e os 4 marcadores de canto (nas margens em branco, fora do layout)
 * para a correção de perspectiva.
 *
 * Geometria OMR (medida no PDF oficial, p. 1): .omr-page tem padding
 * 16mm/17,9mm e o bloco .omr-sheet-head tem altura fixa de 104mm; a tabela
 * da grade começa a 119,9mm do topo, cabeçalho de 7,9mm, linhas de 10mm,
 * e a primeira bolha (7mm) tem o centro a 132,8mm. Não altere essas
 * medidas sem atualizar o processador.
 */

/**
 * A grade OMR é calibrada para 20 objetivas por folha (2 colunas × 10).
 * Quantidade diferente DESCONFIGURAVA a folha (2026-12-12): 24 objetivas
 * vazavam da moldura e da página; 16 deixavam a moldura vazia com as
 * discursivas dentro dela. Correção: paginar de 20 em 20 e completar a
 * última folha com linhas vazias (sem número nem bolha) até 10 por
 * coluna — geometria, moldura e calibragem intactas em qualquer total.
 */
function objectiveChunks(objectiveQuestions: PdfQuestion[]): PdfQuestion[][] {
  const chunks: PdfQuestion[][] = [];
  for (let i = 0; i < Math.max(objectiveQuestions.length, 1); i += 20) {
    chunks.push(objectiveQuestions.slice(i, i + 20));
  }
  return chunks;
}

function InstitutionalAnswerSheetPage({ data, filledCorrect = false, mcOnly = false, chunk, chunkStart, isLast, pageNum }: { data: PdfExamData; filledCorrect?: boolean; mcOnly?: boolean; chunk: PdfQuestion[]; chunkStart: number; isLast: boolean; pageNum: number }) {
  const { exam } = data;

  const ordered = orderedQuestions(data);
  const objectiveQuestions = ordered.filter((q) => q.question_type === 'objetiva');
  const discursiveQuestions = ordered.filter((q) => q.question_type === 'discursiva');
  const cols = 2;
  const perCol = 10;
  const colData: (PdfQuestion | null)[][] = [];
  for (let c = 0; c < cols; c++) {
    const col: (PdfQuestion | null)[] = chunk.slice(c * perCol, (c + 1) * perCol);
    while (col.length < perCol) col.push(null);
    colData.push(col);
  }

  const fmt = (n: number) =>
    Math.round(n).toLocaleString('pt-BR');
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
        {/* QR de identificação da avaliação — SOMENTE na folha oficial de
            respostas, no canto superior direito do cabeçalho. Não desloca
            nenhum elemento (posição absoluta dentro do cabeçalho, que tem
            altura fixa), então a grade de bolhas mantém a calibragem exata. */}
        <div className="omr-sheet-qr">
          <QrCodeBlock examId={exam.id} version={CARTAO_VERSION} sizeMm={32} framed={false} showLabel={false} />
        </div>
        <div className="omr-sheet-logo">
          <InstitutionLogo data={data} className="omr-sheet-logo-img" />
        </div>

        <h2 className="omr-sheet-title">{filledCorrect ? 'FOLHA DE RESPOSTAS – GABARITO' : 'FOLHA DE RESPOSTAS – AVALIAÇÃO'}</h2>

        <div className="omr-sheet-idbox">
          <div className="omr-sheet-idrow">
            <span className="omr-sheet-idlabel">Nome:</span>
            <span className="omr-sheet-idline" />
          </div>
          <div className="omr-sheet-idrow">
            <span className="omr-sheet-idlabel omr-sheet-professor">
              Professor/Preceptor: {data.professors.join(' / ') || '—'}
            </span>
          </div>
          <div className="omr-sheet-idrow">
            <span className="omr-sheet-idlabel omr-sheet-discipline">
              Avaliação: {exam.name}
            </span>
            <span className="omr-sheet-idlabel omr-sheet-idright">
              Data: {formatDate(exam.exam_date)}
            </span>
          </div>
          <div className="omr-sheet-idrow">
            <span className="omr-sheet-idlabel">Turma/Período:</span>
            <span className="omr-sheet-idline" />
            <span className="omr-sheet-idlabel omr-sheet-idright">Nota:</span>
            <span className="omr-sheet-idline omr-sheet-idline-nota" />
          </div>
        </div>

        <div className="omr-sheet-values">
          <p className="omr-sheet-values-title">VALOR DAS QUESTÕES</p>
          {objectiveQuestions.length > 0 && (
            <p>
              Múltipla escolha: {objEach ? `${objEach} pontos cada ` : ''}
              ({objectiveQuestions.length} questões = {fmt(objTotal)} pontos)
            </p>
          )}
          {!mcOnly && discursiveQuestions.length > 0 && (
            <p>
              Discursivas: {discEach ? `${discEach} pontos cada ` : ''}
              ({discursiveQuestions.length} questões = {fmt(discTotal)} pontos)
            </p>
          )}
          {!mcOnly && (
            <p>
              <strong>TOTAL DA AVALIAÇÃO: {fmt(data.maxScore)} PONTOS</strong>
            </p>
          )}
        </div>
      </div>

      <div className="omr-sheet-grid">
        {colData.map((col, ci) => (
          <table key={ci} className="omr-sheet-table">
            <thead>
              <tr>
                <th className="omr-sheet-numcol">Nº</th>
                {['A', 'B', 'C', 'D', 'E'].map((label) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {col.map((q, qi) => {
                const qIndex = chunkStart + ci * perCol + qi + 1;
                if (!q) return (<tr key={`vazia-${ci}-${qi}`}><td className="omr-sheet-numcol" />{['A','B','C','D','E'].map((label) => <td key={label} />)}</tr>);
                return (
                  <tr key={q.id}>
                    <td className="omr-sheet-numcol">{qIndex}</td>
                    {['A', 'B', 'C', 'D', 'E'].map((label) => (
                      <td key={label}>
                        <span className={`omr-sheet-bubble${filledCorrect && correctLabel(q) === label ? ' omr-bubble-filled' : ''}`} />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        ))}
      </div>

      <div className="omr-sheet-attention">
        <p className="omr-sheet-attention-title">ATENÇÃO:</p>
        <p>
          Marque apenas uma alternativa por questão, preenchendo completamente o círculo.
          Preencha com caneta preta ou azul, sem rasuras.
        </p>
        {!mcOnly && <p>As respostas discursivas devem ser registradas nos espaços próprios da avaliação.</p>}
      </div>

      {!mcOnly && isLast && discursiveQuestions.length > 0 && (
        <div className="omr-sheet-discursive">
          <p className="omr-sheet-discursive-title">QUESTÕES DISCURSIVAS</p>
          <div className={discursiveQuestions.length > 2 ? 'omr-sheet-discursive-grid' : undefined}>
            {discursiveQuestions.map((q, i) => (
              <p key={q.id} className="omr-sheet-discursive-row">
                Questão {discursiveStart + i + 1} – {fmt(q.exam_score)} pontos
                <span className="omr-sheet-discursive-nota">
                  Nota: <span className="omr-sheet-discursive-line" />
                </span>
              </p>
            ))}
          </div>
        </div>
      )}

      <div className="omr-sheet-footer">
        <span>{exam.name}</span>
        <span>Folha de respostas – Página {pageNum}</span>
      </div>
    </div>
  );
}

/**
 * Verso em branco intencional (pedido do professor, 2026-12-13): a
 * impressão das provas é frente e verso, e a folha de respostas precisa
 * ficar isolada — sem conteúdo no verso — para não haver transparência
 * do texto de trás atrapalhando a nitidez das bolhas na leitura.
 * Inserida depois de CADA folha de respostas (inclusive quando ela é a
 * última página, para o duplex fechar a folha física): na impressão
 * frente e verso, esta página cai no verso da folha e o conteúdo
 * seguinte começa na frente da próxima folha física.
 * A marca mínima no rodapé é segura para o OMR: fica nesta página em
 * branco, nunca na folha lida; se alguém escanear o verso, não há QR
 * nem moldura e a leitura é recusada, sem nota errada.
 */
function BlankVersoPage() {
  return (
    <div className="pdf-document pdf-page pdf-blank-verso" aria-hidden="true">
      <p className="pdf-blank-verso-note">Verso intencionalmente em branco</p>
    </div>
  );
}

function InstitutionalAnswerSheet({ data, filledCorrect = false, mcOnly = false }: { data: PdfExamData; filledCorrect?: boolean; mcOnly?: boolean }) {
  const chunks = objectiveChunks(orderedQuestions(data).filter((q) => q.question_type === 'objetiva'));
  return (<>{chunks.map((chunk, i) => (
    <Fragment key={i}>
      <InstitutionalAnswerSheetPage data={data} filledCorrect={filledCorrect} mcOnly={mcOnly} chunk={chunk} chunkStart={i * 20} isLast={i === chunks.length - 1} pageNum={i + 1} />
      <BlankVersoPage />
    </Fragment>
  ))}</>);
}

const CARTAO_MOBILE_VERSION = '3.0';

/**
 * Folha otimizada para leitura pelo celular v3.0 — NOVA VARIANTE. Não
 * altera a folha oficial: mesmos dados (identificação, valores,
 * discursivas), mesmo QR de identificação (versão 3.0, na mesma posição
 * absoluta: topo 22mm, borda direita a 17,9mm da folha), mesmas 20
 * questões A–E em 1 página A4. Geometria em src/lib/omr-layout.ts
 * (variante 'celular') e estilos .omr-m-* em index.css: bolhas 9mm,
 * linhas 13mm, passo 14mm, marcadores em L de 14mm, preto/branco puro
 * e moldura de enquadramento para alinhar na leitura ao vivo.
 */
function MobileOptimizedAnswerSheetPage({ data, filledCorrect = false, mcOnly = false, chunk, chunkStart, isLast, pageNum }: { data: PdfExamData; filledCorrect?: boolean; mcOnly?: boolean; chunk: PdfQuestion[]; chunkStart: number; isLast: boolean; pageNum: number }) {
  const { exam } = data;

  const ordered = orderedQuestions(data);
  const objectiveQuestions = ordered.filter((q) => q.question_type === 'objetiva');
  const discursiveQuestions = ordered.filter((q) => q.question_type === 'discursiva');
  const cols = 2;
  const perCol = 10;
  const colData: (PdfQuestion | null)[][] = [];
  for (let c = 0; c < cols; c++) {
    const col: (PdfQuestion | null)[] = chunk.slice(c * perCol, (c + 1) * perCol);
    while (col.length < perCol) col.push(null);
    colData.push(col);
  }

  const fmt = (n: number) =>
    Math.round(n).toLocaleString('pt-BR');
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
    <div className="pdf-document pdf-page omr-page omr-m-page">
      {/* Sem moldura da página na v3.1: ela cruzava a moldura do
          quadro e fundia os contornos, impedindo a detecção. */}
      {/* Moldura forte ao redor do QUADRO DE RESPOSTAS (v3.1): alvo
          primário de alinhamento do leitor. Geometria em
          omr-layout.ts (gridFrame): borda externa 6/82 → 200/233mm,
          traço 2,2mm. Não move nenhuma bolha. */}
      <div className="omr-m-grid-frame" aria-hidden="true" />
      {/* Versão VISÍVEL da folha (2026-12-12): o professor imprimiu a
          folha de teste antiga sem perceber — a versão impressa grande
          evita confundir folhas de versões diferentes. */}
      <div className="omr-m-version" aria-hidden="true">FOLHA v3.1</div>
      <MobileCornerMarker position="tl" />
      <MobileCornerMarker position="tr" />
      <MobileCornerMarker position="bl" />
      <MobileCornerMarker position="br" />

      <div className="omr-m-head">
        {/* QR de identificação — versão 3.0, na MESMA posição absoluta da
            folha oficial (topo 22mm, borda direita a 17,9mm da folha), para
            a detecção de QR não mudar. A versão no QR identifica a
            variante para o leitor. */}
        <div className="omr-m-qr">
          <QrCodeBlock examId={exam.id} version={CARTAO_MOBILE_VERSION} sizeMm={34} framed={false} showLabel={false} />
        </div>
        <div className="omr-m-logo">
          <InstitutionLogo data={data} className="omr-m-logo-img" />
        </div>

        <h2 className="omr-m-title">{filledCorrect ? 'FOLHA DE RESPOSTAS – GABARITO' : 'FOLHA DE RESPOSTAS – AVALIAÇÃO'}</h2>
        {/* Sem subtítulo impresso (pedido do professor); o espaço é
            mantido vazio para a caixa de identificação, o QR e a grade
            de bolhas não se moverem um milímetro. */}
        <p className="omr-m-subtitle" aria-hidden="true">&nbsp;</p>

        <div className="omr-m-idbox">
          <div className="omr-m-idrow">
            <span className="omr-m-idlabel">Nome:</span>
            <span className="omr-m-idline" />
          </div>
          <div className="omr-m-idrow">
            <span className="omr-m-idlabel omr-m-professor">
              Professor/Preceptor: {data.professors.join(' / ') || '—'}
            </span>
          </div>
          <div className="omr-m-idrow">
            <span className="omr-m-idlabel omr-m-discipline">
              Avaliação: {exam.name}
            </span>
            <span className="omr-m-idlabel omr-m-idright">
              Data: {formatDate(exam.exam_date)}
            </span>
          </div>
          <div className="omr-m-idrow">
            <span className="omr-m-idlabel">Turma/Período:</span>
            <span className="omr-m-idline" />
            <span className="omr-m-idlabel omr-m-idright">Nota:</span>
            <span className="omr-m-idline omr-m-idline-nota" />
          </div>
        </div>

        <div className="omr-m-values">
          <p className="omr-m-values-title">VALOR DAS QUESTÕES</p>
          {objectiveQuestions.length > 0 && (
            <p>
              Múltipla escolha: {objEach ? `${objEach} pontos cada ` : ''}
              ({objectiveQuestions.length} questões = {fmt(objTotal)} pontos)
            </p>
          )}
          {!mcOnly && discursiveQuestions.length > 0 && (
            <p>
              Discursivas: {discEach ? `${discEach} pontos cada ` : ''}
              ({discursiveQuestions.length} questões = {fmt(discTotal)} pontos)
            </p>
          )}
          {!mcOnly && (
            <p>
              <strong>TOTAL DA AVALIAÇÃO: {fmt(data.maxScore)} PONTOS</strong>
            </p>
          )}
        </div>
      </div>

      <div className="omr-m-grid">
        {colData.map((col, ci) => (
          <table key={ci} className="omr-m-table">
            <thead>
              <tr>
                <th className="omr-m-numcol">Nº</th>
                {['A', 'B', 'C', 'D', 'E'].map((label) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {col.map((q, qi) => {
                const qIndex = chunkStart + ci * perCol + qi + 1;
                if (!q) return (<tr key={`vazia-${ci}-${qi}`}><td className="omr-m-numcol" />{['A','B','C','D','E'].map((label) => <td key={label} />)}</tr>);
                return (
                  <tr key={q.id}>
                    <td className="omr-m-numcol">{qIndex}</td>
                    {['A', 'B', 'C', 'D', 'E'].map((label) => (
                      <td key={label}>
                        <span className={`omr-m-bubble${filledCorrect && correctLabel(q) === label ? ' omr-bubble-filled' : ''}`} />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        ))}
      </div>

      <div className="omr-m-attention">
        <p className="omr-m-attention-title">ATENÇÃO:</p>
        <p>
          Marque apenas uma alternativa por questão, preenchendo completamente o círculo.
          Preencha com caneta preta ou azul, sem rasuras.
        </p>
        {!mcOnly && <p>As respostas discursivas devem ser registradas nos espaços próprios da avaliação.</p>}
      </div>

      {!mcOnly && isLast && discursiveQuestions.length > 0 && (
        <div className="omr-m-discursive">
          <p className="omr-m-discursive-title">QUESTÕES DISCURSIVAS</p>
          <div className={discursiveQuestions.length > 2 ? 'omr-m-discursive-grid' : undefined}>
            {discursiveQuestions.map((q, i) => (
              <p key={q.id} className="omr-m-discursive-row">
                Questão {discursiveStart + i + 1} – {fmt(q.exam_score)} pontos
                <span className="omr-m-discursive-nota">
                  Nota: <span className="omr-m-discursive-line" />
                </span>
              </p>
            ))}
          </div>
        </div>
      )}

      <div className="omr-m-footer">
        <span>{exam.name}</span>
        <span>Página {pageNum}</span>
      </div>
    </div>
  );
}

function MobileOptimizedAnswerSheet({ data, filledCorrect = false, mcOnly = false }: { data: PdfExamData; filledCorrect?: boolean; mcOnly?: boolean }) {
  const chunks = objectiveChunks(orderedQuestions(data).filter((q) => q.question_type === 'objetiva'));
  return (<>{chunks.map((chunk, i) => (
    <Fragment key={i}>
      <MobileOptimizedAnswerSheetPage data={data} filledCorrect={filledCorrect} mcOnly={mcOnly} chunk={chunk} chunkStart={i * 20} isLast={i === chunks.length - 1} pageNum={i + 1} />
      <BlankVersoPage />
    </Fragment>
  ))}</>);
}

function ExamPaper({ data, sheetVariant = 'celular' }: { data: PdfExamData; sheetVariant?: OmrSheetVariant }) {
  const questions = orderedQuestions(data);
  const objectiveQuestions = questions.filter((q) => q.question_type === 'objetiva');
  const discursiveQuestions = questions.filter((q) => q.question_type === 'discursiva');
  return (
    <>
      {sheetVariant === 'celular' ? (
        <MobileOptimizedAnswerSheet data={data} />
      ) : (
        <InstitutionalAnswerSheet data={data} />
      )}
      <div className="pdf-document pdf-page">
      <PageHeader data={data} />
      <StudentInfoFields fields={data.header?.identification_fields?.filter((field) => !/institui|faculdade|universidade/i.test(field))} />
      <div className="pdf-instructions">
        <p>
          <strong>Instruções:</strong> Leia atentamente cada questão. Para questões objetivas, marque
          apenas uma alternativa. Para questões discursivas, escreva sua resposta nos campos indicados.
          As questões de múltipla escolha vêm primeiro e as discursivas no final. Não é permitido o uso de calculadora. Total de questões: {data.questions.length}
          ({data.objectiveCount} objetivas, {data.discursiveCount} discursivas). Nota máxima: {Math.round(data.maxScore).toLocaleString('pt-BR')} pontos.
        </p>
      </div>
      <div className="pdf-questions-list">
        {objectiveQuestions.map((q, i) => (
          <ObjectiveQuestion key={q.id} q={q} number={i + 1} showAnswer={false} />
        ))}
      </div>
      {discursiveQuestions.length > 0 && (
        // Seção discursiva sempre começa em página nova: cada questão ocupa
        // metade da página (2 por página, com pautas), então a primeira
        // metade precisa coincidir com o topo de uma página A4.
        <div className="pdf-questions-list pdf-discursive-section">
          {discursiveQuestions.map((q, i) => (
            <DiscursiveQuestion
              key={q.id}
              q={q}
              number={objectiveQuestions.length + i + 1}
              showAnswer={false}
            />
          ))}
        </div>
      )}
      </div>
    </>
  );
}

function AnswerKeyPaper({ data }: { data: PdfExamData }) {
  const questions = orderedQuestions(data);
  // Gabarito de alternativas: SOMENTE objetivas, numeradas 1..N como as
  // bolhas da folha. As discursivas vêm depois, com a resposta esperada.
  const objectiveQuestions = questions.filter((q) => q.question_type === 'objetiva');
  const discursiveQuestions = questions.filter((q) => q.question_type === 'discursiva');

  return (
    <div className="pdf-document pdf-gabarito">
      <PageHeader data={data} />
      <div className="pdf-gabarito-banner">
        <h2>GABARITO DO PROFESSOR — DOCUMENTO CONFIDENCIAL</h2>
        <p>Não distribuir aos alunos. Contém respostas corretas, justificativas e critérios de correção.</p>
      </div>

      <p>
        <strong>Gabarito das objetivas</strong>
        {objectiveQuestions.length > 0
          ? ` — questões 1 a ${objectiveQuestions.length}, na mesma ordem das bolhas da folha de respostas.`
          : ' — esta avaliação não tem questões objetivas.'}
        {discursiveQuestions.length > 0 &&
          ` As ${discursiveQuestions.length} discursiva(s) vêm depois (questões ${objectiveQuestions.length + 1} a ${questions.length}), com a resposta esperada no fim deste documento.`}
      </p>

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
            {objectiveQuestions.map((q, i) => (
              <tr key={q.id}>
                <td>{i + 1}</td>
                <td>Objetiva</td>
                <td>{difficultyLabels[q.difficulty] ?? q.difficulty}</td>
                <td className="pdf-summary-answer">{correctLabel(q) ?? 'SEM GABARITO'}</td>
                <td>{Math.round(q.exam_score).toLocaleString('pt-BR')}</td>
              </tr>
            ))}
            <tr className="pdf-summary-total">
              <td colSpan={4}>Nota máxima da avaliação (objetivas + discursivas)</td>
              <td>{Math.round(data.maxScore).toLocaleString('pt-BR')}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="pdf-questions-list">
        {questions.map((q, i) => (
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

function MobileCornerMarker({ position }: { position: 'tl' | 'tr' | 'bl' | 'br' }) {
  return (
    <div className={`omr-m-corner omr-m-corner-${position}`}>
      <div className="omr-m-corner-inner" />
    </div>
  );
}

function CornerMarker({ position }: { position: 'tl' | 'tr' | 'bl' | 'br' }) {
  return (
    <div className={`omr-corner omr-corner-${position}`}>
      <div className="omr-corner-inner" />
    </div>
  );
}

function QrCodeBlock({
  examId,
  version,
  sizeMm = 28,
  framed = true,
  showLabel = true,
}: {
  examId: string;
  version: string;
  sizeMm?: number;
  framed?: boolean;
  showLabel?: boolean;
}) {
  // Payload curto (OP3:/OP2: + base32 do UUID, 25 módulos) — ver exam-qr.ts.
  const payload = buildExamQrPayload(examId, version);
  const { moduleCount, cells } = useMemo(() => examQrMatrix(payload), [payload]);

  const cellSize = 28 / moduleCount;

  if (!framed) {
    // Versão compacta, sem moldura e sem rótulo, com zona de silêncio de
    // 4 módulos embutida no viewBox — para a folha oficial de respostas.
    const quiet = 4;
    return (
      <svg
        width={`${sizeMm}mm`}
        height={`${sizeMm}mm`}
        viewBox={`-${quiet} -${quiet} ${moduleCount + quiet * 2} ${moduleCount + quiet * 2}`}
        xmlns="http://www.w3.org/2000/svg"
        shapeRendering="crispEdges"
      >
        <rect
          x={-quiet}
          y={-quiet}
          width={moduleCount + quiet * 2}
          height={moduleCount + quiet * 2}
          fill="white"
        />
        {cells.map((on, i) => {
          if (!on) return null;
          const r = Math.floor(i / moduleCount);
          const c = i % moduleCount;
          return <rect key={i} x={c} y={r} width="1" height="1" fill="black" />;
        })}
      </svg>
    );
  }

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
      {showLabel && <div className="omr-qr-label">v{version} · {examId.slice(0, 8)}…</div>}
    </div>
  );
}

/**
 * Cartão-resposta standalone: a mesma folha institucional v2.0 usada como
 * primeira folha da prova — uma única folha para preencher e corrigir.
 * Com sheetVariant 'celular', usa a folha otimizada v3.0.
 */
function AnswerCard({ data, sheetVariant = 'celular', filledCorrect = false, mcOnly = false }: { data: PdfExamData; sheetVariant?: OmrSheetVariant; filledCorrect?: boolean; mcOnly?: boolean }) {
  return sheetVariant === 'celular' ? (
    <MobileOptimizedAnswerSheet data={data} filledCorrect={filledCorrect} mcOnly={mcOnly} />
  ) : (
    <InstitutionalAnswerSheet data={data} filledCorrect={filledCorrect} mcOnly={mcOnly} />
  );
}


/**
 * Divergência de valores nunca sai em silêncio: se a soma ao lado das
 * questões não fecha com a nota total (e a configuração salva não
 * resolveu), uma página de aviso precede o documento.
 */
function ScoreWarningPage({ data }: { data: PdfExamData }) {
  if (!data.scoreWarning) return null;
  return (
    <div className="pdf-document pdf-page" role="alert">
      <div
        style={{
          border: '3px solid #b91c1c',
          background: '#fef2f2',
          color: '#991b1b',
          padding: '16px',
          fontSize: '14pt',
          fontWeight: 700,
          lineHeight: 1.5,
        }}
      >
        {data.scoreWarning}
      </div>
    </div>
  );
}

export const ExamPdfDocument = forwardRef<HTMLDivElement, Props>(({ data, docType, sheetVariant = 'celular' }, ref) => {
  return (
    <div ref={ref} className="pdf-print-root">
      <ScoreWarningPage data={data} />
      {docType === 'prova' && <ExamPaper data={data} sheetVariant={sheetVariant} />}
      {docType === 'gabarito' && <AnswerKeyPaper data={data} />}
      {docType === 'cartao' && <AnswerCard data={data} sheetVariant="celular" mcOnly />}
      {docType === 'gabarito-folha' && <AnswerCard data={data} sheetVariant={sheetVariant} filledCorrect />}
    </div>
  );
});

ExamPdfDocument.displayName = 'ExamPdfDocument';
