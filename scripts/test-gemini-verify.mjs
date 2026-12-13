/**
 * Teste da conferência Gemini com mock (sem rede, sem chave):
 * transpila src/lib/gemini-verify.ts trocando o cliente Supabase por um
 * mock controlável e exercita compareReadings + verifyWithGemini nos
 * três desfechos: concorda, discorda e indisponível.
 *
 * Uso: node scripts/test-gemini-verify.mjs
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const src = readFileSync(new URL('../src/lib/gemini-verify.ts', import.meta.url), 'utf8')
  .replace(
    "import { supabase } from '@/lib/supabase';",
    'const supabase = globalThis.__mockSupabase;',
  )
  .replace("import type { OmrAnswer } from '@/lib/omr-processor';", '')
  .replace(
    "import { parseStudentNameReading, type StudentNameReading } from '@/lib/student-name';",
    'const parseStudentNameReading = (raw) => raw && typeof raw === "object" ? { name: typeof raw.name === "string" ? raw.name.trim() : "", confidence: typeof raw.confidence === "number" ? raw.confidence : 0 } : null;',
  );

const { outputText } = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
// O módulo captura `supabase` no import: o mock precisa existir antes,
// delegando para a implementação trocável de cada cenário.
let invokeImpl = async () => ({ data: null, error: { message: 'sem mock' } });
globalThis.__mockSupabase = {
  functions: { invoke: (...args) => invokeImpl(...args) },
};
const mod = await import(
  'data:text/javascript;base64,' + Buffer.from(outputText).toString('base64')
);
const { compareReadings, verifyWithGemini, omrMarkedLabels, geminiUnavailableReason } = mod;

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

const ans = (questionNumber, selectedLabel, status = 'filled', fillRatios = {}) => ({
  questionNumber,
  selectedLabel,
  status,
  confidence: 0.9,
  fillRatios,
});

// Folha de teste exame1: 5 certas, 5 erradas, 5 rasuradas (X), 5 brancos.
const omr = [
  ans(1, 'A'), ans(2, 'B'), ans(3, 'A'), ans(4, 'D'), ans(5, null, 'blank'),
  ans(6, 'A'), ans(7, 'A'), ans(8, 'A'), ans(9, null, 'blank'), ans(10, 'A'),
  ans(11, 'A', 'doubtful'), ans(12, 'A'), ans(13, null, 'blank'), ans(14, 'B'),
  ans(15, 'E', 'doubtful'), ans(16, null, 'blank'), ans(17, 'B', 'doubtful'),
  ans(18, 'C', 'doubtful'), ans(19, 'D', 'doubtful'), ans(20, null, 'blank'),
];
const geminiSame = omr.map((a) => ({
  questionNumber: a.questionNumber,
  marked: omrMarkedLabels(a),
}));

// 1. Concordância total
check('compare: leitura idêntica = 0 discordâncias',
  compareReadings(omr, geminiSame).length === 0);

// 2. Discordância pontual (Q7: OMR A, Gemini C) + branco virando marca (Q5)
const geminiDiff = geminiSame.map((r) =>
  r.questionNumber === 7 ? { ...r, marked: ['C'] }
  : r.questionNumber === 5 ? { ...r, marked: ['B'] }
  : r);
const diffs = compareReadings(omr, geminiDiff);
check('compare: 2 discordâncias detectadas', diffs.length === 2,
  JSON.stringify(diffs));
check('compare: textos OMR x Gemini',
  diffs[0].omrText === 'em branco' && diffs[0].geminiText === 'B' &&
  diffs[1].omrText === 'A' && diffs[1].geminiText === 'C');

// 3. Dupla: OMR double A+C, Gemini [A,C] concorda; Gemini [A] discorda
const doubleAns = [ans(1, null, 'double', { A: 0.95, B: 0.1, C: 0.9, D: 0, E: 0 })];
check('compare: dupla A+C = Gemini [A,C] concorda',
  compareReadings(doubleAns, [{ questionNumber: 1, marked: ['A', 'C'] }]).length === 0);
check('compare: dupla A+C vs Gemini [A] discorda',
  compareReadings(doubleAns, [{ questionNumber: 1, marked: ['A'] }]).length === 1);

// 4. Questão ausente na resposta da Gemini = discordância (nunca presume)
check('compare: questão ausente discorda',
  compareReadings(omr, geminiSame.slice(0, 19)).length === 1);

const img = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const mockInvoke = (impl) => {
  invokeImpl = impl;
};

// 5. verifyWithGemini: concorda
mockInvoke(async () => ({ data: { model: 'mock', readings: geminiSame }, error: null }));
let r = await verifyWithGemini(img, omr);
check('verify: concorda → agree', r.status === 'agree');

// 6. verifyWithGemini: discorda
mockInvoke(async () => ({ data: { model: 'mock', readings: geminiDiff }, error: null }));
r = await verifyWithGemini(img, omr);
check('verify: discorda → disagree com 2 questões',
  r.status === 'disagree' && r.discordances.length === 2);

// 7. verifyWithGemini: função indisponível (erro) → unavailable, não lança
mockInvoke(async () => ({ data: null, error: { message: 'Function not found' } }));
r = await verifyWithGemini(img, omr);
check('verify: erro da função → unavailable', r.status === 'unavailable');

// 8. verifyWithGemini: rede caída (throw) → unavailable
mockInvoke(async () => { throw new Error('Failed to fetch'); });
r = await verifyWithGemini(img, omr);
check('verify: sem rede → unavailable', r.status === 'unavailable');

// 9. verifyWithGemini: resposta inválida → unavailable
mockInvoke(async () => ({ data: { readings: 'lixo' }, error: null }));
r = await verifyWithGemini(img, omr);
check('verify: resposta inválida → unavailable', r.status === 'unavailable');

// 10. OMR não vai enviesar: o corpo enviado leva omrMarked só p/ acordo
// no servidor; a imagem vai reduzida (base64 sem prefixo data:).
let sentBody = null;
mockInvoke(async (_fn, opts) => {
  sentBody = opts.body;
  return { data: { model: 'mock', readings: geminiSame }, error: null };
});
await verifyWithGemini(img, omr);
check('verify: envia imagem base64 + 20 questões',
  sentBody.imageBase64 === '/9j/4AAQSkZJRg==' &&
  sentBody.mimeType === 'image/jpeg' &&
  sentBody.questions.length === 20 &&
  sentBody.questions[10].omrStatus === 'doubtful');

// 11. Motivo real vem do corpo do erro (error.context), não do genérico
mockInvoke(async () => ({
  data: null,
  error: {
    message: 'Edge Function returned a non-2xx status code',
    context: { clone: () => ({ json: async () => ({ error: 'timeout no modelo gemini-3.8-flash' }) }) },
  },
}));
r = await verifyWithGemini(img, omr);
check('verify: timeout distinguido no motivo',
  r.status === 'unavailable' && /tempo esgotado/.test(r.reason), r.reason);

// 12. 429/quota distinguido de timeout
mockInvoke(async () => ({
  data: null,
  error: {
    message: 'Edge Function returned a non-2xx status code',
    context: { clone: () => ({ json: async () => ({ error: 'Gemini API error 429: quota' }) }) },
  },
}));
r = await verifyWithGemini(img, omr);
check('verify: 429 distinguido no motivo',
  r.status === 'unavailable' && /limite de uso/.test(r.reason), r.reason);

check('reason: JWT/sessão', /não autenticada/.test(geminiUnavailableReason('Usuário não autenticado')));
check('reason: sem rede', /sem conexão/.test(geminiUnavailableReason('Failed to fetch')));

console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} FALHA(S)`);
process.exit(failures === 0 ? 0 : 1);
