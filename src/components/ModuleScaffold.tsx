import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Clock } from 'lucide-react';

type Props = {
  icon: LucideIcon;
  title: string;
  description: string;
  actions?: ReactNode;
  statusLabel?: string;
  statusNote?: string;
  children?: ReactNode;
};

export function ModuleScaffold({
  icon: Icon,
  title,
  description,
  actions,
  statusLabel = 'Em desenvolvimento',
  statusNote,
  children,
}: Props) {
  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <Icon size={24} strokeWidth={2} />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">{title}</h1>
            <p className="text-sm text-navy-500">{description}</p>
          </div>
        </div>
        {actions}
      </div>

      {children}

      <div className="card border-dashed border-navy-200 p-8 text-center">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-amber-50 text-amber-600">
          <Clock size={28} />
        </div>
        <h3 className="font-display text-lg font-semibold text-navy-900">{statusLabel}</h3>
        <p className="mx-auto mt-2 max-w-md text-sm text-navy-500">
          {statusNote ??
            'Este módulo faz parte da arquitetura da plataforma e será implementado em uma próxima etapa. A estrutura e o banco de dados já estão preparados.'}
        </p>
      </div>
    </div>
  );
}
