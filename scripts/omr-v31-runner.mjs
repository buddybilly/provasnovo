/**
 * omr-v31-runner.mjs — teste exaustivo da folha v3.1 (moldura do quadro).
 * Sobe o vite dev, abre /omr-v31-test.html e imprime a tabela de
 * cenários degradados lidos pelo worker real. Esperado: 15/2/3/0
 * (preenchidas/brancos/duplas/duvidosas) ou rejeição explícita.
 */
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.OMR_TEST_PORT || '5198';

function startVite() {
  return new Promise((resolve, reject) => {
    const proc = spawn(join(ROOT, 'node_modules', '.bin', 'vite'), ['--port', PORT, '--strictPort'], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    const timer = setTimeout(() => reject(new Error('vite não subiu em 60s')), 60000);
    const onData = (d) => {
      if (String(d).includes('Local:')) { clearTimeout(timer); resolve(proc); }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
  });
}

const vite = await startVite();
try {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  page.on('pageerror', (e) => console.log('[PAGE_ERROR]', e.message));
  page.on('console', (m) => console.log('[page]', m.text()));
  await page.goto(`http://localhost:${PORT}/omr-v31-test.html${process.env.ONLY ? '?only=' + process.env.ONLY : ''}`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction(() => window.__testComplete === true, null, { timeout: 300000 });
  const results = await page.evaluate(() => window.__v31Results);
  console.log('\ncenário | preenchidas brancos duplas duvidosas | alinhamento | rejeição');
  let ok = 0;
  for (const r of results) {
    if (r.error) { console.log(`${r.name} | ERRO ${r.error}`); continue; }
    const c = r.counts;
    const perfect = c.filled === 15 && c.blank === 2 && c.double === 3 && c.doubtful === 0;
    const rejected = r.codes.length > 0;
    if (perfect || rejected) ok++;
    console.log(`${r.name} | ${c.filled} ${c.blank} ${c.double} ${c.doubtful} | ${r.alignment ? r.alignment.method + ' q=' + (r.alignment.quality == null ? '-' : Number(r.alignment.quality).toFixed(2)) : '-'} | ${rejected ? r.codes.join(';') : (perfect ? 'OK' : 'LEITURA ERRADA SILENCIOSA')}`);
  }
  console.log(`\n${ok}/${results.length} cenários OK (perfeitos ou rejeitados explicitamente)`);
  await browser.close();
  process.exitCode = ok === results.length ? 0 : 1;
} finally {
  try { process.kill(-vite.pid); } catch { vite.kill(); }
}
