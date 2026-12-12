import { CheckCircle2 } from 'lucide-react';
import {
  formatPoints,
  type CompositionSuggestion,
} from '@/lib/score-distribution';

type Props = {
  /** Nota total informada pelo professor. */
  maxScore: number;
  /** As duas composições sugeridas (regra geral 40% + 60%). */
  suggestions: CompositionSuggestion[];
  /** Marca a opção já aplicada/escolhida, quando houver. */
  isSelected?: (suggestion: CompositionSuggestion) => boolean;
  /** Toque numa opção: preenche quantidades e valores. */
  onSelect: (suggestion: CompositionSuggestion, index: number) => void;
};

function scoresSummary(scores: string[], value: number): string {
  const unique = [...new Set(scores)];
  if (unique.length <= 1) return formatPoints(value);
  return `${formatPoints(Number(unique[unique.length - 1]))} ou ${formatPoints(Number(unique[0]))}`;
}

/**
 * Regra geral 40/60: duas composições com valores redondos cravando na
 * nota total, grandes e tocáveis, logo abaixo da nota total.
 */
export function CompositionSuggestions({ maxScore, suggestions, isSelected, onSelect }: Props) {
  if (suggestions.length === 0) return null;
  const labels = ['Opção A', 'Opção B'];
  return (
    <div className="mt-5">
      <p className="label-field">
        Regra geral: objetivas 40% + discursivas 60% — escolha uma composição
        <span className="ml-2 text-sm font-normal text-navy-400">
          (valores redondos, cravando em {formatPoints(maxScore)}; depois você pode ajustar
          quantidades e valores)
        </span>
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {suggestions.map((s, i) => {
          const selected = isSelected?.(s) ?? false;
          return (
            <button
              key={`${s.numObjective}-${s.numDiscursive}-${s.objectiveValue}-${s.discursiveValue}`}
              type="button"
              onClick={() => onSelect(s, i)}
              aria-pressed={selected}
              className={`rounded-xl border-2 p-5 text-left transition-all ${
                selected
                  ? 'border-teal-600 bg-teal-50 ring-2 ring-teal-500/20'
                  : 'border-navy-100 bg-white hover:border-teal-400'
              }`}
            >
              <span className="flex items-center justify-between font-display text-xl font-bold text-navy-900">
                {labels[i] ?? `Opção ${i + 1}`}
                {selected && <CheckCircle2 size={22} className="text-teal-600" />}
              </span>
              <span className="mt-2 block text-lg leading-relaxed text-navy-800">
                <strong>
                  {s.numObjective} objetivas × {scoresSummary(s.objectiveScores, s.objectiveValue)}{' '}
                  = {formatPoints(s.objectiveTotal)}
                </strong>{' '}
                (40%)
                <br />
                <strong>
                  {s.numDiscursive} discursivas ×{' '}
                  {scoresSummary(s.discursiveScores, s.discursiveValue)} ={' '}
                  {formatPoints(s.discursiveTotal)}
                </strong>{' '}
                (60%)
              </span>
              <span className="mt-2 block text-base font-semibold text-teal-700">
                Total cravado: {formatPoints(s.total)} pontos
                {selected ? ' — aplicada' : ' — toque para aplicar'}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
