import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { supabase } from '@/lib/supabase';
import {
  Settings2,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ArrowLeft,
  Save,
  Plus,
  Trash2,
  BookOpen,
  ListChecks,
  WandSparkles,
  Sparkles,
  Layers,
} from 'lucide-react';
import type { Exam, ExamConfig, Discipline, QuestionItem } from '@/types/database';
import type { NavKey } from '@/components/Sidebar';
import { QuestionGenerationPanel } from '@/components/QuestionGenerationPanel';
import { QuestionBankAssembly } from '@/components/QuestionBankAssembly';
import { CreationSteps } from '@/components/CreationSteps';
import { CompositionSuggestions } from '@/components/CompositionSuggestions';
import { sortQuestionsByMethodology } from '@/lib/question-order';
import {
  applyExamQuestionScoreSync,
  prepareExamQuestionScoreSync,
} from '@/lib/exam-question-scores';
import {
  blockTotals,
  compositionSuggestions,
  DEFAULT_DISCURSIVE_PERCENT,
  discursiveScoresForObjectiveTotal,
  discursiveTotalForObjectiveTotal,
  formatPoints,
  isIntegerScore,
  objectiveTotalForDiscursiveTotal,
  parseIntegerScoreInput,
  splitIntegerTotal,
  suggestedDiscursiveValue,
  suggestedObjectiveValue,
  type CompositionSuggestion,
  type DiscursivePercent,
} from '@/lib/score-distribution';

type Props = {
  examId: string;
  onNavigate: (key: NavKey) => void;
  onBackToIdentification: (id: string) => void;
};

const difficultyLabels: Record<string, string> = {
  facil: 'Fácil',
  intermediaria: 'Média',
  avancada: 'Difícil',
};

/** METODOLOGIA: objetivas primeiro, discursivas depois, renumerando 1..N. */
function normalizeQuestionItems(items: QuestionItem[]): QuestionItem[] {
  return sortQuestionsByMethodology(items, (i) => i.type, (i) => i.index).map(
    (item, position) => ({ ...item, index: position + 1 }),
  );
}

/**
 * Os campos "quantidade de objetivas/discursivas" são a fonte da verdade.
 *
 * Antes, a tabela question_items podia ficar divergente deles quando o total
 * continuava igual (ex.: campos 20 + 6, tabela antiga 23 + 3). A validação
 * só conferia o total e o painel complementava pela tabela: com 13 objetivas
 * e 3 discursivas na prova, ele pedia 10 objetivas e nenhuma discursiva.
 * Ao carregar uma configuração antiga divergente, reconstruímos a tabela na
 * composição dos campos, preservando valor/dificuldade dos itens existentes
 * de cada tipo. Nenhuma questão salva é tocada.
 */
function reconcileQuestionItems(
  items: QuestionItem[],
  numObjective: number,
  numDiscursive: number,
  scoreObjective: number,
  scoreDiscursive: number,
): QuestionItem[] {
  const sorted = sortQuestionsByMethodology(items, (i) => i.type, (i) => i.index);
  const byType: Record<QuestionItem['type'], QuestionItem[]> = {
    objetiva: sorted.filter((i) => i.type === 'objetiva'),
    discursiva: sorted.filter((i) => i.type === 'discursiva'),
  };
  const build = (type: QuestionItem['type'], count: number): QuestionItem[] => {
    const existing = byType[type];
    const fallbackScore = type === 'objetiva' ? scoreObjective : scoreDiscursive;
    return Array.from({ length: Math.max(0, count) }, (_, position) => {
      const previous = existing[position] ?? existing[existing.length - 1];
      return {
        index: position + 1,
        type,
        score: previous?.score ?? String(fallbackScore || 1),
        difficulty: previous?.difficulty ?? 'intermediaria',
      };
    });
  };
  return normalizeQuestionItems([
    ...build('objetiva', numObjective),
    ...build('discursiva', numDiscursive),
  ]);
}

