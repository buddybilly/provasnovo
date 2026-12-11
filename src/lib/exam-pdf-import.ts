import type { GeneratedQuestion } from '@/types/database';

/**
 * Importação de questões de PDF — dois arquivos:
 * - PDF da prova: questões objetivas e discursivas ("QUESTÃO 01 — 250 pontos",
 *   alternativas " A) ...", subitens " a) ... (400 pontos)").
 * - PDF do gabarito: "01 · E <texto>. <comentário>" para as objetivas e
 *   "Questão 1 · ... · 800 pontos" + "a) 400 pontos. <resposta>" para as
 *   discursivas.
 *
 * A leitura é determinística (regex sobre o texto extraído), sem IA: o
 * gabarito vem do arquivo e é conferido na tela de revisão antes de salvar.
 * Tudo é extraído no navegador; nada é enviado a servidores.
 */

export type ParsedObjective = {
  number: number;
  score: number;
  content: string;
  alternatives: { label: string; text: string }[];
};

export type ParsedDiscursive = {
  number: number;
  score: number;
  content: string;
  subItems: { letter: string; points: number; text: string }[];
};

export type ParsedExam = {
  objectives: ParsedObjective[];
  discursivas: ParsedDiscursive[];
  warnings: string[];
};

export type ParsedGabarito = {
  objectiveAnswers: Map<number, { label: string; text: string }>;
  discursiveAnswers: Map<
    number,
    { expected: string; criteria: string; subPoints: { letter: string; points: number }[] }
  >;
  warnings: string[];
};

export type ImportedResult = {
  questions: GeneratedQuestion[];
  warnings: string[];
};

const QUESTION_HEADER = /^QUESTÃO\s+(\d{1,2})\s*[—–-]\s*([\d.,]+)\s*pontos/i;
const ALTERNATIVE = /^\s*([A-E])\)\s+(.*)$/;
const SUB_ITEM = /^\s*([a-z])\)\s+(.*)$/;
const SECTION_OBJECTIVE = /questões\s+objetivas/i;
const SECTION_DISCURSIVE = /questões\s+dissertativas|questões\s+discursivas/i;
const PAGE_NUMBER = /^\d+\s*\/\s*\d+$/;
const EXAM_HEADER = /^EXAME\s+ANHANGUERA/i;
const NAME_LINE = /^Nome\s*:/i;
const GABARITO_OBJECTIVE = /^(\d{1,2})\s*[·•\-–]\s*([A-E])\b\s*(.*)$/;
const GABARITO_DISCURSIVE = /^Questão\s+(\d+)\s*[·•\-–]/i;
const GABARITO_SUB = /^([a-z])\)\s*([\d.,]+)\s*pontos\.?\s*(.*)$/i;
const REFERENCES_HEADER = /^Referências/i;

export function parsePtBrNumber(raw: string): number {
  const cleaned = raw.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function isIgnorableLine(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (PAGE_NUMBER.test(t)) return true;
  if (EXAM_HEADER.test(t)) return true;
  if (NAME_LINE.test(t)) return true;
  return false;
}

/**
 * Extrai o texto de um PDF preservando a estrutura de linhas: os itens do
 * pdfjs são agrupados pela coordenada Y (linhas) e ordenados por X dentro da
 * linha. Diferente de extractTextFromFile (que junta tudo com espaços), aqui
 * as quebras de linha são essenciais para o parser.
 */
export async function extractPdfLines(arrayBuffer: ArrayBuffer): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist');
  const pdfjsLib = pdfjs as unknown as {
    getDocument: (args: { data: ArrayBuffer }) => {
      promise: Promise<{
        numPages: number;
        getPage: (n: number) => Promise<{
          getTextContent: () => Promise<{
            items: { str?: string; transform?: number[] }[];
          }>;
        }>;
      }>;
    };
    GlobalWorkerOptions: { workerSrc: string };
    version: string;
  };
  pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const lines: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    // Agrupa os itens por linha (Y) com tolerância de 3pt; dentro da linha,
    // ordena por X. O Y do PDF cresce para cima, então as linhas são
    // ordenadas do maior Y para o menor.
    type Row = { y: number; items: { x: number; str: string }[] };
    const rows: Row[] = [];
    for (const item of content.items) {
      const str = (item.str ?? '').trim();
      if (!str) continue;
      const t = item.transform ?? [1, 0, 0, 1, 0, 0];
      const x = t[4];
      const y = t[5];
      let row = rows.find((r) => Math.abs(r.y - y) <= 3);
      if (!row) {
        row = { y, items: [] };
        rows.push(row);
      }
      row.items.push({ x, str });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      // O pdfjs separa a pontuação em itens próprios ("inferior" + ",");
      // junta sem espaço antes de , . ; : ! ?
      lines.push(
        row.items
          .map((it) => it.str)
          .join(' ')
          .replace(/[ \t]+/g, ' ')
          .replace(/ ([,.;:!?])/g, '$1')
          .trim(),
      );
    }
  }
  return lines;
}

