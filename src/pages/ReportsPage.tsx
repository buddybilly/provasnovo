import { ModuleScaffold } from '@/components/ModuleScaffold';
import { BarChart3 } from 'lucide-react';

export function ReportsPage() {
  return (
    <ModuleScaffold
      icon={BarChart3}
      title="Relatórios"
      description="Análise de desempenho por turma, disciplina e avaliação."
      statusLabel="Relatórios — em desenvolvimento"
      statusNote="O módulo de relatórios utilizará os dados de respostas, notas e histórico de questões para gerar análises de desempenho. Será implementado na próxima etapa."
    />
  );
}
