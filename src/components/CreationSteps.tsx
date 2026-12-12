import { Check } from 'lucide-react';
import { CreationTimeline, type CreationCounters } from '@/components/CreationTimeline';

/**
 * Guia da construção da avaliação.
 *
 * Em telas largas é a COLUNA ESQUERDA fixa (sticky): a linha do tempo
 * completa fica visível o tempo todo enquanto o professor constrói a
 * prova à direita, com o estado de cada etapa e os contadores.
 * No celular vira um bloco compacto no topo (passo atual + contadores),
 * sem esconder as ações principais.
 *
 * Uso: a página envolve o conteúdo em
 *   <div className="lg:grid lg:grid-cols-[320px_minmax(0,1fr)] lg:items-start lg:gap-6">
 *     <CreationSteps ... />
 *     <div className="mt-6 space-y-6 lg:mt-0"> ...conteúdo... </div>
 *   </div>
 */
const STEPS = [
  { n: 1, label: 'Identificação' },
  { n: 2, label: 'Configuração e valores' },
  { n: 3, label: 'Questões' },
] as const;

type Props = {
  /** Passo atual: 1 identificação, 2 configuração, 3 questões. */
  current: 1 | 2 | 3;
  /** Voltar para a identificação (só faz sentido nos passos 2 e 3). */
  onGoIdentification?: () => void;
  /** Voltar para a configuração (só faz sentido no passo 3). */
  onGoConfig?: () => void;
  /** Contadores ao vivo: questões por tipo, totais e nota total. */
  counters?: CreationCounters;
};

export function CreationSteps({ current, onGoIdentification, onGoConfig, counters }: Props) {
  const activeTimelineSteps = current === 1 ? [1] : current === 2 ? [2] : [3, 4, 5, 6];
  const handlers: Record<number, (() => void) | undefined> = {
    1: current > 1 ? onGoIdentification : undefined,
    2: current > 2 ? onGoConfig : undefined,
    3: undefined,
  };

  return (
    <aside className="card p-4 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:overflow-y-auto lg:p-5">
      <p className="font-display text-lg font-bold text-navy-900">
        Passo {current} de 3 — {STEPS[current - 1].label}
      </p>

      {/* Passos tocáveis para voltar */}
      <div className="mt-3 flex flex-wrap items-center gap-2 lg:flex-col lg:items-stretch">
        {STEPS.map((step) => {
          const done = step.n < current;
          const active = step.n === current;
          const onClick = handlers[step.n];
          const classes = `flex items-center gap-2 rounded-lg px-3.5 py-2 text-base ${
            active
              ? 'bg-teal-600 font-bold text-white'
              : done
                ? 'bg-teal-50 font-semibold text-teal-800'
                : 'bg-navy-100 font-medium text-navy-500'
          } ${onClick ? 'cursor-pointer transition-colors hover:bg-teal-100' : ''}`;
          const content = (
            <>
              {done ? (
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-600 text-white">
                  <Check size={15} strokeWidth={3} />
                </span>
              ) : (
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                    active ? 'bg-white text-teal-700' : 'bg-white text-navy-500'
                  }`}
                >
                  {step.n}
                </span>
              )}
              {step.label}
              {onClick && <span className="ml-auto text-sm font-normal opacity-70">voltar</span>}
            </>
          );
          return onClick ? (
            <button
              key={step.n}
              type="button"
              onClick={onClick}
              className={classes}
              title={`Voltar para ${step.label.toLowerCase()}`}
            >
              {content}
            </button>
          ) : (
            <span key={step.n} className={classes}>
              {content}
            </span>
          );
        })}
      </div>

      <p className="mt-3 text-sm text-navy-500">
        {current === 1 &&
          'Preencha os dados da prova e a nota total. Depois toque no botão verde no fim da tela.'}
        {current === 2 &&
          'Defina quantidades, nota total e valores inteiros. Regra geral: objetivas 40% + discursivas 60%, com duas composições de valores redondos. Depois salve e vá para as questões.'}
        {current === 3 &&
          'Insira as questões que você já tem, complemente o que faltar e, no fim, salve e entregue.'}
      </p>

      {/* Celular: guia compacto no topo */}
      <div className="mt-4 border-t border-navy-100 pt-4 lg:hidden">
        <CreationTimeline activeSteps={activeTimelineSteps} counters={counters} compact />
      </div>

      {/* Telas largas: linha do tempo completa, fixa na coluna esquerda */}
      <div className="mt-5 hidden border-t border-navy-100 pt-5 lg:block">
        <p className="mb-4 text-base font-bold text-navy-900">Guia da construção</p>
        <CreationTimeline activeSteps={activeTimelineSteps} counters={counters} />
      </div>
    </aside>
  );
}
