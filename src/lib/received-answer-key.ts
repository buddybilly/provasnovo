import type { ReceivedQuestion } from '../types/database';

/**
 * Gabarito enviado junto com o material recebido — lido de forma
 * determinística (regex), sem IA, no próprio navegador.
 *
 * Por quê no frontend e não na edge function parse-questions: o cruzamento
 * é por número/ordem e não precisa de modelo — é uma correspondência exata
 * (questão nº N ↔ resposta nº N). Fazer aqui evita outra chamada de IA,
 * funciona com o gabarito vindo de qualquer fonte (texto colado, arquivo
 * separado ou seção embutida no mesmo arquivo das questões) e não exige
 * reimplantar a edge function. A IA continua responsável só por separar as
 * questões do texto; o gabarito enviado tem prioridade sobre o que ela
 * detectou e o professor confere tudo na tela de revisão antes de adicionar.
 *
 * Formatos aceitos (múltipla escolha e discursiva, misturados):
 * - "1-B, 2-D, 3-A" ou "1. B  2. D  3. A" (lista compacta, numa linha só)
 * - "Gabarito: 1. B 2. D 3. A"
 * - uma entrada por linha: "1) B", "1 - B", "1: B", "1 = B", "1. B"
 * - com justificativa: "1 - B - Porque..."
 * - discursiva: "1. <resposta esperada>" (pode ocupar várias linhas, até a
 *   próxima entrada numerada) ou "Questão 1: <resposta esperada>"
 *
 * O cruzamento usa o número da entrada e a ordem das questões lidas: a
 * entrada nº N casa com a Nª questão da lista de revisão. Entradas sem
 * questão correspondente viram aviso visível na revisão — nunca somem em
 * silêncio.
 */

export type ParsedAnswerKey = {
  /** Questão nº → letra correta (A–E) + justificativa, quando houver. */
  objectives: Map<number, { label: string; justification: string }>;
  /** Questão nº → resposta esperada (texto, pode ter várias linhas). */
  discursives: Map<number, string>;
  warnings: string[];
};

/** Linha que é só o cabeçalho do gabarito ("GABARITO", "Respostas:"...). */
const HEADER_ONLY = /^\s*(gabarito|respostas?|gabarito\s+oficial|respostas\s+esperadas)\s*:?\s*$/i;
/** Cabeçalho + conteúdo na mesma linha ("Gabarito: 1. B 2. D"). */
const HEADER_INLINE = /^\s*(gabarito|respostas?)\s*:\s*(.+)$/i;
/** "Questão 1: ..." / "Q1 - ..." */
const NUMBERED_QUESTAO = /^(?:questão|q\.?)\s*(\d{1,2})\s*[-–—:.]\s*(.*)$/i;
/** "1. ..." / "1) ..." / "1 - ..." / "1: ..." / "1 = ..." */
const NUMBERED_ENTRY = /^(\d{1,2})\s*[-–—).:=]\s*(.*)$/;
/** Linha feita só de números, letras A–E e separadores ("1-B, 2-D, 3-A"). */
const COMPACT_LIST = /^[\d\s,.;:()\-–—=A-Ea-e]+$/;
const COMPACT_PAIR = /(\d{1,2})\s*[-–—).:=]?\s*([A-Ea-e])(?![A-Za-zÀ-ú])/g;
/** "Resposta esperada: ..." no começo da resposta discursiva. */
const ANSWER_PREFIX = /^(resposta esperada|resposta|gabarito)\s*:\s*/i;

function stripAnswerPrefix(text: string): string {
  return text.replace(ANSWER_PREFIX, '').trim();
}

/** "B", "B - justificativa", "B. justificativa" → letra + justificativa. */
function parseMcRemainder(rest: string): { label: string; justification: string } | null {
  const m = rest.match(/^([A-Ea-e])(?:\s*[-–—:.]\s*(.+))?$/);
  if (!m) return null;
  return { label: m[1].toUpperCase(), justification: (m[2] ?? '').trim() };
}

/**
 * Lê o texto do gabarito enviado e separa as respostas por número.
 * Não lança erro: quando não identifica nenhuma entrada, devolve os mapas
 * vazios com um aviso explicando o formato esperado.
 */
