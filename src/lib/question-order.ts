import { supabase } from '@/lib/supabase';

/**
 * METODOLOGIA PERMANENTE DE ORDEM DAS QUESTÕES
 *
 * Em toda avaliação:
 * 1. questões OBJETIVAS (múltipla escolha) vêm primeiro, numeradas 1..N;
 * 2. questões DISCURSIVAS vêm depois, numeradas em seguida (N+1...).
 *
 * O gabarito de alternativas e a folha de respostas (bolhas OMR) numeram
 * SOMENTE as objetivas, na mesma ordem da prova impressa: discursiva nunca
 * ocupa número de bolha nem entra no gabarito de alternativas.
 *
 * Dentro de cada tipo, a ordem já existente é preservada (order_index
 * antigo / ordem de inserção). Isso é o que torna a regra segura para
 * avaliações já entregues: ao abrir/imprimir, as objetivas mantêm a mesma
 * sequência relativa (bolha i continua sendo a i-ésima objetiva) e só as
 * discursivas saem do meio para o final — nada é apagado nem renumerado
 * dentro do tipo.
 */

export type QuestionType = 'objetiva' | 'discursiva';

export function questionTypeRank(type: string | null | undefined): number {
  return type === 'discursiva' ? 1 : 0;
}

/**
 * Ordena pela metodologia (objetivas → discursivas), preservando a ordem
 * dentro de cada tipo. `getOrder` é a ordem já existente da questão
 * (order_index salvo, índice configurado etc.); em empate, vale a posição
 * original na lista (ordenação estável).
 */
export function sortQuestionsByMethodology<T>(
  items: readonly T[],
  getType: (item: T) => string | null | undefined,
  getOrder: (item: T) => number = () => 0,
): T[] {
  return items
    .map((item, position) => ({ item, position }))
    .sort((a, b) => {
      const typeDiff = questionTypeRank(getType(a.item)) - questionTypeRank(getType(b.item));
      if (typeDiff !== 0) return typeDiff;
      const orderDiff = getOrder(a.item) - getOrder(b.item);
      if (orderDiff !== 0) return orderDiff;
      return a.position - b.position;
    })
    .map(({ item }) => item);
}

/** Somente as objetivas, na ordem da metodologia (bolhas 1..N). */
export function objectiveQuestionsInOrder<T>(
  items: readonly T[],
  getType: (item: T) => string | null | undefined,
  getOrder: (item: T) => number = () => 0,
): T[] {
  return sortQuestionsByMethodology(items, getType, getOrder).filter(
    (item) => getType(item) !== 'discursiva',
  );
}

/** Somente as discursivas, na ordem da metodologia (depois das objetivas). */
export function discursiveQuestionsInOrder<T>(
  items: readonly T[],
  getType: (item: T) => string | null | undefined,
  getOrder: (item: T) => number = () => 0,
): T[] {
  return sortQuestionsByMethodology(items, getType, getOrder).filter(
    (item) => getType(item) === 'discursiva',
  );
}

/**
 * Regrava exam_questions.order_index de uma avaliação na ordem da
 * metodologia (0, 1, 2, ...), preservando a ordem dentro de cada tipo.
 * Só faz UPDATE de order_index nos vínculos — nenhuma questão, resposta
 * ou gabarito é tocado. Usado ao salvar questões novas (que podem ter sido
 * inseridas fora de ordem) e ao excluir uma questão salva.
 */
export async function renumberExamQuestionsByMethodology(examId: string): Promise<void> {
  const { data: links, error: linksError } = await supabase
    .from('exam_questions')
    .select('id, question_id, order_index')
    .eq('exam_id', examId)
    .order('order_index', { ascending: true });
  if (linksError) throw new Error(linksError.message);

  const linkRows = (links ?? []) as { id: string; question_id: string; order_index: number }[];
  if (linkRows.length === 0) return;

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

  const ordered = sortQuestionsByMethodology(
    linkRows,
    (link) => typeMap.get(link.question_id),
    (link) => link.order_index,
  );

  for (let position = 0; position < ordered.length; position++) {
    const link = ordered[position];
    if (link.order_index === position) continue;
    const { error: updateError } = await supabase
      .from('exam_questions')
      .update({ order_index: position })
      .eq('id', link.id);
    if (updateError) throw new Error(updateError.message);
  }
}
