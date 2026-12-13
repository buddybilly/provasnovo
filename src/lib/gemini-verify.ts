/**
 * Conferência Gemini — segunda leitura independente da folha de respostas
 * (decisão do Francisco em 2026-12-13: "VAMOS INCLUIR A GEMINI").
 *
 * Fluxo: depois da leitura OMR (automática ao vivo ou foto enviada) e
 * ANTES de registrar sozinho, a imagem reduzida da folha vai para a edge
 * function `verify-reading`, que pede ao Gemini visão uma leitura
 * independente das bolhas (a leitura do OMR NÃO vai no prompt, para não
 * enviesar) e devolve a leitura da IA + concordância por questão.
 *
 * - Concordou em tudo → registra e mostra o selo "Conferido pela Gemini ✓".
 * - Discordou em qualquer questão → NÃO registra sozinho; abre a revisão
 *   com as discordantes destacadas (OMR leu X, Gemini leu Y) e o
 *   professor decide.
 * - Gemini indisponível (sem internet, timeout, função não implantada) →
 *   a correção NÃO trava: segue só com o OMR e avisa
 *   "Conferência Gemini indisponível".
 *
 * Privacidade/custo: só a imagem reduzida da folha (lado maior ≤1280px,
 * JPEG) e a lista de questões; nenhum dado do aluno além do que já está
 * impresso/escrito na própria folha. A chave GEMINI_API_KEY fica no
 * servidor (secret da edge function), nunca no frontend.
 */

import { supabase } from '@/lib/supabase';
import type { OmrAnswer } from '@/lib/omr-processor';
import { parseStudentNameReading, type StudentNameReading } from '@/lib/student-name';

export type { StudentNameReading };

export type GeminiQuestionReading = {
  questionNumber: number;
  /** Letras que a Gemini viu marcadas (preenchida, X ou dupla); [] = branco. */
  marked: string[];
};

export type GeminiDiscordance = {
  questionNumber: number;
  /** O que o OMR leu (ex.: "A", "em branco", "A + C (dupla)"). */
  omrText: string;
  /** O que a Gemini leu (ex.: "B", "em branco"). */
  geminiText: string;
};

export type GeminiCheck =
  | { status: 'agree'; model: string | null; studentName?: StudentNameReading | null }
  | { status: 'disagree'; model: string | null; discordances: GeminiDiscordance[]; studentName?: StudentNameReading | null }
  | { status: 'unavailable'; reason: string };

const LABELS = ['A', 'B', 'C', 'D', 'E'];

/** Letras marcadas segundo o OMR, derivadas do status + fillRatios. */
export function omrMarkedLabels(ans: OmrAnswer): string[] {
  if (ans.status === 'blank') return [];
  if (ans.status === 'double') {
    return LABELS.filter((l) => (ans.fillRatios?.[l] ?? 0) >= 0.35);
  }
  return ans.selectedLabel ? [ans.selectedLabel] : [];
}

export function markedText(marked: string[], status?: OmrAnswer['status']): string {
  if (marked.length === 0) return 'em branco';
  const base = marked.join(' + ');
  if (status === 'double') return `${base} (dupla)`;
  if (status === 'doubtful') return `${base} (rasurada/duvidosa)`;
  return base;
}

/**
 * Compara a leitura do OMR com a leitura independente da Gemini.
 * Concordância = mesmo conjunto de letras marcadas por questão.
 * Questão que a Gemini não devolveu conta como discordância (nunca
 * presume concordância sem leitura).
 */
export function compareReadings(
  omrAnswers: OmrAnswer[],
  geminiReadings: GeminiQuestionReading[],
): GeminiDiscordance[] {
  const byQuestion = new Map(geminiReadings.map((r) => [r.questionNumber, r.marked]));
  const discordances: GeminiDiscordance[] = [];
  for (const ans of omrAnswers) {
    const omr = omrMarkedLabels(ans);
    const gemini = byQuestion.get(ans.questionNumber);
    if (!gemini) {
      discordances.push({
        questionNumber: ans.questionNumber,
        omrText: markedText(omr, ans.status),
        geminiText: 'não leu esta questão',
      });
      continue;
    }
    const same =
      omr.length === gemini.length && omr.every((l) => gemini.includes(l));
    if (!same) {
      discordances.push({
        questionNumber: ans.questionNumber,
        omrText: markedText(omr, ans.status),
        geminiText: markedText(gemini),
      });
    }
  }
  return discordances;
}

// Cliente espera MAIS que o teto do servidor (24s na edge function):
// antes eram 15s aqui contra 18s lá, então o cliente desistia antes de
// a função terminar os modelos de reserva — "indisponível" garantido
// sempre que a Gemini demorava (2026-12-13 10:48).
const VERIFY_TIMEOUT_MS = 28000;

