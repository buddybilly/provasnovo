/**
 * CameraCorrectionPage — OMR cartão-resposta reader
 *
 * Full flow:
 * 1. Select exam (with objective questions + gabarito)
 * 2. Select student (optional but recommended)
 * 3. Upload photo/PDF or capture with camera
 * 4. Preview image
 * 5. Process → OMR pipeline (QR detect, perspective correct, bubble detection)
 * 6. Teacher review (OmrReviewPanel)
 * 7. Confirm → save answer_card + responses to DB
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { loadSettings } from '@/lib/settings';
import { supabase } from '@/lib/supabase';
import { loadExamForPdf, type PdfExamData } from '@/lib/pdf-data';
import { correctAnswers, type OmrAnswer, type OmrResult, type CorrectionResult, type GabaritoAnswer, type ProcessingStep, type ProgressUpdate } from '@/lib/omr-processor';
import { decodeExamQrFromFile } from '@/lib/exam-qr';
import { processUploadViaWorker, cancelWorkerProcessing, terminateWorker, warmUpWorker, isWorkerAvailable } from '@/lib/omr-worker-client';
import { OmrReviewPanel, isCleanRead } from '@/components/OmrReviewPanel';
import { verifyWithGemini, shrinkDataUrl, type GeminiCheck } from '@/lib/gemini-verify';
import {
  needsNameConfirmation,
  suggestStudent,
  sanitizeStudentName,
  buildNameScoreCsv,
  nameFromNotes,
} from '@/lib/student-name';
import type { ConsensusCheck } from '@/lib/omr-consensus';
import { DiscursiveOcrSection } from '@/components/DiscursiveOcrSection';
import { OmrValidationPanel } from '@/components/OmrValidationPanel';
import { OmrPhysicalTestPanel } from '@/components/OmrPhysicalTestPanel';
import { OmrLiveReader, type DiscursiveGrade } from '@/components/OmrLiveReader';
import { OMR_VARIANT_LABELS, type OmrVariantMode } from '@/lib/omr-layout';
import type { Exam, Student, AnswerCard } from '@/types/database';
import {
  Camera,
  Upload,
  Loader2,
  AlertCircle,
  ScanLine,
  FileImage,
  FileText,
  CheckCircle2,
  RefreshCw,
  Cpu,
  Info,
  AlertTriangle,
  FlaskConical,
  Video,
  XCircle,
  QrCode,
} from 'lucide-react';

type Phase = 'select' | 'upload' | 'processing' | 'review' | 'saved';

// Versão visível na tela de correção: no app instalado (PWA iOS), fechar e
// reabrir pode retomar a página suspensa SEM recarregar — bundle e worker
// antigos continuam rodando. Mostrar a versão e avisar quando há uma nova
// evita testar código velho achando que é o novo (2026-12-13).
export const CORRECTION_VERSION = 'leitura v3.8 · nome manuscrito + nota · 13/12/2026';

// Nenhuma chamada ao banco pode travar a tela sem resultado: leitura limpa
// registra a nota sozinha, e se o salvamento pendurar (sessão travada,
// rede), a tela ficava em "processando" para sempre, sem nota e sem erro
// (2026-12-13, os dois fluxos). Com timeout, cai na revisão com a nota
// visível e o erro explicado.
function withTimeout<T>(promise: PromiseLike<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    Promise.resolve(promise),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} demorou demais e foi interrompido. A leitura não se perdeu — confira a nota abaixo e toque em registrar de novo.`)), ms),
    ),
  ]);
}
const SAVE_TIMEOUT_MS = 15000;

type CameraCorrectionPageProps = {
  initialCardExamId?: string | null;
  onCardExamConsumed?: () => void;
};

export function CameraCorrectionPage({ initialCardExamId, onCardExamConsumed }: CameraCorrectionPageProps = {}) {
  const [validationMode, setValidationMode] = useState(false);
  const [physicalTestMode, setPhysicalTestMode] = useState(false);
  const [liveReaderMode, setLiveReaderMode] = useState(false);
  // Variante da folha a ler. PADRÃO: 'celular' (otimizada) — é a folha que
  // o professor imprime sempre; depender do QR ('auto') fazia a leitura
  // falhar quando o QR não era reconhecido. Chave v2 de propósito: a
  // antiga guardava 'auto' gravado automaticamente e manteria o problema.
  const [sheetVariant, setSheetVariant] = useState<OmrVariantMode>(() => {
    try {
      const saved = localStorage.getItem('omr_correction_variant_v2');
      // 2026-12-14: leitura sempre na v3.1 celular (moldura grossa);
      // variante salva antiga gerava leitura errada.
      void saved;
      return 'celular';
    } catch {
      return 'celular';
    }
  });
  const [phase, setPhase] = useState<Phase>('select');
  const [exams, setExams] = useState<Exam[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [loadingExams, setLoadingExams] = useState(true);
  const [selectedExamId, setSelectedExamId] = useState<string | null>(null);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);

  // Correção em lote: a avaliação identificada (por QR ou por seleção) vale
  // para todas as folhas do lote, sem identificar de novo, até encerrar o lote.
  const [batchMode, setBatchMode] = useState(false);
  const [batchCount, setBatchCount] = useState(0);
  const [qrScanning, setQrScanning] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const qrInputRef = useRef<HTMLInputElement>(null);
  const batchModeRef = useRef(false);
  batchModeRef.current = batchMode;
  const [pdfData, setPdfData] = useState<PdfExamData | null>(null);
  const [loadingPdfData, setLoadingPdfData] = useState(false);
  const [examLoadError, setExamLoadError] = useState<string | null>(null);
  const [selectHint, setSelectHint] = useState<string | null>(null);
  const [examReloadTick, setExamReloadTick] = useState(0);
  const examSelectorRef = useRef<HTMLDivElement>(null);
  const autoPreselectDone = useRef(false);
  const loadedExamIdRef = useRef<string | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageElement, setImageElement] = useState<HTMLImageElement | null>(null);
  const [omrResult, setOmrResult] = useState<OmrResult | null>(null);
  const [correction, setCorrection] = useState<CorrectionResult | null>(null);
  const [manualAnswers, setManualAnswers] = useState<OmrAnswer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  // Nota registrada sem revisão manual (leitura limpa). Na tela de salvo, a
  // nota aparece em destaque como "registrada automaticamente" JUNTO do
  // gabarito completo questão a questão (OmrReviewPanel readOnly).
  const [autoRegistered, setAutoRegistered] = useState(false);
  // Conferência Gemini da leitura atual (segunda leitura independente).
  const [geminiCheck, setGeminiCheck] = useState<GeminiCheck | null>(null);
  // Nome manuscrito do aluno (lote): lido pela Gemini, confirmado/editado
  // pelo professor antes de gravar nome+nota. Nunca grava sozinho.
  const [studentNameInput, setStudentNameInput] = useState('');
  const [studentNameConfidence, setStudentNameConfidence] = useState<number | null>(null);
  const [savedStudentName, setSavedStudentName] = useState('');
  // Lista nome/nota já registrada nesta avaliação (lote).
  const [nameScoreRows, setNameScoreRows] = useState<Array<{ name: string; score: number }>>([]);
  const [nameScoreTick, setNameScoreTick] = useState(0);
  const [csvCopied, setCsvCopied] = useState(false);
  const [consensusCheck, setConsensusCheck] = useState<ConsensusCheck | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);
  const [progressStep, setProgressStep] = useState<ProcessingStep | null>(null);
  const [stageTimes, setStageTimes] = useState<Record<string, number>>({});
  const [totalTime, setTotalTime] = useState<number | null>(null);
  const [opencvError, setOpencvError] = useState<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  // Horário da leitura exibida: prova na tela que o resultado é da
  // captura atual, não um resultado anterior repetido (2026-12-13:
  // "o app esta repetindo o mesmo resultado", nota 500/4000 antiga).
  const [lastReadAt, setLastReadAt] = useState<Date | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  // Erro precisa aparecer onde o professor está olhando: rola até ele.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [error]);

  // Detecta versão nova publicada (bundle diferente do carregado) ao abrir
  // e ao voltar para o app — no PWA iOS a página suspensa não recarrega.
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  useEffect(() => {
    const check = async () => {
      try {
        const current = [...document.scripts].map((sc) => sc.src).find((src) => /index-[^/]+\.js/.test(src));
        if (!current) return;
        const res = await fetch('/index.html', { cache: 'no-store' });
        const html = await res.text();
        const latest = html.match(/index-[^"']+\.js/)?.[0];
        if (!latest || current.includes(latest)) return;
        setUpdateAvailable(true);
        // Bundle publicado difere do carregado: página suspensa do PWA
        // iOS retomada com código e valores antigos repetia o resultado
        // anterior (2026-12-13). Recarrega sozinho, uma vez por bundle
        // novo (guarda em sessionStorage evita loop), nunca no meio de
        // um processamento. Se já recarregou e continua diferente, o
        // banner manual permanece como saída.
        if (phaseRef.current === 'processing') return;
        const guardKey = `omr_reloaded_for_${latest}`;
        try {
          if (sessionStorage.getItem(guardKey)) return;
          sessionStorage.setItem(guardKey, '1');
        } catch { /* sem sessionStorage: banner manual resolve */ return; }
        window.location.reload();
      } catch { /* sem rede: mantém a versão atual */ }
    };
    void check();
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    document.addEventListener('visibilitychange', onVisible);
    // iOS retoma o PWA suspenso sem visibilitychange confiável:
    // pageshow/focus cobrem a volta ao app.
    window.addEventListener('pageshow', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);
  const cancelRef = useRef(false);
  const isConfirmingRef = useRef(false);
  const initialCardConsumed = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Guarda a variante escolhida para a correção no navegador.
  useEffect(() => {
    try {
      localStorage.setItem('omr_correction_variant_v2', sheetVariant);
    } catch {
      // Armazenamento indisponível — a escolha vale só nesta sessão.
    }
  }, [sheetVariant]);

  // Auto-open card generator when navigated with initialCardExamId
  useEffect(() => {
    if (initialCardExamId && !loadingExams && !initialCardConsumed.current) {
      initialCardConsumed.current = true;
      setSelectedExamId(initialCardExamId);
      setPhysicalTestMode(true);
      onCardExamConsumed?.();
    }
  }, [initialCardExamId, loadingExams, onCardExamConsumed]);

  // Load exams
  useEffect(() => {
    supabase
      .from('exams')
      .select('*')
      .order('created_at', { ascending: false })
      .then(({ data, error: examsError }) => {
        if (examsError) {
          setExamLoadError(`Não foi possível carregar suas avaliações: ${examsError.message}`);
        }
        setExams((data as Exam[]) ?? []);
        setLoadingExams(false);
      });
  }, []);

  // Pré-seleciona a avaliação entregue mais recente ao abrir a página, para
  // o botão "Leitura ao vivo" já nascer habilitado (sem isso ele ficava
  // desabilitado no topo, longe da lista, sem nenhuma dica do porquê).
  useEffect(() => {
    if (loadingExams || autoPreselectDone.current) return;
    autoPreselectDone.current = true;
    if (selectedExamId || initialCardExamId) return;
    const latest = exams.find((e) => ['entregue', 'aplicada', 'corrigida'].includes(e.status));
    if (latest) setSelectedExamId(latest.id);
  }, [loadingExams, exams, selectedExamId, initialCardExamId]);

  // Load students when exam selected (filter by exam's class if available)
  useEffect(() => {
    if (!selectedExamId) return;
    let cancelled = false;
    setLoadingPdfData(true);
    setExamLoadError(null);
    // Troca de avaliação zera; recarga da MESMA (volta ao app) mantém os
    // dados atuais na tela até os novos chegarem.
    if (loadedExamIdRef.current !== selectedExamId) setPdfData(null);
    loadExamForPdf(selectedExamId)
      .then((data) => {
        if (cancelled) return;
        if (!data) {
          setExamLoadError('Não foi possível carregar esta avaliação (sem questões vinculadas ou falha de conexão). Toque em "Tentar de novo" ou escolha outra avaliação abaixo.');
          return;
        }
        loadedExamIdRef.current = selectedExamId;
        setPdfData(data);
        setSelectHint(null);
      })
      .catch((err) => {
        if (!cancelled) {
          setExamLoadError(`Erro ao carregar a avaliação: ${err instanceof Error ? err.message : 'falha inesperada'}. Toque em "Tentar de novo".`);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPdfData(false);
      });
    supabase
      .from('students')
      .select('*')
      .order('name')
      .then(({ data }) => {
        setStudents((data as Student[]) ?? []);
      });
    return () => { cancelled = true; };
  }, [selectedExamId, examReloadTick]);

  // Valores e gabarito sempre atuais: se a configuração foi alterada em
  // outra sessão (ex.: redistribuição 250 → 120 no computador) com esta
  // página aberta/suspensa no celular, o pdfData em memória continuava
  // com os valores antigos e a nota saía velha (500/4000 em 2026-12-13).
  // Ao voltar ao app, recarrega a avaliação selecionada.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      if (!selectedExamId || phaseRef.current === 'processing') return;
      setExamReloadTick((t) => t + 1);
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [selectedExamId]);

  // Lista nome/nota registrada nesta avaliação: visível durante o lote e
  // exportável (CSV/copiar) ao final.
  useEffect(() => {
    if (!selectedExamId) { setNameScoreRows([]); return; }
    let cancelled = false;
    supabase
      .from('answer_cards')
      .select('*')
      .eq('exam_id', selectedExamId)
      .neq('scan_status', 'descartado')
      .order('created_at', { ascending: true })
      .then(({ data }) => {
        if (cancelled || !data) return;
        const byId = new Map(students.map((st) => [st.id, st.name]));
        setNameScoreRows(
          (data as Array<Record<string, unknown>>)
            .filter((c) => c.final_score != null)
            .map((c) => ({
              name:
                sanitizeStudentName(c.student_name) ||
                (typeof c.student_id === 'string' ? byId.get(c.student_id) ?? '' : '') ||
                nameFromNotes(typeof c.notes === 'string' ? c.notes : null),
              score: Number(c.final_score),
            })),
        );
      });
    return () => { cancelled = true; };
  }, [selectedExamId, students, nameScoreTick]);

  // Pré-aquece o worker (jsQR + OpenCV) ao entrar na página, para a
  // primeira foto enviada não pagar o download/compilação do WASM (~11 MB).
  useEffect(() => {
    warmUpWorker();
  }, []);

  // Cleanup só ao sair da página. Antes dependia de cameraStream: mudar
  // o stream terminava o worker no meio de uma leitura, que ficava sem
  // resultado e sem mensagem (2026-12-13).
  const cameraStreamRef = useRef<MediaStream | null>(null);
  cameraStreamRef.current = cameraStream;
  useEffect(() => {
    return () => {
      cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
      terminateWorker();
    };
  }, []);

  // Attach the camera stream to the video element once the modal renders.
  // startCamera runs before the modal exists, so videoRef is null there and
  // the stream would never reach the <video> (black camera screen).
  useEffect(() => {
    if (cameraActive && cameraStream && videoRef.current) {
      videoRef.current.srcObject = cameraStream;
      videoRef.current.play().catch(() => {});
    }
  }, [cameraActive, cameraStream]);

  const objectiveQuestions = useMemo(
    () => pdfData?.questions.filter((q) => q.question_type === 'objetiva') ?? [],
    [pdfData],
  );
  const objectiveCount = objectiveQuestions.length;

  // Questões discursivas da avaliação (numeradas após as objetivas, como na folha).
  const discursiveQuestions = useMemo(
    () => pdfData?.questions.filter((q) => q.question_type === 'discursiva') ?? [],
    [pdfData],
  );

  // Build gabarito from pdfData — memoized so it keeps a stable identity
  // across re-renders. Without this, the gabarito array gets a new reference
  // every render, which cascades into OmrLiveReader's useCallback deps and
  // tears down/recreates the setInterval on every state update.
  const gabarito: GabaritoAnswer[] = useMemo(
    () => objectiveQuestions.map((q, i) => ({
      questionNumber: i + 1,
      correctLabel: q.answer_key?.correct_label ?? '?',
      score: q.exam_score,
    })),
    [objectiveQuestions],
  );

  // Nova captura NUNCA reexibe resultado anterior: limpa leitura, nota,
  // respostas manuais e conferência antes de qualquer processamento.
  const clearReadingState = useCallback(() => {
    setOmrResult(null);
    setCorrection(null);
    setManualAnswers([]);
    setGeminiCheck(null);
    setStudentNameInput('');
    setStudentNameConfidence(null);
    setConsensusCheck(null);
    setAutoRegistered(false);
    setLastReadAt(null);
  }, []);

  const handleSelectExam = useCallback((examId: string) => {
    setSelectHint(null);
    setExamLoadError(null);
    setSelectedExamId(examId);
    setImagePreview(null);
    setImageElement(null);
    clearReadingState();
    setError(null);
    setPhase('upload');
  }, [clearReadingState]);

  // Botão principal nunca fica morto: sem avaliação carregada, ele leva o
  // professor até o seletor e explica o que falta, em vez de só desabilitar.
  const handleLiveReaderClick = useCallback(() => {
    if (pdfData) {
      setLiveReaderMode(true);
      return;
    }
    setPhase('select');
    setSelectHint(
      loadingPdfData
        ? 'Carregando a avaliação selecionada... aguarde um instante e toque de novo em "Leitura ao vivo".'
        : 'Selecione a avaliação abaixo para começar a leitura ao vivo.',
    );
    requestAnimationFrame(() => {
      examSelectorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, [pdfData, loadingPdfData]);

  const startBatch = useCallback((examId: string) => {
    setSelectedExamId(examId);
    setBatchMode(true);
    setBatchCount(0);
    setError(null);
    setPhase('upload');
  }, []);

  const endBatch = useCallback(() => {
    setBatchMode(false);
    setBatchCount(0);
    setSelectedExamId(null);
    setSelectedStudentId(null);
    setPdfData(null);
    setAutoRegistered(false);
    setPhase('select');
  }, []);

  /** Fotografa o QR da folha oficial de respostas e inicia o lote dessa avaliação. */
  const handleQrPhoto = useCallback(async (file: File | null) => {
    if (!file) return;
    setQrScanning(true);
    setQrError(null);
    try {
      const examId = await decodeExamQrFromFile(file);
      if (!examId) {
        setQrError('Nenhum QR de avaliação encontrado na foto. Fotografe o QR da folha de respostas, bem enquadrado e com boa luz.');
        return;
      }
      const exam = exams.find((e) => e.id === examId);
      if (!exam) {
        setQrError('O QR é de uma avaliação que não está na sua lista. Confira se a prova impressa é desta conta.');
        return;
      }
      startBatch(exam.id);
    } catch (err) {
      setQrError(err instanceof Error ? err.message : 'Falha ao ler o QR. Tente outra foto.');
    } finally {
      setQrScanning(false);
    }
  }, [exams, startBatch]);

  const handleFileUpload = useCallback((file: File) => {
    setError(null);
    setOpencvError(null);
    // Foto nova = leitura nova: apaga o resultado anterior na hora e
    // volta para 'upload' para o processamento automático disparar —
    // antes, enviar foto com a tela em revisão/salvo mantinha o
    // resultado velho na tela ("repetindo o mesmo resultado").
    clearReadingState();
    setPhase('upload');
    if (file.type === 'application/pdf') {
      renderPdfFirstPage(file).then((img) => {
        if (img) {
          setImageElement(img);
          setImagePreview(img.src);
        } else {
          setError('Não foi possível renderizar o PDF. Tente exportar como imagem (JPG/PNG) e enviar novamente.');
        }
      });
      return;
    }
    const isHeic = /heic|heif/.test(file.type) || /\.(heic|heif)$/i.test(file.name);
    if (!file.type.startsWith('image/') && !isHeic) {
      setError('Formato não suportado. Envie uma imagem (JPG, PNG) ou arquivo PDF.');
      return;
    }
    // Foto do iPhone vem em resolução total (até 48 MP): decodificar,
    // desenhar em canvas integral e gerar dataURL gigante estoura a
    // memória do PWA no iOS — o app é morto e volta à tela inicial sem
    // resultado (2026-12-13). Reduz para 1600px no lado maior ANTES de
    // qualquer canvas/dataURL; o leitor já trabalha nessa resolução.
    const MAX_SIDE = 1600;
    const loadBitmap = async (blob: Blob): Promise<ImageBitmap> => {
      try {
        return await createImageBitmap(blob, { imageOrientation: 'from-image' });
      } catch {
        return createImageBitmap(blob);
      }
    };
    const process = async (blob: Blob) => {
      const bitmap = await loadBitmap(blob);
      const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Sem contexto de canvas');
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Não foi possível carregar a imagem.'));
        img.src = dataUrl;
      });
      setImageElement(img);
      setImagePreview(img.src);
    };
    void (async () => {
      try {
        if (isHeic) {
          // HEIC não decodifica em canvas: converte com o heic2any local.
          const w = window as unknown as { heic2any?: (o: { blob: Blob; toType: string; quality: number }) => Promise<Blob | Blob[]> };
          if (!w.heic2any) {
            await new Promise<void>((resolve, reject) => {
              const script = document.createElement('script');
              script.src = '/heic2any.min.js';
              script.onload = () => resolve();
              script.onerror = () => reject(new Error('Não foi possível carregar o conversor HEIC.'));
              document.head.appendChild(script);
            });
          }
          const converted = await w.heic2any!({ blob: file, toType: 'image/jpeg', quality: 0.9 });
          await process(Array.isArray(converted) ? converted[0] : converted);
        } else {
          await process(file);
        }
      } catch {
        setError('Não foi possível carregar esta foto. Tente de novo ou envie como JPG.');
      }
    })();
  }, [clearReadingState]);

  /**
   * Salva a correção no banco — o mesmo fluxo para o registro manual e para
   * o registro automático (leitura limpa): checagem de duplicata, validação
   * dos IDs das questões, insert do answer_card e das responses, com
   * rollback do cartão se o insert das responses falhar.
   *
   * Devolve true quando o cartão foi registrado; false quando não foi (o
   * erro fica no estado `error` e a leitura permanece na tela para revisão
   * manual — a leitura nunca se perde por uma falha de salvamento). Não muda
   * de fase nem conta lote: quem chama decide o que fazer depois.
   */
  const saveCorrection = useCallback(async (args: {
    answers: OmrAnswer[];
    correction: CorrectionResult;
    omrResult: OmrResult | null;
    notes: string;
    studentName?: string;
    studentId?: string | null;
  }): Promise<boolean> => {
    if (!selectedExamId) return false;
    if (isConfirmingRef.current) return false;
    isConfirmingRef.current = true;
    setIsSaving(true);
    setError(null);

    try {
      const effectiveStudentId = args.studentId !== undefined ? args.studentId : selectedStudentId;
      const effectiveName = sanitizeStudentName(args.studentName);
      // Duplicate check: only when a student is selected.
      // Anonymous cards (no student) are allowed to have multiples per exam.
      if (effectiveStudentId) {
        const { data: existing } = await withTimeout(supabase
          .from('answer_cards')
          .select('id, scan_status')
          .eq('exam_id', selectedExamId)
          .eq('student_id', effectiveStudentId)
          .neq('scan_status', 'descartado')
          .maybeSingle(), SAVE_TIMEOUT_MS, 'A verificação de duplicidade');

        if (existing) {
          setError('Já existe um cartão processado para este aluno nesta avaliação. Descarte o cartão anterior antes de processar novamente.');
          return false;
        }
      }

      // Prepare marked answers
      const markedAnswers: Record<string, string | null> = {};
      for (const ans of args.answers) {
        markedAnswers[String(ans.questionNumber)] = ans.selectedLabel;
      }

      const hasReviewNeeded = args.answers.some((a) => a.status === 'doubtful' || a.status === 'double');

      // Validate all question_ids before inserting anything
      const responseRows: Array<{
        exam_id: string;
        student_id: string | null;
        question_id: string;
        selected_label: string | null;
        score: number;
        approved: boolean;
      }> = [];

      for (const ans of args.answers) {
        const q = objectiveQuestions[ans.questionNumber - 1];
        if (!q?.id) {
          setError(`Questão ${ans.questionNumber} não possui um ID válido no banco de dados. Não é possível registrar as respostas. Verifique se todas as questões objetivas estão corretamente vinculadas à avaliação.`);
          return false;
        }
        responseRows.push({
          exam_id: selectedExamId,
          student_id: effectiveStudentId || null,
          question_id: q.id,
          selected_label: ans.selectedLabel,
          score: args.correction.answers.find((c) => c.questionNumber === ans.questionNumber)?.earnedScore ?? 0,
          approved: true,
        });
      }

      // Insert answer_card. student_name vem da migração 0009; se ela
      // ainda não foi aplicada no banco, o insert falha na coluna e a
      // gente repete sem ela, guardando o nome em notes ("Aluno: X") —
      // nome+nota nunca se perdem por causa da migração pendente.
      const cardPayload: Record<string, unknown> = {
          exam_id: selectedExamId,
          student_id: effectiveStudentId || null,
          student_name: effectiveName || null,
          marked_answers: markedAnswers,
          scan_status: 'corrigido',
          review_needed: hasReviewNeeded,
          card_version: args.omrResult?.cardVersion ?? null,
          detected_qr_payload: args.omrResult?.qrPayload ?? null,
          omr_confidence: args.answers.reduce((sum, a) => sum + a.confidence, 0) / (args.answers.length || 1),
          final_score: args.correction.totalScore,
          confirmed_at: new Date().toISOString(),
          notes: args.notes || null,
          processed_at: new Date().toISOString(),
      };
      let { data: cardData, error: cardError } = await withTimeout(supabase
        .from('answer_cards')
        .insert(cardPayload)
        .select()
        .maybeSingle(), SAVE_TIMEOUT_MS, 'O registro da nota');

      if (cardError && /student_name|schema cache/i.test(cardError.message)) {
        const { student_name: _omit, ...fallbackPayload } = cardPayload;
        const retry = await withTimeout(supabase
          .from('answer_cards')
          .insert({
            ...fallbackPayload,
            notes: [effectiveName ? `Aluno: ${effectiveName}` : '', args.notes]
              .filter(Boolean)
              .join('\n') || null,
          })
          .select()
          .maybeSingle(), SAVE_TIMEOUT_MS, 'O registro da nota');
        cardData = retry.data;
        cardError = retry.error;
      }
      if (cardError) throw cardError;

      const cardRow = cardData as AnswerCard | null;
      if (!cardRow) {
        setError('Falha ao registrar cartão: nenhum registro foi retornado após a inserção.');
        return false;
      }

      // Insert responses — if this fails, rollback the answer_card by its exact ID
      const { error: responsesError } = await withTimeout(supabase.from('responses').insert(responseRows), SAVE_TIMEOUT_MS, 'O registro das respostas');

      if (responsesError) {
        const { error: rollbackError } = await withTimeout(supabase
          .from('answer_cards')
          .delete()
          .eq('id', cardRow.id), SAVE_TIMEOUT_MS, 'A remoção do cartão incompleto');

        if (rollbackError) {
          setError(`Falha ao salvar respostas individuais: ${responsesError.message}. ` +
            `Tentativa de remover o cartão criado também falhou (ID: ${cardRow.id}). ` +
            `FALHA PARCIAL: um cartão sem respostas individuais pode ter permanecido no banco. ` +
            `Entre em contato com o suporte informando o ID do cartão: ${cardRow.id}.`);
        } else {
          setError(`Falha ao salvar respostas individuais: ${responsesError.message}. ` +
            `O cartão foi removido para evitar dados incompletos. Tente novamente.`);
        }
        return false;
      }

      setSavedStudentName(effectiveName);
      setNameScoreTick((t) => t + 1);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar correção.');
      return false;
    } finally {
      setIsSaving(false);
      isConfirmingRef.current = false;
    }
  }, [selectedExamId, selectedStudentId, objectiveQuestions]);

  const handleProcess = useCallback(async () => {
    if (!imageElement) {
      setError('Envie a foto da folha primeiro e toque em processar.');
      return;
    }
    if (objectiveCount === 0) {
      setError('A avaliação selecionada não tem questões objetivas carregadas. Selecione a avaliação de novo acima e aguarde carregar.');
      return;
    }
    if (phase === 'processing') return; // prevent double-click during processing
    clearReadingState();
    setPhase('processing');
    setError(null);
    setOpencvError(null);
    setProgressLabel('Iniciando...');
    setProgressStep('loading');
    setStageTimes({});
    setTotalTime(null);
    cancelRef.current = false;

    try {
      // Route through Web Worker — all OpenCV/jsQR processing runs off the
      // main thread so the UI stays responsive. No main-thread fallback.
      const result = await processUploadViaWorker(
        imageElement,
        objectiveCount,
        (update: ProgressUpdate) => {
          setProgressStep(update.step);
          setProgressLabel(update.label);
          if (update.elapsedMs > 0) {
            setStageTimes((prev) => ({ ...prev, [update.step]: update.elapsedMs }));
          }
          if (update.step === 'done') {
            setTotalTime(update.elapsedMs);
          }
        },
        () => cancelRef.current,
        sheetVariant,
      );
      setOmrResult(result);
      setLastReadAt(new Date());

      if (!result.success) {
        setError(result.error ?? 'Falha no processamento do cartão.');
        setPhase('upload');
        return;
      }

      // Travas de sanidade: alinhamento não confirmado, leitura
      // implausível ou folha de teste antiga nunca viram nota.
      if (result.warnings.some((w) => w.includes('QR_TESTE_ZERADO'))) {
        setError('Esta é a folha de teste ANTIGA (QR zerado). Imprima a folha nova — "FOLHA v3.1" impresso grande abaixo do quadro de respostas.');
        setPhase('upload');
        return;
      }
      if (result.warnings.some((w) => w.includes('ALINHAMENTO_NAO_CONFIRMADO') || w.includes('LEITURA_IMPLAUSIVEL'))) {
        setError('Não consegui alinhar a folha com segurança. Fotografe de novo com o QUADRO DE RESPOSTAS inteiro (moldura preta grossa) visível, sem cortar as bordas.');
        setPhase('upload');
        return;
      }

      // Check if OpenCV fell back to simplified mode
      const opencvWarning = result.warnings.find((w) => w.includes('OpenCV'));
      if (opencvWarning && !result.cornerMarkers) {
        setOpencvError(opencvWarning);
      }

      // Initialize manual answers from OMR result
      setManualAnswers([...result.answers]);

      // Compute correction
      const corr = correctAnswers(result.answers, gabarito);
      setCorrection(corr);

      // Conferência Gemini: segunda leitura independente da folha antes
      // de registrar sozinho. Discordância → revisão (não registra);
      // indisponível → segue só com o OMR, com aviso no gabarito.
      setProgressLabel('Conferindo com Gemini…');
      const check = imagePreview
        ? await verifyWithGemini(await shrinkDataUrl(imagePreview), result.answers)
        : ({ status: 'unavailable', reason: 'sem imagem para conferir' } as GeminiCheck);
      setGeminiCheck(check);
      const nameReading = check.status !== 'unavailable' ? check.studentName ?? null : null;
      setStudentNameInput(nameReading?.name ?? '');
      setStudentNameConfidence(nameReading ? nameReading.confidence : null);

      // Leitura limpa: registra a nota sozinha, sem pedir confirmação.
      // EXCEÇÃO nome+nota: em lote, ou com nome manuscrito lido, a tela
      // de revisão abre para ele confirmar nome+nota — nome nunca grava
      // sozinho. Folha sem nome fora do lote segue automática.
      // Se o registro falhar, cai na revisão manual com a leitura intacta
      // (o erro já foi exibido acima) — nunca se perde a leitura.
      if (
        isCleanRead(result.answers) &&
        check.status !== 'disagree' &&
        !needsNameConfirmation(nameReading, batchModeRef.current)
      ) {
        setProgressLabel('Leitura limpa — registrando a nota automaticamente...');
        const ok = await saveCorrection({ answers: result.answers, correction: corr, omrResult: result, notes: '' });
        if (ok) {
          setAutoRegistered(true);
          setPhase('saved');
          return;
        }
      }

      setPhase('review');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro inesperado durante processamento.';
      if (msg.includes('cancelado')) {
        setPhase('upload');
      } else if (msg.includes('Já existe um processamento')) {
        // Concurrent guard — shouldn't happen due to UI guard, but handle gracefully
        setError(msg);
        setPhase('upload');
      } else if (
        msg.includes('não suporta Web Worker') ||
        msg.includes('Web Worker não disponível') ||
        msg.includes('não foi possível iniciar o processamento')
      ) {
        setError(msg);
        setPhase('upload');
      } else if (msg.includes('OpenCV') || msg.includes('Timeout') || msg.includes('timeout')) {
        setOpencvError(msg);
        setPhase('upload');
      } else {
        setError(msg);
        setPhase('upload');
      }
    } finally {
      setProgressLabel(null);
      setProgressStep(null);
    }
  }, [imageElement, imagePreview, objectiveCount, gabarito, phase, saveCorrection, clearReadingState]);

  // Nota exibida sempre com os valores ATUAIS: se a configuração foi
  // redistribuída (250 → 120) e os dados recarregaram, a correção em
  // tela recalcula em vez de repetir a nota antiga.
  const gabaritoKey = gabarito.map((g) => `${g.correctLabel}:${g.score}`).join('|');
  const lastGabaritoKeyRef = useRef(gabaritoKey);
  useEffect(() => {
    if (lastGabaritoKeyRef.current === gabaritoKey) return;
    lastGabaritoKeyRef.current = gabaritoKey;
    if (manualAnswers.length > 0 && gabarito.length > 0) {
      setCorrection(correctAnswers(manualAnswers, gabarito));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gabaritoKey]);

  const handleAnswerChange = useCallback((questionNumber: number, newLabel: string | null) => {
    setManualAnswers((prev) =>
      prev.map((ans) => {
        if (ans.questionNumber !== questionNumber) return ans;

        let status: OmrAnswer['status'] = 'blank';
        if (newLabel) {
          status = 'filled';
          ans.fillRatios = { ...ans.fillRatios };
          // Mark only selected as filled
          for (const label of ['A', 'B', 'C', 'D', 'E']) {
            ans.fillRatios[label] = label === newLabel ? 0.9 : 0;
          }
        }

        return {
          ...ans,
          selectedLabel: newLabel,
          status,
          confidence: newLabel ? 1.0 : 0.9,
        };
      }),
    );

    // Recompute correction
    const updated = manualAnswers.map((ans) =>
      ans.questionNumber === questionNumber
        ? { ...ans, selectedLabel: newLabel, status: (newLabel ? 'filled' : 'blank') as OmrAnswer['status'] }
        : ans,
    );
    const corr = correctAnswers(updated, gabarito);
    setCorrection(corr);
  }, [manualAnswers, gabarito]);

  const handleConfirm = useCallback(async (notes: string) => {
    if (!selectedExamId || !correction || !omrResult) return;
    const ok = await saveCorrection({
      answers: manualAnswers,
      correction,
      omrResult,
      notes,
      studentName: studentNameInput,
    });
    if (!ok) return;
    setAutoRegistered(false);
    if (batchModeRef.current) setBatchCount((c) => c + 1);
    setPhase('saved');
  }, [selectedExamId, correction, omrResult, manualAnswers, saveCorrection, studentNameInput]);

  // Confirm handler for live reader — receives processed data from the live component.
  // Devolve false quando o registro não aconteceu, para o leitor ao vivo cair
  // na revisão manual sem perder a leitura.
  const handleLiveConfirm = useCallback(async (data: {
    answers: OmrAnswer[];
    correction: CorrectionResult;
    omrResult: OmrResult;
    notes: string;
    auto?: boolean;
    geminiCheck?: GeminiCheck | null;
    consensusCheck?: ConsensusCheck | null;
    studentName?: string;
    studentId?: string | null;
  }): Promise<boolean> => {
    if (!selectedExamId) return false;
    const ok = await saveCorrection({
      answers: data.answers,
      correction: data.correction,
      omrResult: data.omrResult,
      notes: data.notes,
      studentName: data.studentName,
      studentId: data.studentId,
    });
    if (!ok) return false;
    // Guarda a leitura na página para a tela de salvo mostrar o gabarito
    // completo junto da nota (antes, leitura limpa ao vivo mostrava só a
    // nota, sem questão a questão — relato de 2026-12-13).
    setOmrResult(data.omrResult);
    setManualAnswers([...data.answers]);
    setCorrection(data.correction);
    setGeminiCheck(data.geminiCheck ?? null);
    setStudentNameInput(data.studentName ?? '');
    setConsensusCheck(data.consensusCheck ?? null);
    setAutoRegistered(data.auto ?? false);
    setLastReadAt(new Date());
    setLiveReaderMode(false);
    if (batchModeRef.current) setBatchCount((c) => c + 1);
    setPhase('saved');
    return true;
  }, [selectedExamId, saveCorrection]);

  /**
   * Correção ao vivo da discursiva: salva o texto lido (OCR) e pede a nota
   * sugerida à IA. Devolve a sugestão para o leitor ao vivo exibir.
   */
  const handleLiveDiscursiveGrade = useCallback(async (questionId: string, text: string): Promise<DiscursiveGrade> => {
    if (!selectedExamId) throw new Error('Avaliação não selecionada.');
    const trimmed = text.trim();
    if (!trimmed) throw new Error('Texto vazio.');
    let query = supabase
      .from('responses')
      .select('id')
      .eq('exam_id', selectedExamId)
      .eq('question_id', questionId);
    query = selectedStudentId ? query.eq('student_id', selectedStudentId) : query.is('student_id', null);
    const { data: existing, error: findError } = await query.maybeSingle();
    if (findError) throw findError;
    let responseId: string;
    if (existing) {
      responseId = (existing as { id: string }).id;
      const { error } = await supabase
        .from('responses')
        .update({ discursive_answer: trimmed })
        .eq('id', responseId);
      if (error) throw error;
    } else {
      const { data, error } = await supabase
        .from('responses')
        .insert({
          exam_id: selectedExamId,
          student_id: selectedStudentId,
          question_id: questionId,
          selected_label: null,
          discursive_answer: trimmed,
          score: null,
          approved: false,
        })
        .select('id')
        .maybeSingle();
      if (error || !data) throw error ?? new Error('Falha ao salvar a resposta discursiva.');
      responseId = (data as { id: string }).id;
    }
    const provider = loadSettings().aiProvider;
    const { data, error: invokeError } = await supabase.functions.invoke('correct-discursive', {
      body: { examId: selectedExamId, responseId, provider },
    });
    if (invokeError) {
      let detail = invokeError.message;
      const ctx = (invokeError as { context?: { json(): Promise<unknown> } }).context;
      if (ctx) {
        try {
          const errBody = (await ctx.json()) as { error?: string };
          detail = errBody?.error ?? detail;
        } catch {
          // Mantém a mensagem original.
        }
      }
      throw new Error(detail);
    }
    const suggestion = (data as { suggestion?: DiscursiveGrade['suggestion'] })?.suggestion;
    if (!suggestion || typeof suggestion.suggested_score !== 'number') {
      throw new Error('Resposta inválida da IA.');
    }
    return { responseId, suggestion };
  }, [selectedExamId, selectedStudentId]);

  /** Confirma a nota da discursiva lida ao vivo (salva nota + feedback e aprova). */
  const handleLiveDiscursiveSave = useCallback(async (
    responseId: string,
    score: number,
    suggestion: DiscursiveGrade['suggestion'],
  ) => {
    const { error } = await supabase
      .from('responses')
      .update({
        score,
        ai_feedback: suggestion as unknown as Record<string, unknown>,
        approved: true,
      })
      .eq('id', responseId);
    if (error) throw error;
  }, []);

  // Fotografou/enviou = quer o resultado: processa sozinho ao receber a
  // foto, sem exigir tocar em "Processar" abaixo da dobra (2026-12-13:
  // "mostra a folha fotografada, não dá o resultado e volta a tela").
  const autoProcessedRef = useRef<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!imageElement || phase !== 'upload' || objectiveCount === 0) return;
    if (autoProcessedRef.current === imageElement) return;
    autoProcessedRef.current = imageElement;
    void handleProcess();
  }, [imageElement, phase, objectiveCount, handleProcess]);

  const handleReset = useCallback(() => {
    clearReadingState();
    setImagePreview(null);
    setImageElement(null);
    // Em lote, o próximo cartão é de outro aluno: limpa o aluno, mantém a avaliação.
    if (batchModeRef.current) setSelectedStudentId(null);
    setPhase('upload');
    setError(null);
    setOpencvError(null);
  }, [clearReadingState]);

  // Sem avanço automático após o registro: o gabarito completo fica na
  // tela junto da nota até o professor tocar em avançar/corrigir outro
  // (2026-12-13: "não está dando aquele gabarito como antes" — a tela de
  // salvo mostrava só a nota e, em lote, ainda sumia em 3s).

  const handleCancelProcess = useCallback(() => {
    cancelRef.current = true;
    cancelWorkerProcessing();
    // Ensure we exit the processing phase immediately — the promise rejection
    // from cancelWorkerProcessing will also route through the catch block,
    // but this prevents any flicker.
    setPhase('upload');
    setProgressLabel(null);
    setProgressStep(null);
  }, []);

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      setCameraStream(stream);
      setCameraActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play();
      }
    } catch {
      setError('Não foi possível acessar a câmera. Verifique as permissões do navegador.');
    }
  }, []);

  const capturePhoto = useCallback(() => {
    if (!videoRef.current || !canvasRef.current) return;
    clearReadingState();
    setPhase('upload');
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);

    const img = new Image();
    img.onload = () => {
      setImageElement(img);
      setImagePreview(img.src);
    };
    img.src = canvas.toDataURL('image/jpeg', 0.92);

    // Stop camera
    cameraStream?.getTracks().forEach((t) => t.stop());
    setCameraStream(null);
    setCameraActive(false);
  }, [cameraStream, clearReadingState]);

  const stopCamera = useCallback(() => {
    cameraStream?.getTracks().forEach((t) => t.stop());
    setCameraStream(null);
    setCameraActive(false);
  }, [cameraStream]);

  // ─── Render ─────────────────────────────────────────────────────────────

  if (loadingExams) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 size={28} className="animate-spin text-teal-600" />
      </div>
    );
  }

  if (liveReaderMode) {
    return (
      <div className="space-y-6 animate-fade-in">
        <OmrLiveReader
          objectiveCount={objectiveCount}
          gabarito={gabarito}
          examName={exams.find((e) => e.id === selectedExamId)?.name ?? 'Avaliação'}
          onConfirm={handleLiveConfirm}
          onClose={() => setLiveReaderMode(false)}
          sheetVariant={sheetVariant}
          onSheetVariantChange={setSheetVariant}
          discursiveQuestions={discursiveQuestions.map((q, i) => ({
            id: q.id,
            number: objectiveCount + i + 1,
            content: q.content,
            maxScore: q.exam_score,
          }))}
          students={students}
          batchMode={batchMode}
          gradeDiscursive={handleLiveDiscursiveGrade}
          saveDiscursiveGrade={handleLiveDiscursiveSave}
        />
      </div>
    );
  }

  if (validationMode) {
    return (
      <div className="space-y-6 animate-fade-in">
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setValidationMode(false)}
            className="btn-secondary"
          >
            Voltar para Correção de Provas
          </button>
        </div>
        <OmrValidationPanel
          objectiveCount={objectiveCount || 8}
          onClose={() => setValidationMode(false)}
        />
      </div>
    );
  }

  if (physicalTestMode) {
    return (
      <div className="space-y-6 animate-fade-in">
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setPhysicalTestMode(false)}
            className="btn-secondary"
          >
            Voltar para Correção de Provas
          </button>
        </div>
        <OmrPhysicalTestPanel
          initialExamId={initialCardExamId}
          onResetSelection={() => {
            setPhysicalTestMode(false);
          }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <Camera size={24} />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">Correção de Provas</h1>
            <p className="text-sm text-navy-500">Leitura óptica de cartões-resposta via smartphone ou scanner. <span className="text-xs text-navy-400">({CORRECTION_VERSION})</span></p>
          </div>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleLiveReaderClick}
            className="btn-primary px-5 py-3 text-base"
            title={pdfData ? 'Apontar a câmera e ler sem fotografar' : 'Selecione uma avaliação primeiro'}
          >
            {loadingPdfData ? <Loader2 size={18} className="animate-spin" /> : <Video size={18} />}
            Leitura ao vivo
          </button>
          <button
            type="button"
            onClick={() => setPhysicalTestMode(true)}
            className="btn-secondary"
          >
            <FileText size={16} />
            Gerar cartão-resposta OMR
          </button>
          <button
            type="button"
            onClick={() => setValidationMode(true)}
            className="btn-secondary"
          >
            <FlaskConical size={16} />
            Validação OMR
          </button>
        </div>
      </div>

      {/* MVP notice */}
      <div className="flex items-start gap-2.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">
        <Info size={18} className="mt-0.5 shrink-0" />
        <span>
          <strong>MVP em validação.</strong> O reconhecimento óptico funciona com fotografias de cartões impressos,
          mas ainda não foi testado com fotos reais de cartões preenchidos por alunos.
          Leituras sem dúvidas são registradas automaticamente e o gabarito completo
          aparece junto da nota; só as questões duvidosas ou com marcação dupla pedem
          sua revisão antes do registro. Antes de registrar sozinho, a Gemini faz uma
          segunda leitura de conferência: se discordar do leitor, a revisão abre para
          você decidir.
        </span>
      </div>

      {/* Variante da folha — o leitor detecta sozinho pela versão do QR;
          só force uma variante se a detecção falhar. */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-navy-100 bg-navy-50/50 px-4 py-3">
        <ScanLine size={16} className="shrink-0 text-teal-600" />
        <span className="text-xs font-medium text-navy-700">Folha a ler:</span>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Variante da folha a ler">
          {(['celular', 'oficial', 'auto'] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setSheetVariant(v)}
              className={`rounded-lg border-2 px-4 py-2.5 text-sm font-semibold transition-colors ${
                sheetVariant === v
                  ? 'border-teal-500 bg-teal-50 text-teal-800'
                  : 'border-navy-200 bg-white text-navy-600 hover:border-teal-300'
              }`}
            >
              {v === 'auto' ? 'Automática (pelo QR)' : OMR_VARIANT_LABELS[v]}
            </button>
          ))}
        </div>
        <span className="text-xs text-navy-500">
          {sheetVariant === 'auto'
            ? 'O leitor identifica a folha pela versão do QR (2.0 oficial, 3.0 otimizada).'
            : sheetVariant === 'celular'
              ? 'Lendo a folha otimizada (v3.0) — bolhas de 9mm. Na leitura ao vivo, alinhe a moldura preta com o quadro.'
              : 'Lendo a folha oficial (v2.0).'}
        </span>
      </div>

      {updateAvailable && (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="flex w-full items-center gap-2.5 rounded-lg border border-teal-300 bg-teal-50 px-4 py-3 text-left text-sm font-semibold text-teal-800"
        >
          <RefreshCw size={18} className="shrink-0" />
          ⚠️ Versão antiga do app — toque aqui para atualizar ANTES de ler. Ler agora repete resultado e valores antigos.
        </button>
      )}

      {error && (
        <div ref={errorRef} className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {examLoadError && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} className="shrink-0" />
          <span className="flex-1">{examLoadError}</span>
          {selectedExamId && (
            <button
              type="button"
              onClick={() => setExamReloadTick((t) => t + 1)}
              className="btn-secondary"
            >
              <RefreshCw size={16} />
              Tentar de novo
            </button>
          )}
        </div>
      )}

      {opencvError && (
        <div className="card border-amber-300 p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-600">
              <AlertTriangle size={20} />
            </div>
            <div className="flex-1">
              <h4 className="text-sm font-bold text-navy-900">Biblioteca de reconhecimento indisponível</h4>
              <p className="mt-1 text-sm text-navy-600">
                A biblioteca OpenCV.js não pôde ser carregada. A leitura foi feita sem correção de perspectiva, o que reduz a precisão.
              </p>
              <p className="mt-2 text-xs text-navy-400">Detalhe técnico: {opencvError}</p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => { setOpencvError(null); handleProcess(); }}
                  className="btn-primary"
                >
                  <RefreshCw size={16} />
                  Tentar novamente
                </button>
                {imageElement && (
                  <button
                    type="button"
                    onClick={() => { setOpencvError(null); setPhase('upload'); }}
                    className="btn-secondary"
                  >
                    Manter imagem e voltar
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Lote em andamento: a avaliação fica fixa até encerrar o lote. */}
      {batchMode && selectedExamId && (
        <div className="card flex flex-wrap items-center justify-between gap-3 border-teal-200 bg-teal-50 p-4">
          <p className="text-sm text-teal-800">
            <strong>Lote em andamento:</strong> {exams.find((e) => e.id === selectedExamId)?.name}
            {' — '}{batchCount} {batchCount === 1 ? 'cartão corrigido' : 'cartões corrigidos'}.
            As próximas folhas serão corrigidas como esta avaliação, sem identificar de novo.
          </p>
          <button type="button" onClick={endBatch} className="btn-secondary">
            Encerrar lote
          </button>
        </div>
      )}

      {/* Lista nome/nota do lote, visível entre uma folha e outra. */}
      {batchMode && selectedExamId && phase !== 'saved' && (
        <NameScoreList
          rows={nameScoreRows}
          maxScore={Number(exams.find((e) => e.id === selectedExamId)?.max_score ?? 0) || null}
          copied={csvCopied}
          onCopy={async () => {
            try {
              await navigator.clipboard.writeText(buildNameScoreCsv(nameScoreRows));
              setCsvCopied(true);
              setTimeout(() => setCsvCopied(false), 2500);
            } catch { /* clipboard indisponível: CSV continua baixável */ }
          }}
          onDownload={() => {
            const blob = new Blob(['\uFEFF' + buildNameScoreCsv(nameScoreRows)], {
              type: 'text/csv;charset=utf-8',
            });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'nome-nota.csv';
            a.click();
            URL.revokeObjectURL(url);
          }}
        />
      )}

      {/* Phase: Select exam */}
      {phase === 'select' && (
        <div className="card p-5" ref={examSelectorRef}>
          <h3 className="mb-1 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-navy-900 text-xs font-bold text-white">1</span>
            Selecione a avaliação
          </h3>
          <p className="mb-4 text-sm text-navy-500">
            Apenas avaliações com questões objetivas e gabarito cadastrado podem ser corrigidas por leitura óptica.
          </p>
          {selectHint && (
            <p className="mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800">
              <AlertTriangle size={18} className="mt-0.5 shrink-0" />
              {selectHint}
            </p>
          )}
          {selectedExamId && pdfData && (
            <p className="mb-4 flex items-start gap-2 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-800">
              <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
              <span>
                <strong>{exams.find((e) => e.id === selectedExamId)?.name}</strong> já está selecionada
                ({objectiveCount} questões objetivas). Toque em <strong>"Leitura ao vivo"</strong> no topo
                para começar, ou escolha outra avaliação abaixo.
              </span>
            </p>
          )}

          {/* Identificação por QR: fotografa o QR da folha oficial de respostas
              e inicia a correção em lote dessa avaliação. */}
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-teal-200 bg-teal-50 p-3">
            <button
              type="button"
              onClick={() => qrInputRef.current?.click()}
              disabled={qrScanning}
              className="btn-primary"
            >
              {qrScanning ? <Loader2 size={16} className="animate-spin" /> : <QrCode size={16} />}
              {qrScanning ? 'Lendo QR...' : 'Ler QR da prova'}
            </button>
            <span className="text-xs text-navy-500">
              Fotografe o QR impresso na folha oficial de respostas: a avaliação é
              identificada e o lote começa — as próximas folhas não precisam de QR.
            </span>
            <input
              ref={qrInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                void handleQrPhoto(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </div>
          {qrError && (
            <p className="mb-4 flex items-start gap-1 text-sm text-red-600">
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              {qrError}
            </p>
          )}
          {exams.length === 0 ? (
            <div className="py-8 text-center">
              <FileImage size={36} className="mx-auto text-navy-200" />
              <p className="mt-2 text-sm text-navy-500">Nenhuma avaliação cadastrada.</p>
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

      {/* Phase: Upload + student selection */}
      {(phase === 'upload' || phase === 'processing') && selectedExamId && (
        <>
          {/* Step 1: Exam confirmed + student selection */}
          <div className="card p-5">
            <h3 className="mb-3 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-teal-600 text-xs font-bold text-white">✓</span>
              Avaliação selecionada
            </h3>
            <div className="mb-4 rounded-lg bg-teal-50 px-4 py-3">
              <p className="text-sm font-semibold text-teal-800">
                {exams.find((e) => e.id === selectedExamId)?.name}
              </p>
              <p className="text-xs text-teal-600">
                {pdfData ? `${objectiveCount} questões objetivas · ${pdfData.discursiveCount} discursivas` : 'Carregando...'}
              </p>
            </div>

            <label className="label-field">Aluno (opcional mas recomendado)</label>
            <select
              value={selectedStudentId ?? ''}
              onChange={(e) => setSelectedStudentId(e.target.value || null)}
              className="input-field"
            >
              <option value="">Selecione o aluno...</option>
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}{s.registration ? ` — Mat. ${s.registration}` : ''}
                </option>
              ))}
            </select>

            {!batchMode && (
              <button
                type="button"
                onClick={() => startBatch(selectedExamId)}
                className="btn-secondary mt-3"
              >
                <QrCode size={16} />
                Iniciar correção em lote
              </button>
            )}
            {!batchMode && (
              <p className="mt-1 text-xs text-navy-400">
                Em lote, a avaliação fica fixa para as próximas folhas até você encerrar o lote.
              </p>
            )}
          </div>

          {/* Step 2: Upload or camera */}
          <div className="card p-5">
            <h3 className="mb-1 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-navy-900 text-xs font-bold text-white">2</span>
              Envie a foto do cartão-resposta
            </h3>
            <p className="mb-4 text-sm text-navy-500">
              Tire uma foto nítida do cartão-resposta preenchido. Para melhores resultados, mantenha o cartão sobre uma superfície plana com iluminação uniforme.
            </p>

            {/* Upload zone */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-navy-200 p-8 text-center transition-all hover:border-teal-400 hover:bg-teal-50/30"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-teal-50 text-teal-600">
                  <Upload size={24} />
                </div>
                <div>
                  <p className="text-sm font-semibold text-navy-700">Enviar arquivo</p>
                  <p className="text-xs text-navy-400">JPG, PNG ou PDF</p>
                </div>
              </button>

              <button
                type="button"
                onClick={startCamera}
                className="flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-navy-200 p-8 text-center transition-all hover:border-teal-400 hover:bg-teal-50/30"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-teal-50 text-teal-600">
                  <Camera size={24} />
                </div>
                <div>
                  <p className="text-sm font-semibold text-navy-700">Usar câmera</p>
                  <p className="text-xs text-navy-400">Tire a foto agora</p>
                </div>
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,application/pdf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                // Sem resetar, escolher a MESMA foto de novo não dispara
                // onChange: nada acontece e o resultado anterior fica na
                // tela, repetido (2026-12-13).
                e.target.value = '';
                if (file) handleFileUpload(file);
              }}
            />
          </div>

          {/* Camera modal */}
          {cameraActive && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/80 p-4">
              <div className="w-full max-w-2xl rounded-xl bg-white p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="font-display text-base font-semibold text-navy-900">Câmera</h3>
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="rounded-lg px-3 py-1.5 text-sm text-navy-600 hover:bg-navy-100"
                  >
                    Cancelar
                  </button>
                </div>
                <div className="relative overflow-hidden rounded-lg bg-black">
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    className="w-full"
                  />
                </div>
                <div className="mt-3 flex justify-center">
                  <button
                    type="button"
                    onClick={capturePhoto}
                    className="btn-primary"
                  >
                    <ScanLine size={18} />
                    Capturar foto
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Hidden canvas for camera capture */}
          <canvas ref={canvasRef} className="hidden" />

          {/* Step 3: Preview + process */}
          {imagePreview && (
            <div className="card p-5">
              <h3 className="mb-3 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-navy-900 text-xs font-bold text-white">3</span>
                Pré-visualização
              </h3>
              <div className="mb-4 overflow-auto rounded-lg bg-navy-50 p-2">
                <img
                  src={imagePreview}
                  alt="Cartão-resposta"
                  className="mx-auto max-h-[400px] rounded object-contain"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={handleReset}
                  className="btn-secondary"
                >
                  <RefreshCw size={16} />
                  Trocar imagem
                </button>
                <button
                  type="button"
                  onClick={handleProcess}
                  disabled={phase === 'processing' || objectiveCount === 0 || !isWorkerAvailable()}
                  className="btn-primary"
                >
                  {phase === 'processing' ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      Processando...
                    </>
                  ) : (
                    <>
                      <Cpu size={16} />
                      Processar cartão-resposta
                    </>
                  )}
                </button>
              </div>
              {objectiveCount === 0 && (
                <p className="mt-3 text-sm text-amber-600">
                  Esta avaliação não possui questões objetivas. A leitura óptica só funciona com cartões-resposta de questões objetivas.
                </p>
              )}
              {!isWorkerAvailable() && objectiveCount > 0 && (
                <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  <AlertCircle size={18} className="mt-0.5 shrink-0" />
                  <span>
                    Este navegador não suporta processamento em segundo plano (Web Workers), que é necessário para a leitura óptica sem travar a interface. Tente um navegador moderno como Chrome, Firefox, Safari ou Edge.
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Processing progress panel */}
          {phase === 'processing' && progressLabel && (
            <div className="card p-6">
              <div className="flex items-center justify-between gap-3 mb-4">
                <div className="flex items-center gap-3">
                  <Loader2 size={20} className="animate-spin text-teal-600" />
                  <div>
                    <p className="text-sm font-semibold text-navy-900">{progressLabel}</p>
                    <p className="text-xs text-navy-400">Reconhecimento óptico em andamento</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleCancelProcess}
                  className="flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-1.5 text-sm font-medium text-red-600 transition-colors hover:bg-red-50"
                >
                  <XCircle size={16} />
                  Cancelar
                </button>
              </div>
              <div className="space-y-2">
                {[
                  { step: 'loading' as ProcessingStep, label: '1. Carregando imagem' },
                  { step: 'qr' as ProcessingStep, label: '2. Detectando QR Code' },
                  { step: 'opencv_load' as ProcessingStep, label: '3. Carregando biblioteca OpenCV' },
                  { step: 'corners' as ProcessingStep, label: '4. Identificando marcadores' },
                  { step: 'perspective' as ProcessingStep, label: '5. Corrigindo perspectiva' },
                  { step: 'bubbles' as ProcessingStep, label: '6. Lendo bolhas' },
                  { step: 'annotation' as ProcessingStep, label: '7. Gerando visualização' },
                ].map(({ step, label }) => {
                  const time = stageTimes[step];
                  const isCurrent = progressStep === step;
                  const isDone = time !== undefined;
                  return (
                    <div
                      key={step}
                      className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm transition-colors ${
                        isCurrent
                          ? 'bg-teal-50 text-teal-800'
                          : isDone
                            ? 'text-navy-500'
                            : 'text-navy-300'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        {isDone && !isCurrent ? (
                          <CheckCircle2 size={14} className="text-teal-500" />
                        ) : isCurrent ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <span className="h-3.5 w-3.5 rounded-full border border-current" />
                        )}
                        {label}
                      </span>
                      {isDone && (
                        <span className="font-mono text-xs">
                          {time >= 1000 ? `${(time / 1000).toFixed(1)}s` : `${Math.round(time)}ms`}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
              {totalTime !== null && (
                <div className="mt-4 flex items-center justify-between border-t border-navy-100 pt-3">
                  <span className="text-sm font-semibold text-navy-900">Tempo total de processamento</span>
                  <span className="font-mono text-sm font-bold text-teal-700">
                    {totalTime >= 1000 ? `${(totalTime / 1000).toFixed(2)}s` : `${Math.round(totalTime)}ms`}
                  </span>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Phase: Review */}
      {phase === 'review' && omrResult && (
        <>
          {/* Warnings from OMR */}
          {omrResult.warnings.length > 0 && (
            <div className="card border-amber-200 p-4">
              <h4 className="mb-2 flex items-center gap-2 text-sm font-semibold text-amber-700">
                <AlertTriangle size={16} />
                Avisos do processamento
              </h4>
              <ul className="space-y-1 text-sm text-amber-600">
                {omrResult.warnings.map((w, i) => (
                  <li key={i}>• {w}</li>
                ))}
              </ul>
            </div>
          )}

          {/* QR info */}
          {omrResult.qrPayload && (
            <div className="card border-teal-200 p-4">
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <div className="flex items-center gap-2 text-teal-700">
                  <CheckCircle2 size={16} />
                  <strong>QR detectado:</strong>
                </div>
                <span className="font-mono text-xs text-navy-600">{omrResult.qrPayload}</span>
                {omrResult.examId && (
                  <span className="text-xs text-navy-500">
                    Avaliação: {omrResult.examId.slice(0, 8)}...
                  </span>
                )}
                {omrResult.cardVersion && (
                  <span className="text-xs text-navy-500">
                    Modelo: v{omrResult.cardVersion}
                  </span>
                )}
                {lastReadAt && (
                  <span className="text-xs font-semibold text-navy-700">
                    Leitura de {lastReadAt.toLocaleTimeString('pt-BR')} · {CORRECTION_VERSION}
                  </span>
                )}
              </div>
            </div>
          )}

          <OmrReviewPanel
            annotatedCanvas={omrResult.annotatedCanvas}
            answers={manualAnswers}
            correction={correction}
            onAnswerChange={handleAnswerChange}
            onConfirm={handleConfirm}
            onReset={handleReset}
            isSaving={isSaving}
            geminiCheck={geminiCheck}
            sheetVariant={omrResult.sheetVariant}
            objectiveCount={objectiveCount}
            studentName={studentNameInput}
            onStudentNameChange={(name) => {
              setStudentNameInput(name);
              setSelectedStudentId(null);
            }}
            studentNameConfidence={studentNameConfidence}
            studentNameSuggestion={(() => {
              const sug = suggestStudent(studentNameInput, students);
              return sug
                ? {
                    name: sug.student.name,
                    onUse: () => {
                      setStudentNameInput(sug.student.name);
                      setSelectedStudentId(sug.student.id);
                    },
                  }
                : null;
            })()}
            showStudentName={batchMode || !!studentNameInput || studentNameConfidence != null}
          />
        </>
      )}

      {/* Phase: Saved */}
      {phase === 'saved' && (
        <>
          <div className="card p-12 text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-green-50 text-green-600">
              <CheckCircle2 size={32} />
            </div>
            <h3 className="font-display text-lg font-semibold text-navy-900">
              {autoRegistered ? 'Nota registrada automaticamente' : 'Correção registrada'}
            </h3>
            {lastReadAt && (
              <p className="mt-1 text-xs font-semibold text-navy-500">
                Leitura de {lastReadAt.toLocaleTimeString('pt-BR')} · {CORRECTION_VERSION}
              </p>
            )}
            {autoRegistered && correction ? (
              <>
                <p className="mt-2 font-display text-3xl font-bold text-teal-700">
                  Nota: {correction.totalScore.toFixed(2).replace('.', ',')} / {correction.maxScore.toFixed(2).replace('.', ',')}
                </p>
                <p className="mx-auto mt-2 max-w-md text-sm text-navy-500">
                  Leitura sem dúvidas, registrada automaticamente. Confira o
                  gabarito completo, questão a questão, logo abaixo.
                </p>
                {consensusCheck?.status === 'agree' && (
                  <p className="mx-auto mt-3 inline-flex items-center gap-1.5 rounded-full border border-green-300 bg-green-50 px-3 py-1 text-sm font-semibold text-green-800">
                    <CheckCircle2 size={16} /> Consenso das {consensusCheck.captures} capturas ✓
                  </p>
                )}
                {geminiCheck?.status === 'agree' && (
                  <p className="mx-auto mt-3 inline-flex items-center gap-1.5 rounded-full border border-green-300 bg-green-50 px-3 py-1 text-sm font-semibold text-green-800">
                    <CheckCircle2 size={16} /> Conferido pela Gemini ✓
                  </p>
                )}
                {geminiCheck?.status === 'unavailable' && (
                  <p className="mx-auto mt-3 inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-800">
                    <AlertTriangle size={16} /> Conferência Gemini indisponível ({geminiCheck.reason}) — registrado só pelo leitor
                  </p>
                )}
              </>
            ) : (
              <p className="mx-auto mt-2 max-w-md text-sm text-navy-500">
                {savedStudentName && <><strong>{savedStudentName}</strong> — </>}
                A nota <strong>{correction?.totalScore.toFixed(2).replace('.', ',')}</strong> foi registrada
                para esta avaliação. As respostas foram salvas no banco de dados.
              </p>
            )}
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={handleReset}
                className="btn-secondary"
              >
                <RefreshCw size={16} />
                {batchMode ? 'Próxima prova do lote' : 'Corrigir outro cartão'}
              </button>
              {batchMode && (
                <button
                  type="button"
                  onClick={endBatch}
                  className="btn-secondary"
                >
                  Encerrar lote
                </button>
              )}
              <button
                type="button"
                onClick={endBatch}
                className="btn-primary"
              >
                Trocar avaliação
              </button>
            </div>
          </div>

          {/* Gabarito completo junto da nota, sempre após a leitura
              (automática, foto ou confirmação manual): questão a questão,
              verde = certa/gabarito, vermelho = errada/rasurada/branco. */}
          {omrResult && manualAnswers.length > 0 && correction && (
            <OmrReviewPanel
              annotatedCanvas={omrResult.annotatedCanvas}
              answers={manualAnswers}
              correction={correction}
              onAnswerChange={handleAnswerChange}
              onConfirm={handleConfirm}
              onReset={handleReset}
              isSaving={isSaving}
              geminiCheck={geminiCheck}
              consensusCheck={consensusCheck}
              sheetVariant={omrResult.sheetVariant}
              objectiveCount={objectiveCount}
              studentName={savedStudentName}
              showStudentName={!!savedStudentName}
              readOnly
            />
          )}

          <NameScoreList
            rows={nameScoreRows}
            maxScore={correction?.maxScore ?? null}
            copied={csvCopied}
            onCopy={async () => {
              try {
                await navigator.clipboard.writeText(
                  buildNameScoreCsv(nameScoreRows.map((r) => ({ ...r, maxScore: correction?.maxScore ?? null }))),
                );
                setCsvCopied(true);
                setTimeout(() => setCsvCopied(false), 2500);
              } catch { /* clipboard indisponível: CSV continua baixável */ }
            }}
            onDownload={() => {
              const csv = buildNameScoreCsv(
                nameScoreRows.map((r) => ({ ...r, maxScore: correction?.maxScore ?? null })),
              );
              const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = 'nome-nota.csv';
              a.click();
              URL.revokeObjectURL(url);
            }}
          />

          {/* Respostas discursivas: o aluno escreve nas linhas da prova — o celular lê a escrita à mão. */}
          {discursiveQuestions.length > 0 && selectedExamId && (
            <DiscursiveOcrSection
              examId={selectedExamId}
              studentId={selectedStudentId}
              questions={discursiveQuestions.map((q, i) => ({
                id: q.id,
                number: objectiveCount + i + 1,
                content: q.content,
                score: q.exam_score,
              }))}
            />
          )}
        </>
      )}
    </div>
  );
}

// Lista nome/nota registrada na avaliação (correção em lote).
function NameScoreList({
  rows,
  maxScore,
  copied,
  onCopy,
  onDownload,
}: {
  rows: Array<{ name: string; score: number }>;
  maxScore: number | null;
  copied: boolean;
  onCopy: () => void;
  onDownload: () => void;
}) {
  if (rows.length === 0) return null;
  const fmt = (n: number) => n.toFixed(2).replace('.', ',');
  return (
    <div className="card p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-display text-base font-semibold text-navy-900">
          Nome e nota registrados ({rows.length})
        </h3>
        <div className="flex gap-2">
          <button type="button" onClick={onCopy} className="btn-secondary">
            {copied ? 'Copiado ✓' : 'Copiar lista'}
          </button>
          <button type="button" onClick={onDownload} className="btn-secondary">
            Baixar CSV
          </button>
        </div>
      </div>
      <ol className="divide-y divide-navy-50 text-sm">
        {rows.map((r, i) => (
          <li key={i} className="flex items-center justify-between gap-3 py-2">
            <span className="text-navy-700">
              {i + 1}. {r.name || '(sem nome)'}
            </span>
            <strong className="text-teal-700">
              {fmt(r.score)}{maxScore != null ? ` / ${fmt(maxScore)}` : ''}
            </strong>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ─── PDF first page renderer ──────────────────────────────────────────────────

async function renderPdfFirstPage(file: File): Promise<HTMLImageElement | null> {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const pdfjs = await import('pdfjs-dist');
    const pdfjsLib = pdfjs as unknown as {
      getDocument: (args: { data: ArrayBuffer }) => PdfLoadingTask;
      GlobalWorkerOptions: { workerSrc: string };
    };
    pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${(pdfjs as unknown as { version: string }).version}/build/pdf.worker.min.mjs`;

    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    await page.render({ canvasContext: ctx, viewport }).promise;

    const img = new Image();
    img.src = canvas.toDataURL('image/png');
    await new Promise((resolve) => { img.onload = resolve; });
    return img;
  } catch {
    return null;
  }
}

type PdfViewport = { width: number; height: number };
type PdfRenderTask = { promise: Promise<void> };
type PdfPage = {
  getViewport: (args: { scale: number }) => PdfViewport;
  render: (args: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }) => PdfRenderTask;
};
type PdfDocument = {
  getPage: (n: number) => Promise<PdfPage>;
};
type PdfLoadingTask = { promise: Promise<PdfDocument> };
