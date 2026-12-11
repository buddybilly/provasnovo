/**
 * Linha do tempo da confecção de uma avaliação/exame, passo a passo.
 * Guia visual para o professor se orientar na criação, do início à correção.
 * Usado no Dashboard (sempre visível) e durante a criação, pelo botão
 * "Ver guia completo" do indicador de passos.
 */
const TIMELINE_STEPS = [
  {
    title: 'Identificação',
    description: 'Nome da prova, disciplina, turma, professores e data.',
  },
  {
    title: 'Configuração',
    description: 'Quantas objetivas e discursivas, e os valores: objetivas 50% + discursivas 50% da nota.',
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

type Props = {
  /** Etapas da linha do tempo correspondentes à tela atual (destacadas). */
  activeSteps?: number[];
};

export function CreationTimeline({ activeSteps = [] }: Props) {
  return (
    <ol className="relative space-y-4">
      {/* Linha vertical ligando as etapas */}
      <span
        aria-hidden="true"
        className="absolute bottom-4 left-[17px] top-4 w-0.5 bg-teal-100"
      />
      {TIMELINE_STEPS.map((step, i) => {
        const n = i + 1;
        const active = activeSteps.includes(n);
        return (
          <li key={step.title} className="relative flex items-start gap-3.5">
            <span
              className={`z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-base font-bold ${
                active
                  ? 'bg-teal-600 text-white ring-4 ring-teal-100'
                  : 'border-2 border-teal-200 bg-white text-teal-700'
              }`}
            >
              {n}
            </span>
            <div className={`min-w-0 pt-1 ${active ? 'rounded-lg bg-teal-50 px-3 py-2 -my-1 flex-1' : ''}`}>
              <p className={`text-base ${active ? 'font-bold text-navy-900' : 'font-semibold text-navy-800'}`}>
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
  );
}
