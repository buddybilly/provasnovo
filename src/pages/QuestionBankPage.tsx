import { useEffect, useState, useCallback, useMemo } from 'react';
import { supabase } from '@/lib/supabase';
import {
  BookOpen,
  Search,
  Trash2,
  Loader2,
  AlertCircle,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  FileText,
  ListFilter,
} from 'lucide-react';
import type { Question, Alternative, Discipline, AnswerKey } from '@/types/database';

type ExamLink = { exam_id: string; exam_name: string };

type QuestionWithDetails = Question & {
  alternatives?: Alternative[];
  answer_key?: AnswerKey | null;
  discipline?: Discipline | null;
  exam_links?: ExamLink[];
};

const difficultyLabels: Record<string, string> = {
  facil: 'Fácil',
  intermediaria: 'Intermediária',
  avancada: 'Avançada',
  mista: 'Mista',
};

const difficultyColors: Record<string, string> = {
  facil: 'bg-green-50 text-green-700',
  intermediaria: 'bg-amber-50 text-amber-700',
  avancada: 'bg-red-50 text-red-700',
  mista: 'bg-navy-100 text-navy-700',
};

const typeColors: Record<string, string> = {
  objetiva: 'bg-blue-50 text-blue-700',
  discursiva: 'bg-teal-50 text-teal-700',
};

