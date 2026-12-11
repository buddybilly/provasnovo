/**
 * omr-variant-runner.mjs — Harness headless do leitor OMR por variante.
 *
 * Sobe o `vite dev` (porta 5199), abre /omr-variant-test.html com o
 * Playwright/Chromium e roda todos os cenários de
 * buildTestScenarios(20, variant) nos dois caminhos de leitura:
 * processador (main thread, OpenCV local) e worker (omr-worker.js).
 *
 * Uso:
 *   node scripts/omr-variant-runner.mjs [--variant oficial|celular|both]
 *                                        [--paths processor|worker|both]
 * Padrão: --variant both --paths both.
 *
 * Saída: tabela por cenário/caminho + resumo; exit 1 se algum cenário falhar.
 */
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.OMR_TEST_PORT || '5199';
const BASE_URL = `http://localhost:${PORT}/omr-variant-test.html`;
const EVIDENCE_DIR = join(ROOT, 'omr-evidence');
const TIMEOUT_MS = 600000;

const args = process.argv.slice(2);
function opt(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const variantArg = opt('--variant', 'both');
const pathsArg = opt('--paths', 'both');
const variants = variantArg === 'both' ? ['oficial', 'celular'] : [variantArg];

mkdirSync(EVIDENCE_DIR, { recursive: true });

function startViteDev() {
  return new Promise((resolve, reject) => {
    // Roda o binário do vite direto (não via npx) e em grupo próprio, para
    // o kill no fim da rodada encerrar o servidor de verdade.
    const proc = spawn(join(ROOT, 'node_modules', '.bin', 'vite'), ['--port', PORT, '--strictPort'], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let ready = false;
    const timer = setTimeout(() => {
      if (!ready) reject(new Error('vite dev não subiu em 60s'));
    }, 60000);
    const onData = (d) => {
      const s = String(d);
      if (!ready && (s.includes('Local:') || s.includes(`localhost:${PORT}`))) {
        ready = true;
        clearTimeout(timer);
        resolve(proc);
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      if (!ready) {
        clearTimeout(timer);
        reject(new Error(`vite dev saiu com código ${code}`));
      }
    });
  });
}

async function runVariant(browser, variant) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const logs = [];
  page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`[PAGE_ERROR] ${e.message}`));

  const url = `${BASE_URL}?variant=${variant}&paths=${pathsArg}`;
  console.log(`\n=== Variante: ${variant} — ${url} ===`);
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });

  const pollInterval = 5000;
  const pollCount = Math.ceil(TIMEOUT_MS / pollInterval);
  let done = false;
  for (let i = 0; i < pollCount; i++) {
    await page.waitForTimeout(pollInterval);
    done = await page.evaluate(() => window.__testComplete === true).catch(() => false);
    if (done) break;
  }
  if (!done) {
    console.log('TIMEOUT aguardando os testes da variante', variant);
    console.log(logs.slice(-30).join('\n'));
    await page.close();
    return { variant, results: [], timeout: true };
  }

  const data = await page.evaluate(() => window.__omrResults);
  await page.close();
  return { variant, results: data?.results ?? [], timeout: false };
}

function printReport(allRuns) {
  let total = 0;
  let passed = 0;
  let failed = 0;
  const failures = [];

  for (const run of allRuns) {
    console.log(`\n┌─ Variante ${run.variant} ${run.timeout ? '(TIMEOUT)' : ''}`);
    for (const r of run.results) {
      for (const [path, p] of Object.entries(r.paths)) {
        total += 1;
        const ok = p.pass === true;
        if (ok) passed += 1;
        else {
          failed += 1;
          failures.push({ variant: run.variant, id: r.id, name: r.name, path, detail: p });
        }
        const mm = Array.isArray(p.mismatches)
          ? p.mismatches.map((m) => `Q${m.qNum} esp=${m.expected} leu=${m.got ?? '—'} (${m.status})`).join('; ')
          : '';
        const extra = p.error ? ` ERRO: ${p.error}` : mm ? ` [${mm}]` : '';
        const qrInfo = p.qr ? ` qr=${String(p.qr).slice(0, 40)}` : '';
        const varInfo = p.sheetVariant ? ` folha=${p.sheetVariant}` : '';
        console.log(
          `│ ${ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(12)} ${path.padEnd(9)} ${String(p.durationMs ?? '?').padStart(6)}ms${varInfo}${qrInfo}${extra}`,
        );
      }
    }
  }

  console.log(`\n════════════════════════════════════════════════════════`);
  console.log(`Total: ${total}  ·  PASS: ${passed}  ·  FAIL: ${failed}`);
  if (failures.length > 0) {
    console.log(`\nFalhas:`);
    for (const f of failures) {
      console.log(` - [${f.variant}] ${f.id} (${f.name}) via ${f.path}: ${JSON.stringify(f.detail)}`);
    }
  }
  return failed === 0;
}

(async () => {
  console.log('Subindo vite dev na porta', PORT, '...');
  const vite = await startViteDev();
  console.log('vite dev no ar.');

  let exitCode = 0;
  try {
    const browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
    const allRuns = [];
    for (const variant of variants) {
      const run = await runVariant(browser, variant);
      allRuns.push(run);
    }
    await browser.close();

    writeFileSync(
      join(EVIDENCE_DIR, `omr-variant-results-${new Date().toISOString().slice(0, 10)}.json`),
      JSON.stringify(allRuns, null, 2),
    );

    const ok = printReport(allRuns);
    exitCode = ok ? 0 : 1;
  } catch (e) {
    console.error('Runner falhou:', e);
    exitCode = 2;
  } finally {
    try {
      process.kill(-vite.pid, 'SIGTERM');
    } catch {
      vite.kill('SIGTERM');
    }
  }
  process.exit(exitCode);
})();
