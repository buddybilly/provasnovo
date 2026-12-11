import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { loadSettings, PROVIDER_LABELS, type AiProvider } from '@/lib/settings';
import { sortQuestionsByMethodology } from '@/lib/question-order';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Lock,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  User,
  X,
} from 'lucide-react';
import type {
  AnswerKey,
  Discipline,
  Exam,
  ExamQuestion,
  Question,
  Response,
  Student,
} from '@/types/database';

type CriterionSuggestion = {
  criterion: string;
  met: boolean;
  comment: string;
};

type Suggestion = {
  suggested_score: number;
  max_score: number;
  criteria: CriterionSuggestion[];
  justification: string;
};

type SuggestionState = {
  suggestion: Suggestion;
  provider: AiProvider;
  finalScore: number;
  error: string | null;
};

type DiscursiveItem = {
  response: Response;
  question: Question;
  orderIndex: number;
  /** Número na prova impressa: discursivas vêm depois das objetivas. */
  displayNumber: number;
  maxScore: number;
  studentName: string;
  studentRegistration: string | null;
  answerKey: AnswerKey | null;
};

function fmt(value: number, digits = 2) {
  return value.toFixed(digits).replace('.', ',');
}

export function AiCorrectionPage() {
  const [exams, setExams] = useState<Exam[]>([]);
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [selectedExamId, setSelectedExamId] = useState('');
  const [items, setItems] = useState<DiscursiveItem[]>([]);
  const [loadingExams, setLoadingExams] = useState(true);
  const [loadingItems, setLoadingItems] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved'>('all');
  const [provider, setProvider] = useState<AiProvider>(() => loadSettings().aiProvider);
  const [suggestions, setSuggestions] = useState<Record<string, SuggestionState>>({});
  const [suggestingId, setSuggestingId] = useState<string | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    async function loadExams() {
      setLoadingExams(true);
      const [examsRes, discsRes] = await Promise.all([
        supabase.from('exams').select('*').order('created_at', { ascending: false }),
        supabase.from('disciplines').select('*').order('name'),
      ]);
      if (examsRes.error) {
        setError(examsRes.error.message);
      } else {
        const list = (examsRes.data ?? []) as Exam[];
        setExams(list);
        if (list.length > 0) setSelectedExamId(list[0].id);
      }
      if (!discsRes.error) setDisciplines((discsRes.data ?? []) as Discipline[]);
      setLoadingExams(false);
    }
    loadExams();
  }, []);

  const loadItems = useCallback(async (examId: string) => {
    setLoadingItems(true);
    setError(null);
    setItems([]);
    setSuggestions({});
    setExpandedId(null);

    const { data: links, error: linksError } = await supabase
      .from('exam_questions')
      .select('*')
      .eq('exam_id', examId)
      .order('order_index', { ascending: true });

    if (linksError) {
      setError(linksError.message);
      setLoadingItems(false);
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
      setItems([]);
      setLoadingItems(false);
      return;
    }

    const [questionsRes, responsesRes, keysRes, studentsRes] = await Promise.all([
      supabase.from('questions').select('*').in('id', questionIds),
      supabase.from('responses').select('*').eq('exam_id', examId),
      supabase.from('answer_keys').select('*').eq('exam_id', examId),
      supabase.from('students').select('id, name, registration'),
    ]);

    if (questionsRes.error) {
      setError(questionsRes.error.message);
      setLoadingItems(false);
      return;
    }
    if (responsesRes.error) {
      setError(responsesRes.error.message);
      setLoadingItems(false);
      return;
    }
    if (keysRes.error) {
      setError(keysRes.error.message);
      setLoadingItems(false);
      return;
    }

    const allQuestions = (questionsRes.data ?? []) as Question[];
    // METODOLOGIA: objetivas 1..N, discursivas depois. O número exibido é
    // o da prova impressa, mesmo se o order_index antigo estiver misturado.
    const orderedAll = sortQuestionsByMethodology(
      allQuestions,
      (q) => q.question_type,
      (q) => orderMap.get(q.id)?.order ?? 999,
    );
    const displayNumberMap = new Map(orderedAll.map((q, position) => [q.id, position + 1]));
    const discursive = orderedAll.filter((q) => q.question_type === 'discursiva');
    const discursiveIds = new Set(discursive.map((q) => q.id));
    const keyMap = new Map<string, AnswerKey>();
    for (const k of (keysRes.data ?? []) as AnswerKey[]) keyMap.set(k.question_id, k);
    const studentMap = new Map<string, Student>();
    for (const s of (studentsRes.data ?? []) as Student[]) studentMap.set(s.id, s);

    const rows: DiscursiveItem[] = ((responsesRes.data ?? []) as Response[])
      .filter((r) => discursiveIds.has(r.question_id))
      .map((r) => {
        const q = discursive.find((d) => d.id === r.question_id)!;
        const meta = orderMap.get(q.id);
        const student = r.student_id ? studentMap.get(r.student_id) : undefined;
        return {
          response: r,
          question: q,
          orderIndex: meta?.order ?? 999,
          displayNumber: displayNumberMap.get(q.id) ?? 0,
          maxScore: (meta?.score ?? Number(q.score)) || 0,
          studentName: student?.name ?? 'Aluno sem identificação',
          studentRegistration: student?.registration ?? null,
          answerKey: keyMap.get(q.id) ?? null,
        };
      })
      .sort((a, b) => a.displayNumber - b.displayNumber || a.studentName.localeCompare(b.studentName));

    setItems(rows);
    setLoadingItems(false);
  }, []);

  useEffect(() => {
    if (selectedExamId) void loadItems(selectedExamId);
  }, [selectedExamId, loadItems]);

  const selectedExam = useMemo(
    () => exams.find((e) => e.id === selectedExamId) ?? null,
    [exams, selectedExamId],
  );

  const disciplineName = useMemo(() => {
    if (!selectedExam?.discipline_id) return null;
    return disciplines.find((d) => d.id === selectedExam.discipline_id)?.name ?? null;
  }, [disciplines, selectedExam]);

  const stats = useMemo(() => {
    const total = items.length;
    const approved = items.filter((i) => i.response.approved).length;
    const withSuggestion = items.filter((i) => suggestions[i.response.id]).length;
    return { total, approved, pending: total - approved, withSuggestion };
  }, [items, suggestions]);

  const visibleItems = useMemo(() => {
    if (filter === 'pending') return items.filter((i) => !i.response.approved);
    if (filter === 'approved') return items.filter((i) => i.response.approved);
    return items;
  }, [items, filter]);

  async function handleSuggest(item: DiscursiveItem): Promise<boolean> {
    const responseId = item.response.id;
    setSuggestingId(responseId);
    setError(null);
    setSuccess(null);
    try {
      const { data, error: invokeError } = await supabase.functions.invoke('correct-discursive', {
        body: { examId: selectedExamId, responseId, provider },
      });

      if (invokeError) {
        let detail = invokeError.message;
        const ctx = (invokeError as { context?: { json(): Promise<unknown> } }).context;
        if (ctx) {
          try {
            const errBody = (await ctx.json()) as { error?: string };
            detail = errBody?.error ?? detail;
          } catch {
            // Mantém a mensagem original.
          }
        }
        setSuggestions((prev) => ({
          ...prev,
          [responseId]: {
            suggestion: prev[responseId]?.suggestion ?? {
              suggested_score: 0,
              max_score: item.maxScore,
              criteria: [],
              justification: '',
            },
            provider,
            finalScore: prev[responseId]?.finalScore ?? 0,
            error: detail,
          },
        }));
        return false;
      }

      const suggestion = data?.suggestion as Suggestion | undefined;
      if (!suggestion || typeof suggestion.suggested_score !== 'number') {
        setSuggestions((prev) => ({
          ...prev,
          [responseId]: {
            suggestion: prev[responseId]?.suggestion ?? {
              suggested_score: 0,
              max_score: item.maxScore,
              criteria: [],
              justification: '',
            },
            provider,
            finalScore: prev[responseId]?.finalScore ?? 0,
            error: 'Resposta inválida da IA.',
          },
        }));
        return false;
      }

      setSuggestions((prev) => ({
        ...prev,
        [responseId]: {
          suggestion,
          provider,
          finalScore: suggestion.suggested_score,
          error: null,
        },
      }));
      setExpandedId(responseId);
      return true;
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Falha ao chamar a correção por IA.';
      setSuggestions((prev) => ({
        ...prev,
        [responseId]: {
          suggestion: prev[responseId]?.suggestion ?? {
            suggested_score: 0,
            max_score: item.maxScore,
            criteria: [],
            justification: '',
          },
          provider,
          finalScore: prev[responseId]?.finalScore ?? 0,
          error: detail,
        },
      }));
      return false;
    } finally {
      setSuggestingId(null);
    }
  }

  async function handleSuggestAllPending() {
    const pending = items.filter(
      (i) => !i.response.approved && (i.response.discursive_answer ?? '').trim() !== '' && !suggestions[i.response.id],
    );
    if (pending.length === 0) return;
    setBatchRunning(true);
    setError(null);
    let ok = 0;
    for (const item of pending) {
      if (await handleSuggest(item)) ok += 1;
    }
    setBatchRunning(false);
    setSuccess(`${ok} de ${pending.length} sugestão(ões) gerada(s). Revise e aprove uma a uma.`);
  }

  async function handleApprove(item: DiscursiveItem) {
    const state = suggestions[item.response.id];
    if (!state) return;
    const finalScore = Number(state.finalScore);
    if (!Number.isFinite(finalScore) || finalScore < 0 || finalScore > item.maxScore) {
      setError(`Nota final inválida: informe um valor entre 0 e ${fmt(item.maxScore)}.`);
      return;
    }
    setSavingId(item.response.id);
    setError(null);
    const { error: updateError } = await supabase
      .from('responses')
      .update({
        score: finalScore,
        ai_feedback: state.suggestion as unknown as Record<string, unknown>,
        approved: true,
      })
      .eq('id', item.response.id);

    setSavingId(null);
    if (updateError) {
      setError(updateError.message);
      return;
    }
    setItems((prev) =>
      prev.map((i) =>
        i.response.id === item.response.id
          ? {
              ...i,
              response: {
                ...i.response,
                score: finalScore,
                ai_feedback: state.suggestion as unknown as Record<string, unknown>,
                approved: true,
              },
            }
          : i,
      ),
    );
    setSuccess(`Nota de ${item.studentName} aprovada: ${fmt(finalScore)} de ${fmt(item.maxScore)}.`);
  }

  function handleReject(responseId: string) {
    setSuggestions((prev) => {
      const next = { ...prev };
      delete next[responseId];
      return next;
    });
    setSuccess('Sugestão descartada. Nenhuma nota foi salva.');
  }

  const selectedExamHasDiscursive = items.length > 0;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
          <Bot size={24} />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">
            Correção discursiva por IA
          </h1>
          <p className="text-sm text-navy-500">
            Análise de respostas discursivas conforme o espelho de correção. A nota só é
            publicada após a aprovação do professor.
          </p>
        </div>
      </div>

      <div className="card flex items-start gap-3 border-teal-100 bg-teal-50/60 p-4">
        <Lock size={18} className="mt-0.5 shrink-0 text-teal-700" />
        <p className="text-sm text-navy-700">
          A IA apenas sugere a nota. Nada é salvo até você aprovar: ao aprovar, a nota final
          e o parecer da IA são gravados na resposta e ela passa a contar como corrigida.
        </p>
      </div>

      {error && (
        <div className="card flex items-start gap-3 border-red-200 bg-red-50 p-4">
          <AlertCircle size={18} className="mt-0.5 shrink-0 text-red-600" />
          <p className="text-sm text-red-700">{error}</p>
        </div>
      )}
      {success && (
        <div className="card flex items-start gap-3 border-teal-200 bg-teal-50 p-4">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-teal-700" />
          <p className="text-sm text-teal-800">{success}</p>
        </div>
      )}

      {loadingExams ? (
        <div className="flex justify-center py-12">
          <Loader2 size={28} className="animate-spin text-teal-600" />
        </div>
      ) : exams.length === 0 ? (
        <div className="card p-8 text-center">
          <Bot size={32} className="mx-auto text-navy-300" />
          <p className="mt-3 text-sm text-navy-500">
            Nenhuma avaliação cadastrada ainda. Crie uma avaliação com questões discursivas
            para corrigir respostas por IA.
          </p>
        </div>
      ) : (
        <>
          <div className="card space-y-4 p-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="label-field" htmlFor="ai-exam-select">
                  Avaliação
                </label>
                <select
                  id="ai-exam-select"
                  value={selectedExamId}
                  onChange={(e) => setSelectedExamId(e.target.value)}
                  className="input-field"
                >
                  {exams.map((exam) => (
                    <option key={exam.id} value={exam.id}>
                      {exam.name}
                      {exam.semester ? ` — ${exam.semester}` : ''}
                    </option>
                  ))}
                </select>
                {selectedExam && (
                  <p className="mt-1 text-xs text-navy-500">
                    {disciplineName ?? 'Sem disciplina'} · Nota máxima{' '}
                    {fmt(Number(selectedExam.max_score ?? 0))}
                  </p>
                )}
              </div>
              <div>
                <span className="label-field">Provedor de IA</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setProvider('gemini')}
                    className={`flex-1 rounded-lg border px-3 py-2.5 text-sm font-semibold transition-all ${
                      provider === 'gemini'
                        ? 'border-teal-600 bg-teal-600 text-white'
                        : 'border-navy-200 bg-white text-navy-700 hover:bg-navy-50'
                    }`}
                  >
                    Gemini
                  </button>
                  <button
                    type="button"
                    onClick={() => setProvider('groq')}
                    className={`flex-1 rounded-lg border px-3 py-2.5 text-sm font-semibold transition-all ${
                      provider === 'groq'
                        ? 'border-teal-600 bg-teal-600 text-white'
                        : 'border-navy-200 bg-white text-navy-700 hover:bg-navy-50'
                    }`}
                  >
                    Groq
                  </button>
                  <button
                    type="button"
                    onClick={() => setProvider('openrouter')}
                    className={`flex-1 rounded-lg border px-3 py-2.5 text-sm font-semibold transition-all ${
                      provider === 'openrouter'
                        ? 'border-teal-600 bg-teal-600 text-white'
                        : 'border-navy-200 bg-white text-navy-700 hover:bg-navy-50'
                    }`}
                  >
                    OpenRouter
                  </button>
                  <button
                    type="button"
                    onClick={() => setProvider('nvidia')}
                    className={`flex-1 rounded-lg border px-3 py-2.5 text-sm font-semibold transition-all ${
                      provider === 'nvidia'
                        ? 'border-teal-600 bg-teal-600 text-white'
                        : 'border-navy-200 bg-white text-navy-700 hover:bg-navy-50'
                    }`}
                  >
                    NVIDIA NIM
                  </button>
                </div>
                <p className="mt-1 text-xs text-navy-500">
                  O provedor padrão vem de Configurações e pode ser trocado aqui.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setFilter('all')}
                className={`badge px-3 py-1.5 ${filter === 'all' ? 'bg-teal-600 text-white' : 'bg-navy-100 text-navy-700'}`}
              >
                Todas ({stats.total})
              </button>
              <button
                type="button"
                onClick={() => setFilter('pending')}
                className={`badge px-3 py-1.5 ${filter === 'pending' ? 'bg-teal-600 text-white' : 'bg-navy-100 text-navy-700'}`}
              >
                Pendentes ({stats.pending})
              </button>
              <button
                type="button"
                onClick={() => setFilter('approved')}
                className={`badge px-3 py-1.5 ${filter === 'approved' ? 'bg-teal-600 text-white' : 'bg-navy-100 text-navy-700'}`}
              >
                Aprovadas ({stats.approved})
              </button>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => void handleSuggestAllPending()}
                disabled={batchRunning || stats.pending === 0 || loadingItems}
                className="btn-secondary"
              >
                {batchRunning ? (
                  <Loader2 size={18} className="animate-spin" />
                ) : (
                  <Sparkles size={18} />
                )}
                Corrigir todas as pendentes
              </button>
            </div>
          </div>

          {loadingItems ? (
            <div className="flex justify-center py-12">
              <Loader2 size={28} className="animate-spin text-teal-600" />
            </div>
          ) : !selectedExamHasDiscursive ? (
            <div className="card p-8 text-center">
              <Bot size={32} className="mx-auto text-navy-300" />
              <p className="mt-3 font-medium text-navy-900">
                Nenhuma resposta discursiva registrada para esta avaliação
              </p>
              <p className="mx-auto mt-2 max-w-md text-sm text-navy-500">
                As respostas discursivas aparecem aqui quando são registradas para as
                questões discursivas da avaliação. Verifique se a avaliação possui questões
                discursivas vinculadas e se o gabarito traz a resposta esperada e os
                critérios de correção.
              </p>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="card p-8 text-center">
              <p className="text-sm text-navy-500">
                Nenhuma resposta neste filtro. Ajuste o filtro acima para ver as demais.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {visibleItems.map((item) => {
                const state = suggestions[item.response.id];
                const isSuggesting = suggestingId === item.response.id;
                const isSaving = savingId === item.response.id;
                const hasText = (item.response.discursive_answer ?? '').trim() !== '';
                const expanded = expandedId === item.response.id;
                const approved = item.response.approved;
                return (
                  <div key={item.response.id} className="card overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : item.response.id)}
                      className="flex w-full items-center gap-3 p-4 text-left hover:bg-navy-50"
                    >
                      {expanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-navy-100 text-navy-700">
                        <User size={18} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-navy-900">
                          {item.studentName}
                          {item.studentRegistration ? ` · ${item.studentRegistration}` : ''}
                        </p>
                        <p className="truncate text-sm text-navy-500">
                          Questão {item.displayNumber} · vale {fmt(item.maxScore)} pontos
                        </p>
                      </div>
                      {approved ? (
                        <span className="badge bg-teal-50 text-teal-700">
                          <CheckCircle2 size={14} /> Aprovada · {fmt(Number(item.response.score ?? 0))}
                        </span>
                      ) : state && !state.error ? (
                        <span className="badge bg-amber-50 text-amber-700">
                          <Clock size={14} /> Sugestão pronta
                        </span>
                      ) : state?.error ? (
                        <span className="badge bg-red-50 text-red-700">
                          <AlertCircle size={14} /> Erro na sugestão
                        </span>
                      ) : (
                        <span className="badge bg-navy-100 text-navy-700">
                          <Clock size={14} /> Pendente
                        </span>
                      )}
                    </button>

                    {expanded && (
                      <div className="space-y-4 border-t border-navy-100 p-4">
                        <div>
                          <p className="label-field">Enunciado</p>
                          <p className="text-sm text-navy-800">{item.question.content}</p>
                        </div>

                        <div>
                          <p className="label-field">Resposta do aluno</p>
                          {hasText ? (
                            <p className="whitespace-pre-wrap rounded-lg bg-navy-50 p-3 text-sm text-navy-800">
                              {item.response.discursive_answer}
                            </p>
                          ) : (
                            <p className="text-sm italic text-navy-400">
                              Sem texto registrado para esta resposta.
                            </p>
                          )}
                        </div>

                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div>
                            <p className="label-field">Resposta esperada</p>
                            <p className="text-sm text-navy-700">
                              {item.answerKey?.expected_answer ?? 'Não cadastrada no gabarito.'}
                            </p>
                          </div>
                          <div>
                            <p className="label-field">Critérios de correção</p>
                            <p className="text-sm text-navy-700">
                              {item.answerKey?.correction_criteria ?? 'Não cadastrados no gabarito.'}
                            </p>
                          </div>
                        </div>

                        {!state && (
                          <div>
                            <button
                              type="button"
                              onClick={() => void handleSuggest(item)}
                              disabled={isSuggesting || !hasText}
                              className="btn-primary"
                            >
                              {isSuggesting ? (
                                <Loader2 size={18} className="animate-spin" />
                              ) : (
                                <Sparkles size={18} />
                              )}
                              {isSuggesting
                                ? 'Corrigindo...'
                                : `Corrigir com ${PROVIDER_LABELS[provider]}`}
                            </button>
                            {!hasText && (
                              <p className="mt-2 text-xs text-navy-500">
                                Não é possível corrigir uma resposta sem texto.
                              </p>
                            )}
                          </div>
                        )}

                        {state?.error && (
                          <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-3">
                            <AlertCircle size={18} className="mt-0.5 shrink-0 text-red-600" />
                            <div className="text-sm text-red-700">
                              <p>{state.error}</p>
                              <button
                                type="button"
                                onClick={() => void handleSuggest(item)}
                                disabled={isSuggesting}
                                className="mt-1 font-semibold underline"
                              >
                                Tentar novamente
                              </button>
                            </div>
                          </div>
                        )}

                        {state && !state.error && (
                          <div className="space-y-4 rounded-lg border border-teal-100 bg-teal-50/50 p-4">
                            <div className="flex flex-wrap items-center gap-3">
                              <p className="font-display text-lg font-bold text-navy-900">
                                Nota sugerida: {fmt(state.suggestion.suggested_score)} de{' '}
                                {fmt(state.suggestion.max_score)}
                              </p>
                              <span className="badge bg-white text-navy-700">
                                via {PROVIDER_LABELS[state.provider]}
                              </span>
                              {approved && (
                                <span className="badge bg-teal-50 text-teal-700">
                                  Já aprovada · nota atual {fmt(Number(item.response.score ?? 0))}
                                </span>
                              )}
                            </div>

                            {state.suggestion.criteria.length > 0 && (
                              <div>
                                <p className="label-field">Critérios avaliados</p>
                                <ul className="space-y-2">
                                  {state.suggestion.criteria.map((c, idx) => (
                                    <li
                                      key={`${c.criterion}-${idx}`}
                                      className="flex items-start gap-2 text-sm"
                                    >
                                      {c.met ? (
                                        <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-teal-600" />
                                      ) : (
                                        <X size={16} className="mt-0.5 shrink-0 text-red-500" />
                                      )}
                                      <span>
                                        <span className="font-medium text-navy-900">
                                          {c.criterion}
                                        </span>
                                        {c.comment ? (
                                          <span className="text-navy-600"> — {c.comment}</span>
                                        ) : null}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}

                            {state.suggestion.justification && (
                              <div>
                                <p className="label-field">Justificativa da IA</p>
                                <p className="text-sm text-navy-700">
                                  {state.suggestion.justification}
                                </p>
                              </div>
                            )}

                            <div>
                              <label className="label-field" htmlFor={`final-${item.response.id}`}>
                                Nota final (edite se necessário)
                              </label>
                              <div className="flex flex-col gap-3 sm:flex-row">
                                <input
                                  id={`final-${item.response.id}`}
                                  type="number"
                                  min={0}
                                  max={item.maxScore}
                                  step={0.25}
                                  value={state.finalScore}
                                  onChange={(e) =>
                                    setSuggestions((prev) => ({
                                      ...prev,
                                      [item.response.id]: {
                                        ...prev[item.response.id],
                                        finalScore: Number(e.target.value),
                                      },
                                    }))
                                  }
                                  className="input-field sm:max-w-40"
                                />
                                <div className="flex gap-2">
                                  <button
                                    type="button"
                                    onClick={() => void handleApprove(item)}
                                    disabled={isSaving}
                                    className="btn-primary"
                                  >
                                    {isSaving ? (
                                      <Loader2 size={18} className="animate-spin" />
                                    ) : (
                                      <ThumbsUp size={18} />
                                    )}
                                    {approved ? 'Atualizar nota aprovada' : 'Aprovar nota'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleReject(item.response.id)}
                                    className="btn-secondary"
                                  >
                                    <ThumbsDown size={18} />
                                    Descartar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleSuggest(item)}
                                    disabled={isSuggesting}
                                    className="btn-ghost"
                                  >
                                    <Sparkles size={16} />
                                    Gerar novamente
                                  </button>
                                </div>
                              </div>
                              <p className="mt-1 text-xs text-navy-500">
                                Ao aprovar, a nota e o parecer da IA são salvos na resposta.
                              </p>
                            </div>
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

      <div className="card p-4 text-sm text-navy-500">
        <p>
          <span className="font-semibold text-navy-700">Para a correção funcionar: </span>
          a função <code>correct-discursive</code> precisa estar implantada no Supabase
          (supabase functions deploy correct-discursive) com as chaves{' '}
          <code>GEMINI_API_KEY</code> e/ou <code>GROQ_API_KEY</code> configuradas como
          segredos do servidor. Sem isso, a geração de sugestões retorna erro e nenhuma
          nota é salva.
        </p>
      </div>
    </div>
  );
}
