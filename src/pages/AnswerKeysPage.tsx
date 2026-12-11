import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { sortQuestionsByMethodology } from '@/lib/question-order';
import {
  AlertCircle,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Loader2,
  Lock,
  Pencil,
  Save,
  Search,
  X,
} from 'lucide-react';
import type {
  Alternative,
  AnswerKey,
  DiscursiveCriterion,
  Discipline,
  Exam,
  ExamProfessor,
  ExamQuestion,
  Question,
} from '@/types/database';

type QuestionWithKey = Question & {
  orderIndex: number;
  /** Número na prova impressa (objetivas 1..N, discursivas depois). */
  displayNumber: number;
  examScore: number;
  alternatives: Alternative[];
  answerKey: AnswerKey | null;
  criteria: DiscursiveCriterion[];
};

const difficultyLabels: Record<string, string> = {
  facil: 'Fácil',
  intermediaria: 'Intermediária',
  avancada: 'Avançada',
};

const difficultyColors: Record<string, string> = {
  facil: 'bg-green-50 text-green-700',
  intermediaria: 'bg-amber-50 text-amber-700',
  avancada: 'bg-red-50 text-red-700',
};

// exam_date é data somente-dia ('YYYY-MM-DD'): montar DD/MM/AAAA direto,
// sem passar por Date (meia-noite UTC imprimiria um dia antes no Brasil).
function formatExamDate(value: string | null): string {
  if (!value) return '';
  const [y, m, d] = value.slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : value;
}

