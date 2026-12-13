/**
 * OMR Web Worker — QR detection (jsQR), bubble detection, annotation drawing.
 * OpenCV operations delegated to opencv-loader-worker.js (split-worker pattern).
 *
 * FIX 1: QR Code detected on ORIGINAL image before perspective correction,
 *        then retried on corrected image as fallback.
 * FIX 2 (2026-12-06): geometria medida do modelo oficial (a mesma de
 *        omr-processor.ts): margens 17,9mm, topo da grade 119,9mm, linha de
 *        cabeçalho 7,9mm, linhas 10mm, bolhas 7mm em colunas de 12,8mm,
 *        tabelas 76mm com vão de 10mm, coluna Nº 12mm. A geometria antiga
 *        (margem 14mm, grade a 104mm, linhas 12mm) lia fora das bolhas.
 * FIX 3: Adaptive brightness threshold — analyzes local contrast instead of
 *        fixed brightness < 100. Recognizes pencil 2B and pen marks.
 * FIX 4: QR preprocessing — grayscale, contrast enhancement, binarization
 *        attempts before and after perspective correction.
 * FIX 5 (2026-12-07): detecção sincronizada com omr-processor.ts — limiar
 *        relativo ao fundo (mediana − 50, piso 40), marca leve inequívoca e
 *        regra de "dupla" só com segundo colocado forte. ATENÇÃO: a lógica
 *        de bolhas existe DUPLICADA aqui e em omr-processor.ts (o fluxo do
 *        celular usa ESTE worker; o painel de validação usa o processador).
 *        Ao mudar uma, mudar a outra e rodar o harness de 11 variantes
 *        nos dois.
 *
 * Messages in:  { type: 'process', imageData, width, height, objectiveCount }
 *               { type: 'cancel' }
 * Messages out: { type: 'progress', step, label }
 *               { type: 'result', success, answers, warnings, qrPayload, ... }
 *               { type: 'error', message }
 */

