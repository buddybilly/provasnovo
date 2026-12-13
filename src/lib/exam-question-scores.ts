import { supabase } from '@/lib/supabase';
import { sortQuestionsByMethodology } from '@/lib/question-order';
import type { QuestionItem } from '@/types/database';

/**
 * FONTE DOS VALORES POR QUESTÃO (bug corrigido em 2026-12-13)
 *
 * Existem três lugares com valores:
 * 1. exams.max_score — nota total;
 * 2. exam_configs.question_items — distribuição configurada (120/600);
 * 3. exam_questions.score — valor gravado no vínculo de cada questão
 *    REAL da avaliação. É daqui que prova, folha e gabarito leem o
 *    valor impresso ao lado de cada questão.
 *
 * Redistribuir e salvar só (1) e (2) deixava (3) antigo: total 6.000
 * impresso com objetivas 250 e discursivas 834/833 ao lado. Por isso:
 * - ao salvar a configuração, os vínculos existentes são regravados
 *   com os valores da distribuição (sem tocar enunciado/gabarito);
 * - ao imprimir, se os vínculos ainda divergirem de uma configuração
 *   coerente com a nota total, os valores são derivados da
 *   configuração; se nem isso fechar, sai aviso explícito — nunca
 *   divergência silenciosa.
 *
 * questions.score NÃO é alterado: é o valor padrão da questão no
 * banco, reutilizável em outras avaliações com outra distribuição.
 */

export type LinkedQuestionScore = {
  /** id do vínculo em exam_questions. */
  id: string;
  question_id: string;
  order_index: number;
  score: number;
  question_type: string;
};

export type ExamQuestionScoreUpdate = {
  id: string;
  question_id: string;
  order_index: number;
  score: number;
};

function configItemsByType(items: readonly QuestionItem[]) {
  const sorted = sortQuestionsByMethodology(items, (i) => i.type, (i) => i.index);
  return {
    objetiva: sorted.filter((i) => i.type === 'objetiva'),
    discursiva: sorted.filter((i) => i.type === 'discursiva'),
  };
}

function integerItemScore(item: QuestionItem): number {
  const score = Number(item.score);
  if (!Number.isInteger(score) || score <= 0) {
    throw new Error(
      `Valor inválido na configuração da questão ${item.index}: "${item.score}". ` +
        'Todos os valores devem ser inteiros maiores que zero.',
    );
  }
  return score;
}

/**
 * Mapeia a distribuição configurada para os vínculos reais, na ordem da
 * metodologia (objetivas primeiro, discursivas depois), preservando a
 * ordem dentro de cada tipo. Avaliação ainda em montagem (menos
 * questões vinculadas que o configurado) recebe os primeiros valores
 * de cada tipo. Mais questões vinculadas que o configurado é erro
 * explícito: não há valor configurado para elas e inventar um seria
 * divergência silenciosa.
 */
export function mapConfigScoresToLinks(
  items: readonly QuestionItem[],
  links: readonly LinkedQuestionScore[],
): ExamQuestionScoreUpdate[] {
  const byType = configItemsByType(items);
  for (const item of [...byType.objetiva, ...byType.discursiva]) integerItemScore(item);

  const orderedLinks = sortQuestionsByMethodology(
    links,
    (l) => l.question_type,
    (l) => l.order_index,
  );
  const positionByType: Record<'objetiva' | 'discursiva', number> = {
    objetiva: 0,
    discursiva: 0,
  };

  return orderedLinks.map((link, position) => {
    if (link.question_type !== 'objetiva' && link.question_type !== 'discursiva') {
      throw new Error(
        `Questão vinculada com tipo desconhecido ("${link.question_type}"); ` +
          'não foi possível aplicar os valores da configuração.',
      );
    }
    const type = link.question_type;
    const typePosition = positionByType[type]++;
    const item = byType[type][typePosition];
    if (!item) {
      throw new Error(
        `A avaliação tem mais questões ${type === 'objetiva' ? 'objetivas' : 'discursivas'} ` +
          `vinculadas (${typePosition + 1}) do que o configurado (${byType[type].length}). ` +
          'Ajuste as quantidades na configuração antes de salvar os valores.',
      );
    }
    return {
      id: link.id,
      question_id: link.question_id,
      order_index: position,
      score: integerItemScore(item),
    };
  });
}

/**
 * Prepara (lê e valida) a sincronização sem gravar nada. Chamado ANTES
 * de salvar a configuração: se a composição vinculada não couber na
 * distribuição, o salvamento para com o motivo, em vez de gravar
 * metade e divergir.
 */
