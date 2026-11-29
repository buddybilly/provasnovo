/**
 * Generate test card PNGs (normal + 90° rotated) using Playwright + omr-test.html canvas.
 * Produces /tmp/test-card.png (upright) and /tmp/test-card-rotated.png (90° rotated).
 */
import { chromium } from 'playwright';
import { writeFileSync, statSync } from 'fs';

function findChromium() {
  const paths = [
    '/playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell',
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

  console.log('Navigating to ' + URL + ' ...');
  await page.goto(URL, { waitUntil: 'load', timeout: 30000 });

  // Generate upright card using the test generator
  const cardDataUrl = await page.evaluate(() => {
    // The test page should have the generator available
    // Generate a card with 10 questions, alternating A-B-C-D-E
    const LABELS = ['A', 'B', 'C', 'D', 'E'];
    const fillPattern = {};
    for (let i = 1; i <= 10; i++) fillPattern[i] = LABELS[(i - 1) % 5];
    const canvas = window.__generateTestCard ? window.__generateTestCard(fillPattern) : null;
    if (!canvas) return null;
    return canvas.toDataURL('image/png');
  });

  if (!cardDataUrl) {
    // Fallback: generate directly via inline canvas
    console.log('No __generateTestCard found, generating inline...');
    const dataUrl = await page.evaluate(() => {
      const QRCode = window.qrcode; // from qrcode.js
      const DPI = 150;
      const MM = (mm) => Math.round((mm / 25.4) * DPI);
      const W = MM(210), H = MM(297);
      const PL = MM(14), PT = MM(16);
      const GT = MM(88), BD = MM(7), BS = MM(12), RH = MM(12), CG = MM(20), QW = MM(10);
      const CS = MM(16), COX = MM(5), COY = MM(6), CIO = MM(3), CIS = MM(10);
      const QR_PX = MM(28);
      const LABELS = ['A', 'B', 'C', 'D', 'E'];
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);

      // Corner markers (L-shaped filled black)
      function drawCorner(pos) {
        let x = COX, y = COY;
        if (pos === 'tr') x = W - COX - CS;
        if (pos === 'bl') y = H - COY - CS;
        if (pos === 'br') { x = W - COX - CS; y = H - COY - CS; }
        const ix = x + CIO, iy = y + CIO, is = CIS, bw = 2;
        ctx.fillStyle = '#000';
        if (pos === 'tl') { ctx.fillRect(ix, iy, is, bw); ctx.fillRect(ix, iy, bw, is); }
        else if (pos === 'tr') { ctx.fillRect(ix, iy, is, bw); ctx.fillRect(ix + is - bw, iy, bw, is); }
        else if (pos === 'bl') { ctx.fillRect(ix, iy + is - bw, is, bw); ctx.fillRect(ix, iy, bw, is); }
        else { ctx.fillRect(ix, iy + is - bw, is, bw); ctx.fillRect(ix + is - bw, iy, bw, is); }
      }
      drawCorner('tl'); drawCorner('tr'); drawCorner('bl'); drawCorner('br');

      // QR code
      const payload = 'ODONTOPROVAS|exam=a1b2c3d4-e5f6-7890-abcd-ef1234567890|v=1.0';
      const qrX = W - PL - QR_PX - MM(2);
      const qrY = PT;
      try {
        const qr = QRCode(0, 'M'); qr.addData(payload); qr.make();
        const mc = qr.getModuleCount(); const ms = QR_PX / mc;
        ctx.fillStyle = '#000';
        for (let r = 0; r < mc; r++) for (let cc = 0; cc < mc; cc++)
          if (qr.isDark(r, cc)) ctx.fillRect(Math.round(qrX + cc * ms), Math.round(qrY + r * ms), Math.ceil(ms), Math.ceil(ms));
      } catch (e) { console.error('QR gen failed:', e); }

      // Answer grid (10 questions, 2 columns)
      const CW = W - 2 * PL; const colW = (CW - CG) / 2; const perCol = 5;
      const pattern = {};
      for (let i = 1; i <= 10; i++) pattern[i] = LABELS[(i - 1) % 5];
      for (let qi = 0; qi < 10; qi++) {
        const col = Math.floor(qi / perCol), row = qi % perCol;
        const colX = PL + col * (colW + CG);
        const bSX = colX + QW + 8;
        const rY = PT + GT + row * RH;
        const fill = pattern[qi + 1];
        for (let bi = 0; bi < 5; bi++) {
          const bx = bSX + bi * BS + BD / 2, by = rY + BD / 2;
          ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(bx, by, BD / 2, 0, Math.PI * 2); ctx.stroke();
          if (fill === LABELS[bi]) {
            ctx.fillStyle = '#000'; ctx.beginPath();
            ctx.arc(bx, by, BD / 2 - 1, 0, Math.PI * 2); ctx.fill();
          }
        }
      }
      return c.toDataURL('image/png');
    });
    if (dataUrl) {
      const base64 = dataUrl.split(',')[1];
      writeFileSync('/tmp/test-card.png', Buffer.from(base64, 'base64'));
      console.log('Generated /tmp/test-card.png (inline)');
    } else {
      console.error('Failed to generate card');
      await browser.close();
      process.exit(1);
    }
  } else {
    const base64 = cardDataUrl.split(',')[1];
    writeFileSync('/tmp/test-card.png', Buffer.from(base64, 'base64'));
    console.log('Generated /tmp/test-card.png');
  }

  // Now generate the rotated version (90° CW) + embedded in larger canvas (simulating real photo)
  const rotatedDataUrl = await page.evaluate(() => {
    const W = 1240, H = 1754;
    // Get the upright card from the first canvas we created
    const img = document.createElement('img');
    // We'll just re-generate it here and rotate
    // Simulate a real photo: larger canvas with the sheet rotated 90°
    const photoW = 2048, photoH = 1536;
    const photo = document.createElement('canvas');
    photo.width = photoW; photo.height = photoH;
    const pCtx = photo.getContext('2d');
    pCtx.fillStyle = '#888'; // gray background (table surface)
    pCtx.fillRect(0, 0, photoW, photoH);

    // Draw the upright card onto an intermediate canvas
    const tmp = document.createElement('canvas');
    tmp.width = W; tmp.height = H;
    const tCtx = tmp.getContext('2d');
    tCtx.fillStyle = '#fff'; tCtx.fillRect(0, 0, W, H);

    // Redraw card on tmp
    const DPI = 150;
    const MM = (mm) => Math.round((mm / 25.4) * DPI);
    const PL = MM(14), PT = MM(16), GT = MM(88), BD = MM(7), BS = MM(12), RH = MM(12), CG = MM(20), QW = MM(10);
    const CS = MM(16), COX = MM(5), COY = MM(6), CIO = MM(3), CIS = MM(10);
    const QR_PX = MM(28);
    const LABELS = ['A', 'B', 'C', 'D', 'E'];

    function drawCorner2(ctx, pos) {
      let x = COX, y = COY;
      if (pos === 'tr') x = W - COX - CS;
      if (pos === 'bl') y = H - COY - CS;
      if (pos === 'br') { x = W - COX - CS; y = H - COY - CS; }
      const ix = x + CIO, iy = y + CIO, is = CIS, bw = 2;
      ctx.fillStyle = '#000';
      if (pos === 'tl') { ctx.fillRect(ix, iy, is, bw); ctx.fillRect(ix, iy, bw, is); }
      else if (pos === 'tr') { ctx.fillRect(ix, iy, is, bw); ctx.fillRect(ix + is - bw, iy, bw, is); }
      else if (pos === 'bl') { ctx.fillRect(ix, iy + is - bw, is, bw); ctx.fillRect(ix, iy, bw, is); }
      else { ctx.fillRect(ix, iy + is - bw, is, bw); ctx.fillRect(ix + is - bw, iy, bw, is); }
    }
    drawCorner2(tCtx, 'tl'); drawCorner2(tCtx, 'tr'); drawCorner2(tCtx, 'bl'); drawCorner2(tCtx, 'br');

    const payload = 'ODONTOPROVAS|exam=a1b2c3d4-e5f6-7890-abcd-ef1234567890|v=1.0';
    try {
      const QRCode = window.qrcode;
      const qr = QRCode(0, 'M'); qr.addData(payload); qr.make();
      const mc = qr.getModuleCount(); const ms = QR_PX / mc;
      const qrX = W - PL - QR_PX - MM(2); const qrY = PT;
      tCtx.fillStyle = '#000';
      for (let r = 0; r < mc; r++) for (let cc = 0; cc < mc; cc++)
        if (qr.isDark(r, cc)) tCtx.fillRect(Math.round(qrX + cc * ms), Math.round(qrY + r * ms), Math.ceil(ms), Math.ceil(ms));
    } catch (e) {}

    const CW = W - 2 * PL; const colW = (CW - CG) / 2; const perCol = 5;
    const pattern = {};
    for (let i = 1; i <= 10; i++) pattern[i] = LABELS[(i - 1) % 5];
    for (let qi = 0; qi < 10; qi++) {
      const col = Math.floor(qi / perCol), row = qi % perCol;
      const colX = PL + col * (colW + CG);
      const bSX = colX + QW + 8;
      const rY = PT + GT + row * RH;
      const fill = pattern[qi + 1];
      for (let bi = 0; bi < 5; bi++) {
        const bx = bSX + bi * BS + BD / 2, by = rY + BD / 2;
        tCtx.strokeStyle = '#000'; tCtx.lineWidth = 1.5;
        tCtx.beginPath(); tCtx.arc(bx, by, BD / 2, 0, Math.PI * 2); tCtx.stroke();
        if (fill === LABELS[bi]) {
          tCtx.fillStyle = '#000'; tCtx.beginPath();
          tCtx.arc(bx, by, BD / 2 - 1, 0, Math.PI * 2); tCtx.fill();
        }
      }
    }

    // Now rotate 90° clockwise and place on photo canvas
    // Scale sheet to fit ~75% of photo width
    const sheetScale = Math.min(photoW * 0.75 / H, photoH * 0.75 / W); // after rotation, W→H, H→W
    const drawW = H * sheetScale; // rotated: original height becomes width
    const drawH = W * sheetScale; // original width becomes height
    const offsetX = (photoW - drawW) / 2;
    const offsetY = (photoH - drawH) / 2;

    pCtx.save();
    pCtx.translate(offsetX + drawW / 2, offsetY + drawH / 2);
    pCtx.rotate(Math.PI / 2); // 90° CW
    pCtx.drawImage(tmp, -drawW / 2, -drawH / 2, drawW, drawH);
    pCtx.restore();

    return photo.toDataURL('image/png');
  });

  if (rotatedDataUrl) {
    const base64 = rotatedDataUrl.split(',')[1];
    writeFileSync('/tmp/test-card-rotated.png', Buffer.from(base64, 'base64'));
    console.log('Generated /tmp/test-card-rotated.png (90° rotated, 2048x1536, embedded in larger photo)');
  } else {
    console.error('Failed to generate rotated card');
  }

  await browser.close();
  process.exit(0);
})().catch(err => { console.error('Fatal:', err); process.exit(3); });
