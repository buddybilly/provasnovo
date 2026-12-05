import { useState, useCallback, useEffect, useMemo, useRef, type MouseEvent as ReactMouseEvent } from 'react';
import { supabase } from '@/lib/supabase';
import {
  Sparkles,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Save,
  Trash2,
  RefreshCw,
  Pencil,
  X,
  ArrowLeft,
  ListChecks,
  Layers,
  Cpu,
} from 'lucide-react';
import type { QuestionItem, GeneratedQuestion, Question, Alternative } from '@/types/database';
import { loadSettings } from '@/lib/settings';

type Props = {
  examId: string;
  examName: string;
  disciplineName: string;
  disciplineId: string | null;
  contents: string[];
  questionItems: QuestionItem[];
  onBack: () => void;
};

type SavedQuestion = Question & { alternatives?: Alternative[] };

const difficultyLabels: Record<string, string> = {
  facil: 'Fácil',
  intermediaria: 'Média',
  avancada: 'Difícil',
};

const difficultyOrder: Record<string, number> = {
  facil: 0,
  intermediaria: 1,
  avancada: 2,
};

const typeOrder: Record<string, number> = {
  objetiva: 0,
  discursiva: 1,
};

const BATCH_SIZE = 3;

function normalizeQuestion(raw: Record<string, unknown>, expectedItem?: QuestionItem): GeneratedQuestion {
  const type = (raw.type as string) === 'discursiva' ? 'discursiva' : 'objetiva';
  const index = typeof raw.index === 'number' ? raw.index : expectedItem?.index ?? 0;
  const difficulty = ['facil', 'intermediaria', 'avancada'].includes(raw.difficulty as string)
    ? (raw.difficulty as 'facil' | 'intermediaria' | 'avancada')
    : expectedItem?.difficulty ?? 'intermediaria';
  const score = String(expectedItem?.score ?? '1');
  const content = typeof raw.content === 'string' && raw.content.trim()
    ? raw.content
    : 'Erro: enunciado não gerado pela IA. Use "Regenerar" para tentar novamente.';

  if (type === 'discursiva') {
    return {
      index,
      type: 'discursiva',
      content,
      expected_answer: typeof raw.expected_answer === 'string' ? raw.expected_answer : '',
      correction_criteria: typeof raw.correction_criteria === 'string' ? raw.correction_criteria : '',
      difficulty,
      score,
    } as GeneratedQuestion;
  }

  const rawAlts = Array.isArray(raw.alternatives) ? raw.alternatives : [];
  const labels = ['A', 'B', 'C', 'D', 'E'];
  const alternatives = labels.map((label) => {
    const found = rawAlts.find(
      (a) => typeof a === 'object' && a !== null && (a as { label?: string }).label === label,
    ) as { label?: string; text?: string; is_correct?: boolean } | undefined;
    return {
      label,
      text: typeof found?.text === 'string' ? found.text : '',
      is_correct: Boolean(found?.is_correct),
    };
  });

  if (!alternatives.some((a) => a.is_correct)) {
    alternatives[0].is_correct = true;
  }

  return {
    index,
    type: 'objetiva',
    content,
    alternatives,
    justification: typeof raw.justification === 'string' ? raw.justification : '',
    difficulty,
    score,
  } as GeneratedQuestion;
}

interface BatchProgress {
  current: number;
  total: number;
  phase: 'generating' | 'idle';
}

