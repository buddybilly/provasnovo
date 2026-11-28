/**
 * OMR Web Worker — isolates all OMR processing from the main thread.
 *
 * This worker handles QR detection (jsQR), bubble detection, and annotation
 * drawing. OpenCV-dependent operations (corner marker detection + perspective
 * correction) are delegated to a separate tiny worker (opencv-loader-worker.js)
 * because cv.then() only fires reliably in small workers in Chromium headless.
 *
 * Messages in:  { type: 'process', imageData, width, height, objectiveCount }
 *               { type: 'cancel' }
 * Messages out: { type: 'progress', step, label }
 *               { type: 'result', success, answers, warnings, qrPayload, ... }
 *               { type: 'error', message }
 */

const JSQR_URLS = ['/jsQR.js', 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js'];
const BUBBLE_LABELS = ['A', 'B', 'C', 'D', 'E'];
const CARTAO_VERSION = '1.0';
const COLS = 2;

let jsqrReady = null;
let opencvWorker = null;
let opencvWorkerReady = null;

function loadJsQR() {
  if (jsqrReady) return jsqrReady;
  jsqrReady = new Promise((resolve, reject) => {
    try {
      if (typeof jsQR !== 'undefined') { resolve(jsQR); return; }
      let loaded = false;
      for (const url of JSQR_URLS) {
        try { importScripts(url); loaded = true; break; } catch (e) {}
      }
      if (!loaded) throw new Error('Não foi possível carregar jsQR');
      if (typeof jsQR !== 'undefined') { resolve(jsQR); return; }
      let attempts = 0;
      const check = () => {
        if (typeof jsQR !== 'undefined') { resolve(jsQR); return; }
        if (++attempts > 50) { reject(new Error('jsQR não pôde ser carregado')); return; }
        setTimeout(check, 50);
      };
      check();
    } catch (err) {
      jsqrReady = null;
      reject(new Error('jsQR não pôde ser carregado: ' + (err.message || err)));
    }
  });
  return jsqrReady;
}

function initOpenCVWorker() {
  if (opencvWorkerReady) return opencvWorkerReady;
  opencvWorkerReady = new Promise((resolve, reject) => {
    try {
      opencvWorker = new Worker('/opencv-loader-worker.js');
      const timeout = setTimeout(() => {
        reject(new Error('OpenCV loader worker timeout (45s)'));
      }, 45000);

      opencvWorker.onmessage = (e) => {
        const msg = e.data;
        if (msg.type === 'ready') {
          clearTimeout(timeout);
          resolve();
        } else if (msg.type === 'error') {
          clearTimeout(timeout);
          reject(new Error(msg.message));
        }
      };
      opencvWorker.onerror = (e) => {
        clearTimeout(timeout);
        reject(new Error('OpenCV loader worker error: ' + (e.message || 'unknown')));
      };
      opencvWorker.postMessage({ type: 'init' });
    } catch (err) {
      reject(new Error('Não foi possível criar OpenCV loader worker: ' + (err.message || err)));
    }
  });
  return opencvWorkerReady;
}

function processWithOpenCV(imageData) {
  return new Promise((resolve, reject) => {
    if (!opencvWorker) { reject(new Error('OpenCV worker not initialized')); return; }

    const timeout = setTimeout(() => {
      reject(new Error('OpenCV processing timeout (30s)'));
    }, 30000);

    const handler = (e) => {
      const msg = e.data;
      if (msg.type === 'result') {
        clearTimeout(timeout);
        opencvWorker.removeEventListener('message', handler);
        resolve({ cornerMarkers: msg.cornerMarkers, correctedImageData: msg.correctedImageData });
      } else if (msg.type === 'error') {
        clearTimeout(timeout);
        opencvWorker.removeEventListener('message', handler);
        reject(new Error(msg.message));
      }
    };
    opencvWorker.addEventListener('message', handler);

    const copy = new ImageData(new Uint8ClampedArray(imageData.data), imageData.width, imageData.height);
    opencvWorker.postMessage(
      { type: 'process', imageData: copy, width: copy.width, height: copy.height },
      [copy.data.buffer]
    );
  });
}

function detectQRInWorker(imageData, jsqrFn) {
  const code = jsqrFn(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'attemptBoth',
  });
  if (!code || !code.data) return { payload: null, examId: null, version: null };
  const payload = code.data;
  const parts = payload.split('|');
  let examId = null;
  let version = null;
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

function detectBubblesInWorker(imageData, objectiveCount) {
  const A4_W = imageData.width;
  const A4_H = imageData.height;
  const mmToPx = (mm) => (mm / 210) * A4_W;
  const padLeft = mmToPx(14);
  const padTop = mmToPx(16);
  const contentWidth = A4_W - padLeft - mmToPx(14);
  const gridTopOffset = mmToPx(100);
  const bubbleDiameter = mmToPx(7);
  const bubbleSpacing = mmToPx(12);
  const rowHeight = mmToPx(12);
  const colGap = mmToPx(20);
  const colWidth = (contentWidth - colGap) / 2;
  const perCol = Math.ceil(objectiveCount / COLS);

  const answers = [];
  for (let qIdx = 0; qIdx < objectiveCount; qIdx++) {
    const col = Math.floor(qIdx / perCol);
    const rowInCol = qIdx % perCol;
    const colX = padLeft + col * (colWidth + colGap);
    const qNumWidth = mmToPx(10);
    const bubblesStartX = colX + qNumWidth + (A4_W >= 1240 ? 8 : Math.round(8 * A4_W / 1240));
    const rowY = padTop + gridTopOffset + rowInCol * rowHeight;
    const fillRatios = {};
    for (let bIdx = 0; bIdx < BUBBLE_LABELS.length; bIdx++) {
      const bx = bubblesStartX + bIdx * bubbleSpacing + bubbleDiameter / 2;
      const by = rowY + bubbleDiameter / 2;
      fillRatios[BUBBLE_LABELS[bIdx]] = measureFillRatioInWorker(imageData, bx, by, bubbleDiameter / 2, A4_W, A4_H);
    }
    const sorted = BUBBLE_LABELS.map((l) => ({ label: l, ratio: fillRatios[l] })).sort((a, b) => b.ratio - a.ratio);
    const top1 = sorted[0];
    const top2 = sorted[1];
    let status = 'blank';
    let selectedLabel = null;
    let confidence = 0;
    const FILL_THRESHOLD = 0.45;
    const DOUBLE_THRESHOLD = 0.35;
    const DOUBTFUL_MARGIN = 0.12;
    if (top1.ratio >= FILL_THRESHOLD) {
      if (top2.ratio >= DOUBLE_THRESHOLD) { status = 'double'; selectedLabel = null; confidence = 0.3; }
      else if (top1.ratio - top2.ratio < DOUBTFUL_MARGIN) { status = 'doubtful'; selectedLabel = top1.label; confidence = 0.5; }
      else { status = 'filled'; selectedLabel = top1.label; confidence = Math.min(top1.ratio, 0.99); }
    } else if (top1.ratio >= 0.25) { status = 'doubtful'; selectedLabel = top1.label; confidence = 0.4; }
    else { status = 'blank'; selectedLabel = null; confidence = 0.9; }
    answers.push({ questionNumber: qIdx + 1, selectedLabel, status, confidence, fillRatios });
  }
  return answers;
}

function measureFillRatioInWorker(imageData, cx, cy, radius, canvasW, canvasH) {
  const r = Math.max(3, radius * 0.7);
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(canvasW, Math.ceil(cx + r));
  const y1 = Math.min(canvasH, Math.ceil(cy + r));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return 0;
  const data = imageData.data;
  let darkPixels = 0;
  let totalPixels = 0;
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const dx = px - (cx - x0);
      const dy = py - (cy - y0);
      if (dx * dx + dy * dy > r * r) continue;
      totalPixels++;
      const idx = ((y0 + py) * canvasW + (x0 + px)) * 4;
      const brightness = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
      if (brightness < 100) darkPixels++;
    }
  }
  return totalPixels > 0 ? darkPixels / totalPixels : 0;
}

