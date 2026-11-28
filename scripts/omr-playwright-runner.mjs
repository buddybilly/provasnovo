import { chromium } from 'playwright';
import { writeFileSync, mkdirSync, statSync } from 'fs';
import { join } from 'path';

const URL = process.env.OMR_TEST_URL || 'http://localhost:4173/omr-test.html';
const EVIDENCE_DIR = join(process.cwd(), 'omr-evidence');
const TIMEOUT_MS = 240000;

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
  const header = '+-----+-----------------------------------------------+--------+----------+';
  const sep    = '+-----+-----------------------------------------------+--------+----------+';
  const lines = [
    '╔═══════════════════════════════════════════════════════════════════════════════╗',
    '║          OMR PIPELINE BROWSER TEST RESULTS — OdontoProvas IA                  ║',
    '╚═══════════════════════════════════════════════════════════════════════════════╝',
    '',
    header,
    '| ID  | Test Name                                     | Status | Duration |',
    sep,
  ];
  for (const r of results) {
    const id = (r.id || '').padEnd(3);
    const name = (r.name || '').padEnd(45).slice(0, 45);
    const status = (r.status || '').padEnd(6);
    const dur = String(r.durationMs + 'ms').padEnd(8);
    lines.push(`| ${id} | ${name} | ${status} | ${dur} |`);
  }
  lines.push(sep);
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

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();

  const consoleLogs = [];
  page.on('console', (msg) => consoleLogs.push(`[${msg.type()}] ${msg.text()}`));
  page.on('pageerror', (err) => consoleLogs.push(`[PAGE_ERROR] ${err.message}`));
  page.on('worker', (worker) => consoleLogs.push(`[WORKER] Worker created: ${worker.url()}`));

  console.log(`Navigating to ${URL} ...`);
  await page.goto(URL, { waitUntil: 'load', timeout: 30000 });

  console.log('Waiting for tests to complete (timeout: 240s)...');
  try {
    await page.waitForFunction(() => window.__testComplete === true, { timeout: TIMEOUT_MS });
    console.log('Tests completed!');
  } catch (err) {
    console.error('Tests did not complete within timeout!');
    for (const l of consoleLogs) console.error('  ' + l);
    const partial = await page.evaluate(() => {
      const results = [];
      document.querySelectorAll('.test').forEach(el => {
        const label = el.querySelector('.label')?.textContent || '';
        const name = el.querySelector('b')?.textContent || '';
        results.push({ status: label.replace(/[\[\]]/g, ''), name });
      });
      return results;
    }).catch(() => []);
    console.log('Partial results:', JSON.stringify(partial, null, 2));
    writeFileSync(join(EVIDENCE_DIR, 'browser-console-logs.txt'), consoleLogs.join('\n'));
    await browser.close();
    process.exit(2);
  }

  const testResults = await page.evaluate(() => window.__testResults);

  console.log();
  console.log(formatTable(testResults.results));
  console.log();
  console.log(`Passed:     ${testResults.passed}`);
  console.log(`Failed:     ${testResults.failed}`);
  console.log(`Skipped:    ${testResults.skipped}`);
  console.log(`Total:      ${testResults.total}`);
  console.log(`Duration:   ${testResults.totalDuration}ms`);
  console.log();

  writeFileSync(join(EVIDENCE_DIR, 'browser-test-results.json'), JSON.stringify(testResults, null, 2));
  writeFileSync(join(EVIDENCE_DIR, 'browser-console-logs.txt'), consoleLogs.join('\n'));
  writeFileSync(join(EVIDENCE_DIR, 'browser-test-summary.txt'),
    formatTable(testResults.results) + '\n\n' +
    `Passed: ${testResults.passed}\nFailed: ${testResults.failed}\nSkipped: ${testResults.skipped}\n` +
    `Total: ${testResults.total}\nDuration: ${testResults.totalDuration}ms\n`);

  for (const r of testResults.results) {
    const icon = r.status === 'PASS' ? '[PASS]' : r.status === 'FAIL' ? '[FAIL]' : '[SKIP]';
    console.log(`  ${icon} ${r.id} ${r.name} (${r.durationMs}ms)`);
    if (r.detail) console.log(`         ${r.detail}`);
  }
  console.log();
  console.log(`Evidence files written to ${EVIDENCE_DIR}/`);

  await browser.close();
  process.exit(testResults.failed > 0 ? 1 : 0);
})().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(3);
});
