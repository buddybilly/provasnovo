/**
 * Consenso de 3 capturas na leitura ao vivo (decisão do Francisco em
 * 2026-12-13: maior rigidez na correção).
 *
 * A leitura ao vivo captura 3 frames distintos da mesma folha e lê os
 * três. Só aceita automaticamente se as três leituras concordarem
 * questão a questão (mesmas letras marcadas E mesmo estado:
 * preenchida/branco/dupla/rasurada). Discordância em qualquer questão
 * → revisão destacando as divergentes; nunca registra sozinho.
 *
 * Na foto enviada o consenso não se aplica (foto única) — a conferência
 * Gemini continua sendo a segunda leitura nesse fluxo.
 */

import type { OmrAnswer } from '@/lib/omr-processor';

export type ConsensusDiscordance = {
  questionNumber: number;
  /** O que cada captura leu, na ordem (ex.: ["A", "A", "em branco"]). */
  readings: string[];
};

export type ConsensusCheck =
  | { status: 'agree'; captures: number }
  | { status: 'disagree'; captures: number; discordances: ConsensusDiscordance[] };

const LABELS = ['A', 'B', 'C', 'D', 'E'];

/** Letras marcadas segundo uma leitura (mesma regra da conferência Gemini). */
export function consensusMarkedLabels(ans: OmrAnswer): string[] {
  if (ans.status === 'blank') return [];
  if (ans.status === 'double') {
    return LABELS.filter((l) => (ans.fillRatios?.[l] ?? 0) >= 0.35);
  }
  return ans.selectedLabel ? [ans.selectedLabel] : [];
}

export function consensusReadingText(ans: OmrAnswer | undefined): string {
  if (!ans) return 'não lida';
  const marked = consensusMarkedLabels(ans);
  if (marked.length === 0) return 'em branco';
  const base = marked.join(' + ');
  if (ans.status === 'double') return `${base} (dupla)`;
  if (ans.status === 'doubtful') return `${base} (rasurada/duvidosa)`;
  return base;
}

/**
 * Compara N leituras da mesma folha questão a questão. Concordância =
 * mesmo conjunto de letras marcadas e mesmo estado em todas as capturas.
 * Questão ausente numa leitura conta como discordância (nunca presume).
 */
export function compareConsensus(readings: OmrAnswer[][]): ConsensusCheck {
  const captures = readings.length;
  if (captures === 0) return { status: 'agree', captures: 0 };

  const questionNumbers = new Set<number>();
  for (const reading of readings) {
    for (const ans of reading) questionNumbers.add(ans.questionNumber);
  }

  const discordances: ConsensusDiscordance[] = [];
  for (const q of [...questionNumbers].sort((a, b) => a - b)) {
    const perCapture = readings.map((r) => r.find((a) => a.questionNumber === q));
    const signatures = perCapture.map((ans) =>
      ans ? `${ans.status}:${consensusMarkedLabels(ans).join('+')}` : 'missing',
    );
    if (new Set(signatures).size > 1) {
      discordances.push({
        questionNumber: q,
        readings: perCapture.map(consensusReadingText),
      });
    }
  }

  return discordances.length === 0
    ? { status: 'agree', captures }
    : { status: 'disagree', captures, discordances };
}
