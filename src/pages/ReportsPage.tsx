import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { sortQuestionsByMethodology } from '@/lib/question-order';
import {
  AlertCircle,
  BarChart3,
  Camera,
  CheckCircle2,
  FileText,
  GraduationCap,
  Loader2,
  Target,
  TrendingUp,
  Users,
} from 'lucide-react';
import type {
  Alternative,
  AnswerCard,
  AnswerKey,
  ClassRoom,
  Discipline,
  Exam,
  ExamQuestion,
  Question,
  Response,
  Student,
} from '@/types/database';

type ExamStat = {
  exam: Exam;
  cards: number;
  students: number;
  avg: number | null;
  min: number | null;
  max: number | null;
  approved: number;
  approvalRate: number | null;
  avgConfidence: number | null;
  reviewNeeded: number;
};

type QuestionHit = {
  question: Question;
  orderIndex: number;
  /** Número da objetiva na prova/bolhas (1..N). */
  displayNumber: number;
  total: number;
  correct: number;
  rate: number | null;
  hasKey: boolean;
};

// Aprovação: nota final maior ou igual a 60% da nota máxima da avaliação.
const APPROVAL_RATIO = 0.6;

function fmt(value: number, digits = 1) {
  return value.toFixed(digits).replace('.', ',');
}

function fmtPct(value: number) {
  return `${Math.round(value * 100)}%`;
}