export function QuestionBankPage() {
  const [questions, setQuestions] = useState<QuestionWithDetails[]>([]);
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filterDiscipline, setFilterDiscipline] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterDifficulty, setFilterDifficulty] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadQuestions = useCallback(async () => {
    setLoading(true);
    setError(null);

    const { data, error: queryError } = await supabase
      .from('questions')
      .select('*')
      .order('created_at', { ascending: false });

    if (queryError) {
      setError(queryError.message);
      setLoading(false);
      return;
    }

    const baseQuestions = (data ?? []) as Question[];
    if (baseQuestions.length === 0) {
      setQuestions([]);
      setLoading(false);
      return;
    }

    const disciplineIds = [...new Set(baseQuestions.map((q) => q.discipline_id).filter(Boolean))] as string[];
    const questionIds = baseQuestions.map((q) => q.id);

    const [altsRes, keysRes, discsRes, linksRes] = await Promise.all([
      supabase.from('alternatives').select('*').in('question_id', questionIds).order('label', { ascending: true }),
      supabase.from('answer_keys').select('*').in('question_id', questionIds),
      disciplineIds.length > 0
        ? supabase.from('disciplines').select('*').in('id', disciplineIds)
        : Promise.resolve({ data: [] as Discipline[] | null, error: null }),
      supabase.from('exam_questions').select('question_id, exam_id').in('question_id', questionIds),
    ]);

    if (altsRes.error) { setError(altsRes.error.message); setLoading(false); return; }
    if (keysRes.error) { setError(keysRes.error.message); setLoading(false); return; }
    if (linksRes.error) { setError(linksRes.error.message); setLoading(false); return; }

    const linkRows = (linksRes.data ?? []) as { question_id: string; exam_id: string }[];
    const allExamIds = [...new Set(linkRows.map((l) => l.exam_id))];
    const legacyExamIds = [...new Set(baseQuestions.map((q) => q.exam_id).filter(Boolean))] as string[];
    const allIds = [...new Set([...allExamIds, ...legacyExamIds])];

    const examsRes = allIds.length > 0
      ? await supabase.from('exams').select('id, name').in('id', allIds)
      : { data: [] as { id: string; name: string }[] | null, error: null };

    if (examsRes.error) { setError(examsRes.error.message); setLoading(false); return; }

    const altMap = new Map<string, Alternative[]>();
    for (const alt of (altsRes.data ?? []) as Alternative[]) {
      const arr = altMap.get(alt.question_id) ?? [];
      arr.push(alt);
      altMap.set(alt.question_id, arr);
    }

    const keyMap = new Map<string, AnswerKey>();
    for (const key of (keysRes.data ?? []) as AnswerKey[]) {
      keyMap.set(key.question_id, key);
    }

    const discMap = new Map<string, Discipline>();
    for (const d of (discsRes.data ?? []) as Discipline[]) {
      discMap.set(d.id, d);
    }

    const examNameMap = new Map<string, string>();
    for (const e of (examsRes.data ?? []) as { id: string; name: string }[]) {
      examNameMap.set(e.id, e.name);
    }

    const linksMap = new Map<string, ExamLink[]>();
    for (const l of linkRows) {
      const arr = linksMap.get(l.question_id) ?? [];
      const name = examNameMap.get(l.exam_id);
      if (name) arr.push({ exam_id: l.exam_id, exam_name: name });
      linksMap.set(l.question_id, arr);
    }

    const withDetails: QuestionWithDetails[] = baseQuestions.map((q) => {
      const links = linksMap.get(q.id) ?? [];
      if (q.exam_id && examNameMap.has(q.exam_id) && !links.some((l) => l.exam_id === q.exam_id)) {
        links.push({ exam_id: q.exam_id!, exam_name: examNameMap.get(q.exam_id)! });
      }
      return {
        ...q,
        alternatives: altMap.get(q.id) ?? [],
        answer_key: keyMap.get(q.id) ?? null,
        discipline: q.discipline_id ? discMap.get(q.discipline_id) ?? null : null,
        exam_links: links,
      };
    });

    setQuestions(withDetails);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadQuestions();
    supabase.from('disciplines').select('*').order('name').then(({ data, error: dErr }) => {
      if (dErr) return;
      setDisciplines(data as Discipline[]);
    });
  }, [loadQuestions]);

  const filtered = useMemo(() => {
    return questions.filter((q) => {
      if (filterDiscipline && q.discipline_id !== filterDiscipline) return false;
      if (filterType && q.question_type !== filterType) return false;
      if (filterDifficulty && q.difficulty !== filterDifficulty) return false;
      if (search) {
        const lower = search.toLowerCase();
        const inContent = q.content.toLowerCase().includes(lower);
        const inContents = (q.contents ?? []).some((c) => c.toLowerCase().includes(lower));
        const inAlts = (q.alternatives ?? []).some((a) => a.text.toLowerCase().includes(lower));
        if (!inContent && !inContents && !inAlts) return false;
      }
      return true;
    });
  }, [questions, filterDiscipline, filterType, filterDifficulty, search]);

  const stats = useMemo(() => {
    const obj = filtered.filter((q) => q.question_type === 'objetiva').length;
    const disc = filtered.filter((q) => q.question_type === 'discursiva').length;
    const totalScore = filtered.reduce((sum, q) => sum + (Number(q.score) || 0), 0);
    return { total: filtered.length, obj, disc, totalScore };
  }, [filtered]);

  const handleDelete = async (questionId: string) => {
    setDeletingId(questionId);
    const { error: delError } = await supabase.from('questions').delete().eq('id', questionId);
    if (delError) {
      setError(delError.message);
    } else {
      await loadQuestions();
    }
    setDeletingId(null);
  };

  const toggleExpand = (id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <BookOpen size={24} />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">Banco de questões</h1>
            <p className="text-sm text-navy-500">
              Questões organizadas por disciplina, conteúdo, tipo e dificuldade.
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
          <button
            type="button"
            onClick={() => { setError(null); loadQuestions(); }}
            className="ml-auto shrink-0 text-xs font-medium text-red-600 hover:underline"
          >
            Tentar novamente
          </button>
        </div>
      )}

      <div className="card p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-navy-300" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="input-field pl-10"
              placeholder="Buscar por enunciado, conteúdo ou alternativa..."
            />
          </div>
          <div className="flex flex-col gap-3 sm:flex-row">
            <select
              value={filterDiscipline}
              onChange={(e) => setFilterDiscipline(e.target.value)}
              className="input-field sm:w-48"
            >
              <option value="">Todas as disciplinas</option>
              {disciplines.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="input-field sm:w-40"
            >
              <option value="">Todos os tipos</option>
              <option value="objetiva">Objetiva</option>
              <option value="discursiva">Discursiva</option>
            </select>
            <select
              value={filterDifficulty}
              onChange={(e) => setFilterDifficulty(e.target.value)}
              className="input-field sm:w-40"
            >
              <option value="">Todas as dificuldades</option>
              <option value="facil">Fácil</option>
              <option value="intermediaria">Intermediária</option>
              <option value="avancada">Avançada</option>
            </select>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 size={28} className="animate-spin text-teal-600" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="card p-12 text-center">
          <BookOpen size={40} className="mx-auto text-navy-200" />
          <p className="mt-3 text-sm text-navy-500">
            {questions.length === 0
              ? 'Nenhuma questão cadastrada. Gere questões pela configuração de uma avaliação para popular o banco.'
              : 'Nenhuma questão encontrada com os filtros selecionados.'}
          </p>
          {questions.length > 0 && (
            <button
              type="button"
              onClick={() => { setSearch(''); setFilterDiscipline(''); setFilterType(''); setFilterDifficulty(''); }}
              className="btn-secondary mt-4"
            >
              <ListFilter size={16} />
              Limpar filtros
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-4 rounded-lg bg-navy-50 px-4 py-3 text-sm">
            <span className="font-medium text-navy-700">{stats.total} questão(ões)</span>
            <span className="text-navy-300">|</span>
            <span className="text-blue-600">{stats.obj} objetiva(s)</span>
            <span className="text-navy-300">|</span>
            <span className="text-teal-600">{stats.disc} discursiva(s)</span>
            <span className="text-navy-300">|</span>
            <span className="font-medium text-navy-700">{stats.totalScore.toFixed(2)} ponto(s) total</span>
          </div>

          <div className="space-y-3">
            {filtered.map((q) => {
              const isExpanded = expandedId === q.id;
              return (
                <div key={q.id} className="card overflow-hidden">
                  <div
                    className="flex cursor-pointer items-start justify-between gap-4 p-4 transition-colors hover:bg-navy-50/50"
                    onClick={() => toggleExpand(q.id)}
                  >
                    <div className="flex flex-1 items-start gap-3">
                      <button
                        type="button"
                        className="mt-0.5 shrink-0 text-navy-400 hover:text-navy-700"
                        onClick={(e) => { e.stopPropagation(); toggleExpand(q.id); }}
                      >
                        {isExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                      </button>
                      <div className="flex-1">
                        <div className="mb-2 flex flex-wrap items-center gap-2">
                          <span className={`badge ${typeColors[q.question_type] ?? 'bg-navy-100 text-navy-700'}`}>
                            {q.question_type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                          </span>
                          <span className={`badge ${difficultyColors[q.difficulty] ?? 'bg-navy-100 text-navy-700'}`}>
                            {difficultyLabels[q.difficulty] ?? q.difficulty}
                          </span>
                          <span className="badge bg-amber-50 text-amber-700">
                            {Number(q.score)} ponto(s)
                          </span>
                          {q.discipline && (
                            <span className="badge bg-navy-100 text-navy-700">
                              {q.discipline.name}
                            </span>
                          )}
                          {q.contents && q.contents.length > 0 && (
                            <span className="badge bg-teal-50 text-teal-600">
                              {q.contents.join(', ')}
                            </span>
                          )}
                          {q.usage_count > 0 && (
                            <span className="badge bg-amber-50 text-amber-700">
                              Usada {q.usage_count}x
                            </span>
                          )}
                        </div>
                        <p className={`text-sm text-navy-800 ${isExpanded ? '' : 'line-clamp-2'}`}>
                          {q.content}
                        </p>
                        {!isExpanded && q.question_type === 'objetiva' && q.alternatives && q.alternatives.length > 0 && (
                          <p className="mt-1 text-xs text-navy-400">
                            {q.alternatives.length} alternativas — correta: {q.answer_key?.correct_label ?? '?'}
                          </p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); handleDelete(q.id); }}
                      disabled={deletingId === q.id}
                      className="shrink-0 rounded-lg p-2 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                      title="Excluir questão"
                    >
                      {deletingId === q.id ? (
                        <Loader2 size={18} className="animate-spin" />
                      ) : (
                        <Trash2 size={18} />
                      )}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="border-t border-navy-100 bg-navy-50/30 p-4">
                      {q.exam_links && q.exam_links.length > 0 && (
                        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-navy-500">
                          <FileText size={14} />
                          <span>Vinculada a:</span>
                          {q.exam_links.map((link) => (
                            <span key={link.exam_id} className="badge bg-navy-100 text-navy-600">
                              {link.exam_name}
                            </span>
                          ))}
                        </div>
                      )}

                      {q.question_type === 'objetiva' && q.alternatives && q.alternatives.length > 0 && (
                        <div className="space-y-1.5">
                          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-navy-500">Alternativas</h4>
                          {q.alternatives.map((alt) => (
                            <div
                              key={alt.id}
                              className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${
                                alt.is_correct ? 'bg-teal-50 text-teal-800 font-medium' : 'bg-white text-navy-700'
                              }`}
                            >
                              <span className="font-semibold">{alt.label})</span>
                              <span className="flex-1">{alt.text}</span>
                              {alt.is_correct && <CheckCircle2 size={16} className="ml-auto shrink-0 text-teal-600" />}
                            </div>
                          ))}
                          {q.alternatives.some((a) => a.is_correct && a.justification) && (
                            <div className="mt-2 rounded-lg border border-teal-100 bg-teal-50/50 px-3 py-2 text-xs text-teal-700">
                              <strong>Justificativa:</strong>{' '}
                              {q.alternatives.find((a) => a.is_correct)?.justification}
                            </div>
                          )}
                        </div>
                      )}

                      {q.question_type === 'discursiva' && q.answer_key && (
                        <div className="space-y-3">
                          {q.answer_key.expected_answer && (
                            <div>
                              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-navy-500">Resposta esperada</h4>
                              <div className="rounded-lg border border-navy-100 bg-white px-3 py-2 text-sm text-navy-700">
                                {q.answer_key.expected_answer}
                              </div>
                            </div>
                          )}
                          {q.answer_key.correction_criteria && (
                            <div>
                              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-navy-500">Critérios de correção</h4>
                              <div className="rounded-lg border border-navy-100 bg-white px-3 py-2 text-sm text-navy-700">
                                {q.answer_key.correction_criteria}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {q.question_type === 'objetiva' && (!q.alternatives || q.alternatives.length === 0) && (
                        <p className="text-sm text-navy-400">Esta questão não possui alternativas cadastradas.</p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
