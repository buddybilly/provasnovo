import { ModuleScaffold } from '@/components/ModuleScaffold';
import { Building2 } from 'lucide-react';

export function InstitutionHeaderPage() {
  return (
    <ModuleScaffold
      icon={Building2}
      title="Cabeçalho institucional"
      description="Personalização do cabeçalho das avaliações com logo e textos."
      statusLabel="Cabeçalho institucional — em desenvolvimento"
      statusNote="O módulo permitirá importar modelo DOCX/PDF, inserir logotipo, configurar textos institucionais e campos de identificação, com pré-visualização e armazenamento do modelo padrão. O cabeçalho original do professor será sempre preservado. Implementação na próxima etapa."
    />
  );
}
