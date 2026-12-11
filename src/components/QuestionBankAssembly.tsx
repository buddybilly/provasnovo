import { useState, useCallback, useEffect, useMemo } from 'react';
import { supabase } from '@/lib/supabase';
import {
  BookOpen,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Save,
  ArrowLeft,
  RefreshCw,
  Trash2,
  X,
  Search,
  CheckCircle,
  Layers,
  Shuffle,
  FileText,
  Sparkles,
  Cpu,
  AlertTriangle,
  Lock,
} from 'lucide-react';
import type { Question, Alternative, AnswerKey, QuestionItem, GeneratedQuestion } from '@/types/database';
import type { AiProvider } from '@/lib/settings';
import {
  renumberExamQuestionsByMethodology,
  sortQuestionsByMethodology,
} from '@/lib/question-order';
import {
  countQuestionTypes,
  formatTypeCounts,
  matchGeneratedQuestions,
} from '@/lib/question-composition';

type Props = {
  examId: string;
  examName: string;
  disciplineId: string | null;
  disciplineName: string;
  contents: string[];
  questionItems: QuestionItem[];
  onBack: () => void;
  onComplete?: () => void;
};

type BankQuestion = Question & {
  alternatives?: Alternative[];
  answer_key?: AnswerKey | null;
};

type Shortage = {
  type: string;
  difficulty: string;
  needed: number;
  available: number;
  missing: number;
};

const difficultyLabels: Record<string, string> = {
  facil: 'Fácil',
  intermediaria: 'Média',
  avancada: 'Difícil',
};

const difficultyColors: Record<string, string> = {
  facil: 'bg-green-50 text-green-700',
  intermediaria: 'bg-amber-50 text-amber-700',
  avancada: 'bg-red-50 text-red-700',
};

const typeColors: Record<string, string> = {
  objetiva: 'bg-blue-50 text-blue-700',
  discursiva: 'bg-teal-50 text-teal-700',
};

const typeLabels: Record<string, string> = {
  objetiva: 'Objetiva',
  discursiva: 'Discursiva',
};

