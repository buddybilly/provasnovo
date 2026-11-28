import { ModuleScaffold } from '@/components/ModuleScaffold';
import { CheckSquare } from 'lucide-react';

export function AnswerKeysPage() {
  return (
    <ModuleScaffold
      icon={CheckSquare}
      title="Gabaritos"
      description="Alternativas corretas, justificativas e respostas esperadas."
      statusLabel="Gabaritos — em desenvolvimento"
      statusNote="Os gabaritos são protegidos por políticas de acesso: alunos não podem visualizar respostas corretas antes da liberação autorizada. A visualização e gerenciamento completo de gabaritos será implementado na próxima etapa."
    />
  );
}
