/**
 * OmrValidationPanel — Runs all OMR test scenarios and displays results
 *
 * For each scenario:
 * - Generates a synthetic cartão-resposta image
 * - Runs it through the real processAnswerCard() pipeline
 * - Compares OMR output to expected answers
 * - Shows: generated image, expected vs recognized, mismatches, QR/corner detection
 */

import { useState, useRef, useCallback } from 'react';
import {
  processAnswerCard,
  type OmrResult,
} from '@/lib/omr-processor';
import {
  generateTestCard,
  buildTestScenarios,
  compareResults,
  expectedLabelForPattern,
  type TestScenario,
  type TestResult,
} from '@/lib/omr-test-generator';
import { OMR_VARIANT_LABELS, type OmrSheetVariant } from '@/lib/omr-layout';
import {
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ScanLine,
  Play,
  ImageIcon,
  ClipboardCheck,
  QrCode,
  CornerUpLeft,
  Eye,
} from 'lucide-react';

type Props = {
  objectiveCount: number;
  onClose: () => void;
};

export function OmrValidationPanel({ objectiveCount, onClose }: Props) {
  const [running, setRunning] = useState(false);
  const [progressLabel, setProgressLabel] = useState('');
  const [currentIdx, setCurrentIdx] = useState(-1);
  const [results, setResults] = useState<TestResult[]>([]);
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [variant, setVariant] = useState<OmrSheetVariant>('celular');
  const containerRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const scenarios = useCallback(
    () => buildTestScenarios(objectiveCount, variant),
    [objectiveCount, variant],
  )();

  const runAll = useCallback(async () => {
    setRunning(true);
    setResults([]);
    setCurrentIdx(0);

    const allResults: TestResult[] = [];

    for (let i = 0; i < scenarios.length; i++) {
      const scenario = scenarios[i];
      setCurrentIdx(i);

      // Generate the test card image
      const canvas = generateTestCard(
        scenario.examId,
        scenario.objectiveCount,
        scenario.fillPattern,
        scenario.distortion,
        scenario.variant,
      );

      // Convert canvas to image element for the processor
      const img = new Image();
      img.src = canvas.toDataURL('image/png');
      await new Promise((resolve) => { img.onload = resolve; });

      // Run through the real OMR pipeline
      let omrResult: OmrResult;
      try {
        omrResult = await processAnswerCard(img, scenario.objectiveCount, (prog) => setProgressLabel(prog.label), undefined, { variant: scenario.variant });
      } catch (err) {
        allResults.push({
          scenario,
          generatedCanvas: canvas,
          omrSuccess: false,
          qrDetected: false,
          cornerMarkersFound: false,
          answers: [],
          expectedAnswers: scenario.fillPattern,
          mismatches: [],
          correctReads: 0,
          totalQuestions: scenario.objectiveCount,
          warnings: [],
          error: err instanceof Error ? err.message : 'Erro no processamento',
        });
        setResults([...allResults]);
        continue;
      }

      // Compare
      const mismatches = compareResults(omrResult.answers, scenario.fillPattern);
      const correctReads = omrResult.answers.length - mismatches.length;

      allResults.push({
        scenario,
        generatedCanvas: canvas,
        omrSuccess: omrResult.success,
        qrDetected: !!omrResult.qrPayload,
        cornerMarkersFound: !!omrResult.cornerMarkers,
        answers: omrResult.answers,
        expectedAnswers: scenario.fillPattern,
        mismatches,
        correctReads,
        totalQuestions: scenario.objectiveCount,
        warnings: omrResult.warnings,
        error: omrResult.error,
      });
      setResults([...allResults]);
    }

    setProgressLabel('');
    setRunning(false);
    setCurrentIdx(-1);
  }, [scenarios]);

  const totalTests = scenarios.length;
  const completedTests = results.length;
  const passedTests = results.filter((r) => r.mismatches.length === 0 && r.qrDetected).length;

  const toggleExpand = useCallback((idx: number) => {
    setExpandedIdx(expandedIdx === idx ? null : idx);

    // Render the generated canvas into the container
    if (expandedIdx !== idx && results[idx]) {
      setTimeout(() => {
        const container = containerRefs.current.get(idx);
        if (container && results[idx].generatedCanvas) {
          container.innerHTML = '';
          const wrapper = document.createElement('div');
          wrapper.style.cssText = 'display:flex;justify-content:center;gap:12px;flex-wrap:wrap';
          const imgCanvas = results[idx].generatedCanvas;
          const scaled = document.createElement('canvas');
          const maxW = 400;
          const scale = maxW / imgCanvas.width;
          scaled.width = Math.round(imgCanvas.width * scale);
          scaled.height = Math.round(imgCanvas.height * scale);
          scaled.getContext('2d')!.drawImage(imgCanvas, 0, 0, scaled.width, scaled.height);
          wrapper.appendChild(scaled);
          container.appendChild(wrapper);
        }
      }, 50);
    }
  }, [expandedIdx, results]);

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header */}
      <div className="card border-2 border-teal-200 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold text-navy-900">
              Validação do Leitor OMR
            </h2>
            <p className="text-sm text-navy-500">
              {totalTests} cenários de teste com cartões-resposta sintéticos — {OMR_VARIANT_LABELS[variant]}
              {variant === 'celular' ? ' (v3.0, bolhas 9mm)' : ' (v2.0, bolhas 7mm)'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-navy-200 p-1" role="group" aria-label="Variante da folha">
              {(['oficial', 'celular'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => { setVariant(v); setResults([]); }}
                  disabled={running}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    variant === v ? 'bg-teal-600 text-white' : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  {OMR_VARIANT_LABELS[v]}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="btn-secondary"
            >
              Voltar
            </button>
            <button
              type="button"
              onClick={runAll}
              disabled={running}
              className="btn-primary"
            >
              {running ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  Processando ({currentIdx + 1}/{totalTests})...
                </>
              ) : (
                <>
                  <Play size={16} />
                  Executar todos os testes
                </>
              )}
            </button>
          </div>
        </div>

        {running && progressLabel && (
          <p className="mt-3 text-sm text-navy-600" aria-live="polite">
            Teste {currentIdx + 1}/{totalTests} — {progressLabel}…
            {currentIdx === 0 && ' (na primeira vez o celular baixa a biblioteca de leitura; pode levar até ~15s e não travou)'}
          </p>
        )}

        {/* Progress */}
        {completedTests > 0 && (
          <div className="mt-4 grid grid-cols-3 gap-3">
            <div className="rounded-lg border border-navy-100 bg-navy-50/50 p-3 text-center">
              <p className="text-xs font-medium text-navy-500">Testes concluídos</p>
              <p className="mt-1 text-2xl font-bold text-navy-900">{completedTests}/{totalTests}</p>
            </div>
            <div className="rounded-lg border border-green-200 bg-green-50/50 p-3 text-center">
              <p className="text-xs font-medium text-green-600">Aprovados</p>
              <p className="mt-1 text-2xl font-bold text-green-700">{passedTests}</p>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3 text-center">
              <p className="text-xs font-medium text-amber-600">Com divergências</p>
              <p className="mt-1 text-2xl font-bold text-amber-700">{completedTests - passedTests}</p>
            </div>
          </div>
        )}
      </div>

      {/* Info notice */}
      <div className="flex items-start gap-2.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">
        <AlertTriangle size={18} className="mt-0.5 shrink-0" />
        <span>
          Estes testes usam cartões-resposta <strong>sintéticos gerados por código</strong>, não fotos reais impressas.
          Eles validam o pipeline de reconhecimento (QR, marcadores, bolhas, correção de perspectiva) mas
          não substituem testes com cartões físicos fotografados por celulares reais.
        </span>
      </div>

      {/* Results list */}
      {results.length > 0 && (
        <div className="space-y-3">
          {results.map((result, idx) => {
            const isExpanded = expandedIdx === idx;
            const allCorrect = result.mismatches.length === 0;
            const hasError = !result.omrSuccess || !!result.error;

            return (
              <div
                key={result.scenario.id}
                className={`card overflow-hidden border-2 ${allCorrect && !hasError ? 'border-green-200' : hasError ? 'border-red-200' : 'border-amber-200'}`}
              >
                {/* Scenario header */}
                <button
                  type="button"
                  onClick={() => toggleExpand(idx)}
                  className="flex w-full items-center justify-between p-4 text-left transition-colors hover:bg-navy-50/50"
                >
                  <div className="flex items-center gap-3">
                    <div className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                      allCorrect && !hasError ? 'bg-green-50 text-green-600' :
                      hasError ? 'bg-red-50 text-red-600' :
                      'bg-amber-50 text-amber-600'
                    }`}>
                      {allCorrect && !hasError ? <CheckCircle2 size={20} /> :
                       hasError ? <XCircle size={20} /> :
                       <AlertTriangle size={20} />}
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-navy-900">
                        {idx + 1}. {result.scenario.name}
                      </h4>
                      <p className="text-xs text-navy-500">{result.scenario.description}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-4 text-xs">
                    {/* QR status */}
                    <span className={`flex items-center gap-1 ${result.qrDetected ? 'text-green-600' : 'text-red-500'}`}>
                      <QrCode size={14} />
                      {result.qrDetected ? 'QR OK' : 'QR falhou'}
                    </span>
                    {/* Corner markers */}
                    <span className={`flex items-center gap-1 ${result.cornerMarkersFound ? 'text-green-600' : 'text-amber-600'}`}>
                      <CornerUpLeft size={14} />
                      {result.cornerMarkersFound ? 'Cantos OK' : 'Sem cantos'}
                    </span>
                    {/* Read accuracy */}
                    <span className={`font-bold ${allCorrect ? 'text-green-600' : 'text-amber-600'}`}>
                      {result.correctReads}/{result.totalQuestions}
                    </span>
                  </div>
                </button>

                {/* Expanded details */}
                {isExpanded && (
                  <div className="border-t border-navy-100 p-4 animate-fade-in">
                    {/* Generated image */}
                    <div className="mb-4">
                      <h5 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-navy-500">
                        <ImageIcon size={14} />
                        Cartão gerado
                      </h5>
                      <div
                        ref={(el) => {
                          if (el) containerRefs.current.set(idx, el);
                        }}
                        className="rounded-lg bg-navy-50 p-2"
                      />
                    </div>

                    {/* Error */}
                    {result.error && (
                      <div className="mb-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                        <XCircle size={16} className="mt-0.5 shrink-0" />
                        <span>{result.error}</span>
                      </div>
                    )}

                    {/* Warnings */}
                    {result.warnings.length > 0 && (
                      <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
                        <p className="mb-1 text-xs font-semibold text-amber-700">Avisos:</p>
                        <ul className="space-y-0.5 text-xs text-amber-600">
                          {result.warnings.map((w, i) => (
                            <li key={i}>• {w}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Answer comparison table */}
                    {result.answers.length > 0 && (
                      <div>
                        <h5 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-navy-500">
                          <ClipboardCheck size={14} />
                          Respostas: esperadas vs. reconhecidas
                        </h5>
                        <div className="overflow-auto">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="border-b border-navy-100 text-navy-500">
                                <th className="px-2 py-1.5 text-left font-semibold">Q</th>
                                <th className="px-2 py-1.5 text-center font-semibold">Esperado</th>
                                <th className="px-2 py-1.5 text-center font-semibold">Reconhecido</th>
                                <th className="px-2 py-1.5 text-center font-semibold">Status</th>
                                <th className="px-2 py-1.5 text-center font-semibold">Conf.</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-navy-50">
                              {result.answers.map((ans) => {
                                const expectedRaw = result.expectedAnswers[ans.questionNumber] ?? null;
                                const { label: expectedLabel, double } = expectedLabelForPattern(expectedRaw);
                                const expectedDisplay = double
                                  ? `${expectedRaw} (dupla)`
                                  : expectedLabel ?? '—';
                                const isMatch = double
                                  ? ans.status === 'double'
                                  : ans.selectedLabel === expectedLabel;

                                return (
                                  <tr key={ans.questionNumber} className={isMatch ? '' : 'bg-amber-50/50'}>
                                    <td className="px-2 py-1.5 font-mono font-bold text-navy-900">
                                      {ans.questionNumber.toString().padStart(2, '0')}
                                    </td>
                                    <td className="px-2 py-1.5 text-center font-mono text-navy-700">
                                      {expectedDisplay}
                                    </td>
                                    <td className="px-2 py-1.5 text-center font-mono font-bold">
                                      <span className={
                                        isMatch ? 'text-green-600' : 'text-red-600'
                                      }>
                                        {ans.selectedLabel ?? '—'}
                                      </span>
                                    </td>
                                    <td className="px-2 py-1.5 text-center">
                                      <span className={`badge ${
                                        ans.status === 'filled' ? 'bg-green-50 text-green-700' :
                                        ans.status === 'blank' ? 'bg-navy-50 text-navy-600' :
                                        ans.status === 'double' ? 'bg-red-50 text-red-700' :
                                        'bg-amber-50 text-amber-700'
                                      }`}>
                                        {ans.status === 'filled' ? 'OK' :
                                         ans.status === 'blank' ? 'Branco' :
                                         ans.status === 'double' ? 'Dupla' : 'Duvidosa'}
                                      </span>
                                    </td>
                                    <td className="px-2 py-1.5 text-center text-navy-400">
                                      {(ans.confidence * 100).toFixed(0)}%
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {/* Mismatches summary */}
                    {result.mismatches.length > 0 && (
                      <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                        <p className="text-sm font-semibold text-amber-700">
                          {result.mismatches.length} divergência(s) detectada(s):
                        </p>
                        <ul className="mt-1 space-y-0.5 text-xs text-amber-600">
                          {result.mismatches.map((m, i) => (
                            <li key={i}>
                              Q{m.qNum.toString().padStart(2, '0')}: esperado <strong>{m.expected ?? '—'}</strong>,
                              reconhecido <strong>{m.got ?? '—'}</strong> ({m.status})
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Empty state */}
      {results.length === 0 && !running && (
        <div className="card p-12 text-center">
          <ScanLine size={40} className="mx-auto text-navy-200" />
          <p className="mt-3 text-sm text-navy-500">
            Clique em "Executar todos os testes" para iniciar a validação.
          </p>
          <p className="mt-1 text-xs text-navy-400">
            O processamento carrega o OpenCV.js na primeira execução (~8MB, alguns segundos).
          </p>
        </div>
      )}
    </div>
  );
}
