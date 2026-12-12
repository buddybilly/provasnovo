/**
 * Regra de valores das avaliações e exames (pedido do Francisco, 2026-12-12):
 *
 * - As discursivas valem 50% ou 60% da nota total (o professor seleciona;
 *   padrão 50%). As objetivas valem o restante (50% ou 40%).
 * - NENHUM valor de questão é quebrado: todos os valores são números
 *   INTEIROS de pontos, sem centavos nem decimais.
 * - Quando a divisão de um bloco não é exata, a diferença é distribuída
 *   de 1 em 1 ponto nas primeiras questões do bloco, somando exatamente
 *   o total do bloco. Ex.: 5.000 ÷ 6 discursivas = 834 + 834 + 833×4.
 *   Exame final continua fechando: 20 × 250 + 6 discursivas = 10.000.
 */

export type DiscursivePercent = 50 | 60;

export const DISCURSIVE_PERCENT_OPTIONS: DiscursivePercent[] = [50, 60];

/** Totais inteiros de cada bloco para uma nota máxima e um percentual. */
export function blockTotals(
  maxScore: number,
  discursivePercent: DiscursivePercent,
): { objectiveTotal: number; discursiveTotal: number } {
  const total = Math.max(0, Math.round(maxScore));
  const discursiveTotal = Math.round((total * discursivePercent) / 100);
  return { objectiveTotal: total - discursiveTotal, discursiveTotal };
}

/**
 * Divide um total inteiro em `count` valores INTEIROS o mais iguais
 * possível, somando exatamente o total. O resto (sempre menor que
 * `count`) vira +1 ponto nas primeiras questões — nunca fração.
 * Retorna strings de inteiros (formato dos inputs e da tabela).
 */
export function splitIntegerTotal(total: number, count: number): string[] {
  if (count <= 0) return [];
  const whole = Math.max(0, Math.round(total));
  const base = Math.floor(whole / count);
  const remainder = whole - base * count;
  return Array.from({ length: count }, (_, i) => String(base + (i < remainder ? 1 : 0)));
}

/**
 * Total das discursivas a partir do total das objetivas, na proporção
 * escolhida (50% → igual; 60% → 1,5× o total das objetivas), inteiro.
 */
export function discursiveTotalForObjectiveTotal(
  objectiveTotal: number,
  discursivePercent: DiscursivePercent,
): number {
  const objectivePercent = 100 - discursivePercent;
  return Math.round((Math.max(0, objectiveTotal) * discursivePercent) / objectivePercent);
}

/** Total das objetivas a partir do total das discursivas (inverso). */
export function objectiveTotalForDiscursiveTotal(
  discursiveTotal: number,
  discursivePercent: DiscursivePercent,
): number {
  const objectivePercent = 100 - discursivePercent;
  return Math.round((Math.max(0, discursiveTotal) * objectivePercent) / discursivePercent);
}

/** Valores inteiros de cada discursiva para o total do bloco delas. */
export function discursiveScoresForBlockTotal(
  discursiveTotal: number,
  discursiveCount: number,
): string[] {
  return splitIntegerTotal(discursiveTotal, discursiveCount);
}

/**
 * Valores inteiros de cada discursiva a partir do total das objetivas
 * e do percentual escolhido.
 */
export function discursiveScoresForObjectiveTotal(
  objectiveTotal: number,
  discursiveCount: number,
  discursivePercent: DiscursivePercent = 50,
): string[] {
  return splitIntegerTotal(
    discursiveTotalForObjectiveTotal(objectiveTotal, discursivePercent),
    discursiveCount,
  );
}

/**
 * Valor inteiro sugerido de cada objetiva para fechar a nota máxima na
 * proporção escolhida (primeiro valor da divisão; algumas podem diferir
 * de 1 ponto quando a divisão não é exata).
 */
export function suggestedObjectiveValue(
  maxScore: number,
  objectiveCount: number,
  discursivePercent: DiscursivePercent = 50,
): number {
  if (objectiveCount <= 0) return 0;
  const { objectiveTotal } = blockTotals(maxScore, discursivePercent);
  return Math.floor(objectiveTotal / objectiveCount);
}

/** Valor inteiro sugerido de cada discursiva para fechar a nota máxima. */
export function suggestedDiscursiveValue(
  maxScore: number,
  discursiveCount: number,
  discursivePercent: DiscursivePercent = 50,
): number {
  if (discursiveCount <= 0) return 0;
  const { discursiveTotal } = blockTotals(maxScore, discursivePercent);
  return Math.floor(discursiveTotal / discursiveCount);
}

/** Um valor de questão só é válido se for inteiro maior que zero. */
export function isIntegerScore(value: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value) && value > 0;
}

/**
 * Lê um campo de valor: aceita só dígitos (com separador de milhar
 * opcional). Retorna null se houver fração/decimal — valor quebrado
 * não é aceito em nenhum tipo de questão.
 */
export function parseIntegerScoreInput(raw: string): number | null {
  const cleaned = raw.trim().replace(/\./g, '').replace(/\s/g, '');
  if (!/^\d+$/.test(cleaned)) return null;
  const value = parseInt(cleaned, 10);
  return Number.isFinite(value) ? value : null;
}

/** Formata pontos em pt-BR, sempre inteiro: 5000 → "5.000". */
export function formatPoints(value: number): string {
  return Math.round(value).toLocaleString('pt-BR', { maximumFractionDigits: 0 });
}

// --- Compatibilidade com código antigo (não usar em código novo) ---

/** @deprecated Valores agora são inteiros; mantido só para compatibilidade. */
export function toCents(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100);
}

/** @deprecated Valores agora são inteiros; mantido só para compatibilidade. */
export function fromCents(cents: number): number {
  return cents / 100;
}

/**
 * @deprecated Use splitIntegerTotal. Mantido para compatibilidade:
 * divide o total (em pontos) em valores inteiros somando exato.
 */
export function splitTotalWithLastRemainder(total: number, count: number): string[] {
  return splitIntegerTotal(total, count);
}