function avgOf(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

export function ReportsPage() {
  const [exams, setExams] = useState<Exam[]>([]);
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [classes, setClasses] = useState<ClassRoom[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [cards, setCards] = useState<AnswerCard[]>([]);
  const [responses, setResponses] = useState<Response[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedExamId, setSelectedExamId] = useState('all');
  const [selectedClassId, setSelectedClassId] = useState('all');

  const [hitRows, setHitRows] = useState<QuestionHit[]>([]);
  const [loadingHits, setLoadingHits] = useState(false);
  const [hitsError, setHitsError] = useState<string | null>(null);

  useEffect(() => {
    async function loadBase() {
      setLoading(true);
      setError(null);

      const [examsRes, discsRes, classesRes, studentsRes, cardsRes, responsesRes] =
        await Promise.all([
          supabase.from('exams').select('*').order('created_at', { ascending: false }),
          supabase.from('disciplines').select('*').order('name'),
          supabase.from('classes').select('*').order('name'),
          supabase.from('students').select('*').order('name'),
          supabase
            .from('answer_cards')
            .select('id, exam_id, student_id, scan_status, review_needed, omr_confidence, final_score')
            .order('created_at', { ascending: false }),
          supabase
            .from('responses')
            .select('id, exam_id, student_id, question_id, selected_label, discursive_answer, score, approved')
            .order('created_at', { ascending: false }),
        ]);

      const firstError =
        examsRes.error ??
        discsRes.error ??
        classesRes.error ??
        studentsRes.error ??
        cardsRes.error ??
        responsesRes.error;
      if (firstError) {
        setError(firstError.message);
        setLoading(false);
        return;
      }

      setExams((examsRes.data ?? []) as Exam[]);
      setDisciplines((discsRes.data ?? []) as Discipline[]);
      setClasses((classesRes.data ?? []) as ClassRoom[]);
      setStudents((studentsRes.data ?? []) as Student[]);
      setCards((cardsRes.data ?? []) as AnswerCard[]);
      setResponses((responsesRes.data ?? []) as Response[]);
      setLoading(false);
    }
    loadBase();
  }, []);

  const disciplineById = useMemo(
    () => new Map(disciplines.map((d) => [d.id, d.name])),
    [disciplines],
  );
  const classById = useMemo(
    () => new Map(classes.map((c) => [c.id, c.name])),
    [classes],
  );
  const studentById = useMemo(
    () => new Map(students.map((s) => [s.id, s])),
    [students],
  );
  const examById = useMemo(
    () => new Map(exams.map((e) => [e.id, e])),
    [exams],
  );

  // Um cartão/resposta pertence a uma turma pelo aluno; cartões anônimos
  // (sem aluno) pertencem à turma da avaliação.
  const matchesClass = useCallback(
    (examId: string, studentId: string | null) => {
      if (selectedClassId === 'all') return true;
      if (studentId) {
        return studentById.get(studentId)?.class_id === selectedClassId;
      }
      return examById.get(examId)?.class_id === selectedClassId;
    },
    [selectedClassId, studentById, examById],
  );

  const matchesExam = useCallback(
    (examId: string) => selectedExamId === 'all' || examId === selectedExamId,
    [selectedExamId],
  );

  const scopedCards = useMemo(
    () =>
      cards.filter(
        (c) => c.scan_status === 'corrigido' && matchesExam(c.exam_id) && matchesClass(c.exam_id, c.student_id),
      ),
    [cards, matchesExam, matchesClass],
  );

  const scopedResponses = useMemo(
    () =>
      responses.filter((r) => matchesExam(r.exam_id) && matchesClass(r.exam_id, r.student_id)),
    [responses, matchesExam, matchesClass],
  );

  const filteredExams = useMemo(() => {
    let list = exams;
    if (selectedClassId !== 'all') {
      list = list.filter((e) => e.class_id === selectedClassId);
    }
    if (selectedExamId !== 'all') {
      list = list.filter((e) => e.id === selectedExamId);
    }
    return list;
  }, [exams, selectedClassId, selectedExamId]);

  const studentsInScope = useMemo(() => {
    if (selectedExamId !== 'all') {
      const exam = examById.get(selectedExamId);
      if (!exam) return [];
      if (exam.class_id) {
        return students.filter((s) => s.class_id === exam.class_id);
      }
      const ids = new Set(
        [...scopedCards, ...scopedResponses]
          .map((r) => r.student_id)
          .filter((id): id is string => id !== null),
      );
      return students.filter((s) => ids.has(s.id));
    }
    if (selectedClassId !== 'all') {
      return students.filter((s) => s.class_id === selectedClassId);
    }
    return students;
  }, [students, selectedExamId, selectedClassId, examById, scopedCards, scopedResponses]);

  const summary = useMemo(() => {
    const scores = scopedCards
      .map((c) => (c.final_score === null ? null : Number(c.final_score)))
      .filter((v): v is number => v !== null && !Number.isNaN(v));
    const approved = scopedCards.filter((c) => {
      const exam = examById.get(c.exam_id);
      if (!exam || c.final_score === null) return false;
      return Number(c.final_score) >= Number(exam.max_score) * APPROVAL_RATIO;
    }).length;
    const scored = scopedCards.filter((c) => c.final_score !== null).length;
    return {
      exams: filteredExams.length,
      students: studentsInScope.length,
      cards: scopedCards.length,
      responses: scopedResponses.length,
      avg: avgOf(scores),
      approvalRate: scored > 0 ? approved / scored : null,
      approved,
      scored,
    };
  }, [scopedCards, scopedResponses, filteredExams, studentsInScope, examById]);

  const examStats = useMemo<ExamStat[]>(() => {
    return filteredExams.map((exam) => {
      const examCards = scopedCards.filter((c) => c.exam_id === exam.id);
      const scores = examCards
        .map((c) => (c.final_score === null ? null : Number(c.final_score)))
        .filter((v): v is number => v !== null && !Number.isNaN(v));
      const approved = examCards.filter(
        (c) => c.final_score !== null && Number(c.final_score) >= Number(exam.max_score) * APPROVAL_RATIO,
      ).length;
      const confidences = examCards
        .map((c) => (c.omr_confidence === null ? null : Number(c.omr_confidence)))
        .filter((v): v is number => v !== null && !Number.isNaN(v));
      return {
        exam,
        cards: examCards.length,
        students: new Set(
          examCards.map((c) => c.student_id).filter((id): id is string => id !== null),
        ).size,
        avg: avgOf(scores),
        min: scores.length > 0 ? Math.min(...scores) : null,
        max: scores.length > 0 ? Math.max(...scores) : null,
        approved,
        approvalRate: scores.length > 0 ? approved / scores.length : null,
        avgConfidence: avgOf(confidences),
        reviewNeeded: examCards.filter((c) => c.review_needed).length,
      };
    });
  }, [filteredExams, scopedCards]);

  // Taxa de acerto por questão objetiva da avaliação selecionada.
  const loadHitRates = useCallback(
    async (examId: string) => {
      setLoadingHits(true);
      setHitsError(null);
      setHitRows([]);

      const { data: links, error: linksError } = await supabase
        .from('exam_questions')
        .select('*')
        .eq('exam_id', examId)
        .order('order_index', { ascending: true });
      if (linksError) {
        setHitsError(linksError.message);
        setLoadingHits(false);
        return;
      }

      const linkRows = (links ?? []) as ExamQuestion[];
      const orderMap = new Map<string, number>();
      for (const link of linkRows) orderMap.set(link.question_id, link.order_index);

      const { data: legacy } = await supabase
        .from('questions')
        .select('id')
        .eq('exam_id', examId);
      const legacyIds = ((legacy ?? []) as { id: string }[]).map((r) => r.id);

      const questionIds = [...new Set([...linkRows.map((l) => l.question_id), ...legacyIds])];
      if (questionIds.length === 0) {
        setLoadingHits(false);
        return;
      }

      const [questionsRes, altsRes, keysRes] = await Promise.all([
        supabase.from('questions').select('*').in('id', questionIds),
        supabase
          .from('alternatives')
          .select('*')
          .in('question_id', questionIds)
          .order('label', { ascending: true }),
        supabase.from('answer_keys').select('*').eq('exam_id', examId),
      ]);

      const firstError = questionsRes.error ?? altsRes.error ?? keysRes.error;
      if (firstError) {
        setHitsError(firstError.message);
        setLoadingHits(false);
        return;
      }

      const altMap = new Map<string, Alternative[]>();
      for (const alt of (altsRes.data ?? []) as Alternative[]) {
        const arr = altMap.get(alt.question_id) ?? [];
        arr.push(alt);
        altMap.set(alt.question_id, arr);
      }

      const keyMap = new Map<string, AnswerKey>();
      for (const key of (keysRes.data ?? []) as AnswerKey[]) {
        if (!keyMap.has(key.question_id)) keyMap.set(key.question_id, key);
      }

      const examResponses = responses.filter((r) => r.exam_id === examId);
      // Só objetivas, na ordem das bolhas (1..N): discursiva não entra.
      const orderedObjectives = sortQuestionsByMethodology(
        ((questionsRes.data ?? []) as Question[]).filter((q) => q.question_type === 'objetiva'),
        (q) => q.question_type,
        (q) => orderMap.get(q.id) ?? 999,
      );
      const rows: QuestionHit[] = orderedObjectives
        .map((q) => {
          const correctLabel =
            keyMap.get(q.id)?.correct_label ??
            (altMap.get(q.id) ?? []).find((a) => a.is_correct)?.label ??
            null;
          const qResponses = examResponses.filter((r) => r.question_id === q.id);
          const correct = correctLabel
            ? qResponses.filter((r) => r.selected_label === correctLabel).length
            : 0;
          return {
            question: q,
            orderIndex: orderMap.get(q.id) ?? 999,
            displayNumber: 0,
            total: qResponses.length,
            correct,
            rate: correctLabel && qResponses.length > 0 ? correct / qResponses.length : null,
            hasKey: correctLabel !== null,
          };
        })
        .map((row, position) => ({ ...row, displayNumber: position + 1 }));

      setHitRows(rows);
      setLoadingHits(false);
    },
    [responses],
  );

  useEffect(() => {
    if (selectedExamId !== 'all') loadHitRates(selectedExamId);
    else setHitRows([]);
  }, [selectedExamId, loadHitRates]);

  const selectedExam = selectedExamId === 'all' ? null : (examById.get(selectedExamId) ?? null);

  const discursiveStats = useMemo(() => {
    if (!selectedExam) return null;
    const disc = scopedResponses.filter((r) => r.discursive_answer !== null && r.discursive_answer !== '');
    const scored = disc.filter((r) => r.score !== null);
    const scores = scored.map((r) => Number(r.score)).filter((v) => !Number.isNaN(v));
    return { total: disc.length, scored: scored.length, avg: avgOf(scores) };
  }, [selectedExam, scopedResponses]);

  const hasAnyData = cards.length > 0 || responses.length > 0;
  const hasScopedData = scopedCards.length > 0 || scopedResponses.length > 0;

  const summaryCards = [
    {
      label: 'Avaliações',
      value: String(summary.exams),
      icon: FileText,
      color: 'bg-teal-50 text-teal-700',
    },
    {
      label: 'Alunos',
      value: String(summary.students),
      icon: Users,
      color: 'bg-blue-50 text-blue-700',
    },
    {
      label: 'Cartões corrigidos',
      value: String(summary.cards),
      icon: Camera,
      color: 'bg-amber-50 text-amber-700',
    },
    {
      label: 'Média geral',
      value: summary.avg === null ? '—' : fmt(summary.avg),
      icon: TrendingUp,
      color: 'bg-purple-50 text-purple-700',
    },
    {
      label: 'Taxa de aprovação',
      value: summary.approvalRate === null ? '—' : fmtPct(summary.approvalRate),
      icon: CheckCircle2,
      color: 'bg-green-50 text-green-700',
    },
  ];

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
          <BarChart3 size={24} />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">Relatórios</h1>
          <p className="text-sm text-navy-500">
            Análise de desempenho por turma, disciplina e avaliação.
          </p>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>Não foi possível carregar os relatórios: {error}</span>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 size={28} className="animate-spin text-teal-600" />
        </div>
      ) : (
        <>
          <div className="card p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="reports-exam" className="label-field">
                  Avaliação
                </label>
                <select
                  id="reports-exam"
                  value={selectedExamId}
                  onChange={(e) => setSelectedExamId(e.target.value)}
                  className="input-field"
                >
                  <option value="all">Todas as avaliações</option>
                  {exams.map((exam) => (
                    <option key={exam.id} value={exam.id}>
                      {exam.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="reports-class" className="label-field">
                  Turma
                </label>
                <select
                  id="reports-class"
                  value={selectedClassId}
                  onChange={(e) => setSelectedClassId(e.target.value)}
                  className="input-field"
                >
                  <option value="all">Todas as turmas</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {selectedExam && (
              <p className="mt-2 text-xs text-navy-500">
                {disciplineById.get(selectedExam.discipline_id ?? '') ?? '—'}
                {selectedExam.semester ? ` · ${selectedExam.semester}` : ''}
                {selectedExam.class_id ? ` · ${classById.get(selectedExam.class_id) ?? ''}` : ''}
                {' · '}Nota máxima: {selectedExam.max_score}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
            {summaryCards.map((card) => {
              const Icon = card.icon;
              return (
                <div key={card.label} className="card p-5">
                  <div className={`mb-3 inline-flex rounded-lg p-2.5 ${card.color}`}>
                    <Icon size={22} />
                  </div>
                  <p className="font-display text-2xl font-bold text-navy-900">{card.value}</p>
                  <p className="text-sm text-navy-500">{card.label}</p>
                </div>
              );
            })}
          </div>

          {!hasAnyData ? (
            <div className="card p-12 text-center">
              <BarChart3 size={40} className="mx-auto text-navy-200" />
              <h3 className="mt-3 font-display text-lg font-semibold text-navy-900">
                Ainda não há dados para os relatórios
              </h3>
              <p className="mx-auto mt-2 max-w-md text-sm text-navy-500">
                Os relatórios aparecem depois que as avaliações forem corrigidas.
                Corrija os cartões-resposta em Correção de Provas e as notas,
                médias e taxas de acerto vão aparecer aqui.
              </p>
            </div>
          ) : !hasScopedData ? (
            <div className="card p-12 text-center">
              <BarChart3 size={40} className="mx-auto text-navy-200" />
              <p className="mt-3 text-sm text-navy-500">
                Nenhum dado para os filtros selecionados. Ajuste a avaliação ou a
                turma, ou corrija mais cartões-resposta.
              </p>
            </div>
          ) : (
            <>
              <div className="card overflow-hidden">
                <div className="border-b border-navy-100 px-5 py-4">
                  <h2 className="font-display text-base font-bold text-navy-900">
                    Desempenho por avaliação
                  </h2>
                  <p className="text-xs text-navy-500">
                    Aprovado: nota final maior ou igual a 60% da nota máxima da
                    avaliação.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-navy-100 bg-navy-50/50 text-xs uppercase tracking-wide text-navy-500">
                        <th className="px-5 py-3 font-semibold">Avaliação</th>
                        <th className="px-5 py-3 font-semibold">Disciplina</th>
                        <th className="px-5 py-3 font-semibold">Cartões</th>
                        <th className="px-5 py-3 font-semibold">Alunos</th>
                        <th className="px-5 py-3 font-semibold">Média</th>
                        <th className="px-5 py-3 font-semibold">Mín / Máx</th>
                        <th className="px-5 py-3 font-semibold">Aprovação</th>
                        <th className="px-5 py-3 font-semibold">Conf. OMR</th>
                      </tr>
                    </thead>
                    <tbody>
                      {examStats.map((stat) => (
                        <tr
                          key={stat.exam.id}
                          className="border-b border-navy-50 last:border-0 hover:bg-navy-50/40"
                        >
                          <td className="px-5 py-3">
                            <p className="font-medium text-navy-900">{stat.exam.name}</p>
                            <p className="text-xs text-navy-400">
                              {stat.exam.semester ?? ''}
                              {stat.exam.class_id
                                ? ` · ${classById.get(stat.exam.class_id) ?? ''}`
                                : ''}
                              {stat.reviewNeeded > 0
                                ? ` · ${stat.reviewNeeded} cartão(ões) para revisar`
                                : ''}
                            </p>
                          </td>
                          <td className="px-5 py-3 text-navy-700">
                            {disciplineById.get(stat.exam.discipline_id ?? '') ?? '—'}
                          </td>
                          <td className="px-5 py-3 text-navy-700">{stat.cards}</td>
                          <td className="px-5 py-3 text-navy-700">{stat.students}</td>
                          <td className="px-5 py-3 font-medium text-navy-900">
                            {stat.avg === null ? '—' : fmt(stat.avg)}
                          </td>
                          <td className="px-5 py-3 text-navy-700">
                            {stat.min === null || stat.max === null
                              ? '—'
                              : `${fmt(stat.min)} / ${fmt(stat.max)}`}
                          </td>
                          <td className="px-5 py-3">
                            {stat.approvalRate === null ? (
                              <span className="text-navy-400">—</span>
                            ) : (
                              <span
                                className={`badge ${
                                  stat.approvalRate >= 0.6
                                    ? 'bg-teal-50 text-teal-700'
                                    : 'bg-amber-50 text-amber-700'
                                }`}
                              >
                                {fmtPct(stat.approvalRate)} ({stat.approved}/{stat.cards})
                              </span>
                            )}
                          </td>
                          <td className="px-5 py-3 text-navy-700">
                            {stat.avgConfidence === null ? '—' : fmtPct(stat.avgConfidence)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {selectedExam && (
                <div className="card overflow-hidden">
                  <div className="border-b border-navy-100 px-5 py-4">
                    <h2 className="flex items-center gap-2 font-display text-base font-bold text-navy-900">
                      <Target size={18} className="text-teal-600" />
                      Taxa de acerto por questão — {selectedExam.name}
                    </h2>
                    <p className="text-xs text-navy-500">
                      Acertos sobre o total de respostas objetivas registradas para
                      cada questão. A alternativa correta vem do gabarito da
                      avaliação.
                    </p>
                  </div>

                  {hitsError && (
                    <div className="mx-5 mt-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                      <AlertCircle size={18} className="mt-0.5 shrink-0" />
                      <span>Não foi possível carregar a taxa de acerto: {hitsError}</span>
                    </div>
                  )}

                  {loadingHits ? (
                    <div className="flex justify-center py-12">
                      <Loader2 size={28} className="animate-spin text-teal-600" />
                    </div>
                  ) : hitRows.length === 0 ? (
                    <p className="px-5 py-8 text-center text-sm text-navy-500">
                      Esta avaliação ainda não tem questões objetivas com respostas
                      registradas.
                    </p>
                  ) : (
                    <div className="space-y-4 px-5 py-4">
                      {hitRows.map((row) => (
                        <div key={row.question.id}>
                          <div className="mb-1 flex items-baseline justify-between gap-3">
                            <p className="line-clamp-2 flex-1 text-sm text-navy-800">
                              <span className="font-semibold">
                                Q{row.displayNumber}.{' '}
                              </span>
                              {row.question.content}
                            </p>
                            <span className="shrink-0 text-sm font-semibold text-navy-900">
                              {row.rate === null
                                ? row.hasKey
                                  ? '0 respostas'
                                  : 'Sem gabarito'
                                : `${fmtPct(row.rate)} (${row.correct}/${row.total})`}
                            </span>
                          </div>
                          <div className="h-2 overflow-hidden rounded-full bg-navy-100">
                            <div
                              className={`h-full rounded-full ${
                                row.rate === null
                                  ? 'bg-navy-200'
                                  : row.rate >= 0.6
                                    ? 'bg-teal-500'
                                    : row.rate >= 0.4
                                      ? 'bg-amber-500'
                                      : 'bg-red-400'
                              }`}
                              style={{ width: `${Math.round((row.rate ?? 0) * 100)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {discursiveStats && (
                    <div className="border-t border-navy-100 px-5 py-4">
                      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-navy-900">
                        <GraduationCap size={16} className="text-teal-600" />
                        Respostas discursivas
                      </h3>
                      <p className="text-sm text-navy-600">
                        {discursiveStats.total === 0
                          ? 'Nenhuma resposta discursiva registrada para esta avaliação.'
                          : `${discursiveStats.total} resposta(s) discursiva(s) registrada(s), ` +
                            `${discursiveStats.scored} com nota atribuída` +
                            (discursiveStats.avg === null
                              ? '.'
                              : `, média ${fmt(discursiveStats.avg)}.`)}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
