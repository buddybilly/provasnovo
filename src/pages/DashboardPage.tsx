import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import {
  FileText,
  BookOpen,
  Users,
  GraduationCap,
  TrendingUp,
  Clock,
  CheckCircle2,
  FilePlus2,
  Camera,
  Bot,
  ArrowRight,
} from 'lucide-react';
import type { NavKey } from '@/components/Sidebar';

type Stats = {
  exams: number;
  questions: number;
  students: number;
  classes: number;
};

export function DashboardPage({ onNavigate }: { onNavigate: (key: NavKey) => void }) {
  const { profile } = useAuth();
  const [stats, setStats] = useState<Stats>({ exams: 0, questions: 0, students: 0, classes: 0 });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function loadStats() {
      const [exams, questions, students, classes] = await Promise.all([
        supabase.from('exams').select('id', { count: 'exact', head: true }),
        supabase.from('questions').select('id', { count: 'exact', head: true }),
        supabase.from('students').select('id', { count: 'exact', head: true }),
        supabase.from('classes').select('id', { count: 'exact', head: true }),
      ]);

      setStats({
        exams: exams.count ?? 0,
        questions: questions.count ?? 0,
        students: students.count ?? 0,
        classes: classes.count ?? 0,
      });
      setLoading(false);
    }
    loadStats();
  }, []);

  const firstName = profile?.full_name?.split(' ')[0] ?? 'Professor(a)';

  const statCards = [
    { label: 'Avaliações', value: stats.exams, icon: FileText, color: 'bg-teal-50 text-teal-700' },
    { label: 'Questões no banco', value: stats.questions, icon: BookOpen, color: 'bg-blue-50 text-blue-700' },
    { label: 'Alunos', value: stats.students, icon: Users, color: 'bg-amber-50 text-amber-700' },
    { label: 'Turmas', value: stats.classes, icon: GraduationCap, color: 'bg-purple-50 text-purple-700' },
  ];

  const quickActions: { key: NavKey; label: string; description: string; icon: typeof FileText }[] = [
    {
      key: 'criar-avaliacao',
      label: 'Criar nova avaliação',
      description: 'Configure e gere uma prova com IA',
      icon: FilePlus2,
    },
    {
      key: 'banco-questoes',
      label: 'Banco de questões',
      description: 'Gerencie questões por disciplina',
      icon: BookOpen,
    },
    {
      key: 'correcao-camera',
      label: 'Correção pela câmera',
      description: 'Leia cartões-resposta pelo smartphone',
      icon: Camera,
    },
    {
      key: 'correcao-ia',
      label: 'Correção discursiva por IA',
      description: 'Avalie respostas abertas com IA',
      icon: Bot,
    },
  ];

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Welcome header */}
      <div className="card overflow-hidden">
        <div className="relative bg-gradient-to-br from-navy-800 to-navy-900 p-6 sm:p-8">
          <div className="absolute -right-20 -top-20 h-64 w-64 rounded-full bg-teal-600/15 blur-3xl" />
          <div className="relative z-10">
            <p className="text-sm font-medium text-teal-400">Bem-vindo(a) de volta</p>
            <h1 className="mt-1 font-display text-2xl font-bold text-white sm:text-3xl">
              {firstName}
            </h1>
            <p className="mt-2 max-w-lg text-sm text-navy-200">
              Gerencie suas avaliações de Odontologia, crie provas com inteligência artificial
              e corrija respostas de forma automatizada.
            </p>
          </div>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <div key={card.label} className="card p-5">
              <div className={`mb-3 inline-flex rounded-lg p-2.5 ${card.color}`}>
                <Icon size={22} />
              </div>
              <p className="font-display text-2xl font-bold text-navy-900">
                {loading ? '—' : card.value}
              </p>
              <p className="text-sm text-navy-500">{card.label}</p>
            </div>
          );
        })}
      </div>

      {/* Quick actions */}
      <div>
        <h2 className="mb-3 font-display text-lg font-bold text-navy-900">Ações rápidas</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {quickActions.map((action) => {
            const Icon = action.icon;
            return (
              <button
                key={action.key}
                onClick={() => onNavigate(action.key)}
                className="card-hover group p-5 text-left"
              >
                <div className="flex items-start gap-4">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-teal-600 text-white transition-transform group-hover:scale-105">
                    <Icon size={22} />
                  </div>
                  <div className="flex-1">
                    <p className="font-semibold text-navy-900">{action.label}</p>
                    <p className="mt-0.5 text-sm text-navy-500">{action.description}</p>
                  </div>
                  <ArrowRight
                    size={20}
                    className="text-navy-300 transition-all group-hover:translate-x-1 group-hover:text-teal-600"
                  />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Recent activity placeholder */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="card p-5 lg:col-span-2">
          <div className="mb-4 flex items-center gap-2">
            <TrendingUp size={20} className="text-teal-600" />
            <h3 className="font-semibold text-navy-900">Atividade recente</h3>
          </div>
          {stats.exams === 0 && !loading ? (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <FileText size={40} className="text-navy-200" />
              <p className="mt-3 text-sm text-navy-500">
                Nenhuma avaliação cadastrada ainda.
              </p>
              <button
                onClick={() => onNavigate('criar-avaliacao')}
                className="btn-primary mt-4"
              >
                <FilePlus2 size={18} />
                Criar primeira avaliação
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {loading ? (
                <p className="text-sm text-navy-400">Carregando...</p>
              ) : (
                <p className="text-sm text-navy-500">
                  {stats.exams} avaliação(ões) cadastrada(s).
                </p>
              )}
            </div>
          )}
        </div>

        <div className="card p-5">
          <div className="mb-4 flex items-center gap-2">
            <Clock size={20} className="text-teal-600" />
            <h3 className="font-semibold text-navy-900">Status do sistema</h3>
          </div>
          <ul className="space-y-3 text-sm">
            <li className="flex items-center gap-2.5">
              <CheckCircle2 size={18} className="text-teal-600" />
              <span className="text-navy-700">Banco de dados conectado</span>
            </li>
            <li className="flex items-center gap-2.5">
              <CheckCircle2 size={18} className="text-teal-600" />
              <span className="text-navy-700">Autenticação ativa</span>
            </li>
            <li className="flex items-center gap-2.5">
              <CheckCircle2 size={18} className="text-navy-600" />
              <span className="text-navy-700">Disciplinas pré-cadastradas</span>
            </li>
            <li className="flex items-center gap-2.5">
              <Clock size={18} className="text-amber-500" />
              <span className="text-navy-700">Integração de IA (em breve)</span>
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}