function normalizeQuestion(raw: Record<string, unknown>, expectedItem?: QuestionItem): GeneratedQuestion {
  const type = (raw.type as string) === 'discursiva' ? 'discursiva' : 'objetiva';
  // O índice NUNCA vem da IA: o modelo costuma renumerar as questões
  // (1, 2, 3...), e esses índices colidem com os itens já configurados.
  // Mesmo conserto já aplicado em QuestionGenerationPanel.
  const index = expectedItem?.index ?? (typeof raw.index === 'number' ? raw.index : 0);
  const difficulty = ['facil', 'intermediaria', 'avancada'].includes(raw.difficulty as string)
    ? (raw.difficulty as 'facil' | 'intermediaria' | 'avancada')
    : expectedItem?.difficulty ?? 'intermediaria';
  const score = String(expectedItem?.score ?? '1');
  const content = typeof raw.content === 'string' && raw.content.trim()
    ? raw.content
    : 'Erro: enunciado não gerado pela IA.';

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

export function QuestionBankAssembly({
  examId,
  examName,
  disciplineId,
  disciplineName,
  contents,
  questionItems,
  onBack,
  onComplete,
}: Props) {
  const [loading, setLoading] = useState(true);
  const [assembling, setAssembling] = useState(false);
  const [bankQuestions, setBankQuestions] = useState<BankQuestion[]>([]);
  const [selected, setSelected] = useState<BankQuestion[]>([]);
  const [unmatched, setUnmatched] = useState<{ item: QuestionItem; reason: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState<{ current: number; total: number } | null>(null);
  const [savedCount, setSavedCount] = useState(0);
  const [showPicker, setShowPicker] = useState(false);
  const [pickerFilter, setPickerFilter] = useState('');
  const [pickerType, setPickerType] = useState('');
  const [pickerDifficulty, setPickerDifficulty] = useState('');
  const [replaceIdx, setReplaceIdx] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [relaxationAuthorized, setRelaxationAuthorized] = useState(false);
  const [generatingMissing, setGeneratingMissing] = useState(false);
  const [genProvider, setGenProvider] = useState<AiProvider>('gemini');
  const [genProgress, setGenProgress] = useState<{ current: number; total: number } | null>(null);
  const [autoReassemble, setAutoReassemble] = useState(false);
  const [saved, setSaved] = useState(false);
  const [delivered, setDelivered] = useState(false);
  const [delivering, setDelivering] = useState(false);

  async function handleDeliver() {
    const configured = countQuestionTypes(questionItems, (i) => i.type);
    const actual = countQuestionTypes(selected, (q) => q.question_type);
    if (configured.objetiva !== actual.objetiva || configured.discursiva !== actual.discursiva) {
      const ok = window.confirm(
        `A composição está diferente da configuração. Configurado: ${formatTypeCounts(configured)}. ` +
          `Na prova: ${formatTypeCounts(actual)}.\n\nEntregar assim mesmo?`,
      );
      if (!ok) return;
    }
    setDelivering(true);
    const { error: deliverError } = await supabase
      .from('exams')
      .update({ status: 'entregue' })
      .eq('id', examId);
    setDelivering(false);
    if (deliverError) {
      setError(deliverError.message);
      return;
    }
    setDelivered(true);
  }

  const loadBankQuestions = useCallback(async () => {
    setLoading(true);
    setError(null);

    let query = supabase.from('questions').select('*');
    if (disciplineId) {
      query = query.eq('discipline_id', disciplineId);
    }
    const { data, error: qError } = await query.order('created_at', { ascending: false });

    if (qError) {
      setError(qError.message);
      setLoading(false);
      return;
    }

    const questions = (data ?? []) as Question[];
    if (questions.length === 0) {
      setBankQuestions([]);
      setLoading(false);
      return;
    }

    const objIds = questions.filter((q) => q.question_type === 'objetiva').map((q) => q.id);
    const allIds = questions.map((q) => q.id);

    const [altsRes, keysRes] = await Promise.all([
      objIds.length > 0
        ? supabase.from('alternatives').select('*').in('question_id', objIds).order('label', { ascending: true })
        : Promise.resolve({ data: [] as Alternative[] | null, error: null }),
      supabase.from('answer_keys').select('*').in('question_id', allIds),
    ]);

    if (altsRes.error) { setError(altsRes.error.message); setLoading(false); return; }
    if (keysRes.error) { setError(keysRes.error.message); setLoading(false); return; }

    const altMap = new Map<string, Alternative[]>();
    for (const alt of (altsRes.data ?? []) as Alternative[]) {
      const arr = altMap.get(alt.question_id) ?? [];
      arr.push(alt);
      altMap.set(alt.question_id, arr);
    }

    const keyMap = new Map<string, AnswerKey>();
    for (const key of (keysRes.data ?? []) as AnswerKey[]) {
      keyMap.set(key.question_id, key);
    }

    const withDetails: BankQuestion[] = questions.map((q) => ({
      ...q,
      alternatives: altMap.get(q.id) ?? [],
      answer_key: keyMap.get(q.id) ?? null,
    }));

    setBankQuestions(withDetails);
    setLoading(false);
  }, [disciplineId]);

  useEffect(() => {
    loadBankQuestions();
  }, [loadBankQuestions]);

  // METODOLOGIA: objetivas primeiro, discursivas depois; dentro do tipo,
  // vale o índice configurado.
  const sortedQuestionItems = useMemo(
    () => sortQuestionsByMethodology(questionItems, (i) => i.type, (i) => i.index),
    [questionItems],
  );

  const availabilityReport = useMemo(() => {
    const needed: Record<string, number> = {};
    for (const item of sortedQuestionItems) {
      const key = `${item.type}-${item.difficulty}`;
      needed[key] = (needed[key] ?? 0) + 1;
    }

    const available: Record<string, number> = {};
    for (const q of bankQuestions) {
      if (contents.length > 0 && q.contents) {
        const hasContent = q.contents.some((c) =>
          contents.some((filter) => c.toLowerCase().includes(filter.toLowerCase())),
        );
        if (!hasContent) continue;
      }
      const key = `${q.question_type}-${q.difficulty}`;
      available[key] = (available[key] ?? 0) + 1;
    }

    const shortages: Shortage[] = [];
    for (const [key, need] of Object.entries(needed)) {
      const have = available[key] ?? 0;
      if (have < need) {
        const [type, difficulty] = key.split('-');
        shortages.push({ type, difficulty, needed: need, available: have, missing: need - have });
      }
    }

    return { shortages, allSatisfied: shortages.length === 0 };
  }, [sortedQuestionItems, bankQuestions, contents]);

  const autoAssemble = useCallback(() => {
    setAssembling(true);
    setError(null);
    setSuccess(null);
    setRelaxationAuthorized(false);

    const usedIds = new Set<string>();
    const matched: BankQuestion[] = [];
    const unmatchedItems: { item: QuestionItem; reason: string }[] = [];

    for (const item of sortedQuestionItems) {
      const candidates = bankQuestions.filter((q) => {
        if (usedIds.has(q.id)) return false;
        if (q.question_type !== item.type) return false;
        if (q.difficulty !== item.difficulty) return false;
        if (contents.length > 0 && q.contents) {
          const hasContent = q.contents.some((c) =>
            contents.some((filter) => c.toLowerCase().includes(filter.toLowerCase())),
          );
          if (!hasContent) return false;
        }
        return true;
      });

      if (candidates.length > 0) {
        usedIds.add(candidates[0].id);
        matched.push(candidates[0]);
      } else {
        const anyType = bankQuestions.filter((q) => !usedIds.has(q.id) && q.question_type === item.type);
        if (anyType.length > 0) {
          unmatchedItems.push({
            item,
            reason: `Faltam ${difficultyLabels[item.difficulty]} — há outras dificuldades disponíveis`,
          });
        } else {
          unmatchedItems.push({ item, reason: `Nenhuma questão ${typeLabels[item.type]} no banco` });
        }
      }
    }

    setSelected(matched);
    setUnmatched(unmatchedItems);
    setAssembling(false);

    if (unmatchedItems.length === 0) {
      setSuccess(`${matched.length} questões selecionadas do banco. Revise e confirme.`);
    } else if (matched.length > 0) {
      setSuccess(`${matched.length} de ${sortedQuestionItems.length} questões selecionadas. ${unmatchedItems.length} sem correspondência exata.`);
    } else {
      setError('Não há questões compatíveis no banco para esta configuração.');
    }
  }, [bankQuestions, sortedQuestionItems, contents]);

  const handleRelaxedAssemble = useCallback(() => {
    setAssembling(true);
    setError(null);
    setSuccess(null);

    const usedIds = new Set<string>();
    const matched: BankQuestion[] = [];
    const unmatchedItems: { item: QuestionItem; reason: string }[] = [];

    for (const item of sortedQuestionItems) {
      const exact = bankQuestions.filter((q) => {
        if (usedIds.has(q.id)) return false;
        if (q.question_type !== item.type) return false;
        if (q.difficulty !== item.difficulty) return false;
        if (contents.length > 0 && q.contents) {
          const hasContent = q.contents.some((c) =>
            contents.some((filter) => c.toLowerCase().includes(filter.toLowerCase())),
          );
          if (!hasContent) return false;
        }
        return true;
      });

      if (exact.length > 0) {
        usedIds.add(exact[0].id);
        matched.push(exact[0]);
        continue;
      }

      const relaxed = bankQuestions.filter((q) => !usedIds.has(q.id) && q.question_type === item.type);
      if (relaxed.length > 0) {
        const pick = relaxed[0];
        usedIds.add(pick.id);
        matched.push(pick);
        unmatchedItems.push({
          item,
          reason: `Dificuldade alterada de ${difficultyLabels[item.difficulty]} para ${difficultyLabels[pick.difficulty]}`,
        });
      } else {
        unmatchedItems.push({ item, reason: `Nenhuma questão ${typeLabels[item.type]} no banco` });
      }
    }

    setSelected(matched);
    setUnmatched(unmatchedItems);
    setAssembling(false);
    setRelaxationAuthorized(true);

    if (unmatchedItems.length === 0) {
      setSuccess(`${matched.length} questões selecionadas (dificuldades flexibilizadas com sua autorização).`);
    } else {
      setSuccess(`${matched.length} de ${sortedQuestionItems.length} questões selecionadas.`);
    }
  }, [bankQuestions, sortedQuestionItems, contents]);

  const handleGenerateMissing = async () => {
    if (availabilityReport.allSatisfied) return;
    setGeneratingMissing(true);
    setError(null);
    setSuccess(null);

    try {
      const itemsToGenerate: QuestionItem[] = [];
      const usedIndices = new Set<number>();
      for (const s of availabilityReport.shortages) {
        let count = 0;
        for (const item of sortedQuestionItems) {
          if (count >= s.missing) break;
          if (usedIndices.has(item.index)) continue;
          if (item.type === s.type && item.difficulty === s.difficulty) {
            itemsToGenerate.push(item);
            usedIndices.add(item.index);
            count++;
          }
        }
      }

      if (itemsToGenerate.length === 0) return;

      const existingContents = bankQuestions.map((q) => q.content);
      const BATCH_SIZE = 3;
      const allGenerated: GeneratedQuestion[] = [];
      const missingGeneratedItems: QuestionItem[] = [];
      let rejectedGeneratedCount = 0;

      for (let i = 0; i < itemsToGenerate.length; i += BATCH_SIZE) {
        const batch = itemsToGenerate.slice(i, i + BATCH_SIZE);
        setGenProgress({ current: i + 1, total: itemsToGenerate.length });

        const { data, error: invokeError } = await supabase.functions.invoke('generate-questions', {
          body: {
            examId,
            examName,
            disciplineName,
            contents,
            questionItems: batch,
            existingQuestions: [...existingContents, ...allGenerated.map((g) => g.content)],
            provider: genProvider,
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
          throw new Error(`Geração IA falhou: ${detail}`);
        }

        if (!data?.questions || !Array.isArray(data.questions)) {
          throw new Error('Resposta inválida da IA');
        }

        // Casa por tipo (e índice quando certo), nunca só pela posição:
        // excedente ou tipo não pedido é rejeitado e não completa o lugar
        // de uma questão faltante de outro tipo.
        const matched = matchGeneratedQuestions(
          data.questions as Record<string, unknown>[],
          batch,
        );
        rejectedGeneratedCount += matched.rejectedCount;
        missingGeneratedItems.push(...matched.missingItems);
        const batchQuestions = matched.matches.map(({ raw, item }) =>
          normalizeQuestion(raw, item),
        );
        allGenerated.push(...batchQuestions);
      }

      const { data: { user } } = await supabase.auth.getUser();
      const userId = user?.id ?? '';

      for (let i = 0; i < allGenerated.length; i++) {
        setGenProgress({ current: i + 1, total: allGenerated.length });
        const gq = allGenerated[i];
        const scoreNum = parseFloat(gq.score) || 0;

        const { data: existing } = await supabase
          .from('questions')
          .select('id')
          .eq('content', gq.content)
          .eq('user_id', userId)
          .maybeSingle();

        if (existing) continue;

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
            usage_count: 0,
          })
          .select()
          .maybeSingle();

        if (questionError || !questionData) {
          throw new Error(`Erro ao salvar questão gerada: ${questionError?.message ?? 'erro'}`);
        }

        const questionId = questionData.id;

        if (gq.type === 'objetiva') {
          const alts = (gq as { alternatives?: { label: string; text: string; is_correct: boolean }[] }).alternatives ?? [];
          for (const alt of alts) {
            await supabase.from('alternatives').insert({
              question_id: questionId,
              label: alt.label,
              text: alt.text,
              is_correct: alt.is_correct,
              justification: alt.is_correct ? (gq as { justification?: string }).justification ?? null : null,
            });
          }
          const correctAlt = alts.find((a) => a.is_correct);
          if (correctAlt) {
            await supabase.from('answer_keys').insert({
              exam_id: examId,
              question_id: questionId,
              correct_label: correctAlt.label,
            });
          }
        } else {
          await supabase.from('answer_keys').insert({
            exam_id: examId,
            question_id: questionId,
            expected_answer: (gq as { expected_answer?: string }).expected_answer ?? '',
            correction_criteria: (gq as { correction_criteria?: string }).correction_criteria ?? '',
          });
        }
      }

      if (missingGeneratedItems.length > 0) {
        const missingCounts = countQuestionTypes(missingGeneratedItems, (i) => i.type);
        setError(
          `Geração parcial: ${allGenerated.length} de ${itemsToGenerate.length} questão(ões) aceita(s). ` +
            `Ainda faltam ${formatTypeCounts(missingCounts)}.` +
            (rejectedGeneratedCount > 0
              ? ` ${rejectedGeneratedCount} excedente(s) ou de tipo errado foi(ram) rejeitada(s).`
              : '') +
            ' Gere de novo para completar só o que falta.',
        );
      } else {
        setSuccess(`${allGenerated.length} questão(ões) gerada(s) e adicionada(s) ao banco. Remontando...`);
      }
      setGeneratingMissing(false);
      setGenProgress(null);
      setAutoReassemble(true);
      await loadBankQuestions();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao gerar questões';
      setError(msg);
      setGeneratingMissing(false);
      setGenProgress(null);
    }
  };

  useEffect(() => {
    if (autoReassemble && bankQuestions.length > 0 && !loading && !generatingMissing) {
      setAutoReassemble(false);
      autoAssemble();
    }
  }, [autoReassemble, bankQuestions, loading, generatingMissing, autoAssemble]);

  const handleSave = async () => {
    if (selected.length === 0) return;
    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      const { data: existingLinks } = await supabase
        .from('exam_questions')
        .select('question_id')
        .eq('exam_id', examId);

      const existingIds = new Set((existingLinks ?? []).map((l: { question_id: string }) => l.question_id));
      const existingOrder = (existingLinks ?? []).length;

      // Não somar uma montagem nova sobre questões já vinculadas: isso
      // estouraria a composição configurada sem o professor perceber.
      const newSelected = selected.filter((q) => !existingIds.has(q.id));
      if (existingIds.size > 0 && newSelected.length > 0) {
        const { data: existingQuestions } = await supabase
          .from('questions')
          .select('question_type')
          .in('id', [...existingIds]);
        const existingCounts = countQuestionTypes(
          (existingQuestions ?? []) as { question_type: string }[],
          (q) => q.question_type,
        );
        const newCounts = countQuestionTypes(newSelected, (q) => q.question_type);
        const finalCounts = {
          objetiva: existingCounts.objetiva + newCounts.objetiva,
          discursiva: existingCounts.discursiva + newCounts.discursiva,
        };
        const configured = countQuestionTypes(sortedQuestionItems, (i) => i.type);
        if (
          finalCounts.objetiva !== configured.objetiva ||
          finalCounts.discursiva !== configured.discursiva
        ) {
          throw new Error(
            `Esta avaliação já tem ${formatTypeCounts(existingCounts)} salva(s). ` +
              `Vincular esta seleção deixaria ${formatTypeCounts(finalCounts)}, ` +
              `mas o configurado é ${formatTypeCounts(configured)}. ` +
              'Nada foi vinculado. Corrija pela tela de questões, excluindo o excesso e complementando o tipo que falta.',
          );
        }
      }

      let saved = 0;
      let orderIdx = existingOrder;

      for (let i = 0; i < selected.length; i++) {
        const q = selected[i];
        setSaveProgress({ current: i, total: selected.length });

        const item = sortedQuestionItems[i];
        const scoreNum = parseFloat(item?.score ?? '1') || 1;

        if (existingIds.has(q.id)) {
          continue;
        }

        const { error: linkError } = await supabase.from('exam_questions').insert({
          exam_id: examId,
          question_id: q.id,
          score: scoreNum,
          order_index: orderIdx,
        });
        if (linkError && !linkError.message.includes('duplicate')) {
          throw new Error(`Questão ${i + 1}: ${linkError.message}`);
        }

        if (q.question_type === 'objetiva' && q.answer_key) {
          const { data: existingKey } = await supabase
            .from('answer_keys')
            .select('id')
            .eq('exam_id', examId)
            .eq('question_id', q.id)
            .maybeSingle();

          if (!existingKey) {
            await supabase.from('answer_keys').insert({
              exam_id: examId,
              question_id: q.id,
              correct_label: q.answer_key.correct_label,
            });
          }
        } else if (q.question_type === 'discursiva' && q.answer_key) {
          const { data: existingKey } = await supabase
            .from('answer_keys')
            .select('id')
            .eq('exam_id', examId)
            .eq('question_id', q.id)
            .maybeSingle();

          if (!existingKey) {
            await supabase.from('answer_keys').insert({
              exam_id: examId,
              question_id: q.id,
              expected_answer: q.answer_key.expected_answer,
              correction_criteria: q.answer_key.correction_criteria,
            });
          }
        }

        await supabase
          .from('questions')
          .update({ usage_count: q.usage_count + 1 })
          .eq('id', q.id);

        orderIdx++;
        saved++;
      }

      // METODOLOGIA gravada: renumera todos os vínculos (só UPDATE de
      // order_index) para objetivas → discursivas, mesmo que já houvesse
      // discursivas salvas antes desta montagem.
      await renumberExamQuestionsByMethodology(examId);

      // Vincular de novo não "desentrega" a avaliação.
      const { data: examRow } = await supabase
        .from('exams')
        .select('status')
        .eq('id', examId)
        .maybeSingle();
      const currentStatus = (examRow as { status?: string } | null)?.status;
      if (currentStatus !== 'entregue' && currentStatus !== 'corrigida') {
        await supabase.from('exams').update({ status: 'aplicada' }).eq('id', examId);
      }
      setSavedCount(saved);
      setSaveProgress({ current: selected.length, total: selected.length });
      setSuccess(`${saved} questão(oes) vinculada(s) à avaliação com sucesso!`);
      setSaved(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao salvar';
      setError(msg);
    } finally {
      setSaving(false);
      setSaveProgress(null);
    }
  };

  const handleRemove = (idx: number) => {
    setSelected((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleReplace = (idx: number, question: BankQuestion) => {
    setSelected((prev) => prev.map((q, i) => (i === idx ? question : q)));
    setReplaceIdx(null);
    setShowPicker(false);
  };

  const filteredBankForPicker = useMemo(() => {
    if (!showPicker || replaceIdx === null) return [];
    const item = sortedQuestionItems[replaceIdx];
    return bankQuestions.filter((q) => {
      if (item && q.question_type !== item.type) return false;
      if (pickerType && q.question_type !== pickerType) return false;
      if (pickerDifficulty && q.difficulty !== pickerDifficulty) return false;
      if (pickerFilter) {
        const lower = pickerFilter.toLowerCase();
        if (!q.content.toLowerCase().includes(lower)) return false;
      }
      if (selected.some((s) => s.id === q.id)) return false;
      return true;
    });
  }, [showPicker, replaceIdx, bankQuestions, sortedQuestionItems, pickerType, pickerDifficulty, pickerFilter, selected]);

  const totalScore = useMemo(() => {
    return selected.reduce((sum, _, i) => {
      const item = sortedQuestionItems[i];
      return sum + (parseFloat(item?.score ?? '0') || 0);
    }, 0);
  }, [selected, sortedQuestionItems]);

  const configMaxScore = useMemo(() => {
    return questionItems.reduce((sum, q) => sum + (parseFloat(q.score) || 0), 0);
  }, [questionItems]);

  const scoreMatches = Math.abs(totalScore - configMaxScore) < 0.001;
  const configuredCounts = countQuestionTypes(sortedQuestionItems, (i) => i.type);
  const selectedCounts = countQuestionTypes(selected, (q) => q.question_type);
  const compositionMatches =
    selectedCounts.objetiva === configuredCounts.objetiva &&
    selectedCounts.discursiva === configuredCounts.discursiva;
  const allMatched = selected.length === sortedQuestionItems.length && compositionMatches;
  const hasUnauthorizedMismatches = unmatched.length > 0 && !relaxationAuthorized;
  const canSave = allMatched && scoreMatches && !hasUnauthorizedMismatches;
  const hasAssembled = selected.length > 0 || unmatched.length > 0;

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 size={28} className="animate-spin text-teal-600" />
      </div>
    );
  }

  if (saved) {
    return (
      <div className="space-y-6 animate-fade-in">
        <div className="card p-8 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-green-100">
            <CheckCircle2 size={36} className="text-green-600" />
          </div>
          <h2 className="mt-4 font-display text-xl font-bold text-navy-900">
            {delivered ? 'Avaliação entregue' : 'Montagem concluída com sucesso'}
          </h2>
          <p className="mt-2 text-sm text-navy-500">
            {savedCount} questão(ões) vinculada(s) à avaliação <strong>{examName}</strong>.
            O gabarito foi registrado e o status da prova foi atualizado.
            {delivered && (
              <>
                {' '}A avaliação foi <strong>entregue</strong> e já pode ser aplicada à turma.
              </>
            )}
          </p>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
            {!delivered ? (
              <button
                type="button"
                onClick={handleDeliver}
                disabled={delivering}
                className="btn-primary"
              >
                {delivering ? (
                  <Loader2 size={18} className="animate-spin" />
                ) : (
                  <CheckCircle2 size={18} />
                )}
                Entregar avaliação
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onComplete?.()}
                className="btn-primary"
              >
                <CheckCircle2 size={18} />
                Concluir e voltar para avaliações
              </button>
            )}
            <button
              type="button"
              onClick={() => { setSaved(false); setSuccess(null); setSelected([]); setUnmatched([]); }}
              className="btn-secondary"
            >
              <RefreshCw size={18} />
              Montar nova seleção
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-blue-700 text-white shadow-sm">
            <Layers size={24} />
          </div>
          <div>
            <h2 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">
              Montar avaliação do Banco de questões
            </h2>
            <p className="text-sm text-navy-500">
              {examName} — {disciplineName} — {questionItems.length} questão(ões) configurada(s).
              Na prova, as objetivas vêm primeiro e as discursivas no final.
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
      {success && (
        <div className="flex items-start gap-2.5 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-700">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {bankQuestions.length === 0 ? (
        <div className="card p-12 text-center">
          <BookOpen size={40} className="mx-auto text-navy-200" />
          <p className="mt-3 text-sm text-navy-500">
            Nenhuma questão encontrada no banco para a disciplina <strong>{disciplineName}</strong>.
            Gere questões com IA primeiro para popular o banco.
          </p>
        </div>
      ) : (
        <>
          {/* Availability Report */}
          <div className="card p-5">
            <div className="flex items-center gap-2 mb-4">
              <FileText size={18} className="text-navy-500" />
              <h3 className="font-display text-base font-semibold text-navy-900">
                Relatório de disponibilidade
              </h3>
            </div>
            <p className="mb-4 text-sm text-navy-500">
              Verificação prévia da quantidade de questões no banco versus o solicitado na configuração,
              por tipo e dificuldade{contents.length > 0 ? `, considerando os conteúdos: ${contents.join(', ')}` : ''}.
            </p>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-navy-100 text-left text-xs uppercase tracking-wide text-navy-400">
                    <th className="pb-2 pr-4 font-semibold">Tipo</th>
                    <th className="pb-2 pr-4 font-semibold">Dificuldade</th>
                    <th className="pb-2 pr-4 text-center font-semibold">Necessário</th>
                    <th className="pb-2 pr-4 text-center font-semibold">Disponível</th>
                    <th className="pb-2 text-center font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const seen = new Set<string>();
                    const rows: React.ReactNode[] = [];
                    for (const item of sortedQuestionItems) {
                      const key = `${item.type}-${item.difficulty}`;
                      if (seen.has(key)) continue;
                      seen.add(key);
                      const s = availabilityReport.shortages.find(
                        (sh) => sh.type === item.type && sh.difficulty === item.difficulty,
                      );
                      const needed = s?.needed ?? sortedQuestionItems.filter(
                        (i) => i.type === item.type && i.difficulty === item.difficulty,
                      ).length;
                      const available = s?.available ?? needed;
                      const isShortage = !!s;
                      rows.push(
                        <tr key={key} className="border-b border-navy-50">
                          <td className="py-2.5 pr-4">
                            <span className={`badge ${typeColors[item.type] ?? ''}`}>
                              {typeLabels[item.type] ?? item.type}
                            </span>
                          </td>
                          <td className="py-2.5 pr-4">
                            <span className={`badge ${difficultyColors[item.difficulty] ?? ''}`}>
                              {difficultyLabels[item.difficulty] ?? item.difficulty}
                            </span>
                          </td>
                          <td className="py-2.5 pr-4 text-center font-semibold text-navy-900">{needed}</td>
                          <td className="py-2.5 pr-4 text-center font-semibold text-navy-900">{available}</td>
                          <td className="py-2.5 text-center">
                            {isShortage ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
                                <AlertTriangle size={12} />
                                Faltam {s!.missing}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-md bg-green-50 px-2 py-0.5 text-xs font-medium text-green-700">
                                <CheckCircle size={12} />
                                OK
                              </span>
                            )}
                          </td>
                        </tr>,
                      );
                    }
                    return rows;
                  })()}
                </tbody>
              </table>
            </div>

            {availabilityReport.shortages.length > 0 && (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
                <div className="flex items-start gap-2 text-sm text-amber-700">
                  <AlertTriangle size={18} className="mt-0.5 shrink-0" />
                  <div>
                    <p className="font-semibold">
                      {availabilityReport.shortages.reduce((s, sh) => s + sh.missing, 0)} questão(ões) em falta
                    </p>
                    <p className="mt-1 text-xs">
                      A montagem automática não altera a dificuldade configurada. Escolha uma das opções abaixo para resolver.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Shortage Resolution */}
          {availabilityReport.shortages.length > 0 && !hasAssembled && (
            <div className="card border-amber-200 p-5">
              <h3 className="mb-1 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
                <AlertTriangle size={18} className="text-amber-600" />
                Resolver insuficiência de questões
              </h3>
              <p className="mb-4 text-sm text-navy-500">
                O banco não possui questões suficientes para todas as combinações de tipo e dificuldade.
                Escolha como proceder antes de montar a avaliação.
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {/* Option 1: Generate with IA */}
                <div className="rounded-xl border-2 border-navy-100 p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-600 text-white">
                      <Sparkles size={16} />
                    </div>
                    <p className="font-medium text-navy-900">Gerar com IA</p>
                  </div>
                  <p className="mb-3 text-xs text-navy-500">
                    Cria as questões faltantes com Gemini, Groq, OpenRouter ou NVIDIA NIM, salva no banco e remonta automaticamente.
                    A pontuação e dificuldade configuradas são preservadas.
                  </p>
                  <div className="mb-3 flex items-center gap-2">
                    <Cpu size={14} className="text-navy-400" />
                    <div className="inline-flex rounded-lg border border-navy-200 bg-white p-0.5">
                      <button
                        type="button"
                        onClick={() => setGenProvider('gemini')}
                        className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                          genProvider === 'gemini' ? 'bg-teal-600 text-white' : 'text-navy-500 hover:text-navy-700'
                        }`}
                      >
                        Gemini
                      </button>
                      <button
                        type="button"
                        onClick={() => setGenProvider('groq')}
                        className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                          genProvider === 'groq' ? 'bg-teal-600 text-white' : 'text-navy-500 hover:text-navy-700'
                        }`}
                      >
                        Groq
                      </button>
                      <button
                        type="button"
                        onClick={() => setGenProvider('openrouter')}
                        className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                          genProvider === 'openrouter' ? 'bg-teal-600 text-white' : 'text-navy-500 hover:text-navy-700'
                        }`}
                      >
                        OpenRouter
                      </button>
                      <button
                        type="button"
                        onClick={() => setGenProvider('nvidia')}
                        className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                          genProvider === 'nvidia' ? 'bg-teal-600 text-white' : 'text-navy-500 hover:text-navy-700'
                        }`}
                      >
                        NVIDIA NIM
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleGenerateMissing}
                    disabled={generatingMissing}
                    className="btn-primary w-full text-sm"
                  >
                    {generatingMissing ? (
                      <>
                        <Loader2 size={16} className="animate-spin" />
                        Gerando...
                      </>
                    ) : (
                      <>
                        <Sparkles size={16} />
                        Gerar {availabilityReport.shortages.reduce((s, sh) => s + sh.missing, 0)} questão(ões)
                      </>
                    )}
                  </button>
                </div>

                {/* Option 2: Authorize relaxation */}
                <div className="rounded-xl border-2 border-navy-100 p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white">
                      <Lock size={16} />
                    </div>
                    <p className="font-medium text-navy-900">Autorizar outras dificuldades</p>
                  </div>
                  <p className="mb-3 text-xs text-navy-500">
                    Permite que o sistema use questões de dificuldade diferente da configurada.
                    Você será informado de cada alteração e poderá revisar antes de salvar.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setRelaxationAuthorized(true);
                      handleRelaxedAssemble();
                    }}
                    disabled={assembling}
                    className="btn-secondary w-full text-sm"
                  >
                    <Shuffle size={16} />
                    Autorizar e montar
                  </button>
                </div>
              </div>

              {generatingMissing && genProgress && (
                <div className="mt-4 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3">
                  <div className="flex items-center gap-2 text-sm text-teal-700">
                    <Loader2 size={16} className="animate-spin" />
                    <span>Gerando questão {genProgress.current} de {genProgress.total}...</span>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-teal-100">
                    <div
                      className="h-full rounded-full bg-teal-600 transition-all duration-300"
                      style={{ width: `${genProgress.total > 0 ? Math.round((genProgress.current / genProgress.total) * 100) : 0}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Assembly Controls */}
          <div className="card p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-display text-base font-semibold text-navy-900">
                  Montagem automática
                </h3>
                <p className="mt-1 text-sm text-navy-500">
                  O sistema seleciona questões do banco que correspondem exatamente à disciplina,
                  conteúdos, tipo e dificuldade configurados. A dificuldade nunca é alterada sem autorização.
                </p>
              </div>
              <button type="button" onClick={autoAssemble} disabled={assembling || generatingMissing} className="btn-primary whitespace-nowrap">
                {assembling ? <Loader2 size={18} className="animate-spin" /> : <Shuffle size={18} />}
                Montar automaticamente
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div className="rounded-lg bg-navy-50 px-3 py-2">
                <span className="text-navy-400">No banco:</span>{' '}
                <span className="font-semibold text-navy-900">{bankQuestions.length}</span>
              </div>
              <div className="rounded-lg bg-navy-50 px-3 py-2">
                <span className="text-navy-400">Selecionadas:</span>{' '}
                <span className="font-semibold text-teal-700">{selected.length}</span>
                <span className="block text-xs text-navy-600">
                  Objetivas: {selectedCounts.objetiva} de {configuredCounts.objetiva} · Discursivas:{' '}
                  {selectedCounts.discursiva} de {configuredCounts.discursiva}
                </span>
              </div>
              <div className="rounded-lg bg-navy-50 px-3 py-2">
                <span className="text-navy-400">Sem match:</span>{' '}
                <span className={`font-semibold ${unmatched.length > 0 ? 'text-amber-600' : 'text-navy-900'}`}>
                  {unmatched.length}
                </span>
              </div>
              <div className="rounded-lg bg-navy-50 px-3 py-2">
                <span className="text-navy-400">Pontuação:</span>{' '}
                <span className={`font-semibold ${scoreMatches ? 'text-teal-700' : 'text-red-600'}`}>
                  {totalScore.toFixed(2)} / {configMaxScore.toFixed(2)}
                </span>
              </div>
            </div>
          </div>

          {/* Unmatched warnings */}
          {unmatched.length > 0 && (
            <div className={`card p-4 ${relaxationAuthorized ? 'border-blue-200 bg-blue-50/50' : 'border-amber-200 bg-amber-50/50'}`}>
              <h4 className="mb-2 flex items-center gap-2 text-sm font-semibold text-navy-900">
                {relaxationAuthorized ? (
                  <><CheckCircle2 size={16} className="text-blue-600" />
                  Dificuldades flexibilizadas com autorização ({unmatched.length})</>
                ) : (
                  <><AlertCircle size={16} className="text-amber-600" />
                  Questões sem correspondência exata ({unmatched.length})</>
                )}
              </h4>
              <ul className="space-y-1 text-xs text-navy-600">
                {unmatched.map((u, i) => (
                  <li key={i}>
                    Q{u.item.index} ({typeLabels[u.item.type]}, {difficultyLabels[u.item.difficulty]}): {u.reason}
                  </li>
                ))}
              </ul>
              {!relaxationAuthorized && (
                <p className="mt-2 text-xs font-medium text-amber-700">
                  A montagem não será concluída enquanto houver incompatibilidades não resolvidas.
                </p>
              )}
            </div>
          )}

          {/* Save blocked warning */}
          {hasAssembled && !canSave && !saving && (
            <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              <Lock size={18} className="mt-0.5 shrink-0" />
              <span>
                {!allMatched &&
                  `Composição selecionada: ${formatTypeCounts(selectedCounts)}; configurado: ${formatTypeCounts(configuredCounts)}. `}
                {!scoreMatches && `A pontuação total (${totalScore.toFixed(2)}) não corresponde à nota máxima (${configMaxScore.toFixed(2)}). `}
                {hasUnauthorizedMismatches && 'Há incompatibilidades de dificuldade não autorizadas. '}
                Resolva as pendências acima antes de salvar.
              </span>
            </div>
          )}

          {/* Selected questions */}
          {selected.length > 0 && (
            <>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <span className="text-sm text-navy-600">
                  Revise as questões selecionadas. Use "Substituir" para trocar por outra do banco.
                </span>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving || !canSave}
                  className="btn-primary"
                >
                  {saving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
                  {saving && saveProgress
                    ? `Vinculando ${saveProgress.current}/${saveProgress.total}...`
                    : `Confirmar e vincular ${selected.length} questão(ões)`}
                </button>
              </div>

              {saving && saveProgress && (
                <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-3">
                  <div className="flex items-center gap-2 text-sm text-teal-700">
                    <Loader2 size={16} className="animate-spin" />
                    <span>Vinculando questão {saveProgress.current} de {saveProgress.total}...</span>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-teal-100">
                    <div
                      className="h-full rounded-full bg-teal-600 transition-all duration-300"
                      style={{ width: `${saveProgress.total > 0 ? Math.round((saveProgress.current / saveProgress.total) * 100) : 0}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="space-y-3">
                {selected.map((q, idx) => {
                  const item = sortedQuestionItems[idx];
                  const isExpanded = expandedId === q.id;
                  const score = parseFloat(item?.score ?? '0') || 0;
                  const difficultyMismatch = item && q.difficulty !== item.difficulty;
                  return (
                    <div key={`${q.id}-${idx}`} className="card overflow-hidden">
                      <div
                        className="flex cursor-pointer items-start justify-between gap-4 p-4 transition-colors hover:bg-navy-50/50"
                        onClick={() => setExpandedId(isExpanded ? null : q.id)}
                      >
                        <div className="flex flex-1 items-start gap-3">
                          <div className="flex-1">
                            <div className="mb-2 flex flex-wrap items-center gap-2">
                              <span className="badge bg-navy-900 text-white">Q{item?.index ?? idx + 1}</span>
                              <span className={`badge ${typeColors[q.question_type] ?? ''}`}>
                                {q.question_type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                              </span>
                              <span className={`badge ${difficultyColors[q.difficulty] ?? ''}`}>
                                {difficultyLabels[q.difficulty] ?? q.difficulty}
                              </span>
                              {difficultyMismatch && (
                                <span className="badge bg-blue-50 text-blue-700" title={`Configurado: ${difficultyLabels[item.difficulty]}`}>
                                  Config: {difficultyLabels[item.difficulty]}
                                </span>
                              )}
                              <span className="badge bg-amber-50 text-amber-700">
                                {score.toFixed(2)} pts
                              </span>
                              {q.usage_count > 0 && (
                                <span className="badge bg-navy-100 text-navy-600">
                                  Usada {q.usage_count}x
                                </span>
                              )}
                            </div>
                            <p className={`text-sm text-navy-800 ${isExpanded ? '' : 'line-clamp-2'}`}>
                              {q.content}
                            </p>
                            {!isExpanded && q.question_type === 'objetiva' && q.alternatives && (
                              <p className="mt-1 text-xs text-navy-400">
                                {q.alternatives.length} alternativas — gabarito: {q.answer_key?.correct_label ?? '?'}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); setReplaceIdx(idx); setShowPicker(true); }}
                            className="rounded-lg p-2 text-navy-400 transition-colors hover:bg-blue-50 hover:text-blue-600"
                            title="Substituir questão"
                          >
                            <RefreshCw size={16} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleRemove(idx); }}
                            className="rounded-lg p-2 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                            title="Remover da seleção"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="border-t border-navy-100 bg-navy-50/30 p-4">
                          {q.question_type === 'objetiva' && q.alternatives && q.alternatives.length > 0 && (
                            <div className="space-y-1.5">
                              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-navy-500">Alternativas</h4>
                              {q.alternatives.map((alt) => (
                                <div
                                  key={alt.id}
                                  className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${
                                    alt.is_correct ? 'bg-teal-50 text-teal-800 font-medium' : 'bg-white text-navy-700'
                                  }`}
                                >
                                  <span className="font-semibold">{alt.label})</span>
                                  <span className="flex-1">{alt.text}</span>
                                  {alt.is_correct && <CheckCircle size={16} className="ml-auto shrink-0 text-teal-600" />}
                                </div>
                              ))}
                              {q.alternatives.some((a) => a.is_correct && a.justification) && (
                                <div className="mt-2 rounded-lg border border-teal-100 bg-teal-50/50 px-3 py-2 text-xs text-teal-700">
                                  <strong>Justificativa:</strong>{' '}
                                  {q.alternatives.find((a) => a.is_correct)?.justification}
                                </div>
                              )}
                            </div>
                          )}
                          {q.question_type === 'discursiva' && q.answer_key && (
                            <div className="space-y-3">
                              {q.answer_key.expected_answer && (
                                <div>
                                  <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-navy-500">Resposta esperada</h4>
                                  <div className="rounded-lg border border-navy-100 bg-white px-3 py-2 text-sm text-navy-700">
                                    {q.answer_key.expected_answer}
                                  </div>
                                </div>
                              )}
                              {q.answer_key.correction_criteria && (
                                <div>
                                  <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-navy-500">Critérios de correção</h4>
                                  <div className="rounded-lg border border-navy-100 bg-white px-3 py-2 text-sm text-navy-700">
                                    {q.answer_key.correction_criteria}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* Replace Picker Modal */}
          {showPicker && replaceIdx !== null && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-900/40 p-4">
              <div className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-xl bg-white shadow-2xl">
                <div className="flex items-center justify-between border-b border-navy-100 px-5 py-3">
                  <h3 className="font-display text-base font-semibold text-navy-900">
                    Substituir questão {sortedQuestionItems[replaceIdx]?.index}
                  </h3>
                  <button
                    type="button"
                    onClick={() => { setShowPicker(false); setReplaceIdx(null); }}
                    className="rounded-lg p-1.5 text-navy-400 hover:bg-navy-50"
                  >
                    <X size={20} />
                  </button>
                </div>

                <div className="border-b border-navy-100 px-5 py-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <div className="relative flex-1">
                      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-navy-300" />
                      <input
                        value={pickerFilter}
                        onChange={(e) => setPickerFilter(e.target.value)}
                        className="input-field pl-9"
                        placeholder="Buscar por enunciado..."
                      />
                    </div>
                    <select value={pickerDifficulty} onChange={(e) => setPickerDifficulty(e.target.value)} className="input-field sm:w-40">
                      <option value="">Todas dificuldades</option>
                      <option value="facil">Fácil</option>
                      <option value="intermediaria">Média</option>
                      <option value="avancada">Difícil</option>
                    </select>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-3">
                  {filteredBankForPicker.length === 0 ? (
                    <p className="py-8 text-center text-sm text-navy-400">Nenhuma questão disponível.</p>
                  ) : (
                    <div className="space-y-2">
                      {filteredBankForPicker.map((q) => (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => handleReplace(replaceIdx, q)}
                          className="w-full rounded-lg border border-navy-100 p-3 text-left transition-colors hover:border-teal-300 hover:bg-teal-50/30"
                        >
                          <div className="mb-1 flex flex-wrap items-center gap-2">
                            <span className={`badge ${typeColors[q.question_type] ?? ''}`}>
                              {q.question_type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                            </span>
                            <span className={`badge ${difficultyColors[q.difficulty] ?? ''}`}>
                              {difficultyLabels[q.difficulty] ?? q.difficulty}
                            </span>
                            {q.usage_count > 0 && (
                              <span className="badge bg-navy-100 text-navy-600">Usada {q.usage_count}x</span>
                            )}
                          </div>
                          <p className="line-clamp-2 text-sm text-navy-700">{q.content}</p>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
