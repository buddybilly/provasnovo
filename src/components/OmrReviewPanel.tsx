/**
 * OmrReviewPanel — Phase 4: Teacher review of OMR results
 *
 * Shows the annotated image alongside recognized answers, allows manual
 * correction of any answer, highlights doubtful/double markings, and
 * requires explicit confirmation before saving.
 */

import { useState, useRef, useEffect } from 'react';
import {
  CheckCircle2,
  XCircle,
  Circle,
  AlertTriangle,
  Copy,
  Eye,
  Save,
  RotateCcw,
} from 'lucide-react';
import type { OmrAnswer, BubbleStatus, CorrectionResult } from '@/lib/omr-processor';
import type { GeminiCheck, GeminiDiscordance } from '@/lib/gemini-verify';
import type { ConsensusCheck, ConsensusDiscordance } from '@/lib/omr-consensus';
import { drawConferenceAnnotations } from '@/lib/omr-annotation';
import type { OmrSheetVariant } from '@/lib/omr-layout';

type Props = {
  annotatedCanvas: HTMLCanvasElement | null;
  answers: OmrAnswer[];
  correction: CorrectionResult | null;
  onAnswerChange: (questionNumber: number, newLabel: string | null) => void;
  onConfirm: (notes: string) => void;
  onReset: () => void;
  isSaving: boolean;
  /**
   * Gabarito somente leitura, exibido DEPOIS do registro (leitura limpa
   * automática ou confirmação manual): mostra questão a questão
   * (verde = certa/gabarito, vermelho = conferir/errada/branco) e a nota,
   * sem permitir alterar respostas nem registrar de novo.
   */
  readOnly?: boolean;
  /**
   * Conferência Gemini (segunda leitura independente): concordância vira
   * selo; discordância destaca as questões (OMR leu X, Gemini leu Y) para
   * o professor decidir; indisponível avisa sem travar a correção.
   */
  geminiCheck?: GeminiCheck | null;
  /**
   * Consenso de 3 capturas (só leitura ao vivo): concordância vira selo;
   * discordância destaca as questões e bloqueia o registro automático.
   * Na foto enviada é null/ausente — consenso não se aplica.
   */
  consensusCheck?: ConsensusCheck | null;
  /** Variante da folha lida, para desenhar os círculos de conferência. */
  sheetVariant?: OmrSheetVariant | null;
  /** Nº de objetivas, para a geometria dos círculos de conferência. */
  objectiveCount?: number;
  /**
   * Nome manuscrito do aluno (correção em lote): campo editável acima do
   * resumo. O nome lido pela Gemini NUNCA grava sozinho — o professor
   * confirma nome+nota no botão de registrar, ou corrige o campo.
   */
  studentName?: string;
  onStudentNameChange?: (name: string) => void;
  /** Confiança da leitura do nome (0–1); null = não lido. */
  studentNameConfidence?: number | null;
  /** Aluno cadastrado mais próximo, para usar com um toque. */
  studentNameSuggestion?: { name: string; onUse: () => void } | null;
  /** Mostra o campo de nome mesmo vazio (lote / nome ilegível). */
  showStudentName?: boolean;
};

/**
 * Regra da "leitura limpa" — quando a nota pode ser registrada sem revisão
 * manual do professor.
 *
 * Limpa = pelo menos uma resposta lida E nenhuma resposta 'doubtful' nem
 * 'double'.
 *
 * - 'blank' NÃO bloqueia: questão em branco conta como errada (0 pontos)
 *   pela regra de pontuação, sem precisar de conferência.
 * - 'doubtful' bloqueia: rasurada/duvidosa conta como errada se ficar
 *   assim; só pontua se o professor conferir e confirmar a alternativa.
 * - 'double' bloqueia: duas alternativas preenchidas conta como errada
 *   se ficar assim; o professor pode conferir e decidir na revisão.
 * - Zero respostas lidas não é leitura limpa (não há o que registrar).
 */
export function isCleanRead(answers: OmrAnswer[]): boolean {
  if (answers.length === 0) return false;
  return !answers.some((a) => a.status === 'doubtful' || a.status === 'double');
}

