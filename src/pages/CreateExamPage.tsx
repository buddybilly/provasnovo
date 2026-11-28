import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import {
  FilePlus2,
  Loader2,
  Save,
  AlertCircle,
  CheckCircle2,
  ArrowLeft,
  ArrowRight,
  Pencil,
} from 'lucide-react';
import type { Discipline, Institution, ClassRoom, Exam } from '@/types/database';
import type { NavKey } from '@/components/Sidebar';

type Props = {
  examId?: string | null;
  onNavigate: (key: NavKey) => void;
  onExamSaved: (id: string) => void;
  onEditIdentification: (id: string) => void;
};

export function CreateExamPage({ examId, onNavigate, onExamSaved, onEditIdentification }: Props) {
  const { profile } = useAuth();
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [institutions, setInstitutions] = useState<Institution[]>([]);
  const [classes, setClasses] = useState<ClassRoom[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [existingExam, setExistingExam] = useState<Exam | null>(null);

  const isEditing = !!examId;

  const [form, setForm] = useState({
    name: '',
    discipline_id: '',
    semester: '',
    academic_year: String(new Date().getFullYear()),
    institution_id: '',
    class_id: '',
    exam_date: '',
    professor_name: profile?.full_name ?? '',
    max_score: '10',
  });

  useEffect(() => {
    Promise.all([
      supabase.from('disciplines').select('*').order('name'),
      supabase.from('institutions').select('*').order('name'),
      supabase.from('classes').select('*').order('name'),
    ]).then(([d, i, c]) => {
      if (d.data) setDisciplines(d.data as Discipline[]);
      if (i.data) setInstitutions(i.data as Institution[]);
      if (c.data) setClasses(c.data as ClassRoom[]);
    });
  }, []);

  useEffect(() => {
    if (!examId) return;
    supabase
      .from('exams')
      .select('*')
      .eq('id', examId)
      .maybeSingle()
      .then(({ data, error: queryError }) => {
        if (queryError || !data) {
          setError('Avaliação não encontrada.');
          return;
        }
        const exam = data as Exam;
        setExistingExam(exam);
        setForm({
          name: exam.name ?? '',
          discipline_id: exam.discipline_id ?? '',
          semester: exam.semester ?? '',
          academic_year: exam.academic_year ?? String(new Date().getFullYear()),
          institution_id: exam.institution_id ?? '',
          class_id: exam.class_id ?? '',
          exam_date: exam.exam_date ?? '',
          professor_name: exam.professor_name ?? profile?.full_name ?? '',
          max_score: String(exam.max_score ?? 10),
        });
      });
  }, [examId]); // eslint-disable-line react-hooks/exhaustive-deps

  function validate(): boolean {
    const errors: Record<string, string> = {};

    if (!form.name.trim()) errors.name = 'Informe o nome da avaliação.';
    if (!form.discipline_id) errors.discipline_id = 'Selecione a disciplina.';
    if (!form.semester.trim()) errors.semester = 'Informe o semestre.';
    if (!form.institution_id) errors.institution_id = 'Selecione a instituição.';
    if (!form.class_id) errors.class_id = 'Selecione a turma.';
    if (!form.exam_date) errors.exam_date = 'Informe a data da prova.';
    if (!form.professor_name.trim()) errors.professor_name = 'Informe o nome do professor.';

    const maxScoreNum = parseFloat(form.max_score);
    if (!form.max_score || isNaN(maxScoreNum) || maxScoreNum <= 0) {
      errors.max_score = 'Informe uma nota máxima válida.';
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!validate()) {
      setError('Preencha todos os campos obrigatórios antes de continuar.');
      return;
    }

    setSubmitting(true);

    const payload = {
      name: form.name.trim(),
      discipline_id: form.discipline_id || null,
      semester: form.semester.trim(),
      academic_year: form.academic_year || null,
      institution_id: form.institution_id || null,
      class_id: form.class_id || null,
      exam_date: form.exam_date || null,
      professor_name: form.professor_name.trim(),
      max_score: parseFloat(form.max_score) || 10,
    };

    if (isEditing && existingExam) {
      const { data, error: updateError } = await supabase
        .from('exams')
        .update(payload)
        .eq('id', existingExam.id)
        .select()
        .maybeSingle();

      if (updateError) {
        setError(updateError.message);
      } else if (data) {
        onExamSaved(data.id);
      }
    } else {
      const { data, error: insertError } = await supabase
        .from('exams')
        .insert({ ...payload, status: 'rascunho' })
        .select()
        .maybeSingle();

      if (insertError) {
        setError(insertError.message);
      } else if (data) {
        onExamSaved(data.id);
      }
    }
    setSubmitting(false);
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Step indicator */}
      <div className="flex items-center gap-2 text-sm">
        <span className="flex items-center gap-2 rounded-lg bg-teal-600 px-3 py-1.5 font-semibold text-white">
          1. Identificação
        </span>
        <ArrowRight size={16} className="text-navy-300" />
        <span className="flex items-center gap-2 rounded-lg bg-navy-100 px-3 py-1.5 font-medium text-navy-500">
          2. Configuração
        </span>
      </div>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <FilePlus2 size={24} />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">
              {isEditing ? 'Editar identificação da avaliação' : 'Criar nova avaliação'}
            </h1>
            <p className="text-sm text-navy-500">Preencha a identificação da prova.</p>
          </div>
        </div>

        <button onClick={() => onNavigate('avaliacoes')} className="btn-secondary">
          <ArrowLeft size={18} />
          Voltar para avaliações
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="card p-6" noValidate>
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="label-field" htmlFor="name">Nome da avaliação *</label>
            <input
              id="name"
              value={form.name}
              onChange={(e) => {
                setForm({ ...form, name: e.target.value });
                setFieldErrors((p) => ({ ...p, name: '' }));
              }}
              className={`input-field ${fieldErrors.name ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
              placeholder="Ex: Prova 1 — Anatomia Dental"
            />
            {fieldErrors.name && <p className="mt-1 text-xs text-red-600">{fieldErrors.name}</p>}
          </div>

          <div>
            <label className="label-field" htmlFor="discipline">Disciplina *</label>
            <select
              id="discipline"
              value={form.discipline_id}
              onChange={(e) => {
                setForm({ ...form, discipline_id: e.target.value });
                setFieldErrors((p) => ({ ...p, discipline_id: '' }));
              }}
              className={`input-field ${fieldErrors.discipline_id ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
            >
              <option value="">Selecione...</option>
              {disciplines.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
            {fieldErrors.discipline_id && <p className="mt-1 text-xs text-red-600">{fieldErrors.discipline_id}</p>}
          </div>

          <div>
            <label className="label-field" htmlFor="semester">Semestre *</label>
            <input
              id="semester"
              value={form.semester}
              onChange={(e) => {
                setForm({ ...form, semester: e.target.value });
                setFieldErrors((p) => ({ ...p, semester: '' }));
              }}
              className={`input-field ${fieldErrors.semester ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
              placeholder="Ex: 2026.1"
            />
            {fieldErrors.semester && <p className="mt-1 text-xs text-red-600">{fieldErrors.semester}</p>}
          </div>

          <div>
            <label className="label-field" htmlFor="year">Ano letivo *</label>
            <input
              id="year"
              value={form.academic_year}
              onChange={(e) => setForm({ ...form, academic_year: e.target.value })}
              className="input-field"
            />
          </div>

          <div>
            <label className="label-field" htmlFor="institution">Instituição *</label>
            <select
              id="institution"
              value={form.institution_id}
              onChange={(e) => {
                setForm({ ...form, institution_id: e.target.value });
                setFieldErrors((p) => ({ ...p, institution_id: '' }));
              }}
              className={`input-field ${fieldErrors.institution_id ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
            >
              <option value="">Selecione...</option>
              {institutions.map((i) => (
                <option key={i.id} value={i.id}>{i.name}</option>
              ))}
            </select>
            {fieldErrors.institution_id && <p className="mt-1 text-xs text-red-600">{fieldErrors.institution_id}</p>}
          </div>

          <div>
            <label className="label-field" htmlFor="class">Turma *</label>
            <select
              id="class"
              value={form.class_id}
              onChange={(e) => {
                setForm({ ...form, class_id: e.target.value });
                setFieldErrors((p) => ({ ...p, class_id: '' }));
              }}
              className={`input-field ${fieldErrors.class_id ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
            >
              <option value="">Selecione...</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            {fieldErrors.class_id && <p className="mt-1 text-xs text-red-600">{fieldErrors.class_id}</p>}
          </div>

          <div>
            <label className="label-field" htmlFor="date">Data da prova *</label>
            <input
              id="date"
              type="date"
              value={form.exam_date}
              onChange={(e) => {
                setForm({ ...form, exam_date: e.target.value });
                setFieldErrors((p) => ({ ...p, exam_date: '' }));
              }}
              className={`input-field ${fieldErrors.exam_date ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
            />
            {fieldErrors.exam_date && <p className="mt-1 text-xs text-red-600">{fieldErrors.exam_date}</p>}
          </div>

          <div>
            <label className="label-field" htmlFor="professor">Nome do professor *</label>
            <input
              id="professor"
              value={form.professor_name}
              onChange={(e) => {
                setForm({ ...form, professor_name: e.target.value });
                setFieldErrors((p) => ({ ...p, professor_name: '' }));
              }}
              className={`input-field ${fieldErrors.professor_name ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
            />
          </div>

          <div>
            <label className="label-field" htmlFor="maxScore">Nota máxima *</label>
            <input
              id="maxScore"
              type="text"
              inputMode="decimal"
              value={form.max_score}
              onChange={(e) => {
                setForm({ ...form, max_score: e.target.value });
                setFieldErrors((p) => ({ ...p, max_score: '' }));
              }}
              className={`input-field ${fieldErrors.max_score ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
            />
            {fieldErrors.max_score && <p className="mt-1 text-xs text-red-600">{fieldErrors.max_score}</p>}
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-end">
          {isEditing && (
            <button
              type="button"
              onClick={() => onEditIdentification(existingExam!.id)}
              className="btn-secondary"
            >
              <Pencil size={18} />
              Editar depois
            </button>
          )}
          <button type="submit" disabled={submitting} className="btn-primary">
            {submitting ? (
              <Loader2 size={18} className="animate-spin" />
            ) : (
              <Save size={18} />
            )}
            {isEditing ? 'Salvar e continuar' : 'Salvar e configurar prova'}
          </button>
        </div>
      </form>
    </div>
  );
}
