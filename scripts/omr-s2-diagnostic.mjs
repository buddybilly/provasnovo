/**
 * Diagnostic script: runs the -5° rotated card through the worker with
 * returnDiagnostics=true to see which orientation is selected and what
 * the corrected image looks like.
 */
import { chromium } from 'playwright';
import { statSync } from 'fs';

function findChromium() {
  const paths = [
    '/playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell',
    '/playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell',
  ];
  for (const p of paths) { try { statSync(p); return p; } catch {} }
  return undefined;
}

const URL = process.env.OMR_TEST_URL || 'http://localhost:4173/omr-test.html';

(async () => {
  const execPath = findChromium();
  const browser = await chromium.launch({
    headless: true,
    ...(execPath ? { executablePath: execPath } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();

  const consoleLogs = [];
  page.on('console', m => consoleLogs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', e => consoleLogs.push(`[PAGE_ERROR] ${e.message}`));

  console.log('Navigating to ' + URL + ' ...');
  await page.goto(URL, { waitUntil: 'load', timeout: 30000 });

  // Generate the -5° card and process it with diagnostics
  const result = await page.evaluate(async () => {
    const DPI = 150;
    const MM_TO_PX = (mm) => Math.round((mm / 25.4) * DPI);
    const PAGE_W = MM_TO_PX(210), PAGE_H = MM_TO_PX(297);
    const PAD_LEFT = MM_TO_PX(14), PAD_TOP = MM_TO_PX(16);
    const GRID_TOP_OFFSET = MM_TO_PX(88);
    const BUBBLE_D = MM_TO_PX(7), BUBBLE_SPACING = MM_TO_PX(12), ROW_HEIGHT = MM_TO_PX(12);
    const COL_GAP = MM_TO_PX(20), QNUM_WIDTH = MM_TO_PX(10), BUBBLE_GAP_PX = 8;
    const QR_PX = MM_TO_PX(28);
    const CORNER_OFFSET_X = MM_TO_PX(5), CORNER_OFFSET_Y = MM_TO_PX(6);
    const CORNER_INNER_OFFSET = MM_TO_PX(3), CORNER_INNER_SIZE = MM_TO_PX(10);
    const LABELS = ['A', 'B', 'C', 'D', 'E'];
    const OBJECTIVE_COUNT = 10;
    const TEST_EXAM_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
    const KNOWN = { 1: 'A', 2: 'B', 3: 'C', 4: 'D', 5: 'E', 6: 'A', 7: 'B', 8: null, 9: null, 10: ['A', 'B'] };

    // Generate card (same as omr-test.html)
    function drawQrCode(ctx, x, y, size, payload) {
      const qr = qrcode(0, 'M'); qr.addData(payload); qr.make();
      const mc = qr.getModuleCount(), ms = size / mc; ctx.fillStyle = '#000';
      for (let r = 0; r < mc; r++) for (let c = 0; c < mc; c++) if (qr.isDark(r, c))
        ctx.fillRect(Math.round(x + c * ms), Math.round(y + r * ms), Math.ceil(ms), Math.ceil(ms));
    }
    function drawCorner(ctx, pos) {
      const cs = MM_TO_PX(16), inner = CORNER_INNER_SIZE, off = CORNER_INNER_OFFSET, barW = 3;
      let x = CORNER_OFFSET_X, y = CORNER_OFFSET_Y;
      if (pos === 'tr') x = PAGE_W - CORNER_OFFSET_X - cs;
      if (pos === 'bl') y = PAGE_H - CORNER_OFFSET_Y - cs;
      if (pos === 'br') { x = PAGE_W - CORNER_OFFSET_X - cs; y = PAGE_H - CORNER_OFFSET_Y - cs; }
      const ix = x + off, iy = y + off, is = inner; ctx.fillStyle = '#000';
      if (pos === 'tl') { ctx.fillRect(ix, iy, is, barW); ctx.fillRect(ix, iy, barW, is); }
      else if (pos === 'tr') { ctx.fillRect(ix, iy, is, barW); ctx.fillRect(ix + is - barW, iy, barW, is); }
      else if (pos === 'bl') { ctx.fillRect(ix, iy + is - barW, is, barW); ctx.fillRect(ix, iy, barW, is); }
      else { ctx.fillRect(ix, iy + is - barW, is, barW); ctx.fillRect(ix + is - barW, iy, barW, is); }
      ctx.fillRect(ix + 2, iy + 2, is - 4, is - 4);
    }
    function drawBubble(ctx, cx, cy, r, ft) {
      ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
      if (ft === 'filled') { ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(cx, cy, r - 1, 0, Math.PI * 2); ctx.fill(); }
    }
    function generateCard() {
      const c = document.createElement('canvas'); c.width = PAGE_W; c.height = PAGE_H;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, PAGE_W, PAGE_H);
      drawCorner(ctx, 'tl'); drawCorner(ctx, 'tr'); drawCorner(ctx, 'bl'); drawCorner(ctx, 'br');
      const qr = 'ODONTOPROVAS|exam=' + TEST_EXAM_ID + '|v=1.0';
      const qx = PAGE_W - PAD_LEFT - QR_PX - MM_TO_PX(2), qy = PAD_TOP;
      ctx.fillStyle = '#fff'; ctx.fillRect(qx - 2, qy - 2, QR_PX + 4, QR_PX + 4);
      ctx.strokeStyle = '#000'; ctx.lineWidth = 2; ctx.strokeRect(qx - 2, qy - 2, QR_PX + 4, QR_PX + 4);
      drawQrCode(ctx, qx, qy, QR_PX, qr);
      const cw = PAGE_W - 2 * PAD_LEFT, colW = (cw - COL_GAP) / 2, perCol = Math.ceil(OBJECTIVE_COUNT / 2);
      for (let q = 0; q < OBJECTIVE_COUNT; q++) {
        const col = Math.floor(q / perCol), row = q % perCol;
        const colX = PAD_LEFT + col * (colW + COL_GAP);
        const bsX = colX + QNUM_WIDTH + BUBBLE_GAP_PX;
        const rowY = PAD_TOP + GRID_TOP_OFFSET + row * ROW_HEIGHT;
        const pat = KNOWN[q + 1];
        ctx.fillStyle = '#000'; ctx.font = 'bold ' + MM_TO_PX(4) + 'px Courier New';
        ctx.fillText(String(q + 1).padStart(2, '0'), colX, rowY + BUBBLE_D * 0.8);
        for (let b = 0; b < LABELS.length; b++) {
          const bx = bsX + b * BUBBLE_SPACING + BUBBLE_D / 2, by = rowY + BUBBLE_D / 2;
          let ft = 'empty';
          if (Array.isArray(pat)) { if (pat.includes(LABELS[b])) ft = 'filled'; }
          else if (pat === LABELS[b]) ft = 'filled';
          drawBubble(ctx, bx, by, BUBBLE_D / 2, ft);
        }
      }
      return c;
    }
    function applyRotation(canvas, deg) {
      const rad = deg * Math.PI / 180, w = canvas.width, h = canvas.height;
      const nw = Math.ceil(Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad)));
      const nh = Math.ceil(Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad)));
      const o = document.createElement('canvas'); o.width = nw; o.height = nh;
      const ctx = o.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, nw, nh);
      ctx.translate(nw / 2, nh / 2); ctx.rotate(rad); ctx.drawImage(canvas, -w / 2, -h / 2);
      return o;
    }

    const baseCanvas = generateCard();
    const rotCanvas = applyRotation(baseCanvas, -5);
    const rotImg = rotCanvas.getContext('2d').getImageData(0, 0, rotCanvas.width, rotCanvas.height);

    // Create worker and process with returnDiagnostics
    const worker = new Worker('/omr-worker.js');
    return new Promise((resolve) => {
      const steps = [];
      const progressHandler = (e) => {
        if (e.data.type === 'progress') steps.push(e.data.step + ': ' + e.data.label);
      };
      worker.addEventListener('message', progressHandler);
      worker.addEventListener('message', (e) => {
        if (e.data.type === 'result') {
          worker.removeEventListener('message', progressHandler);
          const r = e.data;
          // Extract diagnostics
          const diag = r.cornerDiagnostics;
          const answers = r.answers;
          resolve({
            success: r.success,
            qrPayload: r.qrPayload,
            cornerMarkers: r.cornerMarkers,
            warnings: r.warnings,
            steps: steps,
            canvasSize: rotCanvas.width + 'x' + rotCanvas.height,
            diagnostics: diag ? {
              imgW: diag.imgW, imgH: diag.imgH,
              markersFound: diag.markersFound,
              sheetDetection: diag.sheetDetection,
              markerSearch: diag.markerSearch,
              orientationResults: diag.orientationResults,
              selectedOrientation: diag.selectedOrientation,
              qrDetectedDuringOrientation: diag.qrDetectedDuringOrientation,
              fallbackUsed: diag.fallbackUsed,
              fallbackReason: diag.fallbackReason,
              sheetCornerFallback: diag.sheetCornerFallback,
              rejectReason: diag.rejectReason,
            } : null,
            answers: answers.map(a => ({
              q: a.questionNumber,
              selected: a.selectedLabel,
              status: a.status,
              conf: (a.confidence * 100).toFixed(0) + '%',
              ratios: LABELS.map(l => l + ':' + (a.fillRatios[l] * 100).toFixed(0) + '%').join(' '),
            })),
          });
        } else if (e.data.type === 'error') {
          resolve({ error: e.data.message, steps: steps, canvasSize: rotCanvas.width + 'x' + rotCanvas.height });
        }
      });
      worker.postMessage({
        type: 'process',
        imageData: rotImg,
        width: rotImg.width,
        height: rotImg.height,
        objectiveCount: OBJECTIVE_COUNT,
        returnDiagnostics: true,
      });
    });
  });

  console.log('=== S2 (-5°) Diagnostic ===');
  console.log('Canvas size:', result.canvasSize);
  console.log('Steps:', result.steps ? result.steps.join(' → ') : 'none');
  if (result.error) {
    console.log('ERROR:', result.error);
  } else {
    console.log('Success:', result.success);
    console.log('QR:', result.qrPayload);
    console.log('Corners:', JSON.stringify(result.cornerMarkers));
    console.log('Warnings:', result.warnings);
    if (result.diagnostics) {
      console.log('\n--- Diagnostics ---');
      console.log('Image:', result.diagnostics.imgW + 'x' + result.diagnostics.imgH);
      console.log('Markers found:', result.diagnostics.markersFound);
      console.log('Sheet detection:', JSON.stringify(result.diagnostics.sheetDetection, null, 2));
      console.log('Selected orientation:', result.diagnostics.selectedOrientation);
      console.log('QR detected during orientation:', result.diagnostics.qrDetectedDuringOrientation);
      console.log('Fallback used:', result.diagnostics.fallbackUsed);
      console.log('Sheet corner fallback:', result.diagnostics.sheetCornerFallback);
      console.log('Reject reason:', result.diagnostics.rejectReason);
      if (result.diagnostics.orientationResults) {
        console.log('\nOrientation results:');
        for (const r of result.diagnostics.orientationResults) {
          console.log('  ' + r.rotation + '°: aspect=' + r.aspect + ' wR=' + r.widthRatio + ' hR=' + r.heightRatio +
            ' QR_REGION=' + (r.qrFoundRegion ? 'SIM' : 'nao') + ' QR_FULL=' + (r.qrFoundFull ? 'SIM' : 'nao') +
            (r.reject ? ' REJECT(' + r.reject + ')' : '') +
            (r.qrPayload ? ' payload=' + r.qrPayload : ''));
        }
      }
      if (result.diagnostics.markerSearch) {
        console.log('\nMarker search:');
        for (const ms of result.diagnostics.markerSearch) {
          console.log('  ' + ms.corner + ': sheetCorner=' + JSON.stringify(ms.sheetCorner) +
            ' nearby=' + ms.candidatesNearby + ' selected=' + JSON.stringify(ms.selected));
        }
      }
    }
    console.log('\n--- Answers ---');
    for (const a of result.answers) {
      console.log('  Q' + a.q + ': ' + a.selected + ' (' + a.status + ', ' + a.conf + ') ' + a.ratios);
    }
  }

  console.log('\n--- Console logs ---');
  for (const l of consoleLogs) console.log(l);

  await browser.close();
  process.exit(0);
})().catch(err => { console.error('Fatal:', err); process.exit(3); });
