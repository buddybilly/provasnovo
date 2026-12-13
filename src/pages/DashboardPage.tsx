import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { loadExamForPdf, type PdfExamData } from '@/lib/pdf-data';
import { downloadExamPdf } from '@/lib/exam-pdf-download';
import { printExamDocument } from '@/lib/print-document';
import { ExamPdfDocument } from '@/components/ExamPdfDocument';
import { OMR_VARIANT_LABELS, type OmrSheetVariant } from '@/lib/omr-layout';
import { loadSheetVariantPreference, saveSheetVariantPreference } from '@/lib/sheet-variant';
import { formatExamDate } from '@/lib/exam-date';
import { CreationTimeline } from '@/components/CreationTimeline';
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
  Printer,
  Download,
  Loader2,
  PackageCheck,
  Eye,
  ScanLine,
} from 'lucide-react';
import type { NavKey } from '@/components/Sidebar';
import type { Exam, Discipline, ClassRoom, ExamProfessor } from '@/types/database';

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
  const [tab, setTab] = useState<'geral' | 'entregues'>('geral');
  const [delivered, setDelivered] = useState<Exam[]>([]);
  const [deliveredLoading, setDeliveredLoading] = useState(false);
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [classes, setClasses] = useState<ClassRoom[]>([]);
  const [professorsByExam, setProfessorsByExam] = useState<Record<string, string[]>>({});
  const [questionCountByExam, setQuestionCountByExam] = useState<Record<string, number>>({});
  const [printExam, setPrintExam] = useState<Exam | null>(null);
  const [printData, setPrintData] = useState<PdfExamData | null>(null);
  const [loadingPrint, setLoadingPrint] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);
  const [printMode, setPrintMode] = useState<'print' | 'download'>('print');
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  // Variante da folha de respostas do preview de impressão — mesma
  // escolha da Central de PDFs, com padrão otimizado para celular
  // (regra do professor: imprimir sempre nesse modo).
  const [sheetVariant, setSheetVariant] = useState<OmrSheetVariant>(loadSheetVariantPreference);
  const pdfRootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    saveSheetVariantPreference(sheetVariant);
  }, [sheetVariant]);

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

  useEffect(() => {
    if (tab !== 'entregues') return;
    async function loadDelivered() {
      setDeliveredLoading(true);
      const [examsRes, discRes, classRes, profRes, linksRes] = await Promise.all([
        supabase
          .from('exams')
          .select('*')
          .in('status', ['entregue', 'aplicada'])
          .order('updated_at', { ascending: false }),
        supabase.from('disciplines').select('*').order('name'),
        supabase.from('classes').select('*').order('name'),
        supabase.from('exam_professors').select('*'),
        supabase.from('exam_questions').select('exam_id'),
      ]);
      if (examsRes.data) setDelivered(examsRes.data as Exam[]);
      if (discRes.data) setDisciplines(discRes.data as Discipline[]);
      if (classRes.data) setClasses(classRes.data as ClassRoom[]);
      if (profRes.data) {
        const map: Record<string, string[]> = {};
        for (const p of profRes.data as ExamProfessor[]) {
          if (!map[p.exam_id]) map[p.exam_id] = [];
          map[p.exam_id].push(p.professor_name);
        }
        setProfessorsByExam(map);
      }
      if (linksRes.data) {
        const counts: Record<string, number> = {};
        for (const l of linksRes.data as { exam_id: string }[]) {
          counts[l.exam_id] = (counts[l.exam_id] ?? 0) + 1;
        }
        setQuestionCountByExam(counts);
      }
      setDeliveredLoading(false);
    }
    loadDelivered();
  }, [tab]);

  async function loadExamForOutput(exam: Exam, mode: 'print' | 'download') {
    setPrintMode(mode);
    setPrintExam(exam);
    setPrintData(null);
    setPrintError(null);
    setLoadingPrint(true);
    try {
      const data = await loadExamForPdf(exam.id);
      if (!data || data.questions.length === 0) {
        setPrintError('Esta avaliação não possui questões vinculadas para imprimir.');
        setLoadingPrint(false);
        return;
      }
      setPrintData(data);
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : 'Erro ao carregar a avaliação.');
    } finally {
      setLoadingPrint(false);
    }
  }

  async function handlePrint(exam: Exam) {
    await loadExamForOutput(exam, 'print');
  }

  async function handleDownload(exam: Exam) {
    await loadExamForOutput(exam, 'download');
  }

  async function downloadLoadedPdf() {
    if (!printExam || !pdfRootRef.current || downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      const safeName = printExam.name.replace(/[^\wÀ-ÿ-]+/g, '_').replace(/_+/g, '_');
      await downloadExamPdf(pdfRootRef.current, `${safeName}.pdf`, printExam.name);
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : 'Erro ao gerar o PDF para download.');
    } finally {
      setDownloadingPdf(false);
    }
  }

  // Depois que a prévia carrega: no modo impressão, abre o diálogo (sempre
  // em PDF: escolha "Salvar como PDF"); no modo download, gera o arquivo.
  useEffect(() => {
    if (!printData) return;
    if (printMode === 'download') {
      const t = setTimeout(() => { void downloadLoadedPdf(); }, 400);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => printExamDocument(printData.exam.name), 400);
    return () => clearTimeout(t);
  }, [printData, printMode]);

  const disciplineName = (id: string | null) =>
    id ? disciplines.find((d) => d.id === id)?.name ?? '—' : '—';
  const className = (id: string | null) =>
    id ? classes.find((c) => c.id === id)?.name ?? '—' : '—';
  const examProfessors = (exam: Exam) => {
    const extra = professorsByExam[exam.id] ?? [];
    const names = [exam.professor_name, ...extra].filter(
      (n, i, arr) => n && arr.indexOf(n) === i,
    );
    return names.length > 0 ? names.join(', ') : '—';
  };
  const formatDate = (value: string | null) => formatExamDate(value) ?? 'Sem data definida';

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
      key: 'criar-exame-final',
      label: 'Gerar exame final',
      description: 'Prova final com nota total de 10.000 pontos',
      icon: GraduationCap,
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

      {/* Guia passo a passo da confecção de avaliações e exames */}
      <div className="card p-5 sm:p-6">
        <h2 className="font-display text-lg font-bold text-navy-900">
          Como criar uma avaliação, passo a passo
        </h2>
        <p className="mb-5 mt-1 text-sm text-navy-500">
          Siga esta ordem, do início à correção. Durante a criação, o mesmo guia fica
          no botão “Ver guia completo”, no topo da tela.
        </p>
        <CreationTimeline />
      </div>

      {/* Abas */}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => setTab('geral')}
          className={`rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
            tab === 'geral' ? 'bg-teal-600 text-white' : 'bg-white text-navy-600 hover:bg-navy-50'
          }`}
        >
          Visão geral
        </button>
        <button
          type="button"
          onClick={() => setTab('entregues')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
            tab === 'entregues' ? 'bg-teal-600 text-white' : 'bg-white text-navy-600 hover:bg-navy-50'
          }`}
        >
          <PackageCheck size={16} />
          Avaliações Entregues
          <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${tab === 'entregues' ? 'bg-white/20 text-white' : 'bg-teal-100 text-teal-800'}`}>
            {delivered.length}
          </span>
        </button>
      </div>

      {tab === 'entregues' && (
        <div className="space-y-4 animate-fade-in">
          <div className="card p-5">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-600 text-white">
                <PackageCheck size={22} />
              </div>
              <div>
                <h2 className="font-display text-lg font-bold text-navy-900">Avaliações Entregues</h2>
                <p className="text-sm text-navy-500">
                  Provas validadas e prontas para imprimir. A impressão é sempre em PDF: ao abrir
                  o diálogo, escolha o destino “Salvar como PDF”.
                </p>
              </div>
            </div>
          </div>

          {printError && (
            <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              <span>{printError}</span>
            </div>
          )}

          {deliveredLoading ? (
            <div className="flex justify-center py-12">
              <Loader2 size={28} className="animate-spin text-teal-600" />
            </div>
          ) : delivered.length === 0 ? (
            <div className="card flex flex-col items-center justify-center p-10 text-center">
              <PackageCheck size={40} className="text-navy-200" />
              <p className="mt-3 text-sm text-navy-500">
                Nenhuma avaliação entregue ainda. Conclua a validação de uma prova e clique em
                “Entregar avaliação” para ela aparecer aqui, pronta para imprimir.
              </p>
              <button onClick={() => onNavigate('criar-avaliacao')} className="btn-primary mt-4">
                <FilePlus2 size={18} />
                Criar avaliação
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {delivered.map((exam) => (
                <div key={exam.id} className="card p-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-base font-bold text-navy-900">{exam.name}</h3>
                        <span
                          className={`badge ${
                            exam.status === 'entregue'
                              ? 'bg-green-50 text-green-700'
                              : 'bg-teal-50 text-teal-700'
                          }`}
                        >
                          {exam.status === 'entregue' ? 'Entregue' : 'Aplicada — pronta para imprimir'}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-navy-500">
                        {disciplineName(exam.discipline_id)} • {className(exam.class_id)} •{' '}
                        {formatDate(exam.exam_date)}
                      </p>
                      <p className="mt-1 text-sm text-navy-500">
                        Professor(es): {examProfessors(exam)}
                      </p>
                      <p className="mt-1 text-sm text-navy-500">
                        {questionCountByExam[exam.id] ?? 0} questão(ões) • Nota máxima:{' '}
                        <strong className="text-navy-900">{Number(exam.max_score)}</strong>
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handlePrint(exam)}
                        disabled={loadingPrint && printExam?.id === exam.id}
                        className="btn-primary"
                      >
                        {loadingPrint && printExam?.id === exam.id && printMode === 'print' ? (
                          <Loader2 size={18} className="animate-spin" />
                        ) : (
                          <Printer size={18} />
                        )}
                        Imprimir PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownload(exam)}
                        disabled={(loadingPrint || downloadingPdf) && printExam?.id === exam.id}
                        className="btn-secondary"
                      >
                        {((loadingPrint && printMode === 'download') || downloadingPdf) &&
                        printExam?.id === exam.id ? (
                          <Loader2 size={18} className="animate-spin" />
                        ) : (
                          <Download size={18} />
                        )}
                        Baixar PDF
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {printData && printExam && (
            <div className="card p-5">
              <div className="mb-4 flex flex-wrap items-center gap-3">
                <Eye size={18} className="text-teal-600" />
                <p className="text-sm font-medium text-navy-700">
                  Pré-visualização — {printExam.name} (o diálogo de impressão já foi aberto; para
                  salvar em PDF, escolha “Salvar como PDF”)
                </p>
                <button
                  type="button"
                  onClick={() => printExamDocument(printExam.name)}
                  className="btn-secondary ml-auto"
                >
                  <Printer size={18} />
                  Imprimir / Salvar PDF novamente
                </button>
                <button
                  type="button"
                  onClick={() => void downloadLoadedPdf()}
                  disabled={downloadingPdf}
                  className="btn-secondary"
                >
                  {downloadingPdf ? (
                    <Loader2 size={18} className="animate-spin" />
                  ) : (
                    <Download size={18} />
                  )}
                  Baixar PDF
                </button>
              </div>
              <div className="pdf-preview-container">
                <ExamPdfDocument key={`${printData.exam.id}-${sheetVariant}`} ref={pdfRootRef} data={printData} docType="prova" sheetVariant={sheetVariant} />
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-navy-100 bg-navy-50/50 px-4 py-3">
                <ScanLine size={16} className="shrink-0 text-teal-600" />
                <span className="text-xs font-medium text-navy-700">Folha de respostas:</span>
                <div className="flex gap-2" role="group" aria-label="Variante da folha de respostas">
                  {(['celular', 'oficial'] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setSheetVariant(v)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors ${
                        sheetVariant === v
                          ? 'border-teal-500 bg-teal-50 text-teal-800'
                          : 'border-navy-200 bg-white text-navy-600 hover:border-teal-300'
                      }`}
                    >
                      {OMR_VARIANT_LABELS[v]}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-navy-500">
                  {sheetVariant === 'celular'
                    ? 'Bolhas maiores (9mm) e moldura de enquadramento — leitura pelo celular mais exata.'
                    : 'Modelo institucional.'}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'geral' && (
      <>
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
      </>
      )}
    </div>
  );
}