export function parseAnswerKeyText(rawText: string): ParsedAnswerKey {
  const objectives = new Map<number, { label: string; justification: string }>();
  const discursives = new Map<number, string>();
  const warnings: string[] = [];

  let currentDisc: { number: number; parts: string[] } | null = null;

  const finishDisc = () => {
    if (!currentDisc) return;
    const text = currentDisc.parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!text) {
      warnings.push(`Gabarito da questão ${currentDisc.number} sem resposta — não foi aplicado.`);
    } else if (/^[A-Ea-e]$/.test(text)) {
      // Resposta numa linha só, abaixo do número ("1.\nB").
      objectives.set(currentDisc.number, { label: text.toUpperCase(), justification: '' });
    } else {
      discursives.set(currentDisc.number, text);
    }
    currentDisc = null;
  };

  for (const rawLine of rawText.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    if (HEADER_ONLY.test(line)) continue;
    const headerInline = line.match(HEADER_INLINE);
    if (headerInline) line = headerInline[2].trim();
    if (!line) continue;

    // Lista compacta numa linha só ("1-B, 2-D, 3-A" / "1. B 2. D").
    if (COMPACT_LIST.test(line)) {
      const pairs = [...line.matchAll(COMPACT_PAIR)];
      if (pairs.length >= 2) {
        finishDisc();
        for (const pair of pairs) {
          objectives.set(parseInt(pair[1], 10), { label: pair[2].toUpperCase(), justification: '' });
        }
        continue;
      }
    }

    const numbered = line.match(NUMBERED_QUESTAO) ?? line.match(NUMBERED_ENTRY);
    if (numbered) {
      finishDisc();
      const number = parseInt(numbered[1], 10);
      const rest = (numbered[2] ?? '').trim();
      if (!rest) {
        // Número sozinho na linha: a resposta vem nas linhas seguintes.
        currentDisc = { number, parts: [] };
        continue;
      }
      const mc = parseMcRemainder(rest);
      if (mc) {
        objectives.set(number, mc);
        continue;
      }
      currentDisc = { number, parts: [stripAnswerPrefix(rest)] };
      continue;
    }

    // Linha sem número: continuação da resposta discursiva aberta, ou texto
    // solto sem número para casar (ignorado).
    if (currentDisc) currentDisc.parts.push(line);
  }
  finishDisc();

  if (objectives.size === 0 && discursives.size === 0) {
    warnings.push(
      'Não consegui identificar nenhuma resposta no gabarito enviado. Confira o formato (ex.: "1-B, 2-D, 3-A" ou "1. <resposta esperada>").',
    );
  }
  return { objectives, discursives, warnings };
}

/**
 * Extrai a seção de gabarito embutida no próprio texto das questões (1
 * arquivo com tudo): tudo a partir de uma linha que é só "GABARITO" /
 * "Respostas", ou do conteúdo após "Gabarito:" quando ele traz entradas
 * numeradas. "Gabarito: B" solto após uma questão NÃO é seção — é o
 * marcador daquela questão e fica para a IA. Devolve null quando não há
 * seção de gabarito no texto.
 */
export function extractEmbeddedKeySection(text: string): string | null {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (HEADER_ONLY.test(line)) {
      const rest = lines.slice(i + 1).join('\n').trim();
      return rest ? rest : null;
    }
    const inline = line.match(HEADER_INLINE);
    if (inline) {
      const rest = inline[2].trim();
      if (/\d{1,2}\s*[-–—).:=]/.test(rest)) {
        return [rest, ...lines.slice(i + 1)].join('\n').trim();
      }
    }
  }
  return null;
}

/**
 * Junta dois gabaritos lidos: o primário (campo colado ou arquivo do
 * gabarito — ação explícita do professor) vence em caso de conflito com o
 * secundário (seção embutida no texto das questões). Avisos são unidos
 * sem repetir.
 */
export function mergeAnswerKeys(primary: ParsedAnswerKey, secondary: ParsedAnswerKey): ParsedAnswerKey {
  const objectives = new Map(secondary.objectives);
  for (const [n, v] of primary.objectives) objectives.set(n, v);
  const discursives = new Map(secondary.discursives);
  for (const [n, v] of primary.discursives) discursives.set(n, v);
  const warnings = [...new Set([...primary.warnings, ...secondary.warnings])];
  return { objectives, discursives, warnings };
}

/**
 * Casa cada entrada do gabarito com a questão de mesmo número na lista de
 * revisão (a entrada nº N vai para a Nª questão lida). Objetiva: marca a
 * alternativa correta (o gabarito enviado vence o que a IA detectou no
 * texto). Discursiva: preenche a resposta esperada. Questões com gabarito
 * casado perdem o selo "Sem gabarito" (has_answer_key = true, com
 * answerKeySource 'enviado' para a revisão mostrar a origem). Entradas sem
 * questão correspondente, ou com tipo incompatível (letra para discursiva,
 * texto para objetiva), viram aviso — nunca somem em silêncio.
 */
export function applyAnswerKey(
  questions: ReceivedQuestion[],
  key: ParsedAnswerKey,
): { questions: ReceivedQuestion[]; warnings: string[] } {
  const warnings = [...key.warnings];
  const byIndex = new Map(questions.map((q) => [q.index, q]));
  const used = new Set<number>();

  const next = questions.map((q) => {
    const obj = key.objectives.get(q.index);
    const disc = key.discursives.get(q.index);
    if (obj) {
      used.add(q.index);
      if (q.type !== 'objetiva') {
        warnings.push(
          `Gabarito da questão ${q.index} traz a letra ${obj.label}, mas a questão é discursiva — não foi aplicado.`,
        );
        return q;
      }
      return {
        ...q,
        alternatives: q.alternatives.map((a) => ({ ...a, is_correct: a.label === obj.label })),
        justification: obj.justification || q.justification,
        has_answer_key: true,
        answerKeySource: 'enviado' as const,
      };
    }
    if (disc !== undefined) {
      used.add(q.index);
      if (q.type !== 'discursiva') {
        warnings.push(
          `Gabarito da questão ${q.index} traz uma resposta escrita, mas a questão é objetiva — não foi aplicado.`,
        );
        return q;
      }
      return {
        ...q,
        expected_answer: disc,
        has_answer_key: true,
        answerKeySource: 'enviado' as const,
      };
    }
    return q;
  });

  for (const n of [...key.objectives.keys(), ...key.discursives.keys()]) {
    if (!used.has(n) && !byIndex.has(n)) {
      warnings.push(`Gabarito da questão ${n} sem questão correspondente — não foi aplicado.`);
    }
  }
  return { questions: next, warnings };
}
