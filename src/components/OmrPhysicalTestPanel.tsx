/**
 * OmrPhysicalTestPanel — Physical OMR validation preparation
 *
 * Two card modes:
 * - Blank: A4 cartão-resposta with QR, corner markers, empty bubbles — for
 *   printing and manual filling by the teacher.
 * - Filled: Same cartão with simulated answers (correct, blank, double, partial)
 *   for comparison with the OMR reader output.
 */

import { useState, useRef, useCallback, useEffect } from 'react';
import { supabase } from '@/lib/supabase';
import { loadExamForPdf, type PdfExamData } from '@/lib/pdf-data';
import {
  Printer,
  Download,
  Loader2,
  FileImage,
  FileText,
  CheckCircle2,
  AlertTriangle,
  Info,
  ClipboardCheck,
  Camera,
  ListChecks,
  Square,
  PenTool,
} from 'lucide-react';

type Phase = 'select' | 'ready';
type CardMode = 'blank' | 'filled';

type FillPattern = Record<number, string | null>;

type Props = {
  initialExamId?: string | null;
  onResetSelection?: () => void;
};

export function OmrPhysicalTestPanel({ initialExamId, onResetSelection }: Props = {}) {
  const [phase, setPhase] = useState<Phase>('select');
  const [cardMode, setCardMode] = useState<CardMode>('blank');
  const [exams, setExams] = useState<{ id: string; name: string; max_score: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedExamId, setSelectedExamId] = useState<string | null>(null);
  const [pdfData, setPdfData] = useState<PdfExamData | null>(null);
  const [cardCanvas, setCardCanvas] = useState<HTMLCanvasElement | null>(null);
  const [fillPattern, setFillPattern] = useState<FillPattern>({});
  const [downloadStatus, setDownloadStatus] = useState<'idle' | 'preparing' | 'done' | 'error'>('idle');
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const initialExamConsumed = useRef(false);

  useEffect(() => {
    supabase
      .from('exams')
      .select('id, name, max_score')
      .order('created_at', { ascending: false })
      .then(({ data }) => {
        setExams((data as { id: string; name: string; max_score: number }[]) ?? []);
        setLoading(false);
      });
  }, []);

  const objectiveQuestions = pdfData?.questions.filter((q) => q.question_type === 'objetiva') ?? [];
  const objectiveCount = objectiveQuestions.length;

  const buildFilledPattern = useCallback((data: PdfExamData): FillPattern => {
    const objQs = data.questions.filter((q) => q.question_type === 'objetiva');
    const count = objQs.length;
    const pattern: FillPattern = {};
    for (let i = 0; i < count; i++) {
      const qNum = i + 1;
      const correctLabel = objQs[i].answer_key?.correct_label ?? 'A';

      if (qNum === 5) {
        pattern[qNum] = null;
      } else if (qNum === 6 && count >= 6) {
        pattern[qNum] = 'A+B';
      } else if (qNum === 7 && count >= 7) {
        pattern[qNum] = `partial-${correctLabel}`;
      } else {
        pattern[qNum] = correctLabel;
      }
    }
    return pattern;
  }, []);

  const buildBlankPattern = useCallback((data: PdfExamData): FillPattern => {
    const objQs = data.questions.filter((q) => q.question_type === 'objetiva');
    const pattern: FillPattern = {};
    for (let i = 0; i < objQs.length; i++) {
      pattern[i + 1] = null;
    }
    return pattern;
  }, []);

  const handleSelectExam = useCallback(async (examId: string) => {
    setSelectedExamId(examId);
    setLoading(true);
    const data = await loadExamForPdf(examId);
    setPdfData(data);
    setLoading(false);

    if (data) {
      setFillPattern(buildBlankPattern(data));
      setPhase('ready');
    }
  }, [buildBlankPattern]);

  // Auto-select exam when initialExamId is provided
  useEffect(() => {
    if (initialExamId && !loading && !initialExamConsumed.current) {
      initialExamConsumed.current = true;
      handleSelectExam(initialExamId);
    }
  }, [initialExamId, loading, handleSelectExam]);

  // Regenerate card when mode or exam changes
  useEffect(() => {
    if (phase !== 'ready' || !pdfData || objectiveCount === 0) return;

    const pattern = cardMode === 'blank'
      ? buildBlankPattern(pdfData)
      : buildFilledPattern(pdfData);
    setFillPattern(pattern);

    import('@/lib/omr-test-generator').then(({ generateTestCard }) => {
      try {
        const canvas = generateTestCard(pdfData.exam.id, objectiveCount, pattern, {});
        setCardCanvas(canvas);

        if (canvasRef.current) {
          const displayCanvas = canvasRef.current;
          displayCanvas.width = canvas.width;
          displayCanvas.height = canvas.height;
          const ctx = displayCanvas.getContext('2d');
          if (ctx) ctx.drawImage(canvas, 0, 0);
        }
      } catch (err) {
        console.error('Erro ao gerar cartão:', err);
      }
    }).catch((err) => {
      console.error('Erro ao carregar gerador de cartão:', err);
    });
  }, [phase, pdfData, objectiveCount, cardMode, buildBlankPattern, buildFilledPattern]);

  const handleDownload = useCallback(async () => {
    if (!cardCanvas) return;
    const suffix = cardMode === 'blank' ? 'Branco' : 'Preenchido';
    const filename = `Cartao-Resposta-OMR-${suffix}.png`;
    setDownloadStatus('preparing');
    setDownloadMsg(null);

    try {
      const blob: Blob | null = await new Promise((resolve) => {
        cardCanvas.toBlob(resolve, 'image/png');
      });

      if (!blob || blob.size === 0) {
        setDownloadStatus('error');
        setDownloadMsg('Falha ao gerar a imagem do cartão. Tente novamente.');
        setTimeout(() => { setDownloadStatus('idle'); setDownloadMsg(null); }, 6000);
        return;
      }

      const file = new File([blob], filename, { type: 'image/png' });

      // Priority 1: Web Share API with files (iOS Safari, Android Chrome)
      const nav = navigator as Navigator & {
        canShare?: (data: { files: File[] }) => boolean;
        share?: (data: { files: File[]; title?: string; text?: string }) => Promise<void>;
      };

      if (nav.canShare && nav.canShare({ files: [file] }) && nav.share) {
        try {
          await nav.share({
            files: [file],
            title: 'Cartão-resposta OMR',
            text: 'Toque em "Salvar Imagem" para guardar na galeria de Fotos.',
          });
          setDownloadStatus('done');
          setDownloadMsg('Cartão compartilhado. Selecione "Salvar Imagem" para guardar na galeria.');
          setTimeout(() => { setDownloadStatus('idle'); setDownloadMsg(null); }, 5000);
          return;
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') {
            setDownloadStatus('idle');
            setDownloadMsg(null);
            return;
          }
        }
      }

      // Priority 2: anchor download (desktop browsers)
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      setDownloadStatus('done');
      setDownloadMsg('Download iniciado. Verifique a pasta de downloads.');
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setTimeout(() => { setDownloadStatus('idle'); setDownloadMsg(null); }, 4000);
    } catch {
      setDownloadStatus('error');
      setDownloadMsg('Erro ao gerar o cartão. Tente usar a impressão ou abra em outro navegador.');
      setTimeout(() => { setDownloadStatus('idle'); setDownloadMsg(null); }, 6000);
    }
  }, [cardCanvas, cardMode]);

  const handlePrint = useCallback(() => {
    if (!cardCanvas) return;
    const imgData = cardCanvas.toDataURL('image/png');

    const printContainer = document.createElement('div');
    printContainer.id = 'omr-print-container';
    printContainer.style.cssText =
      'position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:9999;background:white;display:flex;justify-content:center;align-items:center;';

    const img = document.createElement('img');
    img.id = 'omr-print-img';
    img.style.cssText = 'width:210mm;height:297mm;object-fit:contain;';
    printContainer.appendChild(img);

    const style = document.createElement('style');
    style.id = 'omr-print-style';
    style.textContent = [
      '@media print {',
      '  html, body { margin: 0 !important; padding: 0 !important; background: white !important; }',
      '  body * { visibility: hidden !important; }',
      '  #omr-print-container, #omr-print-container * { visibility: visible !important; }',
      '  #omr-print-container {',
      '    position: absolute !important;',
      '    left: 0 !important;',
      '    top: 0 !important;',
      '    width: 100% !important;',
      '    height: auto !important;',
      '    display: block !important;',
      '    overflow: visible !important;',
      '  }',
      '  #omr-print-img {',
      '    width: 210mm !important;',
      '    height: 297mm !important;',
      '    object-fit: contain !important;',
      '    page-break-after: avoid !important;',
      '    page-break-inside: avoid !important;',
      '  }',
      '  @page { size: A4; margin: 0; }',
      '}',
    ].join('\n');
    document.head.appendChild(style);
    document.body.appendChild(printContainer);

    let printed = false;
    const cleanup = () => {
      printContainer.remove();
      style.remove();
      window.removeEventListener('afterprint', cleanup);
    };

    const doPrint = () => {
      if (printed) return;
      printed = true;
      window.addEventListener('afterprint', cleanup);
      const originalTitle = document.title;
      document.title = 'Folha de respostas';
      window.print();
      document.title = originalTitle;
      setTimeout(cleanup, 1500);
    };

    img.onload = doPrint;
    img.onerror = () => {
      cleanup();
    };

    img.src = imgData;

    setTimeout(() => {
      if (!printed && document.getElementById('omr-print-container')) {
        doPrint();
      }
    }, 4000);
  }, [cardCanvas]);

  const handleReset = useCallback(() => {
    setPhase('select');
    setSelectedExamId(null);
    setPdfData(null);
    setCardCanvas(null);
    setFillPattern({});
    setCardMode('blank');
    onResetSelection?.();
  }, [onResetSelection]);

  // Build expected vs gabarito comparison table (only for filled mode)
  const comparisonRows = objectiveQuestions.map((q, i) => {
    const qNum = i + 1;
    const gabaritoLabel = q.answer_key?.correct_label ?? '—';
    const studentFill = fillPattern[qNum];
    let fillDisplay: string;
    let isCorrect: boolean;

    if (studentFill === null || studentFill === undefined) {
      fillDisplay = 'Em branco';
      isCorrect = false;
    } else if (typeof studentFill === 'string' && studentFill.includes('+')) {
      fillDisplay = `${studentFill} (dupla)`;
      isCorrect = false;
    } else if (typeof studentFill === 'string' && studentFill.startsWith('partial-')) {
      const label = studentFill.replace('partial-', '');
      fillDisplay = `${label} (parcial)`;
      isCorrect = label === gabaritoLabel;
    } else {
      fillDisplay = studentFill ?? '—';
      isCorrect = studentFill === gabaritoLabel;
    }

    return { qNum, gabaritoLabel, studentFill: fillDisplay, isCorrect };
  });

  const correctCount = comparisonRows.filter((r) => r.isCorrect).length;

  if (loading && phase === 'select') {
    return (
      <div className="flex justify-center py-12">
        <Loader2 size={28} className="animate-spin text-teal-600" />
      </div>
    );
  }

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header */}
      <div className="card border-2 border-teal-200 p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <FileText size={24} />
          </div>
          <div>
            <h2 className="font-display text-lg font-bold text-navy-900">
              Gerar cartão-resposta OMR
            </h2>
            <p className="text-sm text-navy-500">
              Gere e imprima cartões-resposta OMR v1.0 em formato A4, com QR Code da avaliação e marcadores de canto.
            </p>
          </div>
        </div>
      </div>

      {/* Step-by-step guide */}
      <div className="card p-5">
        <h3 className="mb-3 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
          <ListChecks size={18} className="text-teal-600" />
          Roteiro de validação física
        </h3>
        <ol className="space-y-2 text-sm text-navy-700">
          <li className="flex gap-2"><span className="font-bold text-teal-600">1.</span> Selecione a avaliação de teste (10 questões objetivas)</li>
          <li className="flex gap-2"><span className="font-bold text-teal-600">2.</span> Escolha o tipo de cartão: em branco ou preenchido para teste</li>
          <li className="flex gap-2"><span className="font-bold text-teal-600">3.</span> Baixe ou imprima o cartão-resposta em A4, escala 100%</li>
          <li className="flex gap-2"><span className="font-bold text-teal-600">4.</span> Fotografe o cartão impresso com celular (JPEG ou PNG)</li>
          <li className="flex gap-2"><span className="font-bold text-teal-600">5.</span> Envie a foto pelo módulo Correção de Provas</li>
          <li className="flex gap-2"><span className="font-bold text-teal-600">6.</span> Revise as respostas reconhecidas e confirme a nota</li>
        </ol>
      </div>

      {phase === 'select' && (
        <div className="card p-5">
          <h3 className="mb-1 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-navy-900 text-xs font-bold text-white">1</span>
            Selecione a avaliação
          </h3>
          <p className="mb-4 text-sm text-navy-500">
            Escolha a avaliação para a qual deseja gerar o cartão-resposta OMR.
          </p>
          {exams.length === 0 ? (
            <div className="py-8 text-center">
              <FileImage size={36} className="mx-auto text-navy-200" />
              <p className="mt-2 text-sm text-navy-500">Nenhuma avaliação encontrada.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {exams.map((exam) => (
                <button
                  key={exam.id}
                  type="button"
                  onClick={() => handleSelectExam(exam.id)}
                  className={`rounded-xl border-2 p-4 text-left transition-all ${
                    selectedExamId === exam.id
                      ? 'border-teal-500 bg-teal-50/50 ring-2 ring-teal-500/20'
                      : 'border-navy-100 hover:border-teal-300'
                  }`}
                >
                  <h4 className="text-sm font-semibold text-navy-900 line-clamp-2">{exam.name}</h4>
                  <p className="mt-1 text-xs text-navy-500">
                    Nota máxima: {Number(exam.max_score).toFixed(2).replace('.', ',')}
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {phase === 'ready' && pdfData && (
        <>
          {/* Exam info + reset */}
          <div className="card p-5">
            <div className="flex items-center justify-between">
              <div className="rounded-lg bg-teal-50 px-4 py-3">
                <p className="text-sm font-semibold text-teal-800">{pdfData.exam.name}</p>
                <p className="text-xs text-teal-600">
                  {objectiveCount} questões objetivas · Nota máxima: {pdfData.maxScore.toFixed(2).replace('.', ',')}
                </p>
              </div>
              <button type="button" onClick={handleReset} className="btn-secondary">
                Trocar avaliação
              </button>
            </div>
          </div>

          {/* Mode selector */}
          <div className="card p-5">
            <h3 className="mb-1 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-navy-900 text-xs font-bold text-white">2</span>
              Escolha o tipo de cartão
            </h3>
            <p className="mb-4 text-sm text-navy-500">
              O cartão em branco é o modelo oficial para impressão e preenchimento manual.
              O cartão preenchido contém respostas simuladas para teste comparativo.
            </p>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {/* Blank card option */}
              <button
                type="button"
                onClick={() => setCardMode('blank')}
                className={`flex flex-col items-start gap-3 rounded-xl border-2 p-5 text-left transition-all ${
                  cardMode === 'blank'
                    ? 'border-teal-500 bg-teal-50/50 ring-2 ring-teal-500/20'
                    : 'border-navy-100 hover:border-teal-300'
                }`}
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-navy-50 text-navy-700">
                  <Square size={20} />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-navy-900">Cartão em branco</h4>
                  <p className="mt-1 text-xs text-navy-500">
                    Modelo oficial OMR v1.0 sem respostas. QR Code real, marcadores de canto
                    e bolhas A-E vazias. Para impressão e preenchimento manual.
                  </p>
                </div>
              </button>

              {/* Filled card option */}
              <button
                type="button"
                onClick={() => setCardMode('filled')}
                className={`flex flex-col items-start gap-3 rounded-xl border-2 p-5 text-left transition-all ${
                  cardMode === 'filled'
                    ? 'border-teal-500 bg-teal-50/50 ring-2 ring-teal-500/20'
                    : 'border-navy-100 hover:border-teal-300'
                }`}
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
                  <PenTool size={20} />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-navy-900">Cartão preenchido para teste</h4>
                  <p className="mt-1 text-xs text-navy-500">
                    Respostas simuladas com questões corretas, em branco, marcação dupla
                    e preenchimento parcial. Para comparação com o leitor OMR.
                  </p>
                </div>
              </button>
            </div>
          </div>

          {/* Card preview + download */}
          <div className="card p-5">
            <h3 className="mb-3 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
              <Printer size={18} className="text-teal-600" />
              {cardMode === 'blank' ? 'Cartão-resposta em branco' : 'Cartão-resposta preenchido para teste'}
            </h3>
            <p className="mb-4 text-sm text-navy-500">
              {cardMode === 'blank'
                ? 'Imprima em A4 com escala de 100% (sem "ajustar à página"). Preencha manualmente com caneta preta ou lápis 2B antes de fotografar.'
                : 'Imprima em A4 com escala de 100%. O cartão já vem com respostas simuladas — você pode sobre-escrever manualmente antes de fotografar.'}
            </p>

            {/* Buttons */}
            <div className="flex flex-wrap gap-3">
              {cardMode === 'blank' ? (
                <>
                  <button type="button" onClick={handlePrint} className="btn-primary">
                    <Printer size={16} />
                    Imprimir cartão em branco
                  </button>
                  <button
                    type="button"
                    onClick={handleDownload}
                    disabled={downloadStatus === 'preparing'}
                    className="btn-secondary disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {downloadStatus === 'preparing' ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <Download size={16} />
                    )}
                    {downloadStatus === 'preparing' ? 'Preparando...' : 'Baixar cartão em branco'}
                  </button>
                </>
              ) : (
                <>
                  <button type="button" onClick={handlePrint} className="btn-primary">
                    <Printer size={16} />
                    Imprimir cartão preenchido
                  </button>
                  <button
                    type="button"
                    onClick={handleDownload}
                    disabled={downloadStatus === 'preparing'}
                    className="btn-secondary disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {downloadStatus === 'preparing' ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <Download size={16} />
                    )}
                    {downloadStatus === 'preparing' ? 'Preparando...' : 'Baixar cartão preenchido'}
                  </button>
                </>
              )}
            </div>

            {/* Download feedback */}
            {downloadStatus === 'done' && downloadMsg && (
              <div className="mt-3 flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-4 py-2.5 text-sm text-green-700">
                <CheckCircle2 size={16} />
                {downloadMsg}
              </div>
            )}
            {downloadStatus === 'error' && downloadMsg && (
              <div className="mt-3 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
                <AlertTriangle size={16} />
                {downloadMsg}
              </div>
            )}

            {/* Canvas preview */}
            <div className="mt-4 flex justify-center rounded-lg bg-navy-50 p-4">
              <canvas
                ref={canvasRef}
                className="max-w-full rounded-lg border border-navy-200 bg-white"
                style={{ maxHeight: '600px', width: 'auto' }}
              />
            </div>
          </div>

          {/* Blank card info */}
          {cardMode === 'blank' && (
            <div className="card p-5">
              <h3 className="mb-3 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
                <Info size={18} className="text-blue-600" />
                Sobre o cartão em branco
              </h3>
              <div className="space-y-2 text-sm text-navy-700">
                <p>
                  <CheckCircle2 size={16} className="inline text-green-600" /> QR Code real com o ID da avaliação
                  — o leitor OMR identifica automaticamente a prova ao processar a foto.
                </p>
                <p>
                  <CheckCircle2 size={16} className="inline text-green-600" /> Quatro marcadores de canto preservados
                  — necessários para correção de perspectiva e rotação.
                </p>
                <p>
                  <CheckCircle2 size={16} className="inline text-green-600" /> Bolhas A, B, C, D e E vazias
                  — prontas para preenchimento manual com caneta preta ou lápis 2B.
                </p>
                <p>
                  <AlertTriangle size={16} className="inline text-amber-600" /> Imprima sempre em A4 com escala de 100%.
                  Não use "ajustar à página" — isso distorce as proporções e afeta a leitura óptica.
                </p>
              </div>
            </div>
          )}

          {/* Filled card: gabarito comparison + expected results */}
          {cardMode === 'filled' && (
            <>
              <div className="card p-5">
                <h3 className="mb-3 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
                  <ClipboardCheck size={18} className="text-teal-600" />
                  Gabarito conhecido vs. preenchimento simulado
                </h3>
                <p className="mb-4 text-sm text-navy-500">
                  Use esta tabela para comparar com o que o leitor OMR reconhecer após processar a foto.
                </p>

                <div className="overflow-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-navy-100 text-navy-500">
                        <th className="px-3 py-2 text-left font-semibold">Q</th>
                        <th className="px-3 py-2 text-center font-semibold">Gabarito</th>
                        <th className="px-3 py-2 text-center font-semibold">Preenchimento</th>
                        <th className="px-3 py-2 text-center font-semibold">Esperado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-navy-50">
                      {comparisonRows.map((row) => (
                        <tr key={row.qNum} className={row.isCorrect ? '' : 'bg-amber-50/30'}>
                          <td className="px-3 py-2 font-mono font-bold text-navy-900">
                            {row.qNum.toString().padStart(2, '0')}
                          </td>
                          <td className="px-3 py-2 text-center font-mono text-navy-700">
                            {row.gabaritoLabel}
                          </td>
                          <td className="px-3 py-2 text-center font-mono">
                            <span className={row.isCorrect ? 'text-green-600' : 'text-amber-600'}>
                              {row.studentFill}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-center">
                            {row.studentFill === 'Em branco' ? (
                              <span className="badge bg-navy-50 text-navy-600">Branco</span>
                            ) : row.studentFill.includes('dupla') ? (
                              <span className="badge bg-red-50 text-red-700">Dupla</span>
                            ) : row.studentFill.includes('parcial') ? (
                              <span className="badge bg-amber-50 text-amber-700">Duvidosa</span>
                            ) : row.isCorrect ? (
                              <span className="badge bg-green-50 text-green-700">Correta</span>
                            ) : (
                              <span className="badge bg-red-50 text-red-700">Errada</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border border-green-200 bg-green-50/50 p-3 text-center">
                    <p className="text-xs font-medium text-green-600">Corretas</p>
                    <p className="mt-1 text-2xl font-bold text-green-700">{correctCount}</p>
                  </div>
                  <div className="rounded-lg border border-navy-100 bg-navy-50/50 p-3 text-center">
                    <p className="text-xs font-medium text-navy-500">Em branco</p>
                    <p className="mt-1 text-2xl font-bold text-navy-700">
                      {comparisonRows.filter((r) => r.studentFill === 'Em branco').length}
                    </p>
                  </div>
                  <div className="rounded-lg border border-red-200 bg-red-50/50 p-3 text-center">
                    <p className="text-xs font-medium text-red-600">Dupla</p>
                    <p className="mt-1 text-2xl font-bold text-red-700">
                      {comparisonRows.filter((r) => r.studentFill.includes('dupla')).length}
                    </p>
                  </div>
                  <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3 text-center">
                    <p className="text-xs font-medium text-amber-600">Parcial</p>
                    <p className="mt-1 text-2xl font-bold text-amber-700">
                      {comparisonRows.filter((r) => r.studentFill.includes('parcial')).length}
                    </p>
                  </div>
                </div>
              </div>

              <div className="card p-5">
                <h3 className="mb-3 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
                  <Info size={18} className="text-blue-600" />
                  Resultado esperado do leitor OMR
                </h3>
                <div className="space-y-2 text-sm text-navy-700">
                  <p>
                    <CheckCircle2 size={16} className="inline text-green-600" /> Q1-Q4, Q8-Q10: devem ser
                    reconhecidas como corretas com alta confiança ({'>'}90%)
                  </p>
                  <p>
                    <AlertTriangle size={16} className="inline text-amber-600" /> Q5: deve ser reconhecida
                    como <strong>em branco</strong> (sem marcação)
                  </p>
                  <p>
                    <AlertTriangle size={16} className="inline text-red-600" /> Q6: deve ser reconhecida
                    como <strong>marcação dupla</strong> (A+B) — invalida a questão
                  </p>
                  <p>
                    <AlertTriangle size={16} className="inline text-amber-600" /> Q7: deve ser reconhecida
                    como <strong>duvidosa</strong> (parcial) — requer conferência manual
                  </p>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