export async function prepareExamQuestionScoreSync(
  examId: string,
  items: readonly QuestionItem[],
): Promise<ExamQuestionScoreUpdate[]> {
  const { data: links, error: linksError } = await supabase
    .from('exam_questions')
    .select('id, question_id, score, order_index')
    .eq('exam_id', examId)
    .order('order_index', { ascending: true });
  if (linksError) throw new Error(linksError.message);

  const linkRows = (links ?? []) as {
    id: string;
    question_id: string;
    score: number;
    order_index: number;
  }[];
  if (linkRows.length === 0) return [];

  const { data: questions, error: questionsError } = await supabase
    .from('questions')
    .select('id, question_type')
    .in(
      'id',
      linkRows.map((l) => l.question_id),
    );
  if (questionsError) throw new Error(questionsError.message);

  const typeMap = new Map<string, string>();
  for (const q of (questions ?? []) as { id: string; question_type: string }[]) {
    typeMap.set(q.id, q.question_type);
  }

  return mapConfigScoresToLinks(
    items,
    linkRows.map((link) => ({
      ...link,
      score: Number(link.score),
      question_type: typeMap.get(link.question_id) ?? '',
    })),
  );
}

/**
 * Aplica a sincronização preparada: só score e order_index dos
 * vínculos. Enunciados, alternativas e gabarito não são tocados.
 * Retorna quantos vínculos foram atualizados.
 */
export async function applyExamQuestionScoreSync(
  updates: readonly ExamQuestionScoreUpdate[],
): Promise<number> {
  for (const update of updates) {
    const { error } = await supabase
      .from('exam_questions')
      .update({ score: update.score, order_index: update.order_index })
      .eq('id', update.id);
    if (error) throw new Error(error.message);
  }
  return updates.length;
}

// --- Reconciliação na impressão (prova, folha e gabarito) ---

export type ReconciledScores = {
  /** Valores finais por questão, na mesma ordem recebida. */
  scores: number[];
  /** De onde vieram: configuração salva ou vínculos gravados. */
  source: 'configuracao' | 'vinculos';
  /** Aviso quando nenhuma fonte fecha com a nota total (nunca silencioso). */
  warning: string | null;
};

const fmt = (n: number) => Math.round(n).toLocaleString('pt-BR');

/**
 * Decide os valores impressos ao lado de cada questão.
 *
 * `questions` já vem na ordem da metodologia. Se a configuração salva
 * tem exatamente as quantidades vinculadas e soma a nota total, ela
 * manda — mesmo que os vínculos ainda tenham valores antigos (é o
 * caso do exame redistribuído para 6.000: imprime 120/600, não
 * 250/834). Senão valem os vínculos (com conversão de fração antiga
 * para inteiros por bloco); se a soma final divergir da nota total,
 * `warning` explica em vez de imprimir divergente em silêncio.
 */
export function reconcilePrintedScores(
  questions: readonly { question_type: string; exam_score: number }[],
  configItems: readonly QuestionItem[] | null | undefined,
  maxScore: number,
): ReconciledScores {
  const total = Math.round(maxScore);
  const objectiveCount = questions.filter((q) => q.question_type === 'objetiva').length;
  const discursiveCount = questions.length - objectiveCount;

  if (configItems && configItems.length > 0) {
    const byType = configItemsByType(configItems);
    const configScores = [...byType.objetiva, ...byType.discursiva].map((i) => Number(i.score));
    const configSum = configScores.reduce((a, b) => a + b, 0);
    const countsMatch =
      byType.objetiva.length === objectiveCount &&
      byType.discursiva.length === discursiveCount;
    const allInteger = configScores.every((s) => Number.isInteger(s) && s > 0);
    if (countsMatch && allInteger && Math.round(configSum) === total) {
      return { scores: configScores, source: 'configuracao', warning: null };
    }
  }

  // Vínculos gravados, convertendo fração antiga (833,33) para
  // inteiros por bloco, somando o total do bloco.
  const scores = questions.map((q) => Number(q.exam_score) || 0);
  for (const type of ['objetiva', 'discursiva'] as const) {
    const indexes = questions
      .map((q, i) => (q.question_type === type ? i : -1))
      .filter((i) => i >= 0);
    if (indexes.length && indexes.some((i) => !Number.isInteger(scores[i]))) {
      const blockTotal = Math.round(indexes.reduce((a, i) => a + scores[i], 0));
      const base = Math.floor(blockTotal / indexes.length);
      const rest = blockTotal - base * indexes.length;
      indexes.forEach((questionIndex, position) => {
        scores[questionIndex] = base + (position < rest ? 1 : 0);
      });
    }
  }

  const printedSum = Math.round(scores.reduce((a, b) => a + b, 0));
  const warning =
    printedSum === total
      ? null
      : `ATENÇÃO: os valores ao lado das questões somam ${fmt(printedSum)} pontos, ` +
        `mas a nota total da avaliação é ${fmt(total)}. ` +
        'Abra a configuração, feche a nota total e salve de novo para ' +
        'atualizar o valor de cada questão antes de imprimir.';
  return { scores, source: 'vinculos', warning };
}
