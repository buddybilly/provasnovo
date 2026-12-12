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
  Pencil,
  Plus,
  X,
  Users,
} from 'lucide-react';
import type { Discipline, Institution, ClassRoom, Exam, Profile, ExamProfessor } from '@/types/database';
import type { NavKey } from '@/components/Sidebar';
import { CreationSteps } from '@/components/CreationSteps';
import {
  compositionSuggestions,
  formatPoints,
  parseIntegerScoreInput,
  type CompositionSuggestion,
} from '@/lib/score-distribution';
import { CompositionSuggestions } from '@/components/CompositionSuggestions';

type Props = {
  examId?: string | null;
  isFinalExam?: boolean;
  onNavigate: (key: NavKey) => void;
  onExamSaved: (id: string) => void;
  onEditIdentification: (id: string) => void;
};

export function CreateExamPage({ examId, isFinalExam, onNavigate, onExamSaved, onEditIdentification }: Props) {
  const { user, profile } = useAuth();
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [institutions, setInstitutions] = useState<Institution[]>([]);
  const [classes, setClasses] = useState<ClassRoom[]>([]);
  const [professors, setProfessors] = useState<Profile[]>([]);
  const [selectedProfessors, setSelectedProfessors] = useState<
    { professor_id: string | null; professor_name: string }[]
  >([]);
  const [newProfessorName, setNewProfessorName] = useState('');
  const [showNewDiscipline, setShowNewDiscipline] = useState(false);
  const [newDisciplineName, setNewDisciplineName] = useState('');
  const [savingDiscipline, setSavingDiscipline] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [existingExam, setExistingExam] = useState<Exam | null>(null);
  // Composição 40/60 escolhida aqui (Opção A/B); aplicada no passo 2.
  const [chosenComposition, setChosenComposition] = useState<CompositionSuggestion | null>(null);

  const isEditing = !!examId;
  // Avaliação já entregue/aplicada/corrigida: editar a identificação
  // (inclusive incluir professor) NÃO desentrega nem toca nas questões.
  const isDeliveredLike =
    isEditing &&
    !!existingExam &&
    ['entregue', 'aplicada', 'corrigida'].includes(existingExam.status);

  const [form, setForm] = useState({
    name: isFinalExam ? 'EXAME FINAL' : '',
    discipline_id: '',
    semester: '',
    academic_year: String(new Date().getFullYear()),
    institution_id: '',
    class_id: '',
    exam_date: '',
    professor_name: profile?.full_name ?? '',
    max_score: isFinalExam ? '10000' : '10',
  });

  useEffect(() => {
    Promise.all([
      supabase.from('disciplines').select('*').order('name'),
      supabase.from('institutions').select('*').order('name'),
      supabase.from('classes').select('*').order('name'),
      supabase.from('profiles').select('id, full_name, role').eq('role', 'professor').order('full_name'),
    ]).then(([d, i, c, p]) => {
      if (d.data) setDisciplines(d.data as Discipline[]);
      if (i.data) setInstitutions(i.data as Institution[]);
      if (c.data) setClasses(c.data as ClassRoom[]);
      if (p.data) setProfessors(p.data as Profile[]);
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
    supabase
      .from('exam_professors')
      .select('*')
      .eq('exam_id', examId)
      .order('created_at')
      .then(({ data }) => {
        if (data) {
          setSelectedProfessors(
            (data as ExamProfessor[]).map((p) => ({
              professor_id: p.professor_id,
              professor_name: p.professor_name,
            })),
          );
        }
      });
  }, [examId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleCreateDiscipline() {
    const name = newDisciplineName.trim();
    if (!name || !user) return;
    setSavingDiscipline(true);
    const { data, error: insertError } = await supabase
      .from('disciplines')
      .insert({ name, user_id: user.id })
      .select()
      .maybeSingle();
    setSavingDiscipline(false);
    if (insertError || !data) {
      setError(insertError?.message ?? 'Não foi possível criar a disciplina.');
      return;
    }
    const created = data as Discipline;
    setDisciplines((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
    setForm((prev) => ({ ...prev, discipline_id: created.id }));
    setNewDisciplineName('');
    setShowNewDiscipline(false);
    setFieldErrors((p) => ({ ...p, discipline_id: '' }));
  }

  function toggleProfessor(p: Profile) {
    setSelectedProfessors((prev) => {
      if (prev.some((s) => s.professor_id === p.id)) {
        return prev.filter((s) => s.professor_id !== p.id);
      }
      return [...prev, { professor_id: p.id, professor_name: p.full_name }];
    });
  }

  function addProfessorByName() {
    const name = newProfessorName.trim();
    if (!name) return;
    if (selectedProfessors.some((s) => s.professor_name.toLowerCase() === name.toLowerCase())) {
      setNewProfessorName('');
      return;
    }
    const match = professors.find((p) => p.full_name.toLowerCase() === name.toLowerCase());
    setSelectedProfessors((prev) => [
      ...prev,
      { professor_id: match?.id ?? null, professor_name: name },
    ]);
    setNewProfessorName('');
  }

  async function saveProfessors(examIdToSave: string, responsibleName: string) {
    const all = [
      ...selectedProfessors,
      ...(responsibleName &&
      !selectedProfessors.some(
        (s) => s.professor_name.toLowerCase() === responsibleName.toLowerCase(),
      )
        ? [
            {
              professor_id:
                professors.find(
                  (p) => p.full_name.toLowerCase() === responsibleName.toLowerCase(),
                )?.id ?? null,
              professor_name: responsibleName,
            },
          ]
        : []),
    ];
    const { error: deleteError } = await supabase
      .from('exam_professors')
      .delete()
      .eq('exam_id', examIdToSave);
    if (deleteError) throw new Error(deleteError.message);
    if (all.length > 0) {
      const { error: insertError } = await supabase.from('exam_professors').insert(
        all.map((p) => ({
          exam_id: examIdToSave,
          professor_id: p.professor_id,
          professor_name: p.professor_name,
        })),
      );
      if (insertError) throw new Error(insertError.message);
    }
  }

  function validate(): boolean {
    const errors: Record<string, string> = {};

    if (!form.name.trim()) errors.name = 'Informe o nome da avaliação.';
    if (!form.discipline_id) errors.discipline_id = 'Selecione a disciplina.';
    if (!form.semester.trim()) errors.semester = 'Informe o semestre.';
    if (!form.institution_id) errors.institution_id = 'Selecione a instituição.';
    if (!form.exam_date) errors.exam_date = 'Informe a data da prova.';
    if (!form.professor_name.trim()) errors.professor_name = 'Informe o nome do professor.';

    // Nota total aberta (selecionar ou inserir), sempre inteira.
    const maxScoreNum = parseIntegerScoreInput(form.max_score);
    const maxAllowed = isFinalExam || (existingExam && Number(existingExam.max_score) > 6000) ? 10000 : 6000;
    if (!maxScoreNum || maxScoreNum <= 0) {
      errors.max_score = 'Informe a nota total em número inteiro de pontos (sem valor quebrado).';
    } else if (maxScoreNum > maxAllowed) {
      errors.max_score = `A nota total é de até ${formatPoints(maxAllowed)} pontos.`;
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

    const rememberComposition = (examIdToSave: string) => {
      try {
        if (chosenComposition) {
          localStorage.setItem(
            `odonto_composicao_sugerida_${examIdToSave}`,
            JSON.stringify(chosenComposition),
          );
        }
      } catch {
        // Sem localStorage: a escolha pode ser refeita no passo 2.
      }
    };

    const payload = {
      name: form.name.trim(),
      discipline_id: form.discipline_id || null,
      semester: form.semester.trim(),
      academic_year: form.academic_year || null,
      institution_id: form.institution_id || null,
      class_id: form.class_id || null,
      exam_date: form.exam_date || null,
      professor_name: form.professor_name.trim(),
      max_score: parseIntegerScoreInput(form.max_score) || 10,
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
        try {
          await saveProfessors(data.id, payload.professor_name);
        } catch (err) {
          setError(
            `Identificação salva, mas os professores não foram gravados: ${
              err instanceof Error ? err.message : 'erro desconhecido'
            }`,
          );
          setSubmitting(false);
          return;
        }
        // Entregue/aplicada: volta para a lista sem passar pela
        // configuração — status e questões ficam exatamente como estão.
        if (isDeliveredLike) onNavigate('avaliacoes');
        else {
          rememberComposition(data.id);
          onExamSaved(data.id);
        }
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
        try {
          await saveProfessors(data.id, payload.professor_name);
        } catch (err) {
          setError(
            `Avaliação criada, mas os professores não foram gravados: ${
              err instanceof Error ? err.message : 'erro desconhecido'
            }`,
          );
          setSubmitting(false);
          return;
        }
        rememberComposition(data.id);
        onExamSaved(data.id);
      }
    }
    setSubmitting(false);
  }

  return (
    <div className="animate-fade-in lg:grid lg:grid-cols-[320px_minmax(0,1fr)] lg:items-start lg:gap-6">
      {/* Timeline fixa na coluna esquerda (guia) / compacta no topo no celular */}
      <CreationSteps
        current={1}
        counters={{ maxScore: parseIntegerScoreInput(form.max_score) ?? undefined }}
      />
      <div className="mt-6 min-w-0 space-y-6 lg:mt-0">

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <FilePlus2 size={24} />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">
              {isEditing ? 'Editar identificação da avaliação' : isFinalExam ? 'Criar exame final' : 'Criar nova avaliação'}
            </h1>
            <p className="text-sm text-navy-500">
              {isFinalExam && !isEditing
                ? 'Exame final com nota total de 10.000 pontos. Preencha a identificação da prova.'
                : 'Preencha a identificação da prova.'}
            </p>
          </div>
        </div>

        <button onClick={() => onNavigate('avaliacoes')} className="btn-secondary">
          <ArrowLeft size={18} />
          Voltar para avaliações
        </button>
      </div>

      {isDeliveredLike && (
        <div className="flex items-start gap-2.5 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-800">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <span>
            Esta avaliação já está <strong>{existingExam?.status}</strong>. Você pode corrigir a
            identificação e incluir o professor que falta: ao salvar, o status continua o mesmo
            e as questões não são alteradas.
          </span>
        </div>
      )}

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
            {!showNewDiscipline ? (
              <button
                type="button"
                onClick={() => setShowNewDiscipline(true)}
                className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800"
              >
                <Plus size={14} />
                Nova disciplina
              </button>
            ) : (
              <div className="mt-2 flex gap-2">
                <input
                  value={newDisciplineName}
                  onChange={(e) => setNewDisciplineName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleCreateDiscipline();
                    }
                  }}
                  className="input-field flex-1"
                  placeholder="Nome da nova disciplina"
                />
                <button
                  type="button"
                  onClick={handleCreateDiscipline}
                  disabled={savingDiscipline || !newDisciplineName.trim()}
                  className="btn-primary px-3 py-2 text-sm"
                >
                  {savingDiscipline ? <Loader2 size={16} className="animate-spin" /> : 'Criar'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowNewDiscipline(false);
                    setNewDisciplineName('');
                  }}
                  className="btn-secondary px-3 py-2 text-sm"
                >
                  Cancelar
                </button>
              </div>
            )}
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
            <label className="label-field" htmlFor="class">Turma <span className="font-normal text-navy-400">(opcional — pode deixar em branco)</span></label>
            <select
              id="class"
              value={form.class_id}
              onChange={(e) => {
                setForm({ ...form, class_id: e.target.value });
                setFieldErrors((p) => ({ ...p, class_id: '' }));
              }}
              className={`input-field ${fieldErrors.class_id ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
            >
              <option value="">Sem turma — deixar em branco</option>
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
            <label className="label-field" htmlFor="professor">Professor responsável *</label>
            <input
              id="professor"
              value={form.professor_name}
              onChange={(e) => {
                setForm({ ...form, professor_name: e.target.value });
                setFieldErrors((p) => ({ ...p, professor_name: '' }));
              }}
              className={`input-field ${fieldErrors.professor_name ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
            />
            {fieldErrors.professor_name && <p className="mt-1 text-xs text-red-600">{fieldErrors.professor_name}</p>}
          </div>

          <div className="sm:col-span-2">
            <label className="label-field">
              <span className="inline-flex items-center gap-1.5">
                <Users size={15} className="text-navy-400" />
                Outros professores da avaliação
              </span>
            </label>
            <p className="mb-2 text-xs text-navy-400">
              Selecione um ou mais professores cadastrados, ou inclua um nome que ainda não está no sistema.
            </p>
            {professors.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {professors
                  .filter((p) => p.full_name !== form.professor_name)
                  .map((p) => {
                    const selected = selectedProfessors.some((s) => s.professor_id === p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => toggleProfessor(p)}
                        className={`rounded-lg border px-3 py-1.5 text-sm transition-colors ${
                          selected
                            ? 'border-teal-500 bg-teal-50 font-medium text-teal-800'
                            : 'border-navy-200 bg-white text-navy-600 hover:border-teal-300'
                        }`}
                      >
                        {selected ? '✓ ' : ''}{p.full_name}
                      </button>
                    );
                  })}
              </div>
            )}
            <div className="flex gap-2">
              <input
                value={newProfessorName}
                onChange={(e) => setNewProfessorName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addProfessorByName();
                  }
                }}
                className="input-field flex-1"
                placeholder="Nome de outro professor"
              />
              <button type="button" onClick={addProfessorByName} className="btn-secondary">
                <Plus size={18} />
                Incluir
              </button>
            </div>
            {selectedProfessors.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {selectedProfessors.map((s) => (
                  <span
                    key={`${s.professor_id ?? 'nome'}-${s.professor_name}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-sm text-teal-800"
                  >
                    {s.professor_name}
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedProfessors((prev) =>
                          prev.filter((x) => x.professor_name !== s.professor_name),
                        )
                      }
                      className="text-teal-500 hover:text-red-600"
                    >
                      <X size={14} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="label-field" htmlFor="maxScore">
              Nota total da prova (pontos inteiros) *
            </label>
            <input
              id="maxScore"
              type="text"
              inputMode="numeric"
              value={form.max_score}
              onChange={(e) => {
                setForm({ ...form, max_score: e.target.value.replace(/\D/g, '') });
                setChosenComposition(null);
                setFieldErrors((p) => ({ ...p, max_score: '' }));
              }}
              className={`input-field text-lg font-bold ${fieldErrors.max_score ? 'border-red-400 focus:border-red-400 focus:ring-red-400/20' : ''}`}
            />
            <div className="mt-2 flex flex-wrap gap-2">
              {[10, 100, 1000, 6000, 10000]
                .filter(
                  (v) =>
                    v <=
                    (isFinalExam || (existingExam && Number(existingExam.max_score) > 6000)
                      ? 10000
                      : 6000),
                )
                .map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => {
                      setForm({ ...form, max_score: String(v) });
                      setChosenComposition(null);
                      setFieldErrors((p) => ({ ...p, max_score: '' }));
                    }}
                    className={`rounded-lg border-2 px-4 py-2 text-base font-semibold transition-colors ${
                      form.max_score === String(v)
                        ? 'border-teal-600 bg-teal-600 text-white'
                        : 'border-navy-200 bg-white text-navy-700 hover:border-teal-400'
                    }`}
                  >
                    {formatPoints(v)}
                  </button>
                ))}
            </div>
            <p className="mt-2 text-sm text-navy-500">
              Selecione um valor ou insira o seu. Regra geral: objetivas 40% + discursivas 60%
              da nota, sempre em valores inteiros e redondos, sem valor quebrado.
            </p>
            {fieldErrors.max_score && <p className="mt-1 text-xs text-red-600">{fieldErrors.max_score}</p>}
          </div>
        </div>

        {/* Duas composições 40/60 com valores redondos para a nota total */}
        {!isDeliveredLike &&
          (() => {
            const total = parseIntegerScoreInput(form.max_score) ?? 0;
            return (
              <CompositionSuggestions
                maxScore={total}
                suggestions={compositionSuggestions(total, 60)}
                isSelected={(s) =>
                  chosenComposition !== null &&
                  chosenComposition.numObjective === s.numObjective &&
                  chosenComposition.numDiscursive === s.numDiscursive &&
                  chosenComposition.total === s.total
                }
                onSelect={(s) => setChosenComposition(s)}
              />
            );
          })()}
        {chosenComposition && !isDeliveredLike && (
          <p className="mt-2 text-sm font-semibold text-teal-700">
            Composição escolhida — ela já vem aplicada no passo 2 (configuração), onde você
            pode ajustar quantidades e valores.
          </p>
        )}

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-end">
          {isEditing && (
            <button
              type="button"
              onClick={() => onEditIdentification(existingExam!.id)}
              className="btn-secondary"
            >
              <Pencil size={18} />
              Voltar para a configuração sem salvar
            </button>
          )}
          <button type="submit" disabled={submitting} className="btn-primary px-6 py-3.5 text-base">
            {submitting ? (
              <Loader2 size={18} className="animate-spin" />
            ) : (
              <Save size={18} />
            )}
            {isDeliveredLike ? 'Salvar identificação e voltar para avaliações' : 'Salvar e ir para a configuração (passo 2)'}
          </button>
        </div>
      </form>
      </div>
    </div>
  );
}