/** Lê as questões do PDF da prova. */
export function parseExamLines(lines: string[]): ParsedExam {
  const objectives: ParsedObjective[] = [];
  const discursivas: ParsedDiscursive[] = [];
  const warnings: string[] = [];
  let section: 'objetiva' | 'discursiva' | null = null;

  type Current =
    | { kind: 'objetiva'; q: ParsedObjective; lastAlt: string | null }
    | { kind: 'discursiva'; q: ParsedDiscursive; lastSub: string | null }
    | null;
  let current: Current = null;

  const finishCurrent = () => {
    if (!current) return;
    if (current.kind === 'objetiva') {
      const q = current.q;
      q.content = q.content.trim();
      q.alternatives = q.alternatives.map((a) => ({ ...a, text: a.text.trim() }));
      if (q.alternatives.length === 0) {
        warnings.push(`Questão ${q.number}: nenhuma alternativa encontrada.`);
      } else if (q.alternatives.length < 5) {
        warnings.push(`Questão ${q.number}: só ${q.alternatives.length} alternativa(s) encontrada(s).`);
      }
      objectives.push(q);
    } else {
      const q = current.q;
      // O conteúdo da discursiva inclui os subitens (a, b, c...), como na
      // prova impressa — sem eles o enunciado fica incompleto. Os pontos de
      // cada subitem são extraídos do texto já juntado, porque o "(400
      // pontos)" pode vir quebrado em duas linhas no PDF.
      const parts = [q.content.trim()];
      for (const s of q.subItems) {
        const fullText = s.text.trim();
        const pointsMatch = fullText.match(/\(([\d.,]+)\s*pontos\)/i);
        s.points = pointsMatch ? parsePtBrNumber(pointsMatch[1]) : s.points;
        s.text = fullText;
        parts.push(`${s.letter}) ${fullText}`);
      }
      q.content = parts.filter(Boolean).join('\n');
      discursivas.push(q);
    }
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (isIgnorableLine(line)) continue;
    if (SECTION_OBJECTIVE.test(line)) {
      finishCurrent();
      section = 'objetiva';
      continue;
    }
    if (SECTION_DISCURSIVE.test(line)) {
      finishCurrent();
      section = 'discursiva';
      continue;
    }
    const header = line.match(QUESTION_HEADER);
    if (header) {
      finishCurrent();
      const number = parseInt(header[1], 10);
      const score = parsePtBrNumber(header[2]);
      if (section === 'discursiva') {
        current = {
          kind: 'discursiva',
          q: { number, score, content: '', subItems: [] },
          lastSub: null,
        };
      } else {
        current = {
          kind: 'objetiva',
          q: { number, score, content: '', alternatives: [] },
          lastAlt: null,
        };
      }
      continue;
    }
    if (!current) continue;

    // `current` é reatribuído pelo fechamento finishCurrent, então o TS
    // perde o refinamento do tipo — captura numa const para o resto da volta.
    const cur = current;
    if (cur.kind === 'objetiva') {
      const alt = line.match(ALTERNATIVE);
      if (alt) {
        cur.q.alternatives.push({ label: alt[1], text: alt[2] });
        cur.lastAlt = alt[1];
      } else if (cur.lastAlt) {
        const target = cur.q.alternatives.find((a) => a.label === cur.lastAlt);
        if (target) target.text += ` ${line}`;
      } else {
        cur.q.content += (cur.q.content ? ' ' : '') + line;
      }
    } else {
      const sub = line.match(SUB_ITEM);
      if (sub) {
        const pointsMatch = sub[2].match(/\(([\d.,]+)\s*pontos\)/i);
        cur.q.subItems.push({
          letter: sub[1],
          points: pointsMatch ? parsePtBrNumber(pointsMatch[1]) : 0,
          text: sub[2],
        });
        cur.lastSub = sub[1];
      } else if (cur.lastSub) {
        const target = cur.q.subItems.find((s) => s.letter === cur.lastSub);
        if (target) target.text += ` ${line}`;
      } else {
        cur.q.content += (cur.q.content ? ' ' : '') + line;
      }
    }
  }
  finishCurrent();

  if (objectives.length === 0 && discursivas.length === 0) {
    warnings.push('Nenhuma questão encontrada no PDF da prova. Verifique se o arquivo segue o modelo (QUESTÃO NN — NNN pontos).');
  }
  return { objectives, discursivas, warnings };
}