const JSQR_URLS = ['/jsQR.js', 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js'];
const BUBBLE_LABELS = ['A', 'B', 'C', 'D', 'E'];
const CARTAO_VERSIONS = ['2.0', '3.0', '3.1'];

// Geometria das folhas — cópia em JS de src/lib/omr-layout.ts (a mesma
// tabela do processador principal). Manter os dois sincronizados; o
// harness valida o acordo entre eles.
// 'oficial' (v2.0): folha institucional — NÃO alterar.
// 'celular' (v3.0): folha otimizada para leitura pelo celular — bolhas
// 9mm, linhas 13mm, grade a 88mm, marcadores em L de 14mm (centro do
// quadrado a 13/14mm da borda, igual à oficial).
const LAYOUTS = {
  oficial: { version: '2.0', padLeftMm: 17.9, tableTopMm: 119.9, headerHeightMm: 7.9, bubbleDiameterMm: 7, bubbleSpacingMm: 12.8, rowHeightMm: 10, colGapMm: 10, colWidthMm: 76, qNumWidthMm: 12, markerInnerMm: 10, cols: 2 },
  celular: { version: '3.1', padLeftMm: 12, tableTopMm: 88, headerHeightMm: 9, bubbleDiameterMm: 9, bubbleSpacingMm: 14, rowHeightMm: 13, colGapMm: 12, colWidthMm: 85, qNumWidthMm: 15, markerInnerMm: 14, cols: 2 },
};

function variantFromVersion(version) {
  if (version === '3.0' || version === '3.1') return 'celular';
  if (version === '2.0') return 'oficial';
  return null;
}

// Pontuação para escolher entre duas geometrias no modo automático.
function scoreBubbleAnswers(answers) {
  let score = 0;
  for (const a of answers) {
    if (a.status === 'filled' || a.status === 'double') score += 2;
    else if (a.status === 'doubtful') score += 1;
  }
  return score;
}

let jsqrReady = null;
let opencvWorker = null;
let opencvWorkerReady = null;

function loadJsQR() {
  if (jsqrReady) return jsqrReady;
  jsqrReady = new Promise((resolve, reject) => {
    try {
      if (typeof jsQR !== 'undefined') { resolve(jsQR); return; }
      let loaded = false;
      for (const url of JSQR_URLS) { try { importScripts(url); loaded = true; break; } catch (e) {} }
      if (!loaded) throw new Error('Não foi possível carregar jsQR');
      if (typeof jsQR !== 'undefined') { resolve(jsQR); return; }
      let attempts = 0;
      const check = () => {
        if (typeof jsQR !== 'undefined') { resolve(jsQR); return; }
        if (++attempts > 50) { jsqrReady = null; reject(new Error('jsQR não pôde ser carregado')); return; }
        setTimeout(check, 50);
      };
      check();
    } catch (err) { jsqrReady = null; reject(new Error('jsQR: ' + (err.message || err))); }
  });
  return jsqrReady;
}

function initOpenCVWorker() {
  if (opencvWorkerReady) return opencvWorkerReady;
  opencvWorkerReady = new Promise((resolve, reject) => {
    try {
      opencvWorker = new Worker('/opencv-loader-worker.js?v=3.4.0');
      const fail = (err) => {
        clearTimeout(timeout);
        // Nao guardar promessa rejeitada: uma falha no pre-aquecimento
        // envenenava todas as leituras seguintes (2026-12-13).
        opencvWorkerReady = null;
        if (opencvWorker) { try { opencvWorker.terminate(); } catch (e2) {} opencvWorker = null; }
        reject(err);
      };
      const timeout = setTimeout(() => fail(new Error('OpenCV loader worker timeout (45s)')), 45000);
      opencvWorker.onmessage = (e) => {
        if (e.data.type === 'ready') { clearTimeout(timeout); resolve(); }
        else if (e.data.type === 'error') { fail(new Error(e.data.message)); }
      };
      opencvWorker.onerror = (e) => { fail(new Error('OpenCV loader worker error: ' + (e.message || 'unknown'))); };
      opencvWorker.postMessage({ type: 'init' });
    } catch (err) { reject(new Error('OpenCV loader worker: ' + (err.message || err))); }
  });
  return opencvWorkerReady;
}

function processWithOpenCV(imageData, returnDiagnostics, markerMm, variant) {
  return new Promise((resolve, reject) => {
    if (!opencvWorker) { reject(new Error('OpenCV worker not initialized')); return; }
    const timeout = setTimeout(() => {
      opencvWorker.removeEventListener('message', handler);
      // Loader travado nao serve para a proxima leitura: encerra e
      // forca recarregar do zero na tentativa seguinte.
      try { opencvWorker.terminate(); } catch (e2) {}
      opencvWorker = null; opencvWorkerReady = null;
      reject(new Error('OpenCV processing timeout (30s)'));
    }, 30000);
    const handler = (e) => {
      if (e.data.type === 'result') { clearTimeout(timeout); opencvWorker.removeEventListener('message', handler); resolve({ cornerMarkers: e.data.cornerMarkers, correctedImageData: e.data.correctedImageData, diagnostics: e.data.diagnostics, alignment: e.data.alignment || null }); }
      else if (e.data.type === 'error') { clearTimeout(timeout); opencvWorker.removeEventListener('message', handler); reject(new Error(e.data.message)); }
    };
    opencvWorker.addEventListener('message', handler);
    const copy = new ImageData(new Uint8ClampedArray(imageData.data), imageData.width, imageData.height);
    opencvWorker.postMessage({ type: 'process', imageData: copy, returnDiagnostics: !!returnDiagnostics, markerMm: markerMm || 10, variant: variant || null }, [copy.data.buffer]);
  });
}

// ─── QR detection with preprocessing ──────────────────────────────────────────

function detectQRInWorker(imageData, jsqrFn) {
  const w = imageData.width, h = imageData.height;
  const mmToPx = (mm) => (mm / 210) * w;

  // QR is in the top-right of the sheet header: up to 34mm square
  // (otimizada; 32mm na oficial, 30mm nas folhas antigas), right edge at
  // 210 - 17.9mm, top at 22mm. The margin (12mm) covers the QR even with
  // slight perspective/rotation.
  const qrSize = mmToPx(34);
  const margin = Math.round(mmToPx(12));
  const qrX = Math.max(0, Math.round(w - mmToPx(17.9) - qrSize - margin));
  const qrY = 0;
  const qrW = Math.min(w - qrX, Math.round(qrSize + margin * 2));
  const qrH = Math.min(h, Math.round(qrSize + margin * 2));

  // Crop QR region for faster scanning
  const qrRegion = cropImageRegion(imageData, qrX, qrY, qrW, qrH);
  if (!qrRegion) return scanFullImageForQR(imageData, jsqrFn);

  // Attempt 1: QR region original
  let code = jsqrFn(qrRegion.data, qrRegion.width, qrRegion.height, { inversionAttempts: 'attemptBoth' });
  if (code && code.data) return parseQRPayload(code.data);

  // Attempt 2: contrast-enhanced QR region
  const enhanced = enhanceImageForQR(qrRegion);
  if (enhanced) {
    code = jsqrFn(enhanced.data, enhanced.width, enhanced.height, { inversionAttempts: 'attemptBoth' });
    if (code && code.data) return parseQRPayload(code.data);
  }

  // Attempt 2b: folha de cabeça para baixo — QR no canto inferior
  // esquerdo. Sem isto, foto invertida caía na varredura da imagem
  // inteira com vários pré-processamentos (lento no celular).
  const oppRegion = cropImageRegion(imageData, 0, Math.max(0, h - qrH), qrW, qrH);
  if (oppRegion) {
    code = jsqrFn(oppRegion.data, oppRegion.width, oppRegion.height, { inversionAttempts: 'attemptBoth' });
    if (code && code.data) return parseQRPayload(code.data);
    const oppEnhanced = enhanceImageForQR(oppRegion);
    if (oppEnhanced) {
      code = jsqrFn(oppEnhanced.data, oppEnhanced.width, oppEnhanced.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
    }
  }

  // Attempt 3: binarized QR region at multiple thresholds
  for (const thresh of [100, 128, 150]) {
    const binarized = binarizeForQR(qrRegion, thresh);
    if (binarized) {
      code = jsqrFn(binarized.data, binarized.width, binarized.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
    }
  }

  // Attempt 4: upscale small QR regions
  if (qrRegion.width < 700) {
    const upscaled = upscaleImage(qrRegion, 2);
    if (upscaled) {
      code = jsqrFn(upscaled.data, upscaled.width, upscaled.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
    }
  }

  // Attempt 5: 3x upscale (small QR in a distant photo)
  if (qrRegion.width < 500) {
    const upscaled3 = upscaleImage(qrRegion, 3);
    if (upscaled3) {
      code = jsqrFn(upscaled3.data, upscaled3.width, upscaled3.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
    }
  }

  // Attempt 6: blurred QR region — kills screen moiré (photo of a notebook
  // screen) and sensor noise that destroy the QR modules.
  const blurred = blurImage(qrRegion);
  if (blurred) {
    code = jsqrFn(blurred.data, blurred.width, blurred.height, { inversionAttempts: 'attemptBoth' });
    if (code && code.data) return parseQRPayload(code.data);
    const blurredBin = binarizeForQR(blurred, 128);
    if (blurredBin) {
      code = jsqrFn(blurredBin.data, blurredBin.width, blurredBin.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
    }
    // Blurred + upscaled (moiré removed, modules enlarged)
    const blurredUp = upscaleImage(blurred, 2);
    if (blurredUp) {
      code = jsqrFn(blurredUp.data, blurredUp.width, blurredUp.height, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) return parseQRPayload(code.data);
    }
  }

  // Fallback: scan full image (slower but catches QR if not in expected position)
  return scanFullImageForQR(imageData, jsqrFn);
}

function scanFullImageForQR(imageData, jsqrFn) {
  let code = jsqrFn(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' });
  if (code && code.data) return parseQRPayload(code.data);

  const enhanced = enhanceImageForQR(imageData);
  if (enhanced) {
    code = jsqrFn(enhanced.data, enhanced.width, enhanced.height, { inversionAttempts: 'attemptBoth' });
    if (code && code.data) return parseQRPayload(code.data);
  }

  return { payload: null, examId: null, version: null };
}

function cropImageRegion(imageData, x, y, w, h) {
  try {
    const srcW = imageData.width, srcH = imageData.height;
    w = Math.min(w, srcW - x);
    h = Math.min(h, srcH - y);
    if (w <= 0 || h <= 0) return null;
    const cropped = new ImageData(w, h);
    const data = imageData.data, out = cropped.data;
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const srcIdx = ((y + py) * srcW + (x + px)) * 4;
        const dstIdx = (py * w + px) * 4;
        out[dstIdx] = data[srcIdx];
        out[dstIdx + 1] = data[srcIdx + 1];
        out[dstIdx + 2] = data[srcIdx + 2];
        out[dstIdx + 3] = 255;
      }
    }
    return cropped;
  } catch { return null; }
}

function parseQRPayload(payload) {
  // Formato curto (2026-12-12): OP3:<base32 do UUID> / OP2:<base32>.
  // Cópia da lógica de src/lib/exam-qr.ts — manter sincronizado.
  const short = /^OP([0-9]):([A-Z2-7]{26})$/.exec(String(payload).trim());
  if (short) {
    return { payload, examId: base32ToUuid(short[2]), version: short[1] + '.0' };
  }
  // Formato antigo: ODONTOPROVAS|exam=<uuid>|v=<versão>
  const parts = payload.split('|');
  let examId = null, version = null;
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (key === 'exam') examId = value;
    if (key === 'v') version = value;
  }
  return { payload, examId, version };
}

function base32ToUuid(text) {
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0;
  const bytes = [];
  for (const ch of text) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  if (bytes.length !== 16) return null;
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
}

function enhanceImageForQR(imageData) {
  try {
    const w = imageData.width, h = imageData.height;
    const enhanced = new ImageData(w, h);
    const data = imageData.data;
    const out = enhanced.data;

    // Compute min/max brightness for contrast stretching
    let min = 255, max = 0;
    for (let i = 0; i < data.length; i += 4) {
      const gray = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
      if (gray < min) min = gray;
      if (gray > max) max = gray;
    }
    if (max <= min) return null;

    const range = max - min;
    for (let i = 0; i < data.length; i += 4) {
      const gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      const stretched = Math.round(((gray - min) / range) * 255);
      out[i] = stretched;
      out[i + 1] = stretched;
      out[i + 2] = stretched;
      out[i + 3] = 255;
    }
    return enhanced;
  } catch { return null; }
}

function binarizeForQR(imageData, threshold) {
  try {
    const w = imageData.width, h = imageData.height;
    const binarized = new ImageData(w, h);
    const data = imageData.data;
    const out = binarized.data;
    for (let i = 0; i < data.length; i += 4) {
      const gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      const val = gray < threshold ? 0 : 255;
      out[i] = val; out[i + 1] = val; out[i + 2] = val; out[i + 3] = 255;
    }
    return binarized;
  } catch { return null; }
}

function blurImage(imageData) {
  // 3x3 box blur (grayscale) — kills screen moiré / sensor noise before QR
  // decoding and, as a fallback, before bubble fill sampling. A photo of a
  // notebook screen carries a high-frequency interference pattern that
  // destroys QR modules and bubble contrast; averaging it out restores both.
  try {
    const w = imageData.width, h = imageData.height;
    const blurred = new ImageData(w, h);
    const data = imageData.data, out = blurred.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const i = (yy * w + xx) * 4;
            sum += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
            n++;
          }
        }
        const g = Math.round(sum / n);
        const o = (y * w + x) * 4;
        out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = 255;
      }
    }
    return blurred;
  } catch { return null; }
}

