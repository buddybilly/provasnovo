/**
 * Teste do nome manuscrito (sem rede): parse da leitura da Gemini,
 * trava de confirmação nome+nota, sugestão de aluno cadastrado e CSV.
 * Também exercita verifyWithGemini com mock devolvendo studentName.
 *
 * Uso: node scripts/test-student-name.mjs
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const load = (path, replaces = []) => {
  let src = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replaces) src = src.replace(from, to);
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
};

const name = await load('../src/lib/student-name.ts');
const {
  parseStudentNameReading, needsNameConfirmation, suggestStudent,
  buildNameScoreCsv, nameFromNotes, sanitizeStudentName,
} = name;

let failures = 0;
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

// Parse da leitura
check('parse: nome + confiança', (() => {
  const r = parseStudentNameReading({ name: '  Maria   Silva ', confidence: 0.92 });
  return r.name === 'Maria Silva' && r.confidence === 0.92;
})());
check('parse: em branco = nome vazio, confiança 0', (() => {
  const r = parseStudentNameReading({ name: '', confidence: 0.8 });
  return r.name === '' && r.confidence === 0;
})());
check('parse: confiança fora da faixa é limitada',
  parseStudentNameReading({ name: 'Ana', confidence: 7 }).confidence === 1);
check('parse: lixo = null', parseStudentNameReading('Maria') === null);
check('sanitize: não-string = vazio', sanitizeStudentName(42) === '');

// Trava de confirmação: nome nunca grava sozinho
check('trava: lote sempre confirma (mesmo sem nome)',
  needsNameConfirmation(null, true) === true &&
  needsNameConfirmation({ name: '', confidence: 0 }, true) === true);
check('trava: nome lido fora do lote confirma',
  needsNameConfirmation({ name: 'Maria Silva', confidence: 0.9 }, false) === true);
check('trava: folha sem nome fora do lote segue automática',
  needsNameConfirmation({ name: '', confidence: 0 }, false) === false &&
  needsNameConfirmation(null, false) === false);

// Sugestão de aluno cadastrado
const students = [
  { id: '1', name: 'Maria Clara Silva' },
  { id: '2', name: 'João Pedro Santos' },
  { id: '3', name: 'Ana Beatriz Lima' },
];
check('sugestão: nome parecido acha o cadastrado',
  suggestStudent('Maria Silva', students)?.student.id === '1');
check('sugestão: acento/caixa não atrapalham',
  suggestStudent('joao pedro santos', students)?.student.id === '2');
check('sugestão: nome distante não sugere',
  suggestStudent('Carlos Eduardo Rocha', students) === null);
check('sugestão: sem alunos/sem nome = null',
  suggestStudent('Maria Silva', []) === null && suggestStudent('', students) === null);

// CSV nome;nota
const csv = buildNameScoreCsv([
  { name: 'Maria Silva', score: 480, maxScore: 2400 },
  { name: 'João; Santos', score: 300.5, maxScore: 2400 },
  { name: '', score: 0, maxScore: null },
]);
check('csv: cabeçalho + vírgula decimal + escape',
  csv.startsWith('Nome;Nota;Nota máxima\nMaria Silva;480,00;2400,00') &&
  csv.includes('"João; Santos";300,50;2400,00') &&
  csv.includes('(sem nome);0,00;'), csv);

// Reserva em notes (pré-migração 0009)
check('notes: extrai nome da reserva',
  nameFromNotes('Aluno: Maria Silva\nobs') === 'Maria Silva' &&
  nameFromNotes('sem nome aqui') === '');

// verifyWithGemini devolve o nome lido (mock, sem rede)
let invokeImpl = async () => ({ data: null, error: { message: 'sem mock' } });
globalThis.__mockSupabase = { functions: { invoke: (...a) => invokeImpl(...a) } };
const gemini = await load('../src/lib/gemini-verify.ts', [
  ["import { supabase } from '@/lib/supabase';", 'const supabase = globalThis.__mockSupabase;'],
  ["import type { OmrAnswer } from '@/lib/omr-processor';", ''],
  // student-name já testado acima; aqui entra o parse real via data URL seria
  // complexo — injeta as funções reais no lugar do import.
  ["import { parseStudentNameReading, type StudentNameReading } from '@/lib/student-name';",
   `const parseStudentNameReading = ${parseStudentNameReading.toString()};
    const sanitizeStudentName = ${sanitizeStudentName.toString()};`],
]);
const omr = [{ questionNumber: 1, selectedLabel: 'A', status: 'filled', confidence: 0.9, fillRatios: {} }];
invokeImpl = async () => ({
  data: {
    model: 'mock',
    readings: [{ questionNumber: 1, marked: ['A'] }],
    studentName: { name: 'Maria Silva', confidence: 0.88 },
  },
  error: null,
});
let r = await gemini.verifyWithGemini('data:image/jpeg;base64,/9j/4AAQ', omr);
check('verify: agree + nome manuscrito',
  r.status === 'agree' && r.studentName?.name === 'Maria Silva' && r.studentName?.confidence === 0.88);
invokeImpl = async () => ({
  data: { model: 'mock', readings: [{ questionNumber: 1, marked: ['B'] }], studentName: { name: '', confidence: 0 } },
  error: null,
});
r = await gemini.verifyWithGemini('data:image/jpeg;base64,/9j/4AAQ', omr);
check('verify: disagree + nome em branco',
  r.status === 'disagree' && r.studentName?.name === '');

console.log(failures === 0 ? '\nTodos os testes passaram.' : `\n${failures} falha(s).`);
process.exit(failures === 0 ? 0 : 1);
