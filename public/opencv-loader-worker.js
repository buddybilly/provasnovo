/**
 * OpenCV Loader Worker — loads OpenCV.js, runs corner detection + perspective correction.
 *
 * FIX: Proportional area threshold, region-based corner search, geometric validation.
 * Previously used a fixed 200px² area threshold that failed below ~1200px image width.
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

function findCornerMarkers(cv, srcMat, returnDiagnostics) {
  const gray = new cv.Mat();
  const binary = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  cv.cvtColor(srcMat, gray, cv.COLOR_RGBA2GRAY);

  // DIAGNOSTIC: compute brightness stats to understand the image
  let minBrightness = 255, maxBrightness = 0, avgBrightness = 0;
  const sampleStep = Math.max(1, Math.floor(gray.cols / 500));
  let sampleCount = 0;
  for (let y = 0; y < gray.rows; y += sampleStep) {
    for (let x = 0; x < gray.cols; x += sampleStep) {
      const val = gray.ucharPtr(y, x)[0];
      if (val < minBrightness) minBrightness = val;
      if (val > maxBrightness) maxBrightness = val;
      avgBrightness += val;
      sampleCount++;
    }
  }
  avgBrightness = sampleCount > 0 ? avgBrightness / sampleCount : 128;

  // ADAPTIVE THRESHOLD: use Otsu's method instead of fixed 128.
  // Fixed 128 fails on dark photos where background brightness is ~51.
  // Otsu automatically finds the optimal threshold between background and foreground.
  const threshResult = cv.threshold(gray, binary, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
  const otsuThreshold = threshResult;
  // Also try a second threshold at the midpoint between avg and max
  // to catch cases where Otsu fails due to uneven lighting

  cv.findContours(binary, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

  const imgW = srcMat.cols, imgH = srcMat.rows;
  const scale = imgW / 1240;

  // Proportional thresholds based on image resolution
  const minArea = Math.max(30, Math.round(200 * scale * scale * 0.3));
  const maxArea = Math.round(5000 * scale * scale);
  const minWidth = Math.max(8, Math.round(20 * scale * 0.5));
  const maxWidth = Math.round(200 * scale * 1.5);

  const contourCount = contours.size();
  const candidates = [];
  const allContours = []; // diagnostic: ALL contours with rejection reasons

  for (let i = 0; i < contourCount; i++) {
    const contour = contours.get(i);
    const area = cv.contourArea(contour);
    const rect = cv.boundingRect(contour);
    const aspectRatio = rect.height > 0 ? rect.width / rect.height : 0;
    const moments = cv.moments(contour);
    const cx = moments.m00 !== 0 ? moments.m10 / moments.m00 : rect.x + rect.width / 2;
    const cy = moments.m00 !== 0 ? moments.m01 / moments.m00 : rect.y + rect.height / 2;

    // Determine rejection reason for diagnostic
    let rejectReason = null;
    if (area < minArea) rejectReason = 'area<' + minArea.toFixed(0);
    else if (area > maxArea) rejectReason = 'area>' + maxArea.toFixed(0);
    else if (aspectRatio < 0.3 || aspectRatio > 3.0) rejectReason = 'aspect=' + aspectRatio.toFixed(2);
    else if (rect.width < minWidth || rect.width > maxWidth) rejectReason = 'width=' + rect.width;
    else if (rect.height < minWidth || rect.height > maxWidth) rejectReason = 'height=' + rect.height;

    allContours.push({
      idx: i, cx: cx, cy: cy, area: area, w: rect.width, h: rect.height,
      aspect: aspectRatio, reject: rejectReason
    });

    if (rejectReason) { contour.delete(); continue; }

    candidates.push({ cx, cy, area, w: rect.width, h: rect.height });
    contour.delete();
  }
  gray.delete(); binary.delete(); contours.delete(); hierarchy.delete();

  // Region-based corner search
  const marginX = imgW * 0.25;
  const marginY = imgH * 0.20;
  const cornerRegions = {
    tl: { x0: 0, y0: 0, x1: marginX, y1: marginY },
    tr: { x0: imgW - marginX, y0: 0, x1: imgW, y1: marginY },
    bl: { x0: 0, y0: imgH - marginY, x1: marginX, y1: imgH },
    br: { x0: imgW - marginX, y0: imgH - marginY, x1: imgW, y1: imgH },
  };
  const cornerTargets = {
    tl: { x: 0, y: 0 },
    tr: { x: imgW, y: 0 },
    bl: { x: 0, y: imgH },
    br: { x: imgW, y: imgH },
  };

  const corners = {};
  const regionInfo = {};
  for (const pos of ['tl', 'tr', 'bl', 'br']) {
    const region = cornerRegions[pos];
    const target = cornerTargets[pos];
    const inRegion = candidates.filter(c =>
      c.cx >= region.x0 && c.cx <= region.x1 &&
      c.cy >= region.y0 && c.cy <= region.y1
    );
    regionInfo[pos] = {
      region: { x0: region.x0.toFixed(0), y0: region.y0.toFixed(0), x1: region.x1.toFixed(0), y1: region.y1.toFixed(0) },
      candidatesInRegion: inRegion.length,
      candidates: inRegion.map(c => ({ cx: c.cx.toFixed(0), cy: c.cy.toFixed(0), area: c.area.toFixed(0), w: c.w, h: c.h }))
    };
    if (inRegion.length === 0) continue;
    inRegion.sort((a, b) =>
      Math.hypot(a.cx - target.x, a.cy - target.y) -
      Math.hypot(b.cx - target.x, b.cy - target.y)
    );
    corners[pos] = { x: inRegion[0].cx, y: inRegion[0].cy };
  }

  // Build diagnostic data
  const diagnostics = {
    imgW: imgW, imgH: imgH, scale: scale,
    minBrightness: minBrightness, maxBrightness: maxBrightness, avgBrightness: avgBrightness.toFixed(0),
    otsuThreshold: otsuThreshold,
    totalContours: contourCount,
    passedFilters: candidates.length,
    allContours: allContours.slice(0, 50), // cap for transfer
    candidates: candidates.map(c => ({ cx: c.cx.toFixed(0), cy: c.cy.toFixed(0), area: c.area.toFixed(0), w: c.w, h: c.h })),
    regionInfo: regionInfo,
    corners: corners,
    minArea: minArea, maxArea: maxArea, minWidth: minWidth, maxWidth: maxWidth
  };

  if (!corners.tl || !corners.tr || !corners.bl || !corners.br) {
    if (returnDiagnostics) return { corners: null, diagnostics };
    return null;
  }

  // Geometric validation
  const wTop = Math.hypot(corners.tr.x - corners.tl.x, corners.tr.y - corners.tl.y);
  const wBot = Math.hypot(corners.br.x - corners.bl.x, corners.br.y - corners.bl.y);
  const hLeft = Math.hypot(corners.bl.x - corners.tl.x, corners.bl.y - corners.tl.y);
  const hRight = Math.hypot(corners.br.x - corners.tr.x, corners.br.y - corners.tr.y);

  const widthRatio = Math.min(wTop, wBot) / Math.max(wTop, wBot);
  const heightRatio = Math.min(hLeft, hRight) / Math.max(hLeft, hRight);
  const avgW = (wTop + wBot) / 2;
  const avgH = (hLeft + hRight) / 2;
  const aspect = avgW / avgH;

  diagnostics.geomCheck = {
    wTop: wTop.toFixed(1), wBot: wBot.toFixed(1),
    hLeft: hLeft.toFixed(1), hRight: hRight.toFixed(1),
    widthRatio: widthRatio.toFixed(3), heightRatio: heightRatio.toFixed(3),
    aspect: aspect.toFixed(3)
  };

  if (widthRatio < 0.6) {
    diagnostics.geomCheck.reject = 'widthRatio<0.6';
    if (returnDiagnostics) return { corners: null, diagnostics };
    return null;
  }
  if (heightRatio < 0.6) {
    diagnostics.geomCheck.reject = 'heightRatio<0.6';
    if (returnDiagnostics) return { corners: null, diagnostics };
    return null;
  }
  if (aspect < 0.4 || aspect > 1.2) {
    diagnostics.geomCheck.reject = 'aspect out of range';
    if (returnDiagnostics) return { corners: null, diagnostics };
    return null;
  }
  if (corners.tl.y > corners.bl.y * 0.7 + corners.tl.y * 0.3) {
    diagnostics.geomCheck.reject = 'TL not above BL';
    if (returnDiagnostics) return { corners: null, diagnostics };
    return null;
  }

  if (returnDiagnostics) return { corners, diagnostics };
  return corners;
}

function correctPerspective(cv, srcMat, corners) {
  const A4_W = 1240, A4_H = 1754;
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
    const { imageData, returnDiagnostics } = msg;
    if (cvReady && cvInstance) {
      try {
        const srcMat = cvInstance.matFromImageData(imageData);
        const result = findCornerMarkers(cvInstance, srcMat, returnDiagnostics);
        let cornerMarkers, diagnostics = null;
        if (returnDiagnostics) {
          cornerMarkers = result.corners;
          diagnostics = result.diagnostics;
        } else {
          cornerMarkers = result;
        }
        let correctedImageData = null;
        if (cornerMarkers) { correctedImageData = correctPerspective(cvInstance, srcMat, cornerMarkers); }
        srcMat.delete();
        self.postMessage({ type: 'result', cornerMarkers, correctedImageData, diagnostics }, correctedImageData ? [correctedImageData.data.buffer] : []);
      } catch (err) { self.postMessage({ type: 'error', message: 'OpenCV processing failed: ' + err.message }); }
    } else { self.postMessage({ type: 'error', message: 'OpenCV not ready' }); }
    return;
  }
};