function upscaleImage(imageData, factor) {
  try {
    const w = imageData.width, h = imageData.height;
    const newW = Math.round(w * factor), newH = Math.round(h * factor);
    const upscaled = new ImageData(newW, newH);
    const data = imageData.data, out = upscaled.data;
    for (let y = 0; y < newH; y++) {
      const sy = Math.min(h - 1, Math.floor(y / factor));
      for (let x = 0; x < newW; x++) {
        const sx = Math.min(w - 1, Math.floor(x / factor));
        const srcIdx = (sy * w + sx) * 4;
        const dstIdx = (y * newW + x) * 4;
        out[dstIdx] = data[srcIdx];
        out[dstIdx + 1] = data[srcIdx + 1];
        out[dstIdx + 2] = data[srcIdx + 2];
        out[dstIdx + 3] = 255;
      }
    }
    return upscaled;
  } catch { return null; }
}

// ─── Adaptive bubble detection ────────────────────────────────────────────────
// Uses local contrast analysis instead of fixed brightness < 100.
// Measures darkness relative to the local background, recognizing pencil 2B
// and pen marks that may have brightness 100-160.

function detectBubblesInWorker(imageData, objectiveCount, variant) {
  variant = variant || 'oficial';
  const layout = LAYOUTS[variant] || LAYOUTS.oficial;
  const A4_W = imageData.width;
  const A4_H = imageData.height;
  const mmToPx = (mm) => (mm / 210) * A4_W;
  // Geometria da variante — ver LAYOUTS no topo (cópia de
  // src/lib/omr-layout.ts). A oficial reproduz o modelo institucional; a
  // otimizada usa bolhas 9mm e grade a 88mm. O centro da bolha é o centro
  // da coluna (spacing/2) e o centro da linha (rowHeight/2).
  const padLeft = mmToPx(layout.padLeftMm);
  const tableTopY = mmToPx(layout.tableTopMm);
  const headerHeight = mmToPx(layout.headerHeightMm);
  const bubbleDiameter = mmToPx(layout.bubbleDiameterMm);
  const bubbleSpacing = mmToPx(layout.bubbleSpacingMm);
  const rowHeight = mmToPx(layout.rowHeightMm);
  const colGap = mmToPx(layout.colGapMm);
  const colWidth = mmToPx(layout.colWidthMm);
  const qNumWidth = mmToPx(layout.qNumWidthMm);
  const perCol = Math.ceil(objectiveCount / layout.cols);
  const answers = [];

  // Posições esperadas de todas as bolhas + refinamento de alinhamento
  // por tabela (mesmo algoritmo de omr-processor.ts): procurar o
  // deslocamento que maximiza a escuridão sobre o anel impresso das
  // bolhas, absorvendo o erro residual da perspectiva (até ~3mm na
  // foto real de 2026-12-11, o bastante para dessincronizar
  // questão×alternativa). Busca ±36px, refino de 1px.
  const positions = [];
  for (let qIdx = 0; qIdx < objectiveCount; qIdx++) {
    const col = Math.floor(qIdx / perCol);
    const rowInCol = qIdx % perCol;
    const colX = padLeft + col * (colWidth + colGap);
    const bubblesStartX = colX + qNumWidth;
    const rowTopY = tableTopY + headerHeight + rowInCol * rowHeight;
    for (let bIdx = 0; bIdx < BUBBLE_LABELS.length; bIdx++) {
      positions.push({
        qIdx, bIdx, col, row: rowInCol,
        bx: bubblesStartX + bIdx * bubbleSpacing + bubbleSpacing / 2,
        by: rowTopY + rowHeight / 2,
      });
    }
  }
  {
    const data = imageData.data;
    const brightnessAt = (x, y) => {
      const px = Math.round(x), py = Math.round(y);
      if (px < 0 || py < 0 || px >= A4_W || py >= A4_H) return 255;
      const i = (py * A4_W + px) * 4;
      return (data[i] + data[i + 1] + data[i + 2]) / 3;
    };
    const ringR = bubbleDiameter / 2;
    const ringPts = [];
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      ringPts.push([Math.cos(a) * ringR, Math.sin(a) * ringR]);
    }
    // Deslocamento por metade da tabela, interpolado por linha (o
    // erro residual da perspectiva varia ao longo da tabela).
    const findShift = (subset) => {
      const score = (dx, dy) => {
        let sum = 0;
        for (const p of subset) {
          for (const [ox, oy] of ringPts) sum += brightnessAt(p.bx + dx + ox, p.by + dy + oy);
        }
        return sum;
      };
      let bestDx = 0, bestDy = 0, bestScore = score(0, 0);
      const searchBox = (x0, x1, y0, y1) => {
        for (let dy = y0; dy <= y1; dy += 3) {
          for (let dx = x0; dx <= x1; dx += 3) {
            const s = score(dx, dy);
            if (s < bestScore) { bestScore = s; bestDx = dx; bestDy = dy; }
          }
        }
      };
      searchBox(-36, 36, -36, 36);
      // Melhor deslocamento na borda = erro maior que a janela:
      // estender só naquela direção (até ±63px) seguindo o vale.
      for (let guard = 0; guard < 3; guard++) {
        if (bestDx >= 36 && bestDx < 63) searchBox(bestDx + 3, Math.min(63, bestDx + 27), bestDy - 12, bestDy + 12);
        else if (bestDx <= -36 && bestDx > -63) searchBox(Math.max(-63, bestDx - 27), bestDx - 3, bestDy - 12, bestDy + 12);
        else if (bestDy >= 36 && bestDy < 63) searchBox(bestDx - 12, bestDx + 12, bestDy + 3, Math.min(63, bestDy + 27));
        else if (bestDy <= -36 && bestDy > -63) searchBox(bestDx - 12, bestDx + 12, Math.max(-63, bestDy - 27), bestDy - 3);
        else break;
      }
      for (let dy = bestDy - 2; dy <= bestDy + 2; dy++) {
        for (let dx = bestDx - 2; dx <= bestDx + 2; dx++) {
          const s = score(dx, dy);
          if (s < bestScore) { bestScore = s; bestDx = dx; bestDy = dy; }
        }
      }
      return { dx: bestDx, dy: bestDy };
    };
    for (let col = 0; col < layout.cols; col++) {
      const colPositions = positions.filter((p) => p.col === col);
      if (colPositions.length === 0) continue;
      const half = Math.ceil(perCol / 2);
      const top = colPositions.filter((p) => p.row < half);
      const bottom = colPositions.filter((p) => p.row >= half);
      const shiftTop = findShift(top.length ? top : colPositions);
      const shiftBottom = findShift(bottom.length ? bottom : colPositions);
      const rowTop = (half - 1) / 2;
      const rowBottom = half + (perCol - half - 1) / 2;
      for (const p of colPositions) {
        const t = rowBottom > rowTop
          ? Math.min(1, Math.max(0, (p.row - rowTop) / (rowBottom - rowTop)))
          : 0;
        p.bx += shiftTop.dx + (shiftBottom.dx - shiftTop.dx) * t;
        p.by += shiftTop.dy + (shiftBottom.dy - shiftTop.dy) * t;
      }
    }
  }
  const posByQ = {};
  for (const p of positions) {
    if (!posByQ[p.qIdx]) posByQ[p.qIdx] = {};
    posByQ[p.qIdx][p.bIdx] = p;
  }

  for (let qIdx = 0; qIdx < objectiveCount; qIdx++) {
    const fillRatios = {};
    const markMetrics = {};
    for (let bIdx = 0; bIdx < BUBBLE_LABELS.length; bIdx++) {
      const p = posByQ[qIdx][bIdx];
      const mark = measureFillRatioAdaptive(imageData, p.bx, p.by, bubbleDiameter / 2, A4_W, A4_H);
      fillRatios[BUBBLE_LABELS[bIdx]] = mark.ratio;
      markMetrics[BUBBLE_LABELS[bIdx]] = mark;
    }
    let sorted = BUBBLE_LABELS.map((l) => ({ label: l, ratio: fillRatios[l] })).sort((a, b) => b.ratio - a.ratio);
    // Recentragem local da marca principal parcial: procura o centro
    // real da tinta a ±30% do diâmetro. Só aceita se a cobertura
    // saltar para sólida (≥0,62) — X/rasura não chega lá recentrado.
    if (sorted[0].ratio >= 0.15 && sorted[0].ratio < 0.68) {
      const pTop = posByQ[qIdx][BUBBLE_LABELS.indexOf(sorted[0].label)];
      const thr = (markMetrics[sorted[0].label] || {}).threshold ?? 128;
      let best = { ratio: sorted[0].ratio, bx: pTop.bx, by: pTop.by };
      for (let oy = -0.3; oy <= 0.301; oy += 0.1) {
        for (let ox = -0.3; ox <= 0.301; ox += 0.1) {
          if (ox === 0 && oy === 0) continue;
          const bx = pTop.bx + ox * bubbleDiameter, by = pTop.by + oy * bubbleDiameter;
          const ratio = fastDarkRatio(imageData, bx, by, bubbleDiameter / 2, thr);
          if (ratio > best.ratio) best = { ratio, bx, by };
        }
      }
      if (best.ratio >= 0.62 && best.ratio > sorted[0].ratio + 0.15) {
        const mark = measureFillRatioAdaptive(imageData, best.bx, best.by, bubbleDiameter / 2, A4_W, A4_H);
        fillRatios[sorted[0].label] = mark.ratio;
        markMetrics[sorted[0].label] = mark;
        pTop.bx = best.bx; pTop.by = best.by;
        sorted = BUBBLE_LABELS.map((l) => ({ label: l, ratio: fillRatios[l] })).sort((a, b) => b.ratio - a.ratio);
      }
    }
    const top1 = sorted[0], top2 = sorted[1];
    let status = 'blank', selectedLabel = null, confidence = 0;
    // Mesmos limiares de omr-processor.ts (ajustes 2026-12-07, validados no
    // harness de 11 variantes — ver detectBubbles lá para a justificativa
    // medida de cada regra). Manter os dois arquivos sincronizados: o fluxo
    // do celular usa ESTE worker, não o processador da thread principal.
    const FILL_THRESHOLD = 0.45, DOUBLE_THRESHOLD = 0.35, DOUBTFUL_MARGIN = 0.12;
    const LIGHT_FILL_MIN = 0.3, LIGHT_FILL_MAX_SECOND = 0.2, LIGHT_FILL_MARGIN = 0.15;
    // Rasura/X (2026-12-13, precisão): cobertura parcial da bolha com
    // tinta vazando para fora do anel ou setores muito desiguais NÃO é
    // preenchimento — é rasurada/duvidosa (errada se ficar assim, só
    // pontua com confirmação do professor na revisão). Medido na folha
    // teste exame1: X ratio 0,39–0,42, anel externo 0,15, setor mínimo
    // 0,27–0,36; preenchida sólida ratio 1,00, anel externo 0,03.
    // Antes o X caía em "marca leve inequívoca" e lia como simples.
    const topMark = markMetrics[top1.label] || { annulus: 0, minSector: 1 };
    const isScratch = top1.ratio >= 0.18 && top1.ratio < 0.68 &&
      (topMark.annulus >= 0.09 || (top1.ratio >= 0.25 && topMark.minSector <= top1.ratio * 0.72));
    const isDouble = top1.ratio >= FILL_THRESHOLD &&
      (top2.ratio >= 0.5 || (top2.ratio >= DOUBLE_THRESHOLD && top1.ratio - top2.ratio < 0.25));
    if (isDouble) { status = 'double'; selectedLabel = null; confidence = 0.3; }
    else if (isScratch) { status = 'doubtful'; selectedLabel = top1.label; confidence = 0.35; }
    else if (top1.ratio >= FILL_THRESHOLD) {
      // "Dupla" só quando o segundo colocado é marca sólida (≥0,50) ou marca
      // forte logo atrás (≥0,35 com margem < 0,25). Borrão ao lado de marca
      // forte não é segunda resposta — aceita a forte.
      if (top1.ratio - top2.ratio < DOUBTFUL_MARGIN) { status = 'doubtful'; selectedLabel = top1.label; confidence = 0.5; }
      else { status = 'filled'; selectedLabel = top1.label; confidence = Math.min(top1.ratio, 0.99); }
    } else if (top1.ratio >= LIGHT_FILL_MIN && top2.ratio < LIGHT_FILL_MAX_SECOND && top1.ratio - top2.ratio >= LIGHT_FILL_MARGIN) {
      // Marca leve mas inequívoca: um só sinal claro, resto em nível de ruído.
      status = 'filled'; selectedLabel = top1.label; confidence = 0.7;
    } else if (top1.ratio >= 0.25) { status = 'doubtful'; selectedLabel = top1.label; confidence = 0.4; }
    else { status = 'blank'; selectedLabel = null; confidence = 0.9; }
    const bubblePositions = {};
    for (let bIdx = 0; bIdx < BUBBLE_LABELS.length; bIdx++) {
      const pp = posByQ[qIdx][bIdx];
      bubblePositions[BUBBLE_LABELS[bIdx]] = { x: pp.bx / A4_W, y: pp.by / A4_H };
    }
    answers.push({ questionNumber: qIdx + 1, selectedLabel, status, confidence, fillRatios, bubblePositions });
  }
  return answers;
}

