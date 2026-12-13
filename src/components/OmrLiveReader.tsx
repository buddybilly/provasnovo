/**
 * OmrLiveReader — Leitura ao vivo pela câmera do celular
 *
 * O professor aponta a câmera e o app lê sozinho, sem fotografar:
 * - Leitura automática: quando o enquadramento fica estável por ~1s, o app
 *   captura e processa o frame sozinho (com pausa entre tentativas). O botão
 *   "Capturar agora" continua disponível como alternativa manual.
 * - Objetivas: lê as bolhas (OMR) e já mostra acertos e nota.
 * - Discursivas: lê a escrita à mão (OCR) e corrige com IA, mostrando a nota
 *   sugerida — o professor confirma antes de salvar.
 * - Todo o processamento pesado roda em Web Worker (OMR) ou com pausa na
 *   interface; o botão "Parar tudo" está sempre visível e sempre responde.
 * - processingRef impede dois processamentos simultâneos; o worker é
 *   encerrado ao sair ou na saída de emergência.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import {
  processViaWorker,
  workerResultToOmrResult,
  terminateWorker,
  warmUpWorker,
  captureVideoFrameImageData,
} from '@/lib/omr-worker-client';
import { type OmrVariantMode } from '@/lib/omr-layout';
import {
  correctAnswers,
  type OmrAnswer,
  type OmrResult,
  type CorrectionResult,
  type GabaritoAnswer,
} from '@/lib/omr-processor';
import { recognizeHandwriting, warmUpOcr } from '@/lib/handwriting-ocr';
import { OmrReviewPanel, isCleanRead } from '@/components/OmrReviewPanel';
import { verifyWithGemini, imageDataToDataUrl, type GeminiCheck } from '@/lib/gemini-verify';
import { needsNameConfirmation, suggestStudent } from '@/lib/student-name';
import { compareConsensus, type ConsensusCheck } from '@/lib/omr-consensus';
import {
  Camera,
  RefreshCw,
  ScanLine,
  Loader2,
  AlertCircle,
  CheckCircle2,
  AlertTriangle,
  X,
  SwitchCamera,
  Sun,
  Cpu,
  Video,
  ExternalLink,
  Zap,
  PenLine,
  Save,
} from 'lucide-react';

export type DiscursiveLiveQuestion = {
  id: string;
  number: number;
  content: string;
  maxScore: number;
};

export type DiscursiveGrade = {
  responseId: string;
  suggestion: {
    suggested_score: number;
    max_score: number;
    criteria: Array<{ criterion: string; met: boolean; comment: string }>;
    justification: string;
  };
};

type LiveConfirmData = {
  answers: OmrAnswer[];
  correction: CorrectionResult;
  omrResult: OmrResult;
  notes: string;
  /** Verdadeiro quando o registro foi automático (leitura limpa). */
  auto?: boolean;
  /** Conferência Gemini da leitura (selo/aviso na tela de salvo). */
  geminiCheck?: GeminiCheck | null;
  /** Consenso das 3 capturas (selo na tela de salvo). */
  consensusCheck?: ConsensusCheck | null;
  /** Nome do aluno confirmado pelo professor (nunca automático). */
  studentName?: string;
  /** Aluno cadastrado confirmado pela sugestão, se houver. */
  studentId?: string | null;
};

type Props = {
  objectiveCount: number;
  gabarito: GabaritoAnswer[];
  examName: string;
  /**
   * Registra a correção. Devolve false quando o registro não aconteceu
   * (cartão duplicado, falha de rede etc.) para o leitor cair na revisão
   * manual sem perder a leitura.
   */
  onConfirm: (data: LiveConfirmData) => Promise<boolean>;
  onClose: () => void;
  /** Questões discursivas da avaliação (para leitura ao vivo com OCR + IA). */
  discursiveQuestions?: DiscursiveLiveQuestion[];
  /** Salva o texto lido e pede a nota sugerida à IA; devolve a sugestão. */
  gradeDiscursive?: (questionId: string, text: string) => Promise<DiscursiveGrade>;
  /** Confirma a nota da discursiva (salva nota + feedback e aprova). */
  saveDiscursiveGrade?: (
    responseId: string,
    score: number,
    suggestion: DiscursiveGrade['suggestion'],
  ) => Promise<void>;
  /**
   * Variante da folha a ler. 'auto' (padrão) detecta pela versão do QR
   * (2.0 oficial, 3.0 otimizada); 'oficial'/'celular' força a geometria.
   */
  sheetVariant?: OmrVariantMode;
  /** Alunos cadastrados, para sugerir correspondência do nome manuscrito. */
  students?: Array<{ id: string; name: string }>;
  /** Correção em lote: sempre confirmar nome+nota antes de registrar. */
  batchMode?: boolean;
  /** Troca a variante sem sair da leitura ao vivo (seletor grande no topo). */
  onSheetVariantChange?: (variant: OmrVariantMode) => void;
};

type LivePhase = 'idle' | 'camera' | 'processing' | 'review';
type CameraState = 'off' | 'starting' | 'on' | 'error';

type FrameFeedback = {
  status: 'searching' | 'ready' | 'low_light' | 'partial' | 'error' | 'processing';
  message: string;
};

const MAX_DIM = 1600;

function describeCameraError(err: unknown): { title: string; detail: string } {
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);

  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return {
        title: 'Permissão de câmera negada',
        detail:
          'O navegador bloqueou o acesso à câmera. Toque no ícone de cadeado ou de câmera na barra de endereço e autorize o acesso, depois clique em "Ativar câmera" novamente.',
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        title: 'Nenhuma câmera encontrada',
        detail: 'O dispositivo não possui câmera ou ela não foi detectada pelo navegador. Conecte uma câmera e tente novamente.',
      };
    case 'NotReadableError':
    case 'TrackStartError':
      return {
        title: 'Câmera ocupada ou indisponível',
        detail: 'A câmera está sendo usada por outro aplicativo (Zoom, Teams, outra aba). Feche o aplicativo que está usando a câmera e tente novamente.',
      };
    case 'OverconstrainedError':
      return {
        title: 'Configuração de câmera incompatível',
        detail: 'A câmera não suporta a configuração solicitada (câmera traseira / resolução). Tente alternar para a câmera frontal.',
      };
    case 'SecurityError':
      return {
        title: 'Contexto inseguro',
        detail: 'A câmera só funciona em conexões HTTPS seguras. Acesse a aplicação pela URL HTTPS publicada, não por HTTP local.',
      };
    case 'AbortError':
      return {
        title: 'Operação cancelada',
        detail: 'A inicialização da câmera foi interrompida. Tente novamente.',
      };
    default:
      return {
        title: 'Erro ao acessar a câmera',
        detail: `${name || 'Erro desconhecido'}: ${msg}`,
      };
  }
}

function detectIframeCameraBlock(): boolean {
  try {
    if (window.self === window.top) return false;
    const doc = document as Document & { featurePolicy?: { features: () => string[] } };
    return typeof doc.featurePolicy?.features === 'function'
      ? !doc.featurePolicy.features().includes('camera')
      : false;
  } catch {
    return true;
  }
}

