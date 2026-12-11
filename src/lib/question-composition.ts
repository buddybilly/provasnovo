import type { QuestionItem } from '@/types/database';

export type QuestionType = 'objetiva' | 'discursiva';

export interface TypeCounts {
  objetiva: number;
  discursiva: number;
}

export function countQuestionTypes<T>(
  items: readonly T[],
  getType: (item: T) => string | null | undefined,
): TypeCounts {
  return {
    objetiva: items.filter((item) => getType(item) !== 'discursiva').length,
    discursiva: items.filter((item) => getType(item) === 'discursiva').length,
  };
}

export function formatTypeCounts(counts: TypeCounts): string {
  return `${counts.objetiva} objetiva(s) + ${counts.discursiva} discursiva(s)`;
}

export interface GeneratedMatch {
  raw: Record<string, unknown>;
  item: QuestionItem;
}

export interface GeneratedMatchResult {
  matches: GeneratedMatch[];
  missingItems: QuestionItem[];
  rejectedCount: number;
}

/**
 * Casa cada questão devolvida pela IA com um item pedido DO MESMO TIPO.
 *
 * A posição na resposta não é confiável: a IA pode reordenar as questões.
 * Preferimos o índice devolvido quando ele aponta para um item ainda livre
 * do mesmo tipo; senão usamos o primeiro item livre daquele tipo. Questão
 * excedente ou de tipo que não foi pedido é rejeitada — nunca ocupa o lugar
 * de uma discursiva (ou objetiva) faltante.
 */
export function matchGeneratedQuestions(
  rawQuestions: readonly Record<string, unknown>[],
  requestedItems: readonly QuestionItem[],
): GeneratedMatchResult {
  const unmatched = [...requestedItems];
  const matches: GeneratedMatch[] = [];
  let rejectedCount = 0;

  for (const raw of rawQuestions) {
    const rawType: QuestionType = raw.type === 'discursiva' ? 'discursiva' : 'objetiva';
    const rawIndex = typeof raw.index === 'number' ? raw.index : null;
    let matchPosition = unmatched.findIndex(
      (item) => item.type === rawType && rawIndex !== null && item.index === rawIndex,
    );
    if (matchPosition < 0) {
      matchPosition = unmatched.findIndex((item) => item.type === rawType);
    }
    if (matchPosition < 0) {
      rejectedCount++;
      continue;
    }
    const [item] = unmatched.splice(matchPosition, 1);
    matches.push({ raw, item });
  }

  return { matches, missingItems: unmatched, rejectedCount };
}