/** Lê as respostas do PDF do gabarito. */
export function parseGabaritoLines(lines: string[]): ParsedGabarito {
  const objectiveAnswers = new Map<number, { label: string; text: string }>();
  const discursiveAnswers = new Map<
    number,
    { expected: string; criteria: string; subPoints: { letter: string; points: number }[] }
  >();
  const warnings: string[] = [];

  type CurrentDisc = {
    number: number;
    subs: { letter: string; points: number; text: string }[];
    partial: string[];
    freeText: string[];
    lastSub: string | null;
  };
  let currentObj: number | null = null;
  let currentDisc: CurrentDisc | null = null;
  let inReferences = false;

  const finishDisc = () => {
    if (!currentDisc) return;
    // Resposta esperada: os subitens (a, b, c...) ou, quando a questão não
    // tem subitens, o texto livre ("Resposta esperada: ...").
    const expected =
      currentDisc.subs.length > 0
        ? currentDisc.subs.map((s) => `${s.letter}) ${s.text.trim()}`).join('\n')
        : currentDisc.freeText.join(' ').trim();
    // Critérios: só as notas de crédito parcial/correção; os pontos por
    // subitem entram depois, a partir da prova (buildImportedQuestions).
    const criteria = [...currentDisc.partial.map((p) => p.trim())]
      .filter(Boolean)
      .join('\n');
    discursiveAnswers.set(currentDisc.number, {
      expected,
      criteria,
      subPoints: currentDisc.subs.map((s) => ({ letter: s.letter, points: s.points })),
    });
    currentDisc = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (isIgnorableLine(line)) continue;
    // O gabarito tem uma seção "Referências" em cada página; ela termina na
    // próxima seção ("Gabarito comentado") ou num novo item de resposta.
    if (/^Gabarito comentado/i.test(line)) {
      inReferences = false;
      continue;
    }
    const discHeader = line.match(GABARITO_DISCURSIVE);
    const objEntry = line.match(GABARITO_OBJECTIVE);
    if (discHeader || objEntry) inReferences = false;
    if (REFERENCES_HEADER.test(line)) {
      finishDisc();
      currentObj = null;
      inReferences = true;
      continue;
    }
    if (inReferences) continue;
    if (SECTION_OBJECTIVE.test(line) || SECTION_DISCURSIVE.test(line)) continue;

    if (discHeader) {
      finishDisc();
      currentObj = null;
      currentDisc = { number: parseInt(discHeader[1], 10), subs: [], partial: [], freeText: [], lastSub: null };
      continue;
    }
    if (objEntry && !currentDisc) {
      const number = parseInt(objEntry[1], 10);
      objectiveAnswers.set(number, { label: objEntry[2], text: objEntry[3].trim() });
      currentObj = number;
      continue;
    }
    if (currentDisc) {
      // Mesmo motivo do `cur` acima: captura numa const para o TS refinar.
      const disc = currentDisc;
      const sub = line.match(GABARITO_SUB);
      if (sub) {
        disc.subs.push({
          letter: sub[1],
          points: parsePtBrNumber(sub[2]),
          text: sub[3],
        });
        disc.lastSub = sub[1];
        continue;
      }
      if (/^Crédito parcial:/i.test(line) || /^Correção:/i.test(line)) {
        disc.partial.push(line);
        disc.lastSub = null;
        continue;
      }
      if (disc.lastSub) {
        const target = disc.subs.find((s) => s.letter === disc.lastSub);
        if (target) {
          target.text += ` ${line}`;
          continue;
        }
      }
      if (disc.partial.length > 0) {
        const last = disc.partial[disc.partial.length - 1];
        disc.partial[disc.partial.length - 1] = `${last} ${line}`;
        continue;
      }
      // Texto solto dentro da resposta discursiva: continuação do último
      // subitem, ou texto livre quando a questão não tem subitens
      // ("Resposta esperada: ...").
      if (disc.subs.length > 0) {
        const target = disc.subs[disc.subs.length - 1];
        target.text += ` ${line}`;
      } else {
        disc.freeText.push(line);
      }
      continue;
    }
    if (currentObj !== null) {
      const entry = objectiveAnswers.get(currentObj);
      if (entry) entry.text += ` ${line}`;
    }
  }
  finishDisc();

  if (objectiveAnswers.size === 0 && discursiveAnswers.size === 0) {
    warnings.push('Nenhuma resposta encontrada no PDF do gabarito. Verifique se o arquivo segue o modelo (NN · X ...).');
  }
  return { objectiveAnswers, discursiveAnswers, warnings };
}