export function OmrLiveReader({
  objectiveCount,
  gabarito,
  examName,
  onConfirm,
  onClose,
  discursiveQuestions = [],
  gradeDiscursive,
  saveDiscursiveGrade,
  sheetVariant = 'celular',
  onSheetVariantChange,
  students = [],
  batchMode = false,
}: Props) {
  const [phase, setPhase] = useState<LivePhase>('idle');
  const [cameraState, setCameraState] = useState<CameraState>('off');
  const [cameraError, setCameraError] = useState<{ title: string; detail: string } | null>(null);
  const [iframeBlocked, setIframeBlocked] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [feedback, setFeedback] = useState<FrameFeedback>({
    status: 'searching',
    message: 'Clique em "Ativar câmera" para iniciar.',
  });
  const [omrResult, setOmrResult] = useState<OmrResult | null>(null);
  const [correction, setCorrection] = useState<CorrectionResult | null>(null);
  const [manualAnswers, setManualAnswers] = useState<OmrAnswer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  /** Etapa real do worker durante o processamento ("Lendo bolhas…"). */
  const [processingStage, setProcessingStage] = useState('');
  const [geminiCheck, setGeminiCheck] = useState<GeminiCheck | null>(null);
  const [studentNameInput, setStudentNameInput] = useState('');
  const [studentNameConfidence, setStudentNameConfidence] = useState<number | null>(null);
  const [confirmedStudentId, setConfirmedStudentId] = useState<string | null>(null);
  const [consensusCheck, setConsensusCheck] = useState<ConsensusCheck | null>(null);
  const [lastReadAt, setLastReadAt] = useState<Date | null>(null);

  // Leitura automática (sem fotografar) + modo discursiva.
  const [mode, setMode] = useState<'objetiva' | 'discursiva'>('objetiva');
  const [autoRead, setAutoRead] = useState(true);
  const [discQuestionId, setDiscQuestionId] = useState<string>(discursiveQuestions[0]?.id ?? '');
  const [discText, setDiscText] = useState('');
  const [discStatus, setDiscStatus] = useState<'idle' | 'ocr' | 'grading' | 'graded' | 'saved' | 'error'>('idle');
  const [discProgress, setDiscProgress] = useState(0);
  const [discGrade, setDiscGrade] = useState<DiscursiveGrade | null>(null);
  const [discError, setDiscError] = useState<string | null>(null);
  const [discFinalScore, setDiscFinalScore] = useState('');
  const [discSaving, setDiscSaving] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const processingRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  /** Canvas 80x60 reutilizado pelas amostras de estabilidade e de luz:
   * antes, cada amostra (a cada 600 ms) criava e descartava um canvas. */
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const objectiveCountRef = useRef(objectiveCount);
  const gabaritoRef = useRef(gabarito);
  const sheetVariantRef = useRef(sheetVariant);

  // Leitura automática: refs do loop de estabilidade do enquadramento.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const autoReadRef = useRef(autoRead);
  autoReadRef.current = autoRead;
  const lastSampleRef = useRef<Uint8ClampedArray | null>(null);
  const stableCountRef = useRef(0);
  const lastAutoAttemptRef = useRef(0);
  const discQuestionIdRef = useRef(discQuestionId);
  discQuestionIdRef.current = discQuestionId;
  const gradeDiscursiveRef = useRef(gradeDiscursive);
  gradeDiscursiveRef.current = gradeDiscursive;
  const discStatusRef = useRef(discStatus);
  discStatusRef.current = discStatus;

  useEffect(() => { objectiveCountRef.current = objectiveCount; }, [objectiveCount]);
  useEffect(() => { gabaritoRef.current = gabarito; }, [gabarito]);
  useEffect(() => { sheetVariantRef.current = sheetVariant; }, [sheetVariant]);

  // Quando o usuário abre a aba de discursivas, pré-carrega o OCR em
  // segundo plano para a primeira leitura não pagar o download do motor.
  useEffect(() => {
    if (mode === 'discursiva') warmUpOcr();
  }, [mode]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      terminateWorker();
    };
  }, []);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraState('off');
  }, []);

  const startCamera = useCallback(async (mode: 'environment' | 'user') => {
    setCameraError(null);
    setError(null);
    setCameraState('starting');

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setCameraState('error');
      setCameraError({
        title: 'Câmera não suportada neste contexto',
        detail:
          'navigator.mediaDevices não está disponível. A câmera requer HTTPS (conexão segura). Se você está no Preview do Bolt, teste na URL HTTPS publicada da aplicação.',
      });
      setIframeBlocked(detectIframeCameraBlock());
      return;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    try {
      const constraints: MediaStreamConstraints = {
        video: {
          facingMode: { ideal: mode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      };

      const newStream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = newStream;
      setCameraState('on');
      setPhase('camera');

      // Pré-aquece o worker (jsQR + OpenCV) enquanto o professor enquadra
      // o cartão: a primeira leitura não paga o download/compilação do
      // WASM (~11 MB) no meio da captura.
      warmUpWorker();

      if (videoRef.current) {
        videoRef.current.srcObject = newStream;
        try {
          await videoRef.current.play();
        } catch (playErr) {
          console.warn('video.play() failed, retrying:', playErr);
          await new Promise((r) => setTimeout(r, 200));
          try {
            await videoRef.current.play();
          } catch {
            // stream is active even if play fails
          }
        }
      }

      setFeedback({ status: 'searching', message: 'Câmera ativa. Posicione o cartão e clique em "Capturar agora".' });
    } catch (err) {
      setCameraState('error');
      const described = describeCameraError(err);
      setCameraError(described);
      setIframeBlocked(detectIframeCameraBlock());
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    }
  }, []);

  // A fase 'processing' desmonta o <video>; ao voltar para 'camera' o
  // elemento novo nasce sem stream (tela preta, videoWidth 0) e a leitura
  // automática nunca mais amostra nada — "fotografa mas não dá resultado"
  // (2026-12-13). Reconecta o stream sempre que a câmera volta à tela.
  useEffect(() => {
    if (phase !== 'camera' || cameraState !== 'on') return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (video && stream && video.srcObject !== stream) {
      video.srcObject = stream;
      video.play().catch(() => {});
    }
  }, [phase, cameraState]);

  // No PWA iOS, suspender/retomar o app mata as tracks da câmera sem
  // avisar: a tela fica "câmera ativa" com imagem congelada/preta e a
  // leitura automática não dispara. Ao voltar para o app, se a track
  // morreu, reinicia a câmera sozinho.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (cameraState !== 'on') return;
      const tracks = streamRef.current?.getVideoTracks() ?? [];
      const alive = tracks.some((t) => t.readyState === 'live' && !t.muted);
      if (!alive) void startCamera(facingMode);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [cameraState, facingMode, startCamera]);

  const handleSwitchCamera = useCallback(() => {
    const newMode = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(newMode);
    void startCamera(newMode);
  }, [facingMode, startCamera]);

  /** Canvas 80x60 compartilhado por checkBrightness e sampleFrame. */
  const getSampleCanvas = useCallback((): HTMLCanvasElement | null => {
    if (!sampleCanvasRef.current) {
      sampleCanvasRef.current = document.createElement('canvas');
      sampleCanvasRef.current.width = 80;
      sampleCanvasRef.current.height = 60;
    }
    return sampleCanvasRef.current;
  }, []);

  const checkBrightness = useCallback((): 'ok' | 'low' | 'dark' => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.readyState < 2) return 'ok';

    const sampleCanvas = getSampleCanvas();
    if (!sampleCanvas) return 'ok';
    const sampleCtx = sampleCanvas.getContext('2d');
    if (!sampleCtx) return 'ok';
    try {
      sampleCtx.drawImage(video, 0, 0, 80, 60);
    } catch {
      return 'ok';
    }
    const data = sampleCtx.getImageData(0, 0, 80, 60).data;

    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
    }
    const avg = sum / (data.length / 4);
    if (avg < 40) return 'dark';
    if (avg < 80) return 'low';
    return 'ok';
  }, [getSampleCanvas]);

  /**
   * Emergency exit — stops everything immediately:
   * cancels pending processing, terminates worker, stops camera tracks, exits.
   */
  const handleEmergencyExit = useCallback(() => {
    processingRef.current = false;
    terminateWorker();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    onClose();
  }, [onClose]);

  /**
   * Registra a correção com os dados informados (não com o estado, que pode
   * estar desatualizado logo após a leitura). Devolve false quando o registro
   * não aconteceu — o leitor cai na revisão manual sem perder a leitura.
   */
  const confirmWith = useCallback(async (data: LiveConfirmData): Promise<boolean> => {
    if (!data.omrResult || !data.correction) return false;
    setIsSaving(true);
    setError(null);
    try {
      return await onConfirm(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar a nota.');
      return false;
    } finally {
      setIsSaving(false);
    }
  }, [onConfirm]);

  /**
   * Manual capture — the ONLY way to trigger processing in safe mode.
   * No continuous loop. Processing runs in a Web Worker (non-blocking).
   */
  const handleManualCapture = useCallback(async () => {
    if (processingRef.current) {
      setFeedback({ status: 'processing', message: 'Já estou lendo — aguarde o resultado ou toque em "Parar tudo".' });
      return;
    }
    if (objectiveCountRef.current === 0) {
      setError('A avaliação selecionada não tem questões objetivas carregadas. Volte, selecione a avaliação de novo e aguarde carregar.');
      return;
    }
    if (cameraState !== 'on') {
      setError('A câmera não está ativa. Toque em "Ativar câmera" e tente de novo.');
      return;
    }

    const video = videoRef.current;
    if (!video) {
      setError('Elemento de vídeo não disponível.');
      return;
    }

    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      setError('A câmera ainda não está pronta. Aguarde um instante e tente novamente.');
      return;
    }

    const brightness = checkBrightness();
    if (brightness === 'dark') {
      setFeedback({ status: 'low_light', message: 'Iluminação muito baixa. Aumente a luz sobre o cartão.' });
      return;
    }
    if (brightness === 'low') {
      setFeedback({ status: 'low_light', message: 'Iluminação insuficiente. Posicione o cartão em local mais iluminado.' });
      return;
    }

    processingRef.current = true;
    setIsCapturing(true);
    // Captura nova nunca reexibe a leitura anterior.
    setOmrResult(null);
    setCorrection(null);
    setManualAnswers([]);
    setGeminiCheck(null);
    setStudentNameInput('');
    setStudentNameConfidence(null);
    setConfirmedStudentId(null);
    setConsensusCheck(null);
    setLastReadAt(null);
    setFeedback({ status: 'processing', message: 'Capturando frame...' });
    setError(null);

    try {
      // Consenso de 3 capturas: três frames distintos da mesma folha,
      // capturados com a câmera ainda na tela (a fase 'processing'
      // desmonta o <video>). Só aceita automaticamente se as três
      // leituras concordarem questão a questão.
      const frames: ImageData[] = [];
      for (let i = 0; i < 3; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, 400));
        if (!mountedRef.current) return;
        const frame = captureVideoFrameImageData(video, MAX_DIM);
        if (!frame) break;
        frames.push(frame);
        setFeedback({ status: 'processing', message: `Captura ${frames.length} de 3 — segure firme…` });
      }
      const imageData = frames[0];
      if (!imageData || frames.length < 3) {
        setError('Não foi possível capturar as 3 imagens da câmera para o consenso. Verifique se a câmera está funcionando, segure firme e tente novamente.');
        setFeedback({ status: 'searching', message: 'Câmera ativa. Posicione o cartão e clique em "Capturar agora".' });
        return;
      }

      setFeedback({ status: 'processing', message: 'Lendo as 3 capturas (consenso)…' });
      setPhase('processing');
      setProcessingStage('');

      // O callback mostra a etapa real do worker ("Lendo bolhas…") em vez
      // de um "Processando..." parado. Com o pré-aquecimento, o OpenCV já
      // está carregado e essa etapa é instantânea.
      const workerResults = [];
      for (let i = 0; i < frames.length; i++) {
        setProcessingStage(`Lendo captura ${i + 1} de 3…`);
        workerResults.push(
          await processViaWorker(frames[i], objectiveCountRef.current, (_step, label) => {
            if (mountedRef.current) setProcessingStage(`Captura ${i + 1} de 3 — ${label}`);
          }, sheetVariantRef.current),
        );
        if (!mountedRef.current) return;
      }
      const workerResult = workerResults[0];

      if (!mountedRef.current) return;

      if (!workerResult.success) {
        setError('Não foi possível ler o cartão. Confira se em "Folha a ler" está selecionada a folha certa (otimizada p/ celular), alinhe a moldura preta com o quadro e tente de novo.');
        setPhase('camera');
        setFeedback({ status: 'partial', message: 'Leitura falhou. Reposicione o cartão e tente novamente.' });
        return;
      }

      const result = workerResultToOmrResult(workerResult);
      // Sem marcadores de canto não há correção de perspectiva: a leitura
      // sai desalinhada (muitos brancos/duvidosas) e NÃO deve ir para a
      // revisão como se fosse resultado. Rejeita e pede novo enquadramento
      // com a folha inteira visível (diagnóstico 2026-12-12: folha de teste
      // lida com 6 brancos/4 duvidosas por marcadores fora do quadro).
      if (result.warnings.some((w) => w.includes('QR_TESTE_ZERADO'))) {
        setError('Esta é a folha de teste ANTIGA (QR zerado, sem avaliação). Imprima a folha nova — ela tem "FOLHA v3.1" impresso grande abaixo do quadro de respostas — e capture de novo.');
        setPhase('camera');
        setFeedback({ status: 'partial', message: 'Folha de teste antiga — imprima a FOLHA v3.1.' });
        return;
      }
      if (result.warnings.some((w) => w.includes('ALINHAMENTO_NAO_CONFIRMADO') || w.includes('LEITURA_IMPLAUSIVEL'))) {
        setError('Não consegui alinhar a folha com segurança, então não vou entregar uma leitura que pode estar errada. Enquadre o QUADRO DE RESPOSTAS inteiro (a moldura preta grossa ao redor das alternativas) dentro da tela, segure firme e capture de novo.');
        setPhase('camera');
        setFeedback({ status: 'partial', message: 'Alinhamento não confirmado — enquadre o quadro de respostas e tente de novo.' });
        return;
      }
      if (!result.qrPayload) {
        // QR não lido NÃO impede a correção: a avaliação já foi escolhida
        // manualmente e as bolhas foram lidas pela geometria da folha.
        setError('O QR Code não foi lido, mas as alternativas foram lidas. Confira as respostas abaixo antes de registrar.');
      }
      // As outras capturas também precisam ler com alinhamento seguro:
      // captura que falha/recusa não vira voto — pede reenquadrar em vez
      // de aceitar consenso parcial.
      const otherResults = workerResults.slice(1).map(workerResultToOmrResult);
      const failedCapture = workerResults.findIndex(
        (wr, i) =>
          i > 0 &&
          (!wr.success ||
            otherResults[i - 1].warnings.some(
              (w) =>
                w.includes('ALINHAMENTO_NAO_CONFIRMADO') ||
                w.includes('LEITURA_IMPLAUSIVEL') ||
                w.includes('QR_TESTE_ZERADO'),
            )),
      );
      if (failedCapture > 0) {
        setError(`A captura ${failedCapture + 1} de 3 não alinhou com segurança, então o consenso não fechou e não vou entregar uma leitura que pode estar errada. Enquadre o QUADRO DE RESPOSTAS inteiro, segure firme e capture de novo.`);
        setPhase('camera');
        setFeedback({ status: 'partial', message: 'Consenso não fechou — enquadre o quadro de respostas e tente de novo.' });
        return;
      }
      const consensus = compareConsensus([result.answers, ...otherResults.map((r) => r.answers)]);
      setConsensusCheck(consensus);

      setOmrResult(result);
      setLastReadAt(new Date());
      setManualAnswers([...result.answers]);
      const corr = correctAnswers(result.answers, gabaritoRef.current);
      setCorrection(corr);

      // Conferência Gemini: segunda leitura independente do frame antes
      // de registrar sozinho. Discordância → revisão; indisponível →
      // segue só com o OMR, com aviso no gabarito.
      setFeedback({ status: 'processing', message: 'Conferindo com Gemini…' });
      setProcessingStage('Conferindo com Gemini…');
      const frameDataUrl = imageDataToDataUrl(imageData);
      const check: GeminiCheck = frameDataUrl
        ? await verifyWithGemini(frameDataUrl, result.answers)
        : { status: 'unavailable', reason: 'sem imagem para conferir' };
      if (!mountedRef.current) return;
      setGeminiCheck(check);
      const nameReading = check.status !== 'unavailable' ? check.studentName ?? null : null;
      setStudentNameInput(nameReading?.name ?? '');
      setStudentNameConfidence(nameReading ? nameReading.confidence : null);
      setConfirmedStudentId(null);

      // Leitura limpa: registra a nota sozinha, sem pedir confirmação.
      // EXCEÇÃO nome+nota: em lote, ou com nome manuscrito lido, abre a
      // revisão para confirmar nome+nota — nome nunca grava sozinho.
      // Se o registro falhar, cai na revisão manual com a leitura intacta.
      if (
        isCleanRead(result.answers) &&
        check.status !== 'disagree' &&
        consensus.status === 'agree' &&
        !needsNameConfirmation(nameReading, batchMode)
      ) {
        setFeedback({ status: 'processing', message: 'Leitura limpa — registrando a nota automaticamente...' });
        const ok = await confirmWith({ answers: result.answers, correction: corr, omrResult: result, notes: '', auto: true, geminiCheck: check, consensusCheck: consensus });
        stopCamera();
        if (ok) return;
        setError('Não foi possível registrar a nota automaticamente (pode já existir um cartão para este aluno, ou a conexão falhou). Confira as respostas abaixo e toque em "Registrar nota" para tentar de novo.');
        setPhase('review');
        return;
      }

      setPhase('review');
      stopCamera();
    } catch (err) {
      if (!mountedRef.current) return;
      console.error('handleManualCapture error:', err);
      const errMsg = err instanceof Error ? err.message : String(err);
      setError(`Erro ao processar: ${errMsg}`);
      setPhase('camera');
      setFeedback({ status: 'error', message: 'Erro no processamento. Tente novamente.' });
    } finally {
      processingRef.current = false;
      if (mountedRef.current) setIsCapturing(false);
    }
  }, [cameraState, checkBrightness, stopCamera, batchMode]);

  /**
   * Captura da discursiva: lê a escrita à mão (OCR) e corrige com IA.
   * O texto lido é salvo e a IA devolve a nota sugerida — o professor confere
   * antes de salvar a nota.
   */
  const captureDiscursive = useCallback(async () => {
    if (processingRef.current) return;
    if (cameraState !== 'on') return;
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      setDiscError('A câmera ainda não está pronta. Aguarde um instante e tente novamente.');
      return;
    }
    const grade = gradeDiscursiveRef.current;
    if (!grade) {
      setDiscError('Correção por IA indisponível nesta avaliação.');
      return;
    }
    const brightness = checkBrightness();
    if (brightness === 'dark') {
      setFeedback({ status: 'low_light', message: 'Iluminação muito baixa. Aumente a luz sobre a resposta.' });
      return;
    }

    processingRef.current = true;
    setIsCapturing(true);
    setDiscError(null);
    setDiscGrade(null);
    setDiscText('');
    setDiscStatus('ocr');
    setDiscProgress(0);
    setFeedback({ status: 'processing', message: 'Lendo a escrita à mão...' });

    try {
      const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Não foi possível capturar o frame da câmera.');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);

      const text = await recognizeHandwriting(dataUrl, (p) => {
        if (mountedRef.current) setDiscProgress(Math.round(p * 100));
      });
      if (!mountedRef.current) return;
      if (!text.trim()) {
        setDiscStatus('error');
        setDiscError('Não consegui ler a escrita nesta imagem. Aproxime a câmera da resposta e segure firme.');
        setFeedback({ status: 'partial', message: 'Leitura falhou. Reposicione e tente novamente.' });
        return;
      }
      setDiscText(text);
      setDiscStatus('grading');
      setFeedback({ status: 'processing', message: 'Corrigindo com IA...' });
      const result = await grade(discQuestionIdRef.current, text);
      if (!mountedRef.current) return;
      setDiscGrade(result);
      setDiscFinalScore(String(result.suggestion.suggested_score));
      setDiscStatus('graded');
      setFeedback({ status: 'ready', message: 'Nota sugerida pronta — confira e salve.' });
    } catch (err) {
      if (!mountedRef.current) return;
      setDiscStatus('error');
      setDiscError(err instanceof Error ? err.message : 'Falha na leitura. Tente de novo.');
      setFeedback({ status: 'error', message: 'Erro na leitura da discursiva.' });
    } finally {
      processingRef.current = false;
      if (mountedRef.current) setIsCapturing(false);
    }
  }, [cameraState, checkBrightness]);

  /** Captura manual ou automática: despacha para objetivas (OMR) ou discursiva (OCR + IA). */
  const handleCapture = useCallback(() => {
    if (modeRef.current === 'discursiva') {
      void captureDiscursive();
    } else {
      void handleManualCapture();
    }
  }, [captureDiscursive, handleManualCapture]);

  /** Amostra pequena em tons de cinza para medir a estabilidade do enquadramento. */
  const sampleFrame = useCallback((): { data: Uint8ClampedArray; avg: number } | null => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.readyState < 2) return null;
    const c = getSampleCanvas();
    if (!c) return null;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    try {
      ctx.drawImage(video, 0, 0, 80, 60);
    } catch {
      return null;
    }
    const d = ctx.getImageData(0, 0, 80, 60).data;
    const gray = new Uint8ClampedArray(80 * 60);
    let sum = 0;
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      const g = (d[i] + d[i + 1] + d[i + 2]) / 3;
      gray[j] = g;
      sum += g;
    }
    return { data: gray, avg: sum / gray.length };
  }, [getSampleCanvas]);

  /**
   * Leitura automática: com a câmera ligada e a leitura automática ativa,
   * verifica o enquadramento a cada ~600ms. Quando a imagem fica estável
   * (pouca diferença entre amostras) por ~1,2s e a luz está boa, captura
   * sozinha — sem fotografar. Pausa de 3s entre tentativas automáticas.
   */
  useEffect(() => {
    if (phase !== 'camera' || !autoRead) return;
    let stopped = false;
    let rafId = 0;
    let lastCheck = 0;
    const tick = (t: number) => {
      if (stopped) return;
      rafId = requestAnimationFrame(tick);
      if (t - lastCheck < 600) return;
      lastCheck = t;
      if (processingRef.current) return;
      // Na discursiva, só lê de novo quando ainda não há resultado.
      if (modeRef.current === 'discursiva' && discStatusRef.current !== 'idle' && discStatusRef.current !== 'error') return;
      const sample = sampleFrame();
      if (!sample) {
        setFeedback({ status: 'searching', message: 'Aguardando imagem da câmera... se não aparecer, toque em "Parar tudo" e ative a câmera de novo.' });
        return;
      }
      if (sample.avg < 40) {
        stableCountRef.current = 0;
        lastSampleRef.current = sample.data;
        setFeedback({ status: 'low_light', message: 'Iluminação muito baixa. Aumente a luz.' });
        return;
      }
      const prev = lastSampleRef.current;
      lastSampleRef.current = sample.data;
      if (!prev) {
        stableCountRef.current = 0;
        return;
      }
      let diff = 0;
      for (let i = 0; i < sample.data.length; i++) diff += Math.abs(sample.data[i] - prev[i]);
      const meanDiff = diff / sample.data.length;
      // Limiar de estabilidade 20 (era 12): medido em 2026-12-07 com a foto
      // real do usuário — um celular segurado na mão treme ±2–4 px entre
      // amostras e dá meanDiff 13–18, então o limiar 12 quase nunca
      // disparava e a leitura automática não acontecia. Com 20, a mão
      // normal dispara sempre; o tremor forte (±7 px, 19–23) continua
      // bloqueado na maioria das vezes. Um quadro capturado com tremor leve
      // continua legível (o leitor tolera blur de 2 px), e a correção de
      // perspectiva + as regras de duvidosa/dupla protegem a nota.
      if (meanDiff < 20) {
        stableCountRef.current += 1;
        if (modeRef.current === 'discursiva') {
          setFeedback({ status: 'ready', message: 'Resposta estável — lendo a escrita...' });
        } else {
          setFeedback({ status: 'ready', message: 'Cartão estável — lendo...' });
        }
        if (stableCountRef.current >= 2 && Date.now() - lastAutoAttemptRef.current > 3000) {
          lastAutoAttemptRef.current = Date.now();
          stableCountRef.current = 0;
          handleCapture();
        }
      } else {
        stableCountRef.current = 0;
        if (modeRef.current === 'discursiva') {
          setFeedback({ status: 'searching', message: 'Aponte a câmera para a resposta escrita e segure firme...' });
        } else {
          setFeedback({ status: 'searching', message: 'Aponte a câmera para o cartão e segure firme...' });
        }
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(rafId);
    };
  }, [phase, autoRead, sampleFrame, handleCapture]);

  const handleAnswerChange = useCallback((questionNumber: number, newLabel: string | null) => {
    setManualAnswers((prev) => {
      const updated = prev.map((ans) => {
        if (ans.questionNumber !== questionNumber) return ans;
        let status: OmrAnswer['status'] = 'blank';
        if (newLabel) {
          status = 'filled';
          ans.fillRatios = { ...ans.fillRatios };
          for (const label of ['A', 'B', 'C', 'D', 'E']) {
            ans.fillRatios[label] = label === newLabel ? 0.9 : 0;
          }
        }
        return { ...ans, selectedLabel: newLabel, status, confidence: newLabel ? 1.0 : 0.9 };
      });
      const corr = correctAnswers(updated, gabarito);
      setCorrection(corr);
      return updated;
    });
  }, [gabarito]);

  const handleConfirm = useCallback(async (notes: string) => {
    if (!omrResult || !correction) return;
    const ok = await confirmWith({
      answers: manualAnswers,
      correction,
      omrResult,
      notes,
      geminiCheck,
      consensusCheck,
      studentName: studentNameInput,
      studentId: confirmedStudentId,
    });
    if (!ok) {
      setError('Não foi possível registrar a nota (pode já existir um cartão para este aluno, ou a conexão falhou). Confira as respostas abaixo e toque em "Registrar nota" para tentar de novo.');
    }
  }, [confirmWith, omrResult, correction, manualAnswers, geminiCheck, consensusCheck, studentNameInput, confirmedStudentId]);

  /** Confirma a nota sugerida da discursiva (o professor pode ajustar antes). */
  const handleSaveDiscursive = useCallback(async () => {
    if (!discGrade || !saveDiscursiveGrade) return;
    const score = Number(discFinalScore);
    const max = discGrade.suggestion.max_score;
    if (!Number.isFinite(score) || score < 0 || score > max) {
      setDiscError(`Nota inválida: informe um valor entre 0 e ${max}.`);
      return;
    }
    setDiscSaving(true);
    setDiscError(null);
    try {
      await saveDiscursiveGrade(discGrade.responseId, score, discGrade.suggestion);
      setDiscStatus('saved');
    } catch (err) {
      setDiscError(err instanceof Error ? err.message : 'Falha ao salvar a nota.');
    } finally {
      setDiscSaving(false);
    }
  }, [discGrade, discFinalScore, saveDiscursiveGrade]);

  /** Prepara a próxima discursiva (mantém a câmera ligada). */
  const handleDiscursiveReset = useCallback(() => {
    setDiscGrade(null);
    setDiscText('');
    setDiscProgress(0);
    setDiscError(null);
    setDiscFinalScore('');
    setDiscStatus('idle');
    stableCountRef.current = 0;
  }, []);

  const handleReset = useCallback(() => {
    setOmrResult(null);
    setCorrection(null);
    setManualAnswers([]);
    setGeminiCheck(null);
    setStudentNameInput('');
    setStudentNameConfidence(null);
    setConfirmedStudentId(null);
    setConsensusCheck(null);
    setError(null);
    setPhase('idle');
    setCameraState('off');
    setFeedback({ status: 'searching', message: 'Clique em "Ativar câmera" para iniciar.' });
  }, []);

  const handleClose = useCallback(() => {
    stopCamera();
    onClose();
  }, [stopCamera, onClose]);

  const feedbackColors: Record<FrameFeedback['status'], string> = {
    searching: 'bg-navy-50 text-navy-700 border-navy-200',
    ready: 'bg-green-50 text-green-700 border-green-300',
    low_light: 'bg-amber-50 text-amber-700 border-amber-300',
    partial: 'bg-amber-50 text-amber-700 border-amber-300',
    error: 'bg-red-50 text-red-700 border-red-300',
    processing: 'bg-blue-50 text-blue-700 border-blue-300',
  };

  const feedbackIcons: Record<FrameFeedback['status'], typeof Camera> = {
    searching: ScanLine,
    ready: CheckCircle2,
    low_light: Sun,
    partial: AlertTriangle,
    error: AlertCircle,
    processing: Loader2,
  };

  // ── Render: Review phase ──

  if (phase === 'review' && omrResult && correction) {
    return (
      <div className="space-y-6 animate-fade-in">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-lg font-bold text-navy-900">Respostas detectadas — revise e confirme</h3>
          <button type="button" onClick={handleClose} style={{ touchAction: 'manipulation' }} className="btn-secondary">
            Sair
          </button>
        </div>

        <div className="rounded-xl border border-teal-200 bg-teal-50 p-4 text-center">
          <p className="text-sm text-teal-700">Acertos nas objetivas</p>
          <p className="font-display text-3xl font-bold text-teal-800">
            {correction.correctCount} de {objectiveCount}
          </p>
          <p className="mt-1 text-sm font-semibold text-navy-800">
            Nota: {correction.totalScore.toFixed(2).replace('.', ',')} de {correction.maxScore.toFixed(2).replace('.', ',')}
          </p>
        </div>

        {error && (
          <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertCircle size={18} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {omrResult.warnings.length > 0 && (
          <div className="card border-amber-200 p-4">
            <h4 className="mb-2 flex items-center gap-2 text-sm font-semibold text-amber-700">
              <AlertTriangle size={16} />
              Avisos da leitura
            </h4>
            <ul className="space-y-1 text-sm text-amber-600">
              {omrResult.warnings.map((w, i) => (
                <li key={i}>• {w}</li>
              ))}
            </ul>
          </div>
        )}

        {omrResult.qrPayload && (
          <div className="card border-teal-200 p-4">
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <div className="flex items-center gap-2 text-teal-700">
                <CheckCircle2 size={16} />
                <strong>QR detectado:</strong>
              </div>
              <span className="font-mono text-xs text-navy-600">{omrResult.qrPayload}</span>
              {omrResult.cardVersion && (
                <span className="text-xs text-navy-500">Modelo: v{omrResult.cardVersion}</span>
              )}
              {lastReadAt && (
                <span className="text-xs font-semibold text-navy-700">
                  Leitura de {lastReadAt.toLocaleTimeString('pt-BR')}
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
          consensusCheck={consensusCheck}
          sheetVariant={omrResult.sheetVariant}
          objectiveCount={objectiveCount}
          studentName={studentNameInput}
          onStudentNameChange={(name) => {
            setStudentNameInput(name);
            setConfirmedStudentId(null);
          }}
          studentNameConfidence={studentNameConfidence}
          studentNameSuggestion={(() => {
            const sug = suggestStudent(studentNameInput, students);
            return sug
              ? {
                  name: sug.student.name,
                  onUse: () => {
                    setStudentNameInput(sug.student.name);
                    setConfirmedStudentId(sug.student.id);
                  },
                }
              : null;
          })()}
          showStudentName={batchMode || !!studentNameInput || studentNameConfidence != null}
        />
      </div>
    );
  }

  // ── Render: Processing phase ──

  if (phase === 'processing') {
    return (
      <div className="space-y-6 animate-fade-in">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-base font-bold text-navy-900">Leitura ao vivo — processando</h3>
          <button
            type="button"
            onClick={handleEmergencyExit}
            style={{ touchAction: 'manipulation' }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-red-700 active:bg-red-800"
          >
            <Zap size={16} />
            Parar tudo
          </button>
        </div>
        <div className="card p-12 text-center">
          <Loader2 size={40} className="mx-auto animate-spin text-teal-600" />
          <p className="mt-4 text-sm font-semibold text-navy-700">{processingStage || 'Processando…'}</p>
          <p className="mt-1 text-xs text-navy-400">O processamento roda em segundo plano — a interface não trava. O OpenCV já foi pré-carregado ao abrir a câmera.</p>
          <p className="mt-3 text-xs text-blue-600">Se demorar mais de 30s, clique em "Parar tudo" acima.</p>
        </div>
      </div>
    );
  }

  // ── Render: Camera / Idle phase ──

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Header with emergency exit always visible */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <ScanLine size={20} />
          </div>
          <div>
            <h3 className="font-display text-base font-bold text-navy-900">Leitura ao vivo</h3>
            <p className="text-xs text-navy-500">{examName}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {cameraState === 'on' && (
            <button
              type="button"
              onClick={handleEmergencyExit}
              style={{ touchAction: 'manipulation' }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-red-700 active:bg-red-800"
              title="Para câmera, cancela processamento e sai"
            >
              <Zap size={16} />
              Parar tudo
            </button>
          )}
          <button type="button" onClick={handleClose} style={{ touchAction: 'manipulation' }} className="btn-secondary">
            <X size={16} />
            Sair
          </button>
        </div>
      </div>

      {/* Leitura automática: aponta e segura — o app lê sozinho. */}
      <div className="flex items-start gap-2.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">
        <Cpu size={18} className="mt-0.5 shrink-0" />
        <div>
          <p className="font-semibold">Leitura automática ativa</p>
          <p className="mt-0.5 text-blue-600">
            Aponte a câmera e segure firme: quando a imagem ficar estável, o app lê sozinho,
            sem fotografar. O processamento roda em Web Worker separado, então a interface
            nunca trava. Se preferir, use "Capturar agora".
          </p>
        </div>
      </div>

      {/* Folha a ler — seletor grande, sem sair da leitura ao vivo.
          Padrão: otimizada p/ celular (é a folha impressa). */}
      <div className="rounded-lg border border-navy-100 bg-navy-50/50 p-3">
        <p className="mb-2 text-sm font-semibold text-navy-800">Folha a ler:</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Variante da folha a ler">
          {([
            ['celular', 'Folha otimizada p/ celular'],
            ['oficial', 'Folha oficial'],
            ['auto', 'Automática (pelo QR)'],
          ] as const).map(([v, label]) => (
            <button
              key={v}
              type="button"
              disabled={!onSheetVariantChange}
              onClick={() => onSheetVariantChange?.(v)}
              style={{ touchAction: 'manipulation' }}
              className={`rounded-lg border-2 px-4 py-2.5 text-sm font-semibold transition-colors ${
                sheetVariant === v
                  ? 'border-teal-500 bg-teal-50 text-teal-800'
                  : 'border-navy-200 bg-white text-navy-600 hover:border-teal-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-navy-500">
          {sheetVariant === 'celular'
            ? 'Lendo a folha otimizada — alinhe a moldura preta da folha com o quadro da câmera. Não precisa do QR para ler as bolhas.'
            : sheetVariant === 'oficial'
              ? 'Lendo a folha oficial (modelo tradicional).'
              : 'O leitor tenta identificar a folha pelo QR. Se o QR não for lido, toque em "Folha otimizada p/ celular".'}
        </p>
      </div>

      {/* Modo: objetivas (OMR) ou discursivas (OCR + IA) */}
      {discursiveQuestions.length > 0 && (
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setMode('objetiva')}
            style={{ touchAction: 'manipulation' }}
            className={`flex-1 rounded-lg border-2 px-3 py-2 text-sm font-semibold ${
              mode === 'objetiva'
                ? 'border-teal-500 bg-teal-50 text-teal-800'
                : 'border-navy-100 bg-white text-navy-600'
            }`}
          >
            Objetivas — acertos e nota
          </button>
          <button
            type="button"
            onClick={() => setMode('discursiva')}
            style={{ touchAction: 'manipulation' }}
            className={`flex-1 rounded-lg border-2 px-3 py-2 text-sm font-semibold ${
              mode === 'discursiva'
                ? 'border-teal-500 bg-teal-50 text-teal-800'
                : 'border-navy-100 bg-white text-navy-600'
            }`}
          >
            Discursivas — ler e corrigir
          </button>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Camera error */}
      {cameraError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700">
          <div className="flex items-start gap-2.5">
            <AlertCircle size={18} className="mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p className="font-semibold">{cameraError.title}</p>
              <p className="text-red-600">{cameraError.detail}</p>
            </div>
          </div>
          {iframeBlocked && (
            <div className="mt-3 rounded-md bg-red-100 px-3 py-2 text-xs text-red-700">
              <strong>Preview do Bolt:</strong> A câmera pode estar bloqueada pela política do iframe.
              Teste na URL HTTPS publicada da aplicação (botão "Publicar" no Bolt).
              Em celular, abra a URL HTTPS diretamente no navegador (Chrome ou Safari).
            </div>
          )}
        </div>
      )}

      {/* Camera viewport */}
      <div className="relative overflow-hidden rounded-xl bg-black aspect-[3/4] sm:aspect-video max-h-[70vh]">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="h-full w-full object-cover"
        />

        {cameraState !== 'on' && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center">
            {cameraState === 'starting' ? (
              <>
                <Loader2 size={36} className="animate-spin text-teal-400" />
                <p className="text-sm text-white/80">Solicitando permissão de câmera...</p>
              </>
            ) : (
              <>
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-white/10">
                  <Video size={28} className="text-white/70" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white/90">Câmera desativada</p>
                  <p className="text-xs text-white/60">Clique no botão abaixo para iniciar a leitura ao vivo</p>
                </div>
              </>
            )}
          </div>
        )}

        {cameraState === 'on' && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            {/* Guia de enquadramento. Na folha otimizada (v3.0), o guia tem a
                proporção A4 (210×297) e a moldura preta impressa na folha —
                a 11mm da borda — deve ficar alinhada com ele; na oficial,
                mantém-se o guia genérico anterior. */}
            <div
              className={`relative rounded-lg border-2 border-white/60 ${
                sheetVariant !== 'oficial'
                  ? 'aspect-[210/297] h-[92%] max-w-[92%]'
                  : 'h-[75%] w-[80%]'
              }`}
            >
              <div className="absolute -top-1 -left-1 w-6 h-6 border-t-4 border-l-4 border-teal-400 rounded-tl-lg" />
              <div className="absolute -top-1 -right-1 w-6 h-6 border-t-4 border-r-4 border-teal-400 rounded-tr-lg" />
              <div className="absolute -bottom-1 -left-1 w-6 h-6 border-b-4 border-l-4 border-teal-400 rounded-bl-lg" />
              <div className="absolute -bottom-1 -right-1 w-6 h-6 border-b-4 border-r-4 border-teal-400 rounded-br-lg" />
              {sheetVariant !== 'oficial' && (
                <p className="absolute -bottom-8 left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] font-medium text-white/90">
                  Alinhe a moldura preta da folha com este quadro
                </p>
              )}
            </div>
          </div>
        )}

        {cameraState === 'on' && (
          <div className="pointer-events-none absolute bottom-0 left-0 right-0 p-4 bg-gradient-to-t from-black/80 to-transparent">
            <div className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${feedbackColors[feedback.status]}`}>
              {(() => {
                const Icon = feedbackIcons[feedback.status];
                return <Icon size={16} className={`shrink-0 ${feedback.status === 'processing' ? 'animate-spin' : ''}`} />;
              })()}
              <span>{feedback.message}</span>
            </div>
          </div>
        )}

        {cameraState === 'on' && !isCapturing && (
          <button
            type="button"
            onClick={handleSwitchCamera}
            style={{ touchAction: 'manipulation' }}
            className="absolute top-3 right-3 z-10 rounded-lg bg-white/90 p-2 text-navy-700 shadow-sm transition-colors hover:bg-white active:bg-white/80"
            title="Alternar câmera"
          >
            <SwitchCamera size={18} />
          </button>
        )}
      </div>

      {/* Painel da discursiva: pergunta, texto lido e nota sugerida pela IA. */}
      {mode === 'discursiva' && discursiveQuestions.length > 0 && (
        <div className="card space-y-3 p-4">
          <label className="label-field">Questão discursiva</label>
          <select
            value={discQuestionId}
            onChange={(e) => {
              setDiscQuestionId(e.target.value);
              handleDiscursiveReset();
            }}
            className="input-field"
            disabled={discStatus === 'ocr' || discStatus === 'grading'}
          >
            {discursiveQuestions.map((q) => (
              <option key={q.id} value={q.id}>
                Questão {q.number} — {q.maxScore.toFixed(2).replace('.', ',')} pontos
              </option>
            ))}
          </select>
          <p className="line-clamp-2 text-xs text-navy-500">
            {discursiveQuestions.find((q) => q.id === discQuestionId)?.content}
          </p>

          {(discStatus === 'ocr' || discStatus === 'grading') && (
            <p className="flex items-center gap-2 text-sm text-teal-700">
              <Loader2 size={16} className="animate-spin" />
              {discStatus === 'ocr'
                ? `Lendo a escrita à mão... ${discProgress}%`
                : 'Corrigindo com IA...'}
            </p>
          )}

          {discError && (
            <p className="flex items-start gap-1 text-sm text-red-600">
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              {discError}
            </p>
          )}

          {(discStatus === 'graded' || discStatus === 'saved') && discText && (
            <div>
              <label className="label-field">Texto lido — confira antes de salvar</label>
              <textarea
                value={discText}
                onChange={(e) => setDiscText(e.target.value)}
                rows={4}
                disabled={discStatus === 'saved'}
                className="w-full rounded-lg border border-navy-200 bg-white p-3 text-sm text-navy-800 focus:border-teal-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  if (discGrade && gradeDiscursiveRef.current) {
                    setDiscStatus('grading');
                    setDiscError(null);
                    gradeDiscursiveRef.current(discQuestionIdRef.current, discText)
                      .then((result) => {
                        setDiscGrade(result);
                        setDiscFinalScore(String(result.suggestion.suggested_score));
                        setDiscStatus('graded');
                      })
                      .catch((err) => {
                        setDiscStatus('error');
                        setDiscError(err instanceof Error ? err.message : 'Falha ao corrigir com IA.');
                      });
                  }
                }}
                disabled={discStatus === 'saved' || !discText.trim()}
                className="btn-secondary mt-2"
              >
                Corrigir novamente com o texto acima
              </button>
            </div>
          )}

          {discStatus === 'graded' && discGrade && (
            <div className="rounded-xl border border-teal-200 bg-teal-50 p-4">
              <p className="text-sm text-teal-700">Nota sugerida pela IA</p>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={discGrade.suggestion.max_score}
                  step={0.5}
                  value={discFinalScore}
                  onChange={(e) => setDiscFinalScore(e.target.value)}
                  className="w-24 rounded-lg border border-navy-200 bg-white p-2 text-lg font-bold text-navy-900 focus:border-teal-500 focus:outline-none"
                />
                <span className="text-sm text-navy-600">
                  de {discGrade.suggestion.max_score.toFixed(2).replace('.', ',')} pontos
                </span>
              </div>
              {discGrade.suggestion.justification && (
                <p className="mt-2 text-sm text-navy-700">{discGrade.suggestion.justification}</p>
              )}
              {discGrade.suggestion.criteria.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs text-navy-600">
                  {discGrade.suggestion.criteria.map((c, i) => (
                    <li key={i}>
                      {c.met ? '✓' : '✗'} {c.criterion}
                      {c.comment ? ` — ${c.comment}` : ''}
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleSaveDiscursive()}
                  disabled={discSaving}
                  className="btn-primary"
                >
                  {discSaving ? (
                    <>
                      <Loader2 size={16} className="animate-spin" /> Salvando...
                    </>
                  ) : (
                    <>
                      <Save size={16} /> Salvar nota
                    </>
                  )}
                </button>
                <button type="button" onClick={handleDiscursiveReset} className="btn-secondary">
                  <PenLine size={16} /> Ler outra resposta
                </button>
              </div>
            </div>
          )}

          {discStatus === 'saved' && (
            <div className="rounded-xl border border-green-200 bg-green-50 p-4">
              <p className="flex items-center gap-2 text-sm font-semibold text-green-700">
                <CheckCircle2 size={16} /> Nota salva: {discFinalScore} pontos.
              </p>
              <button type="button" onClick={handleDiscursiveReset} className="btn-secondary mt-3">
                <PenLine size={16} /> Ler outra resposta
              </button>
            </div>
          )}

          {discStatus === 'idle' && (
            <p className="text-xs text-navy-500">
              Aponte a câmera para a resposta escrita da questão e segure firme: o app lê
              a escrita, corrige com IA e mostra a nota — sem fotografar.
            </p>
          )}
        </div>
      )}

      {/* Controls — always accessible */}
      <div className="card p-4">
        {cameraState !== 'on' ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={() => void startCamera(facingMode)}
              disabled={cameraState === 'starting'}
              className="btn-primary w-full sm:w-auto disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {cameraState === 'starting' ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  Ativando câmera...
                </>
              ) : (
                <>
                  <Video size={16} />
                  Ativar câmera
                </>
              )}
            </button>
            {cameraState === 'error' && (
              <button
                type="button"
                onClick={() => void startCamera(facingMode === 'environment' ? 'user' : 'environment')}
                style={{ touchAction: 'manipulation' }}
                className="btn-secondary"
              >
                <SwitchCamera size={16} />
                Tentar outra câmera
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-navy-600">
                {mode === 'discursiva'
                  ? 'Aponte para a resposta escrita e segure firme — o app lê e corrige sozinho.'
                  : 'Posicione o cartão na moldura e segure firme — o app lê sozinho.'}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={stopCamera}
                  disabled={isCapturing}
                  style={{ touchAction: 'manipulation' }}
                  className="btn-secondary disabled:opacity-50"
                >
                  <RefreshCw size={16} />
                  Parar câmera
                </button>
                <button
                  type="button"
                  onClick={handleCapture}
                  disabled={isCapturing}
                  style={{ touchAction: 'manipulation' }}
                  className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isCapturing ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      Processando...
                    </>
                  ) : (
                    <>
                      <Cpu size={16} />
                      {mode === 'discursiva' ? 'Ler resposta' : 'Capturar agora'}
                    </>
                  )}
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setAutoRead((v) => !v)}
              style={{ touchAction: 'manipulation' }}
              className="self-start rounded-lg border border-navy-200 px-3 py-1.5 text-xs font-semibold text-navy-700"
            >
              Leitura automática: {autoRead ? 'ligada' : 'desligada'}
              {autoRead ? ' — aponte e segure, sem tocar em nada' : ' — use o botão de captura'}
            </button>
          </div>
        )}

        {/* Instructions */}
        <div className="mt-4 rounded-lg bg-navy-50 p-3">
          <h4 className="mb-2 flex items-center gap-2 text-xs font-semibold text-navy-700">
            <Camera size={14} />
            Como usar a leitura ao vivo
          </h4>
          <ul className="space-y-1 text-xs text-navy-600">
            <li>1. Clique em "Ativar câmera" e autorize o acesso no navegador</li>
            <li>2. Centralize o cartão dentro da moldura verde na tela</li>
            <li>3. Mantenha o cartão plano e bem iluminado (evite sombras)</li>
            <li>4. A câmera traseira é usada por padrão no celular</li>
            <li>5. Com a leitura automática ligada, basta segurar firme: o app lê sozinho quando a imagem estabiliza — sem fotografar</li>
            <li>6. Nas discursivas, escolha a questão e aponte para a resposta escrita: o app lê a letra e corrige com IA</li>
            <li>7. Se algo travar, clique em "Parar tudo" (botão vermelho no topo)</li>
          </ul>
        </div>

        {iframeBlocked && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-xs text-blue-700">
            <ExternalLink size={14} className="mt-0.5 shrink-0" />
            <span>
              <strong>Teste na URL publicada:</strong> O Preview do Bolt pode bloquear a câmera
              por política de iframe. Publique a aplicação e abra a URL HTTPS no navegador do
              celular ou desktop para testar com câmera real.
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