// Fração escura rápida (mesmo limiar já calculado) para recentrar a
// marca: bolha sólida amostrada fora do centro por erro residual de
// perspectiva tem cobertura parcial e caía como rasura/duvidosa
// (2026-12-13: Q01/Q02 sólidas a 35%). Recentrar no máximo de tinta
// devolve a cobertura real; X recentrado continua parcial.
function fastDarkRatio(imageData, cx, cy, radius, threshold) {
  const r = Math.max(3, radius * 0.7);
  const data = imageData.data, W = imageData.width, H = imageData.height;
  let dark = 0, total = 0;
  for (let py = Math.max(0, Math.floor(cy - r)); py <= Math.min(H - 1, Math.ceil(cy + r)); py++) {
    for (let px = Math.max(0, Math.floor(cx - r)); px <= Math.min(W - 1, Math.ceil(cx + r)); px++) {
      const dx = px - cx, dy = py - cy;
      if (dx * dx + dy * dy > r * r) continue;
      const i = (py * W + px) * 4;
      total++;
      if ((data[i] + data[i + 1] + data[i + 2]) / 3 < threshold) dark++;
    }
  }
  return total ? dark / total : 0;
}

function measureFillRatioAdaptive(imageData, cx, cy, radius, canvasW, canvasH) {
  const r = Math.max(3, radius * 0.7);
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(canvasW, Math.ceil(cx + r));
  const y1 = Math.min(canvasH, Math.ceil(cy + r));
  const w = x1 - x0, h = y1 - y0;
  if (w <= 0 || h <= 0) return 0;
  const data = imageData.data;

  // Pass 1: collect brightness values inside the bubble circle, com o
  // setor (8 fatias) de cada pixel — preenchimento sólido cobre todos
  // os setores; X/rasura deixa setores claros.
  const brightnessValues = [];
  const sectorOf = [];
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const dx = px - (cx - x0), dy = py - (cy - y0);
      if (dx * dx + dy * dy > r * r) continue;
      const idx = ((y0 + py) * canvasW + (x0 + px)) * 4;
      const brightness = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
      brightnessValues.push(brightness);
      sectorOf.push(Math.floor(((Math.atan2(-dy, dx) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 4)) % 8);
    }
  }
  if (brightnessValues.length === 0) return { ratio: 0, annulus: 0, minSector: 0, threshold: 128 };

  // Pass 2: sample the local background from a ring OUTSIDE the bubble
  // (1.3x-2.0x the bubble radius). The old ring (0.7x-1.26x) overlapped the
  // bubble itself, so a filled bubble dragged its own background average
  // down and the threshold collapsed to 80 — pencil marks (~100-140)
  // were missed and every answer read as blank.
  const bgInner = radius * 1.3;
  const bgOuter = radius * 2.0;
  const bgX0 = Math.max(0, Math.floor(cx - bgOuter));
  const bgY0 = Math.max(0, Math.floor(cy - bgOuter));
  const bgX1 = Math.min(canvasW, Math.ceil(cx + bgOuter));
  const bgY1 = Math.min(canvasH, Math.ceil(cy + bgOuter));
  const bgBrightness = [];
  for (let py = bgY0; py < bgY1; py++) {
    for (let px = bgX0; px < bgX1; px++) {
      const dx = px - cx, dy = py - cy;
      const distSq = dx * dx + dy * dy;
      if (distSq < bgInner * bgInner || distSq > bgOuter * bgOuter) continue;
      const idx = (py * canvasW + px) * 4;
      const brightness = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
      bgBrightness.push(brightness);
    }
  }

  // Background by MEDIAN, not mean (same as omr-processor.ts): the ring
  // crosses table grid lines and question-number digits, and those dark
  // pixels drag a mean down enough to hide a light mark on a dark photo.
  // The median ignores the few dark line pixels and tracks the paper.
  let bgMedian = 240; // default white background
  if (bgBrightness.length > 0) {
    const sortedBg = [...bgBrightness].sort((a, b) => a - b);
    const mid = Math.floor(sortedBg.length / 2);
    bgMedian = sortedBg.length % 2 === 0 ? (sortedBg[mid - 1] + sortedBg[mid]) / 2 : sortedBg[mid];
  }

  // Relative threshold: a pixel counts as dark when it is at least 50 gray
  // levels darker than the surrounding paper (floor 40 so the threshold
  // never collapses on near-black photos). The old rule max(80, bgAvg−80)
  // required an 80-level gap and floored at 80: on a dark photo (paper
  // ~140, pencil mark ~82) the mark never counted, and a light pencil mark
  // (~168 on paper ~240) sat just above the ~160 effective threshold and
  // read as blank. A real mark is 80–200 levels darker than paper; paper
  // noise is only a few levels, so a 50-level gap is a safe margin.
  const adaptiveThreshold = Math.max(40, bgMedian - 50);

  let darkPixels = 0;
  const sectorDark = new Array(8).fill(0);
  const sectorTotal = new Array(8).fill(0);
  for (let i = 0; i < brightnessValues.length; i++) {
    sectorTotal[sectorOf[i]]++;
    if (brightnessValues[i] < adaptiveThreshold) { darkPixels++; sectorDark[sectorOf[i]]++; }
  }
  const sectorRatios = sectorTotal.map((t, i) => (t ? sectorDark[i] / t : 0));
  const minSector = Math.min(...sectorRatios);

  // Tinta FORA da bolha (anel 1,08–1,5× o raio): X e rasura vazam para
  // fora; preenchimento sólido fica dentro (só o anel impresso e as
  // linhas da grade, ~0,03 medido). Mesmo limiar adaptativo.
  let annTotal = 0, annDark = 0;
  const annInner = radius * 1.08, annOuter = radius * 1.5;
  const annX0 = Math.max(0, Math.floor(cx - annOuter)), annX1 = Math.min(canvasW, Math.ceil(cx + annOuter));
  const annY0 = Math.max(0, Math.floor(cy - annOuter)), annY1 = Math.min(canvasH, Math.ceil(cy + annOuter));
  for (let py = annY0; py < annY1; py++) {
    for (let px = annX0; px < annX1; px++) {
      const dx = px - cx, dy = py - cy;
      const distSq = dx * dx + dy * dy;
      if (distSq < annInner * annInner || distSq > annOuter * annOuter) continue;
      const idx = (py * canvasW + px) * 4;
      const brightness = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
      annTotal++;
      if (brightness < adaptiveThreshold) annDark++;
    }
  }
  const annulus = annTotal ? annDark / annTotal : 0;

  return { ratio: darkPixels / brightnessValues.length, annulus, minSector, threshold: adaptiveThreshold };
}

