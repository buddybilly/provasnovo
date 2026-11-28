/**
 * OmrLiveReader — Safe mode camera-based OMR reading
 *
 * SAFE MODE design (no continuous loop):
 * - NO setInterval, NO auto-capture. Only manual "Capturar agora" on demand.
 * - All OMR processing runs in a Web Worker (off main thread, non-blocking).
 * - Emergency exit button always visible and always responsive.
 * - processingRef prevents two simultaneous processing calls.
 * - Worker is terminated on unmount or emergency exit.
 * - Falls back to main-thread processing if workers unsupported.
 * - Upload image path preserved as alternative in parent page.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import {
  processViaWorker,
  workerResultToOmrResult,
  terminateWorker,
  captureVideoFrameImageData,
} from '@/lib/omr-worker-client';
import {
  correctAnswers,
  type OmrAnswer,
  type OmrResult,
  type CorrectionResult,
  type GabaritoAnswer,
} from '@/lib/omr-processor';
import { OmrReviewPanel } from '@/components/OmrReviewPanel';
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
} from 'lucide-react';

type LiveConfirmData = {
  answers: OmrAnswer[];
  correction: CorrectionResult;
  omrResult: OmrResult;
  notes: string;
};

type Props = {
  objectiveCount: number;
  gabarito: GabaritoAnswer[];
  examName: string;
  onConfirm: (data: LiveConfirmData) => Promise<void>;
  onClose: () => void;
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

export function OmrLiveReader({ objectiveCount, gabarito, examName, onConfirm, onClose }: Props) {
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

  const videoRef = useRef<HTMLVideoElement>(null);
  const processingRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);

  const objectiveCountRef = useRef(objectiveCount);
  const gabaritoRef = useRef(gabarito);

  useEffect(() => { objectiveCountRef.current = objectiveCount; }, [objectiveCount]);
  useEffect(() => { gabaritoRef.current = gabarito; }, [gabarito]);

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

  const handleSwitchCamera = useCallback(() => {
    const newMode = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(newMode);
    void startCamera(newMode);
  }, [facingMode, startCamera]);

  const checkBrightness = useCallback((): 'ok' | 'low' | 'dark' => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.readyState < 2) return 'ok';

    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = 80;
    sampleCanvas.height = 60;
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
  }, []);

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
   * Manual capture — the ONLY way to trigger processing in safe mode.
   * No continuous loop. Processing runs in a Web Worker (non-blocking).
   */
  const handleManualCapture = useCallback(async () => {
    if (processingRef.current) return;
    if (cameraState !== 'on') return;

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
    setFeedback({ status: 'processing', message: 'Capturando frame...' });
    setError(null);

    try {
      const imageData = captureVideoFrameImageData(video, MAX_DIM);
      if (!imageData) {
        setError('Não foi possível capturar a imagem da câmera. Verifique se a câmera está funcionando e tente novamente.');
        setFeedback({ status: 'searching', message: 'Câmera ativa. Posicione o cartão e clique em "Capturar agora".' });
        return;
      }

      setFeedback({ status: 'processing', message: 'Processando no Web Worker (não bloqueia a interface)...' });
      setPhase('processing');

      const workerResult = await processViaWorker(imageData, objectiveCountRef.current);

      if (!mountedRef.current) return;

      if (!workerResult.success) {
        setError('Não foi possível ler o cartão. Tente novamente com melhor iluminação e enquadramento.');
        setPhase('camera');
        setFeedback({ status: 'partial', message: 'Leitura falhou. Reposicione o cartão e tente novamente.' });
        return;
      }

      const result = workerResultToOmrResult(workerResult);
      setOmrResult(result);
      setManualAnswers([...result.answers]);
      const corr = correctAnswers(result.answers, gabaritoRef.current);
      setCorrection(corr);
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
  }, [cameraState, checkBrightness, stopCamera]);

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
    setIsSaving(true);
    try {
      await onConfirm({ answers: manualAnswers, correction, omrResult, notes });
    } finally {
      setIsSaving(false);
    }
  }, [onConfirm, omrResult, correction, manualAnswers]);

  const handleReset = useCallback(() => {
    setOmrResult(null);
    setCorrection(null);
    setManualAnswers([]);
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
          <p className="mt-4 text-sm text-navy-600">Processando no Web Worker — a interface não está bloqueada.</p>
          <p className="mt-1 text-xs text-navy-400">Isso pode levar alguns segundos na primeira vez (carregando OpenCV.js).</p>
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

      {/* Safe mode banner */}
      <div className="flex items-start gap-2.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">
        <Cpu size={18} className="mt-0.5 shrink-0" />
        <div>
          <p className="font-semibold">Modo seguro ativo</p>
          <p className="mt-0.5 text-blue-600">
            Processamento sob demanda — sem captura automática contínua. O OpenCV roda em Web Worker
            separado, então a interface nunca trava. Clique em "Capturar agora" quando o cartão estiver enquadrado.
          </p>
        </div>
      </div>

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
            <div className="border-2 border-white/60 rounded-lg w-[80%] h-[75%] relative">
              <div className="absolute -top-1 -left-1 w-6 h-6 border-t-4 border-l-4 border-teal-400 rounded-tl-lg" />
              <div className="absolute -top-1 -right-1 w-6 h-6 border-t-4 border-r-4 border-teal-400 rounded-tr-lg" />
              <div className="absolute -bottom-1 -left-1 w-6 h-6 border-b-4 border-l-4 border-teal-400 rounded-bl-lg" />
              <div className="absolute -bottom-1 -right-1 w-6 h-6 border-b-4 border-r-4 border-teal-400 rounded-br-lg" />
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
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-navy-600">
              Posicione o cartão na moldura e clique em <strong>Capturar agora</strong>.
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
                onClick={handleManualCapture}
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
                    Capturar agora
                  </>
                )}
              </button>
            </div>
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
            <li>5. Clique em "Capturar agora" para processar o frame (sem bloquear a interface)</li>
            <li>6. Se algo travar, clique em "Parar tudo" (botão vermelho no topo)</li>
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
