/**
 * Teste do consenso de 3 capturas + cores da imagem anotada (sem rede):
 * transpila src/lib/omr-consensus.ts e src/lib/omr-annotation.ts e
 * exercita concordância, discordância (letra, estado, questão ausente)
 * e a cor do círculo por bolha (certa/errada/rasurada/dupla/branco).
 *
 * Uso: node scripts/test-omr-consensus.mjs
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';

async function loadModule(path, stripImports) {
  let src = readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const line of stripImports) src = src.replace(line, '');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
}

const consensus = await loadModule('../src/lib/omr-consensus.ts', [
  "import type { OmrAnswer } from '@/lib/omr-processor';",
]);
// omr-annotation importa OMR_LAYOUTS (valor): injeta um layout mínimo.
const annotationSrc = readFileSync(new URL('../src/lib/omr-annotation.ts', import.meta.url), 'utf8')
  .replace(
    "import { OMR_LAYOUTS, type OmrSheetVariant } from '@/lib/omr-layout';",
    `const OMR_LAYOUTS = { celular: { padLeftMm: 10, tableTopMm: 40, headerHeightMm: 8, bubbleDiameterMm: 9, bubbleSpacingMm: 12, rowHeightMm: 12, colGapMm: 10, colWidthMm: 80, qNumWidthMm: 10, cols: 2 }, oficial: { padLeftMm: 10, tableTopMm: 40, headerHeightMm: 8, bubbleDiameterMm: 7, bubbleSpacingMm: 10, rowHeightMm: 10, colGapMm: 10, colWidthMm: 80, qNumWidthMm: 10, cols: 2 } };`,
  )
  .replace("import type { CorrectionResult, OmrAnswer } from '@/lib/omr-processor';", '');
const { outputText: annOut } = ts.transpileModule(annotationSrc, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const annotation = await import(
  'data:text/javascript;base64,' + Buffer.from(annOut).toString('base64')
);

const { compareConsensus } = consensus;
const { bubbleAnnotationColor } = annotation;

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
const base = [
  ans(1, 'A'), ans(2, 'B'), ans(3, 'A'), ans(4, 'D'), ans(5, null, 'blank'),
  ans(6, 'A'), ans(7, 'A'), ans(8, 'A'), ans(9, null, 'blank'), ans(10, 'A'),
  ans(11, 'A', 'doubtful'), ans(12, 'A'), ans(13, null, 'blank'), ans(14, 'B'),
  ans(15, 'E', 'doubtful'), ans(16, null, 'blank'), ans(17, 'B', 'doubtful'),
  ans(18, 'C', 'doubtful'), ans(19, 'D', 'doubtful'), ans(20, null, 'blank'),
];
const clone = (list) => list.map((a) => ({ ...a, fillRatios: { ...a.fillRatios } }));

// 1. Três capturas iguais → consenso
let r = compareConsensus([clone(base), clone(base), clone(base)]);
check('consenso total nas 3 capturas', r.status === 'agree' && r.captures === 3);

// 2. Uma captura lê letra diferente → discordância só naquela questão
const diffLetter = clone(base);
diffLetter[1] = ans(2, 'C');
r = compareConsensus([clone(base), clone(base), diffLetter]);
check(
  'discordância de letra destaca Q2',
  r.status === 'disagree' &&
    r.discordances.length === 1 &&
    r.discordances[0].questionNumber === 2 &&
    r.discordances[0].readings.join('|') === 'B|B|C',
  JSON.stringify(r.discordances),
);

// 3. Mesmo letra, estado diferente (preenchida × rasurada) → discordância
const diffStatus = clone(base);
diffStatus[0] = ans(1, 'A', 'doubtful');
r = compareConsensus([clone(base), diffStatus, clone(base)]);
check(
  'discordância de estado destaca Q1',
  r.status === 'disagree' && r.discordances.length === 1 && r.discordances[0].questionNumber === 1,
);

// 4. Branco × marcada → discordância
const diffBlank = clone(base);
diffBlank[4] = ans(5, 'E');
r = compareConsensus([clone(base), clone(base), diffBlank]);
check(
  'branco × marcada destaca Q5',
  r.status === 'disagree' &&
    r.discordances[0].readings.join('|') === 'em branco|em branco|E',
);

// 5. Questão ausente numa captura → discordância (nunca presume)
const missing = clone(base).filter((a) => a.questionNumber !== 20);
r = compareConsensus([clone(base), missing, clone(base)]);
check(
  'questão ausente destaca Q20',
  r.status === 'disagree' && r.discordances[0].readings[1] === 'não lida',
);

// 6. Dupla igual nas três (mesmas letras) → consenso
const double = clone(base);
double[0] = ans(1, 'A', 'double', { A: 0.9, C: 0.8 });
r = compareConsensus([clone(double), clone(double), clone(double)]);
check('dupla idêntica nas 3 capturas concorda', r.status === 'agree');

// 7. Dupla com letras diferentes → discordância
const doubleDiff = clone(double);
doubleDiff[0] = ans(1, 'A', 'double', { A: 0.9, D: 0.8 });
r = compareConsensus([clone(double), clone(double), doubleDiff]);
check('dupla divergente destaca Q1', r.status === 'disagree' && r.discordances[0].questionNumber === 1);

// ── Cores da imagem anotada ──
// Certa: marcou a do gabarito, limpa → verde na marcada
check('certa = verde', bubbleAnnotationColor(ans(1, 'A'), 'A', 'A') === 'green');
check('certa: outra bolha = cinza', bubbleAnnotationColor(ans(1, 'A'), 'B', 'A') === 'gray');
// Errada: vermelho na marcada, verde na do gabarito
check('errada: marcada = vermelho', bubbleAnnotationColor(ans(1, 'B'), 'B', 'A') === 'red');
check('errada: gabarito = verde', bubbleAnnotationColor(ans(1, 'B'), 'A', 'A') === 'green');
// Rasurada na letra certa: vermelho (conta errada)
check('rasurada na certa = vermelho', bubbleAnnotationColor(ans(1, 'A', 'doubtful'), 'A', 'A') === 'red');
// Dupla: vermelho nas duas marcadas
const dbl = ans(1, 'A', 'double', { A: 0.9, C: 0.8 });
check('dupla: marcada 1 = vermelho', bubbleAnnotationColor(dbl, 'A', 'A') === 'red');
check('dupla: marcada 2 = vermelho', bubbleAnnotationColor(dbl, 'C', 'A') === 'red');
// Em branco: vermelho na bolha do gabarito, cinza nas demais
check('branco: gabarito = vermelho', bubbleAnnotationColor(ans(1, null, 'blank'), 'A', 'A') === 'red');
check('branco: outra = cinza', bubbleAnnotationColor(ans(1, null, 'blank'), 'B', 'A') === 'gray');

console.log(failures === 0 ? '\nTodos os testes passaram.' : `\n${failures} teste(s) falharam.`);
process.exit(failures === 0 ? 0 : 1);
