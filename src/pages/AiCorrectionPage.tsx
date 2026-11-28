import { ModuleScaffold } from '@/components/ModuleScaffold';
import { Bot } from 'lucide-react';

export function AiCorrectionPage() {
  return (
    <ModuleScaffold
      icon={Bot}
      title="Correção discursiva por IA"
      description="Análise de respostas discursivas conforme espelho de correção."
      statusLabel="Integração com IA — em desenvolvimento"
      statusNote="O módulo de correção discursiva exibirá nota sugerida, critérios atendidos e não atendidos, e justificativa de pontuação. A nota só será publicada após aprovação do professor. A integração com a API de inteligência artificial será implementada na próxima etapa."
    />
  );
}
