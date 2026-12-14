import { useState, useEffect, useRef, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { loadExamForPdf, type PdfExamData } from '@/lib/pdf-data';
import { generateGabaritoPdf } from '@/lib/gabarito-pdf-generator';
import { printExamDocument } from '@/lib/print-document';
import { downloadExamPdf } from '@/lib/exam-pdf-download';
import { ExamPdfDocument } from '@/components/ExamPdfDocument';
import type { Exam, Discipline } from '@/types/database';
import { OMR_VARIANT_LABELS, type OmrSheetVariant } from '@/lib/omr-layout';
import { loadSheetVariantPreference, saveSheetVariantPreference } from '@/lib/sheet-variant';
import {
  FileText,
  FileDown,
  CheckSquare,
  ClipboardList,
  Loader2,
  AlertCircle,
  Eye,
  Printer,
  FileCheck,
  ScanLine,
} from 'lucide-react';

type DocType = 'prova' | 'gabarito' | 'cartao' | 'gabarito-folha';

type DocConfig = {
  type: DocType;
  label: string;
  description: string;
  icon: typeof FileText;
  color: string;
  bgColor: string;
  borderColor: string;
};

const docConfigs: DocConfig[] = [
  {
    type: 'prova',
    label: 'Prova do Aluno',
    description: 'Primeira folha: folha de respostas institucional (caneta preta ou azul, uma alternativa por questão, bolhas A–E para correção pelo celular). Depois, cabeçalho institucional, enunciados, alternativas e espaço para respostas discursivas. Sem gabarito.',
    icon: FileText,
    color: 'text-blue-700',
    bgColor: 'bg-blue-50',
    borderColor: 'border-blue-300',
  },
  {
    type: 'cartao',
    label: 'Só a Folha de Respostas — Múltipla Escolha',
    description: 'Documento isolado: SÓ a folha v3.1 com as bolhas A–E (borda grossa, QR, logo da instituição), sem a prova e sem as discursivas. 1 página A4 + verso em branco para frente e verso. Imprimir em 100%.',
    icon: ClipboardList,
    color: 'text-teal-700',
    bgColor: 'bg-teal-50',
    borderColor: 'border-teal-300',
  },
  {
    type: 'gabarito',
    label: 'Gabarito do Professor — TODAS as questões',
    description: 'Gabarito completo de qualquer prova: letra correta de todas as múltiplas escolhas (tabela no início) + resposta esperada das discursivas. Confidencial.',
    icon: CheckSquare,
    color: 'text-red-700',
    bgColor: 'bg-red-50',
    borderColor: 'border-red-300',
  },
  {
    type: 'gabarito-folha',
    label: 'Folha com Bolhas Corretas — Múltipla Escolha',
    description: 'A folha de respostas já preenchida: bolha preta na alternativa correta de cada questão de múltipla escolha. Para conferência e correção. Confidencial — não distribuir aos alunos.',
    icon: FileCheck,
    color: 'text-green-700',
    bgColor: 'bg-green-50',
    borderColor: 'border-green-300',
  },
];

const statusLabels: Record<string, string> = {
  rascunho: 'Rascunho',
  configurada: 'Configurada',
  aplicada: 'Aplicada',
  entregue: 'Entregue',
  corrigida: 'Corrigida',
};

const statusColors: Record<string, string> = {
  rascunho: 'bg-navy-100 text-navy-700',
  configurada: 'bg-blue-50 text-blue-700',
  aplicada: 'bg-teal-50 text-teal-700',
  corrigida: 'bg-green-50 text-green-700',
};

export function PdfCenterPage() {
  const [exams, setExams] = useState<Exam[]>([]);
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string | null>(null);
  const [selectedDoc, setSelectedDoc] = useState<DocType | null>(null);
  const [pdfData, setPdfData] = useState<PdfExamData | null>(null);
  const [loadingExams, setLoadingExams] = useState(true);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Variante da folha de respostas (só afeta 'prova' e 'cartao', que
  // trazem a folha). Regra do professor: imprimir sempre em modo
  // otimizado para celular — esse é o padrão; se ele trocar no seletor,
  // a escolha fica salva no navegador para as próximas impressões.
  const [sheetVariant, setSheetVariant] = useState<OmrSheetVariant>(loadSheetVariantPreference);
  const previewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    saveSheetVariantPreference(sheetVariant);
  }, [sheetVariant]);

  useEffect(() => {
    Promise.all([
      supabase.from('exams').select('*').order('created_at', { ascending: false }),
      supabase.from('disciplines').select('*').order('name'),
    ]).then(([e, d]) => {
      if (e.data) setExams(e.data as Exam[]);
      if (d.data) setDisciplines(d.data as Discipline[]);
      setLoadingExams(false);
    });
  }, []);

  const disciplineName = useCallback(
    (id: string | null) => (id ? disciplines.find((d) => d.id === id)?.name ?? '—' : '—'),
    [disciplines],
  );

  const loadPdfPreview = useCallback(async (examId: string, docType: DocType) => {
    setLoadingPdf(true);
    setError(null);
    setPdfData(null);

    try {
      const data = await loadExamForPdf(examId);
      if (!data) {
        setError('Não foi possível carregar os dados da avaliação. Verifique se há questões vinculadas.');
        setLoadingPdf(false);
        return;
      }
      if (data.questions.length === 0) {
        setError('Esta avaliação não possui questões vinculadas. Monte a avaliação antes de gerar PDFs.');
        setLoadingPdf(false);
        return;
      }
      setPdfData(data);
      setSelectedDoc(docType);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar dados');
    } finally {
      setLoadingPdf(false);
    }
  }, []);

  const handlePrintDocument = useCallback(() => {
    // Título neutro durante a impressão: nenhuma menção ao sistema
    // no cabeçalho/rodapé do navegador nem no título do PDF salvo.
    printExamDocument(pdfData?.exam.name ?? 'Avaliação');
  }, [pdfData]);

  // Baixar PDF = baixar o arquivo de verdade (download direto do
  // documento em pré-visualização), SEM abrir a janela de impressão.
  // Imprimir é o botão separado, que chama handlePrintDocument.
  const handleDownloadPdf = useCallback(async () => {
    if (!pdfData || !selectedDoc || !previewRef.current || downloadingPdf) return;
    setDownloadingPdf(true);
    setError(null);
    try {
      const safeName = pdfData.exam.name.replace(/[^\wÀ-ÿ-]+/g, '_').replace(/_+/g, '_');
      const suffix: Record<DocType, string> = {
        prova: 'prova-do-aluno',
        cartao: 'folha-de-respostas',
        gabarito: 'gabarito-do-professor',
        'gabarito-folha': 'folha-com-bolhas-corretas',
      };
      await downloadExamPdf(previewRef.current, `${safeName}-${suffix[selectedDoc]}.pdf`, pdfData.exam.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar o PDF para download.');
    } finally {
      setDownloadingPdf(false);
    }
  }, [pdfData, selectedDoc, downloadingPdf]);

  const handleDownloadGabarito = useCallback(() => {
    if (!pdfData) return;
    try {
      generateGabaritoPdf(pdfData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar o PDF do gabarito.');
    }
  }, [pdfData]);

  const examQuestionCount = (exam: Exam): number => {
    if (!selectedExamId || exam.id !== selectedExamId) return 0;
    return pdfData?.questions.length ?? 0;
  };

  if (loadingExams) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 size={28} className="animate-spin text-teal-600" />
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-blue-700 text-white shadow-sm">
          <FileDown size={24} />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">Central de PDFs</h1>
          <p className="text-sm text-navy-500">Geração de prova, gabarito, folha com respostas corretas e cartão-resposta em formato A4.</p>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {exams.length === 0 ? (
        <div className="card p-12 text-center">
          <FileText size={40} className="mx-auto text-navy-200" />
          <p className="mt-3 text-sm text-navy-500">
            Nenhuma avaliação cadastrada. Crie uma avaliação e monte as questões antes de gerar PDFs.
          </p>
        </div>
      ) : (
        <>
          {/* Step 1: Select Exam */}
          <div className="card p-5">
            <h3 className="mb-1 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-navy-900 text-xs font-bold text-white">1</span>
              Selecione a avaliação
            </h3>
            <p className="mb-4 text-sm text-navy-500">
              Apenas avaliações com questões vinculadas podem gerar documentos.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {exams.map((exam) => (
                <button
                  key={exam.id}
                  type="button"
                  onClick={() => {
                    setSelectedExamId(exam.id);
                    setPdfData(null);
                    setSelectedDoc(null);
                    setError(null);
                  }}
                  className={`rounded-xl border-2 p-4 text-left transition-all ${
                    selectedExamId === exam.id
                      ? 'border-teal-500 bg-teal-50/50 ring-2 ring-teal-500/20'
                      : 'border-navy-100 hover:border-teal-300'
                  }`}
                >
                  <div className="mb-2 flex items-start justify-between gap-2">
                    <h4 className="text-sm font-semibold text-navy-900 line-clamp-2">{exam.name}</h4>
                    <span className={`badge shrink-0 ${statusColors[exam.status] ?? 'bg-navy-100 text-navy-700'}`}>
                      {statusLabels[exam.status] ?? exam.status}
                    </span>
                  </div>
                  <p className="text-xs text-navy-500">{disciplineName(exam.discipline_id)}</p>
                  <p className="mt-1 text-xs text-navy-400">
                    Nota máxima: {Number(exam.max_score).toFixed(2).replace('.', ',')}
                    {examQuestionCount(exam) > 0 && ` · ${examQuestionCount(exam)} questões`}
                  </p>
                </button>
              ))}
            </div>
          </div>

          {/* Step 2: Select Document Type */}
          {selectedExamId && (
            <div className="card p-5">
              <h3 className="mb-1 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-navy-900 text-xs font-bold text-white">2</span>
                Escolha o tipo de documento
              </h3>
              <p className="mb-4 text-sm text-navy-500">
                Cada documento é gerado separadamente. Você pode visualizar antes de baixar.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {docConfigs.map((cfg) => {
                  const Icon = cfg.icon;
                  const isActive = selectedDoc === cfg.type;
                  return (
                    <button
                      key={cfg.type}
                      type="button"
                      onClick={() => loadPdfPreview(selectedExamId, cfg.type)}
                      disabled={loadingPdf}
                      className={`rounded-xl border-2 p-4 text-left transition-all ${
                        isActive
                          ? `${cfg.borderColor} ${cfg.bgColor} ring-2 ring-teal-500/20`
                          : 'border-navy-100 hover:border-teal-300'
                      }`}
                    >
                      <div className={`mb-3 flex h-10 w-10 items-center justify-center rounded-lg ${cfg.bgColor} ${cfg.color}`}>
                        <Icon size={20} />
                      </div>
                      <p className={`font-semibold ${cfg.color}`}>{cfg.label}</p>
                      <p className="mt-1 text-xs text-navy-500">{cfg.description}</p>
                      {isActive && (
                        <p className="mt-2 flex items-center gap-1 text-xs font-medium text-teal-600">
                          <FileCheck size={12} /> Visualizando
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>

              {loadingPdf && (
                <div className="mt-4 flex items-center gap-2 text-sm text-navy-500">
                  <Loader2 size={16} className="animate-spin" />
                  Carregando dados da avaliação...
                </div>
              )}
            </div>
          )}

          {/* Step 3: Preview & Download */}
          {pdfData && selectedDoc && !loadingPdf && (
            <>
              <div className="card p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="mb-1 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-navy-900 text-xs font-bold text-white">3</span>
                      Pré-visualização
                    </h3>
                    <p className="text-sm text-navy-500">
                      {docConfigs.find((c) => c.type === selectedDoc)?.label} — {pdfData.questions.length} questões
                      ({pdfData.objectiveCount} objetivas, {pdfData.discursiveCount} discursivas)
                    </p>
                    <p className="mt-1 text-xs text-navy-500">
                      Ordem da prova: objetivas primeiro
                      {pdfData.objectiveCount > 0
                        ? ` (questões 1 a ${pdfData.objectiveCount}, como as bolhas da folha)`
                        : ''}{' '}
                      e discursivas no final
                      {pdfData.discursiveCount > 0
                        ? ` (questões ${pdfData.objectiveCount + 1} a ${pdfData.questions.length})`
                        : ''}
                      . Vale também para avaliações já entregues: basta imprimir de novo,
                      nada se perde.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={handlePrintDocument} className="btn-secondary">
                      <Printer size={16} />
                      Imprimir
                    </button>
                    {selectedDoc === 'gabarito' ? (
                      <button
                        type="button"
                        onClick={handleDownloadGabarito}
                        className="btn-primary"
                      >
                        <FileDown size={16} />
                        Baixar Gabarito em PDF
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleDownloadPdf()}
                        disabled={downloadingPdf}
                        className="btn-primary"
                      >
                        {downloadingPdf ? (
                          <Loader2 size={16} className="animate-spin" />
                        ) : (
                          <FileDown size={16} />
                        )}
                        {downloadingPdf ? 'Gerando PDF...' : 'Baixar PDF'}
                      </button>
                    )}
                  </div>
                </div>

                {(() => {
                  const objetivas = pdfData.questions.filter((q) => q.question_type === 'objetiva');
                  const semGabarito = objetivas
                    .map((q, i) => ({ q, n: i + 1 }))
                    .filter(({ q }) => !q.answer_key?.correct_label && !q.alternatives.some((a) => a.is_correct));
                  const discursivasSemResposta = pdfData.questions
                    .map((q, i) => ({ q, n: i + 1 }))
                    .filter(({ q }) => q.question_type === 'discursiva' && !q.answer_key?.expected_answer && !q.answer_key?.correction_criteria);
                  const completo = semGabarito.length === 0 && discursivasSemResposta.length === 0;
                  return (
                    <div className={`mt-3 flex items-start gap-2.5 rounded-lg border-2 px-4 py-3 text-sm font-semibold ${completo ? 'border-green-400 bg-green-50 text-green-800' : 'border-amber-400 bg-amber-50 text-amber-800'}`} role="status">
                      <FileCheck size={18} className="mt-0.5 shrink-0" />
                      <span>
                        Gabarito desta prova: {objetivas.length - semGabarito.length} de {objetivas.length} múltiplas escolhas com letra correta
                        {pdfData.discursiveCount > 0 &&
                          ` · ${pdfData.discursiveCount - discursivasSemResposta.length} de ${pdfData.discursiveCount} discursivas com resposta esperada`}
                        {semGabarito.length > 0 && ` · SEM gabarito: questão(ões) ${semGabarito.map(({ n }) => n).join(', ')}`}
                        {discursivasSemResposta.length > 0 && ` · discursiva(s) sem resposta esperada: ${discursivasSemResposta.map(({ n }) => n).join(', ')}`}
                        {completo && ' — completo ✓'}
                      </span>
                    </div>
                  );
                })()}

                {pdfData.scoreWarning && (
                  <div className="mt-3 flex items-start gap-2.5 rounded-lg border-2 border-red-400 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800" role="alert">
                    <AlertCircle size={18} className="mt-0.5 shrink-0" />
                    <span>{pdfData.scoreWarning}</span>
                  </div>
                )}

                {(selectedDoc === 'gabarito' || selectedDoc === 'gabarito-folha') && (
                  <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
                    <AlertCircle size={14} className="mt-0.5 shrink-0" />
                    <span>
                      <strong>Atenção:</strong> Este documento contém respostas corretas e critérios de correção.
                      Não distribuir aos alunos.
                    </span>
                  </div>
                )}

                {selectedDoc === 'prova' && (
                  <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-green-200 bg-green-50 px-4 py-2.5 text-xs text-green-700">
                    <FileCheck size={14} className="mt-0.5 shrink-0" />
                    <span>
                      Documento seguro: gabaritos e critérios de correção não aparecem na prova do aluno.
                    </span>
                  </div>
                )}

                {selectedDoc === 'cartao' && (
                  <div className="mt-3 flex items-start gap-2.5 rounded-lg border-2 border-teal-400 bg-teal-50 px-4 py-3 text-sm font-semibold text-teal-800" role="status">
                    <ClipboardList size={18} className="mt-0.5 shrink-0" />
                    <span>
                      Só a folha de respostas de múltipla escolha — sem prova e sem discursivas.
                      Folha v3.1 com borda grossa, 1 página A4 + verso em branco. Imprimir em 100%.
                    </span>
                  </div>
                )}

                {(selectedDoc === 'prova' || selectedDoc === 'gabarito-folha') && (
                  <div className="mt-4 rounded-lg border border-navy-100 bg-navy-50/50 p-4">
                    <p className="flex items-center gap-2 text-sm font-semibold text-navy-900">
                      <ScanLine size={16} className="text-teal-600" />
                      Folha de respostas
                    </p>
                    <p className="mt-1 text-xs text-navy-500">
                      A otimizada é o padrão de impressão: bolhas maiores (9mm),
                      mais espaço entre as questões e moldura de enquadramento — feita para a leitura
                      pelo celular ser mais exata. A oficial é o modelo tradicional. O conteúdo e o QR são os mesmos.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Variante da folha de respostas">
                      {(['celular', 'oficial'] as const).map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => setSheetVariant(v)}
                          className={`rounded-lg border-2 px-3 py-2 text-sm font-medium transition-all ${
                            sheetVariant === v
                              ? 'border-teal-500 bg-teal-50 text-teal-800'
                              : 'border-navy-200 bg-white text-navy-600 hover:border-teal-300'
                          }`}
                        >
                          {OMR_VARIANT_LABELS[v]}
                          {v === 'celular' && (
                            <span className="ml-2 rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-bold text-teal-700">
                              v3.0
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Document Tabs */}
              <div className="flex flex-wrap gap-2">
                {docConfigs.map((cfg) => {
                  const Icon = cfg.icon;
                  return (
                    <button
                      key={cfg.type}
                      type="button"
                      onClick={() => { if (selectedExamId) loadPdfPreview(selectedExamId, cfg.type); }}
                      disabled={loadingPdf}
                      className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-all ${
                        selectedDoc === cfg.type
                          ? `${cfg.borderColor} ${cfg.bgColor} ${cfg.color}`
                          : 'border-navy-200 text-navy-600 hover:bg-navy-50'
                      }`}
                    >
                      <Icon size={16} />
                      {cfg.label}
                    </button>
                  );
                })}
              </div>

              {/* PDF Preview */}
              <div className="pdf-preview-container">
                <div className="mb-4 flex items-center gap-2 text-sm text-navy-500">
                  <Eye size={16} />
                  Pré-visualização A4 — "Baixar PDF" salva o arquivo; "Imprimir" abre a impressão
                </div>
                <ExamPdfDocument key={`${pdfData.exam.id}-${selectedDoc}-${sheetVariant}`} ref={previewRef} data={pdfData} docType={selectedDoc} sheetVariant={sheetVariant} />
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