export function AnswerKeysPage() {
  const [exams, setExams] = useState<Exam[]>([]);
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [professorsByExam, setProfessorsByExam] = useState<Record<string, string[]>>({});
  const [selectedExamId, setSelectedExamId] = useState('');
  const [questions, setQuestions] = useState<QuestionWithKey[]>([]);
  const [loadingExams, setLoadingExams] = useState(true);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftExpected, setDraftExpected] = useState('');
  const [draftCriteria, setDraftCriteria] = useState('');

  useEffect(() => {
    async function loadExams() {
      setLoadingExams(true);
      const [examsRes, discsRes, profsRes] = await Promise.all([
        supabase.from('exams').select('*').order('created_at', { ascending: false }),
        supabase.from('disciplines').select('*').order('name'),
        supabase.from('exam_professors').select('*').order('created_at', { ascending: true }),
      ]);
      if (examsRes.error) {
        setError(examsRes.error.message);
      } else {
        const list = (examsRes.data ?? []) as Exam[];
        setExams(list);
        if (list.length > 0) setSelectedExamId(list[0].id);
      }
      if (!discsRes.error) setDisciplines((discsRes.data ?? []) as Discipline[]);
      if (!profsRes.error) {
        const map: Record<string, string[]> = {};
        for (const prof of (profsRes.data ?? []) as ExamProfessor[]) {
          if (!prof.professor_name) continue;
          map[prof.exam_id] = map[prof.exam_id] ?? [];
          if (!map[prof.exam_id].includes(prof.professor_name)) {
            map[prof.exam_id].push(prof.professor_name);
          }
        }
        setProfessorsByExam(map);
      }
      setLoadingExams(false);
    }
    loadExams();
  }, []);

  const loadKeys = useCallback(async (examId: string) => {
    setLoadingKeys(true);
    setError(null);
    setQuestions([]);
    setExpandedId(null);
    setEditingId(null);

    const { data: links, error: linksError } = await supabase
      .from('exam_questions')
      .select('*')
      .eq('exam_id', examId)
      .order('order_index', { ascending: true });

    if (linksError) {
      setError(linksError.message);
      setLoadingKeys(false);
      return;
    }

    const linkRows = (links ?? []) as ExamQuestion[];
    const orderMap = new Map<string, { order: number; score: number }>();
    for (const link of linkRows) {
      orderMap.set(link.question_id, { order: link.order_index, score: Number(link.score) || 0 });
    }

    // Questões vinculadas só pelo campo legado questions.exam_id entram no fim.
    const { data: legacy } = await supabase
      .from('questions')
      .select('id')
      .eq('exam_id', examId);
    const legacyIds = ((legacy ?? []) as { id: string }[]).map((r) => r.id);

    const questionIds = [...new Set([...linkRows.map((l) => l.question_id), ...legacyIds])];
    if (questionIds.length === 0) {
      setQuestions([]);
      setLoadingKeys(false);
      return;
    }

    const [questionsRes, altsRes, keysRes, criteriaRes] = await Promise.all([
      supabase.from('questions').select('*').in('id', questionIds),
      supabase.from('alternatives').select('*').in('question_id', questionIds).order('label', { ascending: true }),
      supabase.from('answer_keys').select('*').eq('exam_id', examId),
      supabase.from('discursive_criteria').select('*').in('question_id', questionIds),
    ]);

    if (questionsRes.error) {
      setError(questionsRes.error.message);
      setLoadingKeys(false);
      return;
    }
    if (altsRes.error) {
      setError(altsRes.error.message);
      setLoadingKeys(false);
      return;
    }
    if (keysRes.error) {
      setError(keysRes.error.message);
      setLoadingKeys(false);
      return;
    }

    const altMap = new Map<string, Alternative[]>();
    for (const alt of (altsRes.data ?? []) as Alternative[]) {
      const arr = altMap.get(alt.question_id) ?? [];
      arr.push(alt);
      altMap.set(alt.question_id, arr);
    }

    // Pode existir mais de uma linha de gabarito por questão (gerações repetidas);
    // a primeira é a referência usada para edição.
    const keyMap = new Map<string, AnswerKey>();
    for (const key of (keysRes.data ?? []) as AnswerKey[]) {
      if (!keyMap.has(key.question_id)) keyMap.set(key.question_id, key);
    }

    const criteriaMap = new Map<string, DiscursiveCriterion[]>();
    for (const c of (criteriaRes.data ?? []) as DiscursiveCriterion[]) {
      const arr = criteriaMap.get(c.question_id) ?? [];
      arr.push(c);
      criteriaMap.set(c.question_id, arr);
    }

    const base = (questionsRes.data ?? []) as Question[];
    const withKeys: QuestionWithKey[] = base.map((q) => {
      const link = orderMap.get(q.id);
      return {
        ...q,
        orderIndex: link?.order ?? 999,
        displayNumber: 0,
        examScore: link?.score ?? (Number(q.score) || 0),
        alternatives: altMap.get(q.id) ?? [],
        answerKey: keyMap.get(q.id) ?? null,
        criteria: criteriaMap.get(q.id) ?? [],
      };
    });

    // METODOLOGIA: objetivas primeiro (1..N, como as bolhas), discursivas
    // depois — mesmo em avaliações antigas com order_index misturado.
    const ordered = sortQuestionsByMethodology(
      withKeys,
      (q) => q.question_type,
      (q) => q.orderIndex,
    ).map((q, position) => ({ ...q, displayNumber: position + 1 }));
    setQuestions(ordered);
    setLoadingKeys(false);
  }, []);

  useEffect(() => {
    if (selectedExamId) loadKeys(selectedExamId);
  }, [selectedExamId, loadKeys]);

  const selectedExam = exams.find((e) => e.id === selectedExamId) ?? null;
  const disciplineName = selectedExam?.discipline_id
    ? disciplines.find((d) => d.id === selectedExam.discipline_id)?.name ?? '—'
    : '—';
  // Todos os professores: responsável + incluídos, sem duplicar.
  const selectedProfessors = selectedExam
    ? [
        ...new Set(
          [selectedExam.professor_name, ...(professorsByExam[selectedExam.id] ?? [])].filter(
            (name): name is string => Boolean(name),
          ),
        ),
      ]
    : [];

  const filtered = useMemo(() => {
    if (!search.trim()) return questions;
    const lower = search.toLowerCase();
    return questions.filter(
      (q) =>
        q.content.toLowerCase().includes(lower) ||
        q.alternatives.some((a) => a.text.toLowerCase().includes(lower)),
    );
  }, [questions, search]);

  const stats = useMemo(() => {
    const obj = questions.filter((q) => q.question_type === 'objetiva').length;
    const disc = questions.filter((q) => q.question_type === 'discursiva').length;
    const withKey = questions.filter((q) =>
      q.question_type === 'objetiva'
        ? Boolean(q.answerKey?.correct_label)
        : Boolean(q.answerKey?.expected_answer),
    ).length;
    return { total: questions.length, obj, disc, withKey };
  }, [questions]);

  function hasKey(q: QuestionWithKey) {
    return q.question_type === 'objetiva'
      ? Boolean(q.answerKey?.correct_label)
      : Boolean(q.answerKey?.expected_answer);
  }

  async function handleChangeCorrect(q: QuestionWithKey, alt: Alternative) {
    if (alt.is_correct && q.answerKey?.correct_label === alt.label) return;
    setSavingId(q.id);
    setError(null);
    setSuccess(null);

    const { error: clearError } = await supabase
      .from('alternatives')
      .update({ is_correct: false })
      .eq('question_id', q.id);
    if (clearError) {
      setError(clearError.message);
      setSavingId(null);
      return;
    }

    const { error: setErrorRes } = await supabase
      .from('alternatives')
      .update({ is_correct: true })
      .eq('id', alt.id);
    if (setErrorRes) {
      setError(setErrorRes.message);
      setSavingId(null);
      await loadKeys(selectedExamId);
      return;
    }

    let key = q.answerKey;
    if (key) {
      const { error: keyError } = await supabase
        .from('answer_keys')
        .update({ correct_label: alt.label })
        .eq('id', key.id);
      if (keyError) {
        setError(keyError.message);
        setSavingId(null);
        await loadKeys(selectedExamId);
        return;
      }
      key = { ...key, correct_label: alt.label };
    } else {
      const { data, error: keyError } = await supabase
        .from('answer_keys')
        .insert({ exam_id: selectedExamId, question_id: q.id, correct_label: alt.label })
        .select()
        .maybeSingle();
      if (keyError) {
        setError(keyError.message);
        setSavingId(null);
        await loadKeys(selectedExamId);
        return;
      }
      key = (data as AnswerKey | null) ?? {
        id: '',
        exam_id: selectedExamId,
        question_id: q.id,
        correct_label: alt.label,
        expected_answer: null,
        correction_criteria: null,
        created_at: '',
      };
    }

    setQuestions((prev) =>
      prev.map((item) =>
        item.id === q.id
          ? {
              ...item,
              answerKey: key,
              alternatives: item.alternatives.map((a) => ({
                ...a,
                is_correct: a.id === alt.id,
              })),
            }
          : item,
      ),
    );
    setSuccess(`Gabarito da questão ${q.displayNumber} atualizado para a alternativa ${alt.label}.`);
    setSavingId(null);
  }

  function startEditDiscursive(q: QuestionWithKey) {
    setEditingId(q.id);
    setDraftExpected(q.answerKey?.expected_answer ?? '');
    setDraftCriteria(q.answerKey?.correction_criteria ?? '');
    setError(null);
    setSuccess(null);
  }

  async function handleSaveDiscursive(q: QuestionWithKey) {
    setSavingId(q.id);
    setError(null);
    setSuccess(null);

    const payload = {
      expected_answer: draftExpected.trim(),
      correction_criteria: draftCriteria.trim(),
    };

    let key = q.answerKey;
    if (key) {
      const { error: keyError } = await supabase
        .from('answer_keys')
        .update(payload)
        .eq('id', key.id);
      if (keyError) {
        setError(keyError.message);
        setSavingId(null);
        return;
      }
      key = { ...key, ...payload };
    } else {
      const { data, error: keyError } = await supabase
        .from('answer_keys')
        .insert({ exam_id: selectedExamId, question_id: q.id, ...payload })
        .select()
        .maybeSingle();
      if (keyError) {
        setError(keyError.message);
        setSavingId(null);
        return;
      }
      key =
        (data as AnswerKey | null) ??
        {
          id: '',
          exam_id: selectedExamId,
          question_id: q.id,
          correct_label: null,
          expected_answer: payload.expected_answer,
          correction_criteria: payload.correction_criteria,
          created_at: '',
        };
    }

    setQuestions((prev) =>
      prev.map((item) => (item.id === q.id ? { ...item, answerKey: key } : item)),
    );
    setEditingId(null);
    setSuccess('Resposta esperada e critérios de correção salvos.');
    setSavingId(null);
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
          <CheckSquare size={24} />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">Gabaritos</h1>
          <p className="text-sm text-navy-500">
            Alternativas corretas, justificativas e respostas esperadas por avaliação.
            As objetivas vêm primeiro (questões 1 em diante, como as bolhas da folha)
            e as discursivas no final.
          </p>
        </div>
      </div>

      <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
        <Lock size={18} className="mt-0.5 shrink-0" />
        <span>
          Acesso restrito ao professor dono da avaliação. As tabelas de gabarito e
          alternativas são protegidas por RLS no Supabase e não há visão de aluno
          neste aplicativo.
        </span>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="flex items-start gap-2.5 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-700">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {loadingExams ? (
        <div className="flex justify-center py-12">
          <Loader2 size={28} className="animate-spin text-teal-600" />
        </div>
      ) : exams.length === 0 ? (
        <div className="card p-12 text-center">
          <CheckSquare size={40} className="mx-auto text-navy-200" />
          <p className="mt-3 text-sm text-navy-500">
            Nenhuma avaliação cadastrada. Crie e configure uma avaliação para gerar
            seu gabarito.
          </p>
        </div>
      ) : (
        <>
          <div className="card p-4">
            <label htmlFor="gabarito-exam" className="label-field">
              Avaliação
            </label>
            <select
              id="gabarito-exam"
              value={selectedExamId}
              onChange={(e) => {
                setSelectedExamId(e.target.value);
                setSearch('');
                setSuccess(null);
              }}
              className="input-field"
            >
              {exams.map((exam) => (
                <option key={exam.id} value={exam.id}>
                  {exam.name}
                </option>
              ))}
            </select>
            {selectedExam && (
              <p className="mt-2 text-xs text-navy-500">
                {disciplineName}
                {selectedExam.semester ? ` · ${selectedExam.semester}` : ''}
                {selectedExam.exam_date ? ` · ${formatExamDate(selectedExam.exam_date)}` : ''} · Nota
                máxima: {selectedExam.max_score}
              </p>
            )}
            {selectedExam && selectedProfessors.length > 0 && (
              <p className="mt-1 text-xs font-medium text-navy-700">
                {selectedProfessors.length > 1 ? 'Professores' : 'Professor(a)'}:{' '}
                {selectedProfessors.join(' / ')}
              </p>
            )}
          </div>

          {loadingKeys ? (
            <div className="flex justify-center py-12">
              <Loader2 size={28} className="animate-spin text-teal-600" />
            </div>
          ) : questions.length === 0 ? (
            <div className="card p-12 text-center">
              <CheckSquare size={40} className="mx-auto text-navy-200" />
              <p className="mt-3 text-sm text-navy-500">
                Esta avaliação ainda não tem questões vinculadas. Gere ou monte as
                questões na configuração da avaliação.
              </p>
            </div>
          ) : (
            <>
              <div className="card p-4">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
                  <div className="relative flex-1">
                    <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-navy-300" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className="input-field pl-10"
                      placeholder="Buscar por enunciado ou alternativa..."
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-4 rounded-lg bg-navy-50 px-4 py-2.5 text-sm">
                    <span className="font-medium text-navy-700">{stats.total} questão(ões)</span>
                    <span className="text-blue-600">{stats.obj} objetiva(s)</span>
                    <span className="text-teal-600">{stats.disc} discursiva(s)</span>
                    <span className="font-medium text-teal-700">
                      {stats.withKey} com gabarito
                    </span>
                    {stats.withKey < stats.total && (
                      <span className="font-medium text-amber-700">
                        {stats.total - stats.withKey} sem gabarito
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {filtered.length === 0 ? (
                <div className="card p-12 text-center">
                  <p className="text-sm text-navy-500">
                    Nenhuma questão encontrada com essa busca.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filtered.map((q) => {
                    const isExpanded = expandedId === q.id;
                    const isEditing = editingId === q.id;
                    const saving = savingId === q.id;
                    return (
                      <div key={q.id} className="card overflow-hidden">
                        <div
                          className="flex cursor-pointer items-start justify-between gap-4 p-4 transition-colors hover:bg-navy-50/50"
                          onClick={() => setExpandedId(isExpanded ? null : q.id)}
                        >
                          <div className="flex flex-1 items-start gap-3">
                            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-navy-900 text-xs font-bold text-white">
                              {q.displayNumber}
                            </span>
                            <div className="flex-1">
                              <div className="mb-2 flex flex-wrap items-center gap-2">
                                <span
                                  className={`badge ${
                                    q.question_type === 'objetiva'
                                      ? 'bg-blue-50 text-blue-700'
                                      : 'bg-teal-50 text-teal-700'
                                  }`}
                                >
                                  {q.question_type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                                </span>
                                <span
                                  className={`badge ${difficultyColors[q.difficulty] ?? 'bg-navy-100 text-navy-700'}`}
                                >
                                  {difficultyLabels[q.difficulty] ?? q.difficulty}
                                </span>
                                <span className="badge bg-amber-50 text-amber-700">
                                  {q.examScore} ponto(s)
                                </span>
                                {hasKey(q) ? (
                                  <span className="badge bg-teal-50 text-teal-700">
                                    <CheckCircle2 size={12} /> Gabarito definido
                                  </span>
                                ) : (
                                  <span className="badge bg-red-50 text-red-700">
                                    Sem gabarito
                                  </span>
                                )}
                              </div>
                              <p className={`text-sm text-navy-800 ${isExpanded ? '' : 'line-clamp-2'}`}>
                                {q.content}
                              </p>
                              {!isExpanded && q.question_type === 'objetiva' && (
                                <p className="mt-1 text-xs text-navy-400">
                                  Correta: {q.answerKey?.correct_label ?? '?'}
                                </p>
                              )}
                            </div>
                          </div>
                          <span className="mt-0.5 shrink-0 text-navy-400">
                            {isExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                          </span>
                        </div>

                        {isExpanded && (
                          <div className="border-t border-navy-100 bg-navy-50/30 p-4">
                            {q.question_type === 'objetiva' && (
                              <>
                                {q.alternatives.length === 0 ? (
                                  <p className="text-sm text-navy-400">
                                    Esta questão não possui alternativas cadastradas.
                                  </p>
                                ) : (
                                  <div className="space-y-1.5">
                                    <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-navy-500">
                                      Alternativas — clique em uma para definir como correta
                                    </h4>
                                    {q.alternatives.map((alt) => (
                                      <button
                                        key={alt.id}
                                        type="button"
                                        disabled={saving}
                                        onClick={() => handleChangeCorrect(q, alt)}
                                        className={`flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                                          alt.is_correct
                                            ? 'bg-teal-50 font-medium text-teal-800 ring-1 ring-teal-200'
                                            : 'bg-white text-navy-700 hover:bg-teal-50/50'
                                        }`}
                                      >
                                        <span className="font-semibold">{alt.label})</span>
                                        <span className="flex-1">{alt.text}</span>
                                        {alt.is_correct && (
                                          <CheckCircle2 size={16} className="ml-auto shrink-0 text-teal-600" />
                                        )}
                                        {saving && <Loader2 size={16} className="animate-spin text-teal-600" />}
                                      </button>
                                    ))}
                                    {q.alternatives.some((a) => a.is_correct && a.justification) && (
                                      <div className="mt-2 rounded-lg border border-teal-100 bg-teal-50/50 px-3 py-2 text-xs text-teal-700">
                                        <strong>Justificativa:</strong>{' '}
                                        {q.alternatives.find((a) => a.is_correct)?.justification}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </>
                            )}

                            {q.question_type === 'discursiva' && (
                              <div className="space-y-3">
                                {isEditing ? (
                                  <>
                                    <div>
                                      <label htmlFor={`expected-${q.id}`} className="label-field">
                                        Resposta esperada
                                      </label>
                                      <textarea
                                        id={`expected-${q.id}`}
                                        value={draftExpected}
                                        onChange={(e) => setDraftExpected(e.target.value)}
                                        rows={4}
                                        className="input-field"
                                        placeholder="Descreva a resposta esperada para esta questão..."
                                      />
                                    </div>
                                    <div>
                                      <label htmlFor={`criteria-${q.id}`} className="label-field">
                                        Critérios de correção
                                      </label>
                                      <textarea
                                        id={`criteria-${q.id}`}
                                        value={draftCriteria}
                                        onChange={(e) => setDraftCriteria(e.target.value)}
                                        rows={3}
                                        className="input-field"
                                        placeholder="Critérios e pontuação por critério..."
                                      />
                                    </div>
                                    <div className="flex gap-2">
                                      <button
                                        type="button"
                                        onClick={() => handleSaveDiscursive(q)}
                                        disabled={saving}
                                        className="btn-primary"
                                      >
                                        {saving ? (
                                          <Loader2 size={18} className="animate-spin" />
                                        ) : (
                                          <Save size={18} />
                                        )}
                                        Salvar gabarito
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingId(null)}
                                        disabled={saving}
                                        className="btn-secondary"
                                      >
                                        <X size={18} />
                                        Cancelar
                                      </button>
                                    </div>
                                  </>
                                ) : (
                                  <>
                                    <div>
                                      <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-navy-500">
                                        Resposta esperada
                                      </h4>
                                      <div className="rounded-lg border border-navy-100 bg-white px-3 py-2 text-sm text-navy-700">
                                        {q.answerKey?.expected_answer || (
                                          <span className="text-navy-400">
                                            Nenhuma resposta esperada cadastrada.
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <div>
                                      <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-navy-500">
                                        Critérios de correção
                                      </h4>
                                      <div className="rounded-lg border border-navy-100 bg-white px-3 py-2 text-sm text-navy-700">
                                        {q.answerKey?.correction_criteria || (
                                          <span className="text-navy-400">
                                            Nenhum critério de correção cadastrado.
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    {q.criteria.length > 0 && (
                                      <div>
                                        <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-navy-500">
                                          Critérios detalhados
                                        </h4>
                                        <ul className="space-y-1">
                                          {q.criteria.map((c) => (
                                            <li
                                              key={c.id}
                                              className="flex items-center justify-between rounded-lg border border-navy-100 bg-white px-3 py-2 text-sm text-navy-700"
                                            >
                                              <span>{c.criterion}</span>
                                              <span className="badge bg-amber-50 text-amber-700">
                                                {Number(c.score)} ponto(s)
                                              </span>
                                            </li>
                                          ))}
                                        </ul>
                                      </div>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => startEditDiscursive(q)}
                                      className="btn-secondary"
                                    >
                                      <Pencil size={16} />
                                      Editar resposta esperada e critérios
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