/** Junta prova + gabarito em questões prontas para salvar (GeneratedQuestion). */
export function buildImportedQuestions(
  exam: ParsedExam,
  gabarito: ParsedGabarito,
  startIndex: number,
): ImportedResult {
  const questions: GeneratedQuestion[] = [];
  const warnings: string[] = [...exam.warnings, ...gabarito.warnings];
  let index = startIndex;

  for (const obj of exam.objectives) {
    const answer = gabarito.objectiveAnswers.get(obj.number);
    if (!answer) {
      warnings.push(`Questão ${obj.number} (objetiva): sem resposta no gabarito — confira e marque a correta na revisão.`);
    }
    const correctLabel = answer?.label ?? null;
    questions.push({
      index: index++,
      type: 'objetiva',
      content: obj.content,
      alternatives: obj.alternatives.map((a) => ({
        label: a.label,
        text: a.text,
        is_correct: correctLabel !== null && a.label === correctLabel,
      })),
      justification: answer?.text ?? '',
      difficulty: 'intermediaria',
      score: String(obj.score),
      source: 'importado-pdf',
    });
  }

  for (const disc of exam.discursivas) {
    const answer = gabarito.discursiveAnswers.get(disc.number);
    if (!answer) {
      warnings.push(`Questão ${disc.number} (discursiva): sem resposta no gabarito — preencha a resposta esperada na revisão.`);
    }
    const subPointsText = disc.subItems
      .map((s) => `${s.letter}) ${s.points} pontos`)
      .join('; ');
    questions.push({
      index: index++,
      type: 'discursiva',
      content: disc.content,
      expected_answer: answer?.expected ?? '',
      correction_criteria: [subPointsText, answer?.criteria ?? ''].filter(Boolean).join('\n'),
      difficulty: 'intermediaria',
      score: String(disc.score),
      source: 'importado-pdf',
    });
  }

  return { questions, warnings };
}
