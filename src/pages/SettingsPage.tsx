import { ModuleScaffold } from '@/components/ModuleScaffold';
import { Settings } from 'lucide-react';

export function SettingsPage() {
  return (
    <ModuleScaffold
      icon={Settings}
      title="Configurações"
      description="Preferências da conta e da plataforma."
      statusLabel="Configurações — em desenvolvimento"
      statusNote="As configurações de perfil, preferências de geração de provas, integração com IA e personalização da plataforma serão implementadas na próxima etapa."
    />
  );
}
