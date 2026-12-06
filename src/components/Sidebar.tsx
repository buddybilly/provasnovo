import {
  LayoutDashboard,
  FilePlus2,
  BookOpen,
  Layers,
  GraduationCap,
  Users,
  FileText,
  Camera,
  Bot,
  CheckSquare,
  BarChart3,
  FileDown,
  Building2,
  Settings,
  UserPlus,
  LogOut,
  X,
  Menu,
} from 'lucide-react';
import { Logo } from '@/components/Logo';
import { useAuth } from '@/context/AuthContext';

export type NavKey =
  | 'dashboard'
  | 'criar-avaliacao'
  | 'criar-exame-final'
  | 'banco-questoes'
  | 'disciplinas'
  | 'turmas'
  | 'alunos'
  | 'avaliacoes'
  | 'correcao-camera'
  | 'correcao-ia'
  | 'gabaritos'
  | 'relatorios'
  | 'pdfs'
  | 'cabecalho'
  | 'configuracoes'
  | 'usuarios';

type NavItem = {
  key: NavKey;
  label: string;
  icon: typeof LayoutDashboard;
  group: string;
};

const navItems: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, group: 'Principal' },
  { key: 'criar-avaliacao', label: 'Criar nova avaliação', icon: FilePlus2, group: 'Principal' },
  { key: 'avaliacoes', label: 'Avaliações cadastradas', icon: FileText, group: 'Principal' },

  { key: 'banco-questoes', label: 'Banco de questões', icon: BookOpen, group: 'Acadêmico' },
  { key: 'disciplinas', label: 'Disciplinas', icon: Layers, group: 'Acadêmico' },
  { key: 'turmas', label: 'Turmas', icon: GraduationCap, group: 'Acadêmico' },
  { key: 'alunos', label: 'Alunos', icon: Users, group: 'Acadêmico' },

  { key: 'correcao-camera', label: 'Correção de Provas', icon: Camera, group: 'Correção' },
  { key: 'correcao-ia', label: 'Correção discursiva por IA', icon: Bot, group: 'Correção' },
  { key: 'gabaritos', label: 'Gabaritos', icon: CheckSquare, group: 'Correção' },

  { key: 'relatorios', label: 'Relatórios', icon: BarChart3, group: 'Documentos' },
  { key: 'pdfs', label: 'Central de PDFs', icon: FileDown, group: 'Documentos' },
  { key: 'cabecalho', label: 'Cabeçalho institucional', icon: Building2, group: 'Documentos' },

  { key: 'configuracoes', label: 'Configurações', icon: Settings, group: 'Sistema' },
  { key: 'usuarios', label: 'Usuários', icon: UserPlus, group: 'Sistema' },
];

type Props = {
  active: NavKey;
  onNavigate: (key: NavKey) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
};

export function Sidebar({ active, onNavigate, mobileOpen, onCloseMobile }: Props) {
  const { profile, signOut } = useAuth();

  const groups = Array.from(new Set(navItems.map((i) => i.group)));

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-navy-950/50 backdrop-blur-sm lg:hidden"
          onClick={onCloseMobile}
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 flex-col bg-navy-900 text-navy-100 transition-transform duration-300 lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-navy-800 px-5">
          <Logo size="sm" className="[&_span]:text-white [&_.text-teal-600]:text-teal-400" />
          <button
            onClick={onCloseMobile}
            className="rounded-lg p-1.5 text-navy-400 hover:bg-navy-800 hover:text-white lg:hidden"
          >
            <X size={20} />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4">
          {groups.map((group) => (
            <div key={group} className="mb-5">
              <p className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-navy-500">
                {group}
              </p>
              <ul className="space-y-0.5">
                {navItems
                  .filter((i) => i.group === group)
                  .map((item) => {
                    const Icon = item.icon;
                    const isActive = active === item.key;
                    return (
                      <li key={item.key}>
                        <button
                          onClick={() => {
                            onNavigate(item.key);
                            onCloseMobile();
                          }}
                          className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-all ${
                            isActive
                              ? 'bg-teal-600 text-white shadow-sm'
                              : 'text-navy-300 hover:bg-navy-800 hover:text-white'
                          }`}
                        >
                          <Icon size={18} strokeWidth={2} className="shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </button>
                      </li>
                    );
                  })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="border-t border-navy-800 p-3">
          <div className="flex items-center gap-3 rounded-lg px-3 py-2">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-600 text-sm font-semibold text-white">
              {profile?.full_name?.charAt(0).toUpperCase() ?? 'P'}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-white">
                {profile?.full_name ?? 'Professor(a)'}
              </p>
              <p className="truncate text-xs text-navy-400">Professor(a)</p>
            </div>
            <button
              onClick={signOut}
              title="Sair"
              className="rounded-lg p-2 text-navy-400 transition-colors hover:bg-navy-800 hover:text-red-400"
            >
              <LogOut size={18} />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}

export function MobileMenuButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="rounded-lg p-2 text-navy-600 hover:bg-navy-100 lg:hidden"
    >
      <Menu size={22} />
    </button>
  );
}
