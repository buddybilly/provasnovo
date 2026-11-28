/**
 * OpenCV Loader Worker — loads OpenCV.js and runs corner detection +
 * perspective correction.
 *
 * Key insight: cv.then() fires but Promise resolution inside the WASM
 * callback context doesn't propagate microtasks in Chromium headless.
 * So we post the 'ready' message directly from the callback, not
 * through a .then() chain.
 *
 * Messages in:  { type: 'init' }
 *               { type: 'process', imageData, width, height }
 * Messages out: { type: 'ready' }
 *               { type: 'result', cornerMarkers, correctedImageData }
 *               { type: 'error', message }
 */

const OPENCV_URLS = ['/opencv.js'];

let cvInstance = null;
let cvReady = false;

function mmToPxVal(canvasWidth, mm) {
  return Math.round((mm / 210) * canvasWidth);
}

function findCornerMarkers(cv, srcMat) {
  const gray = new cv.Mat();
  const binary = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  cv.cvtColor(srcMat, gray, cv.COLOR_RGBA2GRAY);
  cv.threshold(gray, binary, 128, 255, cv.THRESH_BINARY);
  cv.findContours(binary, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
  const contourCount = contours.size();
  const candidates = [];
  for (let i = 0; i < contourCount; i++) {
    const contour = contours.get(i);
    const area = cv.contourArea(contour);
    if (area < 200) continue;
    const rect = cv.boundingRect(contour);
    const aspectRatio = rect.width / rect.height;
    if (aspectRatio < 0.7 || aspectRatio > 1.3) continue;
    if (rect.width < 30 || rect.width > 150) continue;
    const moments = cv.moments(contour);
    const cx = moments.m10 / moments.m00;
    const cy = moments.m01 / moments.m00;
    candidates.push({ cx, cy, area });
  }
  gray.delete(); binary.delete(); contours.delete(); hierarchy.delete();
  if (candidates.length < 4) return null;
  candidates.sort((a, b) => b.area - a.area);
  const top = candidates.slice(0, 8);
  const sumCoords = top.map((c) => ({ ...c, sum: c.cx + c.cy, diff: c.cx - c.cy }));
  sumCoords.sort((a, b) => a.sum - b.sum);
  const tl = sumCoords[0];
  const br = sumCoords[sumCoords.length - 1];
  sumCoords.sort((a, b) => a.diff - b.diff);
  const bl = sumCoords[0];
  const tr = sumCoords[sumCoords.length - 1];
  if (!tl || !tr || !bl || !br) return null;
  if (tl === br || tl === tr || tl === bl || tr === br || tr === bl || bl === br) return null;
  return { tl: { x: tl.cx, y: tl.cy }, tr: { x: tr.cx, y: tr.cy }, bl: { x: bl.cx, y: bl.cy }, br: { x: br.cx, y: br.cy } };
}

function correctPerspective(cv, srcMat, corners) {
  const A4_W = 1240, A4_H = 1754;
  const markerOffset = mmToPxVal(A4_W, 9);
  const srcPts = new cv.Mat(4, 1, cv.CV_32FC2);
  const dstPts = new cv.Mat(4, 1, cv.CV_32FC2);
  const srcArr = [corners.tl.x, corners.tl.y, corners.tr.x, corners.tr.y, corners.br.x, corners.br.y, corners.bl.x, corners.bl.y];
  const dstArr = [markerOffset, markerOffset, A4_W - markerOffset, markerOffset, A4_W - markerOffset, A4_H - markerOffset, markerOffset, A4_H - markerOffset];
  for (let i = 0; i < 8; i++) { srcPts.data32F[i] = srcArr[i]; dstPts.data32F[i] = dstArr[i]; }
  const M = cv.getPerspectiveTransform(srcPts, dstPts);
  const dst = new cv.Mat();
  cv.warpPerspective(srcMat, dst, M, { width: A4_W, height: A4_H });
  srcPts.delete(); dstPts.delete(); M.delete();
  const imageData = new ImageData(A4_W, A4_H);
  const data = dst.data;
  for (let i = 0; i < A4_W * A4_H * 4; i++) imageData.data[i] = data[i];
  dst.delete();
  return imageData;
}

self.onmessage = function (e) {
  const msg = e.data;

  if (msg.type === 'init') {
    try {
      let loaded = false;
      for (const url of OPENCV_URLS) {
        try { importScripts(url); loaded = true; break; } catch (e2) {}
      }
      if (!loaded) {
        self.postMessage({ type: 'error', message: 'OpenCV.js não pôde ser carregado.' });
        return;
      }

      function markReady(cv) {
        if (cvReady) return;
        cvReady = true;
        cvInstance = cv;
        self.postMessage({ type: 'ready' });
      }

      if (typeof cv !== 'undefined' && cv.Mat) {
        markReady(cv);
      } else if (typeof cv !== 'undefined' && typeof cv.then === 'function') {
        cv.then(function (realCv) {
          markReady(realCv || cv);
        });
        let attempts = 0;
        const poll = () => {
          if (cvReady) return;
          if (typeof cv !== 'undefined' && cv.Mat) { markReady(cv); return; }
          if (++attempts <= 300) setTimeout(poll, 100);
          else if (!cvReady) self.postMessage({ type: 'error', message: 'WASM timeout 30s' });
        };
        poll();
      } else {
        self.postMessage({ type: 'error', message: 'cv não pôde ser inicializado.' });
      }
    } catch (err) {
      self.postMessage({ type: 'error', message: 'OpenCV load failed: ' + err.message });
    }
    return;
  }

  if (msg.type === 'process') {
    const { imageData } = msg;
    if (cvReady && cvInstance) {
      try {
        const srcMat = cvInstance.matFromImageData(imageData);
        const cornerMarkers = findCornerMarkers(cvInstance, srcMat);
        let correctedImageData = null;
        if (cornerMarkers) {
          correctedImageData = correctPerspective(cvInstance, srcMat, cornerMarkers);
        }
        srcMat.delete();
        self.postMessage({
          type: 'result',
          cornerMarkers,
          correctedImageData,
        }, correctedImageData ? [correctedImageData.data.buffer] : []);
      } catch (err) {
        self.postMessage({ type: 'error', message: 'OpenCV processing failed: ' + err.message });
      }
    } else {
      self.postMessage({ type: 'error', message: 'OpenCV not ready when process requested' });
    }
    return;
  }
};
