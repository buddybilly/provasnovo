import { chromium } from 'playwright';
import { writeFileSync, mkdirSync, statSync } from 'fs';
import { join } from 'path';

const URL = process.env.OMR_DIAG_URL || 'http://localhost:4173/omr-diagnostic.html';
const EVIDENCE_DIR = join(process.cwd(), 'omr-evidence');
const TIMEOUT_MS = 120000;

mkdirSync(EVIDENCE_DIR, { recursive: true });

function findChromium() {
  const paths = [
    '/playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell',
  ];
  for (const p of paths) { try { statSync(p); return p; } catch {} }
  return undefined;
}

(async () => {
  console.log('Launching Chromium headless for OMR diagnostic...');
  const execPath = findChromium();
  const browser = await chromium.launch({
    headless: true,
    ...(execPath ? { executablePath: execPath } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--allow-file-access-from-files'],
  });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true })).newPage();
  const consoleLogs = [];
  page.on('console', m => consoleLogs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', e => consoleLogs.push(`[PAGE_ERROR] ${e.message}`));

  console.log(`Navigating to ${URL} ...`);
  await page.goto(URL, { waitUntil: 'load', timeout: 30000 });

  // Wait a moment for scripts to execute
  await page.waitForTimeout(3000);

  // Check if the page loaded correctly
  const statusText = await page.evaluate(() => {
    const s = document.getElementById('status');
    return s ? s.textContent : 'no status element';
  });
  const outputHtml = await page.evaluate(() => {
    const o = document.getElementById('output');
    return o ? o.innerHTML.substring(0, 500) : 'no output element';
  });
  console.log('Status:', statusText);
  console.log('Output HTML (first 500 chars):', outputHtml);
  console.log('Console logs so far:', consoleLogs.length);
  for (const l of consoleLogs) console.log('  ' + l);

  console.log('Waiting for diagnostic completion (timeout: 120s)...');

  try {
    await page.waitForFunction(() => {
      const s = document.getElementById('status');
      return s && (s.classList.contains('ok') || s.classList.contains('err'));
    }, { timeout: TIMEOUT_MS });
    console.log('Diagnostic completed!\n');
  } catch (err) {
    console.error('Diagnostic did not complete within timeout!');
    for (const l of consoleLogs) console.error('  ' + l);
    writeFileSync(join(EVIDENCE_DIR, 'diagnostic-console-logs.txt'), consoleLogs.join('\n'));
    await browser.close();
    process.exit(2);
  }

  // Extract all text content from the output div
  const outputText = await page.evaluate(() => {
    const output = document.getElementById('output');
    if (!output) return 'No output element found';
    const lines = [];
    function walk(node, depth = 0) {
      if (node.nodeType === 3) { // text node
        const t = node.textContent.trim();
        if (t) lines.push(t);
      } else if (node.nodeType === 1) {
        if (node.tagName === 'TABLE') {
          // Extract table as text
          for (const row of node.querySelectorAll('tr')) {
            const cells = Array.from(row.querySelectorAll('th,td')).map(c => c.textContent.trim());
            lines.push(cells.join(' | '));
          }
        } else if (node.tagName === 'PRE') {
          lines.push(node.textContent);
        } else if (node.tagName === 'CANVAS') {
          lines.push(`[CANVAS: ${node.width}x${node.height}]`);
        } else if (node.tagName === 'H2') {
          lines.push('\n## ' + node.textContent);
        } else {
          for (const child of node.childNodes) walk(child, depth + 1);
        }
      }
    }
    walk(output);
    return lines.join('\n');
  });

  console.log('═══════════════════════════════════════════════════════════════════════');
  console.log('  OMR DIAGNOSTIC RESULTS — OdontoProvas IA');
  console.log('═══════════════════════════════════════════════════════════════════════\n');
  console.log(outputText);

  // Save the diagnostic output
  writeFileSync(join(EVIDENCE_DIR, 'diagnostic-output.txt'), outputText);
  writeFileSync(join(EVIDENCE_DIR, 'diagnostic-console-logs.txt'), consoleLogs.join('\n'));

  // Also take a screenshot for visual evidence
  await page.screenshot({ path: join(EVIDENCE_DIR, 'diagnostic-screenshot.png'), fullPage: true });
  console.log(`\nEvidence files written to ${EVIDENCE_DIR}/`);

  await browser.close();
  process.exit(0);
})().catch(err => { console.error('Fatal:', err); process.exit(3); });