/** Motivo legível da indisponibilidade, distinguindo as causas. */
export function geminiUnavailableReason(raw: string): string {
  const msg = raw || '';
  if (/tempo esgotado|timeout|abort/i.test(msg)) {
    return 'a Gemini demorou demais para responder (tempo esgotado)';
  }
  if (/\b429\b|quota|rate|limite/i.test(msg)) {
    return 'limite de uso da Gemini atingido no momento (429)';
  }
  if (/\b401\b|\b403\b|não autenticado|jwt/i.test(msg)) {
    return 'sessão não autenticada para a conferência';
  }
  if (/não configurada/i.test(msg)) {
    return 'chave da Gemini não configurada no servidor';
  }
  if (/resposta vazia|formato|não devolveu/i.test(msg)) {
    return 'a Gemini respondeu sem leitura utilizável';
  }
  if (/failed to fetch|network|load failed/i.test(msg)) {
    return 'sem conexão com o servidor de conferência';
  }
  return msg.slice(0, 160);
}

/**
 * Chama a edge function verify-reading. Nunca lança: qualquer falha
 * (rede, timeout, função ausente, resposta inválida) vira
 * { status: 'unavailable' } para a correção seguir só com o OMR.
 */
export async function verifyWithGemini(
  imageDataUrl: string,
  omrAnswers: OmrAnswer[],
): Promise<GeminiCheck> {
  try {
    const match = imageDataUrl.match(/^data:(image\/[a-zA-Z+.-]+);base64,(.+)$/);
    if (!match) return { status: 'unavailable', reason: 'imagem inválida' };
    const [, mimeType, imageBase64] = match;

    const invoke = supabase.functions.invoke('verify-reading', {
      body: {
        imageBase64,
        mimeType,
        questions: omrAnswers.map((a) => ({
          questionNumber: a.questionNumber,
          omrMarked: omrMarkedLabels(a),
          omrStatus: a.status,
        })),
      },
    });
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('tempo esgotado')), VERIFY_TIMEOUT_MS),
    );
    const { data, error } = await Promise.race([invoke, timeout]);
    if (error) {
      // O invoke resume qualquer non-2xx em "Edge Function returned a
      // non-2xx status code"; o motivo real vem no corpo (error.context).
      let detail = '';
      try {
        const ctx = (error as { context?: Response }).context;
        if (ctx && typeof ctx.clone === 'function') {
          const body = await ctx.clone().json();
          detail = body?.error || body?.message || '';
        }
      } catch {
        /* corpo ilegível: fica a mensagem genérica */
      }
      return {
        status: 'unavailable',
        reason: geminiUnavailableReason(detail || error.message || 'função indisponível'),
      };
    }
    const readings = (data as { readings?: unknown })?.readings;
    if (!Array.isArray(readings)) {
      return { status: 'unavailable', reason: 'resposta inválida da conferência' };
    }
    const parsed: GeminiQuestionReading[] = readings
      .filter(
        (r): r is GeminiQuestionReading =>
          typeof r === 'object' &&
          r !== null &&
          typeof (r as GeminiQuestionReading).questionNumber === 'number' &&
          Array.isArray((r as GeminiQuestionReading).marked),
      )
      .map((r) => ({
        questionNumber: r.questionNumber,
        marked: r.marked.filter((l) => LABELS.includes(l)),
      }));
    if (parsed.length === 0) {
      return { status: 'unavailable', reason: 'a Gemini não devolveu leitura' };
    }
    const model = (data as { model?: string })?.model ?? null;
    // Nome manuscrito do cabeçalho, lido na mesma conferência. Nunca é
    // gravado sozinho: a tela pede confirmação nome+nota (lote).
    const studentName = parseStudentNameReading(
      (data as { studentName?: unknown })?.studentName,
    );
    const discordances = compareReadings(omrAnswers, parsed);
    return discordances.length === 0
      ? { status: 'agree', model, studentName }
      : { status: 'disagree', model, discordances, studentName };
  } catch (err) {
    return {
      status: 'unavailable',
      reason: geminiUnavailableReason(
        err instanceof Error ? err.message : 'erro desconhecido',
      ),
    };
  }
}

/** Reduz um dataURL de imagem para lado maior ≤1280px, JPEG 0.72 (upload menor, bolha legível). */
export async function shrinkDataUrl(dataUrl: string, maxSide = 1280): Promise<string> {
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('imagem inválida'));
      img.src = dataUrl;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    if (scale === 1 && dataUrl.startsWith('data:image/jpeg')) return dataUrl;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return dataUrl;
  }
}

/** Frame da câmera (ImageData) → dataURL JPEG reduzido para a conferência. */
export function imageDataToDataUrl(imageData: ImageData, maxSide = 1280): string | null {
  try {
    const src = document.createElement('canvas');
    src.width = imageData.width;
    src.height = imageData.height;
    const srcCtx = src.getContext('2d');
    if (!srcCtx) return null;
    srcCtx.putImageData(imageData, 0, 0);
    const scale = Math.min(1, maxSide / Math.max(imageData.width, imageData.height));
    if (scale === 1) return src.toDataURL('image/jpeg', 0.72);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(imageData.width * scale));
    canvas.height = Math.max(1, Math.round(imageData.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return null;
  }
}
