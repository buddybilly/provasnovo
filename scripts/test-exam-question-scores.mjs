/**
 * Teste da sincronização de valores por questão (bug 2026-12-13):
 * redistribuir para 6.000 (objetivas 120, discursivas 600) salvava a
 * configuração, mas os vínculos exam_questions.score continuavam
 * 250 e 834/833 — prova/folha/gabarito imprimiam total 6.000 com
 * valores antigos ao lado das questões.
 *
 * Uso: node scripts/test-exam-question-scores.mjs
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function loadModule(path, replacements = []) {
  let src = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const [from, to] of replacements) src = src.replace(from, to);
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
}

// question-order real (só a ordenação importa aqui; supabase vira mock)
const order = await loadModule('../src/lib/question-order.ts', [
  ["import { supabase } from '@/lib/supabase';", 'const supabase = {};'],
]);
globalThis.__sortQuestionsByMethodology = order.sortQuestionsByMethodology;

const mod = await loadModule('../src/lib/exam-question-scores.ts', [
  ["import { supabase } from '@/lib/supabase';", 'const supabase = globalThis.__mockSupabase;'],
  [
    "import { sortQuestionsByMethodology } from '@/lib/question-order';",
    'const sortQuestionsByMethodology = globalThis.__sortQuestionsByMethodology;',
  ],
  ["import type { QuestionItem } from '@/types/database';", ''],
]);
const { mapConfigScoresToLinks, reconcilePrintedScores } = mod;

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

// Exame final fiel: configuração nova 20×120 + 6×600 = 6.000;
// vínculos antigos 20×250 + discursivas 834/834/833×4 (=10.000).
const configItems = [
  ...Array.from({ length: 20 }, (_, i) => ({
    index: i + 1, type: 'objetiva', score: '120', difficulty: 'intermediaria',
  })),
  ...Array.from({ length: 6 }, (_, i) => ({
    index: 21 + i, type: 'discursiva', score: '600', difficulty: 'intermediaria',
  })),
];
const oldDiscursive = [834, 834, 833, 833, 833, 833];
const links = [
  ...Array.from({ length: 20 }, (_, i) => ({
    id: `link-obj-${i + 1}`, question_id: `q-obj-${i + 1}`,
    order_index: i, score: 250, question_type: 'objetiva',
  })),
  ...oldDiscursive.map((score, i) => ({
    id: `link-dis-${i + 1}`, question_id: `q-dis-${i + 1}`,
    order_index: 20 + i, score, question_type: 'discursiva',
  })),
];

// 1. Sincronização ao salvar: vínculos viram 120/600, ordem 0..25
const updates = mapConfigScoresToLinks(configItems, links);
check('sync: 26 vínculos atualizados', updates.length === 26);
check('sync: objetivas viram 120',
  updates.slice(0, 20).every((u) => u.score === 120));
check('sync: discursivas viram 600',
  updates.slice(20).every((u) => u.score === 600));
check('sync: soma fecha 6.000',
  updates.reduce((a, u) => a + u.score, 0) === 6000);
check('sync: ordem metodologia 0..25',
  updates.every((u, i) => u.order_index === i));

// 2. Vínculos fora de ordem (discursiva no meio): mapeia por tipo,
//    preservando a ordem dentro de cada tipo
const shuffled = [links[20], ...links.slice(0, 20), ...links.slice(21)];
const shuffledUpdates = mapConfigScoresToLinks(configItems, shuffled);
check('sync embaralhado: primeira é a discursiva antiga com 600',
  shuffledUpdates[20].question_id === 'q-dis-1' && shuffledUpdates[20].score === 600);
check('sync embaralhado: objetivas mantêm sequência',
  shuffledUpdates.slice(0, 20).every((u, i) => u.question_id === `q-obj-${i + 1}`));

// 3. Impressão ANTES de ressalvar (vínculos antigos, config nova):
//    deriva da configuração — 120/600, sem aviso
const printedQuestions = links.map((l) => ({
  question_type: l.question_type, exam_score: l.score,
}));
const reconciled = reconcilePrintedScores(printedQuestions, configItems, 6000);
check('impressão: deriva da configuração', reconciled.source === 'configuracao');
check('impressão: objetivas 120 ao lado da questão',
  reconciled.scores.slice(0, 20).every((s) => s === 120));
check('impressão: discursivas 600 ao lado da questão',
  reconciled.scores.slice(20).every((s) => s === 600));
check('impressão: sem aviso quando fecha', reconciled.warning === null);

// 4. Sem configuração coerente e vínculos divergentes: aviso explícito
const divergent = reconcilePrintedScores(printedQuestions, null, 6000);
check('impressão divergente: aviso, nunca silêncio',
  typeof divergent.warning === 'string' && divergent.warning.includes('10.000'));

// 5. Fração antiga sem config: converte por bloco somando o bloco
const fractional = [
  ...Array.from({ length: 20 }, () => ({ question_type: 'objetiva', exam_score: 250 })),
  ...Array.from({ length: 6 }, () => ({ question_type: 'discursiva', exam_score: 833.33 })),
];
const converted = reconcilePrintedScores(fractional, null, 10000);
check('fração antiga: discursivas inteiras 834/833 somando 5.000',
  converted.scores.slice(20).join(',') === '834,834,833,833,833,833' &&
  converted.warning === null);

// 6. Mais vínculos que o configurado: erro explícito, nada inventado
let threw = false;
try {
  mapConfigScoresToLinks(configItems, [
    ...links,
    { id: 'extra', question_id: 'q-extra', order_index: 26, score: 120, question_type: 'objetiva' },
  ]);
} catch {
  threw = true;
}
check('sync: vínculo excedente bloqueia com erro', threw);

// 7. Montagem parcial (13 de 20 objetivas): primeiros valores do tipo
const partial = mapConfigScoresToLinks(configItems, links.slice(0, 13));
check('sync parcial: 13 objetivas a 120',
  partial.length === 13 && partial.every((u) => u.score === 120));

console.log(failures === 0 ? '\nTodos os testes passaram.' : `\n${failures} falha(s).`);
process.exit(failures === 0 ? 0 : 1);
