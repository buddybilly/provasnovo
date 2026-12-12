import { Check } from 'lucide-react';

/**
 * Linha do tempo da confecção de uma avaliação/exame, passo a passo.
 * Guia fixo na coluna esquerda durante a construção (telas largas) e
 * compacto no topo no celular. Também aparece no Dashboard.
 */
const TIMELINE_STEPS = [
  {
    title: 'Identificação',
    description: 'Nome da prova, disciplina, turma, professores e data.',
  },
  {
    title: 'Configuração e valores',
    description:
      'Quantas objetivas e discursivas, nota total e valores inteiros: regra geral objetivas 40% + discursivas 60%, valores redondos.',
  },
  {
    title: 'Inserir as questões que você já tem',
    description: 'Questões recebidas de colegas ou escritas por você.',
  },
  {
    title: 'Complementar a avaliação',
    description: 'A IA cria só as questões que faltam: do material que você enviar ou por IA pura.',
  },
  {
    title: 'Salvar as questões',
    description: 'Confira o contador: objetivas e discursivas na quantidade certa.',
  },
  {
    title: 'Entregar a avaliação',
    description: 'Com a prova completa e salva, toque em entregar.',
  },
  {
    title: 'Imprimir',
    description: 'Folha otimizada para celular, 1 página A4, escala 100% (tamanho real).',
  },
  {
    title: 'Corrigir pelo celular',
    description: 'Fotografe a folha de respostas preenchida pelo aluno.',
  },
] as const;

export type CreationCounters = {
  objective?: number;
  discursive?: number;
  maxScore?: number;
  objectiveTotal?: number;
  discursiveTotal?: number;
  discursivePercent?: number;
};

type Props = {
  /** Etapas da linha do tempo correspondentes à tela atual (destacadas). */
  activeSteps?: number[];
  /** Contadores ao vivo da construção (questões e valores). */
  counters?: CreationCounters;
  /** Versão compacta (celular): só etapa atual, próxima e contadores. */
  compact?: boolean;
};

const fmt = (n: number) => Math.round(n).toLocaleString('pt-BR');

export function CreationTimeline({ activeSteps = [], counters, compact = false }: Props) {
  const firstActive = activeSteps[0] ?? 0;
  const hasCounters =
    counters &&
    (counters.objective !== undefined ||
      counters.discursive !== undefined ||
      counters.maxScore !== undefined);

  const countersBox = hasCounters ? (
    <div className="mt-4 rounded-xl bg-navy-900 p-4 text-white">
      <p className="text-xs font-bold uppercase tracking-wide text-teal-300">Contador da prova</p>
      <div className="mt-2 space-y-1.5 text-base">
        {counters.objective !== undefined && (
          <p>
            Objetivas: <strong>{counters.objective}</strong>
            {counters.objectiveTotal !== undefined && (
              <span className="text-navy-200"> · {fmt(counters.objectiveTotal)} pontos</span>
            )}
          </p>
        )}
        {counters.discursive !== undefined && (
          <p>
            Discursivas: <strong>{counters.discursive}</strong>
            {counters.discursiveTotal !== undefined && (
              <span className="text-navy-200"> · {fmt(counters.discursiveTotal)} pontos</span>
            )}
            {counters.discursivePercent !== undefined && counters.discursive > 0 && (
              <span className="text-teal-300"> ({counters.discursivePercent}% da nota)</span>
            )}
          </p>
        )}
        {counters.maxScore !== undefined && (
          <p className="border-t border-white/20 pt-1.5">
            Nota total: <strong className="text-lg">{fmt(counters.maxScore)}</strong>
          </p>
        )}
      </div>
    </div>
  ) : null;

  if (compact) {
    const current = TIMELINE_STEPS[firstActive - 1];
    const next = TIMELINE_STEPS[firstActive];
    return (
      <div>
        {current && (
          <p className="text-base text-navy-700">
            <strong className="text-navy-900">
              Etapa {firstActive}: {current.title}
            </strong>
            {next && <span className="text-navy-500"> · depois: {next.title}</span>}
          </p>
        )}
        {countersBox}
      </div>
    );
  }

  return (
    <div>
      <ol className="relative space-y-4">
        <span aria-hidden="true" className="absolute bottom-4 left-[17px] top-4 w-0.5 bg-teal-100" />
        {TIMELINE_STEPS.map((step, i) => {
          const n = i + 1;
          const active = activeSteps.includes(n);
          const done = firstActive > 0 && n < firstActive;
          return (
            <li key={step.title} className="relative flex items-start gap-3.5">
              <span
                className={`z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-base font-bold ${
                  active
                    ? 'bg-teal-600 text-white ring-4 ring-teal-100'
                    : done
                      ? 'bg-teal-600 text-white'
                      : 'border-2 border-teal-200 bg-white text-teal-700'
                }`}
              >
                {done ? <Check size={17} strokeWidth={3} /> : n}
              </span>
              <div
                className={`min-w-0 pt-1 ${active ? '-my-1 flex-1 rounded-lg bg-teal-50 px-3 py-2' : ''}`}
              >
                <p
                  className={`text-base ${active ? 'font-bold text-navy-900' : 'font-semibold text-navy-800'}`}
                >
                  {step.title}
                  {active && (
                    <span className="ml-2 rounded-full bg-teal-600 px-2 py-0.5 align-middle text-xs font-bold text-white">
                      Você está aqui
                    </span>
                  )}
                </p>
                <p className="text-sm text-navy-500">{step.description}</p>
              </div>
            </li>
          );
        })}
      </ol>
      {countersBox}
    </div>
  );
}
