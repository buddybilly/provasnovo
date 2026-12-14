import { supabase } from '@/lib/supabase';
import { sortQuestionsByMethodology } from '@/lib/question-order';
import { reconcilePrintedScores } from '@/lib/exam-question-scores';
import type { Exam, Discipline, Alternative, AnswerKey, ExamQuestion, Question, InstitutionalHeader, Institution, ClassRoom, ExamProfessor, QuestionItem } from '@/types/database';

export type PdfQuestion = Question & {
  alternatives: Alternative[];
  answer_key: AnswerKey | null;
  exam_score: number;
  order_index: number;
};

export type PdfExamData = {
  exam: Exam;
  discipline: Discipline | null;
  questions: PdfQuestion[];
  objectiveCount: number;
  discursiveCount: number;
  maxScore: number;
  /** Cabeçalho institucional padrão do professor, quando existe. */
  header: InstitutionalHeader | null;
  /** Instituição da avaliação (ou do cabeçalho padrão), quando existe. */
  institution: Institution | null;
  /** Turma da avaliação, quando existe. */
  classRoom: ClassRoom | null;
  /** Professores da avaliação (responsável + incluídos), sem duplicatas. */
  professors: string[];
  /**
   * Aviso de divergência de valores (soma ao lado das questões ≠ nota
   * total). Null quando fecha. Nunca imprimir divergente em silêncio.
   */
  scoreWarning: string | null;
};

