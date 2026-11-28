/**
 * OpenCV Loader Worker — loads OpenCV.js, runs corner detection + perspective correction.
 *
 * cv.then() fires but Promise resolution inside the WASM callback context
 * doesn't propagate microtasks in Chromium headless. So we post 'ready'
 * directly from the callback, not through a .then() chain.
 *
 * Messages in:  { type: 'init' } | { type: 'process', imageData }
 * Messages out: { type: 'ready' } | { type: 'result', cornerMarkers, correctedImageData } | { type: 'error', message }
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
    if (aspectRatio < 0.5 || aspectRatio > 2.0) continue;
    if (rect.width < 20 || rect.width > 200) continue;
    const moments = cv.moments(contour);
    const cx = moments.m10 / moments.m00;
    const cy = moments.m01 / moments.m00;
    candidates.push({ cx, cy, area, w: rect.width, h: rect.height });
  }
  gray.delete(); binary.delete(); contours.delete(); hierarchy.delete();
  if (candidates.length < 4) return null;
  // Divide candidates into 4 quadrants and pick the one closest to each corner.
  // This prevents QR code modules/frames from being selected as corner markers.
  const imgW = srcMat.cols, imgH = srcMat.rows;
  const midX = imgW / 2, midY = imgH / 2;
  const cornerTargets = {
    tl: { x: 0, y: 0 },
    tr: { x: imgW, y: 0 },
    bl: { x: 0, y: imgH },
    br: { x: imgW, y: imgH },
  };
  const quadrants = { tl: [], tr: [], bl: [], br: [] };
  for (const c of candidates) {
    if (c.cx < midX && c.cy < midY) quadrants.tl.push(c);
    else if (c.cx >= midX && c.cy < midY) quadrants.tr.push(c);
    else if (c.cx < midX && c.cy >= midY) quadrants.bl.push(c);
    else quadrants.br.push(c);
  }
  const corners = {};
  for (const pos of ['tl', 'tr', 'bl', 'br']) {
    const qs = quadrants[pos];
    if (qs.length === 0) continue;
    const target = cornerTargets[pos];
    qs.sort((a, b) => Math.hypot(a.cx - target.x, a.cy - target.y) - Math.hypot(b.cx - target.x, b.cy - target.y));
    corners[pos] = { x: qs[0].cx, y: qs[0].cy };
  }
  if (!corners.tl || !corners.tr || !corners.bl || !corners.br) return null;
  return corners;
}

function correctPerspective(cv, srcMat, corners) {
  const A4_W = 1240, A4_H = 1754;
  // Map corner centroids to their actual positions in the card layout:
  // CORNER_OFFSET_X(5) + CORNER_INNER_OFFSET(3) + CORNER_INNER_SIZE/2(5) = 13mm
  // CORNER_OFFSET_Y(6) + CORNER_INNER_OFFSET(3) + CORNER_INNER_SIZE/2(5) = 14mm
  const markerOffsetX = mmToPxVal(A4_W, 13);
  const markerOffsetY = mmToPxVal(A4_W, 14);
  const srcPts = new cv.Mat(4, 1, cv.CV_32FC2);
  const dstPts = new cv.Mat(4, 1, cv.CV_32FC2);
  const srcArr = [corners.tl.x, corners.tl.y, corners.tr.x, corners.tr.y, corners.br.x, corners.br.y, corners.bl.x, corners.bl.y];
  const dstArr = [markerOffsetX, markerOffsetY, A4_W - markerOffsetX, markerOffsetY, A4_W - markerOffsetX, A4_H - markerOffsetY, markerOffsetX, A4_H - markerOffsetY];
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
      for (const url of OPENCV_URLS) { try { importScripts(url); loaded = true; break; } catch (e2) {} }
      if (!loaded) { self.postMessage({ type: 'error', message: 'OpenCV.js não pôde ser carregado.' }); return; }
      function markReady(cv) {
        if (cvReady) return;
        cvReady = true; cvInstance = cv; self.postMessage({ type: 'ready' });
      }
      if (typeof cv !== 'undefined' && cv.Mat) { markReady(cv); }
      else if (typeof cv !== 'undefined' && typeof cv.then === 'function') {
        cv.then(function (realCv) { markReady(realCv || cv); });
        let attempts = 0;
        const poll = () => {
          if (cvReady) return;
          if (typeof cv !== 'undefined' && cv.Mat) { markReady(cv); return; }
          if (++attempts <= 300) setTimeout(poll, 100);
          else if (!cvReady) self.postMessage({ type: 'error', message: 'WASM timeout 30s' });
        };
        poll();
      } else { self.postMessage({ type: 'error', message: 'cv não pôde ser inicializado.' }); }
    } catch (err) { self.postMessage({ type: 'error', message: 'OpenCV load failed: ' + err.message }); }
    return;
  }
  if (msg.type === 'process') {
    const { imageData } = msg;
    if (cvReady && cvInstance) {
      try {
        const srcMat = cvInstance.matFromImageData(imageData);
        const cornerMarkers = findCornerMarkers(cvInstance, srcMat);
        let correctedImageData = null;
        if (cornerMarkers) { correctedImageData = correctPerspective(cvInstance, srcMat, cornerMarkers); }
        srcMat.delete();
        self.postMessage({ type: 'result', cornerMarkers, correctedImageData }, correctedImageData ? [correctedImageData.data.buffer] : []);
      } catch (err) { self.postMessage({ type: 'error', message: 'OpenCV processing failed: ' + err.message }); }
    } else { self.postMessage({ type: 'error', message: 'OpenCV not ready' }); }
    return;
  }
};