function drawAnnotationsInWorker(imageData, answers, objectiveCount) {
  const A4_W = imageData.width;
  const A4_H = imageData.height;
  const annotated = new ImageData(new Uint8ClampedArray(imageData.data), A4_W, A4_H);
  const data = annotated.data;
  const mmToPx = (mm) => (mm / 210) * A4_W;
  const padLeft = mmToPx(14);
  const padTop = mmToPx(16);
  const contentWidth = A4_W - padLeft - mmToPx(14);
  const gridTopOffset = mmToPx(100);
  const bubbleDiameter = mmToPx(7);
  const bubbleSpacing = mmToPx(12);
  const rowHeight = mmToPx(12);
  const colGap = mmToPx(20);
  const colWidth = (contentWidth - colGap) / 2;
  const perCol = Math.ceil(objectiveCount / COLS);

  function drawCircle(cx, cy, radius, r, g, b, alpha) {
    const rSq = radius * radius;
    const x0 = Math.max(0, Math.floor(cx - radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const x1 = Math.min(A4_W, Math.ceil(cx + radius));
    const y1 = Math.min(A4_H, Math.ceil(cy + radius));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const dx = px - cx;
        const dy = py - cy;
        const distSq = dx * dx + dy * dy;
        if (distSq <= rSq && distSq >= (radius - 2) * (radius - 2)) {
          const idx = (py * A4_W + px) * 4;
          data[idx] = Math.round(data[idx] * (1 - alpha) + r * alpha);
          data[idx + 1] = Math.round(data[idx + 1] * (1 - alpha) + g * alpha);
          data[idx + 2] = Math.round(data[idx + 2] * (1 - alpha) + b * alpha);
        }
      }
    }
  }

  for (const ans of answers) {
    const col = Math.floor((ans.questionNumber - 1) / perCol);
    const row = (ans.questionNumber - 1) % perCol;
    const colX = padLeft + col * (colWidth + colGap);
    const qNumWidth = mmToPx(10);
    const bubblesStartX = colX + qNumWidth + (A4_W >= 1240 ? 8 : Math.round(8 * A4_W / 1240));
    const rowY = padTop + gridTopOffset + row * rowHeight;
    for (let bIdx = 0; bIdx < BUBBLE_LABELS.length; bIdx++) {
      const bx = bubblesStartX + bIdx * bubbleSpacing + bubbleDiameter / 2;
      const by = rowY + bubbleDiameter / 2;
      let r = 200, g = 200, b = 200, alpha = 0.6;
      if (ans.selectedLabel === BUBBLE_LABELS[bIdx]) {
        if (ans.status === 'filled') { r = 0; g = 180; b = 0; alpha = 0.8; }
        else if (ans.status === 'doubtful') { r = 255; g = 165; b = 0; alpha = 0.8; }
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

self.onmessage = function (e) {
  const msg = e.data;
  if (msg.type === 'cancel') {
    cancelRequested = true;
    if (opencvWorker) {
      try { opencvWorker.terminate(); } catch (e2) {}
      opencvWorker = null;
      opencvWorkerReady = null;
    }
    return;
  }
  if (msg.type !== 'process') return;

  cancelRequested = false;
  const { imageData, width, height, objectiveCount } = msg;
  const warnings = [];
  const sendProgress = (step, label) => { self.postMessage({ type: 'progress', step, label }); };

  (async () => {
    try {
      if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');

      sendProgress('qr', 'Detectando QR Code');
      let qrResult = { payload: null, examId: null, version: null };
      try {
        const jsqrFn = await loadJsQR();
        qrResult = detectQRInWorker(imageData, jsqrFn);
      } catch (err) {
        warnings.push('jsQR não pôde ser carregado: ' + (err.message || err));
      }

      if (!qrResult.payload) {
        warnings.push('QR Code não detectado. O processamento continuará, mas a identificação automática do cartão não foi possível.');
      }
      if (qrResult.version && qrResult.version !== CARTAO_VERSION) {
        warnings.push('Versão do cartão detectada: ' + qrResult.version + '. Este leitor espera versão ' + CARTAO_VERSION + '. Pode haver incompatibilidade de layout.');
      }

      if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');

      let workingImageData = imageData;
      let cornerMarkers = null;

      try {
        sendProgress('opencv_load', 'Carregando biblioteca OpenCV');
        await initOpenCVWorker();
        sendProgress('opencv_init', 'Inicializando WASM');

        if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');

        sendProgress('corners', 'Identificando marcadores');
        const openCVResult = await processWithOpenCV(imageData);
        cornerMarkers = openCVResult.cornerMarkers;

        if (cornerMarkers) {
          if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');
          sendProgress('perspective', 'Corrigindo perspectiva');
          if (openCVResult.correctedImageData) {
            workingImageData = openCVResult.correctedImageData;
          } else {
            warnings.push('Correção de perspectiva falhou. Usando imagem original.');
          }
        } else {
          warnings.push('Marcadores de canto não encontrados. Processando sem correção de perspectiva — a precisão pode ser reduzida.');
        }
      } catch (err) {
        if (err.message && err.message.includes('cancelado')) throw err;
        warnings.push('OpenCV.js: ' + (err.message || err) + '. Prosseguindo com detecção simplificada (sem correção de perspectiva).');
      }

      if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');

      sendProgress('bubbles', 'Lendo bolhas');
      const answers = detectBubblesInWorker(workingImageData, objectiveCount);

      if (cancelRequested) throw new Error('Processamento cancelado pelo usuário.');

      sendProgress('annotation', 'Gerando visualização');
      const annotatedImageData = drawAnnotationsInWorker(workingImageData, answers, objectiveCount);

      sendProgress('done', 'Concluído');

      self.postMessage({
        type: 'result',
        success: true,
        answers,
        warnings,
        qrPayload: qrResult.payload,
        examId: qrResult.examId,
        cardVersion: qrResult.version,
        cornerMarkers,
        annotatedImageData,
      }, [annotatedImageData.data.buffer]);

    } catch (err) {
      self.postMessage({ type: 'error', message: err.message || String(err) });
    }
  })();
};