export async function loadExamForPdf(examId: string): Promise<PdfExamData | null> {
  const { data: exam, error: examError } = await supabase
    .from('exams')
    .select('*')
    .eq('id', examId)
    .maybeSingle();

  if (examError || !exam) return null;

  let discipline: Discipline | null = null;
  if (exam.discipline_id) {
    const { data: disc } = await supabase
      .from('disciplines')
      .select('*')
      .eq('id', exam.discipline_id)
      .maybeSingle();
    discipline = disc as Discipline | null;
  }

  const { data: links, error: linkError } = await supabase
    .from('exam_questions')
    .select('question_id, score, order_index')
    .eq('exam_id', examId)
    .order('order_index', { ascending: true });

  if (linkError) return null;

  const linkRows = (links ?? []) as { question_id: string; score: number; order_index: number }[];
  if (linkRows.length === 0) return null;

  const questionIds = linkRows.map((l) => l.question_id);
  const { data: qData } = await supabase
    .from('questions')
    .select('*')
    .in('id', questionIds);

  const questions = (qData ?? []) as Question[];

  const { data: altsData } = await supabase
    .from('alternatives')
    .select('*')
    .in('question_id', questionIds)
    .order('label', { ascending: true });

  // Gabarito de TODAS as questões da prova: busca por questão e prefere
  // a chave desta avaliação, mas aceita a chave da questão registrada
  // sem exam_id ou em outra avaliação — filtrar só por exam_id fazia
  // gabaritos existentes sumirem da Central de PDFs (2026-12-14).
  const { data: keysData } = await supabase
    .from('answer_keys')
    .select('*')
    .in('question_id', questionIds);

  const altMap = new Map<string, Alternative[]>();
  for (const alt of (altsData ?? []) as Alternative[]) {
    const arr = altMap.get(alt.question_id) ?? [];
    arr.push(alt);
    altMap.set(alt.question_id, arr);
  }

  const keyMap = new Map<string, AnswerKey>();
  for (const key of (keysData ?? []) as AnswerKey[]) {
    const existing = keyMap.get(key.question_id);
    // A chave desta avaliação manda; sem ela, vale qualquer chave da
    // questão (preferindo a que tem resposta preenchida).
    if (!existing || key.exam_id === examId) {
      keyMap.set(key.question_id, key);
    }
  }

  const scoreMap = new Map<string, number>();
  const orderMap = new Map<string, number>();
  for (const l of linkRows) {
    scoreMap.set(l.question_id, Number(l.score));
    orderMap.set(l.question_id, l.order_index);
  }

  const pdfQuestions: PdfQuestion[] = questions.map((q) => ({
    ...q,
    alternatives: altMap.get(q.id) ?? [],
    answer_key: keyMap.get(q.id) ?? null,
    exam_score: scoreMap.get(q.id) ?? q.score,
    order_index: orderMap.get(q.id) ?? 0,
  }));

  // METODOLOGIA: objetivas primeiro (1..N, bolhas/gabarito), discursivas
  // depois. Vale também para avaliações antigas/entregues: a ordem dentro
  // de cada tipo é a do order_index salvo, então a bolha i continua sendo
  // a i-ésima objetiva — só as discursivas saem do meio para o final.
  const orderedQuestions = sortQuestionsByMethodology(
    pdfQuestions,
    (q) => q.question_type,
    (q) => q.order_index,
  ).map((q, position) => ({ ...q, order_index: position }));

  // VALORES COERENTES COM A CONFIGURAÇÃO SALVA (bug 2026-12-13):
  // redistribuir (total 6.000, objetivas 120, discursivas 600) gravava
  // configuração e nota total, mas os vínculos exam_questions.score
  // continuavam antigos (250 e 834/833) — e era deles que a impressão
  // lia o valor ao lado de cada questão. Agora: configuração coerente
  // com a nota total manda na impressão; sem ela, valem os vínculos
  // (fração antiga convertida para inteiros por bloco); divergência
  // restante vira scoreWarning explícito, nunca silenciosa.
  const { data: configData } = await supabase
    .from('exam_configs')
    .select('question_items')
    .eq('exam_id', examId)
    .maybeSingle();
  const configItems =
    configData && Array.isArray(configData.question_items)
      ? (configData.question_items as QuestionItem[])
      : null;
  const reconciled = reconcilePrintedScores(
    orderedQuestions,
    configItems,
    Math.round(Number(exam.max_score)),
  );
  orderedQuestions.forEach((q, i) => {
    q.exam_score = reconciled.scores[i] ?? q.exam_score;
  });

  const objectiveCount = orderedQuestions.filter((q) => q.question_type === 'objetiva').length;
  const discursiveCount = orderedQuestions.filter((q) => q.question_type === 'discursiva').length;

  // Cabeçalho institucional padrão do professor (quando existe) e a
  // instituição da avaliação. Sem cabeçalho padrão, ambos são null e o
  // PDF usa o cabeçalho simples atual.
  let header: InstitutionalHeader | null = null;
  const { data: headerData } = await supabase
    .from('institutional_headers')
    .select('*')
    .eq('is_default', true)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  header = (headerData as InstitutionalHeader | null) ?? null;

  let institution: Institution | null = null;
  const institutionId = exam.institution_id ?? header?.institution_id ?? null;
  if (institutionId) {
    const { data: inst } = await supabase
      .from('institutions')
      .select('*')
      .eq('id', institutionId)
      .maybeSingle();
    institution = (inst as Institution | null) ?? null;
  }

  let classRoom: ClassRoom | null = null;
  if (exam.class_id) {
    const { data: cls } = await supabase
      .from('classes')
      .select('*')
      .eq('id', exam.class_id)
      .maybeSingle();
    classRoom = (cls as ClassRoom | null) ?? null;
  }

  const professorNames: string[] = [];
  if (exam.professor_name) professorNames.push(exam.professor_name);
  const { data: examProfs } = await supabase
    .from('exam_professors')
    .select('*')
    .eq('exam_id', exam.id)
    .order('created_at', { ascending: true });
  for (const p of (examProfs ?? []) as ExamProfessor[]) {
    if (p.professor_name && !professorNames.includes(p.professor_name)) {
      professorNames.push(p.professor_name);
    }
  }

  return {
    exam: exam as Exam,
    discipline,
    questions: orderedQuestions,
    objectiveCount,
    discursiveCount,
    maxScore: Math.round(Number(exam.max_score)),
    header,
    institution,
    classRoom,
    professors: professorNames,
    scoreWarning: reconciled.warning,
  };
}