const statusConfig: Record<BubbleStatus, { label: string; color: string; bg: string; icon: typeof CheckCircle2 }> = {
  filled: { label: 'Preenchida', color: 'text-green-700', bg: 'bg-green-50 border-green-300', icon: CheckCircle2 },
  blank: { label: 'Em branco', color: 'text-navy-600', bg: 'bg-navy-50 border-navy-200', icon: Circle },
  double: { label: 'Marcação dupla — conferir', color: 'text-red-700', bg: 'bg-red-50 border-red-300', icon: Copy },
  doubtful: { label: 'Duvidosa — conferir', color: 'text-red-700', bg: 'bg-red-50 border-red-300', icon: AlertTriangle },
};

const LABELS = ['A', 'B', 'C', 'D', 'E'];

export function OmrReviewPanel({
  annotatedCanvas,
  answers,
  correction,
  onAnswerChange,
  onConfirm,
  onReset,
  isSaving,
  readOnly = false,
  geminiCheck = null,
  consensusCheck = null,
  sheetVariant = null,
  objectiveCount = 0,
  studentName = '',
  onStudentNameChange,
  studentNameConfidence = null,
  studentNameSuggestion = null,
  showStudentName = false,
}: Props) {
  const [notes, setNotes] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [showConfirmed, setShowConfirmed] = useState(false);
  const [expandedConfirmed, setExpandedConfirmed] = useState<number | null>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);

  // Imagem anotada de conferência: círculos verde=certa /
  // vermelho=errada, rasurada, dupla ou em branco sobre a foto lida,
  // redesenhados quando respostas/correção mudam (edição manual inclusa).
  useEffect(() => {
    if (annotatedCanvas && canvasContainerRef.current) {
      const display =
        sheetVariant && objectiveCount > 0
          ? drawConferenceAnnotations(annotatedCanvas, answers, correction, sheetVariant, objectiveCount)
          : annotatedCanvas;
      canvasContainerRef.current.innerHTML = '';
      const wrapper = document.createElement('div');
      wrapper.className = 'flex justify-center';
      if (display) {
        display.style.maxWidth = '100%';
        display.style.height = 'auto';
        wrapper.appendChild(display);
      }
      canvasContainerRef.current.appendChild(wrapper);
    }
  }, [annotatedCanvas, answers, correction, sheetVariant, objectiveCount]);

  const discordanceByQuestion = new Map(
    geminiCheck?.status === 'disagree'
      ? geminiCheck.discordances.map((d) => [d.questionNumber, d])
      : [],
  );
  // Discordância com a Gemini também exige conferência, mesmo em questão
  // que o OMR leu como limpa.
  const consensusByQuestion = new Map(
    consensusCheck?.status === 'disagree'
      ? consensusCheck.discordances.map((d) => [d.questionNumber, d])
      : [],
  );
  const uncertainAnswers = answers.filter(
    (a) =>
      a.status === 'doubtful' ||
      a.status === 'double' ||
      discordanceByQuestion.has(a.questionNumber) ||
      consensusByQuestion.has(a.questionNumber),
  );
  const confirmedAnswers = answers.filter((a) => !uncertainAnswers.includes(a));
  const doubtfulCount = uncertainAnswers.length;
  const canConfirm = correction !== null;

  const handleConfirm = () => {
    setConfirmed(true);
    onConfirm(notes);
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Conferência Gemini: selo de concordância, discordâncias para o
          professor decidir, ou aviso de indisponibilidade (sem travar). */}
      {geminiCheck?.status === 'agree' && (
        <div className="flex items-center gap-2 rounded-lg border border-green-300 bg-green-50 px-4 py-3 text-sm font-semibold text-green-800">
          <CheckCircle2 size={18} />
          Conferido pela Gemini ✓ — a segunda leitura concordou com o leitor em todas as questões.
        </div>
      )}
      {geminiCheck?.status === 'disagree' && (
        <div className="rounded-lg border-2 border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
          <p className="flex items-center gap-2 font-bold">
            <AlertTriangle size={18} />
            A Gemini discordou do leitor em {geminiCheck.discordances.length}{' '}
            {geminiCheck.discordances.length === 1 ? 'questão' : 'questões'} — confira e decida:
          </p>
          <ul className="mt-2 space-y-1">
            {geminiCheck.discordances.map((d) => (
              <li key={d.questionNumber}>
                <strong>Q{d.questionNumber.toString().padStart(2, '0')}</strong>: leitor leu{' '}
                <strong>{d.omrText}</strong> · Gemini leu <strong>{d.geminiText}</strong>
              </li>
            ))}
          </ul>
          {!readOnly && (
            <p className="mt-2">
              A nota <strong>não</strong> foi registrada sozinha. Toque na alternativa que o aluno
              realmente marcou nas questões destacadas e registre.
            </p>
          )}
        </div>
      )}
      {!geminiCheck && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle size={18} />
          Conferência Gemini não realizada nesta leitura — confira o gabarito questão a questão
          ou leia a folha de novo.
        </div>
      )}
      {geminiCheck?.status === 'unavailable' && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle size={18} />
          Conferência Gemini indisponível ({geminiCheck.reason}) — a correção seguiu só com o
          leitor. Confira o gabarito questão a questão.
        </div>
      )}

      {/* Consenso de 3 capturas (leitura ao vivo): selo ou divergências. */}
      {consensusCheck?.status === 'agree' && (
        <div className="flex items-center gap-2 rounded-lg border border-green-300 bg-green-50 px-4 py-3 text-sm font-semibold text-green-800">
          <CheckCircle2 size={18} />
          Consenso das {consensusCheck.captures} capturas ✓ — as três leituras concordaram questão a questão.
        </div>
      )}
      {consensusCheck?.status === 'disagree' && (
        <div className="rounded-lg border-2 border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
          <p className="flex items-center gap-2 font-bold">
            <AlertTriangle size={18} />
            As {consensusCheck.captures} capturas discordaram em {consensusCheck.discordances.length}{' '}
            {consensusCheck.discordances.length === 1 ? 'questão' : 'questões'} — confira e decida:
          </p>
          <ul className="mt-2 space-y-1">
            {consensusCheck.discordances.map((d) => (
              <li key={d.questionNumber}>
                <strong>Q{d.questionNumber.toString().padStart(2, '0')}</strong>:{' '}
                {d.readings.map((r, i) => `captura ${i + 1} leu ${r}`).join(' · ')}
              </li>
            ))}
          </ul>
          {!readOnly && (
            <p className="mt-2">
              A nota <strong>não</strong> foi registrada sozinha. Confira as questões destacadas
              na imagem anotada e registre.
            </p>
          )}
        </div>
      )}

      {/* Nome do aluno + nota: confirmação antes de gravar (lote). */}
      {(showStudentName || studentName) && (
        <div className="card border-teal-200 p-5">
          <h3 className="mb-1 font-display text-base font-semibold text-navy-900">
            Aluno desta folha
          </h3>
          {readOnly ? (
            <p className="text-sm text-navy-700">
              <strong>{studentName || '(sem nome)'}</strong>
              {correction && (
                <> — nota {correction.totalScore.toFixed(2).replace('.', ',')} / {correction.maxScore.toFixed(2).replace('.', ',')}</>
              )}
            </p>
          ) : (
            <>
              <p className="mb-3 text-sm text-navy-500">
                {studentName
                  ? 'Nome lido do cabeçalho da folha. Confira: se estiver certo, toque em "Registrar nome e nota"; se não, corrija o campo.'
                  : 'Não consegui ler o nome no cabeçalho. Digite o nome do aluno para gravar junto da nota.'}
                {studentNameConfidence != null && studentName && (
                  <> Confiança da leitura: {(studentNameConfidence * 100).toFixed(0)}%.</>
                )}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="text"
                  value={studentName}
                  onChange={(e) => onStudentNameChange?.(e.target.value)}
                  placeholder="Nome do aluno"
                  autoComplete="off"
                  className="input-field min-w-56 flex-1 text-base"
                />
                {correction && (
                  <p className="font-display text-xl font-bold text-teal-700">
                    Nota: {correction.totalScore.toFixed(2).replace('.', ',')}
                  </p>
                )}
              </div>
              {studentNameSuggestion && studentNameSuggestion.name !== studentName && (
                <button
                  type="button"
                  onClick={studentNameSuggestion.onUse}
                  className="btn-secondary mt-3"
                >
                  Usar aluno cadastrado: {studentNameSuggestion.name}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Summary */}
      {correction && (
        <div className="card p-5">
          <h3 className="mb-3 font-display text-base font-semibold text-navy-900">
            Resumo da correção
          </h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <SummaryStat label="Acertos" value={correction.correctCount} color="text-green-600" />
            <SummaryStat label="Erros" value={correction.wrongCount} color="text-red-600" />
            <SummaryStat label="Em branco" value={correction.blankCount} color="text-navy-500" />
            <SummaryStat label="Duplas" value={correction.doubleCount} color="text-red-600" />
            <SummaryStat label="Duvidosas" value={correction.doubtfulCount} color="text-red-600" />
            <SummaryStat
              label="Nota"
              value={`${correction.totalScore.toFixed(2).replace('.', ',')} / ${correction.maxScore.toFixed(2).replace('.', ',')}`}
              color="text-teal-600"
              big
            />
          </div>
          <p className="mt-3 text-xs text-navy-500">
            Regra: questão <strong>em branco</strong>, <strong>rasurada/duvidosa</strong> ou com{' '}
            <strong>duas alternativas</strong> conta como <strong className="text-red-600">errada (0 pontos)</strong> —
            já incluída em "Erros". <span className="font-semibold text-green-700">Verde = resposta correta (gabarito)</span>;{' '}
            <span className="font-semibold text-red-600">vermelho = conferir / alternativa que o aluno marcou</span>.
          </p>
          {doubtfulCount > 0 && !readOnly && (
            <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              <AlertTriangle size={18} className="mt-0.5 shrink-0" />
              <span>
                Nota provisória: <strong>{correction.totalScore.toFixed(2).replace('.', ',')} / {correction.maxScore.toFixed(2).replace('.', ',')}</strong>
                {' — '}{doubtfulCount} {doubtfulCount === 1 ? 'questão exige' : 'questões exigem'} revisão.
                As questões em vermelho contam como erradas se ficarem assim. Confira e confirme
                a alternativa do aluno, ou registre a nota como está.
              </span>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Annotated image */}
        <div className="card p-4">
          <h3 className="mb-3 flex items-center gap-2 font-display text-base font-semibold text-navy-900">
            <Eye size={18} />
            Imagem anotada de conferência
          </h3>
          <div
            ref={canvasContainerRef}
            className="max-h-[500px] overflow-auto rounded-lg bg-navy-50 p-2"
          >
            {!annotatedCanvas && (
              <p className="py-8 text-center text-sm text-navy-400">
                Imagem processada não disponível.
              </p>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-3 text-xs">
            <LegendItem color="bg-green-500" label="Certa (gabarito)" />
            <LegendItem color="bg-red-500" label="Errada, rasurada, dupla ou em branco" />
            <LegendItem color="bg-navy-300" label="Não marcada" />
          </div>
        </div>

        {/* Answer list — só as incertas em destaque; as confirmadas aparecem
            compactas, já validadas pela leitura, e continuam editáveis. */}
        <div className="card p-4">
          <h3 className="mb-3 font-display text-base font-semibold text-navy-900">
            {readOnly ? 'Gabarito da correção — questão a questão' : 'Respostas reconhecidas'}
          </h3>
          <div className="max-h-[500px] space-y-2 overflow-auto">
            {/* Após o registro, o gabarito completo fica visível: todas as
                questões expandidas, sem esconder as confirmadas. */}
            {readOnly &&
              answers.map((ans) => (
                <AnswerRow
                  key={ans.questionNumber}
                  ans={ans}
                  corr={correction?.answers.find((c) => c.questionNumber === ans.questionNumber)}
                  onAnswerChange={onAnswerChange}
                  discordance={discordanceByQuestion.get(ans.questionNumber)}
                  consensusDiscordance={consensusByQuestion.get(ans.questionNumber)}
                  readOnly
                />
              ))}
            {!readOnly && doubtfulCount > 0 && (
              <>
                <p className="rounded-md bg-red-600 px-2 py-1 text-xs font-bold uppercase tracking-wide text-white">
                  ⚠ Para conferir ({uncertainAnswers.length}) — contam como erradas se ficarem assim
                </p>
                {uncertainAnswers.map((ans) => (
                  <AnswerRow
                    key={ans.questionNumber}
                    ans={ans}
                    corr={correction?.answers.find((c) => c.questionNumber === ans.questionNumber)}
                    onAnswerChange={onAnswerChange}
                    discordance={discordanceByQuestion.get(ans.questionNumber)}
                  consensusDiscordance={consensusByQuestion.get(ans.questionNumber)}
                  />
                ))}
              </>
            )}

            {!readOnly && doubtfulCount > 0 && confirmedAnswers.length > 0 && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setShowConfirmed((v) => !v)}
                  className="text-xs font-semibold uppercase tracking-wide text-navy-500 hover:text-teal-700"
                >
                  {showConfirmed ? '▾' : '▸'} Confirmadas ({confirmedAnswers.length}) — já validadas pela leitura
                </button>
                {showConfirmed && (
                  <div className="mt-2 space-y-2">
                    {confirmedAnswers.map((ans) => (
                      <AnswerRow
                        key={ans.questionNumber}
                        ans={ans}
                        corr={correction?.answers.find((c) => c.questionNumber === ans.questionNumber)}
                        onAnswerChange={onAnswerChange}
                        discordance={discordanceByQuestion.get(ans.questionNumber)}
                  consensusDiscordance={consensusByQuestion.get(ans.questionNumber)}
                        compact
                        expanded={expandedConfirmed === ans.questionNumber}
                        onToggleExpand={() =>
                          setExpandedConfirmed((cur) => (cur === ans.questionNumber ? null : ans.questionNumber))
                        }
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {!readOnly && doubtfulCount === 0 &&
              answers.map((ans) => (
                <AnswerRow
                  key={ans.questionNumber}
                  ans={ans}
                  corr={correction?.answers.find((c) => c.questionNumber === ans.questionNumber)}
                  onAnswerChange={onAnswerChange}
                  discordance={discordanceByQuestion.get(ans.questionNumber)}
                  consensusDiscordance={consensusByQuestion.get(ans.questionNumber)}
                />
              ))}
          </div>
        </div>
      </div>

      {/* Confirmation area — no gabarito pós-registro, só o aviso de que a
          nota já está registrada (nada para confirmar de novo). */}
      {readOnly ? (
        <div className="card border-2 border-green-200 p-5">
          <p className="flex items-center gap-2 text-sm font-semibold text-green-700">
            <CheckCircle2 size={18} />
            Nota já registrada{correction ? `: ${correction.totalScore.toFixed(2).replace('.', ',')} / ${correction.maxScore.toFixed(2).replace('.', ',')}` : ''}.
            Este é o gabarito da leitura — verde = certa, vermelho = errada, rasurada ou em branco.
          </p>
        </div>
      ) : (
      <div className="card border-2 border-teal-200 p-5">
        <h3 className="mb-2 font-display text-base font-semibold text-navy-900">
          Confirmação do professor
        </h3>
        <p className="mb-4 text-sm text-navy-500">
          {doubtfulCount > 0 && correction ? (
            <>
              Nota provisória: <strong>{correction.totalScore.toFixed(2).replace('.', ',')}</strong>
              {' / '}{correction.maxScore.toFixed(2).replace('.', ',')}.
              Confirme ou corrija apenas as questões destacadas acima — as demais já foram
              validadas pela leitura. Toque em Registrar nota para concluir.
            </>
          ) : (
            <>
              Revise as respostas reconhecidas acima. A nota só será registrada após sua confirmação.
              Você pode corrigir qualquer resposta clicando nas alternativas.
            </>
          )}
        </p>

        <label className="label-field">Observações (opcional)</label>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          placeholder="Anote qualquer observação sobre a correção deste cartão..."
          className="input-field resize-none"
        />

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onReset}
            className="btn-secondary"
            disabled={isSaving}
          >
            <RotateCcw size={16} />
            Descartar e recomeçar
          </button>

          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-navy-600">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="h-4 w-4 rounded border-navy-300 text-teal-600 focus:ring-teal-500"
              />
              Confirmo que revisei as respostas
            </label>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={!canConfirm || !confirmed || isSaving}
              className="btn-primary"
            >
              {isSaving ? (
                <>
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  Salvando...
                </>
              ) : (
                <>
                  <Save size={16} />
                  {showStudentName || studentName ? 'Registrar nome e nota' : 'Registrar nota'}
                </>
              )}
            </button>
          </div>
        </div>

        {confirmed && correction && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-4 py-2.5 text-sm text-green-700">
            <CheckCircle2 size={16} />
            Nota a ser registrada: <strong>{correction.totalScore.toFixed(2).replace('.', ',')}</strong>
            {' / '}{correction.maxScore.toFixed(2).replace('.', ',')}
          </div>
        )}
      </div>
      )}
    </div>
  );
}

type CorrectionAnswer = NonNullable<CorrectionResult>['answers'][number];

function AnswerRow({
  ans,
  corr,
  onAnswerChange,
  discordance,
  consensusDiscordance,
  compact = false,
  expanded = false,
  onToggleExpand,
  readOnly = false,
}: {
  ans: OmrAnswer;
  corr: CorrectionAnswer | undefined;
  onAnswerChange: (questionNumber: number, newLabel: string | null) => void;
  discordance?: GeminiDiscordance;
  consensusDiscordance?: ConsensusDiscordance;
  compact?: boolean;
  expanded?: boolean;
  onToggleExpand?: () => void;
  readOnly?: boolean;
}) {
  const cfg = statusConfig[ans.status];
  const StatusIcon = cfg.icon;
  const isUncertain = ans.status === 'doubtful' || ans.status === 'double' || !!discordance || !!consensusDiscordance;

  // Linha compacta: só o essencial da resposta já validada. O seletor de
  // bolhas aparece ao tocar em "Editar", sem sair da lista.
  if (compact && !expanded) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-navy-100 bg-navy-50/50 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-mono font-bold text-navy-900">
            Q{ans.questionNumber.toString().padStart(2, '0')}
          </span>
          <span className={`badge ${cfg.color} ${cfg.bg.replace('border-', 'bg-').replace('-300', '-100')}`}>
            <StatusIcon size={12} />
            {cfg.label}
          </span>
          {ans.selectedLabel ? (
            <span className={corr?.isCorrect ? 'font-semibold text-green-700' : 'font-semibold text-red-600'}>
              Aluno marcou: {ans.selectedLabel}
            </span>
          ) : (
            <span className="font-semibold text-red-600">Em branco = errada</span>
          )}
          {corr && (
            <span className="rounded bg-green-100 px-1.5 py-0.5 text-xs font-bold text-green-700">
              ✓ Gabarito: {corr.correctLabel}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onToggleExpand}
          className="shrink-0 text-xs font-semibold text-teal-700 hover:text-teal-900"
        >
          Editar
        </button>
      </div>
    );
  }

  return (
    <div
      className={`rounded-lg border p-3 ${cfg.bg} ${isUncertain ? 'border-2 border-red-500 ring-2 ring-red-200' : ''}`}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm font-bold text-navy-900">
            Q{ans.questionNumber.toString().padStart(2, '0')}
          </span>
          <span className={`badge ${cfg.color} ${cfg.bg.replace('border-', 'bg-').replace('-300', '-100')}`}>
            <StatusIcon size={12} />
            {cfg.label}
          </span>
          {corr && (
            <span className="rounded bg-green-100 px-1.5 py-0.5 text-xs font-bold text-green-700">
              ✓ Gabarito: {corr.correctLabel}
            </span>
          )}
          {isUncertain && (
            <span className="rounded bg-red-600 px-1.5 py-0.5 text-xs font-bold text-white">
              CONFERIR
            </span>
          )}
        </div>
        <span className="text-xs text-navy-400">
          {(ans.confidence * 100).toFixed(0)}%
        </span>
      </div>

      {consensusDiscordance && (
        <p className="mt-2 rounded-md bg-red-600 px-2 py-1 text-xs font-bold text-white">
          Capturas discordaram: {consensusDiscordance.readings.map((r, i) => `${i + 1}ª leu ${r}`).join(' · ')} — confira a folha e decida.
        </p>
      )}
      {discordance && (
        <p className="mt-2 rounded-md bg-red-600 px-2 py-1 text-xs font-bold text-white">
          Discordância: leitor leu {discordance.omrText} · Gemini leu {discordance.geminiText} — confira a folha e decida.
        </p>
      )}

      {/* Bolhas: VERDE = resposta correta (gabarito); VERMELHO =
          alternativa que o aluno marcou / questão para conferir.
          Se o aluno marcou a correta numa questão duvidosa, a bolha
          fica verde com anel vermelho (conferir antes de pontuar). */}
      <div className="mt-2 flex gap-1.5">
        {LABELS.map((label) => {
          const isSelected = ans.selectedLabel === label;
          const studentMarked =
            isSelected || (ans.fillRatios?.[label] ?? 0) >= 0.3;
          const isCorrect = corr?.correctLabel === label;
          return (
            <button
              key={label}
              type="button"
              disabled={readOnly}
              title={
                isCorrect
                  ? `${label} — resposta correta (gabarito)`
                  : studentMarked
                    ? `${label} — alternativa que o aluno marcou`
                    : label
              }
              onClick={() => {
                const newVal = isSelected ? null : label;
                onAnswerChange(ans.questionNumber, newVal);
              }}
              className={`flex h-9 w-9 items-center justify-center rounded-full border-2 text-sm font-bold transition-all ${
                isCorrect && corr
                  ? studentMarked && isUncertain
                    ? 'border-green-700 bg-green-500 text-white ring-4 ring-red-500'
                    : 'border-green-700 bg-green-500 text-white'
                  : studentMarked
                    ? 'border-red-700 bg-red-500 text-white'
                    : 'border-navy-200 text-navy-500 hover:border-teal-400'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>
      {corr && (
        <p className="mt-2 text-xs">
          <span className="font-bold text-green-700">Verde = gabarito ({corr.correctLabel})</span>
          {' · '}
          <span className="font-bold text-red-600">
            Vermelho = aluno marcou (
            {LABELS.filter((l) => ans.selectedLabel === l || (ans.fillRatios?.[l] ?? 0) >= 0.3).join(' + ') || 'nada — em branco'}
            )
          </span>
          {isUncertain && (
            <span className="font-semibold text-red-700">
              {' '}— conta como errada (0 pontos){readOnly ? '.' : '. Toque na alternativa para confirmar o que o aluno marcou.'}
            </span>
          )}
          {ans.status === 'blank' && (
            <span className="font-semibold text-red-700"> — em branco conta como errada (0 pontos).</span>
          )}
        </p>
      )}
      {compact && (
        <button
          type="button"
          onClick={onToggleExpand}
          className="mt-2 text-xs font-semibold text-navy-500 hover:text-teal-700"
        >
          Recolher
        </button>
      )}
    </div>
  );
}

function SummaryStat({ label, value, color, big }: { label: string; value: string | number; color: string; big?: boolean }) {
  return (
    <div className="rounded-lg border border-navy-100 bg-navy-50/50 p-3 text-center">
      <p className="text-xs font-medium text-navy-500">{label}</p>
      <p className={`mt-1 font-bold ${color} ${big ? 'text-base' : 'text-lg'}`}>{value}</p>
    </div>
  );
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <div className={`h-3 w-3 rounded-full ${color}`} />
      <span className="text-navy-600">{label}</span>
    </div>
  );
}