export function ExamConfigPage({ examId, onNavigate, onBackToIdentification }: Props) {
  const [exam, setExam] = useState<Exam | null>(null);
  const [discipline, setDiscipline] = useState<Discipline | null>(null);
  const [existingConfig, setExistingConfig] = useState<ExamConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const [form, setForm] = useState({
    num_objective: '0',
    num_discursive: '0',
    score_objective: '1.00',
    score_discursive: '1.00',
    num_easy: '0',
    num_medium: '0',
    num_hard: '0',
    contents: [] as string[],
  });
  const [questionItems, setQuestionItems] = useState<QuestionItem[]>([]);
  const [newContent, setNewContent] = useState('');
  const [showGeneration, setShowGeneration] = useState(false);
  const [genMode, setGenMode] = useState<'ia' | 'banco'>('ia');
  // Se o professor preencheu o valor da objetiva em lote, ele vale ao gerar a tabela.
  const [scoreObjTouched, setScoreObjTouched] = useState(false);
  // Regra geral: discursivas 60% (padrão novo) ou 50% (alternativa).
  // Avaliação existente abre no percentual que ela já usa (ver loadData).
  const [discursivePercent, setDiscursivePercent] =
    useState<DiscursivePercent>(DEFAULT_DISCURSIVE_PERCENT);
  // Nota total editável também nesta tela (selecionar ou inserir).
  const [maxScoreInput, setMaxScoreInput] = useState('');
  // Aviso quando ele tenta digitar valor quebrado (não aceitamos).
  const [valueNotice, setValueNotice] = useState<string | null>(null);

  useEffect(() => {
    async function loadData() {
      const { data: examData, error: examError } = await supabase
        .from('exams')
        .select('*')
        .eq('id', examId)
        .maybeSingle();

      if (examError || !examData) {
        setError('Avaliação não encontrada.');
        setLoading(false);
        return;
      }

      const examRecord = examData as Exam;
      setExam({ ...examRecord, max_score: Number(examRecord.max_score) });
      setMaxScoreInput(String(Math.round(Number(examRecord.max_score) || 0)));

      if (examRecord.discipline_id) {
        const { data: discData } = await supabase
          .from('disciplines')
          .select('*')
          .eq('id', examRecord.discipline_id)
          .maybeSingle();
        if (discData) setDiscipline(discData as Discipline);
      }

      const { data: configData } = await supabase
        .from('exam_configs')
        .select('*')
        .eq('exam_id', examId)
        .maybeSingle();

      if (configData) {
        const cfg = configData as ExamConfig;
        setExistingConfig({
          ...cfg,
          score_objective: Number(cfg.score_objective),
          score_discursive: Number(cfg.score_discursive),
          question_score: Number(cfg.question_score),
          num_objective: Number(cfg.num_objective),
          num_discursive: Number(cfg.num_discursive),
          num_easy: Number(cfg.num_easy),
          num_medium: Number(cfg.num_medium),
          num_hard: Number(cfg.num_hard),
        });
        setForm({
          num_objective: String(cfg.num_objective ?? 0),
          num_discursive: String(cfg.num_discursive ?? 0),
          score_objective: String(Number(cfg.score_objective ?? cfg.question_score ?? 1.0)),
          score_discursive: String(Number(cfg.score_discursive ?? cfg.question_score ?? 1.0)),
          num_easy: String(cfg.num_easy ?? 0),
          num_medium: String(cfg.num_medium ?? 0),
          num_hard: String(cfg.num_hard ?? 0),
          contents: cfg.contents ?? [],
        });
        // Percentual já usado nesta avaliação (não quebra o que existe):
        // se as discursivas somam ~50% da nota, abre em 50%; ~60%, em 60%.
        {
          const items = Array.isArray(cfg.question_items) ? (cfg.question_items as QuestionItem[]) : [];
          const sumType = (type: string) =>
            items.filter((q) => q.type === type).reduce((s, q) => s + (parseFloat(q.score) || 0), 0);
          let disTotal = sumType('discursiva');
          let objTotal = sumType('objetiva');
          if (disTotal === 0 || objTotal === 0) {
            objTotal =
              Number(cfg.num_objective ?? 0) *
              Number(cfg.score_objective ?? cfg.question_score ?? 0);
            disTotal =
              Number(cfg.num_discursive ?? 0) *
              Number(cfg.score_discursive ?? cfg.question_score ?? 0);
          }
          if (disTotal > 0 && objTotal > 0) {
            const ratio = disTotal / (disTotal + objTotal);
            setDiscursivePercent(Math.abs(ratio - 0.6) <= Math.abs(ratio - 0.5) ? 60 : 50);
          }
        }
        if (cfg.question_items && Array.isArray(cfg.question_items) && cfg.question_items.length > 0) {
          setQuestionItems(
            reconcileQuestionItems(
              (cfg.question_items as QuestionItem[]).map((q) => ({
                ...q,
                score: String(q.score),
              })),
              Number(cfg.num_objective ?? 0),
              Number(cfg.num_discursive ?? 0),
              Number(cfg.score_objective ?? cfg.question_score ?? 1),
              Number(cfg.score_discursive ?? cfg.question_score ?? 1),
            ),
          );
        }
      }

      // Composição escolhida na criação (Opção A/B) e ainda sem
      // configuração salva: aplica quantidades, valores e tabela.
      if (!configData) {
        try {
          const raw = localStorage.getItem(`odonto_composicao_sugerida_${examId}`);
          if (raw) {
            const s = JSON.parse(raw) as CompositionSuggestion;
            if (s.total === Math.round(Number(examRecord.max_score) || 0)) {
              const totalQ = s.numObjective + s.numDiscursive;
              const easy = Math.round(totalQ / 3);
              const hard = Math.round(totalQ / 3);
              setDiscursivePercent(60);
              setScoreObjTouched(true);
              setForm((prev) => ({
                ...prev,
                num_objective: String(s.numObjective),
                num_discursive: String(s.numDiscursive),
                score_objective: String(s.objectiveValue),
                score_discursive: String(s.discursiveValue),
                num_easy: String(easy),
                num_medium: String(totalQ - easy - hard),
                num_hard: String(hard),
              }));
              setQuestionItems([
                ...s.objectiveScores.map((score, i) => ({
                  index: i + 1,
                  type: 'objetiva' as const,
                  score,
                  difficulty: assignDifficulty(i, easy, totalQ - easy - hard, hard),
                })),
                ...s.discursiveScores.map((score, i) => ({
                  index: s.numObjective + i + 1,
                  type: 'discursiva' as const,
                  score,
                  difficulty: assignDifficulty(
                    s.numObjective + i,
                    easy,
                    totalQ - easy - hard,
                    hard,
                  ),
                })),
              ]);
            }
            localStorage.removeItem(`odonto_composicao_sugerida_${examId}`);
          }
        } catch {
          // Sem composição guardada: segue o fluxo normal.
        }
      }

      setLoading(false);
    }
    loadData();
  }, [examId]);

  function addContent() {
    const value = newContent.trim();
    if (value && !form.contents.includes(value)) {
      setForm({ ...form, contents: [...form.contents, value] });
      setNewContent('');
    }
  }

  function removeContent(content: string) {
    setForm({ ...form, contents: form.contents.filter((c) => c !== content) });
  }

  const numObj = parseInt(form.num_objective, 10) || 0;
  const numDis = parseInt(form.num_discursive, 10) || 0;
  const totalQuestions = numObj + numDis;

  const scoreObj = parseFloat(form.score_objective) || 0;
  const scoreDis = parseFloat(form.score_discursive) || 0;

  const savedMaxScore =
    typeof exam?.max_score === 'number' ? exam.max_score : Number(exam?.max_score) || 10;
  // Nota total aberta: o campo editável manda; vazio/inválido volta ao salvo.
  const parsedMaxScore = parseIntegerScoreInput(maxScoreInput);
  const maxScore = parsedMaxScore && parsedMaxScore > 0 ? parsedMaxScore : Math.round(savedMaxScore);
  const maxScoreLimit = savedMaxScore > 6000 ? 10000 : 6000;

  const numEasy = parseInt(form.num_easy, 10) || 0;
  const numMedium = parseInt(form.num_medium, 10) || 0;
  const numHard = parseInt(form.num_hard, 10) || 0;

  /**
   * REGRA GERAL DE VALORES (2026-12-12): objetivas = 40% e discursivas
   * = 60% da nota total (50/50 é alternativa secundária). Todos os
   * valores são INTEIROS — divisão não exata distribui +1 ponto nas
   * primeiras questões do bloco, somando exatamente o total.
   * O professor pode selecionar ou inserir: nota total, valor de cada
   * objetiva e valor de cada discursiva; o app recalcula os totais.
   */
  const hasBothTypes = numObj > 0 && numDis > 0;
  const objectivePercent = 100 - discursivePercent;
  const tableObjectiveItems = questionItems.filter((q) => q.type === 'objetiva');
  const tableDiscursiveItems = questionItems.filter((q) => q.type === 'discursiva');
  const tableMatchesComposition =
    questionItems.length === totalQuestions &&
    tableObjectiveItems.length === numObj &&
    tableDiscursiveItems.length === numDis;
  const sumScores = (items: QuestionItem[]) =>
    items.reduce((sum, q) => sum + (parseFloat(q.score) || 0), 0);
  const blocks = blockTotals(maxScore, discursivePercent);
  const suggestedObjValue = suggestedObjectiveValue(maxScore, numObj, discursivePercent);
  const suggestedDisValue = suggestedDiscursiveValue(maxScore, numDis, discursivePercent);
  // Prova nova e valor da objetiva ainda não atribuído: o planejamento já
  // mostra os totais dos blocos que fecham a nota total na proporção.
  const usingSuggestedObjectiveValue = hasBothTypes && !scoreObjTouched && !existingConfig;
  const batchObjectiveValue = usingSuggestedObjectiveValue ? suggestedObjValue : scoreObj;
  const objectiveTotal = tableMatchesComposition
    ? sumScores(tableObjectiveItems)
    : usingSuggestedObjectiveValue
      ? blocks.objectiveTotal
      : numObj * scoreObj;
  // Sem tabela, o total planejado das discursivas segue a proporção.
  const discursiveTotal = tableMatchesComposition
    ? sumScores(tableDiscursiveItems)
    : hasBothTypes
      ? discursiveTotalForObjectiveTotal(objectiveTotal, discursivePercent)
      : numDis * scoreDis;
  const plannedTotal = objectiveTotal + discursiveTotal;
  const expectedDiscursiveScores = discursiveScoresForObjectiveTotal(
    objectiveTotal,
    numDis,
    discursivePercent,
  );
  const discursiveBaseValue = parseFloat(expectedDiscursiveScores[0] ?? '0') || 0;
  const discursiveLastValue =
    parseFloat(expectedDiscursiveScores[expectedDiscursiveScores.length - 1] ?? '0') || 0;
  const discursiveValuesDifferByOne =
    expectedDiscursiveScores.length > 0 &&
    new Set(expectedDiscursiveScores).size > 1;
  // Divisão igual = valores da tabela batem com a divisão inteira do
  // total delas. Edição manual fora disso é avisada, não bloqueada.
  const equalDiscursiveSplit = splitIntegerTotal(Math.round(discursiveTotal), numDis);
  const discursiveDivisionUnequal =
    tableMatchesComposition &&
    hasBothTypes &&
    tableDiscursiveItems.some((q, i) => Math.round(parseFloat(q.score) || 0) !== Number(equalDiscursiveSplit[i] ?? 0));
  const percentMismatch =
    hasBothTypes &&
    Math.round(discursiveTotal) !== discursiveTotalForObjectiveTotal(objectiveTotal, discursivePercent);
  const maxScoreMismatch = hasBothTypes && Math.round(plannedTotal) !== maxScore;
  const objectiveValuesAllEqual = tableMatchesComposition
    ? tableObjectiveItems.every(
        (q) => Math.round(parseFloat(q.score) || 0) === Math.round(parseFloat(tableObjectiveItems[0]?.score ?? '0') || 0),
      )
    : true;
  const objectiveEachValue = tableMatchesComposition
    ? parseFloat(tableObjectiveItems[0]?.score ?? '0') || 0
    : batchObjectiveValue;
  const percentOfTotal = (part: number) =>
    plannedTotal > 0 ? Math.round((part / plannedTotal) * 1000) / 10 : 0;
  const formatPercent = (part: number) => {
    const pct = percentOfTotal(part);
    return `${pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
  };
  // Valores quebrados herdados de configuração antiga (ex.: 833,33).
  const hasFractionalValues = questionItems.some((q) => {
    const v = parseFloat(q.score);
    return Number.isFinite(v) && !Number.isInteger(v);
  });

  // Total computed from the per-question table when populated, otherwise planned (50/50)
  const totalScore = useMemo(() => {
    if (questionItems.length > 0) {
      return questionItems.reduce((sum, q) => {
        const s = parseFloat(q.score);
        return sum + (isNaN(s) ? 0 : s);
      }, 0);
    }
    return plannedTotal;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionItems, plannedTotal]);

  const scoreDifference = totalScore - maxScore;
  const scoreMatches = Math.round(scoreDifference) === 0;

  const difficultySum = numEasy + numMedium + numHard;
  const difficultyMatches = difficultySum === totalQuestions;

  // Per-question difficulty counts from table
  const tableDifficultyCounts = useMemo(() => {
    const counts = { facil: 0, intermediaria: 0, avancada: 0 };
    for (const q of questionItems) {
      if (q.difficulty in counts) counts[q.difficulty]++;
    }
    return counts;
  }, [questionItems]);

  /** Divide a nota total em valores INTEIROS iguais (resto de +1 nas primeiras). */
  function distributeScores(total: number, max: number): string[] {
    return splitIntegerTotal(Math.round(max), total);
  }

  /**
   * Aplica a proporção escolhida: o total das discursivas segue o total
   * das objetivas (50% → igual; 60% → 1,5×), dividido em valores
   * inteiros. Chamado quando um valor de objetiva muda ou o percentual
   * troca. Edição manual numa discursiva é mantida até a próxima
   * mudança numa objetiva/percentual.
   */
  function applyPercentRuleScores(
    items: QuestionItem[],
    percent: DiscursivePercent = discursivePercent,
  ): QuestionItem[] {
    const objItems = items.filter((q) => q.type === 'objetiva');
    const disCount = items.filter((q) => q.type === 'discursiva').length;
    if (objItems.length === 0 || disCount === 0) return items;
    const objTotal = objItems.reduce((sum, q) => sum + (parseFloat(q.score) || 0), 0);
    const scores = discursiveScoresForObjectiveTotal(objTotal, disCount, percent);
    let di = 0;
    return items.map((q) => (q.type === 'discursiva' ? { ...q, score: scores[di++] ?? q.score } : q));
  }

  /** Fecha a nota total na proporção: blocos inteiros dos dois tipos. */
  function distributeMaxScore(percent: DiscursivePercent = discursivePercent) {
    if (questionItems.length === 0) {
      // Sem tabela: só reflete os valores sugeridos nos campos em lote.
      setScoreObjTouched(true);
      setForm((prev) => ({
        ...prev,
        score_objective: String(suggestedObjectiveValue(maxScore, numObj, percent)),
        score_discursive: String(suggestedDiscursiveValue(maxScore, numDis, percent)),
      }));
      return;
    }
    if (!hasBothTypes) {
      const scores = distributeScores(questionItems.length, maxScore);
      setQuestionItems((prev) => prev.map((q, i) => ({ ...q, score: scores[i] ?? q.score })));
      return;
    }
    const { objectiveTotal: objBlock, discursiveTotal: disBlock } = blockTotals(maxScore, percent);
    const objScores = splitIntegerTotal(objBlock, numObj);
    const disScores = splitIntegerTotal(disBlock, numDis);
    let oi = 0;
    let di = 0;
    setScoreObjTouched(true);
    setForm((prev) => ({
      ...prev,
      score_objective: objScores[0] ?? prev.score_objective,
      score_discursive: disScores[0] ?? prev.score_discursive,
    }));
    setQuestionItems((prev) =>
      prev.map((q) =>
        q.type === 'objetiva'
          ? { ...q, score: objScores[oi++] ?? q.score }
          : { ...q, score: disScores[di++] ?? q.score },
      ),
    );
  }

  // Duas composições 40/60 com valores redondos para a nota total atual.
  const suggestions = compositionSuggestions(maxScore, 60);

  function isSuggestionApplied(s: CompositionSuggestion): boolean {
    return (
      discursivePercent === 60 &&
      numObj === s.numObjective &&
      numDis === s.numDiscursive &&
      Math.round(objectiveTotal) === s.objectiveTotal &&
      Math.round(discursiveTotal) === s.discursiveTotal
    );
  }

  /**
   * Toque numa composição sugerida: preenche quantidades e valores
   * (40/60, redondos, cravando na nota total) e monta a tabela.
   * Depois disso os valores continuam abertos para selecionar/inserir.
   */
  function applyComposition(s: CompositionSuggestion, index: number) {
    const totalQ = s.numObjective + s.numDiscursive;
    // Dificuldades: mantém a proporção atual; sem proporção, divide em terços.
    const oldTotal = numEasy + numMedium + numHard;
    let easy: number;
    let medium: number;
    let hard: number;
    if (oldTotal > 0) {
      easy = Math.round((numEasy / oldTotal) * totalQ);
      hard = Math.round((numHard / oldTotal) * totalQ);
      medium = totalQ - easy - hard;
      if (medium < 0) {
        medium = 0;
        easy = Math.min(easy, totalQ);
        hard = totalQ - easy;
      }
    } else {
      easy = Math.round(totalQ / 3);
      hard = Math.round(totalQ / 3);
      medium = totalQ - easy - hard;
    }
    setDiscursivePercent(60);
    setScoreObjTouched(true);
    setValueNotice(null);
    setFieldErrors({});
    setForm((prev) => ({
      ...prev,
      num_objective: String(s.numObjective),
      num_discursive: String(s.numDiscursive),
      score_objective: String(s.objectiveValue),
      score_discursive: String(s.discursiveValue),
      num_easy: String(easy),
      num_medium: String(medium),
      num_hard: String(hard),
    }));
    setQuestionItems([
      ...s.objectiveScores.map((score, i) => ({
        index: i + 1,
        type: 'objetiva' as const,
        score,
        difficulty: assignDifficulty(i, easy, medium, hard),
      })),
      ...s.discursiveScores.map((score, i) => ({
        index: s.numObjective + i + 1,
        type: 'discursiva' as const,
        score,
        difficulty: assignDifficulty(s.numObjective + i, easy, medium, hard),
      })),
    ]);
    setSuccess(
      `Opção ${index === 0 ? 'A' : 'B'} aplicada: ${s.numObjective} objetivas × ${formatPoints(s.objectiveValue)} + ${s.numDiscursive} discursivas × ${formatPoints(s.discursiveValue)} = ${formatPoints(s.total)}. Confira abaixo e salve.`,
    );
  }

  /** Troca 60% ⇄ 50% e recalcula os valores na hora. */
  function changeDiscursivePercent(percent: DiscursivePercent) {
    setDiscursivePercent(percent);
    setValueNotice(null);
    if (hasBothTypes && tableMatchesComposition) {
      // Mantém o total das objetivas e recalcula as discursivas; se o
      // total sair da nota máxima, o quadro avisa e oferece fechar.
      const next = applyPercentRuleScores(questionItems, percent);
      const dis = next.filter((q) => q.type === 'discursiva');
      setForm((prev) => ({ ...prev, score_discursive: dis[0]?.score ?? prev.score_discursive }));
      setQuestionItems(next);
    } else if (hasBothTypes) {
      setForm((prev) => ({
        ...prev,
        score_discursive: String(suggestedDiscursiveValue(maxScore, numDis, percent)),
      }));
    }
  }

  /** Aplica o valor sugerido de cada objetiva (fecha a nota total). */
  function applySuggestedObjectiveValue() {
    if (!hasBothTypes) return;
    const { objectiveTotal: objBlock } = blockTotals(maxScore, discursivePercent);
    const objScores = splitIntegerTotal(objBlock, numObj);
    setScoreObjTouched(true);
    setForm((prev) => ({
      ...prev,
      score_objective: objScores[0] ?? prev.score_objective,
      score_discursive:
        discursiveScoresForObjectiveTotal(objBlock, numDis, discursivePercent)[0] ??
        prev.score_discursive,
    }));
    setFieldErrors((prev) => ({ ...prev, score_objective: '', total_score: '' }));
    if (tableMatchesComposition) {
      let oi = 0;
      const withObjectives = questionItems.map((q) =>
        q.type === 'objetiva' ? { ...q, score: objScores[oi++] ?? q.score } : q,
      );
      setQuestionItems(applyPercentRuleScores(withObjectives));
    } else {
      generateQuestionItems(objScores);
    }
  }

  function generateQuestionItems(objectiveScoresOverride?: string[]) {
    const items: QuestionItem[] = [];
    // Prova mista: valor de cada objetiva = o que ele atribuiu (ou o
    // sugerido que fecha a nota total na proporção). Discursivas seguem
    // a proporção em valores inteiros. Um tipo só: divide a nota total.
    const objectiveAssigned = (scoreObjTouched || existingConfig !== null) && scoreObj > 0;
    const objectiveScores = hasBothTypes
      ? objectiveScoresOverride ??
        (objectiveAssigned
          ? Array.from({ length: numObj }, () => String(Math.round(scoreObj)))
          : splitIntegerTotal(blocks.objectiveTotal, numObj))
      : null;
    const equalScores = hasBothTypes ? null : distributeScores(numObj + numDis, maxScore);
    let globalIdx = 0;
    for (let i = 0; i < numObj; i++) {
      items.push({
        index: i + 1,
        type: 'objetiva',
        score: objectiveScores?.[i] ?? equalScores?.[globalIdx] ?? String(Math.round(scoreObj) || 0),
        difficulty: assignDifficulty(globalIdx, numEasy, numMedium, numHard),
      });
      globalIdx++;
    }
    for (let i = 0; i < numDis; i++) {
      items.push({
        index: numObj + i + 1,
        type: 'discursiva',
        score: hasBothTypes ? '' : (equalScores?.[globalIdx] ?? String(Math.round(scoreDis) || 0)),
        difficulty: assignDifficulty(globalIdx, numEasy, numMedium, numHard),
      });
      globalIdx++;
    }
    if (hasBothTypes && objectiveScores) {
      const objTotal = objectiveScores.reduce((sum, s) => sum + (parseFloat(s) || 0), 0);
      setForm((prev) => ({
        ...prev,
        score_objective: objectiveScores[0] ?? prev.score_objective,
        score_discursive:
          discursiveScoresForObjectiveTotal(objTotal, numDis, discursivePercent)[0] ??
          prev.score_discursive,
      }));
      setQuestionItems(applyPercentRuleScores(items));
    } else {
      setQuestionItems(items);
    }
  }

  function assignDifficulty(
    globalIndex: number,
    easy: number,
    medium: number,
    hard: number,
  ): 'facil' | 'intermediaria' | 'avancada' {
    if (globalIndex < easy) return 'facil';
    if (globalIndex < easy + medium) return 'intermediaria';
    if (globalIndex < easy + medium + hard) return 'avancada';
    return 'intermediaria';
  }

  /**
   * Campo de valor: só aceita número inteiro. Se ele digitar vírgula,
   * ponto decimal ou fração, o app avisa e mantém só os dígitos —
   * valor quebrado não entra em nenhum tipo de questão.
   */
  function sanitizeIntegerInput(raw: string): string {
    if (/[,.]/.test(raw) && !/^\d{1,3}(\.\d{3})+$/.test(raw.trim())) {
      setValueNotice('Valores quebrados não são aceitos: use só número inteiro de pontos.');
    } else {
      setValueNotice(null);
    }
    return raw.replace(/\D/g, '');
  }

  function updateQuestionItem(idx: number, field: keyof QuestionItem, value: string) {
    const clean = field === 'score' ? sanitizeIntegerInput(value) : value;
    const changed = questionItems.find((q) => q.index === idx);
    const next = questionItems.map((q) => (q.index === idx ? { ...q, [field]: clean } : q));
    if (field === 'score' && changed?.type === 'objetiva' && clean !== '') {
      // Proporção: o total das discursivas acompanha o das objetivas.
      setQuestionItems(applyPercentRuleScores(next));
    } else {
      setQuestionItems(next);
    }
  }

  /** Valor em lote das objetivas aplicado à tabela (recalcula discursivas). */
  function applyBatchToTable(value: number = scoreObj) {
    if (!isIntegerScore(value)) return;
    const next = questionItems.map((q) => ({
      ...q,
      score: q.type === 'objetiva' ? String(value) : q.score,
    }));
    const applied = applyPercentRuleScores(next);
    const dis = applied.filter((q) => q.type === 'discursiva');
    setForm((prev) => ({
      ...prev,
      score_objective: String(value),
      score_discursive: dis[0]?.score ?? prev.score_discursive,
    }));
    setQuestionItems(applied);
  }

  /**
   * Valor em lote das discursivas inserido por ele: o total delas manda
   * e as objetivas são recalculadas na proporção, em inteiros.
   */
  function applyDiscursiveBatchToTable(value: number) {
    if (!isIntegerScore(value) || numDis === 0) return;
    const disTotal = value * numDis;
    if (!hasBothTypes) {
      setForm((prev) => ({ ...prev, score_discursive: String(value) }));
      if (tableMatchesComposition) {
        setQuestionItems((prev) =>
          prev.map((q) => (q.type === 'discursiva' ? { ...q, score: String(value) } : q)),
        );
      }
      return;
    }
    const objTotal = objectiveTotalForDiscursiveTotal(disTotal, discursivePercent);
    const objScores = splitIntegerTotal(objTotal, numObj);
    setScoreObjTouched(true);
    setForm((prev) => ({
      ...prev,
      score_discursive: String(value),
      score_objective: objScores[0] ?? prev.score_objective,
    }));
    if (tableMatchesComposition) {
      let oi = 0;
      setQuestionItems((prev) =>
        prev.map((q) =>
          q.type === 'objetiva'
            ? { ...q, score: objScores[oi++] ?? q.score }
            : { ...q, score: String(value) },
        ),
      );
    }
  }

  function validate(): boolean {
    const errors: Record<string, string> = {};

    if (numObj < 0) errors.num_objective = 'Valor inválido.';
    if (numDis < 0) errors.num_discursive = 'Valor inválido.';
    if (totalQuestions === 0) errors.num_objective = 'Defina ao menos uma questão.';

    // Sem valores quebrados: nota total e valores por questão são inteiros.
    if (!parsedMaxScore || parsedMaxScore <= 0)
      errors.max_score = 'Informe a nota total em número inteiro de pontos.';
    else if (parsedMaxScore > maxScoreLimit)
      errors.max_score = `A nota total é de até ${formatPoints(maxScoreLimit)} pontos nesta avaliação.`;
    if (numObj > 0 && !usingSuggestedObjectiveValue && !isIntegerScore(scoreObj))
      errors.score_objective = 'Use um número inteiro de pontos (sem valor quebrado).';
    if (numDis > 0 && !hasBothTypes && !isIntegerScore(scoreDis))
      errors.score_discursive = 'Use um número inteiro de pontos (sem valor quebrado).';

    // Sem tabela, os valores são montados na hora de salvar, então a
    // checagem vale para a tabela. Na regra 50/50, se o total das
    // objetivas iguala o das discursivas (soma interna consistente), não
    // bloqueamos o salvamento só porque o total difere da nota máxima —
    // a tela avisa e sugere o valor que fecha; a decisão é do professor.
    const internalPercentConsistent = hasBothTypes && !percentMismatch;
    if (questionItems.length > 0 && !scoreMatches && !internalPercentConsistent) {
      errors.total_score = `A soma dos valores (${formatPoints(totalScore)}) deve ser igual à nota total (${formatPoints(maxScore)}). Diferença: ${scoreDifference > 0 ? '+' : ''}${formatPoints(scoreDifference)}. Use o botão de fechar a nota total para ajustar automaticamente.`;
    }

    if (totalQuestions > 0 && !difficultyMatches) {
      errors.difficulty = `A soma das dificuldades (${difficultySum}) deve ser igual ao total de questões (${totalQuestions}).`;
    }

    if (numEasy < 0 || numMedium < 0 || numHard < 0) {
      errors.num_easy = 'Valores de dificuldade não podem ser negativos.';
    }

    // Validate per-question scores if table is populated
    if (questionItems.length > 0) {
      for (const q of questionItems) {
        const s = parseFloat(q.score);
        if (!isIntegerScore(s)) {
          errors.question_items = `Questão ${q.index}: valor quebrado ou inválido. Todos os valores devem ser números inteiros — use o botão de fechar a nota total para converter.`;
          break;
        }
      }
      if (questionItems.length !== totalQuestions) {
        errors.question_items = `A tabela tem ${questionItems.length} questões mas o total definido é ${totalQuestions}. Clique em "Regenerar tabela de questões".`;
      } else {
        const tableObjective = questionItems.filter((q) => q.type === 'objetiva').length;
        const tableDiscursive = questionItems.filter((q) => q.type === 'discursiva').length;
        if (tableObjective !== numObj || tableDiscursive !== numDis) {
          errors.question_items =
            `A tabela está com ${tableObjective} objetiva(s) + ${tableDiscursive} discursiva(s), ` +
            `mas você definiu ${numObj} objetiva(s) + ${numDis} discursiva(s). ` +
            'Clique em "Regenerar tabela de questões" antes de salvar — senão o complementar gera os tipos errados.';
        }
      }
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!validate()) {
      setError('Corrija os campos destacados antes de salvar.');
      return;
    }

    setSubmitting(true);

    const itemsToSave: QuestionItem[] =
      questionItems.length > 0
        ? normalizeQuestionItems(questionItems.map((q) => ({ ...q, score: q.score })))
        : (() => {
            // Sem tabela: monta os itens já na regra de valores. Prova
            // mista segue o percentual escolhido (regra geral 40/60) a partir do valor de cada objetiva (o que ele
            // atribuiu, ou o sugerido que fecha a nota máxima); prova de
            // um tipo só divide a nota máxima igualmente.
            const items: QuestionItem[] = [];
            const objectiveAssigned = (scoreObjTouched || existingConfig !== null) && scoreObj > 0;
            const objectiveScores = hasBothTypes
              ? objectiveAssigned
                ? Array.from({ length: numObj }, () => String(Math.round(scoreObj)))
                : splitIntegerTotal(blocks.objectiveTotal, numObj)
              : null;
            const equalScores = hasBothTypes ? null : distributeScores(numObj + numDis, maxScore);
            let globalIdx = 0;
            for (let i = 0; i < numObj; i++) {
              items.push({
                index: i + 1,
                type: 'objetiva',
                score: objectiveScores?.[i] ?? equalScores?.[globalIdx] ?? String(Math.round(scoreObj) || 0),
                difficulty: assignDifficulty(globalIdx, numEasy, numMedium, numHard),
              });
              globalIdx++;
            }
            for (let i = 0; i < numDis; i++) {
              items.push({
                index: numObj + i + 1,
                type: 'discursiva',
                score: hasBothTypes ? '' : (equalScores?.[globalIdx] ?? String(Math.round(scoreDis) || 0)),
                difficulty: assignDifficulty(globalIdx, numEasy, numMedium, numHard),
              });
              globalIdx++;
            }
            return hasBothTypes ? applyPercentRuleScores(items) : items;
          })();

    setQuestionItems(itemsToSave);

    // Valores em lote gravados refletem a tabela que está sendo salva
    // (média de cada tipo), não um campo que possa ter ficado para trás.
    const savedObjectiveItems = itemsToSave.filter((q) => q.type === 'objetiva');
    const savedDiscursiveItems = itemsToSave.filter((q) => q.type === 'discursiva');
    // Valor em lote gravado = valor da primeira questão do tipo (inteiro;
    // as demais podem diferir de 1 ponto na divisão exata do bloco).
    const firstScore = (items: QuestionItem[], fallback: number) =>
      items.length > 0 ? Math.round(parseFloat(items[0].score) || 0) : Math.round(fallback);
    const effectiveScoreObj = firstScore(savedObjectiveItems, scoreObj);
    const effectiveScoreDis = firstScore(savedDiscursiveItems, scoreDis);

    const payload = {
      exam_id: examId,
      num_objective: numObj,
      num_discursive: numDis,
      difficulty: 'mista',
      contents: form.contents.length > 0 ? form.contents : null,
      question_score: effectiveScoreObj,
      score_objective: effectiveScoreObj,
      score_discursive: effectiveScoreDis,
      num_easy: numEasy,
      num_medium: numMedium,
      num_hard: numHard,
      question_items: itemsToSave,
    };

    try {
      // Valida o mapeamento para as questões REAIS vinculadas antes de
      // gravar qualquer coisa: composição incompatível para aqui, com
      // o motivo, em vez de salvar configuração divergente das questões.
      const scoreSync = await prepareExamQuestionScoreSync(examId, itemsToSave);

      if (existingConfig) {
        const { error: updateError } = await supabase
          .from('exam_configs')
          .update(payload)
          .eq('id', existingConfig.id);
        if (updateError) throw new Error(updateError.message);
      } else {
        const { data: inserted, error: insertError } = await supabase
          .from('exam_configs')
          .insert(payload)
          .select('*')
          .maybeSingle();
        if (insertError) throw new Error(insertError.message);
        if (inserted) setExistingConfig(inserted as ExamConfig);
      }

      // Nota total aberta: grava se ele trocou nesta tela. Salvar a
      // configuração não "desentrega" avaliação entregue/aplicada.
      const examPatch: { max_score?: number; status?: string } = {};
      if (maxScore !== Math.round(savedMaxScore)) examPatch.max_score = maxScore;
      if (!exam || exam.status === 'rascunho' || exam.status === 'configurada')
        examPatch.status = 'configurada';
      if (Object.keys(examPatch).length > 0) {
        const { error: examError } = await supabase
          .from('exams')
          .update(examPatch)
          .eq('id', examId);
        if (examError) throw new Error(examError.message);
        if (examPatch.max_score) setExam((prev) => (prev ? { ...prev, max_score: maxScore } : prev));
      }

      // O valor ao lado de cada questão na prova/folha/gabarito vem de
      // exam_questions.score: regrava os vínculos com a distribuição
      // salva (ex.: objetivas 120, discursivas 600), sem tocar
      // enunciados, alternativas ou gabarito.
      const updatedLinks = await applyExamQuestionScoreSync(scoreSync);

      setSuccess(
        updatedLinks > 0
          ? `Configuração salva e valor atualizado ao lado de ${updatedLinks} questão(ões) vinculada(s).`
          : 'Configuração salva com sucesso!',
      );
      setShowGeneration(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Não foi possível salvar os valores: ${err.message}`
          : 'Não foi possível salvar os valores.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 size={28} className="animate-spin text-teal-600" />
      </div>
    );
  }

  if (!exam) {
    return (
      <div className="card p-8 text-center">
        <AlertCircle size={40} className="mx-auto text-red-400" />
        <p className="mt-3 text-sm text-red-600">{error ?? 'Avaliação não encontrada.'}</p>
        <button type="button" onClick={() => onNavigate('avaliacoes')} className="btn-secondary mt-4">
          Voltar para avaliações
        </button>
      </div>
    );
  }

  const errClass = (field: string) =>
    fieldErrors[field] ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : '';

  const tableExists = questionItems.length > 0;

  return (
    <div className="animate-fade-in lg:grid lg:grid-cols-[320px_minmax(0,1fr)] lg:items-start lg:gap-6">
      {/* Timeline fixa na coluna esquerda (guia) / compacta no topo no celular */}
      <CreationSteps
        current={showGeneration ? 3 : 2}
        onGoIdentification={() => onBackToIdentification(examId)}
        onGoConfig={() => setShowGeneration(false)}
        counters={{
          objective: numObj,
          discursive: numDis,
          maxScore,
          objectiveTotal: Math.round(objectiveTotal),
          discursiveTotal: Math.round(discursiveTotal),
          discursivePercent,
        }}
      />
      <div className="mt-6 min-w-0 space-y-6 lg:mt-0">

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <Settings2 size={24} />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">
              {showGeneration ? 'Questões da avaliação' : 'Configuração da prova'}
            </h1>
            <p className="text-sm text-navy-500">
              {exam.name}
              {discipline && ` — ${discipline.name}`}
            </p>
          </div>
        </div>

        <button type="button" onClick={() => onNavigate('avaliacoes')} className="btn-secondary">
          <ArrowLeft size={18} />
          Voltar para avaliações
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

      {!showGeneration && (
      <form onSubmit={handleSubmit} className="card p-6" noValidate>
        {/* Nota total aberta: selecionar ou inserir, sempre inteira */}
        <h2 className="mb-4 font-display text-lg font-semibold text-navy-900">
          Nota total da prova
          <span className="ml-2 text-sm font-normal text-navy-400">
            (selecione um valor ou insira o seu — só número inteiro)
          </span>
        </h2>
        <div className="flex flex-wrap items-start gap-3">
          <div className="w-44">
            <label className="label-field" htmlFor="max_score">
              Nota total (pontos)
            </label>
            <input
              id="max_score"
              type="text"
              inputMode="numeric"
              value={maxScoreInput}
              onChange={(e) => {
                setMaxScoreInput(sanitizeIntegerInput(e.target.value));
                setFieldErrors((prev) => ({ ...prev, max_score: '', total_score: '' }));
              }}
              className={`input-field text-lg font-bold ${errClass('max_score')}`}
            />
            {fieldErrors.max_score && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.max_score}</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2 pt-7">
            {[10, 100, 1000, 6000, 10000]
              .filter((v) => v <= maxScoreLimit)
              .map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => {
                    setMaxScoreInput(String(v));
                    setValueNotice(null);
                    setFieldErrors((prev) => ({ ...prev, max_score: '', total_score: '' }));
                  }}
                  className={`rounded-lg border-2 px-4 py-2 text-base font-semibold transition-colors ${
                    maxScore === v
                      ? 'border-teal-600 bg-teal-600 text-white'
                      : 'border-navy-200 bg-white text-navy-700 hover:border-teal-400'
                  }`}
                >
                  {formatPoints(v)}
                </button>
              ))}
          </div>
        </div>
        <p className="mt-2 text-sm text-navy-500">
          Ao salvar, a nota total escolhida aqui vale para a prova inteira. Os valores das
          questões são recalculados abaixo, sempre em números inteiros.
        </p>

        {/* Duas composições 40/60 com valores redondos para esta nota total */}
        <CompositionSuggestions
          maxScore={maxScore}
          suggestions={suggestions}
          isSelected={isSuggestionApplied}
          onSelect={applyComposition}
        />

        {/* Quantidade de questões */}
        <h2 className="mb-4 font-display text-lg font-semibold text-navy-900">
          Quantidade de questões
        </h2>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
          <div>
            <label className="label-field" htmlFor="num_objective">
              Questões objetivas (5 alternativas)
            </label>
            <input
              id="num_objective"
              type="number"
              min="0"
              value={form.num_objective}
              onChange={(e) => {
                setForm({ ...form, num_objective: e.target.value });
                setFieldErrors((p) => ({ ...p, num_objective: '' }));
              }}
              className={`input-field ${errClass('num_objective')}`}
            />
            {fieldErrors.num_objective && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.num_objective}</p>
            )}
          </div>

          <div>
            <label className="label-field" htmlFor="num_discursive">
              Questões discursivas
            </label>
            <input
              id="num_discursive"
              type="number"
              min="0"
              value={form.num_discursive}
              onChange={(e) => {
                setForm({ ...form, num_discursive: e.target.value });
                setFieldErrors((p) => ({ ...p, num_discursive: '' }));
              }}
              className={`input-field ${errClass('num_discursive')}`}
            />
            {fieldErrors.num_discursive && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.num_discursive}</p>
            )}
          </div>

          <div className="flex flex-col justify-end">
            <label className="label-field">Total de questões</label>
            <div className="flex h-[42px] items-center rounded-lg bg-navy-900 px-4 font-display text-lg font-bold text-white">
              {totalQuestions}
            </div>
          </div>
        </div>

        {/* Valores abertos: selecionar ou inserir; regra geral 40/60 */}
        <h2 className="mb-4 mt-8 font-display text-lg font-semibold text-navy-900">
          Valores das questões
          <span className="ml-2 text-sm font-normal text-navy-400">
            (selecione ou insira — nenhum valor quebrado)
          </span>
        </h2>

        {valueNotice && (
          <p className="mb-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-base font-semibold text-amber-800">
            <AlertCircle size={18} className="mt-0.5 shrink-0" />
            {valueNotice}
          </p>
        )}
        {hasFractionalValues && (
          <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
            <p className="text-base font-semibold text-amber-800">
              Esta configuração antiga tem valores quebrados (ex.: 833,33). Converta para
              valores inteiros mantendo os mesmos totais:
            </p>
            <button type="button" onClick={() => distributeMaxScore()} className="btn-primary mt-3 px-5 py-3 text-base">
              <CheckCircle2 size={18} />
              Converter para valores inteiros (fecha {formatPoints(maxScore)})
            </button>
          </div>
        )}

        {/* Percentual das discursivas */}
        <div className="mb-5">
          <p className="label-field">
            Quanto as discursivas valem da nota total?
            <span className="ml-2 text-sm font-normal text-navy-400">
              (regra geral: objetivas 40% + discursivas 60%)
            </span>
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {([60, 50] as DiscursivePercent[]).map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => changeDiscursivePercent(pct)}
                aria-pressed={discursivePercent === pct}
                className={`rounded-xl border-2 p-4 text-left transition-all ${
                  discursivePercent === pct
                    ? 'border-teal-600 bg-teal-50 ring-2 ring-teal-500/20'
                    : 'border-navy-100 bg-white hover:border-teal-300'
                }`}
              >
                <span className="font-display text-xl font-bold text-navy-900">
                  Discursivas {pct}%
                  {pct === 60 ? ' — regra geral' : ' — alternativa'}
                </span>
                <span className="mt-1 block text-base text-navy-600">
                  Objetivas {100 - pct}% · Discursivas {pct}% da nota total
                  {hasBothTypes &&
                    ` — ${formatPoints(blockTotals(maxScore, pct).objectiveTotal)} + ${formatPoints(blockTotals(maxScore, pct).discursiveTotal)} = ${formatPoints(maxScore)}`}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div>
            <label className="label-field" htmlFor="score_objective">
              Valor de cada questão objetiva (pontos inteiros)
            </label>
            <input
              id="score_objective"
              type="text"
              inputMode="numeric"
              value={usingSuggestedObjectiveValue ? String(batchObjectiveValue) : form.score_objective}
              onChange={(e) => {
                setScoreObjTouched(true);
                setForm({ ...form, score_objective: sanitizeIntegerInput(e.target.value) });
                setFieldErrors((prev) => ({ ...prev, score_objective: '', total_score: '' }));
              }}
              onBlur={() => {
                if (tableMatchesComposition && isIntegerScore(scoreObj)) applyBatchToTable(scoreObj);
              }}
              className={`input-field text-lg font-semibold ${errClass('score_objective')}`}
            />
            {fieldErrors.score_objective && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.score_objective}</p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              {[suggestedObjValue, 1, 5, 10, 25, 50, 100, 250]
                .filter((v, i, arr) => v > 0 && arr.indexOf(v) === i)
                .map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => {
                      setScoreObjTouched(true);
                      if (tableMatchesComposition) applyBatchToTable(v);
                      else setForm((prev) => ({ ...prev, score_objective: String(v) }));
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-sm font-semibold ${
                      batchObjectiveValue === v
                        ? 'border-teal-600 bg-teal-600 text-white'
                        : 'border-navy-200 bg-white text-navy-700 hover:border-teal-400'
                    }`}
                  >
                    {formatPoints(v)}
                    {v === suggestedObjValue ? ' (sugerido)' : ''}
                  </button>
                ))}
            </div>
            {numObj > 0 && (
              <p className="mt-2 text-base text-navy-600">
                {numObj} objetivas ={' '}
                <strong className="text-navy-900">{formatPoints(objectiveTotal)} pontos</strong>{' '}
                ({formatPercent(objectiveTotal)} da prova)
                {usingSuggestedObjectiveValue && (
                  <span className="block text-sm text-navy-400">
                    Valor sugerido para fechar a nota total — pode selecionar ou inserir outro.
                  </span>
                )}
              </p>
            )}
          </div>

          <div>
            <label className="label-field" htmlFor="score_discursive">
              Valor de cada questão discursiva (pontos inteiros)
            </label>
            <input
              id="score_discursive"
              type="text"
              inputMode="numeric"
              disabled={numDis === 0}
              value={hasBothTypes && !tableMatchesComposition ? String(discursiveBaseValue) : form.score_discursive}
              onChange={(e) => {
                setForm({ ...form, score_discursive: sanitizeIntegerInput(e.target.value) });
                setFieldErrors((prev) => ({ ...prev, score_discursive: '', total_score: '' }));
              }}
              onBlur={() => {
                const v = parseIntegerScoreInput(form.score_discursive);
                if (v && isIntegerScore(v)) applyDiscursiveBatchToTable(v);
              }}
              className={`input-field text-lg font-semibold ${errClass('score_discursive')}`}
            />
            {fieldErrors.score_discursive && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.score_discursive}</p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              {[suggestedDisValue, 1, 5, 10, 25, 50, 100, 250, 500, 1000]
                .filter((v, i, arr) => v > 0 && arr.indexOf(v) === i)
                .map((v) => (
                  <button
                    key={v}
                    type="button"
                    disabled={numDis === 0}
                    onClick={() => applyDiscursiveBatchToTable(v)}
                    className="rounded-lg border border-navy-200 bg-white px-3 py-1.5 text-sm font-semibold text-navy-700 hover:border-teal-400 disabled:opacity-40"
                  >
                    {formatPoints(v)}
                    {v === suggestedDisValue ? ' (sugerido)' : ''}
                  </button>
                ))}
            </div>
            {numDis === 0 ? (
              <p className="mt-2 text-base text-navy-400">Sem questões discursivas nesta prova.</p>
            ) : (
              <p className="mt-2 text-base text-navy-600">
                {numDis} discursivas ={' '}
                <strong className="text-navy-900">{formatPoints(discursiveTotal)} pontos</strong>{' '}
                ({formatPercent(discursiveTotal)} da prova)
                {hasBothTypes && discursiveValuesDifferByOne && (
                  <span className="block text-sm text-navy-400">
                    Divisão inteira: algumas valem {formatPoints(discursiveBaseValue)} e outras{' '}
                    {formatPoints(discursiveLastValue)} (diferença de 1 ponto) para o total fechar
                    exato, sem valor quebrado.
                  </span>
                )}
              </p>
            )}
          </div>
        </div>

        {/* Quadro grande da proporção — impossível de não ver */}
        <div
          className={`mt-6 rounded-xl border-2 p-5 ${
            hasBothTypes && (maxScoreMismatch || percentMismatch || discursiveDivisionUnequal)
              ? 'border-amber-300 bg-amber-50'
              : 'border-teal-200 bg-teal-50'
          }`}
        >
          <h3 className="font-display text-lg font-bold text-navy-900">
            {hasBothTypes
              ? `Objetivas ${objectivePercent}% + Discursivas ${discursivePercent}% da nota total`
              : 'Totais da prova'}
          </h3>
          {hasBothTypes ? (
            <>
              <p className="mt-2 text-lg leading-relaxed text-navy-800">
                Objetivas:{' '}
                <strong>
                  {objectiveValuesAllEqual
                    ? `${numObj} × ${formatPoints(objectiveEachValue)} = ${formatPoints(objectiveTotal)}`
                    : `${numObj} questões somando ${formatPoints(objectiveTotal)}`}
                </strong>{' '}
                ({formatPercent(objectiveTotal)}) · Discursivas:{' '}
                <strong>
                  {discursiveDivisionUnequal
                    ? `${numDis} questões somando ${formatPoints(discursiveTotal)}`
                    : `${numDis} somando ${formatPoints(discursiveTotal)}`}
                </strong>{' '}
                ({formatPercent(discursiveTotal)}) · Total:{' '}
                <strong>{formatPoints(plannedTotal)}</strong> de {formatPoints(maxScore)}
              </p>
              {(blocks.objectiveTotal < numObj || blocks.discursiveTotal < numDis) && (
                <p className="mt-2 text-base font-semibold text-amber-800">
                  Atenção: a nota total ({formatPoints(maxScore)}) é pequena para tantas
                  questões em valores inteiros — alguma questão ficaria valendo 0. Aumente a
                  nota total (ex.: 100 ou 1.000) para todas valerem pelo menos 1 ponto.
                </p>
              )}
              {discursiveDivisionUnequal && (
                <p className="mt-2 text-base font-semibold text-amber-800">
                  Você editou uma discursiva na mão: a divisão entre elas não está mais igual.
                  Mantivemos o seu valor — trocar o percentual ou o valor de uma objetiva
                  recalcula tudo em inteiros.
                </p>
              )}
              {percentMismatch && !discursiveDivisionUnequal && (
                <p className="mt-2 text-base font-semibold text-amber-800">
                  Atenção: as discursivas estão somando {formatPoints(discursiveTotal)}, fora dos{' '}
                  {discursivePercent}% escolhidos para esse total de objetivas. Toque no botão
                  abaixo para recalcular.
                </p>
              )}
              {(maxScoreMismatch || percentMismatch) && (
                <div className="mt-3">
                  <p className="text-base font-semibold text-amber-800">
                    Para fechar {formatPoints(maxScore)} com objetivas {objectivePercent}% +
                    discursivas {discursivePercent}%: objetivas somando{' '}
                    {formatPoints(blocks.objectiveTotal)} e discursivas somando{' '}
                    {formatPoints(blocks.discursiveTotal)}, tudo em valores inteiros.
                  </p>
                  <button
                    type="button"
                    onClick={() => distributeMaxScore()}
                    className="btn-primary mt-3 px-5 py-3 text-base"
                  >
                    <CheckCircle2 size={18} />
                    Fechar nota total ({objectivePercent}% + {discursivePercent}%)
                  </button>
                  <p className="mt-2 text-sm text-navy-600">
                    Se preferir manter os valores atuais, pode salvar assim mesmo — a decisão é sua.
                  </p>
                </div>
              )}
            </>
          ) : (
            <p className="mt-2 text-base text-navy-700">
              {numObj > 0
                ? `Prova só com objetivas: ${numObj} questões somando ${formatPoints(objectiveTotal)} de ${formatPoints(maxScore)}.`
                : numDis > 0
                  ? `Prova só com discursivas: ${numDis} questões somando ${formatPoints(discursiveTotal)} de ${formatPoints(maxScore)}.`
                  : 'Defina quantas questões objetivas e discursivas a prova terá para ver os valores.'}
            </p>
          )}
        </div>

        {/* Dificuldade */}
        <h2 className="mb-4 mt-8 font-display text-lg font-semibold text-navy-900">
          Distribuição por dificuldade
        </h2>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
          <div>
            <label className="label-field" htmlFor="num_easy">
              Questões fáceis
            </label>
            <input
              id="num_easy"
              type="number"
              min="0"
              value={form.num_easy}
              onChange={(e) => {
                setForm({ ...form, num_easy: e.target.value });
                setFieldErrors((p) => ({ ...p, num_easy: '', difficulty: '' }));
              }}
              className={`input-field ${errClass('num_easy')}`}
            />
          </div>

          <div>
            <label className="label-field" htmlFor="num_medium">
              Questões médias
            </label>
            <input
              id="num_medium"
              type="number"
              min="0"
              value={form.num_medium}
              onChange={(e) => {
                setForm({ ...form, num_medium: e.target.value });
                setFieldErrors((p) => ({ ...p, num_medium: '', difficulty: '' }));
              }}
              className={`input-field ${errClass('num_medium')}`}
            />
          </div>

          <div>
            <label className="label-field" htmlFor="num_hard">
              Questões difíceis
            </label>
            <input
              id="num_hard"
              type="number"
              min="0"
              value={form.num_hard}
              onChange={(e) => {
                setForm({ ...form, num_hard: e.target.value });
                setFieldErrors((p) => ({ ...p, num_hard: '', difficulty: '' }));
              }}
              className={`input-field ${errClass('num_hard')}`}
            />
          </div>
        </div>

        {fieldErrors.difficulty && (
          <p className="mt-2 text-xs text-red-600">{fieldErrors.difficulty}</p>
        )}

        {/* Botão gerar tabela */}
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          <button
            type="button"
            onClick={() => generateQuestionItems()}
            disabled={totalQuestions === 0}
            className="btn-primary"
          >
            <WandSparkles size={18} />
            {tableExists ? 'Regenerar tabela de questões' : 'Gerar tabela de questões'}
          </button>
          {tableExists && (
            <button type="button" onClick={() => applyBatchToTable()} className="btn-secondary">
              <ListChecks size={18} />
              Aplicar valores em lote à tabela
            </button>
          )}
          {tableExists && (
            <button
              type="button"
              onClick={() => distributeMaxScore()}
              className="btn-secondary"
              title={
                hasBothTypes
                  ? `Objetivas ${objectivePercent}% e discursivas ${discursivePercent}% da nota total, em valores inteiros fechando a soma exata`
                  : 'Divide a nota total igualmente entre as questões, em valores inteiros fechando a soma exata'
              }
            >
              <CheckCircle2 size={18} />
              {hasBothTypes ? `Fechar nota total (${objectivePercent}% + ${discursivePercent}%)` : 'Distribuir nota total'}
            </button>
          )}
          {tableExists && (
            <span className="text-sm text-navy-400">
              {questionItems.length} questão(ões) na tabela. Mudar o valor de uma objetiva
              recalcula as discursivas na proporção escolhida, sempre em valores inteiros.
            </span>
          )}
        </div>

        {/* Tabela editável por questão */}
        {tableExists && (
          <div className="mt-6">
            <h3 className="mb-3 font-display text-base font-semibold text-navy-700">
              Pontuação individual por questão
            </h3>

            {fieldErrors.question_items && (
              <p className="mb-2 text-xs text-red-600">{fieldErrors.question_items}</p>
            )}

            <div className="overflow-x-auto rounded-lg border border-navy-100">
              <table className="w-full text-sm">
                <thead className="bg-navy-50 text-left text-navy-600">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">Nº</th>
                    <th className="px-3 py-2.5 font-semibold">Tipo</th>
                    <th className="px-3 py-2.5 font-semibold">Valor</th>
                    <th className="px-3 py-2.5 font-semibold">Dificuldade</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-navy-50">
                  {questionItems.map((q) => (
                    <tr key={q.index} className="hover:bg-navy-50/50">
                      <td className="px-3 py-2 font-medium text-navy-900">{q.index}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`badge ${
                            q.type === 'objetiva'
                              ? 'bg-blue-50 text-blue-700'
                              : 'bg-teal-50 text-teal-700'
                          }`}
                        >
                          {q.type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          inputMode="numeric"
                          value={q.score}
                          onChange={(e) =>
                            updateQuestionItem(q.index, 'score', e.target.value)
                          }
                          className="w-24 rounded-md border border-navy-200 px-2.5 py-1.5 text-sm focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 focus:outline-none"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <select
                          value={q.difficulty}
                          onChange={(e) =>
                            updateQuestionItem(q.index, 'difficulty', e.target.value)
                          }
                          className="rounded-md border border-navy-200 px-2.5 py-1.5 text-sm focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 focus:outline-none"
                        >
                          <option value="facil">{difficultyLabels.facil}</option>
                          <option value="intermediaria">{difficultyLabels.intermediaria}</option>
                          <option value="avancada">{difficultyLabels.avancada}</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t-2 border-navy-100 bg-navy-50">
                  <tr>
                    <td colSpan={2} className="px-3 py-2.5 font-semibold text-navy-700">
                      Soma total dos valores:
                    </td>
                    <td
                      className={`px-3 py-2.5 font-display text-base font-bold ${
                        scoreMatches ? 'text-teal-700' : 'text-red-600'
                      }`}
                    >
                      {formatPoints(totalScore)}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-navy-400">
                      F: {tableDifficultyCounts.facil} / M: {tableDifficultyCounts.intermediaria} / D: {tableDifficultyCounts.avancada}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}

        {/* Contents */}
        <div className="mt-8">
          <label className="label-field">Conteúdos específicos</label>
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addContent();
                }
              }}
              className="input-field flex-1"
              placeholder="Ex: Anatomia da cavidade pulpar"
            />
            <button type="button" onClick={addContent} className="btn-secondary">
              <Plus size={18} />
              Adicionar conteúdo
            </button>
          </div>

          {form.contents.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {form.contents.map((content) => (
                <span
                  key={content}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-navy-200 bg-navy-50 px-3 py-1.5 text-sm text-navy-700"
                >
                  <BookOpen size={14} className="text-navy-400" />
                  {content}
                  <button
                    type="button"
                    onClick={() => removeContent(content)}
                    className="ml-1 text-navy-400 hover:text-red-600"
                  >
                    <Trash2 size={14} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Resumo em tempo real */}
        <div className="mt-8 rounded-lg bg-navy-50 p-5">
          <h3 className="mb-3 font-display text-base font-semibold text-navy-700">
            Resumo da configuração
          </h3>
          <div className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
            <div>
              <span className="text-navy-400">Objetivas:</span>{' '}
              <span className="font-semibold text-navy-900">{numObj}</span>
            </div>
            <div>
              <span className="text-navy-400">Discursivas:</span>{' '}
              <span className="font-semibold text-navy-900">{numDis}</span>
            </div>
            <div>
              <span className="text-navy-400">Total de questões:</span>{' '}
              <span className="font-semibold text-navy-900">{totalQuestions}</span>
            </div>
            <div>
              <span className="text-navy-400">Conteúdos:</span>{' '}
              <span className="font-semibold text-navy-900">{form.contents.length}</span>
            </div>
          </div>

          <div className="mt-4 border-t border-navy-200 pt-4">
            <div className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-3">
              <div>
                <span className="text-navy-400">Soma das pontuações:</span>{' '}
                <span
                  className={`font-display text-lg font-bold ${
                    scoreMatches ? 'text-teal-700' : 'text-red-600'
                  }`}
                >
                  {formatPoints(totalScore)}
                </span>
              </div>
              <div>
                <span className="text-navy-400">Nota total:</span>{' '}
                <span className="font-display text-lg font-bold text-navy-900">
                  {formatPoints(maxScore)}
                </span>
              </div>
              <div>
                <span className="text-navy-400">Diferença:</span>{' '}
                <span
                  className={`font-display text-lg font-bold ${
                    scoreMatches ? 'text-teal-700' : 'text-red-600'
                  }`}
                >
                  {scoreDifference > 0 ? '+' : ''}
                  {formatPoints(scoreDifference)}
                </span>
              </div>
            </div>
            {fieldErrors.total_score && (
              <p className="mt-2 text-xs text-red-600">{fieldErrors.total_score}</p>
            )}
          </div>

          <div className="mt-4 border-t border-navy-200 pt-4">
            <div className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-4">
              <div>
                <span className="text-navy-400">Fáceis:</span>{' '}
                <span className="font-semibold text-navy-900">{numEasy}</span>
              </div>
              <div>
                <span className="text-navy-400">Médias:</span>{' '}
                <span className="font-semibold text-navy-900">{numMedium}</span>
              </div>
              <div>
                <span className="text-navy-400">Difíceis:</span>{' '}
                <span className="font-semibold text-navy-900">{numHard}</span>
              </div>
              <div>
                <span className="text-navy-400">Soma dificuldade:</span>{' '}
                <span
                  className={`font-semibold ${
                    difficultyMatches ? 'text-teal-700' : 'text-red-600'
                  }`}
                >
                  {difficultySum} / {totalQuestions}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-between">
          <button
            type="button"
            onClick={() => onBackToIdentification(examId)}
            className="btn-secondary"
          >
            <ArrowLeft size={18} />
            Voltar para identificação
          </button>
          <button type="submit" disabled={submitting} className="btn-primary px-6 py-3.5 text-base">
            {submitting ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
            Salvar configuração e ir para as questões (passo 3)
          </button>
        </div>
      </form>
      )}

      {showGeneration && questionItems.length > 0 && genMode === 'ia' && (
        <QuestionGenerationPanel
          examId={examId}
          examName={exam.name}
          disciplineName={discipline?.name ?? 'Odontologia'}
          disciplineId={exam.discipline_id}
          contents={form.contents}
          questionItems={questionItems}
          onBack={() => setShowGeneration(false)}
        />
      )}

      {showGeneration && questionItems.length > 0 && genMode === 'banco' && (
        <QuestionBankAssembly
          examId={examId}
          examName={exam.name}
          disciplineName={discipline?.name ?? 'Odontologia'}
          disciplineId={exam.discipline_id}
          contents={form.contents}
          questionItems={questionItems}
          onBack={() => setShowGeneration(false)}
          onComplete={() => onNavigate('avaliacoes')}
        />
      )}

      {!showGeneration && (
        <div className="card border-dashed border-navy-200 p-6">
          <p className="mb-1 text-base font-semibold text-navy-900">Como você quer montar as questões?</p>
          <p className="mb-4 text-sm text-navy-500">
            Na dúvida, deixe a primeira opção marcada: nela você insere as questões que já tem
            (de colegas ou escritas por você) e complementa o que faltar com material enviado ou com IA pura.
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setGenMode('ia')}
              className={`flex items-start gap-3 rounded-xl border-2 p-4 text-left transition-all ${
                genMode === 'ia'
                  ? 'border-teal-500 bg-teal-50/50 ring-2 ring-teal-500/20'
                  : 'border-navy-100 hover:border-teal-300'
              }`}
            >
              <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
                genMode === 'ia' ? 'bg-teal-600 text-white' : 'bg-navy-100 text-navy-500'
              }`}>
                <Sparkles size={20} />
              </div>
              <div>
                <p className="font-medium text-navy-900">Inserir e complementar questões (recomendado)</p>
                <p className="mt-0.5 text-xs text-navy-500">
                  Questões de colegas, questões escritas por você, e o restante a IA completa:
                  do material que você enviar ou por IA pura.
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setGenMode('banco')}
              className={`flex items-start gap-3 rounded-xl border-2 p-4 text-left transition-all ${
                genMode === 'banco'
                  ? 'border-blue-500 bg-blue-50/50 ring-2 ring-blue-500/20'
                  : 'border-navy-100 hover:border-blue-300'
              }`}
            >
              <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
                genMode === 'banco' ? 'bg-blue-600 text-white' : 'bg-navy-100 text-navy-500'
              }`}>
                <Layers size={20} />
              </div>
              <div>
                <p className="font-medium text-navy-900">Montar do Banco de questões</p>
                <p className="mt-0.5 text-xs text-navy-500">
                  Seleciona automaticamente questões já cadastradas, permitindo revisar e substituir.
                </p>
              </div>
            </button>
          </div>
          {genMode === 'ia' && (
            <p className="mt-3 text-sm text-navy-500">
              Ao tocar em "Salvar configuração e ir para as questões", você vai para o passo 3:
              primeiro insere as questões que já tem, depois complementa o que faltar.
            </p>
          )}
          {genMode === 'banco' && (
            <p className="mt-3 text-sm text-navy-500">
              Após salvar a configuração, o sistema selecionará questões do banco que correspondem à disciplina,
              conteúdos, tipo e dificuldade configurados.
            </p>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
