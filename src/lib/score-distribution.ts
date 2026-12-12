/**
 * Regra de valores das avaliações e exames (pedido do Francisco, 2026-12-12):
 *
 * - REGRA GERAL (2026-12-12, noite): objetivas = 40% da prova e
 *   discursivas = 60% da nota total. A alternativa 50%/50% continua
 *   disponível como opção secundária; o padrão novo é 40/60.
 * - Conforme a nota total informada, o app sugere DUAS composições
 *   (quantas objetivas × valor + quantas discursivas × valor) com
 *   valores REDONDOS por questão, cravando exatamente na nota total.
 * - NENHUM valor de questão é quebrado: todos os valores são números
 *   INTEIROS de pontos, sem centavos nem decimais.
 * - Quando a divisão de um bloco não é exata, a diferença é distribuída
 *   de 1 em 1 ponto nas primeiras questões do bloco, somando exatamente
 *   o total do bloco. Ex.: 5.000 ÷ 6 discursivas = 834 + 834 + 833×4.
 *   Exame final continua fechando: 20 × 250 + 6 discursivas = 10.000.
 */

export type DiscursivePercent = 50 | 60;

export const DISCURSIVE_PERCENT_OPTIONS: DiscursivePercent[] = [60, 50];

/** Percentual padrão das discursivas na regra geral: 60%. */
export const DEFAULT_DISCURSIVE_PERCENT: DiscursivePercent = 60;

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
  discursivePercent: DiscursivePercent = DEFAULT_DISCURSIVE_PERCENT,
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
  discursivePercent: DiscursivePercent = DEFAULT_DISCURSIVE_PERCENT,
): number {
  if (objectiveCount <= 0) return 0;
  const { objectiveTotal } = blockTotals(maxScore, discursivePercent);
  return Math.floor(objectiveTotal / objectiveCount);
}