// ─── Annotation drawing ────────────────────────────────────────────────────────
function drawAnnotationsInWorker(imageData, answers, objectiveCount, variant) {
  variant = variant || 'oficial';
  const layout = LAYOUTS[variant] || LAYOUTS.oficial;
  const A4_W = imageData.width, A4_H = imageData.height;
  const annotated = new ImageData(new Uint8ClampedArray(imageData.data), A4_W, A4_H);
  const data = annotated.data;
  const mmToPx = (mm) => (mm / 210) * A4_W;
  // Same variant geometry as detectBubblesInWorker above.
  const padLeft = mmToPx(layout.padLeftMm);
  const tableTopY = mmToPx(layout.tableTopMm);
  const headerHeight = mmToPx(layout.headerHeightMm);
  const bubbleDiameter = mmToPx(layout.bubbleDiameterMm), bubbleSpacing = mmToPx(layout.bubbleSpacingMm), rowHeight = mmToPx(layout.rowHeightMm), colGap = mmToPx(layout.colGapMm);
  const colWidth = mmToPx(layout.colWidthMm);
  const qNumWidth = mmToPx(layout.qNumWidthMm);
  const perCol = Math.ceil(objectiveCount / layout.cols);
  function drawCircle(cx, cy, radius, r, g, b, alpha) {
    const rSq = radius * radius;
    const x0 = Math.max(0, Math.floor(cx - radius)), y0 = Math.max(0, Math.floor(cy - radius));
    const x1 = Math.min(A4_W, Math.ceil(cx + radius)), y1 = Math.min(A4_H, Math.ceil(cy + radius));
    for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) {
      const dx = px - cx, dy = py - cy, distSq = dx * dx + dy * dy;
      if (distSq <= rSq && distSq >= (radius - 2) * (radius - 2)) {
        const idx = (py * A4_W + px) * 4;
        data[idx] = Math.round(data[idx] * (1 - alpha) + r * alpha);
        data[idx + 1] = Math.round(data[idx + 1] * (1 - alpha) + g * alpha);
        data[idx + 2] = Math.round(data[idx + 2] * (1 - alpha) + b * alpha);
      }
    }
  }
  for (const ans of answers) {
    const col = Math.floor((ans.questionNumber - 1) / perCol);
    const row = (ans.questionNumber - 1) % perCol;
    const colX = padLeft + col * (colWidth + colGap);
    const bubblesStartX = colX + qNumWidth;
    const rowTopY = tableTopY + headerHeight + row * rowHeight;
    for (let bIdx = 0; bIdx < BUBBLE_LABELS.length; bIdx++) {
      const refined = ans.bubblePositions && ans.bubblePositions[BUBBLE_LABELS[bIdx]];
      const bx = refined ? refined.x * A4_W : bubblesStartX + bIdx * bubbleSpacing + bubbleSpacing / 2;
      const by = refined ? refined.y * A4_H : rowTopY + rowHeight / 2;
      let r = 200, g = 200, b = 200, alpha = 0.6;
      if (ans.selectedLabel === BUBBLE_LABELS[bIdx]) {
        if (ans.status === 'filled') { r = 0; g = 180; b = 0; alpha = 0.8; }
        else if (ans.status === 'doubtful') { r = 255; g = 0; b = 0; alpha = 0.9; } // vermelho = conferir
        else if (ans.status === 'double') { r = 255; g = 0; b = 0; alpha = 0.8; }
      } else if (ans.status === 'double') {
        const ratio = ans.fillRatios[BUBBLE_LABELS[bIdx]] ?? 0;
        if (ratio > 0.35) { r = 255; g = 0; b = 0; alpha = 0.6; }
      }
      drawCircle(bx, by, bubbleDiameter / 2 + 2, r, g, b, alpha);
    }
  }
  return annotated;
}

