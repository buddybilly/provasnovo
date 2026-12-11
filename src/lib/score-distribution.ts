/**
 * Regra de valores 50/50 das avaliações e exames:
 * as objetivas somam metade da prova e as discursivas somam a outra metade.
 *
 * O professor atribui o valor de cada objetiva; o app calcula o valor de
 * cada discursiva dividindo o total das objetivas pelo número de
 * discursivas. A divisão é feita em centavos e a ÚLTIMA discursiva absorve
 * o resto, para fechar o total exato.
 * Ex.: 20 objetivas × 250 = 5.000; 6 discursivas → 833,33 × 5 + 833,35.
 */

export function toCents(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100);
}

export function fromCents(cents: number): number {
  return cents / 100;
}

/** Formata pontos em pt-BR: 5000 → "5.000"; 833.33 → "833,33". */
export function formatPoints(value: number): string {
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Divide um total (em centavos) em `count` valores iguais com 2 casas;
 * a última parte absorve o resto dos centavos.
 * Retorna os valores como strings com ponto decimal (formato dos inputs).
 */
export function splitTotalWithLastRemainder(totalCents: number, count: number): string[] {
  if (count <= 0) return [];
  const base = Math.floor(totalCents / count);
  const last = totalCents - base * (count - 1);
  return Array.from({ length: count }, (_, i) =>
    fromCents(i === count - 1 ? last : base).toFixed(2),
  );
}

/** Valor de cada discursiva para o total delas igualar o total das objetivas. */
export function discursiveScoresForObjectiveTotal(
  objectiveTotal: number,
  discursiveCount: number,
): string[] {
  return splitTotalWithLastRemainder(toCents(objectiveTotal), discursiveCount);
}

/**
 * Valor sugerido de cada objetiva para fechar a nota máxima em 50/50:
 * metade da nota máxima dividida pelo número de objetivas.
 */
export function suggestedObjectiveValue(maxScore: number, objectiveCount: number): number {
  if (objectiveCount <= 0) return 0;
  return maxScore / 2 / objectiveCount;
}
