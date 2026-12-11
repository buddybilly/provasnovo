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
import { sortQuestionsByMethodology } from '@/lib/question-order';
import {
  discursiveScoresForObjectiveTotal,
  formatPoints,
  fromCents,
  splitTotalWithLastRemainder,
  suggestedObjectiveValue,
  toCents,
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

  const maxScore = typeof exam?.max_score === 'number' ? exam.max_score : Number(exam?.max_score) || 10;

  const numEasy = parseInt(form.num_easy, 10) || 0;
  const numMedium = parseInt(form.num_medium, 10) || 0;
  const numHard = parseInt(form.num_hard, 10) || 0;

  /**
   * REGRA DE VALORES 50/50 (metodologia permanente): as objetivas somam
   * metade da prova e as discursivas, a outra metade. O professor atribui
   * o valor de cada objetiva; o valor de cada discursiva é calculado pelo
   * app (total das objetivas ÷ nº de discursivas, última com o resto dos
   * centavos). Com a tabela gerada na composição definida, os totais vêm
   * da tabela; sem tabela, vêm do valor em lote da objetiva.
   */
  const hasBothTypes = numObj > 0 && numDis > 0;
  const tableObjectiveItems = questionItems.filter((q) => q.type === 'objetiva');
  const tableDiscursiveItems = questionItems.filter((q) => q.type === 'discursiva');
  const tableMatchesComposition =
    questionItems.length === totalQuestions &&
    tableObjectiveItems.length === numObj &&
    tableDiscursiveItems.length === numDis;
  const sumScores = (items: QuestionItem[]) =>
    items.reduce((sum, q) => sum + (parseFloat(q.score) || 0), 0);
  const suggestedObjValue = suggestedObjectiveValue(maxScore, numObj);
  // Prova nova e valor da objetiva ainda não atribuído: o planejamento já
  // mostra o valor sugerido que fecha a nota máxima em 50/50, em vez do
  // padrão inicial do campo.
  const usingSuggestedObjectiveValue = hasBothTypes && !scoreObjTouched && !existingConfig;
  const batchObjectiveValue = usingSuggestedObjectiveValue
    ? Math.round(suggestedObjValue * 100) / 100
    : scoreObj;
  const objectiveTotal = tableMatchesComposition
    ? sumScores(tableObjectiveItems)
    : usingSuggestedObjectiveValue
      ? maxScore / 2
      : numObj * scoreObj;
  // Sem tabela, o total planejado das discursivas já é o espelho das objetivas.
  const discursiveTotal = tableMatchesComposition
    ? sumScores(tableDiscursiveItems)
    : hasBothTypes
      ? objectiveTotal
      : numDis * scoreDis;
  const plannedTotal = objectiveTotal + discursiveTotal;
  const expectedDiscursiveScores = discursiveScoresForObjectiveTotal(objectiveTotal, numDis);
  const discursiveBaseValue = parseFloat(expectedDiscursiveScores[0] ?? '0') || 0;
  const discursiveLastValue =
    parseFloat(expectedDiscursiveScores[expectedDiscursiveScores.length - 1] ?? '0') || 0;
  // Divisão igual = valores da tabela batem com a divisão do total delas
  // (iguais, com o resto de centavos só na última). Edição manual quebra isso.
  const equalDiscursiveSplit = splitTotalWithLastRemainder(toCents(discursiveTotal), numDis);
  const discursiveDivisionUnequal =
    tableMatchesComposition &&
    hasBothTypes &&
    tableDiscursiveItems.some(
      (q, i) => toCents(parseFloat(q.score) || 0) !== toCents(parseFloat(equalDiscursiveSplit[i] ?? '0') || 0),
    );
  const fiftyFiftyMismatch =
    hasBothTypes && Math.abs(objectiveTotal - discursiveTotal) > 0.005;
  const maxScoreMismatch = hasBothTypes && Math.abs(plannedTotal - maxScore) > 0.005;
  const objectiveValuesAllEqual = tableMatchesComposition
    ? tableObjectiveItems.every(
        (q) =>
          toCents(parseFloat(q.score) || 0) ===
          toCents(parseFloat(tableObjectiveItems[0]?.score ?? '0') || 0),
      )
    : // No valor sugerido, a distribuição exata pode diferir 1 centavo na última.
      !usingSuggestedObjectiveValue ||
      Math.abs(suggestedObjValue * 100 - Math.round(suggestedObjValue * 100)) < 0.001;
  const objectiveEachValue = tableMatchesComposition
    ? parseFloat(tableObjectiveItems[0]?.score ?? '0') || 0
    : batchObjectiveValue;
  const percentOfTotal = (part: number) =>
    plannedTotal > 0 ? Math.round((part / plannedTotal) * 1000) / 10 : 0;
  const formatPercent = (part: number) => {
    const pct = percentOfTotal(part);
    return `${pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
  };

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
  const scoreMatches = Math.abs(scoreDifference) < 0.001;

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

  function distributeScores(total: number, max: number): string[] {
    if (total <= 0) return [];
    const totalCents = Math.round(max * 100);
    const base = Math.floor(totalCents / total);
    const remainder = totalCents - base * total;
    return Array.from({ length: total }, (_, i) => {
      const cents = base + (i < remainder ? 1 : 0);
      return (cents / 100).toFixed(2);
    });
  }

  /**
   * Fecha a nota máxima na regra 50/50: metade para as objetivas (dividida
   * entre elas, última com o resto dos centavos) e metade para as
   * discursivas. Prova de um tipo só: divide a nota máxima igualmente.
   */
  function distributeMaxScore() {
    if (questionItems.length === 0) return;
    if (!hasBothTypes) {
      const scores = distributeScores(questionItems.length, maxScore);
      setQuestionItems((prev) => prev.map((q, i) => ({ ...q, score: scores[i] ?? q.score })));
      return;
    }
    const halfCents = Math.round((maxScore * 100) / 2);
    const objScores = splitTotalWithLastRemainder(halfCents, numObj);
    let oi = 0;
    const withObjectives = questionItems.map((q) =>
      q.type === 'objetiva' ? { ...q, score: objScores[oi++] ?? q.score } : q,
    );
    setScoreObjTouched(true);
    setForm((prev) => ({
      ...prev,
      score_objective: objScores[0] ?? prev.score_objective,
      score_discursive: discursiveScoresForObjectiveTotal(fromCents(halfCents), numDis)[0] ?? prev.score_discursive,
    }));
    setQuestionItems(applyFiftyFiftyScores(withObjectives));
  }

  /**
   * REGRA 50/50: o total das discursivas espelha o total das objetivas,
   * dividido igualmente entre elas (última com o resto dos centavos).
   * Chamado sempre que o valor de uma objetiva muda — gerar tabela,
   * aplicar valores em lote ou editar uma objetiva na tabela. As
   * discursivas continuam editáveis manualmente, mas a próxima mudança
   * numa objetiva recalcula.
   */
  function applyFiftyFiftyScores(items: QuestionItem[]): QuestionItem[] {
    const objItems = items.filter((q) => q.type === 'objetiva');
    const disCount = items.filter((q) => q.type === 'discursiva').length;
    if (objItems.length === 0 || disCount === 0) return items;
    const objTotal = objItems.reduce((sum, q) => sum + (parseFloat(q.score) || 0), 0);
    const scores = discursiveScoresForObjectiveTotal(objTotal, disCount);
    let di = 0;
    return items.map((q) => (q.type === 'discursiva' ? { ...q, score: scores[di++] ?? q.score } : q));
  }

  /**
   * Aplica o valor sugerido de cada objetiva para fechar a nota máxima
   * em 50/50. Com tabela, atualiza as objetivas e recalcula as
   * discursivas; sem tabela, monta a tabela já com esses valores.
   */
  function applySuggestedObjectiveValue() {
    if (!hasBothTypes) return;
    const halfCents = Math.round((maxScore * 100) / 2);
    const objScores = splitTotalWithLastRemainder(halfCents, numObj);
    setScoreObjTouched(true);
    setForm((prev) => ({
      ...prev,
      score_objective: objScores[0] ?? prev.score_objective,
      score_discursive:
        discursiveScoresForObjectiveTotal(fromCents(halfCents), numDis)[0] ?? prev.score_discursive,
    }));
    setFieldErrors((prev) => ({ ...prev, score_objective: '', total_score: '' }));
    if (tableMatchesComposition) {
      let oi = 0;
      const withObjectives = questionItems.map((q) =>
        q.type === 'objetiva' ? { ...q, score: objScores[oi++] ?? q.score } : q,
      );
      setQuestionItems(applyFiftyFiftyScores(withObjectives));
    } else {
      generateQuestionItems(objScores);
    }
  }

  function generateQuestionItems(objectiveScoresOverride?: string[]) {
    const items: QuestionItem[] = [];
    // Prova mista (regra 50/50): o valor de cada objetiva é o que o
    // professor atribuiu em lote (ou o já salvo numa configuração
    // existente); se ele ainda não atribuiu, usamos o valor sugerido que
    // fecha a nota máxima. As discursivas espelham o total das objetivas.
    // Prova de um tipo só: divide a nota máxima igualmente (como antes).
    const objectiveAssigned = (scoreObjTouched || existingConfig !== null) && scoreObj > 0;
    const objectiveScores = hasBothTypes
      ? objectiveScoresOverride ??
        (objectiveAssigned
          ? Array.from({ length: numObj }, () => scoreObj.toFixed(2))
          : splitTotalWithLastRemainder(Math.round((maxScore * 100) / 2), numObj))
      : null;
    const equalScores = hasBothTypes ? null : distributeScores(numObj + numDis, maxScore);
    let globalIdx = 0;
    for (let i = 0; i < numObj; i++) {
      items.push({
        index: i + 1,
        type: 'objetiva',
        score: objectiveScores?.[i] ?? equalScores?.[globalIdx] ?? String(scoreObj || 0),
        difficulty: assignDifficulty(globalIdx, numEasy, numMedium, numHard),
      });
      globalIdx++;
    }
    for (let i = 0; i < numDis; i++) {
      items.push({
        index: numObj + i + 1,
        type: 'discursiva',
        score: hasBothTypes ? '' : (equalScores?.[globalIdx] ?? String(scoreDis || 0)),
        difficulty: assignDifficulty(globalIdx, numEasy, numMedium, numHard),
      });
      globalIdx++;
    }
    if (hasBothTypes && objectiveScores) {
      // Reflete nos campos em lote o valor usado, para a tela contar a
      // mesma história da tabela.
      const objTotal = objectiveScores.reduce((sum, s) => sum + (parseFloat(s) || 0), 0);
      setForm((prev) => ({
        ...prev,
        score_objective: objectiveScores[0] ?? prev.score_objective,
        score_discursive:
          discursiveScoresForObjectiveTotal(objTotal, numDis)[0] ?? prev.score_discursive,
      }));
      setQuestionItems(applyFiftyFiftyScores(items));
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

  function updateQuestionItem(idx: number, field: keyof QuestionItem, value: string) {
    const changed = questionItems.find((q) => q.index === idx);
    const next = questionItems.map((q) => (q.index === idx ? { ...q, [field]: value } : q));
    if (field === 'score' && changed?.type === 'objetiva') {
      // Regra 50/50: o total das discursivas acompanha o das objetivas.
      setQuestionItems(applyFiftyFiftyScores(next));
    } else {
      // Edição manual numa discursiva: mantemos o valor dele e a tela
      // avisa que a divisão deixou de ser igual.
      setQuestionItems(next);
    }
  }

  function applyBatchToTable() {
    const next = questionItems.map((q) => ({
      ...q,
      score: q.type === 'objetiva' ? String(scoreObj || 0) : q.score,
    }));
    setQuestionItems(applyFiftyFiftyScores(next));
  }

  function validate(): boolean {
    const errors: Record<string, string> = {};

    if (numObj < 0) errors.num_objective = 'Valor inválido.';
    if (numDis < 0) errors.num_discursive = 'Valor inválido.';
    if (totalQuestions === 0) errors.num_objective = 'Defina ao menos uma questão.';

    if (numObj > 0 && (isNaN(scoreObj) || scoreObj <= 0))
      errors.score_objective = 'Pontuação inválida.';
    // Na prova mista, o valor da discursiva é calculado pelo app (50/50);
    // o campo em lote dela não é entrada do professor.
    if (numDis > 0 && !hasBothTypes && (isNaN(scoreDis) || scoreDis <= 0))
      errors.score_discursive = 'Pontuação inválida.';

    // Sem tabela, os valores são montados na hora de salvar, então a
    // checagem vale para a tabela. Na regra 50/50, se o total das
    // objetivas iguala o das discursivas (soma interna consistente), não
    // bloqueamos o salvamento só porque o total difere da nota máxima —
    // a tela avisa e sugere o valor que fecha; a decisão é do professor.
    const internalFiftyFiftyConsistent = hasBothTypes && !fiftyFiftyMismatch;
    if (questionItems.length > 0 && !scoreMatches && !internalFiftyFiftyConsistent) {
      errors.total_score = `A soma das pontuações (${totalScore.toFixed(2)}) deve ser igual à nota máxima (${maxScore}). Diferença: ${scoreDifference > 0 ? '+' : ''}${scoreDifference.toFixed(2)}. Use "Fechar nota máxima em 50/50" para fechar a soma automaticamente.`;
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
        if (isNaN(s) || s <= 0) {
          errors.question_items = `Questão ${q.index}: pontuação inválida.`;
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
            // mista = 50/50 a partir do valor de cada objetiva (o que ele
            // atribuiu, ou o sugerido que fecha a nota máxima); prova de
            // um tipo só divide a nota máxima igualmente.
            const items: QuestionItem[] = [];
            const objectiveAssigned = (scoreObjTouched || existingConfig !== null) && scoreObj > 0;
            const objectiveScores = hasBothTypes
              ? objectiveAssigned
                ? Array.from({ length: numObj }, () => scoreObj.toFixed(2))
                : splitTotalWithLastRemainder(Math.round((maxScore * 100) / 2), numObj)
              : null;
            const equalScores = hasBothTypes ? null : distributeScores(numObj + numDis, maxScore);
            let globalIdx = 0;
            for (let i = 0; i < numObj; i++) {
              items.push({
                index: i + 1,
                type: 'objetiva',
                score: objectiveScores?.[i] ?? equalScores?.[globalIdx] ?? String(scoreObj || 0),
                difficulty: assignDifficulty(globalIdx, numEasy, numMedium, numHard),
              });
              globalIdx++;
            }
            for (let i = 0; i < numDis; i++) {
              items.push({
                index: numObj + i + 1,
                type: 'discursiva',
                score: hasBothTypes ? '' : (equalScores?.[globalIdx] ?? String(scoreDis || 0)),
                difficulty: assignDifficulty(globalIdx, numEasy, numMedium, numHard),
              });
              globalIdx++;
            }
            return hasBothTypes ? applyFiftyFiftyScores(items) : items;
          })();

    setQuestionItems(itemsToSave);

    // Valores em lote gravados refletem a tabela que está sendo salva
    // (média de cada tipo), não um campo que possa ter ficado para trás.
    const savedObjectiveItems = itemsToSave.filter((q) => q.type === 'objetiva');
    const savedDiscursiveItems = itemsToSave.filter((q) => q.type === 'discursiva');
    const averageScore = (items: QuestionItem[], fallback: number) =>
      items.length > 0
        ? Math.round((sumScores(items) / items.length) * 100) / 100
        : fallback;
    const effectiveScoreObj = averageScore(savedObjectiveItems, scoreObj);
    const effectiveScoreDis = averageScore(savedDiscursiveItems, scoreDis);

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

    if (existingConfig) {
      const { error: updateError } = await supabase
        .from('exam_configs')
        .update(payload)
        .eq('id', existingConfig.id);

      if (updateError) setError(updateError.message);
      else {
        // Salvar a configuração não "desentrega" avaliação entregue/aplicada.
        if (!exam || exam.status === 'rascunho' || exam.status === 'configurada') {
          await supabase.from('exams').update({ status: 'configurada' }).eq('id', examId);
        }
        setSuccess('Configuração salva com sucesso!');
        setShowGeneration(true);
      }
    } else {
      const { error: insertError } = await supabase
        .from('exam_configs')
        .insert(payload);

      if (insertError) setError(insertError.message);
      else {
        // Salvar a configuração não "desentrega" avaliação entregue/aplicada.
        if (!exam || exam.status === 'rascunho' || exam.status === 'configurada') {
          await supabase.from('exams').update({ status: 'configurada' }).eq('id', examId);
        }
        setSuccess('Configuração salva com sucesso!');
        setShowGeneration(true);
      }
    }

    setSubmitting(false);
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
    <div className="space-y-6 animate-fade-in">
      {/* Passo 2 de 3 (configuração) ou Passo 3 de 3 (questões) */}
      <CreationSteps
        current={showGeneration ? 3 : 2}
        onGoIdentification={() => onBackToIdentification(examId)}
        onGoConfig={() => setShowGeneration(false)}
      />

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
        {/* Nota máxima referência */}
        <div className="mb-5 flex items-center gap-3 rounded-lg bg-navy-50 px-4 py-3">
          <span className="text-sm text-navy-500">Nota máxima definida na identificação:</span>
          <span className="font-display text-lg font-bold text-teal-700">{maxScore}</span>
        </div>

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

        {/* Valores: ele atribui o de cada objetiva; o app calcula o das discursivas (50/50) */}
        <h2 className="mb-4 mt-8 font-display text-lg font-semibold text-navy-900">
          Valores das questões
          <span className="ml-2 text-sm font-normal text-navy-400">
            (você define o valor de cada objetiva; o app calcula o das discursivas)
          </span>
        </h2>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div>
            <label className="label-field" htmlFor="score_objective">
              Valor de cada questão objetiva
            </label>
            <input
              id="score_objective"
              type="text"
              inputMode="decimal"
              value={
                usingSuggestedObjectiveValue
                  ? batchObjectiveValue.toFixed(2)
                  : form.score_objective
              }
              onChange={(e) => {
                setScoreObjTouched(true);
                setForm({ ...form, score_objective: e.target.value });
                setFieldErrors((p) => ({ ...p, score_objective: '', total_score: '' }));
              }}
              className={`input-field ${errClass('score_objective')}`}
            />
            {fieldErrors.score_objective && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.score_objective}</p>
            )}
            {numObj > 0 && (
              <p className="mt-1 text-sm text-navy-500">
                {numObj} objetivas × {formatPoints(batchObjectiveValue)} ={' '}
                <strong className="text-navy-800">
                  {formatPoints(usingSuggestedObjectiveValue ? maxScore / 2 : numObj * scoreObj)}
                </strong>
                {hasBothTypes && ' (metade da prova)'}
                {usingSuggestedObjectiveValue && (
                  <span className="block text-navy-400">
                    Valor sugerido para fechar a nota máxima em 50/50 — pode trocar pelo
                    valor que quiser.
                  </span>
                )}
              </p>
            )}
          </div>

          <div>
            <label className="label-field" htmlFor="score_discursive">
              Valor de cada questão discursiva
              {hasBothTypes && (
                <span className="ml-2 font-normal text-teal-700">(calculado pelo app)</span>
              )}
            </label>
            <input
              id="score_discursive"
              type="text"
              inputMode="decimal"
              value={hasBothTypes ? discursiveBaseValue.toFixed(2) : form.score_discursive}
              readOnly={hasBothTypes}
              disabled={numDis === 0}
              onChange={(e) => {
                setForm({ ...form, score_discursive: e.target.value });
                setFieldErrors((p) => ({ ...p, score_discursive: '', total_score: '' }));
              }}
              className={`input-field ${hasBothTypes ? 'bg-teal-50 font-semibold text-teal-800' : ''} ${errClass('score_discursive')}`}
            />
            {fieldErrors.score_discursive && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.score_discursive}</p>
            )}
            {numDis === 0 ? (
              <p className="mt-1 text-sm text-navy-400">Sem questões discursivas nesta prova.</p>
            ) : hasBothTypes ? (
              <p className="mt-1 text-sm text-navy-500">
                Mesmo total das objetivas, dividido pelas discursivas:{' '}
                {numDis} × {formatPoints(discursiveBaseValue)}
                {discursiveLastValue !== discursiveBaseValue &&
                  ` (a última vale ${formatPoints(discursiveLastValue)} para fechar exato)`}{' '}
                = <strong className="text-navy-800">{formatPoints(objectiveTotal)}</strong>{' '}
                (outra metade da prova)
              </p>
            ) : (
              <p className="mt-1 text-sm text-navy-500">
                Subtotal discursivas: {formatPoints(numDis * scoreDis)}
              </p>
            )}
          </div>
        </div>

        {/* Quadro grande da regra 50/50 — impossível de não ver */}
        <div
          className={`mt-6 rounded-xl border-2 p-5 ${
            hasBothTypes && (maxScoreMismatch || fiftyFiftyMismatch || discursiveDivisionUnequal)
              ? 'border-amber-300 bg-amber-50'
              : 'border-teal-200 bg-teal-50'
          }`}
        >
          <h3 className="font-display text-lg font-bold text-navy-900">
            Regra de valores: objetivas 50% + discursivas 50%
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
                    : `${numDis} × ${formatPoints(discursiveBaseValue)} = ${formatPoints(discursiveTotal)}`}
                </strong>{' '}
                ({formatPercent(discursiveTotal)}) · Total da prova:{' '}
                <strong>{formatPoints(plannedTotal)}</strong>
              </p>
              {!discursiveDivisionUnequal && discursiveLastValue !== discursiveBaseValue && (
                <p className="mt-1 text-sm text-navy-600">
                  A última discursiva vale {formatPoints(discursiveLastValue)} para o total
                  fechar exato.
                </p>
              )}
              {discursiveDivisionUnequal && (
                <p className="mt-2 text-base font-semibold text-amber-800">
                  Você editou o valor de uma discursiva na mão: a divisão entre as
                  discursivas não está mais igual. Mantivemos o seu valor — se mudar o
                  valor de uma objetiva, o app recalcula as discursivas igualmente.
                </p>
              )}
              {fiftyFiftyMismatch && !discursiveDivisionUnequal && (
                <p className="mt-2 text-base font-semibold text-amber-800">
                  Atenção: o total das discursivas ({formatPoints(discursiveTotal)}) está
                  diferente do total das objetivas ({formatPoints(objectiveTotal)}). Mude o
                  valor de uma objetiva ou toque em “Aplicar valores em lote à tabela” para
                  voltar ao 50/50.
                </p>
              )}
              {maxScoreMismatch && (
                <div className="mt-3">
                  <p className="text-base font-semibold text-amber-800">
                    Atenção: com esses valores, a prova fecha em {formatPoints(plannedTotal)},
                    e a nota máxima é {formatPoints(maxScore)}. Para fechar{' '}
                    {formatPoints(maxScore)} com 50/50, cada objetiva deve valer{' '}
                    {formatPoints(Math.round(suggestedObjValue * 100) / 100)}.
                  </p>
                  <button
                    type="button"
                    onClick={applySuggestedObjectiveValue}
                    className="btn-primary mt-3 px-5 py-3 text-base"
                  >
                    <CheckCircle2 size={18} />
                    Usar valor sugerido ({formatPoints(Math.round(suggestedObjValue * 100) / 100)}{' '}
                    por objetiva)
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
                ? 'Prova só com questões objetivas: a regra 50/50 não se aplica. O valor de cada objetiva é o que você definir acima.'
                : numDis > 0
                  ? 'Prova só com questões discursivas: a regra 50/50 não se aplica. O valor de cada discursiva é o que você definir acima.'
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
            <button type="button" onClick={applyBatchToTable} className="btn-secondary">
              <ListChecks size={18} />
              Aplicar valores em lote à tabela
            </button>
          )}
          {tableExists && (
            <button
              type="button"
              onClick={distributeMaxScore}
              className="btn-secondary"
              title={
                hasBothTypes
                  ? 'Metade da nota máxima para as objetivas e metade para as discursivas, fechando a soma exata'
                  : 'Divide a nota máxima igualmente entre as questões, fechando a soma exata'
              }
            >
              <CheckCircle2 size={18} />
              {hasBothTypes ? 'Fechar nota máxima em 50/50' : 'Distribuir nota máxima'}
            </button>
          )}
          {tableExists && (
            <span className="text-sm text-navy-400">
              {questionItems.length} questão(ões) na tabela. Mudar o valor de uma objetiva
              recalcula as discursivas na regra 50/50.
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
                          inputMode="decimal"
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
                      {totalScore.toFixed(2)}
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
                  {totalScore.toFixed(2)}
                </span>
              </div>
              <div>
                <span className="text-navy-400">Nota máxima:</span>{' '}
                <span className="font-display text-lg font-bold text-navy-900">
                  {maxScore.toFixed(2)}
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
                  {scoreDifference.toFixed(2)}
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
  );
}
