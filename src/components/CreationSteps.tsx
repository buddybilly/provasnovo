import { Check } from 'lucide-react';

/**
 * Indicador de progresso da criação de avaliação/exame.
 * Sempre o mesmo nas três telas, para o professor saber onde está:
 * Passo 1 de 3 — Identificação · Passo 2 de 3 — Configuração ·
 * Passo 3 de 3 — Questões. Passos concluídos ganham um ✓ e, quando
 * há para onde voltar, podem ser tocados para voltar.
 */
const STEPS = [
  { n: 1, label: 'Identificação' },
  { n: 2, label: 'Configuração' },
  { n: 3, label: 'Questões' },
] as const;

type Props = {
  /** Passo atual: 1 identificação, 2 configuração, 3 questões. */
  current: 1 | 2 | 3;
  /** Voltar para a identificação (só faz sentido nos passos 2 e 3). */
  onGoIdentification?: () => void;
  /** Voltar para a configuração (só faz sentido no passo 3). */
  onGoConfig?: () => void;
};

export function CreationSteps({ current, onGoIdentification, onGoConfig }: Props) {
  const handlers: Record<number, (() => void) | undefined> = {
    1: current > 1 ? onGoIdentification : undefined,
    2: current > 2 ? onGoConfig : undefined,
    3: undefined,
  };

  return (
    <div className="card p-4">
      <p className="font-display text-lg font-bold text-navy-900">
        Passo {current} de 3 — {STEPS[current - 1].label}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {STEPS.map((step, i) => {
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
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-teal-600 text-white">
                  <Check size={15} strokeWidth={3} />
                </span>
              ) : (
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-full text-sm font-bold ${
                    active ? 'bg-white text-teal-700' : 'bg-white text-navy-500'
                  }`}
                >
                  {step.n}
                </span>
              )}
              {step.label}
            </>
          );
          return (
            <span key={step.n} className="flex items-center gap-2">
              {i > 0 && <span className="text-navy-300" aria-hidden="true">→</span>}
              {onClick ? (
                <button type="button" onClick={onClick} className={classes} title={`Voltar para ${step.label.toLowerCase()}`}>
                  {content}
                </button>
              ) : (
                <span className={classes}>{content}</span>
              )}
            </span>
          );
        })}
      </div>
      <p className="mt-2 text-sm text-navy-500">
        {current === 1 && 'Preencha os dados da prova e toque no botão verde no fim da tela para continuar.'}
        {current === 2 && 'Diga quantas questões a prova terá e o valor de cada uma. Depois toque em "Salvar configuração e ir para as questões".'}
        {current === 3 && 'Insira as questões que você já tem, complemente o que faltar e, no fim, salve e entregue.'}
      </p>
    </div>
  );
}