/** Valor inteiro sugerido de cada discursiva para fechar a nota máxima. */
export function suggestedDiscursiveValue(
  maxScore: number,
  discursiveCount: number,
  discursivePercent: DiscursivePercent = DEFAULT_DISCURSIVE_PERCENT,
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

// --- Sugestões de composição 40/60 com valores redondos ---

/** Uma composição sugerida: quantidades × valores cravando na nota total. */
export interface CompositionSuggestion {
  numObjective: number;
  /** Valor de cada objetiva (uniforme nas sugestões redondas). */
  objectiveValue: number;
  objectiveTotal: number;
  numDiscursive: number;
  /** Valor de cada discursiva (uniforme nas sugestões redondas). */
  discursiveValue: number;
  discursiveTotal: number;
  /** objectiveTotal + discursiveTotal — sempre igual à nota total. */
  total: number;
  /** Valores individuais (iguais entre si, salvo no fallback inteiro). */
  objectiveScores: string[];
  discursiveScores: string[];
  /** true quando cada tipo tem um único valor redondo para todas. */
  uniform: boolean;
}

/** Quão "redondo" é um valor: múltiplo de 100 > 50 > 25 > 10 > 5 > par. */
function roundnessScore(value: number): number {
  if (value % 100 === 0) return 36;
  if (value % 50 === 0) return 30;
  if (value % 25 === 0) return 25;
  if (value % 10 === 0) return 20;
  if (value % 5 === 0) return 14;
  if (value % 2 === 0) return 3;
  return 0;
}

function compositionScore(
  total: number,
  numObjective: number,
  objectiveValue: number,
  numDiscursive: number,
  discursiveValue: number,
): number {
  // Quantidades usuais: ~20 objetivas (provas grandes) e 5–6 discursivas.
  const idealObjective = total >= 500 ? 20 : 10;
  let score = roundnessScore(objectiveValue) + roundnessScore(discursiveValue);
  score -= Math.pow((numObjective - idealObjective) / 3.5, 2) * 3;
  score -= Math.pow((numDiscursive - 5.5) / 1.5, 2) * 5;
  if (total >= 1000 && numObjective < 12) score -= 25;
  if (numDiscursive === 6) score += 1; // desempate: 6 discursivas é o usual dele
  if (discursiveValue <= objectiveValue) score -= 30;
  return score;
}

function exactCompositions(
  total: number,
  objectiveTotal: number,
  discursiveTotal: number,
  objRange: [number, number],
  disRange: [number, number],
): CompositionSuggestion[] {
  const found: (CompositionSuggestion & { score: number })[] = [];
  for (let numObjective = objRange[0]; numObjective <= objRange[1]; numObjective++) {
    if (objectiveTotal % numObjective !== 0) continue;
    const objectiveValue = objectiveTotal / numObjective;
    if (!isIntegerScore(objectiveValue)) continue;
    for (let numDiscursive = disRange[0]; numDiscursive <= disRange[1]; numDiscursive++) {
      if (discursiveTotal % numDiscursive !== 0) continue;
      const discursiveValue = discursiveTotal / numDiscursive;
      if (!isIntegerScore(discursiveValue)) continue;
      found.push({
        numObjective,
        objectiveValue,
        objectiveTotal,
        numDiscursive,
        discursiveValue,
        discursiveTotal,
        total,
        objectiveScores: Array.from({ length: numObjective }, () => String(objectiveValue)),
        discursiveScores: Array.from({ length: numDiscursive }, () => String(discursiveValue)),
        uniform: true,
        score: compositionScore(total, numObjective, objectiveValue, numDiscursive, discursiveValue),
      });
    }
  }
  return found.sort((a, b) => b.score - a.score);
}

/**
 * SEMPRE duas opções de composição para a nota total informada, na regra
 * geral objetivas 40% + discursivas 60% (percentual parametrizável),
 * com valores inteiros redondos por questão cravando no total.
 * Ex.: 10.000 → A) 20 × 200 + 6 × 1.000; B) 16 × 250 + 5 × 1.200.
 * Totais "difíceis" (sem divisor redondo nas faixas usuais) ampliam as
 * faixas e, em último caso, dividem em inteiros (+1 nas primeiras),
 * ainda cravando no total e sem valor quebrado.
 */
export function compositionSuggestions(
  maxScore: number,
  discursivePercent: DiscursivePercent = DEFAULT_DISCURSIVE_PERCENT,
): CompositionSuggestion[] {
  const total = Math.round(maxScore);
  if (!Number.isFinite(total) || total < 5) return [];
  const { objectiveTotal, discursiveTotal } = blockTotals(total, discursivePercent);
  if (objectiveTotal < 1 || discursiveTotal < 1) return [];

  let candidates = exactCompositions(total, objectiveTotal, discursiveTotal, [5, 40], [2, 10]);
  // Total pequeno pode precisar de quantidades menores; total grande sem
  // divisor redondo nas faixas usuais usa o fallback inteiro abaixo
  // (melhor 20 + 6 em inteiros do que 1 discursiva de valor estranho).
  if (candidates.length < 2 && total < 100) {
    candidates = exactCompositions(total, objectiveTotal, discursiveTotal, [2, 50], [1, 15]);
  }

  const chosen: CompositionSuggestion[] = [];
  if (candidates.length > 0) {
    chosen.push(candidates[0]);
    if (candidates.length > 1) {
      // Segunda opção distinta, preferindo quantidades diferentes da 1ª.
      const first = candidates[0];
      const rest = candidates.slice(1) as (CompositionSuggestion & { score: number })[];
      const second = rest.reduce((best, c) => {
        const adjusted = (x: CompositionSuggestion & { score: number }) =>
          x.score -
          (x.numObjective === first.numObjective ? 10 : 0) -
          (x.numDiscursive === first.numDiscursive ? 10 : 0);
        return adjusted(c) > adjusted(best) ? c : best;
      }, rest[0]);
      chosen.push(second);
    }
  }

  // Fallback inteiro: garante sempre duas opções cravando no total.
  const fallbackCounts: [number, number][] = [
    [20, 6],
    [16, 5],
  ];
  for (const [wantedObj, wantedDis] of fallbackCounts) {
    if (chosen.length >= 2) break;
    const numObjective = Math.max(1, Math.min(wantedObj, objectiveTotal));
    const numDiscursive = Math.max(1, Math.min(wantedDis, discursiveTotal));
    if (chosen.some((c) => c.numObjective === numObjective && c.numDiscursive === numDiscursive)) {
      continue;
    }
    const objectiveScores = splitIntegerTotal(objectiveTotal, numObjective);
    const discursiveScores = splitIntegerTotal(discursiveTotal, numDiscursive);
    chosen.push({
      numObjective,
      objectiveValue: Number(objectiveScores[0] ?? 0),
      objectiveTotal,
      numDiscursive,
      discursiveValue: Number(discursiveScores[0] ?? 0),
      discursiveTotal,
      total,
      objectiveScores,
      discursiveScores,
      uniform:
        new Set(objectiveScores).size === 1 && new Set(discursiveScores).size === 1,
    });
  }
  return chosen.slice(0, 2);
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
