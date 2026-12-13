/**
 * Nome manuscrito do aluno no cabeçalho da folha (correção em lote,
 * aprovado pelo Francisco em 2026-12-13).
 *
 * A Gemini lê o nome junto com a conferência das bolhas, mas letra
 * manuscrita erra: o nome NUNCA é gravado sozinho. A tela mostra
 * nome lido + nota, ele confirma ou corrige com um toque, e só então
 * nome+nota são registrados. Nome vazio/ilegível = campo em branco
 * para digitar.
 */

export type StudentNameReading = {
  /** Nome como lido no cabeçalho; '' = campo em branco/ilegível. */
  name: string;
  /** Confiança da leitura, 0–1. */
  confidence: number;
};

export type StudentLike = { id: string; name: string };

/** Limpa o nome vindo da IA: sem quebras, sem espaços duplos, teto de tamanho. */
export function sanitizeStudentName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** Normaliza a leitura de nome da Gemini (resposta pode vir incompleta). */
export function parseStudentNameReading(raw: unknown): StudentNameReading | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as { name?: unknown; confidence?: unknown };
  const name = sanitizeStudentName(obj.name);
  const conf =
    typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
      ? Math.min(1, Math.max(0, obj.confidence))
      : name
        ? 0.5
        : 0;
  return { name, confidence: name ? conf : 0 };
}

/**
 * Precisa da confirmação nome+nota antes de registrar?
 * - Em lote: sempre (é o fluxo nome+nota folha a folha).
 * - Fora do lote: só se um nome foi lido (folha de teste sem nome
 *   continua registrando sozinha, como validado em 2026-12-13).
 */
export function needsNameConfirmation(
  reading: StudentNameReading | null,
  batchMode: boolean,
): boolean {
  if (batchMode) return true;
  return !!reading?.name;
}

function normalizeForMatch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length][b.length];
}

/** Similaridade 0–1 entre o nome lido e um nome cadastrado. */
export function nameSimilarity(read: string, candidate: string): number {
  const a = normalizeForMatch(read);
  const b = normalizeForMatch(candidate);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const dist = levenshtein(a, b);
  const ratio = 1 - dist / Math.max(a.length, b.length);
  // Tokens em comum (nome + sobrenome em qualquer ordem) reforçam.
  const aTokens = new Set(a.split(' '));
  const bTokens = b.split(' ');
  const common = bTokens.filter((t) => aTokens.has(t)).length;
  const tokenRatio = common / Math.max(aTokens.size, bTokens.length);
  return Math.max(ratio, tokenRatio);
}

/**
 * Aluno cadastrado mais próximo do nome lido, para confirmar com um
 * toque. Só sugere com similaridade ≥ 0,6 — sugestão errada em lote
 * custa mais que digitar.
 */
export function suggestStudent<T extends StudentLike>(
  readName: string,
  students: T[],
): { student: T; similarity: number } | null {
  if (!sanitizeStudentName(readName) || students.length === 0) return null;
  let best: { student: T; similarity: number } | null = null;
  for (const student of students) {
    const similarity = nameSimilarity(readName, student.name);
    if (!best || similarity > best.similarity) best = { student, similarity };
  }
  return best && best.similarity >= 0.6 ? best : null;
}

export type NameScoreRow = { name: string; score: number; maxScore?: number | null };

/** CSV nome;nota (ponto e vírgula + vírgula decimal, abre certo no Excel pt-BR). */
export function buildNameScoreCsv(rows: NameScoreRow[]): string {
  const esc = (v: string) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const fmt = (n: number) => n.toFixed(2).replace('.', ',');
  const lines = ['Nome;Nota;Nota máxima'];
  for (const r of rows) {
    lines.push(
      [esc(r.name || '(sem nome)'), fmt(r.score), r.maxScore != null ? fmt(r.maxScore) : ''].join(';'),
    );
  }
  return lines.join('\n');
}

/** Nome gravado em notes como reserva (antes da migração 0009): "Aluno: X". */
export function nameFromNotes(notes: string | null | undefined): string {
  if (!notes) return '';
  const m = notes.match(/^Aluno:\s*(.+)$/m);
  return m ? sanitizeStudentName(m[1]) : '';
}
