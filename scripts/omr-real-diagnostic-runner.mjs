import { chromium } from 'playwright';
import { writeFileSync, mkdirSync, statSync } from 'fs';
import { join } from 'path';

const URL = process.env.OMR_DIAG_URL || 'http://localhost:4173/omr-real-diagnostic.html';
const EVIDENCE_DIR = join(process.cwd(), 'omr-evidence');
const TEST_IMAGE = process.env.OMR_TEST_IMAGE || '/tmp/test-card.png';

mkdirSync(EVIDENCE_DIR, { recursive: true });

function findChromium() {
  const paths = [
    '/playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell',
  ];
  for (const p of paths) { try { statSync(p); return p; } catch {} }
  return undefined;
}

(async () => {
  console.log('Launching Chromium headless for real-photo diagnostic...');
  const execPath = findChromium();
  const browser = await chromium.launch({
    headless: true,
    ...(execPath ? { executablePath: execPath } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--allow-file-access-from-files'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true });
  const page = await ctx.newPage();
  const consoleLogs = [];
  page.on('console', m => consoleLogs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', e => consoleLogs.push(`[PAGE_ERROR] ${e.message}`));

  console.log(`Navigating to ${URL} ...`);
  await page.goto(URL, { waitUntil: 'load', timeout: 30000 });
  console.log('Page loaded.');

  // Check if test image exists
  let imageExists = false;
  try { statSync(TEST_IMAGE); imageExists = true; } catch { imageExists = false; }

  if (!imageExists) {
    console.error('Test image not found: ' + TEST_IMAGE);
    console.error('Generate one first or set OMR_TEST_IMAGE env var.');
    await browser.close();
    process.exit(1);
  }

  console.log('Uploading test image: ' + TEST_IMAGE);
  const fileInput = await page.$('#fileInput');
  await fileInput.setInputFiles(TEST_IMAGE);
  await page.waitForSelector('#controls', { state: 'visible', timeout: 5000 });
  console.log('Controls visible. Running diagnostic...');

  await page.click('#runBtn');

  // Poll for completion
  console.log('Waiting for diagnostic completion...');
  let done = false;
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(5000);
    done = await page.evaluate(() => {
      const s = document.getElementById('status');
      return s && (s.classList.contains('ok') || s.classList.contains('err'));
    });
    if (done) {
      console.log('Diagnostic completed at ~' + ((i+1)*5) + 's');
      break;
    }
    console.log('  ...waiting (' + ((i+1)*5) + 's)');
  }

  if (!done) {
    console.error('Diagnostic did not complete within timeout!');
    for (const l of consoleLogs) console.error('  ' + l);
    await page.screenshot({ path: join(EVIDENCE_DIR, 'real-diagnostic-timeout.png'), fullPage: true });
    await browser.close();
    process.exit(2);
  }

  const status = await page.evaluate(() => document.getElementById('status').textContent);
  console.log('Status: ' + status + '\n');

  // Extract all text content
  const outputText = await page.evaluate(() => {
    const output = document.getElementById('output');
    if (!output) return 'No output element found';
    const lines = [];
    function walk(node) {
      if (node.nodeType === 3) {
        const t = node.textContent.trim();
        if (t) lines.push(t);
      } else if (node.nodeType === 1) {
        if (node.tagName === 'TABLE') {
          for (const row of node.querySelectorAll('tr')) {
            const cells = Array.from(row.querySelectorAll('th,td')).map(c => c.textContent.trim());
            lines.push(cells.join(' | '));
          }
        } else if (node.tagName === 'PRE') {
          lines.push(node.textContent);
        } else if (node.tagName === 'CANVAS') {
          lines.push('[CANVAS: ' + node.width + 'x' + node.height + ']');
        } else if (node.tagName === 'H2') {
          lines.push('\n## ' + node.textContent);
        } else if (node.tagName === 'H3') {
          lines.push('### ' + node.textContent);
        } else {
          for (const child of node.childNodes) walk(child);
        }
      }
    }
    walk(output);
    return lines.join('\n');
  });

  console.log('═══════════════════════════════════════════════════════════════');
  console.log('  REAL PHOTO DIAGNOSTIC RESULTS — OdontoProvas IA');
  console.log('═══════════════════════════════════════════════════════════════\n');
  console.log(outputText);

  writeFileSync(join(EVIDENCE_DIR, 'real-diagnostic-output.txt'), outputText);
  await page.screenshot({ path: join(EVIDENCE_DIR, 'real-diagnostic-screenshot.png'), fullPage: true });
  console.log('\nEvidence files written to ' + EVIDENCE_DIR + '/');

  await browser.close();
  process.exit(0);
})().catch(err => { console.error('Fatal:', err); process.exit(3); });
