import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { FileText, Loader2, Calendar, CalendarDays, User, Pencil, Settings2, FileImage } from 'lucide-react';
import { formatExamDate } from '@/lib/exam-date';
import type { Exam, Discipline } from '@/types/database';
import type { NavKey } from '@/components/Sidebar';

type Props = {
  onEditExam: (id: string) => void;
  onConfigureExam: (id: string) => void;
  onGenerateOmrCard: (id: string) => void;
  onNavigate: (key: NavKey) => void;
};

export function ExamsPage({ onEditExam, onConfigureExam, onGenerateOmrCard }: Props) {
  const [exams, setExams] = useState<Exam[]>([]);
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      supabase.from('exams').select('*').order('created_at', { ascending: false }),
      supabase.from('disciplines').select('*').order('name'),
    ]).then(([e, d]) => {
      if (e.data) setExams(e.data as Exam[]);
      if (d.data) setDisciplines(d.data as Discipline[]);
      setLoading(false);
    });
  }, []);

  const disciplineName = (id: string | null) =>
    id ? disciplines.find((d) => d.id === id)?.name ?? '—' : '—';

  const statusColors: Record<string, string> = {
    rascunho: 'bg-navy-100 text-navy-700',
    configurada: 'bg-blue-50 text-blue-700',
    aplicada: 'bg-teal-50 text-teal-700',
    entregue: 'bg-green-50 text-green-700',
    corrigida: 'bg-green-50 text-green-700',
  };

  const statusLabels: Record<string, string> = {
    rascunho: 'Rascunho',
    configurada: 'Configurada',
    aplicada: 'Aplicada',
    entregue: 'Entregue',
    corrigida: 'Corrigida',
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
          <FileText size={24} />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">Avaliações cadastradas</h1>
          <p className="text-sm text-navy-500">Todas as avaliações criadas por você.</p>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 size={28} className="animate-spin text-teal-600" />
        </div>
      ) : exams.length === 0 ? (
        <div className="card p-12 text-center">
          <FileText size={40} className="mx-auto text-navy-200" />
          <p className="mt-3 text-sm text-navy-500">
            Nenhuma avaliação cadastrada. Use "Criar nova avaliação" no menu lateral.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {exams.map((exam) => (
            <div key={exam.id} className="card-hover p-5">
              <div className="mb-3 flex items-start justify-between">
                <h3 className="font-semibold text-navy-900 line-clamp-2">{exam.name}</h3>
                <span className={`badge shrink-0 ${statusColors[exam.status] ?? 'bg-navy-100 text-navy-700'}`}>
                  {statusLabels[exam.status] ?? exam.status}
                </span>
              </div>
              <div className="space-y-1.5 text-sm text-navy-500">
                <p className="flex items-center gap-2">
                  <FileText size={15} className="text-navy-400" />
                  {disciplineName(exam.discipline_id)}
                </p>
                <p className="flex items-center gap-2">
                  <CalendarDays size={15} className="text-navy-400" />
                  {formatExamDate(exam.exam_date) ? (
                    <span>
                      Data da avaliação:{' '}
                      <strong className="font-semibold text-navy-700">
                        {formatExamDate(exam.exam_date)}
                      </strong>
                    </span>
                  ) : (
                    <span className="text-navy-400">Sem data definida</span>
                  )}
                </p>
                {exam.semester && (
                  <p className="flex items-center gap-2">
                    <Calendar size={15} className="text-navy-400" />
                    {exam.semester}
                  </p>
                )}
                {exam.professor_name && (
                  <p className="flex items-center gap-2">
                    <User size={15} className="text-navy-400" />
                    {exam.professor_name}
                  </p>
                )}
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-navy-50 pt-3">
                <span className="text-xs text-navy-400">Nota máxima: {exam.max_score}</span>
                <div className="flex gap-1">
                  <button
                    onClick={() => onEditExam(exam.id)}
                    className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-navy-100 hover:text-navy-700"
                    title="Editar identificação"
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    onClick={() => onConfigureExam(exam.id)}
                    className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-teal-50 hover:text-teal-700"
                    title="Configurar prova"
                  >
                    <Settings2 size={16} />
                  </button>
                  <button
                    onClick={() => onGenerateOmrCard(exam.id)}
                    className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-teal-50 hover:text-teal-700"
                    title="Gerar cartão-resposta OMR"
                  >
                    <FileImage size={16} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
