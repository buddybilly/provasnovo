import { chromium } from 'playwright';
import { writeFileSync, mkdirSync, statSync } from 'fs';
import { join } from 'path';

const URL = process.env.OMR_TEST_URL || 'http://localhost:4173/omr-test.html';
const EVIDENCE_DIR = join(process.cwd(), 'omr-evidence');
const TIMEOUT_MS = 600000;

mkdirSync(EVIDENCE_DIR, { recursive: true });

function findChromium() {
  const paths = [
    '/playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell',
    '/playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell',
  ];
  for (const p of paths) { try { statSync(p); return p; } catch {} }
  return undefined;
}

function formatTable(results) {
  const h = '+-----+-----------------------------------------------+--------+----------+';
  const s = h;
  const lines = [
    '╔═══════════════════════════════════════════════════════════════════════════════╗',
    '║     OMR PIPELINE BROWSER TEST RESULTS — OdontoProvas IA (Precision Fix)       ║',
    '╚═══════════════════════════════════════════════════════════════════════════════╝',
    '', h, '| ID  | Test Name                                     | Status | Duration |', s,
  ];
  for (const r of results) {
    lines.push(`| ${(r.id||'').padEnd(3)} | ${(r.name||'').padEnd(45).slice(0,45)} | ${(r.status||'').padEnd(6)} | ${String(r.durationMs+'ms').padEnd(8)} |`);
  }
  lines.push(s);
  return lines.join('\n');
}

(async () => {
  console.log('Launching Chromium headless...');
  const execPath = findChromium();
  const browser = await chromium.launch({
    headless: true,
    ...(execPath ? { executablePath: execPath } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--allow-file-access-from-files'],
  });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const consoleLogs = [];
  page.on('console', m => consoleLogs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', e => consoleLogs.push(`[PAGE_ERROR] ${e.message}`));
  page.on('worker', w => consoleLogs.push(`[WORKER] ${w.url()}`));

  console.log(`Navigating to ${URL} ...`);
  await page.goto(URL, { waitUntil: 'load', timeout: 30000 });
  console.log(`Waiting for tests (timeout: ${TIMEOUT_MS / 1000}s)...`);

  let testsDone = false;
  const pollInterval = 5000;
  const pollCount = Math.ceil(TIMEOUT_MS / pollInterval);
  for (let i = 0; i < pollCount; i++) {
    await page.waitForTimeout(pollInterval);
    testsDone = await page.evaluate(() => window.__testComplete === true);
    if (testsDone) break;
  }

  if (!testsDone) {
    console.error('Tests did not complete within timeout!');
    for (const l of consoleLogs) console.error('  ' + l);
    writeFileSync(join(EVIDENCE_DIR, 'browser-console-logs.txt'), consoleLogs.join('\n'));
    await browser.close();
    process.exit(2);
  }

  console.log('Tests completed!\n');
  const tr = await page.evaluate(() => window.__testResults);
  console.log(formatTable(tr.results));
  console.log(`\nPassed: ${tr.passed}  Failed: ${tr.failed}  Skipped: ${tr.skipped}  Total: ${tr.total}  Duration: ${tr.totalDuration}ms\n`);

  // Print per-test logs for ALL tests (diagnostic)
  for (const r of tr.results) {
    const icon = r.status === 'PASS' ? '[PASS]' : r.status === 'FAIL' ? '[FAIL]' : '[SKIP]';
    console.log(`  ${icon} ${r.id} ${r.name} (${r.durationMs}ms)`);
    if (r.detail) console.log(`         ${r.detail}`);
    if (r.logs && r.logs.length) {
      for (const l of r.logs) console.log(`         LOG: ${l}`);
    }
  }

  writeFileSync(join(EVIDENCE_DIR, 'browser-test-results.json'), JSON.stringify(tr, null, 2));
  writeFileSync(join(EVIDENCE_DIR, 'browser-console-logs.txt'), consoleLogs.join('\n'));
  writeFileSync(join(EVIDENCE_DIR, 'browser-test-summary.txt'),
    formatTable(tr.results) + '\n\n' +
    `Passed: ${tr.passed}\nFailed: ${tr.failed}\nSkipped: ${tr.skipped}\nTotal: ${tr.total}\nDuration: ${tr.totalDuration}ms\n`);

  console.log(`\nEvidence files written to ${EVIDENCE_DIR}/`);
  await browser.close();
  process.exit(tr.failed > 0 ? 1 : 0);
})().catch(err => { console.error('Fatal:', err); process.exit(3); });