let cancelRequested = false;
let processChain = Promise.resolve();

self.onmessage = function (e) {
  const msg = e.data;
  if (msg.type === 'cancel') {
    cancelRequested = true;
    if (opencvWorker) { try { opencvWorker.terminate(); } catch (e2) {} opencvWorker = null; opencvWorkerReady = null; }
    return;
  }
  if (msg.type === 'warmup') {
    // Pré-aquecimento (2026-12-08): carrega jsQR e o OpenCV em segundo
    // plano, para a primeira leitura não pagar o download/compilação do
    // WASM (só o opencv.js tem ~11 MB). loadJsQR/initOpenCVWorker guardam
    // as promises em cache, então o 'process' posterior reutiliza o mesmo
    // carregamento e fica instantâneo. Falha aqui não quebra nada: o
    // process tenta carregar de novo normalmente.
    Promise.all([loadJsQR(), initOpenCVWorker()]).then(
      () => self.postMessage({ type: 'warmup-ready' }),
      (err) => self.postMessage({ type: 'warmup-error', message: err.message || String(err) }),
    );
    return;
  }
  if (msg.type !== 'process') return;
  cancelRequested = false;
  const { imageData, objectiveCount, returnDiagnostics } = msg;
  // Variante da folha: 'oficial' | 'celular' | 'auto' (padrão). Em 'auto',
  // a versão do QR decide (2.0 oficial, 3.0 otimizada); sem QR, tentam-se
  // as duas geometrias e fica a que encontrou mais marcas.
  const requestedVariant = msg.variant || 'auto';
  const warnings = [];
  const sendProgress = (step, label) => self.postMessage({ type: 'progress', step, label });

  // Lê as bolhas com a geometria da variante resolvida (ou tentativa
  // dupla quando a variante é desconhecida). Devolve variante + respostas.
  function readBubbles(img, knownVariant) {
    if (knownVariant) {
      return { variant: knownVariant, answers: detectBubblesInWorker(img, objectiveCount, knownVariant) };
    }
    const officialAnswers = detectBubblesInWorker(img, objectiveCount, 'oficial');
    const mobileAnswers = detectBubblesInWorker(img, objectiveCount, 'celular');
    if (scoreBubbleAnswers(mobileAnswers) > scoreBubbleAnswers(officialAnswers)) {
      warnings.push('QR não detectado: folha identificada como otimizada p/ celular pela posição das marcas.');
      return { variant: 'celular', answers: mobileAnswers };
    }
    return { variant: 'oficial', answers: officialAnswers };
  }

  // Fila serial: duas leituras ao mesmo tempo cruzavam as respostas do
  // loader do OpenCV (handlers sem id) e uma podia nunca responder.
  const runProcess = async () => {
    try {

      // FIX 1: Detect QR on ORIGINAL image first (before perspective correction)
      sendProgress('qr', 'Detectando QR Code (imagem original)');
      let qrResult = { payload: null, examId: null, version: null };
      try {
        const jsqrFn = await loadJsQR();
        qrResult = detectQRInWorker(imageData, jsqrFn);
        if (qrResult.payload) {
          sendProgress('qr_found', 'QR Code detectado na imagem original');
        } else {
          warnings.push('QR Code não detectado na imagem original.');
        }
      } catch (err) { warnings.push('jsQR: ' + (err.message || err)); }

      if (qrResult.version && CARTAO_VERSIONS.indexOf(qrResult.version) === -1) {
        warnings.push('Versão do cartão: ' + qrResult.version + ' (esperada: ' + CARTAO_VERSIONS.join(' ou ') + ').');
      }

      if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');

      // Variante conhecida até aqui: explícita > versão do QR. O tamanho
      // do marcador vai para o loader do OpenCV (10mm oficial, 14mm
      // otimizada); sem variante conhecida, 10mm — o filtro aceita 6–16mm.
      const explicitVariant = (requestedVariant === 'oficial' || requestedVariant === 'celular') ? requestedVariant : null;
      const qrVariant = variantFromVersion(qrResult.version);
      const knownVariant = explicitVariant || qrVariant;
      const markerMm = knownVariant ? LAYOUTS[knownVariant].markerInnerMm : 10;

      // OpenCV perspective correction
      let workingImageData = imageData;
      let cornerMarkers = null;
      let cornerDiagnostics = null;
      let alignment = { method: 'none', quality: 0 };
      try {
        sendProgress('opencv_load', 'Carregando OpenCV');
        await initOpenCVWorker();
        sendProgress('opencv_init', 'Inicializando WASM');
        if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');
        sendProgress('corners', 'Identificando marcadores');
        const openCVResult = await processWithOpenCV(imageData, returnDiagnostics, markerMm, knownVariant);
        cornerMarkers = openCVResult.cornerMarkers;
        cornerDiagnostics = openCVResult.diagnostics || null;
        alignment = openCVResult.alignment || alignment;
        if (cornerMarkers) {
          if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');
          sendProgress('perspective', 'Corrigindo perspectiva');
          if (openCVResult.correctedImageData) {
            workingImageData = openCVResult.correctedImageData;
            if (!qrResult.payload) {
              sendProgress('qr_retry', 'Tentando QR na imagem corrigida');
              try {
                const jsqrFn = await loadJsQR();
                const qrRetry = detectQRInWorker(workingImageData, jsqrFn);
                if (qrRetry.payload) {
                  qrResult = qrRetry;
                  sendProgress('qr_found', 'QR Code detectado na imagem corrigida');
                } else {
                  warnings.push('QR Code também não detectado após correção de perspectiva.');
                }
              } catch (err) { /* QR retry failed, keep original result */ }
            }
          } else {
            warnings.push('Correção de perspectiva falhou. Usando imagem original.');
          }
        } else {
          warnings.push('Marcadores de canto não encontrados. Processando sem correção de perspectiva.');
        }
      } catch (err) {
        if (err.message && err.message.includes('cancelado')) throw err;
        warnings.push('OpenCV: ' + (err.message || err) + '. Prosseguindo sem correção de perspectiva.');
      }

      if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');

      sendProgress('bubbles', 'Lendo bolhas');
      let readResult, usedImage;
      if (workingImageData !== imageData) {
        readResult = readBubbles(workingImageData, knownVariant);
        usedImage = 'corrected';
      } else {
        readResult = readBubbles(imageData, knownVariant);
        usedImage = 'original';
      }
      let answers = readResult.answers;
      let sheetVariant = readResult.variant;

      // Fallback: if most answers came out blank, the photo is probably
      // noisy (screen moiré, glare, sensor noise) — retry the fill sampling
      // on a blurred copy, which averages the interference out, and keep
      // whichever pass found more marked bubbles.
      const blankCount = answers.filter((a) => a.status === 'blank').length;
      if (blankCount > objectiveCount / 2) {
        sendProgress('bubbles_retry', 'Foto com ruído — tentando leitura com suavização');
        const blurredWorking = blurImage(workingImageData);
        if (blurredWorking) {
          const retryAnswers = detectBubblesInWorker(blurredWorking, objectiveCount, sheetVariant);
          const retryBlanks = retryAnswers.filter((a) => a.status === 'blank').length;
          if (retryBlanks < blankCount) {
            answers = retryAnswers;
            warnings.push('Leitura refeita com suavização de ruído (foto da tela).');
          }
        }
      }

      if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');

      sendProgress('annotation', 'Gerando visualização');
      const annotateImage = (usedImage === 'corrected') ? workingImageData : imageData;
      const annotatedImageData = drawAnnotationsInWorker(annotateImage, answers, objectiveCount, sheetVariant);

      // Travas de sanidade (2026-12-12): nunca entregar leitura
      // desalinhada como válida. A tela rejeita por estes códigos —
      // não por texto livre de aviso, que foi o furo anterior (erro
      // do OpenCV e marcadores estimados passavam sem rejeição).
      if (!cornerMarkers || alignment.method === 'none' ||
          (sheetVariant === 'celular' && alignment.quality < 0.75)) {
        warnings.push('ALINHAMENTO_NAO_CONFIRMADO: método=' + alignment.method +
          ' qualidade=' + Number(alignment.quality || 0).toFixed(2));
      }
      // QR de folha de teste antiga (ID zerado): não é avaliação real.
      if (qrResult.examId === '00000000-0000-0000-0000-000000000000' ||
          (qrResult.payload && /^OP[0-9]:A+$/.test(qrResult.payload.trim()))) {
        warnings.push('QR_TESTE_ZERADO: folha de teste antiga, sem avaliação vinculada.');
      }
      // Leitura implausível: brancos+duvidosas dominando = desalinhamento
      // provável, mesmo com warp. A tela pede nova captura.
      const implausible = answers.filter((a) => a.status === 'blank' || a.status === 'doubtful').length;
      const doubles = answers.filter((a) => a.status === 'double').length;
      if (objectiveCount >= 10 && (implausible >= Math.ceil(objectiveCount * 0.6) || doubles >= Math.ceil(objectiveCount * 0.5))) {
        warnings.push('LEITURA_IMPLAUSIVEL: ' + implausible + '/' + objectiveCount + ' em branco ou duvidosas, ' + doubles + ' duplas.');
      }

      sendProgress('done', 'Concluído');
      warnings.push('Bubble detection used: ' + usedImage + ' image');
      self.postMessage({
        type: 'result', success: true, answers, warnings,
        qrPayload: qrResult.payload, examId: qrResult.examId, cardVersion: qrResult.version,
        sheetVariant, cornerMarkers, annotatedImageData, cornerDiagnostics, alignment,
      }, [annotatedImageData.data.buffer]);
    } catch (err) {
      self.postMessage({ type: 'error', message: err.message || String(err) });
    }
  };
  processChain = processChain.then(runProcess, runProcess);
};