export function QuestionGenerationPanel({
  examId,
  examName,
  disciplineName,
  disciplineId,
  contents,
  questionItems,
  onBack,
}: Props) {
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState<GeneratedQuestion[]>([]);
  const [savedQuestions, setSavedQuestions] = useState<SavedQuestion[]>([]);
  const [loadingSaved, setLoadingSaved] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editAlternatives, setEditAlternatives] = useState<{ label: string; text: string; is_correct: boolean }[]>([]);
  const [editJustification, setEditJustification] = useState('');
  const [editExpectedAnswer, setEditExpectedAnswer] = useState('');
  const [editCriteria, setEditCriteria] = useState('');
  const [batchProgress, setBatchProgress] = useState<BatchProgress>({ current: 0, total: 0, phase: 'idle' });
  const [partialError, setPartialError] = useState<string | null>(null);
  const [provider, setProvider] = useState<'gemini' | 'groq'>(() => loadSettings().aiProvider);
  const [saveProgress, setSaveProgress] = useState<{ current: number; total: number } | null>(null);

  const generatedRef = useRef<GeneratedQuestion[]>([]);
  generatedRef.current = generated;

  const sortedQuestionItems = useMemo(() => {
    return [...questionItems].sort((a, b) => {
      const typeDiff = (typeOrder[a.type] ?? 0) - (typeOrder[b.type] ?? 0);
      if (typeDiff !== 0) return typeDiff;
      return (difficultyOrder[a.difficulty] ?? 1) - (difficultyOrder[b.difficulty] ?? 1);
    });
  }, [questionItems]);

  async function loadAlternativesForQuestions(questions: Question[]): Promise<SavedQuestion[]> {
    const objQuestions = questions.filter((q) => q.question_type === 'objetiva');
    if (objQuestions.length === 0) {
      return questions.map((q) => ({ ...q }));
    }
    const objIds = objQuestions.map((q) => q.id);
    const { data: allAlts } = await supabase
      .from('alternatives')
      .select('*')
      .in('question_id', objIds)
      .order('label', { ascending: true });
    const altMap = new Map<string, Alternative[]>();
    for (const alt of (allAlts ?? []) as Alternative[]) {
      const arr = altMap.get(alt.question_id) ?? [];
      arr.push(alt);
      altMap.set(alt.question_id, arr);
    }
    return questions.map((q) => ({
      ...q,
      alternatives: altMap.get(q.id) ?? [],
    }));
  }

  const loadSavedQuestions = useCallback(async () => {
    setLoadingSaved(true);

    const { data: links, error: linkError } = await supabase
      .from('exam_questions')
      .select('question_id, score, order_index')
      .eq('exam_id', examId)
      .order('order_index', { ascending: true });

    if (linkError) {
      setError(linkError.message);
      setLoadingSaved(false);
      return;
    }

    const linkRows = (links ?? []) as { question_id: string; score: number; order_index: number }[];
    if (linkRows.length === 0) {
      const { data: legacyData, error: legacyError } = await supabase
        .from('questions')
        .select('*')
        .eq('exam_id', examId)
        .order('created_at', { ascending: true });

      if (legacyError) {
        setError(legacyError.message);
        setLoadingSaved(false);
        return;
      }

      const legacyQuestions = (legacyData ?? []) as Question[];
      const withAlts = await loadAlternativesForQuestions(legacyQuestions);
      setSavedQuestions(withAlts);
      setLoadingSaved(false);
      return;
    }

    const questionIds = linkRows.map((l) => l.question_id);
    const { data: qData, error: qError } = await supabase
      .from('questions')
      .select('*')
      .in('id', questionIds)
      .order('created_at', { ascending: true });

    if (qError) {
      setError(qError.message);
      setLoadingSaved(false);
      return;
    }

    const questions = (qData ?? []) as Question[];
    const scoreMap = new Map<string, number>();
    const orderMap = new Map<string, number>();
    for (const l of linkRows) {
      scoreMap.set(l.question_id, Number(l.score));
      orderMap.set(l.question_id, l.order_index);
    }
    const adjusted = questions.map((q) => ({
      ...q,
      score: scoreMap.has(q.id) ? scoreMap.get(q.id)! : q.score,
    }));
    adjusted.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));

    const withAlts = await loadAlternativesForQuestions(adjusted);
    setSavedQuestions(withAlts);
    setLoadingSaved(false);
  }, [examId]);

  useEffect(() => {
    loadSavedQuestions();
  }, [loadSavedQuestions]);

  const sortedGenerated = useMemo(() => {
    return [...generated].sort((a, b) => {
      const typeDiff = (typeOrder[a.type] ?? 0) - (typeOrder[b.type] ?? 0);
      if (typeDiff !== 0) return typeDiff;
      return (difficultyOrder[a.difficulty] ?? 1) - (difficultyOrder[b.difficulty] ?? 1);
    });
  }, [generated]);

  const sortedSaved = useMemo(() => {
    return [...savedQuestions].sort((a, b) => {
      const typeDiff = (typeOrder[a.question_type] ?? 0) - (typeOrder[b.question_type] ?? 0);
      if (typeDiff !== 0) return typeDiff;
      return (difficultyOrder[a.difficulty] ?? 1) - (difficultyOrder[b.difficulty] ?? 1);
    });
  }, [savedQuestions]);

  function createBatches(items: QuestionItem[]): QuestionItem[][] {
    const batches: QuestionItem[][] = [];
    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      batches.push(items.slice(i, i + BATCH_SIZE));
    }
    return batches;
  }

  async function saveQuestionsToDB(questions: GeneratedQuestion[]): Promise<void> {
    const existingOrder = savedQuestions.length;
    const { data: { user } } = await supabase.auth.getUser();
    const userId = user?.id ?? '';

    for (let qi = 0; qi < questions.length; qi++) {
      const gq = questions[qi];
      setSaveProgress({ current: qi, total: questions.length });
      const scoreNum = parseFloat(gq.score) || 0;

      const { data: existing } = await supabase
        .from('questions')
        .select('id, usage_count')
        .eq('content', gq.content)
        .eq('user_id', userId)
        .maybeSingle();

      let questionId: string;

      if (existing) {
        questionId = (existing as { id: string; usage_count: number }).id;
        const { error: linkErr } = await supabase.from('exam_questions').insert({
          exam_id: examId,
          question_id: questionId,
          score: scoreNum,
          order_index: existingOrder + qi,
        });
        if (linkErr && !linkErr.message.includes('duplicate')) {
          throw new Error(`Questão ${gq.index}, vínculo: ${linkErr.message}`);
        }
        await supabase
          .from('questions')
          .update({ usage_count: (existing as { usage_count: number }).usage_count + 1 })
          .eq('id', questionId);
        continue;
      }

      const { data: questionData, error: questionError } = await supabase
        .from('questions')
        .insert({
          exam_id: null,
          discipline_id: disciplineId,
          content: gq.content,
          question_type: gq.type,
          difficulty: gq.difficulty,
          contents: contents.length > 0 ? contents : null,
          score: scoreNum,
          usage_count: 1,
        })
        .select()
        .maybeSingle();

      if (questionError || !questionData) {
        throw new Error(`Questão ${gq.index}: ${questionError?.message ?? 'Erro ao salvar questão'}`);
      }

      questionId = questionData.id;

      const { error: linkError } = await supabase.from('exam_questions').insert({
        exam_id: examId,
        question_id: questionId,
        score: scoreNum,
        order_index: existingOrder + qi,
      });
      if (linkError) {
        throw new Error(`Questão ${gq.index}, vínculo com avaliação: ${linkError.message}`);
      }

      if (gq.type === 'objetiva') {
        const alts = (gq as { alternatives?: { label: string; text: string; is_correct: boolean }[] }).alternatives ?? [];
        for (const alt of alts) {
          const { error: altError } = await supabase.from('alternatives').insert({
            question_id: questionId,
            label: alt.label,
            text: alt.text,
            is_correct: alt.is_correct,
            justification: alt.is_correct ? (gq as { justification?: string }).justification ?? null : null,
          });
          if (altError) throw new Error(`Questão ${gq.index}, alternativa ${alt.label}: ${altError.message}`);
        }

        const correctAlt = alts.find((a) => a.is_correct);
        if (correctAlt) {
          const { error: keyError } = await supabase.from('answer_keys').insert({
            exam_id: examId,
            question_id: questionId,
            correct_label: correctAlt.label,
          });
          if (keyError) throw new Error(`Questão ${gq.index}, gabarito: ${keyError.message}`);
        }
      } else {
        const { error: keyError } = await supabase.from('answer_keys').insert({
          exam_id: examId,
          question_id: questionId,
          expected_answer: (gq as { expected_answer?: string }).expected_answer ?? '',
          correction_criteria: (gq as { correction_criteria?: string }).correction_criteria ?? '',
        });
        if (keyError) throw new Error(`Questão ${gq.index}, gabarito: ${keyError.message}`);
      }
    }
    setSaveProgress({ current: questions.length, total: questions.length });
  }

  const handleGenerate = async (e?: ReactMouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    setGenerating(true);
    setError(null);
    setPartialError(null);
    setSuccess(null);
    setGenerated([]);

    const batches = createBatches(sortedQuestionItems);
    const totalBatches = batches.length;
    const allGenerated: GeneratedQuestion[] = [];

    try {
      for (let batchIdx = 0; batchIdx < totalBatches; batchIdx++) {
        const batch = batches[batchIdx];
        setBatchProgress({ current: batchIdx + 1, total: totalBatches, phase: 'generating' });

        const existingContents = [
          ...savedQuestions.map((q) => q.content),
          ...allGenerated.map((q) => q.content),
        ];

        const { data, error: invokeError } = await supabase.functions.invoke('generate-questions', {
          body: {
            examId,
            examName,
            disciplineName,
            contents,
            questionItems: batch,
            existingQuestions: existingContents,
            provider,
          },
        });

        if (invokeError) {
          let detail = invokeError.message;
          const ctx = (invokeError as { context?: Response }).context;
          if (ctx) {
            try {
              const errBody = await ctx.json();
              detail = errBody?.error ?? detail;
            } catch { /* not json */ }
          }
          setPartialError(`Lote ${batchIdx + 1} falhou: ${detail}. Questões anteriores foram mantidas.`);
          break;
        }

        if (!data?.questions || !Array.isArray(data.questions)) {
          setPartialError(`Lote ${batchIdx + 1}: resposta inválida da IA.`);
          break;
        }

        const batchQuestions = (data.questions as Record<string, unknown>[]).map((raw, i) => {
          const item = batch[i] ?? batch[batch.length - 1];
          return normalizeQuestion(raw, item);
        });
        allGenerated.push(...batchQuestions);
        setGenerated([...allGenerated]);
      }

      setBatchProgress({ current: 0, total: 0, phase: 'idle' });

      if (allGenerated.length === sortedQuestionItems.length) {
        setSuccess(`${allGenerated.length} questões geradas em ${totalBatches} lote(s). Revise antes de salvar.`);
      } else if (allGenerated.length > 0) {
        setPartialError(
          `Geração parcial: ${allGenerated.length} de ${sortedQuestionItems.length} questões geradas. Você pode salvar as geradas ou tentar novamente.`,
        );
      } else {
        setError('A IA não conseguiu gerar nenhuma questão. Tente novamente.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao gerar questões';
      setError(msg);
      if (allGenerated.length > 0) {
        setPartialError(`${allGenerated.length} questões foram geradas antes do erro.`);
      }
    } finally {
      setGenerating(false);
      setBatchProgress({ current: 0, total: 0, phase: 'idle' });
    }
  };

  const handleSaveAll = async (e?: ReactMouseEvent) => {
    e?.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      const existingContents = savedQuestions.map((q) => q.content);
      const toSave = generated.filter((gq) => !existingContents.includes(gq.content));

      if (toSave.length === 0) {
        setSuccess('Todas as questões já estão salvas.');
        setGenerated([]);
        setSaving(false);
        return;
      }

      await saveQuestionsToDB(toSave);

      await supabase.from('exams').update({ status: 'aplicada' }).eq('id', examId);
      setSuccess(`${toSave.length} questão(ões) salva(s) com sucesso!`);
      setGenerated([]);
      await loadSavedQuestions();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao salvar questões';
      setError(msg);
      await loadSavedQuestions();
    } finally {
      setSaving(false);
      setSaveProgress(null);
    }
  };

  const handleDeleteSaved = async (questionId: string) => {
    const { error: unlinkError } = await supabase
      .from('exam_questions')
      .delete()
      .eq('exam_id', examId)
      .eq('question_id', questionId);
    if (unlinkError) {
      setError(unlinkError.message);
      return;
    }
    await supabase.from('answer_keys').delete().eq('exam_id', examId).eq('question_id', questionId);
    await loadSavedQuestions();
  };

  const handleRegenerateOne = async (index: number, e?: ReactMouseEvent) => {
    e?.preventDefault();
    const item = questionItems.find((q) => q.index === index);
    if (!item) return;

    setGenerating(true);
    setError(null);

    try {
      const existingContents = [
        ...savedQuestions.map((q) => q.content),
        ...generatedRef.current.filter((g) => g.index !== index).map((g) => g.content),
      ];

      const { data, error: invokeError } = await supabase.functions.invoke('generate-questions', {
        body: {
          examId,
          examName,
          disciplineName,
          contents,
          questionItems: [item],
          existingQuestions: existingContents,
          provider,
        },
      });

      if (invokeError) {
        let detail = invokeError.message;
        const ctx = (invokeError as { context?: Response }).context;
        if (ctx) {
          try {
            const errBody = await ctx.json();
            detail = errBody?.error ?? detail;
          } catch { /* not json */ }
        }
        throw new Error(detail);
      }
      if (!data?.questions || data.questions.length === 0) {
        throw new Error('IA não retornou questão');
      }

      const newQ = normalizeQuestion(data.questions[0] as Record<string, unknown>, item);
      setGenerated((prev) => prev.map((g) => (g.index === index ? newQ : g)));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao regenerar questão';
      setError(msg);
    } finally {
      setGenerating(false);
    }
  };

  const startEdit = (gq: GeneratedQuestion) => {
    setEditingIdx(gq.index);
    setEditContent(gq.content);
    if (gq.type === 'objetiva') {
      const alts = (gq as { alternatives?: { label: string; text: string; is_correct: boolean }[] }).alternatives;
      setEditAlternatives(Array.isArray(alts) ? alts.map((a) => ({ label: a.label, text: a.text, is_correct: a.is_correct })) : []);
      setEditJustification((gq as { justification?: string }).justification ?? '');
    } else {
      setEditExpectedAnswer((gq as { expected_answer?: string }).expected_answer ?? '');
      setEditCriteria((gq as { correction_criteria?: string }).correction_criteria ?? '');
    }
  };

  const cancelEdit = () => {
    setEditingIdx(null);
    setEditContent('');
    setEditAlternatives([]);
    setEditJustification('');
    setEditExpectedAnswer('');
    setEditCriteria('');
  };

  const saveEdit = (gq: GeneratedQuestion) => {
    const updated: GeneratedQuestion = {
      ...gq,
      content: editContent,
    } as GeneratedQuestion;

    if (gq.type === 'objetiva') {
      (updated as Record<string, unknown>).alternatives = editAlternatives;
      (updated as Record<string, unknown>).justification = editJustification;
    } else {
      (updated as Record<string, unknown>).expected_answer = editExpectedAnswer;
      (updated as Record<string, unknown>).correction_criteria = editCriteria;
    }

    setGenerated((prev) => prev.map((g) => (g.index === gq.index ? updated : g)));
    cancelEdit();
  };

  const deleteGenerated = (index: number) => {
    setGenerated((prev) => prev.filter((g) => g.index !== index));
  };

  const hasGenerated = generated.length > 0;
  const hasSaved = savedQuestions.length > 0;
  const totalBatches = Math.ceil(sortedQuestionItems.length / BATCH_SIZE);
  const progressPercent = batchProgress.total > 0
    ? Math.round(((batchProgress.current - (batchProgress.phase === 'generating' ? 0.5 : 0)) / batchProgress.total) * 100)
    : 0;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <Sparkles size={24} />
          </div>
          <div>
            <h2 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">
              Questões geradas por IA
            </h2>
            <p className="text-sm text-navy-500">
              {examName} — {questionItems.length} questão(ões) configurada(s)
            </p>
          </div>
        </div>

        <button type="button" onClick={onBack} className="btn-secondary">
          <ArrowLeft size={18} />
          Voltar para configuração
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {partialError && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{partialError}</span>
        </div>
      )}
      {success && (
        <div className="flex items-start gap-2.5 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-700">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {!hasGenerated && !generating && (
        <div className="card p-8 text-center">
          <Sparkles size={40} className="mx-auto text-teal-500" />
          <h3 className="mt-3 font-display text-lg font-semibold text-navy-900">
            Gerar questões com inteligência artificial
          </h3>
          <p className="mt-2 max-w-lg mx-auto text-sm text-navy-500">
            A IA criará {questionItems.length} questão(ões) de Odontologia respeitando a disciplina,
            os conteúdos, a dificuldade e a pontuação que você configurou.
            A geração é feita em lotes de até {BATCH_SIZE} questões para garantir estabilidade.
            Você poderá editar, excluir e regenerar cada questão individualmente antes de salvar.
          </p>
          <div className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-navy-50 px-3 py-1.5 text-xs text-navy-500">
            <Layers size={14} />
            {totalBatches} lote(s) de até {BATCH_SIZE} questões
          </div>

          <div className="mt-5 flex flex-col items-center gap-3">
            <div className="flex items-center gap-2">
              <Cpu size={16} className="text-navy-500" />
              <label className="text-sm font-medium text-navy-700">Provedor de IA:</label>
              <div className="inline-flex rounded-lg border border-navy-200 bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setProvider('gemini')}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    provider === 'gemini'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  Gemini
                </button>
                <button
                  type="button"
                  onClick={() => setProvider('groq')}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    provider === 'groq'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  Groq (gpt-oss-120b)
                </button>
              </div>
            </div>
            <button type="button" onClick={handleGenerate} className="btn-primary mt-1">
              <Sparkles size={18} />
              Gerar {questionItems.length} questão(ões) com {provider === 'gemini' ? 'Gemini' : 'Groq'}
            </button>
          </div>
        </div>
      )}

      {generating && (
        <div className="card flex flex-col items-center justify-center p-12">
          <Loader2 size={32} className="animate-spin text-teal-600" />
          <p className="mt-3 text-sm font-medium text-navy-700">
            {batchProgress.phase === 'generating' && batchProgress.total > 0
              ? `Gerando lote ${batchProgress.current} de ${batchProgress.total}...`
              : 'A IA está gerando as questões...'}
          </p>
          <p className="mt-1 text-xs text-navy-400">
            {generated.length} de {questionItems.length} questões geradas
          </p>
          {batchProgress.total > 0 && (
            <div className="mt-4 h-2 w-64 overflow-hidden rounded-full bg-navy-100">
              <div
                className="h-full rounded-full bg-gradient-to-r from-teal-500 to-teal-600 transition-all duration-500"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          )}
          {generated.length > 0 && batchProgress.phase === 'generating' && (
            <div className="mt-5 w-full max-w-md space-y-2">
              {sortedGenerated.slice(-3).map((gq) => (
                <div key={gq.index} className="flex items-center gap-2 rounded-lg bg-teal-50/50 px-3 py-2 text-xs text-navy-600">
                  <CheckCircle2 size={14} className="shrink-0 text-teal-600" />
                  <span className="truncate">Q{gq.index}: {gq.content.slice(0, 60)}...</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {hasGenerated && !generating && (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <span className="badge bg-amber-100 text-amber-700">
                {generated.length} pendente(s)
              </span>
              {hasSaved && (
                <span className="badge bg-teal-100 text-teal-700">
                  {savedQuestions.length} salva(s)
                </span>
              )}
            </div>
            <p className="text-sm text-navy-600">
              Revise as questões abaixo antes de salvar no banco de dados.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-navy-200 bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setProvider('gemini')}
                  disabled={generating}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    provider === 'gemini'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  Gemini
                </button>
                <button
                  type="button"
                  onClick={() => setProvider('groq')}
                  disabled={generating}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    provider === 'groq'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  Groq
                </button>
              </div>
              <button type="button" onClick={handleGenerate} className="btn-secondary">
                <RefreshCw size={16} />
                Gerar novamente
              </button>
              <button type="button" onClick={handleSaveAll} disabled={saving} className="btn-primary">
                {saving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
                {saving && saveProgress
                  ? `Salvando ${saveProgress.current}/${saveProgress.total}...`
                  : 'Salvar todas as questões'}
              </button>
            </div>
          </div>

          {saving && saveProgress && (
            <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-3">
              <div className="flex items-center gap-2 text-sm text-teal-700">
                <Loader2 size={16} className="animate-spin" />
                <span>Salvando questão {saveProgress.current} de {saveProgress.total} no banco de dados...</span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-teal-100">
                <div
                  className="h-full rounded-full bg-teal-600 transition-all duration-300"
                  style={{ width: `${saveProgress.total > 0 ? Math.round((saveProgress.current / saveProgress.total) * 100) : 0}%` }}
                />
              </div>
            </div>
          )}

          <div className="space-y-4">
            {sortedGenerated.map((gq) => (
              <div key={gq.index} className="card p-5">
                {editingIdx === gq.index ? (
                  <div className="space-y-4">
                    <div>
                      <label className="label-field">Enunciado</label>
                      <textarea
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        rows={4}
                        className="input-field"
                      />
                    </div>
                    {gq.type === 'objetiva' && (
                      <div className="space-y-2">
                        <label className="label-field">Alternativas</label>
                        {editAlternatives.map((alt, i) => (
                          <div key={alt.label} className="flex items-start gap-2">
                            <span className="mt-2.5 w-6 font-semibold text-navy-700">{alt.label}</span>
                            <textarea
                              value={alt.text}
                              onChange={(e) => {
                                const next = [...editAlternatives];
                                next[i] = { ...next[i], text: e.target.value };
                                setEditAlternatives(next);
                              }}
                              rows={2}
                              className="input-field flex-1"
                            />
                            <label className="mt-2.5 flex items-center gap-1 text-xs text-navy-600">
                              <input
                                type="checkbox"
                                checked={alt.is_correct}
                                onChange={(e) => {
                                  const next = editAlternatives.map((a) => ({
                                    ...a,
                                    is_correct: a.label === alt.label ? e.target.checked : false,
                                  }));
                                  setEditAlternatives(next);
                                }}
                              />
                              Correta
                            </label>
                          </div>
                        ))}
                        <div>
                          <label className="label-field">Justificativa</label>
                          <textarea
                            value={editJustification}
                            onChange={(e) => setEditJustification(e.target.value)}
                            rows={2}
                            className="input-field"
                          />
                        </div>
                      </div>
                    )}
                    {gq.type === 'discursiva' && (
                      <div className="space-y-3">
                        <div>
                          <label className="label-field">Resposta esperada</label>
                          <textarea
                            value={editExpectedAnswer}
                            onChange={(e) => setEditExpectedAnswer(e.target.value)}
                            rows={3}
                            className="input-field"
                          />
                        </div>
                        <div>
                          <label className="label-field">Critérios de correção</label>
                          <textarea
                            value={editCriteria}
                            onChange={(e) => setEditCriteria(e.target.value)}
                            rows={2}
                            className="input-field"
                          />
                        </div>
                      </div>
                    )}
                    <div className="flex gap-2">
                      <button type="button" onClick={() => saveEdit(gq)} className="btn-primary">
                        <Save size={16} />
                        Salvar edição
                      </button>
                      <button type="button" onClick={cancelEdit} className="btn-secondary">
                        <X size={16} />
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="mb-3 flex items-start justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="badge bg-navy-900 text-white">Questão {gq.index}</span>
                        <span className={`badge ${gq.type === 'objetiva' ? 'bg-blue-50 text-blue-700' : 'bg-teal-50 text-teal-700'}`}>
                          {gq.type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                        </span>
                        <span className="badge bg-navy-100 text-navy-700">
                          {difficultyLabels[gq.difficulty] ?? gq.difficulty}
                        </span>
                        <span className="badge bg-amber-50 text-amber-700">
                          {gq.score} ponto(s)
                        </span>
                      </div>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => startEdit(gq)}
                          className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-navy-100 hover:text-navy-700"
                          title="Editar"
                        >
                          <Pencil size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRegenerateOne(gq.index)}
                          className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-teal-50 hover:text-teal-700"
                          title="Regenerar"
                        >
                          <RefreshCw size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteGenerated(gq.index)}
                          className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                          title="Excluir"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                    <p className="text-sm leading-relaxed text-navy-800">{gq.content}</p>

                    {gq.type === 'objetiva' && Array.isArray((gq as { alternatives?: unknown[] }).alternatives) && (
                      <div className="mt-3 space-y-1.5">
                        {(gq as { alternatives: { label: string; text: string; is_correct: boolean }[] }).alternatives.map((alt) => (
                          <div
                            key={alt.label}
                            className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${
                              alt.is_correct ? 'bg-teal-50 text-teal-800' : 'bg-navy-50 text-navy-700'
                            }`}
                          >
                            <span className="font-semibold">{alt.label})</span>
                            <span>{alt.text}</span>
                            {alt.is_correct && <CheckCircle2 size={16} className="ml-auto shrink-0 text-teal-600" />}
                          </div>
                        ))}
                        {gq.type === 'objetiva' && (gq as { justification?: string }).justification && (
                          <div className="mt-2 rounded-lg border border-teal-100 bg-teal-50/50 px-3 py-2 text-xs text-teal-700">
                            <strong>Justificativa:</strong> {(gq as { justification: string }).justification}
                          </div>
                        )}
                      </div>
                    )}

                    {gq.type === 'discursiva' && (
                      <div className="mt-3 space-y-2">
                        <div className="rounded-lg border border-navy-100 bg-navy-50 px-3 py-2 text-sm text-navy-700">
                          <strong className="text-navy-900">Resposta esperada:</strong> {(gq as { expected_answer?: string }).expected_answer ?? ''}
                        </div>
                        <div className="rounded-lg border border-navy-100 bg-navy-50 px-3 py-2 text-sm text-navy-700">
                          <strong className="text-navy-900">Critérios de correção:</strong> {(gq as { correction_criteria?: string }).correction_criteria ?? ''}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {hasSaved && !generating && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <ListChecks size={20} className="text-teal-600" />
            <h3 className="font-display text-lg font-semibold text-navy-900">
              Questões salvas nesta avaliação
            </h3>
            <span className="badge bg-teal-100 text-teal-700">{savedQuestions.length}</span>
          </div>

          {loadingSaved ? (
            <div className="flex justify-center py-8">
              <Loader2 size={24} className="animate-spin text-teal-600" />
            </div>
          ) : (
            <div className="space-y-3">
              {sortedSaved.map((q, i) => (
                <div key={q.id} className="card p-4">
                  <div className="mb-2 flex items-start justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="badge bg-navy-900 text-white">Questão {i + 1}</span>
                      <span className={`badge ${q.question_type === 'objetiva' ? 'bg-blue-50 text-blue-700' : 'bg-teal-50 text-teal-700'}`}>
                        {q.question_type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                      </span>
                      <span className="badge bg-navy-100 text-navy-700">
                        {difficultyLabels[q.difficulty] ?? q.difficulty}
                      </span>
                      <span className="badge bg-amber-50 text-amber-700">
                        {Number(q.score)} ponto(s)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteSaved(q.id)}
                      className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                      title="Excluir"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                  <p className="text-sm leading-relaxed text-navy-800">{q.content}</p>

                  {q.alternatives && q.alternatives.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {q.alternatives.map((alt) => (
                        <div
                          key={alt.id}
                          className={`flex items-start gap-2 rounded px-2 py-1 text-sm ${
                            alt.is_correct ? 'bg-teal-50 text-teal-800 font-medium' : 'text-navy-600'
                          }`}
                        >
                          <span className="font-semibold">{alt.label})</span>
                          <span>{alt.text}</span>
                          {alt.is_correct && <CheckCircle2 size={14} className="ml-auto shrink-0 text-teal-600" />}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
